import Foundation

// MARK: - 模型配置

extension AppState {
    func saveModelConfig(apiKey: String, baseUrl: String, model: String) async {
        do {
            let payload: ModelStatusPayload = try await api.post(
                "/api/model/config",
                body: ModelConfigBody(
                    baseUrl: baseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                    model: model.trimmingCharacters(in: .whitespacesAndNewlines),
                    apiKey: apiKey.isEmpty ? nil : apiKey
                )
            )
            modelStatus = payload.model
            toast("模型配置已保存", "API Key 只保存在本地服务进程内存", tone: "ok")
            await testModelConnection()
        } catch {
            toast("保存失败", error.localizedDescription, tone: "fail")
        }
    }

    func testModelConnection() async {
        do {
            let payload: ModelTestPayload = try await api.post("/api/model/test")
            modelTest = payload.test
            if let model = payload.model { modelStatus = model }
            let latency = payload.test?.latencyMs ?? 0
            toast("连通成功", "\(payload.test?.provider ?? "") \(payload.test?.model ?? "") · \(Int(latency)) ms", tone: "ok")
        } catch {
            toast("连通失败", error.localizedDescription, tone: "fail")
        }
    }

    func clearModelKey() async {
        do {
            let payload: ModelStatusPayload = try await api.post("/api/model/clear")
            modelStatus = payload.model
            modelTest = nil
            toast("内存密钥已清除", "如设置了环境变量密钥会回退到环境变量", tone: "ok")
        } catch {
            toast("清除失败", error.localizedDescription, tone: "fail")
        }
    }
}

// MARK: - 模型对话

extension AppState {
    func sendModelChat(_ text: String) {
        guard let model = modelStatus, model.isConfigured else {
            sheet = .model
            return
        }
        guard !modelBusy else {
            toast("模型正在回复", "请等上一轮结束或先停止", tone: "warn")
            return
        }
        guard let session = activeSession else { return }

        let messageID = UUID().uuidString
        appendToSession(session.id, .model(ModelMessage(id: messageID, streaming: true)))
        modelBusy = true
        streamingModelMessageID = messageID

        let history = buildModelHistory(fallbackText: text)
        let context = buildModelContext()
        let sessionID = session.id

        modelTask = Task { [weak self] in
            guard let self else { return }
            do {
                let serverSessionId = try? await self.ensureServerSessionReady(sessionID)
                let body = ChatRequestBody(sessionId: serverSessionId, messages: history, context: context)
                for try await event in self.api.chat(body) {
                    self.applyChat(event, messageID: messageID)
                    if event.type == "done" { break }
                }
            } catch {
                self.updateModelMessage(id: messageID) { message in
                    if message.streaming {
                        message.error = error.localizedDescription
                    }
                }
            }
            self.updateModelMessage(id: messageID) { message in
                message.streaming = false
            }
            self.modelBusy = false
            self.streamingModelMessageID = nil
            self.modelTask = nil
        }
    }

    func stopModelChat() {
        modelTask?.cancel()
        modelTask = nil
        if let id = streamingModelMessageID {
            updateModelMessage(id: id) { message in
                if message.streaming {
                    message.notices.append("已停止（模型没有执行任何机器人动作）")
                    message.streaming = false
                }
            }
        }
        streamingModelMessageID = nil
        modelBusy = false
    }

    func updateModelMessage(id: String, _ body: (inout ModelMessage) -> Void) {
        guard let sessionIdx = activeSessionIndex else { return }
        guard let msgIdx = sessions[sessionIdx].messages.firstIndex(where: {
            if case .model(let message) = $0.body { return message.id == id }
            return false
        }) else { return }
        if case .model(var message) = sessions[sessionIdx].messages[msgIdx].body {
            body(&message)
            sessions[sessionIdx].messages[msgIdx].body = .model(message)
        }
    }

    /// 与 Web/Windows 客户端一致：发给模型的对话历史与回喂文本里，IPv4 一律脱敏。
    /// 机器人地址只由服务端会话持有，模型只看到别名（robot-1、robot-2…）。
    static func redactModelIps(_ text: String) -> String {
        text.replacingOccurrences(
            // ICU 的 \b 把中文也当作单词字符：用数字/点号 lookaround，中文紧邻 IP 时同样能脱敏。
            of: #"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])"#,
            with: "[REDACTED_IP]",
            options: .regularExpression
        )
    }

