import Foundation
import AppKit

// MARK: - 服务端会话

extension AppState {
    /// 确保本地会话在服务端存在，并把当前机器人地址同步过去。
    func ensureServerSessionReady(_ sessionID: String) async throws -> String {
        guard let idx = sessionIndex(sessionID) else {
            throw APIError(message: "本地会话不存在", status: nil, code: nil)
        }
        var session = sessions[idx]
        if let existing = session.serverId {
            // 服务端重启或空闲过期后 sessions 清空；先校验，避免后续 /api/chat 用失效 id
            // 导致 inspect_student_script 等工具拿不到机器人连接上下文。
            do {
                let payload: ServerSessionPayload = try await api.get("/api/sessions/\(existing)")
                if let serverSession = payload.session {
                    if let localRobot = session.robot {
                        let serverRobot = serverSession.robot
                        if serverRobot == nil || serverRobot?.host != localRobot.host || serverRobot?.port != localRobot.port {
                            session.serverConnectKey = nil
                        }
                    }
                } else {
                    session.serverId = nil
                    session.serverConnectKey = nil
                }
            } catch let error as APIError where error.status == 404 {
                session.serverId = nil
                session.serverConnectKey = nil
            } catch {
                // 校验本身网络失败时不强制重建，保留原 id 让实际请求返回真实错误。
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
        }
        if let robot = session.robot, let serverId = session.serverId {
            let key = "\(robot.host)|\(robot.user)|\(robot.port)|\(robot.proxy ?? "")"
            if session.serverConnectKey != key {
                let payload: ServerSessionPayload = try await api.post(
                    "/api/connect",
                    body: ConnectBody(sessionId: serverId, host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy)
                )
                if let serverRobot = payload.session?.robot {
                    session.robot = serverRobot
                }
                session.serverConnectKey = key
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
        scenario: String? = nil
    ) {
        Task {
            await _startActionRun(action: action, mode: mode, params: params, approval: approval, scenario: scenario)
        }
    }

    func _startActionRun(
        action: String,
        mode: String?,
        params: RunParams?,
        approval: ApprovalBody?,
        scenario: String?
    ) async {
        guard let session = activeSession else { return }
        guard !hasRunningRun else {
            toast("已有任务在运行", "同一时间只允许一个机器人任务", tone: "warn")
            return
        }
        let needsRobot = !(action == "demo" || action == "visual")
        if needsRobot && session.robot == nil {
            toast("请先连接机器人", "登记地址后才能运行该任务", tone: "warn")
            openConnect()
            return
        }
        if needsRobot && attention?.ok != true {
            toast("ATTENTION 不可读取", "所有机器人操作已被阻止", tone: "fail")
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
                settings: RunSettings(concurrency: settings.concurrency)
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
            let run = RunRecord(
                id: response.runId,
                sessionLocalID: session.id,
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
                sessions[idx].lastPlan = nil
            }
            subscribeRun(runID: run.id, sessionLocalID: session.id)
            refreshRuntimeFlags()
        } catch let error as APIError {
            handleStartError(error)
        } catch {
            toast("启动失败", error.localizedDescription, tone: "fail")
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
            do {
                for try await event in self.api.runEvents(runID: runID) {
                    self.apply(event, runID: runID, sessionLocalID: sessionLocalID)
                    if event.type == "run-end" { break }
                }
            } catch {
                self.handleStreamFailure(runID: runID, message: error.localizedDescription)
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
                    updatePlanSafety(sessionLocalID: sessionLocalID, safety: safety)
                }
            }
        case "fatal":
            run.error = event.message ?? "运行失败"
        case "run-end":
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
    func registerPlan(run: RunRecord, data: RunData, sessionLocalID: String) {
        guard !run.demo, !run.confirmed else { return }
        if let plans = data.plans, let summary = data.planSummary, let idx = sessionIndex(sessionLocalID) {
            let snapshot = PlanSnapshot(
                at: Date(),
                host: sessions[idx].robot?.host,
                runID: run.id,
                plans: plans,
                planSummary: summary,
                recurrences: data.recurrences ?? [],
                safety: data.safety
            )
            sessions[idx].lastPlan = snapshot
        } else if let safety = data.safety {
            updatePlanSafety(sessionLocalID: sessionLocalID, safety: safety)
        }
    }

    func updatePlanSafety(sessionLocalID: String, safety: SafetyInfo) {
        guard let idx = sessionIndex(sessionLocalID), sessions[idx].lastPlan != nil else { return }
        sessions[idx].lastPlan?.safety = safety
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
            if let session = sessions.first(where: { $0.id == sessionLocalID }),
               let plan = session.lastPlan,
               plan.isFresh, !plan.readyPlans.isEmpty, !plan.blockedBySafety {
                approvalForm = ApprovalFormState()
                sheet = .approval
            } else {
                toast("计划不可执行", "没有可自动执行的安全计划", tone: "warn")
            }
        }
        if run.demo && run.status == "completed" {
            toast("演示完成", run.label, tone: "ok")
        }
        refreshRuntimeFlags()
        Task { await refreshStatus() }
    }
}

// MARK: - 审批执行

extension AppState {
    func requestApproval() {
        guard attention?.ok == true else {
            toast("ATTENTION 不可读取", "所有机器人操作已被阻止", tone: "fail")
            return
        }
        guard let session = activeSession, session.robot != nil else {
            toast("请先连接机器人", "", tone: "warn")
            openConnect()
            return
        }
        if let plan = session.lastPlan,
           plan.isFresh, !plan.readyPlans.isEmpty, !plan.blockedBySafety {
            approvalForm = ApprovalFormState()
            sheet = .approval
        } else {
            pendingApproval = true
            startActionRun(action: "workflow", mode: "plan")
        }
    }

    var approvalPlan: PlanSnapshot? {
        activeSession?.lastPlan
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
                toast("请填写立即停止方式", "至少 6 个字符；关闭网页/断开 SSH 不算停止", tone: "warn")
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
        sheet = nil
        startActionRun(action: "workflow", mode: "auto", approval: approval)
    }
}

// MARK: - 控制读

extension AppState {
    func requestControl(phase: String, jointId: Int?) {
        guard attention?.ok == true else {
            toast("ATTENTION 不可读取", "所有机器人操作已被阻止", tone: "fail")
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
        guard let run = runs.values.first(where: { $0.status == "running" }) else { return }
        sheet = nil
        runTasks[run.id]?.cancel()
        Task {
            do {
                let _: EmptyOK = try await api.post("/api/runs/\(run.id)/cancel")
            } catch {
                toast("取消失败", error.localizedDescription, tone: "fail")
            }
        }
        toast("已停止本地进程", "机器人端已排队的指令可能继续执行，请现场确认", tone: "warn")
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
