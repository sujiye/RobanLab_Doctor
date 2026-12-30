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
    @Published var kbCatalog: KnowledgeCatalog?
    @Published var kbHeatmap: KBHeatmap?
    @Published var kbHeatmapDays = ""
    @Published var kbLoading = false
    @Published var kbError = ""
    @Published var kbCatalogLoading = false
    @Published var kbCatalogError = ""
    @Published var kbHeatmapLoading = false
    @Published var kbHeatmapError = ""
    @Published var kbSearchQuery = ""
    @Published var kbSearchResult: KBSearchResult?
    @Published var kbSearchLoading = false
    @Published var kbSourceDetail: KBSourceDetail?
    @Published var kbSourceLoading = false
    @Published var reports: [ReportMeta] = []
    @Published var reportContent: ReportContent?
    @Published var reportID: String?
    @Published var reportError = ""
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
    /// 临时 SSH 密码：只用于本次连接尝试，不写设置/磁盘/日志；打开弹窗或切换目标时清空。
    @Published var connectPassword = ""
    /// 连接成功时尝试把本机公钥安装到机器人（后续可免密连接）。
    @Published var connectInstallKey = false
    /// 绑定的实验室台账机器人编号（可选；连接成功/换址时同步台账）。
    @Published var connectRobotId = ""
    /// 主机密钥指纹变更/未核实的确认信息（动态 IP 换机时展示）。
    @Published var connectHostKeyChallenge: HostKeyChallenge?
    /// 从 /api/fleet 读取的台账机器人（可选辅助）。
    @Published var fleetRobots: [FleetRobot] = []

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
    /// 检测与标定分组（运动测试/视觉诊断/零位标定）共享的最近访问页面。
    @Published var lastInspectRoute: Route = .motion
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

    // 标准运动测试与实验室台账（/api/motion/*、/api/fleet/*）
    @Published var motion = MotionState()
    @Published var fleet = FleetState()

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
    /// 连接尝试代次：切换目标地址/弹窗重开/确认挑战会递增，过期响应不覆盖新状态。
    var connectGeneration = 0
    /// 知识库热力图/条目摘要请求代次：过期响应不得覆盖新状态。
    var kbHeatmapGeneration = 0
    var kbSourceGeneration = 0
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
        runs.values.contains { $0.status == "running" } || motion.executing
    }

    var motionExecuting: Bool { motion.executing }

    var inspectRouteActive: Bool {
        route == .motion || route == .diagnosis || route == .calibration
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
        AppRuntime.hasActiveRun = runs.values.contains { $0.status == "running" } || motion.executing
        AppRuntime.motionExecuting = motion.executing
        AppRuntime.motionPlanId = motion.executingPlanId
        AppRuntime.motionSessionId = motion.executingSessionId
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
        connectGeneration &+= 1
        if connectUser.isEmpty { connectUser = settings.sshUser }
        if connectPort.isEmpty { connectPort = String(settings.sshPort) }
        // 临时密码只用于本次连接尝试：每次打开弹窗都清空；不写设置/磁盘。
        connectPassword = ""
        connectInstallKey = false
        connectAck = false
        connectBusy = false
        connectHostKeyChallenge = nil
        sheet = .connect
        Task { await loadFleetRobots() }
    }

    func loadFleetRobots() async {
        do {
            let payload: FleetPayload = try await api.get("/api/fleet")
            fleetRobots = payload.robots ?? []
        } catch {
            // 台账是可选辅助：读取失败不影响手动输入地址连接。
        }
    }

    /// 修改目标地址：清除旧临时密码、确认勾选、安装公钥勾选和指纹挑战，防止跨设备误用凭据与授权。
    func updateConnectHost(_ value: String) {
        guard value != connectHost else { return }
        connectHost = value
        connectGeneration &+= 1
        connectBusy = false
        connectHostKeyChallenge = nil
        connectPassword = ""
        connectInstallKey = false
        connectAck = false
    }

    func updateConnectPort(_ value: String) {
        guard value != connectPort else { return }
        connectPort = value
        connectGeneration &+= 1
        connectBusy = false
        connectHostKeyChallenge = nil
        connectPassword = ""
        connectInstallKey = false
        connectAck = false
    }

    /// 手填/切换绑定的台账机器人编号：视为修改连接目标，清除旧凭据、授权与指纹挑战。
    func updateConnectRobotId(_ value: String) {
        guard value != connectRobotId else { return }
        connectRobotId = value
        connectGeneration &+= 1
        connectBusy = false
        connectHostKeyChallenge = nil
        connectPassword = ""
        connectAck = false
        connectInstallKey = false
    }

    /// 从台账选择机器人：自动填入地址/用户/端口/代理，并清除旧凭据与授权。
    func selectFleetRobot(_ id: String) {
        let rid = id.trimmingCharacters(in: .whitespacesAndNewlines)
        connectGeneration &+= 1
        connectBusy = false
        connectHostKeyChallenge = nil
        connectPassword = ""
        connectAck = false
        connectInstallKey = false
        connectRobotId = rid
        guard !rid.isEmpty, let found = fleetRobots.first(where: { $0.id == rid }) else { return }
        if let host = found.host, !host.isEmpty { connectHost = host }
        if let user = found.user, !user.isEmpty { connectUser = user }
        if let port = found.port { connectPort = String(port) }
        connectProxy = found.proxy ?? ""
    }

    func dismissHostKeyChallenge() {
        connectGeneration &+= 1
        connectHostKeyChallenge = nil
        connectBusy = false
    }

    /// 用户核对新旧指纹后确认刷新：按挑战里的新指纹重置主机密钥并重连。
    func confirmResetHostKey() {
        guard let challenge = connectHostKeyChallenge, challenge.canReset else {
            toast("缺少新指纹信息", "请重新发起连接获取主机指纹", tone: "warn")
            return
        }
        Task {
            await _connectRobot(
                resetHostKey: true,
                expectedFingerprint: challenge.newFingerprint,
                hostOverride: challenge.host,
                robotIdOverride: challenge.robotId
            )
        }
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
        robots.map { "\($0.host)|\($0.user)|\($0.port)|\($0.proxy ?? "")|\($0.id ?? "")" }.joined(separator: ";")
    }

    /// 分配最小未占用的本地别名 robot-N（与服务端 assignRobotAlias 一致）。
    static func nextRobotAlias(in robots: [RobotInfo]) -> String {
        var used = Set<String>()
        for (index, robot) in robots.enumerated() {
            if let alias = robot.alias, !alias.isEmpty { used.insert(alias) }
            else { used.insert("robot-\(index + 1)") }
        }
        var n = 1
        while used.contains("robot-\(n)") { n += 1 }
        return "robot-\(n)"
    }

    func upsertRobot(_ robot: RobotInfo, in robots: inout [RobotInfo]) {
        if let idx = robots.firstIndex(where: { r in
            r.host == robot.host || (robot.id != nil && !robot.id!.isEmpty && r.id == robot.id)
        }) {
            let old = robots[idx]
            var merged = robot
            if merged.alias == nil || merged.alias?.isEmpty == true { merged.alias = old.alias }
            if merged.id == nil { merged.id = old.id }
            robots[idx] = merged
        } else {
            var merged = robot
            if merged.alias == nil || merged.alias?.isEmpty == true {
                merged.alias = AppState.nextRobotAlias(in: robots)
            }
            robots.append(merged)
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

    /// 以追加模式连接一台机器人：服务端先做只读 SSH 验证（公钥优先，必要时临时密码或本机默认口令回退），
    /// 成功才登记并分配/保留别名；可绑定台账机器人并安装本机公钥。
    func connectOne(host: String, user: String, port: Int, proxy: String?,
                    robotId: String? = nil, password: String? = nil,
                    installKey: Bool = false, resetHostKey: Bool = false,
                    expectedFingerprint: String? = nil,
                    session: inout LocalSession) async throws -> ServerSessionPayload {
        func makeBody(_ sessionId: String) -> ConnectBody {
            ConnectBody(
                sessionId: sessionId,
                host: host,
                user: user,
                port: port,
                proxy: proxy,
                append: true,
                robotId: robotId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true ? nil : robotId,
                password: password?.isEmpty == true ? nil : password,
                installKey: installKey ? true : nil,
                resetHostKey: resetHostKey ? true : nil,
                expectedFingerprint: resetHostKey ? expectedFingerprint : nil
            )
        }
        func post(_ sessionId: String) async throws -> ServerSessionPayload {
            try await api.post("/api/connect", body: makeBody(sessionId))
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
            // 尽力恢复其它已连接机器人（password_memory 的用内存中的临时密码重连）；
            // 个别失败不阻塞本次连接，后续 ensureServerSessionReady 会对齐。
            let _: ServerSessionPayload? = try? await api.post("/api/connect", body: ConnectBody(
                sessionId: serverId,
                host: existing.host,
                user: existing.user,
                port: existing.port,
                proxy: existing.proxy,
                append: true,
                robotId: existing.id,
                password: session.robotPasswords[existing.host]
            ))
        }
        return try await post(serverId)
    }

    private func _connectRobot(resetHostKey: Bool = false, expectedFingerprint: String? = nil,
                               hostOverride: String? = nil, robotIdOverride: String? = nil) async {
        guard !connectBusy else { return }
        guard let idx = activeSessionIndex else { return }
        var hosts: [String]
        if let hostOverride, !hostOverride.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            hosts = [hostOverride.trimmingCharacters(in: .whitespacesAndNewlines)]
        } else {
            hosts = AppState.parseHosts(connectHost)
        }
        guard !hosts.isEmpty else {
            toast("请填写机器人 IP", "", tone: "warn")
            return
        }
        // 重置指纹是用户在挑战卡上确认的后续动作，不再要求重新勾选地址确认。
        if !resetHostKey {
            guard connectAck else {
                toast("请先勾选确认", "需要确认 IP 是机器人当前地址", tone: "warn")
                return
            }
        }
        let expectedFp = (expectedFingerprint ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if resetHostKey, expectedFp.isEmpty {
            toast("缺少新指纹信息", "请重新发起连接获取主机指纹", tone: "warn")
            return
        }
        let user = connectUser.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? settings.sshUser
            : connectUser.trimmingCharacters(in: .whitespacesAndNewlines)
        let portText = connectPort.trimmingCharacters(in: .whitespacesAndNewlines)
        let port: Int
        if portText.isEmpty {
            port = settings.sshPort
        } else if let parsed = Int(portText) {
            port = parsed
        } else {
            toast("SSH 端口不合法", "", tone: "warn")
            return
        }
        guard port >= 1, port <= 65535 else {
            toast("SSH 端口不合法", "", tone: "warn")
            return
        }
        let proxyText = connectProxy.trimmingCharacters(in: .whitespacesAndNewlines)
        let proxy: String? = proxyText.isEmpty ? nil : proxyText
        // 台账编号只绑定给单地址连接（或挑战里带回的编号），避免多地址全部登记成同一台设备。
        var robotId = hosts.count == 1 ? connectRobotId.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        if resetHostKey, let robotIdOverride, !robotIdOverride.isEmpty { robotId = robotIdOverride }
        let password = connectPassword
        let installKey = connectInstallKey
        connectGeneration &+= 1
        let generation = connectGeneration
        connectBusy = true
        defer {
            if generation == connectGeneration { connectBusy = false }
        }
        var session = sessions[idx]
        var succeeded: [String] = []
        var failed: [(String, String)] = []
        var reached = false
        var challenge: HostKeyChallenge?
        var lastKeyInstallResult: KeyInstallResult?
        for host in hosts {
            if session.robots.count >= 8, !session.robots.contains(where: { $0.host == host }) {
                failed.append((host, "当前会话最多连接 8 台机器人"))
                continue
            }
            do {
                let payload = try await connectOne(
                    host: host, user: user, port: port, proxy: proxy,
                    robotId: robotId.isEmpty ? nil : robotId,
                    password: password.isEmpty ? nil : password,
                    installKey: installKey,
                    resetHostKey: resetHostKey,
                    expectedFingerprint: resetHostKey ? expectedFp : nil,
                    session: &session
                )
                guard generation == connectGeneration else { return }
                reached = true
                lastKeyInstallResult = payload.keyInstallResult
                let fallbackAuthMode = (!password.isEmpty && !installKey) ? "password_memory" : "key"
                if let robots = payload.session?.robots, !robots.isEmpty {
                    session.robots = robots
                } else if var robot = payload.session?.robot {
                    if robot.alias == nil || robot.alias?.isEmpty == true {
                        robot.alias = AppState.nextRobotAlias(in: session.robots)
                    }
                    if robot.sshOk == nil { robot.sshOk = true }
                    if (robot.authMode ?? "").isEmpty { robot.authMode = fallbackAuthMode }
                    upsertRobot(robot, in: &session.robots)
                } else {
                    let fallback = RobotInfo(
                        alias: AppState.nextRobotAlias(in: session.robots),
                        id: robotId.isEmpty ? nil : robotId,
                        host: host,
                        user: user,
                        port: port,
                        proxy: proxy,
                        connectedAt: Date().timeIntervalSince1970 * 1000,
                        sshOk: true,
                        authMode: fallbackAuthMode
                    )
                    upsertRobot(fallback, in: &session.robots)
                }
                // 仅 password_memory 且未安装公钥时在本客户端进程内存保留临时密码，用于服务端会话重建。
                let serverRobot = session.robots.first { $0.host == host }
                let effectiveAuth = serverRobot?.authMode ?? fallbackAuthMode
                let keyInstalled = payload.keyInstallResult?.ok == true
                if !password.isEmpty, effectiveAuth == "password_memory", !keyInstalled {
                    session.robotPasswords[host] = password
                } else {
                    session.robotPasswords.removeValue(forKey: host)
                }
                if let previous = payload.fleetSync?.previousHost, payload.fleetSync?.hostChanged == true, previous != host {
                    session.robotPasswords.removeValue(forKey: previous)
                    session.plansByHost.removeValue(forKey: previous)
                }
                // 连接/换址成功后旧计划（按旧主机或旧端口生成）失效。
                session.plansByHost.removeValue(forKey: host)
                session.lastPlan = session.plansByHost.values.max { $0.at < $1.at }
                session.serverConnectKey = AppState.robotsConnectKey(session.robots)
                succeeded.append(host)
            } catch let error as APIError {
                guard generation == connectGeneration else { return }
                if let info = HostKeyChallenge.from(error: error, fallbackHost: host, fallbackRobotId: robotId) {
                    challenge = info
                    break
                }
                failed.append((host, error.localizedDescription))
            } catch {
                guard generation == connectGeneration else { return }
                failed.append((host, error.localizedDescription))
            }
        }
        guard generation == connectGeneration else { return }
        sessions[idx] = session
        if let info = challenge {
            // 保留用户原输入（可能是多地址），不覆写 connectHost/connectAck；仅记录挑战目标。
            connectHostKeyChallenge = info
            if !info.robotId.isEmpty { connectRobotId = info.robotId }
            if !succeeded.isEmpty { await refreshStatus() }
            toast("主机密钥需核对", info.message, tone: "warn")
            return
        }
        if failed.isEmpty {
            sheet = nil
            connectPassword = ""
            connectInstallKey = false
            connectHostKeyChallenge = nil
            if succeeded.count <= 1 {
                let host = succeeded.first ?? ""
                let robot = session.robots.first { $0.host == host }
                if let key = lastKeyInstallResult, key.ok == true {
                    let already = key.alreadyInstalled == true
                    toast("SSH 已验证", "\(host) · \(already ? "公钥已存在，免密可用" : "已安装本机公钥，后续可免密连接")", tone: "ok")
                } else if robot?.authMode == "password_memory" {
                    toast("SSH 已验证", "\(host) · 临时密码仅驻留进程内存，断开即清除", tone: "ok")
                } else if let keyError = lastKeyInstallResult?.error, !keyError.isEmpty {
                    toast("SSH 已验证（公钥未写入）", "\(host) · \(keyError)", tone: "warn")
                } else {
                    toast("SSH 已验证", "\(host) · 免密公钥认证", tone: "ok")
                }
            } else {
                toast("已连接 \(succeeded.count) 台机器人", "\(succeeded.joined(separator: "、"))", tone: "ok")
            }
            await refreshStatus()
            if let intent = connectIntent {
                connectIntent = nil
                await handle(intent)
            }
        } else {
            let reasons = failed.map { "\($0.0): \($0.1)" }.joined(separator: "；")
            if succeeded.isEmpty {
                toast("连接失败", reasons, tone: "fail")
            } else {
                toast("部分连接失败", "已连接 \(succeeded.joined(separator: "、"))；\(reasons)", tone: "fail")
                await refreshStatus()
            }
            // 保留弹窗与原输入（含密码/安装公钥勾选）方便重试；不把失败地址覆写进输入框。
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
                } else if var robot = payload.session?.robot {
                    if robot.alias == nil || robot.alias?.isEmpty == true {
                        robot.alias = AppState.nextRobotAlias(in: session.robots)
                    }
                    if robot.sshOk == nil { robot.sshOk = true }
                    upsertRobot(robot, in: &session.robots)
                }
                if let previous = payload.fleetSync?.previousHost, payload.fleetSync?.hostChanged == true, previous != host {
                    session.robotPasswords.removeValue(forKey: previous)
                    session.plansByHost.removeValue(forKey: previous)
                }
                session.plansByHost.removeValue(forKey: host)
                session.lastPlan = session.plansByHost.values.max { $0.at < $1.at }
                session.serverConnectKey = AppState.robotsConnectKey(session.robots)
                sessions[idx] = session
                connectedAny = true
            } catch {
                toast("自动连接失败", "\(host)：\(error.localizedDescription)", tone: "warn")
            }
        }
        if connectedAny {
            toast("已识别机器人地址", "正在验证 SSH 连接；验证通过后将自动采集相关运行状态。", tone: "ok")
            await refreshStatus()
        }
    }

    func requestDisconnect() {
        sheet = .confirmDisconnect
    }

    /// host == nil 时断开全部；指定 host 时只断开那一台（多机场景）。
    /// 服务端权威：先 POST /api/disconnect，成功后采用服务端返回的 robots；404 回退本地清除；
    /// 其它错误（如 409 有任务在运行）保留本地连接。
    func disconnectRobot(host: String? = nil) {
        guard let idx = activeSessionIndex else { return }
        let targetHost = host?.trimmingCharacters(in: .whitespacesAndNewlines)
        let spec: String? = (targetHost?.isEmpty == true) ? nil : targetHost
        sheet = nil
        guard let serverId = sessions[idx].serverId else {
            applyLocalDisconnect(host: spec, index: idx)
            toast("已断开 \(spec ?? "全部机器人")", "机器人地址与临时密码已从会话内存清除", tone: "ok")
            return
        }
        Task { await disconnectRobotServer(host: spec, serverId: serverId) }
    }

    private func applyLocalDisconnect(host: String?, index idx: Int) {
        guard let idx = sessionIndex(sessions[idx].id) else { return }
        if let host {
            sessions[idx].robots.removeAll { $0.host == host }
            sessions[idx].robotPasswords.removeValue(forKey: host)
            sessions[idx].plansByHost.removeValue(forKey: host)
            sessions[idx].lastPlan = sessions[idx].plansByHost.values.max { $0.at < $1.at }
            sessions[idx].serverConnectKey = sessions[idx].robots.isEmpty
                ? nil : AppState.robotsConnectKey(sessions[idx].robots)
        } else {
            sessions[idx].robots = []
            sessions[idx].robotPasswords = [:]
            sessions[idx].plansByHost = [:]
            sessions[idx].lastPlan = nil
            sessions[idx].serverConnectKey = nil
        }
    }

    private func disconnectRobotServer(host: String?, serverId: String) async {
        do {
            let payload: ServerSessionPayload = try await api.post(
                "/api/disconnect",
                body: DisconnectBody(sessionId: serverId, host: host)
            )
            guard let i = sessions.firstIndex(where: { $0.serverId == serverId }) else { return }
            if let robots = payload.session?.robots {
                let oldHosts = sessions[i].robots.map { $0.host }
                for h in oldHosts where !robots.contains(where: { $0.host == h }) {
                    sessions[i].robotPasswords.removeValue(forKey: h)
                    sessions[i].plansByHost.removeValue(forKey: h)
                }
                sessions[i].robots = robots
                sessions[i].lastPlan = sessions[i].plansByHost.values.max { $0.at < $1.at }
                sessions[i].serverConnectKey = robots.isEmpty ? nil : AppState.robotsConnectKey(robots)
            } else {
                applyLocalDisconnect(host: host, index: i)
            }
            toast("已断开 \(host ?? "全部机器人")", "机器人地址与临时密码已从会话内存清除", tone: "ok")
            await refreshStatus()
        } catch let error as APIError where error.status == 404 {
            if let i = sessions.firstIndex(where: { $0.serverId == serverId }) {
                applyLocalDisconnect(host: host, index: i)
            }
            toast("已断开 \(host ?? "全部机器人")", "服务端会话已重置，本地连接已清除", tone: "ok")
        } catch let error as APIError {
            toast("当前无法断开", error.localizedDescription, tone: "warn")
        } catch {
            toast("断开失败", error.localizedDescription, tone: "fail")
        }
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
