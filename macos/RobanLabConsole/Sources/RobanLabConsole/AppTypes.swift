import Foundation
import AppKit

// MARK: - 路由

enum Route: String, CaseIterable, Identifiable {
    case chat, kb, reports, calibration, diagnosis, safety

    var id: String { rawValue }

    var title: String {
        switch self {
        case .chat: return "会话"
        case .kb: return "知识库"
        case .reports: return "报告"
        case .calibration: return "零位标定"
        case .diagnosis: return "视觉诊断"
        case .safety: return "安全规则"
        }
    }

    var symbol: String {
        switch self {
        case .chat: return "message"
        case .kb: return "book"
        case .reports: return "doc.text"
        case .calibration: return "slider.horizontal.3"
        case .diagnosis: return "camera"
        case .safety: return "shield"
        }
    }
}

enum CalTab: String, CaseIterable, Identifiable {
    case calibrate, identify, artifacts

    var id: String { rawValue }

    var title: String {
        switch self {
        case .calibrate: return "零位标定"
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
    var robot: RobotInfo?
    var status: String
    var messages: [ChatItem]
    var lastPlan: PlanSnapshot?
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

struct ControlRequest: Identifiable {
    let id = UUID()
    var phase: String
    var jointId: Int?
}

enum SheetKind: String, Identifiable {
    case connect, settings, model, approval, control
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
