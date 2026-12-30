import Foundation
import AppKit

// MARK: - 路由

enum Route: String, CaseIterable, Identifiable {
    case chat, kb, reports, calibration, diagnosis, motion, fleet, safety

    var id: String { rawValue }

    var title: String {
        switch self {
        case .chat: return "会话"
        case .kb: return "知识库"
        case .reports: return "报告"
        case .calibration: return "零位标定"
        case .diagnosis: return "视觉诊断"
        case .motion: return "运动测试"
        case .fleet: return "实验室台账"
        case .safety: return "操作安全须知"
        }
    }

    var symbol: String {
        switch self {
        case .chat: return "message"
        case .kb: return "book"
        case .reports: return "doc.text"
        case .calibration: return "slider.horizontal.3"
        case .diagnosis: return "camera"
        case .motion: return "figure.run"
        case .fleet: return "server.rack"
        case .safety: return "shield"
        }
    }
}

enum CalTab: String, CaseIterable, Identifiable {
    case calibrate, identify, artifacts

    var id: String { rawValue }

    var title: String {
        switch self {
        case .calibrate: return "偏移计算"
        case .identify: return "关节 ID 识别"
        case .artifacts: return "产物与手机测量"
        }
    }

    var symbol: String {
        switch self {
        case .calibrate: return "slider.horizontal.3"
        case .identify: return "cpu"
        case .artifacts: return "doc.text"
        }
    }
}

// MARK: - 本地会话

struct LocalSession: Identifiable {
    let id: String
    var serverId: String?
    var serverConnectKey: String?
    var title: String
    var createdAt: Date
    var updatedAt: Date
    /// 同一会话可连接多台机器人；第一台为主机器人（兼容所有单机器人界面）。
    var robots: [RobotInfo]
    var status: String
    var messages: [ChatItem]
    /// 最近一份修复计划（最新生成的），供界面展示。
    var lastPlan: PlanSnapshot?
    /// 按机器人 host 保存各自的只读计划：多机对话里每台机器人的计划互不覆盖。
    var plansByHost: [String: PlanSnapshot] = [:]
    /// 仅内存：password_memory 认证机器人的临时密码，用于服务端会话过期重建时重连。
    /// 不写磁盘/日志/报告；断开该机器人、断开全部或退出客户端即清除。
    var robotPasswords: [String: String] = [:]

    /// 主机器人 = 第一台连接的机器人。
    var robot: RobotInfo? { robots.first }

    func robot(forAlias alias: String?) -> RobotInfo? {
        guard let alias, !alias.isEmpty else { return robots.first }
        return robots.first { $0.alias == alias || $0.host == alias } ?? robots.first
    }

    func plan(forAlias alias: String?) -> PlanSnapshot? {
        guard let target = robot(forAlias: alias) else { return lastPlan }
        return plansByHost[target.host] ?? (lastPlan?.host == target.host ? lastPlan : nil)
    }
}

struct ChatItem: Identifiable {
    enum Body {
        case user(String)
        case notice(String)
        case run(String)
        case model(ModelMessage)
    }

    let id: String
    var at: Date
    var body: Body
}

struct ModelMessage: Identifiable {
    let id: String
    var text: String = ""
    var thinking: String = ""
    var tools: [ToolTraceItem] = []
    /// 服务端 render_widget 生成的内联活动窗口（按展示顺序）。
    var widgets: [ChatWidget] = []
    var proposal: ProposalInfo?
    var notices: [String] = []
    var error: String?
    var streaming: Bool = false
}

struct ToolTraceItem: Identifiable {
    let id = UUID()
    var name: String
    var label: String
    var ok: Bool?
    var summary: String?
}

struct ProposalInfo: Equatable {
    var action: String
    var label: String?
    var button: String?
    var safe: Bool?
    var reason: String?
    var description: String?
    /// 仅 code_repair 使用：模型建议修改的目标学生脚本路径。
    var targetPath: String?
    /// 仅 code_repair 使用：模型建议的最小替换列表（仍需预览 Diff 后再次确认）。
    var edits: [CodeEdit]?
    /// 仅 exec_confirm 使用：需要人工批准的高危 SSH 命令（原样展示，不自动执行）。
    var command: String? = nil
    /// 多机器人会话：模型指定的目标机器人别名（robot-1、robot-2…）；nil 表示主机器人。
    var robot: String? = nil
    /// 仅 code_repair 使用：服务端预演计划 id、模式（auto/local/remote）与任务模式（repair/modify）。
    var planId: String? = nil
    var mode: String? = nil
    var taskMode: String? = nil
    var instruction: String? = nil
    /// 原始动作参数（仅 motion_fault_review 等少数动作需要读取 text/resolvedJointIds/supportMode/draftId）。
    var params: JSONValue? = nil
}

// MARK: - 运行

struct PhaseRecord: Identifiable {
    var id: String
    var title: String
    var label: String
    var status: String
    var ms: Double?
    var error: String?
}

struct LogLine: Identifiable {
    let id = UUID()
    var ts: Date
    var level: String
    var text: String
}