    func buildModelHistory(fallbackText: String) -> [ChatMessageIn] {
        guard let session = activeSession else {
            return [ChatMessageIn(role: "user", content: AppState.redactModelIps(Fmt.truncate(fallbackText, 6000)))]
        }
        var items: [ChatMessageIn] = []
        for item in session.messages {
            switch item.body {
            case .user(let text):
                let clean = AppState.redactModelIps(text.trimmingCharacters(in: .whitespacesAndNewlines))
                if !clean.isEmpty {
                    items.append(ChatMessageIn(role: "user", content: Fmt.truncate(clean, 6000)))
                }
            case .model(let message):
                var clean = AppState.redactModelIps(message.text.trimmingCharacters(in: .whitespacesAndNewlines))
                if !message.widgets.isEmpty {
                    let kinds = message.widgets.map(\.kindLabel).joined(separator: "、")
                    let note = "[已向用户展示活动窗口：\(kinds)]"
                    clean = clean.isEmpty ? note : clean + "\n" + note
                }
                if !clean.isEmpty, message.error == nil {
                    items.append(ChatMessageIn(role: "assistant", content: Fmt.truncate(clean, 6000)))
                }
            default:
                break
            }
        }
        if items.count > 16 {
            items = Array(items.suffix(16))
        }
        while let first = items.first, first.role != "user" {
            items.removeFirst()
        }
        if items.last?.role != "user" {
            items.append(ChatMessageIn(role: "user", content: AppState.redactModelIps(Fmt.truncate(fallbackText, 6000))))
        }
        return items
    }

    /// 只给模型最小上下文：ATTENTION 状态与哈希、是否连接、最近一次运行的少量只读状态。
    /// 明确不包含机器人 IP / 主机名 / 用户名 / 端口。
    func buildModelContext() -> [String: JSONValue] {
        var context: [String: JSONValue] = [:]
        context["attention_ok"] = .bool(attention?.ok == true)
        if let sha = attention?.sha256 {
            context["attention_sha256"] = .string(sha)
        }
        let robots = activeSession?.robots ?? []
        context["connected"] = .bool(!robots.isEmpty)
        context["robotCount"] = .number(Double(robots.count))
        // 只提供别名与状态；不包含 host / 用户名 / 端口。服务端也会用会话内真实列表覆盖。
        context["robots"] = .array(robots.enumerated().map { index, robot in
            .object([
                "alias": .string(robot.displayAlias),
                "primary": .bool(index == 0),
                "sshOk": .bool(robot.sshOk == true)
            ])
        })
        if let model = modelStatus?.model {
            context["model"] = .string(model)
        }
        // 本客户端支持模型在回答中嵌入可交互活动窗口（render_widget）。
        context["supportsWidgets"] = .bool(true)
        if let run = latestCompletedRun {
            let data = run.result ?? run.data
            if let probe = data.probe {
                if let robotModel = probe.robotModel { context["robotModel"] = .string(robotModel) }
                if let state = probe.bodyhubState { context["bodyhubState"] = .string(state) }
            }
            context["lastRun"] = .object([
                "label": .string(run.label),
                "status": .string(run.status),
                "action": .string(run.action)
            ])
        }
        return context
    }

    func applyChat(_ event: ChatEvent, messageID: String) {
        switch event.type {
        case "start":
            break
        case "delta":
            updateModelMessage(id: messageID) { $0.text += event.text ?? "" }
        case "thinking":
            updateModelMessage(id: messageID) { $0.thinking += event.text ?? "" }
        case "tool_start":
            updateModelMessage(id: messageID) {
                $0.tools.append(
                    ToolTraceItem(
                        name: event.name ?? "tool",
                        label: event.label ?? event.name ?? "工具",
                        ok: nil,
                        summary: nil
                    )
                )
            }
        case "tool_done":
            updateModelMessage(id: messageID) { message in
                if let idx = message.tools.lastIndex(where: { $0.name == (event.name ?? "") && $0.ok == nil }) {
                    message.tools[idx].ok = event.ok
                    message.tools[idx].summary = event.summary
                }
            }
        case "proposal":
            let params = event.params?.objectValue
            let proposal = ProposalInfo(
                action: event.action ?? "",
                label: event.label,
                button: event.button,
                safe: event.safe,
                reason: event.reason,
                description: params?["description"]?.stringValue,
                targetPath: params?["targetPath"]?.stringValue,
                edits: CodeEdit.list(from: params?["edits"]),
                command: params?["command"]?.stringValue,
                robot: params?["robot"]?.stringValue,
                planId: params?["planId"]?.stringValue,
                mode: params?["mode"]?.stringValue,
                taskMode: params?["taskMode"]?.stringValue,
                instruction: params?["instruction"]?.stringValue,
                params: event.params
            )
            updateModelMessage(id: messageID) { message in
                message.proposal = proposal
            }
            autoFollowProposal(proposal, messageID: messageID)
        case "widget":
            guard let widget = event.widget, widget.isSupported else { break }
            updateModelMessage(id: messageID) { message in
                if !message.widgets.contains(where: { $0.id == widget.id }) {
                    message.widgets.append(widget)
                }
            }
        case "notice":
            updateModelMessage(id: messageID) { $0.notices.append(event.text ?? "") }
        case "error":
            updateModelMessage(id: messageID) { $0.error = event.message ?? "模型调用失败" }
        case "done":
            updateModelMessage(id: messageID) { $0.streaming = false }
            modelBusy = false
            // 模型这一轮没有提议任何动作：自动跟随到此结束，交回用户。
            if agentFollowActive, !agentFollowAwaitingRun {
                stopAgentFollow("模型没有提议下一个动作")
            }
        default:
            break
        }
    }

