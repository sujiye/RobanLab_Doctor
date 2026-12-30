import Foundation
import AppKit

// MARK: - 服务端会话

extension AppState {
    /// 确保本地会话在服务端存在，并把本地连接的所有机器人同步过去（多机场景逐台对齐别名）。
    func ensureServerSessionReady(_ sessionID: String) async throws -> String {
        guard let idx = sessionIndex(sessionID) else {
            throw APIError(message: "本地会话不存在", status: nil, code: nil)
        }
        var session = sessions[idx]
        var serverRobots: [RobotInfo]? = nil
        var validationFailed = false
        if let existing = session.serverId {
            // 服务端重启或空闲过期后 sessions 清空；先校验，避免后续 /api/chat 用失效 id
            // 导致 inspect_student_script 等工具拿不到机器人连接上下文。
            do {
                let payload: ServerSessionPayload = try await api.get("/api/sessions/\(existing)")
                if let serverSession = payload.session {
                    let fetched = serverSession.allRobots
                    serverRobots = fetched
                    // 服务端 robots 的 (host, port) 与本地不一致（改端口/重建）时清掉同步标记，触发整体重建。
                    let serverPairs = Set(fetched.map { "\($0.host)|\($0.port)" })
                    let localPairs = Set(session.robots.map { "\($0.host)|\($0.port)" })
                    if serverPairs != localPairs { session.serverConnectKey = nil }
                } else {
                    session.serverId = nil
                    session.serverConnectKey = nil
                }
            } catch let error as APIError where error.status == 404 {
                session.serverId = nil
                session.serverConnectKey = nil
            } catch {
                // 校验本身网络失败时不强制重建，保留原 id 让实际请求返回真实错误。
                validationFailed = true
            }
        }
        if session.serverId == nil {
            let created: ServerSessionPayload = try await api.post(
                "/api/sessions",
                body: CreateSessionBody(title: session.title)
            )
            guard let server = created.session else {
                throw APIError(message: "服务端未返回会话", status: nil, code: nil)
            }
            session.serverId = server.id
            session.serverConnectKey = nil
            serverRobots = []
        }
        if let serverId = session.serverId, !session.robots.isEmpty, !validationFailed {
            let want = AppState.robotsConnectKey(session.robots)
            let current = serverRobots ?? []
            let localPairs = Set(session.robots.map { "\($0.host)|\($0.port)" })
            let serverPairs = Set(current.map { "\($0.host)|\($0.port)" })
            if session.serverConnectKey != want || localPairs != serverPairs {
                // 与 Windows 一致：按本地 robots 顺序整体重同步。
                // 第一台不带 append（替换服务端残留 robots），其余逐台 append:true；
                // 这样 host 相同但 user/port/proxy/id 变化时也会真正重建服务端连接。
                var lastPayload: ServerSessionPayload?
                for (i, robot) in session.robots.enumerated() {
                    let payload: ServerSessionPayload = try await api.post(
                        "/api/connect",
                        body: ConnectBody(
                            sessionId: serverId,
                            host: robot.host,
                            user: robot.user,
                            port: robot.port,
                            proxy: robot.proxy,
                            append: i == 0 ? nil : true,
                            robotId: robot.id,
                            // 服务端会话过期重建时，用本客户端进程内存中的临时密码重连（不落盘）。
                            password: session.robotPasswords[robot.host]
                        )
                    )
                    lastPayload = payload
                }
                if let robots = lastPayload?.session?.robots {
                    session.robots = robots
                } else if let serverRobot = lastPayload?.session?.robot {
                    if let idx = session.robots.firstIndex(where: { $0.host == serverRobot.host }) {
                        session.robots[idx] = serverRobot
                    }
                }
                session.serverConnectKey = AppState.robotsConnectKey(session.robots)
            }
        }
        sessions[idx] = session
        return session.serverId ?? ""
    }
}

// MARK: - 启动运行

extension AppState {
    func startActionRun(
        action: String,
        mode: String? = nil,
        params: RunParams? = nil,
        approval: ApprovalBody? = nil,
        scenario: String? = nil,
        robot: String? = nil
    ) {
        Task {
            await _startActionRun(action: action, mode: mode, params: params, approval: approval, scenario: scenario, robot: robot)
        }
    }

