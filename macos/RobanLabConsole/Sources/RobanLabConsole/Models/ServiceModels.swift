import Foundation

// MARK: - 状态与安全

struct AttentionInfo: Decodable {
    var ok: Bool?
    var path: String?
    var markdown: String?
    var sha256: String?
    var bytes: Int?
    var loadedAt: String?
    var error: String?
}

struct RulesInfo: Decodable, Equatable {
    var path: String?
    var sha256: String?
    var loadedAt: String?
}

struct SafetyStatus: Decodable {
    var ok: Bool?
    var path: String?
    var sha256: String?
    var error: String?
}

struct StatusCounts: Decodable {
    var reports: Int?
    var kbCases: Int?
    var sessions: Int?
}

struct ActiveRunInfo: Decodable {
    var id: String?
    var label: String?
    var status: String?
    var startedAt: Double?
}

struct StatusInfo: Decodable {
    var ok: Bool?
    var version: String?
    var repo: String?
    var node: String?
    var platform: String?
    var startedAt: Double?
    var safety: SafetyStatus?
    var counts: StatusCounts?
    var model: ModelStatus?
    var activeRun: ActiveRunInfo?
}

// MARK: - 模型

struct ModelStatus: Decodable {
    var configured: Bool?
    var source: String?
    var provider: String?
    var model: String?
    var baseUrl: String?
    var baseHost: String?
    var envAvailable: Bool?
    var memoryKeyActive: Bool?
    var updatedAt: String?
    var lastTest: JSONValue?

    var isConfigured: Bool { configured == true }
}

struct ModelTestInfo: Decodable {
    var ok: Bool?
    var latencyMs: Double?
    var model: String?
    var provider: String?
    var text: String?
    var error: String?
}

struct ModelStatusPayload: Decodable {
    var ok: Bool?
    var model: ModelStatus?
}

struct ModelTestPayload: Decodable {
    var ok: Bool?
    var test: ModelTestInfo?
    var model: ModelStatus?
}

// MARK: - 会话

struct RobotInfo: Codable, Equatable {
    var host: String
    var user: String
    var port: Int
    var proxy: String?
    var connectedAt: Double?
    /// 服务端 /api/connect 会先做只读 SSH 验证，成功后才登记地址。
    var sshOk: Bool? = nil
    var sshCheckedAt: String? = nil
    var sshLatencyMs: Double? = nil
}

struct ServerSession: Decodable {
    var id: String
    var title: String?
    var createdAt: Double?
    var robot: RobotInfo?
    var lastPlanAt: Double?
    var activeRunId: String?
}

struct ServerSessionPayload: Decodable {
    var ok: Bool?
    var session: ServerSession?
}

struct RunStartResponse: Decodable {
    var ok: Bool?
    var runId: String
    var label: String?
    var demo: Bool?
}
