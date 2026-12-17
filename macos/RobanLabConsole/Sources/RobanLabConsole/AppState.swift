import Foundation
import Combine
import AppKit

@MainActor
final class AppState: ObservableObject {
    // 设置与连接
    @Published var settings: AppSettings
    @Published var connectedToServer = false
    @Published var serverError: String?
    @Published var serverLaunching = false

    // 只读数据
    @Published var status: StatusInfo?
    @Published var attention: AttentionInfo?
    @Published var modelStatus: ModelStatus?
    @Published var modelTest: ModelTestInfo?
    @Published var kb: KBPayload?
    @Published var reports: [ReportMeta] = []
    @Published var reportContent: ReportContent?
    @Published var reportID: String?
    @Published var calibrationData: CalibrationPayload?
    @Published var artifactPath = ""
    @Published var artifactText = ""
    @Published var artifactError: String?

    // 会话与运行
    @Published var sessions: [LocalSession] = []
    @Published var activeSessionID: String?
    @Published var runs: [String: RunRecord] = [:]
    @Published var currentRunID: String?

    // 路由与 UI
    @Published var route: Route = .chat
    @Published var calTab: CalTab = .calibrate
    @Published var composerText = ""
    @Published var pendingImages: [PickedImage] = []
    @Published var sheet: SheetKind?
    @Published var toasts: [Toast] = []
    @Published var inspectorVisible = true
    @Published var composerFocusToken = 0

    // 连接表单
    @Published var connectHost = ""
    @Published var connectUser = ""
    @Published var connectPort = ""
    @Published var connectProxy = ""
    @Published var connectAck = false
    @Published var pendingConnectVerify = false

    // 审批 / 控制读
    @Published var approvalForm = ApprovalFormState()
    @Published var pendingApproval = false
    @Published var controlRequest: ControlRequest?
    @Published var controlChecked = false

    // 页面状态
    @Published var kbQuery = ""
    @Published var kbSegment = "all"
    @Published var selectedCase: KBCase?
    @Published var reportFilter = "all"
    @Published var reportQuery = ""
    @Published var calibrationForm = CalibrationFormState()
    @Published var calVerifyJoint = "7"
    @Published var calVerifyOffset = ""
    @Published var calResult: RunData?
    @Published var identifyResult: RunData?
    @Published var identifyJoint = ""
    @Published var diagnosis = DiagnosisFormState()

    // 模型
    @Published var modelBusy = false

    // 内部（跨文件扩展使用，internal）
    var api: APIClient
    var runTasks: [String: Task<Void, Never>] = [:]
    var modelTask: Task<Void, Never>?
    var streamingModelMessageID: String?
    var connectIntent: Intent?
    var didAutoStartServer = false

    init() {
        let loaded = AppSettings.load()
        settings = loaded
        api = APIClient(baseURL: URL(string: loaded.serverURL) ?? URL(string: "http://127.0.0.1:8790")!)
        createSession()
    }

    // MARK: - 计算属性

    var palette: Palette { settings.theme == "light" ? .light : .dark }

    var activeSession: LocalSession? {
        guard let activeSessionID else { return nil }
        return sessions.first { $0.id == activeSessionID }
    }

    var activeSessionIndex: Int? {
        guard let activeSessionID else { return nil }
        return sessions.firstIndex { $0.id == activeSessionID }
    }

    var hasRunningRun: Bool {
        runs.values.contains { $0.status == "running" }
    }

    var currentRun: RunRecord? {
        guard let currentRunID else { return nil }
        return runs[currentRunID]
    }

    var latestCompletedRun: RunRecord? {
        runs.values
            .filter { $0.sessionLocalID == activeSessionID && $0.status == "completed" }
            .max { $0.startedAt < $1.startedAt }
    }

    func sessionIndex(_ id: String) -> Int? {
        sessions.firstIndex { $0.id == id }
    }

    /// 同步给 AppDelegate 的退出流程使用（是否仍有运行中的任务、当前服务地址）。
    func refreshRuntimeFlags() {
        AppRuntime.hasActiveRun = runs.values.contains { $0.status == "running" }
        AppRuntime.serverURL = api.baseURL
    }

    // MARK: - 启动

    func boot() async {
        if sessions.isEmpty { createSession() }
        refreshRuntimeFlags()
        await refreshAll()
        if !connectedToServer {
            // 双击启动时自动拉起本地服务，避免用户先去开终端。
            await autoStartLocalServer()
        }
        await loadRouteData()
    }

    func refreshAll() async {
        await refreshStatus()
        await loadAttention()
        await loadModelStatus()
    }

    // MARK: - 状态

    func refreshStatus() async {
        do {
            let payload: StatusInfo = try await api.get("/api/status")
            status = payload
            connectedToServer = true
            serverError = nil
            if let model = payload.model { modelStatus = model }
        } catch {
            connectedToServer = false
            serverError = error.localizedDescription
        }
    }