    func _startActionRun(
        action: String,
        mode: String?,
        params: RunParams?,
        approval: ApprovalBody?,
        scenario: String?,
        robot: String? = nil
    ) async {
        guard let session = activeSession else { return }
        guard !hasRunningRun else {
            toast("已有任务在运行", "同一时间只允许一个机器人任务", tone: "warn")
            stopAgentFollow("已有任务在运行，自动跟随先停下")
            return
        }
        let needsRobot = !(action == "demo" || action == "visual")
        if needsRobot && session.robots.isEmpty {
            toast("请先连接机器人", "登记地址后才能运行该任务", tone: "warn")
            stopAgentFollow("需要你连接机器人后才能继续")
            openConnect()
            return
        }
        if needsRobot, let alias = robot, !alias.isEmpty,
           !session.robots.contains(where: { $0.alias == alias || $0.host == alias }) {
            toast("未知机器人", "当前会话没有 \(alias)（可用：\(session.robots.map { $0.displayAlias }.joined(separator: "、"))）", tone: "warn")
            stopAgentFollow("目标机器人 \(alias) 不在当前会话中")
            return
        }
        let targetRobot: RobotInfo? = needsRobot ? session.robot(forAlias: robot) : nil
        if needsRobot && attention?.ok != true {
            toast("安全配置读取失败", "请刷新状态或联系管理员", tone: "fail")
            stopAgentFollow("安全配置读取失败，请刷新状态或联系管理员")
            return
        }
        do {
            let sessionId = try await ensureServerSessionReady(session.id)
            let body = RunBody(
                sessionId: sessionId,
                action: action,
                mode: mode,
                params: params,
                approval: approval,
                scenario: scenario,
                settings: RunSettings(concurrency: settings.concurrency),
                robot: needsRobot ? robot : nil
            )
            let response: RunStartResponse
            do {
                response = try await api.post("/api/runs", body: body)
            } catch let error as APIError where error.status == 404 {
                // 服务端会话过期：重建一次再试
                if let idx = sessionIndex(session.id) {
                    sessions[idx].serverId = nil
                    sessions[idx].serverConnectKey = nil
                }
                let retrySessionId = try await ensureServerSessionReady(session.id)
                var retryBody = body
                retryBody.sessionId = retrySessionId
                response = try await api.post("/api/runs", body: retryBody)
            }
            let resolvedAlias = response.robot?.alias ?? targetRobot?.displayAlias
            let resolvedHost = response.robot?.host ?? targetRobot?.host
            let run = RunRecord(
                id: response.runId,
                sessionLocalID: session.id,
                robotAlias: needsRobot ? resolvedAlias : nil,
                robotHost: needsRobot ? resolvedHost : nil,
                label: response.label ?? action,
                action: action,
                command: mode ?? action,
                mode: mode,
                demo: response.demo ?? (action == "demo"),
                confirmed: approval?.confirmRepair == true,
                status: "running",
                startedAt: Date(),
                endedAt: nil,
                phases: [],
                logs: [],
                data: RunData(),
                result: nil,
                error: nil,
                exitCode: nil,
                rules: nil
            )
            runs[run.id] = run
            currentRunID = run.id
            appendToSession(session.id, .run(run.id))
            setSessionStatus(session.id, "running")
            if approval?.confirmRepair == true, let idx = sessionIndex(session.id) {
                // 一次确认只消费这一台机器人的计划；其它机器人的计划保持可用。
                if let host = resolvedHost {
                    sessions[idx].plansByHost.removeValue(forKey: host)
                } else if let host = sessions[idx].robot?.host {
                    sessions[idx].plansByHost.removeValue(forKey: host)
                }
                sessions[idx].lastPlan = sessions[idx].plansByHost.values.max { $0.at < $1.at }
            }
            subscribeRun(runID: run.id, sessionLocalID: session.id)
            // 自动跟随的这一轮运行结束后，把结果回喂给模型。
            if agentFollowActive, agentFollowRunID == nil {
                agentFollowRunID = run.id
            }
            refreshRuntimeFlags()
        } catch let error as APIError {
            stopAgentFollow(error.message)
            handleStartError(error)
        } catch {
            toast("启动失败", error.localizedDescription, tone: "fail")
            stopAgentFollow(error.localizedDescription)
        }
    }

