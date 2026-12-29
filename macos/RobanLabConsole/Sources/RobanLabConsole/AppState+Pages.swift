import Foundation
import AppKit

// MARK: - 路由

extension AppState {
    static let suggestionText = """
    我可以做这些事：
    · 只读自检：检查 22 个关节、BodyHub、相机、电池与日志
    · 修复计划：分组故障并查知识库，不动机器人
    · 自动修复 dry-run：完整演练，真正执行前需要二次确认
    · 零位标定 / 关节 ID 识别 / 视觉诊断

    也可以直接用 /selfcheck、/plan、/auto、/calibrate、/diagnose。
    """

    func navigate(_ page: Route) {
        route = page
        Task { await loadRouteData() }
    }

    func goCalibration(_ tab: CalTab) {
        calTab = tab
        navigate(.calibration)
    }

    func loadRouteData() async {
        switch route {
        case .kb:
            if kb == nil { await loadKB() }
        case .reports:
            if reports.isEmpty { await loadReports() }
            if reportID == nil, let first = reports.first {
                await loadReport(id: first.id)
            }
        case .calibration:
            if calibrationData == nil { await loadCalibration() }
        default:
            break
        }
    }
}

// MARK: - 输入分发（与 app.js 的 handleSend 对齐）

extension AppState {
    func sendComposerMessage() {
        let text = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !pendingImages.isEmpty else { return }
        guard !hasRunningRun else {
            toast("已有任务在运行", "请等待当前运行结束", tone: "warn")
            return
        }
        guard !modelBusy else {
            toast("模型正在回复", "请先等回复结束或停止", tone: "warn")
            return
        }
        guard !autoConnectingMessage else {
            toast("正在验证机器人连接", "请稍候", tone: "warn")
            return
        }
        composerText = ""
        if !pendingImages.isEmpty {
            let images = pendingImages
            pendingImages = []
            diagnosis.images.append(contentsOf: images)
            if !text.isEmpty {
                diagnosis.description = diagnosis.description.isEmpty
                    ? text
                    : diagnosis.description + "\n" + text
            }
            route = .diagnosis
            return
        }
        guard let sessionID = activeSessionID else { return }
        appendToSession(sessionID, .user(text))
        setSessionTitleFromText(text)
        if text.hasPrefix("/") {
            executeSlash(text)
            return
        }
        if text.range(of: "模型设置|接入模型|API\\s*Key|apiKey", options: [.regularExpression, .caseInsensitive]) != nil {
            sheet = .model
            return
        }
        if modelStatus?.isConfigured == true {
            // 与 Web/Windows 一致：描述故障且消息带机器人 IP 时，先只读 SSH 验证并自动连接（可多个 IP），
            // 之后的对话历史会把 IP 脱敏，模型只拿到机器人别名。
            let current = sessions.first { $0.id == sessionID }?.robots ?? []
            let hosts = AppState.extractIPv4s(text).filter { host in
                !current.contains { $0.host == host }
            }
            if !hosts.isEmpty, AppState.looksLikeProblem(text) {
                autoConnectingMessage = true
                toast("正在验证消息中的机器人地址", "\(hosts.joined(separator: "、")) · 只读 SSH 校验", tone: "info")
                Task {
                    await autoConnectHostsFromMessage(hosts)
                    self.autoConnectingMessage = false
                    self.sendModelChat(text)
                }
            } else {
                sendModelChat(text)
            }
            return
        }
        let intent = Intents.infer(text)
        Task { await handle(intent) }
    }

    func executeSlash(_ text: String) {
        let name = String(text.dropFirst().split(separator: " ").first ?? "")
        if name == "probe" {
            startActionRun(action: "workflow", mode: "probe")
            return
        }
        guard let command = Intents.command(named: name) else {
            appendNote("未知命令 /\(name)。可以试试 /selfcheck、/plan、/auto、/calibrate、/diagnose。")
            return
        }
        switch command.run {
        case "selfcheck":
            startActionRun(action: "workflow", mode: "selfcheck")
        case "plan":
            startActionRun(action: "workflow", mode: "plan")
        case "auto":
            startActionRun(action: "workflow", mode: "auto")
        case "approval":
            requestApproval()
        case "calibrate":
            goCalibration(.calibrate)
        case "identify":
            goCalibration(.identify)
        case "diagnosis":
            navigate(.diagnosis)
        case "reports":
            navigate(.reports)
        case "kb":
            navigate(.kb)
        case "safety":
            navigate(.safety)
        case "connect":
            openConnect()
        case "demo":
            startActionRun(action: "demo", scenario: "camera")
        case "model":
            sheet = .model
        default:
            appendNote("未实现的命令 /\(name)")
        }
    }