    /// 自动跟随：模型提议的安全动作直接交给客户端安全流程运行，运行结束后把结果回喂
    /// 给模型继续判断（回喂发生在 AppState+Runs 的 finalize）。需要确认、需要输入或
    /// 页面跳转类动作仍留给用户，并停止本轮跟随。
    func autoFollowProposal(_ proposal: ProposalInfo, messageID: String) {
        guard autoFollowEnabled else { return }
        let label = proposal.label ?? proposal.action
        guard proposal.safe != false else {
            stopAgentFollow("「\(label)」会接触机器人或改文件，需要你点击确认")
            return
        }
        guard AppState.autoFollowActions.contains(proposal.action) else {
            stopAgentFollow("「\(label)」需要填写内容或跳转页面，已交回给你")
            return
        }
        guard agentFollowRound < AppState.maxAgentFollowRounds else {
            stopAgentFollow("已自动运行 \(AppState.maxAgentFollowRounds) 轮，接下来由你决定")
            return
        }
        agentFollowRound += 1
        agentFollowActive = true
        agentFollowAwaitingRun = true
        agentFollowSessionID = activeSession?.id
        updateModelMessage(id: messageID) {
            $0.notices.append("自动跟随（\(agentFollowRound)/\(AppState.maxAgentFollowRounds)）：自动运行「\(label)」，结束后把结果交回模型判断下一步")
        }
        Task { await runProposal(proposal) }
    }

    /// 把一次运行结果作为新的一轮用户消息回喂给拥有这次运行的会话，让它自主判断下一步。
    /// 等待期间保持 agentFollowAwaitingRun=true，避免另一轮流式回复的 done 事件误判「模型没有提议动作」。
    func sendAgentFollowUp(_ text: String) {
        let ownerID = agentFollowSessionID ?? activeSession?.id
        guard agentFollowActive, let ownerID, sessions.contains(where: { $0.id == ownerID }) else {
            agentFollowAwaitingRun = false
            return
        }
        appendToSession(ownerID, .user(text))
        guard modelStatus?.isConfigured == true else {
            stopAgentFollow("模型未接入，结果无法交回给它判断")
            return
        }
        guard !modelBusy else {
            // 模型仍在上一轮流式回复中：等它结束后再回喂，避免这一轮结果丢失。
            Task {
                for _ in 0..<40 {
                    if !modelBusy { break }
                    try? await Task.sleep(nanoseconds: 500_000_000)
                }
                guard agentFollowActive, agentFollowSessionID == ownerID else {
                    agentFollowAwaitingRun = false
                    return
                }
                agentFollowAwaitingRun = false
                sendModelChat(text)
            }
            return
        }
        agentFollowAwaitingRun = false
        sendModelChat(text)
    }

    /// 模型动作卡：只进入客户端安全流程，不会直接执行。
    func runProposal(_ proposal: ProposalInfo) async {
        let robot = proposal.robot
        switch proposal.action {
        case "selfcheck":
            await _startActionRun(action: "workflow", mode: "selfcheck", params: nil, approval: nil, scenario: nil, robot: robot)
        case "plan":
            await _startActionRun(action: "workflow", mode: "plan", params: nil, approval: nil, scenario: nil, robot: robot)
        case "auto_dry_run":
            await _startActionRun(action: "workflow", mode: "auto", params: nil, approval: nil, scenario: nil, robot: robot)
        case "repair_confirm":
            requestApproval(robotAlias: robot)
        case "code_repair":
            await openCodeRepair(proposal)
        case "exec_confirm":
            openExecConfirm(proposal)
        case "calibration":
            goCalibration(.calibrate)
        case "identify":
            goCalibration(.identify)
        case "visual_diagnosis":
            if let description = proposal.description, !description.isEmpty {
                diagnosis.description = description
            }
            navigate(.diagnosis)
        case "motion_test":
            navigate(.motion)
        case "motion_fault_review":
            route = .motion
            await handleMotionProposal(params: proposal.params, fallbackReason: proposal.reason ?? "")
        case "demo":
            await _startActionRun(action: "demo", mode: nil, params: nil, approval: nil, scenario: "camera")
        case "connect_robot":
            openConnect()
        case "open_kb":
            navigate(.kb)
        case "open_reports":
            navigate(.reports)
        case "open_safety":
            navigate(.safety)
        case "fleet_manage":
            navigate(.fleet)
        default:
            break
        }
    }
}