    private func handleStartError(_ error: APIError) {
        if let code = error.code,
           code.hasPrefix("PLAN_") || code == "NO_READY_PLAN" || code == "SAFETY_BLOCKED" {
            toast("计划不可用", error.message, tone: "warn")
            if pendingApproval {
                pendingApproval = false
                startActionRun(action: "workflow", mode: "plan")
            }
            return
        }
        switch error.code {
        case "CONFIRM_REQUIRED", "MOTION_APPROVAL_REQUIRED", "STOP_PLAN_REQUIRED":
            toast("确认信息不完整", error.message, tone: "warn")
        default:
            toast("启动失败", error.message, tone: "fail")
        }
    }

    func subscribeRun(runID: String, sessionLocalID: String) {
        runTasks[runID]?.cancel()
        runTasks[runID] = Task { [weak self] in
            guard let self else { return }
            var ended = false
            var failureMessage: String?
            do {
                for try await event in self.api.runEvents(runID: runID) {
                    self.apply(event, runID: runID, sessionLocalID: sessionLocalID)
                    if event.type == "run-end" { ended = true; break }
                }
            } catch {
                failureMessage = error.localizedDescription
            }
            if !Task.isCancelled, !ended, self.runs[runID]?.status == "running" {
                // 流提前结束或个别事件无法解析时，先向服务端核对真实终态，避免误报“事件流已断开”。
                if let end = await self.api.reconcileRunEnd(runID: runID) {
                    self.apply(end, runID: runID, sessionLocalID: sessionLocalID)
                    ended = true
                }
            }
            if !Task.isCancelled, !ended, self.runs[runID]?.status == "running" {
                self.handleStreamFailure(runID: runID, message: failureMessage ?? "本地服务未返回运行结果")
            }
            self.runTasks[runID] = nil
        }
    }

    private func handleStreamFailure(runID: String, message: String) {
        guard var run = runs[runID], run.status == "running" else { return }
        run.status = "failed"
        run.error = "事件流已断开；请检查本地客户端服务。"
        run.endedAt = Date()
        runs[runID] = run
        setSessionStatus(run.sessionLocalID, "failed")
        // 没有 run-end 就没有 finalize：自动跟随的状态必须在这里收尾，否则会一直卡在「运行中」。
        if agentFollowActive, agentFollowRunID == runID {
            agentFollowRunID = nil
            stopAgentFollow("运行「\(run.label)」的事件流已断开")
        }
        refreshRuntimeFlags()
        toast("事件流已断开", message, tone: "fail")
    }
}

// MARK: - 事件归约（与 store.js 的 applyRunEvent 对齐）

extension AppState {
    func apply(_ event: RunEvent, runID: String, sessionLocalID: String) {
        guard var run = runs[runID] else { return }
        switch event.type {
        case "hello":
            if let demo = event.demo { run.demo = demo || run.demo }
            if let command = event.command { run.command = command }
            if let title = event.taskTitle, !title.isEmpty { run.label = title }
        case "rules":
            run.rules = RulesInfo(path: event.path, sha256: event.sha256, loadedAt: event.loadedAt)
        case "phase":
            guard let phaseID = event.id else { break }
            var phase = run.phases.first { $0.id == phaseID }
                ?? PhaseRecord(
                    id: phaseID,
                    title: event.title ?? phaseID,
                    label: event.label ?? event.title ?? phaseID,
                    status: event.status ?? "start",
                    ms: nil,
                    error: nil
                )
            if let title = event.title { phase.title = title }
            if let label = event.label { phase.label = label }
            if let status = event.status { phase.status = status }
            if let ms = event.ms { phase.ms = ms }
            if let error = event.error { phase.error = error }
            if let idx = run.phases.firstIndex(where: { $0.id == phaseID }) {
                run.phases[idx] = phase
            } else {
                run.phases.append(phase)
            }
        case "log":
            let text = String((event.text ?? "").prefix(4000))
            run.logs.append(LogLine(ts: Date(), level: event.level ?? "info", text: text))
            if run.logs.count > 900 {
                run.logs.removeFirst(run.logs.count - 900)
            }
        case "patch":
            if let data = event.data {
                run.data.merge(from: data)
                runs[runID] = run
                registerPlan(run: run, data: data, sessionLocalID: sessionLocalID)
                return
            }
        case "result":
            run.result = event.data
            if let data = event.data {
                var overlay = RunData()
                overlay.probe = data.probe
                overlay.checks = data.checks
                overlay.summary = data.summary
                overlay.plans = data.plans
                overlay.kbLookups = data.kbLookups
                overlay.planSummary = data.planSummary
                overlay.safety = data.safety
                run.data.merge(from: overlay)
                if let safety = data.safety {
                    updatePlanSafety(sessionLocalID: sessionLocalID, safety: safety, run: run)
                }
            }
        case "fatal":
            run.error = event.message ?? "运行失败"
        case "run-end":
            // 本地已经把这次运行收尾（取消或事件流断开）时，后续 run-end 不再重复处理。
            if run.endedAt != nil { return }
            run.status = event.ok == false ? "failed" : "completed"
            run.endedAt = Date()
            if let error = event.error {
                run.error = error
            } else if event.ok == false, run.error == nil {
                run.error = "运行失败"
            }
            if let code = event.exitCode { run.exitCode = code }
            runs[runID] = run
            finalize(runID: runID, sessionLocalID: sessionLocalID)
            return
        default:
            break
        }
        runs[runID] = run
    }

