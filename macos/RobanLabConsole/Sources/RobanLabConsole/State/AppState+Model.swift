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

    func buildModelHistory(fallbackText: String) -> [ChatMessageIn] {
        guard let session = activeSession else {
            return [ChatMessageIn(role: "user", content: fallbackText)]
        }
        var items: [ChatMessageIn] = []
        for item in session.messages {
            switch item.body {
            case .user(let text):
                let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    items.append(ChatMessageIn(role: "user", content: Fmt.truncate(clean, 6000)))
                }
            case .model(let message):
                let clean = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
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
            items.append(ChatMessageIn(role: "user", content: Fmt.truncate(fallbackText, 6000)))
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
        context["connected"] = .bool(activeSession?.robot != nil)
        if let model = modelStatus?.model {
            context["model"] = .string(model)
        }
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
            updateModelMessage(id: messageID) { message in
                message.proposal = ProposalInfo(
                    action: event.action ?? "",
                    label: event.label,
                    button: event.button,
                    safe: event.safe,
                    reason: event.reason,
                    description: params?["description"]?.stringValue,
                    targetPath: params?["targetPath"]?.stringValue,
                    edits: CodeEdit.list(from: params?["edits"])
                )
            }
        case "notice":
            updateModelMessage(id: messageID) { $0.notices.append(event.text ?? "") }
        case "error":
            updateModelMessage(id: messageID) { $0.error = event.message ?? "模型调用失败" }
        case "done":
            updateModelMessage(id: messageID) { $0.streaming = false }
            modelBusy = false
        default:
            break
        }
    }

    /// 模型动作卡：只进入客户端安全流程，不会直接执行。
    func runProposal(_ proposal: ProposalInfo) async {
        switch proposal.action {
        case "selfcheck":
            await _startActionRun(action: "workflow", mode: "selfcheck", params: nil, approval: nil, scenario: nil)
        case "plan":
            await _startActionRun(action: "workflow", mode: "plan", params: nil, approval: nil, scenario: nil)
        case "auto_dry_run":
            await _startActionRun(action: "workflow", mode: "auto", params: nil, approval: nil, scenario: nil)
        case "repair_confirm":
            requestApproval()
        case "code_repair":
            await openCodeRepair(proposal)
        case "calibration":
            goCalibration(.calibrate)
        case "identify":
            goCalibration(.identify)
        case "visual_diagnosis":
            if let description = proposal.description, !description.isEmpty {
                diagnosis.description = description
            }
            navigate(.diagnosis)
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
        default:
            break
        }
    }
}