    func handle(_ intent: Intent) async {
        switch intent.kind {
        case .workflow:
            let mode = intent.mode ?? "selfcheck"
            if intent.requiresRobot, activeSession?.robot == nil {
                openConnect(pendingIntent: intent)
                return
            }
            startActionRun(action: "workflow", mode: mode)
        case .approval:
            requestApproval()
        case .navigate:
            if intent.page == "calibration" {
                let tab = CalTab(rawValue: intent.tab ?? "calibrate") ?? .calibrate
                goCalibration(tab)
            } else if let page = intent.page.flatMap(Route.init(rawValue:)) {
                navigate(page)
            }
        case .connect:
            openConnect()
        case .demo:
            startActionRun(action: "demo", scenario: "camera")
        case .model:
            sheet = .model
        case .cancel:
            requestCancelRun()
        case .chat:
            appendNote("你好！我是本地诊断助手。\n\n" + Self.suggestionText)
        default:
            appendNote(Self.suggestionText)
        }
    }
}

// MARK: - 只读数据

extension AppState {
    func loadKB(force: Bool = false) async {
        if kb != nil && !force { return }
        do {
            let payload: KBPayload = try await api.get("/api/kb")
            kb = payload
        } catch {
            toast("知识库加载失败", error.localizedDescription, tone: "fail")
        }
    }

    func loadReports(force: Bool = false) async {
        do {
            let payload: ReportsPayload = try await api.get("/api/reports")
            reports = payload.reports
        } catch {
            toast("报告加载失败", error.localizedDescription, tone: "fail")
        }
    }

    func loadReport(id: String) async {
        reportID = id
        reportContent = nil
        do {
            let payload: ReportContent = try await api.get(
                "/api/report",
                query: [URLQueryItem(name: "id", value: id)]
            )
            if reportID == id {
                reportContent = payload
            }
        } catch {
            toast("报告读取失败", error.localizedDescription, tone: "fail")
        }
    }

    func loadCalibration(force: Bool = false) async {
        if calibrationData != nil && !force { return }
        do {
            let payload: CalibrationPayload = try await api.get("/api/calibration")
            calibrationData = payload
        } catch {
            toast("标定产物加载失败", error.localizedDescription, tone: "fail")
        }
    }

    func openArtifact(path: String) {
        artifactPath = path
        artifactText = ""
        artifactError = nil
        sheet = .artifact
        Task {
            do {
                let payload: ArtifactContent = try await api.get(
                    "/api/artifact",
                    query: [URLQueryItem(name: "path", value: path)]
                )
                artifactPath = payload.path ?? path
                artifactText = payload.text ?? ""
            } catch {
                artifactError = error.localizedDescription
            }
        }
    }

    func openCase(_ item: KBCase) {
        selectedCase = item
        sheet = .caseDetail
    }

    func refreshKBPayload() {
        Task { await loadKB(force: true) }
    }

    func copyToPasteboard(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        toast("已复制", "", tone: "ok")
    }
}

// MARK: - 零位标定

extension AppState {
    func submitCalibration() {
        guard attention?.ok == true else {
            toast("ATTENTION 不可读取", "所有机器人操作已被阻止", tone: "fail")
            return
        }
        guard activeSession?.robot != nil else {
            toast("请先连接机器人", "", tone: "warn")
            openConnect()
            return
        }
        guard let expected = Double(calibrationForm.expectedAngle) else {
            toast("请填写期望角度", "", tone: "warn")
            return
        }
        var params = RunParams()
        params.jointId = calibrationForm.jointId
        params.layer = calibrationForm.layer
        params.expectedAngle = expected
        params.sign = calibrationForm.sign
        if !calibrationForm.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            params.note = calibrationForm.note
        }
        if !calibrationForm.capture.isEmpty {
            params.capture = calibrationForm.capture
        } else {
            guard let actual = Double(calibrationForm.actualAngle) else {
                toast("请填写实际角度或选择 capture JSON", "", tone: "warn")
                return
            }
            params.actualAngle = actual
        }
        startActionRun(action: "calibration", params: params)
    }

    func submitCalibrationVerify() {
        guard attention?.ok == true else {
            toast("ATTENTION 不可读取", "所有机器人操作已被阻止", tone: "fail")
            return
        }
        guard activeSession?.robot != nil else {
            toast("请先连接机器人", "", tone: "warn")
            openConnect()
            return
        }
        guard let joint = Int(calVerifyJoint), joint >= 1, joint <= 22 else {
            toast("关节 ID 必须是 1–22", "", tone: "warn")
            return
        }
        guard let offset = Double(calVerifyOffset) else {
            toast("请填写期望 offset", "", tone: "warn")
            return
        }
        var params = RunParams()
        params.jointId = joint
        params.expectedOffset = offset
        startActionRun(action: "calibration-verify", params: params)
    }

    func startIdentify(phase: String) {
        let joint = Int(identifyJoint)
        requestControl(phase: phase, jointId: phase == "zero" ? joint : nil)
    }
}