    /// 客户端侧镜像 server.js 的 rememberPlan：只读计划运行产生的计划会被记住，供确认执行消费。
    /// 多机器人会话按运行的目标机器人 host 分别保存，互不覆盖。
    func registerPlan(run: RunRecord, data: RunData, sessionLocalID: String) {
        guard !run.demo, !run.confirmed else { return }
        if let plans = data.plans, let summary = data.planSummary, let idx = sessionIndex(sessionLocalID) {
            let host = run.robotHost ?? sessions[idx].robot?.host
            let snapshot = PlanSnapshot(
                at: Date(),
                host: host,
                runID: run.id,
                plans: plans,
                planSummary: summary,
                recurrences: data.recurrences ?? [],
                safety: data.safety
            )
            if let host, !host.isEmpty {
                sessions[idx].plansByHost[host] = snapshot
            }
            sessions[idx].lastPlan = snapshot
        } else if let safety = data.safety {
            updatePlanSafety(sessionLocalID: sessionLocalID, safety: safety, run: run)
        }
    }

    func updatePlanSafety(sessionLocalID: String, safety: SafetyInfo, run: RunRecord? = nil) {
        guard let idx = sessionIndex(sessionLocalID) else { return }
        let host = run?.robotHost ?? sessions[idx].robot?.host
        if let host, var plan = sessions[idx].plansByHost[host] {
            plan.safety = safety
            sessions[idx].plansByHost[host] = plan
            if sessions[idx].lastPlan?.host == host {
                sessions[idx].lastPlan = plan
            }
        } else if sessions[idx].lastPlan != nil {
            sessions[idx].lastPlan?.safety = safety
        }
    }

    func finalize(runID: String, sessionLocalID: String) {
        guard let run = runs[runID] else { return }
        setSessionStatus(sessionLocalID, run.status == "completed" ? "completed" : "failed")
        switch run.action {
        case "visual":
            if let result = run.result {
                diagnosis.result = result
                diagnosis.runID = run.id
            }
        case "calibration", "calibration-verify":
            if let result = run.result {
                calResult = result
            }
        case "joint-identify":
            if let result = run.result {
                identifyResult = result
            }
        default:
            break
        }
        if pendingApproval {
            pendingApproval = false
            let alias = pendingApprovalAlias
            pendingApprovalAlias = nil
            if let session = sessions.first(where: { $0.id == sessionLocalID }) {
                let target = session.robot(forAlias: alias)
                let plan: PlanSnapshot? = {
                    if let host = target?.host, let stored = session.plansByHost[host] { return stored }
                    return session.lastPlan
                }()
                if let plan, plan.isFresh, !plan.readyPlans.isEmpty, !plan.blockedBySafety {
                    approvalRobotAlias = target?.alias ?? alias
                    approvalPlanHost = plan.host ?? target?.host
                    approvalForm = ApprovalFormState()
                    sheet = .approval
                } else {
                    toast("计划不可执行", "没有可自动执行的安全计划", tone: "warn")
                }
            }
        }
        if run.demo && run.status == "completed" {
            toast("演示完成", run.label, tone: "ok")
        }
        // 自动跟随：把这一轮的真实运行结果回喂模型，让它自主判断下一步。
        if agentFollowActive, agentFollowRunID == runID {
            agentFollowRunID = nil
            if run.status == "completed" {
                let feedback = agentRunFeedback(run)
                Task { sendAgentFollowUp(feedback) }
            } else {
                stopAgentFollow("运行「\(run.label)」失败：\(run.error ?? "未知错误")")
            }
        }
        refreshRuntimeFlags()
        Task { await refreshStatus() }
    }

