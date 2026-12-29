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
    @Published var connectBusy = false

    // 审批 / 控制读
    @Published var approvalForm = ApprovalFormState()
    @Published var pendingApproval = false
    @Published var controlRequest: ControlRequest?
    @Published var controlChecked = false

    // 高危命令人工确认（模型动作 exec_confirm）
    @Published var execForm = ExecCommandFormState()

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

    // 学生代码受控修复（模型动作 code_repair）
    @Published var codeRepair = CodeRepairState()

    // 模型自动跟随：模型提议的安全动作自动运行，运行结果自动回喂给模型继续判断。
    @Published var agentFollowActive = false

    // 模型
    @Published var modelBusy = false

    // 内部（跨文件扩展使用，internal）
    var api: APIClient
    var runTasks: [String: Task<Void, Never>] = [:]
    var modelTask: Task<Void, Never>?
    var streamingModelMessageID: String?
    var connectIntent: Intent?
    var didAutoStartServer = false
    /// 当前审批弹窗对应的机器人与计划 host（多机场景各自独立）。
    var approvalRobotAlias: String?
    var approvalPlanHost: String?
    /// 待审批的目标机器人别名（计划尚未生成时暂存）。
    var pendingApprovalAlias: String?
    /// 正在从用户消息自动验证并连接机器人（期间禁止再次发送，避免并发）。
    @Published var autoConnectingMessage = false
    /// 代码修复异步请求代次：新提议/重新预览会递增，过期响应不得覆盖新状态。
    var codeRepairGeneration = 0
    /// 自动跟随已经自动运行到第几轮（含本轮）。
    var agentFollowRound = 0
    /// 自动跟随正在等待回喂结果的那次运行 id。
    var agentFollowRunID: String?
    /// 本轮模型回复已经交出一个自动运行的动作，还在等它的运行结果。
    var agentFollowAwaitingRun = false
    /// 自动跟随所属的本地会话；切会话或删会话时据此停止。
    var agentFollowSessionID: String?

    /// 自动跟随最多连续替模型运行多少轮；到达上限后交回用户决定。
    static let maxAgentFollowRounds = 4

    /// 只有这些安全动作会被自动跟随自动运行；其余（连接、确认、代码修复、打开页面）仍由用户决定。
    static let autoFollowActions: Set<String> = ["selfcheck", "plan", "auto_dry_run", "demo"]

    var autoFollowEnabled: Bool { settings.autoFollowEnabled }

    func toggleAutoFollow() {
        guard modelStatus?.isConfigured == true else {
            sheet = .model
            toast("需要先接入模型", "自动跟随要让模型自己判断下一步", tone: "warn")
            return
        }
        var next = settings
        next.autoFollow = !next.autoFollowEnabled
        settings = next
        settings.save()
        if next.autoFollowEnabled {
            agentFollowRound = 0
            toast("自动跟随已开启", "模型提议的安全动作会自动运行，结果回喂给它继续判断；危险动作仍需你确认", tone: "ok")
        } else {
            stopAgentFollow("已关闭自动跟随")
        }
    }

    func stopAgentFollow(_ reason: String) {
        guard agentFollowActive || agentFollowRunID != nil || agentFollowAwaitingRun else { return }
        agentFollowActive = false
        agentFollowRunID = nil
        agentFollowAwaitingRun = false
        agentFollowSessionID = nil
        // 轮次上限是「连续」上限：停止后重新计数。
        agentFollowRound = 0
        toast("自动跟随已停止", reason, tone: "warn")
    }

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
            robots: [],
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
        // 自动跟随属于某一个会话：切到别的会话后，回喂对象会错位，直接停止。
        if agentFollowActive, let owner = agentFollowSessionID, owner != id {
            stopAgentFollow("切换会话后自动跟随停止")
        }
        activeSessionID = id
        if let idx = sessionIndex(id) {
            sessions[idx].updatedAt = Date()
        }
    }

    func deleteSession(_ id: String) {
        sessions.removeAll { $0.id == id }
        if agentFollowActive, agentFollowSessionID == id {
            stopAgentFollow("会话已删除，自动跟随停止")
        }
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

    /// 从连接输入里解析出一个或多个机器人地址（空格、逗号、中文逗号、分号、顿号或换行分隔）。
    static func parseHosts(_ text: String) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        let parts = text.components(separatedBy: CharacterSet(charactersIn: " \t\r\n,，;；、"))
        for raw in parts {
            let host = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if host.isEmpty || seen.contains(host) || host.count > 253 { continue }
            seen.insert(host)
            out.append(host)
        }
        return out
    }

    /// 与 Web 客户端 MODEL_PROBLEM_RE 对齐：消息是否像在描述故障现象。
    static let modelProblemPattern = "冒烟|焦味|异味|发烫|过热|火花|跌落|摔倒|不动|没反应|没有反应|卡住|卡顿|抖动|异响|下垂|抬不起|动不了|失灵|坏了|故障|异常|报错|错误|黑屏|花屏|没画面|没有画面|无图像|连不上|断网|充不上|掉电|站不稳|听不到|不工作|无法|不能|没数据|无数据|不准|偏移|不对劲|问题|不转|不走|没力气|无力"

    static func looksLikeProblem(_ text: String) -> Bool {
        text.range(of: modelProblemPattern, options: .regularExpression) != nil
    }

    /// 提取文本里的所有 IPv4 地址（去重，保持出现顺序）。
    static func extractIPv4s(_ text: String) -> [String] {
        guard let regex = try? NSRegularExpression(
            // 不用 \b：ICU 把中文视作单词字符，"机器人192.0.2.10坏了" 会漏匹配。
            pattern: #"(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})(?![\d.])"#
        ) else { return [] }
        let ns = text as NSString
        var seen = Set<String>()
        var out: [String] = []
        for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let ip = ns.substring(with: match.range)
            if !seen.contains(ip) {
                seen.insert(ip)
                out.append(ip)
            }
        }
        return out
    }

    static func robotsConnectKey(_ robots: [RobotInfo]) -> String {
        robots.map { "\($0.host)|\($0.user)|\($0.port)|\($0.proxy ?? "")" }.joined(separator: ";")
    }

    func upsertRobot(_ robot: RobotInfo, in robots: inout [RobotInfo]) {
        if let idx = robots.firstIndex(where: { $0.host == robot.host }) {
            robots[idx] = robot
        } else {
            robots.append(robot)
        }
    }

    private func ensureServerIdForConnect(_ session: inout LocalSession) async throws -> String {
        if let existing = session.serverId { return existing }
        let created: ServerSessionPayload = try await api.post(
            "/api/sessions",
            body: CreateSessionBody(title: session.title)
        )
        guard let id = created.session?.id else {
            throw APIError(message: "服务端未返回会话", status: nil, code: nil)
        }
        session.serverId = id
        session.serverConnectKey = nil
        return id
    }

    /// 以追加模式连接一台机器人：服务端先做只读 SSH 验证，成功才登记并分配/保留别名。
    func connectOne(host: String, user: String, port: Int, proxy: String?, session: inout LocalSession) async throws -> ServerSessionPayload {
        func post(_ sessionId: String) async throws -> ServerSessionPayload {
            try await api.post("/api/connect", body: ConnectBody(
                sessionId: sessionId,
                host: host,
                user: user,
                port: port,
                proxy: proxy,
                append: true
            ))
        }
        if let existing = session.serverId {
            do {
                return try await post(existing)
            } catch let error as APIError where error.status == 404 && error.code == nil {
                // 服务端重启或会话过期：重建服务端会话，并把本地已有机器人一起恢复。
                session.serverId = nil
                session.serverConnectKey = nil
            }
        }
        let serverId = try await ensureServerIdForConnect(&session)
        for existing in session.robots where existing.host != host {
            // 尽力恢复其它已连接机器人；个别失败不阻塞本次连接，后续 ensureServerSessionReady 会对齐。
            let _: ServerSessionPayload? = try? await api.post("/api/connect", body: ConnectBody(
                sessionId: serverId,
                host: existing.host,
                user: existing.user,
                port: existing.port,
                proxy: existing.proxy,
                append: true
            ))
        }
        return try await post(serverId)
    }

    private func _connectRobot() async {
        guard !connectBusy else { return }
        guard let idx = activeSessionIndex else { return }
        let hosts = AppState.parseHosts(connectHost)
        guard !hosts.isEmpty else {
            toast("请填写机器人 IP", "", tone: "warn")
            return
        }
        guard connectAck else {
            toast("请先勾选确认", "需要确认这些 IP 是机器人当前地址", tone: "warn")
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
        let proxyText = connectProxy.trimmingCharacters(in: .whitespacesAndNewlines)
        let proxy: String? = proxyText.isEmpty ? nil : proxyText
        connectBusy = true
        defer { connectBusy = false }
        var session = sessions[idx]
        var succeeded: [String] = []
        var failed: [(String, String)] = []
        var reached = false
        for host in hosts {
            if session.robots.count >= 8, !session.robots.contains(where: { $0.host == host }) {
                failed.append((host, "当前会话最多连接 8 台机器人"))
                continue
            }
            do {
                let payload = try await connectOne(host: host, user: user, port: port, proxy: proxy, session: &session)
                reached = true
                if let robots = payload.session?.robots, !robots.isEmpty {
                    session.robots = robots
                } else if let robot = payload.session?.robot {
                    upsertRobot(robot, in: &session.robots)
                } else {
                    let fallback = RobotInfo(
                        alias: session.robots.isEmpty ? "robot-1" : nil,
                        host: host,
                        user: user,
                        port: port,
                        proxy: proxy,
                        connectedAt: Date().timeIntervalSince1970 * 1000
                    )
                    upsertRobot(fallback, in: &session.robots)
                }
                session.serverConnectKey = AppState.robotsConnectKey(session.robots)
                succeeded.append(host)
            } catch {
                failed.append((host, error.localizedDescription))
            }
        }
        sessions[idx] = session
        if failed.isEmpty {
            sheet = nil
            if succeeded.count <= 1 {
                toast("SSH 已验证", "\(succeeded.first ?? "") · 地址只保存在本次会话内存", tone: "ok")
            } else {
                let summary = session.robots.map { "\($0.displayAlias) \($0.host)" }.joined(separator: "、")
                toast("SSH 已验证", "已连接 \(session.robots.count) 台：\(summary)", tone: "ok")
            }
            await refreshStatus()
            if let intent = connectIntent {
                connectIntent = nil
                await handle(intent)
            }
        } else {
            let reasons = failed.map { "\($0.0)：\(Fmt.truncate($0.1, 80))" }.joined(separator: "；")
            if succeeded.isEmpty {
                toast("连接失败", reasons, tone: "fail")
            } else {
                toast("部分连接失败", "已连接 \(succeeded.joined(separator: "、"))；失败 \(reasons)", tone: "warn")
                await refreshStatus()
            }
            // 保留弹窗并把失败地址留在输入框，方便重试。
            connectHost = failed.map { $0.0 }.joined(separator: " ")
            if reached { connectAck = true }
        }
    }

    /// 从用户消息里识别出机器人 IP 且描述像故障时：先做只读 SSH 验证自动连接（与 Web/Windows 一致），
    /// 之后消息里的 IP 在发给模型前会被脱敏，模型只看到机器人别名。
    func autoConnectHostsFromMessage(_ hosts: [String]) async {
        guard let idx = activeSessionIndex else { return }
        var session = sessions[idx]
        let user = settings.sshUser
        let port = settings.sshPort
        var connectedAny = false
        for host in hosts where !session.robots.contains(where: { $0.host == host }) {
            if session.robots.count >= 8 { break }
            do {
                let payload = try await connectOne(host: host, user: user, port: port, proxy: nil, session: &session)
                if let robots = payload.session?.robots, !robots.isEmpty {
                    session.robots = robots
                } else if let robot = payload.session?.robot {
                    upsertRobot(robot, in: &session.robots)
                }
                session.serverConnectKey = AppState.robotsConnectKey(session.robots)
                sessions[idx] = session
                connectedAny = true
            } catch {
                toast("自动连接失败", "\(host)：\(error.localizedDescription)", tone: "warn")
            }
        }
        if connectedAny {
            toast("已从消息识别地址并验证 SSH", "接下来由模型对已连接机器人自主只读调查", tone: "ok")
            await refreshStatus()
        }
    }

    func requestDisconnect() {
        sheet = .confirmDisconnect
    }

    /// host == nil 时断开全部；指定 host 时只断开那一台（多机场景）。
    func disconnectRobot(host: String? = nil) {
        guard let idx = activeSessionIndex else { return }
        let serverId = sessions[idx].serverId
        if let host, !host.isEmpty {
            let removed = sessions[idx].robots.first { $0.host == host }
            sessions[idx].robots.removeAll { $0.host == host }
            sessions[idx].plansByHost.removeValue(forKey: host)
            sessions[idx].lastPlan = sessions[idx].plansByHost.values.max { $0.at < $1.at }
            sessions[idx].serverConnectKey = AppState.robotsConnectKey(sessions[idx].robots)
            sheet = nil
            if let serverId {
                Task {
                    let payload: ServerSessionPayload? = try? await self.api.post(
                        "/api/disconnect",
                        body: DisconnectBody(sessionId: serverId, host: host)
                    )
                    guard let robots = payload?.session?.robots, !robots.isEmpty else { return }
                    guard let i = self.sessions.firstIndex(where: { $0.serverId == serverId }) else { return }
                    // 服务端返回的是权威别名与状态；只更新仍在本地的机器人。
                    for robot in robots where self.sessions[i].robots.contains(where: { $0.host == robot.host }) {
                        self.upsertRobot(robot, in: &self.sessions[i].robots)
                    }
                }
            }
            toast("已断开", "已断开 \(removed?.displayAlias ?? "机器人")（\(host)）", tone: "ok")
            return
        }
        sessions[idx].robots = []
        sessions[idx].plansByHost = [:]
        sessions[idx].lastPlan = nil
        sessions[idx].serverConnectKey = nil
        sheet = nil
        if let serverId {
            Task {
                let _: EmptyOK? = try? await self.api.post("/api/disconnect", body: DisconnectBody(sessionId: serverId))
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