// MARK: - 视觉诊断

extension AppState {
    func submitVisualDiagnosis() {
        guard !diagnosis.submitting else { return }
        let description = diagnosis.description.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !description.isEmpty || !diagnosis.images.isEmpty else {
            toast("请填写描述或添加一张图片", "", tone: "warn")
            return
        }
        diagnosis.submitting = true
        Task {
            defer { diagnosis.submitting = false }
            var imagePaths: [String] = []
            for image in diagnosis.images {
                do {
                    let path = try await uploadImage(image)
                    imagePaths.append(path)
                } catch {
                    toast("图片上传失败", "\(image.name)：\(error.localizedDescription)", tone: "fail")
                    return
                }
            }
            var observationPath: String?
            if hasObservations() {
                do {
                    observationPath = try await saveObservations(buildObservations())
                } catch {
                    toast("观察保存失败", error.localizedDescription, tone: "fail")
                    return
                }
            }
            var params = RunParams()
            if !description.isEmpty { params.description = description }
            params.part = diagnosis.part
            if !diagnosis.since.isEmpty { params.since = diagnosis.since }
            if !diagnosis.recent.isEmpty { params.recent = diagnosis.recent }
            if !diagnosis.error.isEmpty { params.error = diagnosis.error }
            if !imagePaths.isEmpty { params.images = imagePaths }
            if let observationPath { params.observations = observationPath }
            startActionRun(action: "visual", params: params)
            Task { await loadCalibration(force: true) }
        }
    }

    private func uploadImage(_ image: PickedImage) async throws -> String {
        let payload: UploadResponse = try await api.post(
            "/api/uploads",
            body: UploadBody(name: image.name, mime: image.mime, data: image.dataURL)
        )
        guard let path = payload.path else {
            throw APIError(message: "上传未返回路径", status: nil, code: nil)
        }
        return path
    }

    private func saveObservations(_ observations: [String: JSONValue]) async throws -> String {
        let payload: ObservationsResponse = try await api.post(
            "/api/observations",
            body: ObservationsBody(observations: observations)
        )
        guard let path = payload.path else {
            throw APIError(message: "观察未返回路径", status: nil, code: nil)
        }
        return path
    }

    func hasObservations() -> Bool {
        if !observationStrings().isEmpty { return true }
        return !splitLines(diagnosis.obsFacts).isEmpty || !splitLines(diagnosis.obsUncertain).isEmpty
    }

    func buildObservations() -> [String: JSONValue] {
        var obs: [String: JSONValue] = [:]
        for (key, value) in observationStrings() {
            obs[key] = .string(value)
        }
        let facts = splitLines(diagnosis.obsFacts)
        if !facts.isEmpty { obs["visibleFacts"] = .array(facts.map { .string($0) }) }
        let uncertain = splitLines(diagnosis.obsUncertain)
        if !uncertain.isEmpty { obs["uncertainties"] = .array(uncertain.map { .string($0) }) }
        return obs
    }

    private func observationStrings() -> [String: String] {
        var result: [String: String] = [:]
        func put(_ key: String, _ value: String) {
            let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty { result[key] = clean }
        }
        put("scene", diagnosis.obsScene)
        put("robotPose", diagnosis.obsRobotPose)
        put("affectedPart", diagnosis.obsAffectedPart)
        put("cables", diagnosis.obsCables)
        put("connectors", diagnosis.obsConnectors)
        put("leds", diagnosis.obsLeds)
        put("screenText", diagnosis.obsScreenText)
        put("damage", diagnosis.obsDamage)
        return result
    }

    private func splitLines(_ text: String) -> [String] {
        text
            .components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    func addDiagnosisImages(data: Data, name: String) {
        let ext = (name as NSString).pathExtension.lowercased()
        let mime: String
        switch ext {
        case "png": mime = "image/png"
        case "jpg", "jpeg": mime = "image/jpeg"
        case "webp": mime = "image/webp"
        default:
            toast("不支持的图片格式", "只支持 PNG / JPEG / WebP", tone: "warn")
            return
        }
        diagnosis.images.append(PickedImage(name: name, mime: mime, data: data))
    }
}