    /// 把一次运行的结构化结果压缩成给模型的回喂文本：只给证据，不给结论。
    func agentRunFeedback(_ run: RunRecord) -> String {
        let data = run.result ?? run.data
        let robotTag = run.robotAlias.map { "（机器人 \($0)）" } ?? ""
        var parts = ["[自动跟随] 运行「\(run.label)」\(robotTag)已结束，状态：\(run.status)。"]
        if let summary = data.summary {
            parts.append(
                "检查结果：OK \(summary.ok ?? 0) / WARN \(summary.warn ?? 0) / FAIL \(summary.fail ?? 0) / UNKNOWN \(summary.unknown ?? 0)（共 \(summary.total) 项）"
            )
        }
        if let plan = data.planSummary {
            parts.append(
                "修复计划：\(plan.units ?? 0) 个单元，可执行 \(plan.ready ?? 0)，人工 \(plan.manual ?? 0)，受阻 \(plan.blocked ?? 0)，知识库命中 \(plan.kbHits ?? 0)"
            )
        }
        for item in (data.checks ?? []).filter({ ($0.status ?? "ok") != "ok" }).prefix(8) {
            let status = item.status.map { " [\($0)]" } ?? ""
            parts.append("- \(item.id)\(status)：\(item.detail ?? "无描述")")
        }
        if let probe = data.probe, let state = probe.bodyhubState, !state.isEmpty {
            parts.append("BodyHub 状态：\(state)")
        }
        if let error = run.error, !error.isEmpty {
            parts.append("错误：\(Fmt.truncate(error, 600))")
        }
        parts.append(
            "以上是本次运行的只读证据。请据此判断下一步：证据足够就提议下一个动作，证据不足就说明还缺什么；不要重复结果相同的动作。"
        )
        return AppState.redactModelIps(parts.joined(separator: "\n"))
    }
}

// MARK: - 审批执行

extension AppState {
    func requestApproval(robotAlias: String? = nil) {
        guard attention?.ok == true else {
            toast("安全配置读取失败", "请刷新状态或联系管理员", tone: "fail")
            return
        }
        guard let session = activeSession, !session.robots.isEmpty else {
            toast("请先连接机器人", "", tone: "warn")
            openConnect()
            return
        }
        if let alias = robotAlias, !alias.isEmpty,
           !session.robots.contains(where: { $0.alias == alias || $0.host == alias }) {
            toast("未知机器人", "当前会话没有 \(alias)", tone: "warn")
            return
        }
        let target = session.robot(forAlias: robotAlias)
        let plan = session.plan(forAlias: robotAlias)
        if let plan, plan.isFresh, !plan.readyPlans.isEmpty, !plan.blockedBySafety {
            approvalRobotAlias = target?.alias ?? robotAlias
            approvalPlanHost = plan.host ?? target?.host
            approvalForm = ApprovalFormState()
            sheet = .approval
        } else {
            pendingApproval = true
            pendingApprovalAlias = robotAlias
            startActionRun(action: "workflow", mode: "plan", robot: robotAlias)
        }
    }

    var approvalPlan: PlanSnapshot? {
        guard let session = activeSession else { return nil }
        if let host = approvalPlanHost, let plan = session.plansByHost[host] { return plan }
        if let alias = approvalRobotAlias {
            return session.plan(forAlias: alias)
        }
        return session.lastPlan
    }

    /// 审批弹窗对应的目标机器人（别名 + host）。
    var approvalRobot: RobotInfo? {
        guard let session = activeSession else { return nil }
        if let alias = approvalRobotAlias {
            return session.robots.first { $0.alias == alias }
        }
        if let host = approvalPlanHost {
            return session.robots.first { $0.host == host }
        }
        return session.robot
    }