struct RunRecord: Identifiable {
    let id: String
    let sessionLocalID: String
    /// 这次运行针对的机器人（多机器人会话时用于标注与按机回填计划）。
    var robotAlias: String? = nil
    var robotHost: String? = nil
    var label: String
    var action: String
    var command: String?
    var mode: String?
    var demo: Bool
    var confirmed: Bool
    var status: String
    var startedAt: Date
    var endedAt: Date?
    var phases: [PhaseRecord]
    var logs: [LogLine]
    var data: RunData
    var result: RunData?
    var error: String?
    var exitCode: Int?
    var rules: RulesInfo?

    var isRunning: Bool { status == "running" }
}

struct PlanSnapshot {
    var at: Date
    var host: String?
    var runID: String
    var plans: [RepairPlan]
    var planSummary: PlanSummary
    var recurrences: [JSONValue]
    var safety: SafetyInfo?

    var isFresh: Bool { Date().timeIntervalSince(at) < 20 * 60 }
    var readyPlans: [RepairPlan] { plans.filter { $0.status == "ready" } }
    var motionActions: [String] { safety?.motionActions ?? [] }
    var blockedBySafety: Bool {
        safety?.approved == false || !((safety?.violations ?? []).isEmpty)
    }
}

// MARK: - UI 小类型

struct Toast: Identifiable {
    let id = UUID()
    var title: String
    var message: String
    var tone: String
}

struct PickedImage: Identifiable {
    let id = UUID()
    var name: String
    var mime: String
    var data: Data

    var nsImage: NSImage? { NSImage(data: data) }
    var dataURL: String { "data:\(mime);base64,\(data.base64EncodedString())" }
}

struct DiagnosisFormState {
    var description = ""
    var part = "arm"
    var since = ""
    var recent = ""
    var error = ""
    var images: [PickedImage] = []
    var submitting = false

    var obsScene = ""
    var obsRobotPose = ""
    var obsAffectedPart = ""
    var obsCables = ""
    var obsConnectors = ""
    var obsLeds = ""
    var obsScreenText = ""
    var obsDamage = ""
    var obsFacts = ""
    var obsUncertain = ""

    var result: RunData?
    var runID: String?

    mutating func resetResult() {
        result = nil
        runID = nil
    }
}

struct CalibrationFormState {
    var jointId: Int = 7
    var layer = "pose"
    var expectedAngle = "0"
    var actualAngle = ""
    var sign = 1
    var note = ""
    var capture = ""
}

struct ApprovalFormState {
    var checked = false
    var motionAck = false
    var stopPlan = ""
}

struct ExecCommandFormState {
    var command = ""
    var reason = ""
    var robotAlias: String?
    var checked = false
    var running = false
    var error: String?
}

struct ControlRequest: Identifiable {
    let id = UUID()
    var phase: String
    var jointId: Int?
}

enum SheetKind: String, Identifiable {
    case connect, settings, model, approval, control, execConfirm
    case confirmStop, confirmDisconnect, confirmClearKey, confirmResetSettings
    case artifact, caseDetail, codeRepair

    var id: String { rawValue }
}

// MARK: - 设置

struct AppSettings: Codable, Equatable {
    var theme = "light"
    var sshUser = "lemon"
    var sshPort = 22
    var concurrency = 3
    var serverURL = "http://127.0.0.1:8790"
    var repoPath = ""
    /// 模型自动跟随：安全动作卡自动运行，运行结果自动回喂给模型继续判断。
    /// 旧偏好里没有这个键，因此保持可选并给默认关闭。
    var autoFollow: Bool? = nil

    var autoFollowEnabled: Bool { autoFollow ?? false }

    static let storageKey = "robanlab.console.settings.v1"

    static func load() -> AppSettings {
        guard let data = UserDefaults.standard.data(forKey: storageKey),
              let decoded = try? JSONDecoder().decode(AppSettings.self, from: data) else {
            return AppSettings()
        }
        return decoded
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) {
            UserDefaults.standard.set(data, forKey: AppSettings.storageKey)
        }
    }

    mutating func sanitize() {
        if !["light", "dark"].contains(theme) { theme = "light" }
        sshPort = min(65535, max(1, sshPort))
        concurrency = min(5, max(1, concurrency))
        let filtered = sshUser.filter { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
        sshUser = filtered.isEmpty ? "lemon" : String(filtered.prefix(32))
        serverURL = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if serverURL.isEmpty { serverURL = "http://127.0.0.1:8790" }
        if !serverURL.hasPrefix("http://"), !serverURL.hasPrefix("https://") {
            serverURL = "http://" + serverURL
        }
        repoPath = repoPath.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// MARK: - 简单响应体

struct EmptyOK: Decodable { var ok: Bool? }
struct UploadResponse: Decodable {
    var ok: Bool?
    var path: String?
    var name: String?
    var bytes: Int?
}
struct ObservationsResponse: Decodable {
    var ok: Bool?
    var path: String?
}