    func loadAttention() async {
        do {
            let payload: AttentionInfo = try await api.get("/api/attention")
            attention = payload
        } catch {
            attention = AttentionInfo(
                ok: false,
                path: "ATTENTION/ATTENTION.md",
                markdown: "",
                sha256: nil,
                bytes: nil,
                loadedAt: nil,
                error: error.localizedDescription
            )
        }
    }

    func loadModelStatus() async {
        do {
            let payload: ModelStatusPayload = try await api.get("/api/model")
            modelStatus = payload.model
        } catch {
            // 状态读取失败不打断启动
        }
    }

    // MARK: - 设置

    func saveSettings() {
        settings.sanitize()
        settings.save()
        if let url = URL(string: settings.serverURL) {
            api.updateBaseURL(url)
        }
        refreshRuntimeFlags()
        toast("设置已保存", "", tone: "ok")
        Task { await refreshAll() }
    }

    func resetSettings() {
        let repoPath = settings.repoPath
        settings = AppSettings()
        settings.repoPath = repoPath
        settings.save()
        if let url = URL(string: settings.serverURL) {
            api.updateBaseURL(url)
        }
        toast("已恢复默认设置", "机器人 IP 不在偏好中，无需清除", tone: "ok")
    }

    func toggleTheme() {
        settings.theme = settings.theme == "light" ? "dark" : "light"
        settings.save()
    }

    /// 按优先级探测仓库根目录：用户设置 → .app/可执行文件所在位置向上 → 构建期固化路径。
    func resolveRepoPath() -> String? {
        let fm = FileManager.default
        var candidates: [String] = []
        if !settings.repoPath.isEmpty {
            candidates.append(settings.repoPath)
        }
        var bundleURL = Bundle.main.bundleURL
        for _ in 0..<8 {
            candidates.append(bundleURL.path)
            bundleURL.deleteLastPathComponent()
        }
        candidates.append(BuildDefaults.repoRoot)
        for path in candidates where !path.isEmpty {
            if fm.fileExists(atPath: path + "/client/server.js") {
                return path
            }
        }
        return nil
    }

    @discardableResult
    func rememberRepo(_ repo: String) -> String {
        if settings.repoPath != repo {
            settings.repoPath = repo
            settings.save()
        }
        return repo
    }

    func launchLocalServer() {
        guard !serverLaunching else { return }
        guard let repo = resolveRepoPath() else {
            toast("未找到仓库路径", "请在设置里填写 RobanLab_Doctor 的根目录", tone: "warn")
            return
        }
        rememberRepo(repo)
        serverLaunching = true
        do {
            try ServerLauncher.launch(repoPath: repo, serverURL: settings.serverURL)
        } catch {
            serverLaunching = false
            toast("启动失败", error.localizedDescription, tone: "fail")
            return
        }
        Task { await waitForServer(repo: repo) }
    }

    func autoStartLocalServer() async {
        guard !didAutoStartServer else { return }
        didAutoStartServer = true
        guard let repo = resolveRepoPath() else {
            serverError = "未找到仓库路径：请在设置里填写仓库根目录后点“启动本地服务”。"
            return
        }
        rememberRepo(repo)
        serverLaunching = true
        do {
            try ServerLauncher.launch(repoPath: repo, serverURL: settings.serverURL)
        } catch {
            serverLaunching = false
            toast("无法自动启动本地服务", error.localizedDescription, tone: "warn")
            return
        }
        await waitForServer(repo: repo)
    }

    func waitForServer(repo: String) async {
        var ready = false
        for _ in 0..<40 {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if await ServerLauncher.ping(baseURL: api.baseURL) {
                ready = true
                break
            }
        }
        await refreshAll()
        serverLaunching = false
        if ready {
            toast("本地服务已启动", repo, tone: "ok")
        } else {
            toast("本地服务未响应", "请检查 node 与仓库路径，或在设置里手动启动", tone: "fail")
        }
    }

    // MARK: - 会话

    func createSession(title: String? = nil) {
        let session = LocalSession(
            id: "session-\(UUID().uuidString)",
            serverId: nil,
            serverConnectKey: nil,
            title: title ?? "新的诊断会话",
            createdAt: Date(),
            updatedAt: Date(),
            robot: nil,
            status: "idle",
            messages: [],
            lastPlan: nil
        )
        sessions.insert(session, at: 0)
        activeSessionID = session.id
    }

    func selectSession(_ id: String) {
        guard sessions.contains(where: { $0.id == id }) else { return }
        if modelBusy { stopModelChat() }
        activeSessionID = id
        if let idx = sessionIndex(id) {
            sessions[idx].updatedAt = Date()
        }
    }

    func deleteSession(_ id: String) {
        sessions.removeAll { $0.id == id }
        if activeSessionID == id {
            activeSessionID = sessions.first?.id
        }
        if sessions.isEmpty { createSession() }
    }