    func confirmApproval() {
        guard let plan = approvalPlan else {
            sheet = nil
            toast("计划已失效", "请重新运行只读计划", tone: "warn")
            return
        }
        guard !plan.blockedBySafety else {
            toast("安全审查未通过", "不能执行该计划", tone: "fail")
            return
        }
        guard plan.isFresh else {
            sheet = nil
            toast("计划已过期", "请重新运行只读计划", tone: "warn")
            return
        }
        guard approvalForm.checked else {
            toast("请先勾选确认", "需要明确理解动作与影响", tone: "warn")
            return
        }
        let motion = plan.motionActions
        if !motion.isEmpty {
            guard approvalForm.motionAck else {
                toast("需要逐次运动批准", "该计划包含运动动作", tone: "warn")
                return
            }
            let stop = approvalForm.stopPlan.trimmingCharacters(in: .whitespacesAndNewlines)
            guard stop.count >= 6 else {
                toast("请填写立即停止方式", "至少 6 个字符；应写明硬件急停/断电与客户端「立即取消运动」；关闭客户端或断开 SSH 不算停止", tone: "warn")
                return
            }
        }
        let approval = ApprovalBody(
            checked: true,
            confirmRepair: true,
            motionAck: motion.isEmpty ? nil : true,
            motionApproved: motion.isEmpty ? nil : true,
            stopPlan: motion.isEmpty ? nil : approvalForm.stopPlan,
            controlApproved: nil
        )
        let robotAlias = approvalRobotAlias ?? approvalRobot?.alias
        sheet = nil
        approvalRobotAlias = nil
        approvalPlanHost = nil
        startActionRun(action: "workflow", mode: "auto", approval: approval, robot: robotAlias)
    }
}

// MARK: - 控制读

extension AppState {
    func requestControl(phase: String, jointId: Int?) {
        guard attention?.ok == true else {
            toast("安全配置读取失败", "请刷新状态或联系管理员", tone: "fail")
            return
        }
        guard activeSession?.robot != nil else {
            toast("请先连接机器人", "", tone: "warn")
            openConnect()
            return
        }
        controlChecked = false
        controlRequest = ControlRequest(phase: phase, jointId: jointId)
        sheet = .control
    }

    func confirmControl() {
        guard controlChecked else {
            toast("请先勾选批准", "控制读需要逐次批准", tone: "warn")
            return
        }
        let request = controlRequest
        sheet = nil
        var params = RunParams()
        params.phase = request?.phase ?? "baseline"
        if let joint = request?.jointId {
            params.jointId = joint
        }
        startActionRun(
            action: "joint-identify",
            params: params,
            approval: ApprovalBody(controlApproved: true)
        )
    }
}

// MARK: - 取消与确认

extension AppState {
    func requestCancelRun() {
        sheet = .confirmStop
    }

    func cancelActiveRun() {
        let motionExec = motion.executing
        sheet = nil
        if motionExec {
            Task { await cancelMotion() }
        }
        guard let run = runs.values.first(where: { $0.status == "running" }) else { return }
        runTasks[run.id]?.cancel()
        // 取消后服务端可能不再发送 run-end：本地立即收尾，避免一直显示「运行中」并卡住自动跟随。
        if var current = runs[run.id], current.status == "running" {
            current.status = "failed"
            current.error = "已在客户端停止；机器人端已排队的指令可能继续执行。"
            current.endedAt = Date()
            runs[run.id] = current
            finalize(runID: run.id, sessionLocalID: current.sessionLocalID)
        }
        Task {
            do {
                let _: EmptyOK = try await api.post("/api/runs/\(run.id)/cancel")
            } catch {
                toast("取消失败", error.localizedDescription, tone: "fail")
            }
        }
        toast("已停止本地任务", "如涉及机器人动作，请现场确认状态", tone: "warn")
    }

    func performPendingConfirmation() {
        guard let kind = sheet else { return }
        switch kind {
        case .confirmStop:
            cancelActiveRun()
        case .confirmDisconnect:
            disconnectRobot()
        case .confirmClearKey:
            sheet = nil
            Task { await clearModelKey() }
        case .confirmResetSettings:
            sheet = nil
            resetSettings()
        default:
            sheet = nil
        }
    }
}