    func setSessionTitleFromText(_ text: String) {
        guard let idx = activeSessionIndex else { return }
        guard sessions[idx].title == "新的诊断会话" else { return }
        let userCount = sessions[idx].messages.filter {
            if case .user = $0.body { return true }
            return false
        }.count
        guard userCount <= 1 else { return }
        var clean = text
        if clean.hasPrefix("/") {
            if let space = clean.firstIndex(of: " ") {
                clean = String(clean[clean.index(after: space)...])
            } else {
                clean = ""
            }
        }
        clean = clean.replacingOccurrences(of: #"^(请|帮我|麻烦)"#, with: "", options: .regularExpression)
        clean = clean.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.isEmpty {
            sessions[idx].title = Fmt.truncate(clean, 26)
        }
    }

    func setSessionStatus(_ id: String, _ status: String) {
        if let idx = sessionIndex(id) {
            sessions[idx].status = status
            sessions[idx].updatedAt = Date()
        }
    }

    func appendToSession(_ sessionID: String, _ body: ChatItem.Body) {
        guard let idx = sessionIndex(sessionID) else { return }
        sessions[idx].messages.append(ChatItem(id: UUID().uuidString, at: Date(), body: body))
        sessions[idx].updatedAt = Date()
    }

    func appendNote(_ text: String) {
        guard let id = activeSessionID else { return }
        appendToSession(id, .notice(text))
    }

    // MARK: - 连接机器人

    func openConnect(pendingIntent: Intent? = nil) {
        connectIntent = pendingIntent
        if connectUser.isEmpty { connectUser = settings.sshUser }
        if connectPort.isEmpty { connectPort = String(settings.sshPort) }
        connectAck = false
        sheet = .connect
    }

    func connectRobot() {
        Task { await _connectRobot() }
    }

    private func _connectRobot() async {
        guard let idx = activeSessionIndex else { return }
        let host = connectHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty else {
            toast("请填写机器人 IP", "", tone: "warn")
            return
        }
        guard connectAck else {
            toast("请先勾选确认", "需要确认 IP 是机器人当前地址", tone: "warn")
            return
        }
        let user = connectUser.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? settings.sshUser
            : connectUser.trimmingCharacters(in: .whitespacesAndNewlines)
        let port = Int(connectPort.trimmingCharacters(in: .whitespacesAndNewlines)) ?? settings.sshPort
        guard port >= 1, port <= 65535 else {
            toast("SSH 端口不合法", "", tone: "warn")
            return
        }
        let proxy = connectProxy.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            var session = sessions[idx]
            if session.serverId == nil {
                let created: ServerSessionPayload = try await api.post(
                    "/api/sessions",
                    body: CreateSessionBody(title: session.title)
                )
                session.serverId = created.session?.id
            }
            guard let serverId = session.serverId else {
                throw APIError(message: "服务端未返回会话", status: nil, code: nil)
            }
            let payload: ServerSessionPayload = try await api.post(
                "/api/connect",
                body: ConnectBody(sessionId: serverId, host: host, user: user, port: port, proxy: proxy.isEmpty ? nil : proxy)
            )
            if let robot = payload.session?.robot {
                session.robot = robot
            } else {
                session.robot = RobotInfo(
                    host: host,
                    user: user,
                    port: port,
                    proxy: proxy.isEmpty ? nil : proxy,
                    connectedAt: Date().timeIntervalSince1970 * 1000
                )
            }
            session.serverConnectKey = "\(host)|\(user)|\(port)|\(proxy)"
            session.lastPlan = nil
            sessions[idx] = session
            sheet = nil
            await refreshStatus()
            if let intent = connectIntent {
                connectIntent = nil
                await handle(intent)
            } else {
                // 登记完立即验证：只读探测一次，确认 SSH 真的可达。
                await verifyConnectionAfterRegister(host)
            }
        } catch {
            toast("连接失败", error.localizedDescription, tone: "fail")
        }
    }

    private func verifyConnectionAfterRegister(_ host: String) async {
        guard attention?.ok == true else {
            toast("已登记地址", "ATTENTION 不可读取，未做连接验证", tone: "warn")
            return
        }
        guard !hasRunningRun else {
            toast("已登记地址", "已有任务在运行，未做连接验证", tone: "warn")
            return
        }
        pendingConnectVerify = true
        startActionRun(action: "workflow", mode: "probe")
    }

    func requestDisconnect() {
        sheet = .confirmDisconnect
    }

    func disconnectRobot() {
        guard let session = activeSession else { return }
        if let idx = activeSessionIndex {
            sessions[idx].robot = nil
            sessions[idx].lastPlan = nil
            sessions[idx].serverConnectKey = nil
        }
        sheet = nil
        if let serverId = session.serverId {
            Task {
                let _: EmptyOK? = try? await api.post("/api/disconnect", body: DisconnectBody(sessionId: serverId))
            }
        }
        toast("已断开", "机器人地址已从会话内存清除", tone: "ok")
    }

    // MARK: - Toast

    func toast(_ title: String, _ message: String = "", tone: String = "info") {
        let item = Toast(title: title, message: message, tone: tone)
        toasts.append(item)
        Task {
            try? await Task.sleep(nanoseconds: 4_500_000_000)
            self.toasts.removeAll { $0.id == item.id }
        }
    }
}
