import Foundation

// MARK: - JSONValue

/// 任意 JSON 值，用于解码服务端返回的开放性字段（evidence / recurrences / usage 等）。
enum JSONValue: Codable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let boolValue = try? container.decode(Bool.self) {
            self = .bool(boolValue)
        } else if let numberValue = try? container.decode(Double.self) {
            self = .number(numberValue)
        } else if let stringValue = try? container.decode(String.self) {
            self = .string(stringValue)
        } else if let arrayValue = try? container.decode([JSONValue].self) {
            self = .array(arrayValue)
        } else if let objectValue = try? container.decode([String: JSONValue].self) {
            self = .object(objectValue)
        } else {
            self = .null
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var objectValue: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    var arrayValue: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var compact: String {
        switch self {
        case .null: return "null"
        case .bool(let value): return value ? "true" : "false"
        case .number(let value):
            if value == value.rounded() && abs(value) < 1e15 {
                return String(Int64(value))
            }
            return String(value)
        case .string(let value): return value
        case .array(let values): return "[" + values.map { $0.compact }.joined(separator: ", ") + "]"
        case .object(let object):
            let pairs = object.keys.sorted().map { "\($0): \(object[$0]?.compact ?? "null")" }
            return "{" + pairs.joined(separator: ", ") + "}"
        }
    }
}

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
    /// 服务端分配的多机别名：robot-1、robot-2…（单机旧数据可能没有）。
    var alias: String? = nil
    var id: String? = nil
    var host: String
    var user: String
    var port: Int
    var proxy: String?
    var connectedAt: Double?
    /// 服务端 /api/connect 会先做只读 SSH 验证，成功后才登记地址。
    var sshOk: Bool? = nil
    var sshCheckedAt: String? = nil
    var sshLatencyMs: Double? = nil
    /// 认证方式：key（免密公钥）或 password_memory（服务端进程内存中的临时密码）。
    var authMode: String? = nil
    var hostname: String? = nil
    var hostKeyFingerprint: String? = nil

    var displayAlias: String { alias ?? "robot-1" }

    /// 连接成功时的认证摘要文案（与 Windows / Web 对齐）。
    var authLabel: String {
        switch authMode {
        case "password_memory": return "临时密码（内存）"
        case "key": return "免密公钥"
        default: return sshOk == true ? "SSH 已验证" : "已连接本次会话"
        }
    }
}

struct ServerSession: Decodable {
    var id: String
    var title: String?
    var createdAt: Double?
    var robot: RobotInfo?
    /// 会话内所有已连接机器人（含别名）；单机旧响应可能没有，此时回退到 robot。
    var robots: [RobotInfo]?
    var lastPlanAt: Double?
    var activeRunId: String?

    var allRobots: [RobotInfo] {
        if let robots, !robots.isEmpty { return robots }
        if let robot { return [robot] }
        return []
    }
}

struct KeyInstallResult: Decodable, Equatable {
    var ok: Bool?
    var alreadyInstalled: Bool?
    var hostname: String?
    var error: String?
}

struct FleetSyncInfo: Decodable, Equatable {
    var robotId: String?
    var hostChanged: Bool?
    var previousHost: String?
}

struct ServerSessionPayload: Decodable {
    var ok: Bool?
    var session: ServerSession?
    var keyInstallResult: KeyInstallResult?
    var fleetSync: FleetSyncInfo?
}

struct RunRobotRef: Decodable, Equatable {
    var alias: String?
    var host: String?
}

struct RunStartResponse: Decodable {
    var ok: Bool?
    var runId: String
    var label: String?
    var demo: Bool?
    var robot: RunRobotRef?
}

// MARK: - 运行事件与运行数据

struct RunEvent: Decodable {
    var type: String
    var data: RunData?

    // hello / run-start
    var command: String?
    var task: String?
    var taskTitle: String?
    var demo: Bool?
    var demoNote: String?
    var version: JSONValue?
    var requiresHost: Bool?
    var runId: String?
    var action: String?
    var label: String?
    var at: String?

    // rules
    var path: String?
    var sha256: String?
    var loadedAt: String?

    // phase
    var id: String?
    var title: String?
    var status: String?
    var ms: Double?
    var error: String?

    // log
    var level: String?
    var text: String?

    // fatal
    var message: String?

    // run-end
    var ok: Bool?
    var exitCode: Int?
    var durationMs: Double?
}

struct CheckItem: Decodable, Equatable, Identifiable {
    var id: String
    var status: String?
    var detail: String?
    var evidence: JSONValue?
}

struct SummaryInfo: Decodable {
    var ok: Int?
    var warn: Int?
    var fail: Int?
    var unknown: Int?

    var total: Int { (ok ?? 0) + (warn ?? 0) + (fail ?? 0) + (unknown ?? 0) }

    var status: String {
        if (fail ?? 0) > 0 { return "fail" }
        if (warn ?? 0) > 0 { return "warn" }
        if (unknown ?? 0) > 0 { return "unknown" }
        return "ok"
    }
}

struct Finding: Decodable, Identifiable {
    var id: String
    var severity: String?
    var category: String?
    var statement: String?
    var confidence: String?
}

struct Hypothesis: Decodable, Identifiable {
    var id: String?
    var statement: String?
    var confidence: String?
    var evidence: [String]?
}

struct PlaybookStep: Decodable {
    var action: String?
    var note: String?
    var retries: Int?
    var retryDelayMs: Double?
    var reason: String?
}

struct PlanUnit: Decodable, Identifiable {
    var id: String
    var title: String?
    var component: String?
    var checks: [String]?
    var severity: String?
}

struct RepairPlan: Decodable, Identifiable {
    var unitId: String
    var title: String?
    var severity: String?
    var status: String?
    var source: String?
    var caseId: String?
    var caseTitle: String?
    var score: Double?
    var reason: String?
    var advice: String?
    var playbook: [PlaybookStep]?
    var recurrence: Bool?
    var checks: [String]?
    var unit: PlanUnit?

    var id: String { unitId }
    var isReady: Bool { status == "ready" }
}

struct PlanSummary: Decodable {
    var units: Int?
    var ready: Int?
    var manual: Int?
    var blocked: Int?
    var kbHits: Int?
}

struct KbLookup: Decodable {
    var unitId: String?
    var matched: Bool?
    var matchedCaseId: String?
    var matchedTitle: String?
    var score: Double?
    var degraded: Bool?
    var status: String?
    var source: String?
}

struct SafetyViolation: Decodable {
    var action: String?
    var reason: String?
}

struct SafetyActionInfo: Decodable {
    var action: String?
    var allowed: Bool?
    var motion: Bool?
    var forbidden: Bool?
}

struct SafetyInfo: Decodable {
    var approved: Bool?
    var violations: [SafetyViolation]?
    var motionActions: [String]?
    var actions: [SafetyActionInfo]?
    var execute: Bool?
    var rules: RulesInfo?
    /// 含运动动作时由 skills/safety.js 下发的 4 行立即停止方式（单一字符串）。
    var stopInstructions: String?
}

struct RepairAttempt: Decodable {
    var phase: String?
    var stepIndex: Int?
    var action: String?
    var attempt: Int?
    var status: String?
    var dry_run: Bool?
    var logTail: String?
}

struct RepairOutcome: Decodable, Identifiable {
    var unitId: String?
    var component: String?
    var status: String?
    var planSource: String?
    var executedSource: String?
    var caseId: String?
    var durationMs: Double?
    var attempts: [RepairAttempt]?
    var failureNote: String?
    var targets: [JSONValue]?

    var id: String { unitId ?? component ?? UUID().uuidString }
}

struct RepairOutcomeSummary: Decodable {
    var total: Int?
    var success: Int?
    var failed: Int?
    var blocked: Int?
    var manual_required: Int?
    var dry_run: Int?
}

struct RepairParallelInfo: Decodable {
    var mode: String?
    var executed: JSONValue?
    var concurrency: Int?
    var maxConcurrency: Int?
    var durationMs: Double?
    var summary: RepairOutcomeSummary?
    var outcomes: [RepairOutcome]?
}

struct RepairActionInfo: Decodable {
    var action: String?
    var status: String?
    var verification: JSONValue?
}

struct VerifyChange: Decodable, Identifiable {
    var id: String
    var before: String?
    var after: String?
}

struct VerifyInfo: Decodable {
    var verified: Bool?
    var before_summary: SummaryInfo?
    var after_summary: SummaryInfo?
    var changes: [VerifyChange]?
}

struct KbWriteInfo: Decodable {
    var skipped: Bool?
    var reason: String?
    var dir: String?
    var eventsFile: String?
    var eventsWritten: Int?
    /// 服务端 learn/kb.applyOutcomes 实际返回案例 ID 数组（如 ["camera-chin-startup-order"]），
    /// 离线样例/旧数据可能是计数数字；统一折叠为计数供结果卡片展示。
    var casesWritten: Int?
    var casesUpdated: Int?
    var skippedOutcomes: [String]?

    private enum CodingKeys: String, CodingKey {
        case skipped, reason, dir, eventsFile, eventsWritten, casesWritten, casesUpdated, skippedOutcomes
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        skipped = try? c.decodeIfPresent(Bool.self, forKey: .skipped)
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
        dir = try? c.decodeIfPresent(String.self, forKey: .dir)
        eventsFile = try? c.decodeIfPresent(String.self, forKey: .eventsFile)
        eventsWritten = try? c.decodeIfPresent(Int.self, forKey: .eventsWritten)
        casesWritten = Self.countOrList(c, .casesWritten)
        casesUpdated = Self.countOrList(c, .casesUpdated)
        skippedOutcomes = try? c.decodeIfPresent([String].self, forKey: .skippedOutcomes)
    }

    private static func countOrList(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> Int? {
        if let n = try? c.decodeIfPresent(Int.self, forKey: key) { return n }
        if let list = try? c.decodeIfPresent([String].self, forKey: key) { return list.count }
        if let list = try? c.decodeIfPresent([JSONValue].self, forKey: key) { return list.count }
        return nil
    }
}

struct ProbeInfo: Decodable {
    var time: String?
    var sshOk: Bool?
    var robotModel: String?
    var bodyhubState: String?
    var masterId: Int?
    var nodeCount: Int?
    var jointCount: Int?
}

// MARK: - 标定

struct CalibrationPlan: Decodable {
    var jointId: Int?
    var layer: String?
    var expectedAngle: Double?
    var actualAngle: Double?
    var delta: Double?
    var sign: Int?
    var status: String?
    var layerPath: String?
    var warnings: [String]?
}

struct CalibrationMeasurement: Decodable {
    var jointId: Int?
    var layer: String?
    var expectedAngle: Double?
    var actualAngle: Double?
    var delta: Double?
    var source: String?
}

struct CalibrationOffset: Decodable {
    var jointId: Int?
    var layer: String?
    var currentOffset: Double?
    var candidateOffset: Double?
    var delta: Double?
    var sign: Int?
    var backupPath: String?
    var patchPath: String?
    var applyScriptPath: String?
    var reportPath: String?
    var warnings: [String]?
}

struct CalibrationVerifyInfo: Decodable {
    var jointId: Int?
    var layer: String?
    var currentOffset: Double?
    var expectedOffset: Double?
    var tolerance: Double?
    var matches: Bool?
}

struct CalibrationInfo: Decodable {
    var plan: CalibrationPlan?
    var measurement: CalibrationMeasurement?
    var offset: CalibrationOffset?
    var verify: CalibrationVerifyInfo?
    var reportPath: String?
    var reportMarkdown: String?
}

// MARK: - 视觉诊断

struct SymptomInfo: Decodable {
    var description: String?
    var tags: [String]?
    var severity: String?
    var redFlags: Bool?
    var questions: [String]?
}

struct EvidenceImage: Decodable {
    var path: String?
    var label: String?
}

struct VisionObservations: Decodable {
    var scene: String?
    var robotPose: String?
    var affectedPart: String?
    var cables: String?
    var connectors: String?
    var leds: String?
    var screenText: String?
    var damage: String?
    var visibleFacts: [String]?
    var uncertainties: [String]?
}

struct VisualEvidenceInfo: Decodable {
    var images: [EvidenceImage]?
    var hasObservations: Bool?
    var ready: Bool?
    var missing: [String]?
    var visionObservations: VisionObservations?
}

struct GeneralHypothesis: Decodable, Identifiable {
    var id: String?
    var category: String?
    var cause: String?
    var statement: String?
    var confidence: String?
    var evidence: [String]?
    var nextChecks: [String]?
    var manualActions: [String]?
}

struct GeneralDiagnosisInfo: Decodable {
    var hypotheses: [GeneralHypothesis]?
    var needsUserInput: [String]?
    var recommendedWorkflow: String?
}

struct GeneralInfo: Decodable {
    var symptom: SymptomInfo?
    var visualEvidence: VisualEvidenceInfo?
    var generalDiagnosis: GeneralDiagnosisInfo?
    var reportPath: String?
    var reportMarkdown: String?
}

// MARK: - 关节识别

struct JointCandidate: Decodable, Identifiable {
    var jointId: Int
    var delta: Double?

    var id: Int { jointId }
}

struct JointIdentifyInfo: Decodable {
    var phase: String?
    var status: String?
    var jointId: Int?
    var zeroAngle: Double?
    var candidates: [JointCandidate]?
    var values: [Double]?
    var message: String?
}

// MARK: - 运行数据（patch / result 共用）

struct RunData: Decodable {
    var probe: ProbeInfo?
    var checks: [CheckItem]?
    var summary: SummaryInfo?
    var findings: [Finding]?
    var hypotheses: [Hypothesis]?
    var repairCandidates: [JSONValue]?
    var needsUserInput: [String]?
    var units: [PlanUnit]?
    var plans: [RepairPlan]?
    var planSummary: PlanSummary?
    var kbLookups: [KbLookup]?
    var recurrences: [JSONValue]?
    var safety: SafetyInfo?
    var repairParallel: RepairParallelInfo?
    var repair: RepairActionInfo?
    var verify: VerifyInfo?
    var kbWrite: KbWriteInfo?
    var baseline: JSONValue?

    var symptom: SymptomInfo?
    var visualEvidence: VisualEvidenceInfo?
    var generalDiagnosis: GeneralDiagnosisInfo?
    var general: GeneralInfo?

    var calibration: CalibrationInfo?
    var calibrationPlan: CalibrationPlan?
    var calibrationMeasurement: CalibrationMeasurement?
    var calibrationOffset: CalibrationOffset?
    var calibrationVerify: CalibrationVerifyInfo?

    var jointIdentify: JointIdentifyInfo?
    var reportPath: String?
    var reportMarkdown: String?

    var demo: Bool?
    var demoNote: String?
    var status: String?
    var command: String?
    var task: String?
    var mode: String?

    mutating func merge(from other: RunData) {
        if let value = other.probe { probe = value }
        if let value = other.checks { checks = value }
        if let value = other.summary { summary = value }
        if let value = other.findings { findings = value }
        if let value = other.hypotheses { hypotheses = value }
        if let value = other.repairCandidates { repairCandidates = value }
        if let value = other.needsUserInput { needsUserInput = value }
        if let value = other.units { units = value }
        if let value = other.plans { plans = value }
        if let value = other.planSummary { planSummary = value }
        if let value = other.kbLookups { kbLookups = value }
        if let value = other.recurrences { recurrences = value }
        if let value = other.safety { safety = value }
        if let value = other.repairParallel { repairParallel = value }
        if let value = other.repair { repair = value }
        if let value = other.verify { verify = value }
        if let value = other.kbWrite { kbWrite = value }
        if let value = other.baseline { baseline = value }
        if let value = other.symptom { symptom = value }
        if let value = other.visualEvidence { visualEvidence = value }
        if let value = other.generalDiagnosis { generalDiagnosis = value }
        if let value = other.general { general = value }
        if let value = other.calibration { calibration = value }
        if let value = other.calibrationPlan {
            var cal = calibration ?? CalibrationInfo()
            cal.plan = value
            calibration = cal
        }
        if let value = other.calibrationMeasurement {
            var cal = calibration ?? CalibrationInfo()
            cal.measurement = value
            calibration = cal
        }
        if let value = other.calibrationOffset {
            var cal = calibration ?? CalibrationInfo()
            cal.offset = value
            calibration = cal
        }
        if let value = other.calibrationVerify {
            var cal = calibration ?? CalibrationInfo()
            cal.verify = value
            calibration = cal
        }
        if let value = other.jointIdentify { jointIdentify = value }
        if let value = other.reportPath { reportPath = value }
        if let value = other.reportMarkdown { reportMarkdown = value }
        if let value = other.demo { demo = value }
        if let value = other.demoNote { demoNote = value }
        if let value = other.status { status = value }
        if let value = other.command { command = value }
        if let value = other.task { task = value }
        if let value = other.mode { mode = value }
    }
}

// MARK: - 知识库

struct KbStats: Decodable {
    var attempts: Int?
    var successes: Int?
}

struct KBCase: Decodable, Identifiable {
    var id: String
    var file: String?
    var title: String?
    var component: String?
    var autoRepairable: Bool?
    var checkIds: [String]?
    var signature: JSONValue?
    var playbook: [PlaybookStep]?
    var preconditions: JSONValue?
    var verification: JSONValue?
    var stats: KbStats?
    var source: String?
    var confidence: JSONValue?
    var degraded: Bool?
    var cooldownMs: Double?
    var recurrences: Int?
    var notes: String?
    var caveats: [String]?
    var createdAt: String?
    var updatedAt: String?
    var containsIp: Bool?
}

struct KBEvent: Decodable, Identifiable {
    var ts: String?
    var kind: String?
    var unitId: String?
    var component: String?
    var caseId: String?
    var status: String?
    var effective: Bool?
    var planSource: String?
    var executedSource: String?
    var durationMs: Double?
    var note: String?
    var attempts: [JSONValue]?
    var targetResults: [JSONValue]?

    var id: String { (ts ?? "") + (unitId ?? "") + (kind ?? "") + (note ?? "") }
}

struct KbSummary: Decodable {
    var cases: Int?
    var autoRepairable: Int?
    var degraded: Int?
    var learned: Int?
    var attempts: Int?
    var successes: Int?
    var events: Int?
    var successRate: Double?
}

struct KBPayload: Decodable {
    var ok: Bool?
    var cases: [KBCase]
    var events: [KBEvent]
    var summary: KbSummary?
}

// MARK: - 报告 / 标定产物

struct ReportMeta: Decodable, Identifiable {
    var id: String
    var name: String
    var title: String?
    var kind: String?
    var kindLabel: String?
    var mtime: Double?
    var size: Double?
}

struct ReportsPayload: Decodable {
    var ok: Bool?
    var reports: [ReportMeta]
}

struct ReportContent: Decodable {
    var ok: Bool?
    var id: String?
    var markdown: String?
    var mtime: Double?
    var size: Double?
}

struct CalFile: Decodable, Identifiable {
    var id: String
    var name: String
    var mtime: Double?
    var size: Double?
}

struct CalGroup: Decodable {
    var label: String?
    var files: [CalFile]?
}

struct CalibrationPayload: Decodable {
    var ok: Bool?
    var groups: [String: CalGroup]?
    var images: [CalFile]?
}

struct ArtifactContent: Decodable {
    var ok: Bool?
    var path: String?
    var text: String?
    var size: Double?
    var mtime: Double?
}

// MARK: - 聊天（模型）

struct ChatMessageIn: Encodable {
    var role: String
    var content: String
}

struct ChatRequestBody: Encodable {
    var sessionId: String?
    var messages: [ChatMessageIn]
    var context: [String: JSONValue]
}

struct ChatEvent: Decodable {
    var type: String
    var text: String?
    var model: String?
    var provider: String?
    var name: String?
    var label: String?
    var ok: Bool?
    var summary: String?
    var message: String?
    var code: String?
    var action: String?
    var button: String?
    var safe: Bool?
    var reason: String?
    var params: JSONValue?
    var stopReason: String?
    var usage: JSONValue?
    var durationMs: Double?
    /// SSE type == "widget"：模型在回答中嵌入的交互活动窗口。
    var widget: ChatWidget? = nil
}

// MARK: - 请求体

struct ApprovalBody: Encodable {
    var checked: Bool?
    var confirmRepair: Bool?
    var motionAck: Bool?
    var motionApproved: Bool?
    var stopPlan: String?
    var controlApproved: Bool?
}

struct RunParams: Encodable {
    var jointId: Int?
    var layer: String?
    var expectedAngle: Double?
    var actualAngle: Double?
    var expectedOffset: Double?
    var capture: String?
    var sign: Int?
    var note: String?
    var phase: String?
    var expectedZero: Double?
    var description: String?
    var part: String?
    var since: String?
    var recent: String?
    var error: String?
    var images: [String]?
    var captures: [String]?
    var observations: String?
}

struct RunSettings: Encodable {
    var concurrency: Int?
}

struct RunBody: Encodable {
    var sessionId: String
    var action: String
    var mode: String?
    var params: RunParams?
    var approval: ApprovalBody?
    var scenario: String?
    var settings: RunSettings?
    /// 多机器人会话：目标机器人别名；nil 表示主机器人。
    var robot: String? = nil
}

struct ConnectBody: Encodable {
    var sessionId: String
    var host: String
    var user: String?
    var port: Int?
    var proxy: String?
    /// true：追加到会话已连接机器人列表（同 host 原地更新并保留别名）；false/nil：旧行为，替换全部。
    var append: Bool? = nil
    /// 台账机器人编号（/api/fleet 中的 id）：用于绑定台账并在动态换址时同步台账地址。
    var robotId: String? = nil
    /// 临时密码：仅进入服务端进程内存，不写磁盘/日志/报告。
    var password: String? = nil
    /// 连接成功时尝试把本机公钥写入机器人 ~/.ssh/authorized_keys。
    var installKey: Bool? = nil
    /// 用户已核对主机指纹变化后，确认用新指纹刷新台账/known_hosts 并重连。
    var resetHostKey: Bool? = nil
    var expectedFingerprint: String? = nil
}

/// 实验室多机设备台账条目（GET /api/fleet）。
struct FleetRobot: Decodable, Equatable, Identifiable {
    var id: String
    var name: String?
    var host: String?
    var user: String?
    var port: Int?
    var proxy: String?
    var model: String?
    var disabledJointIds: [Int]?
    var notes: String?
    var hostKeyFingerprint: String?
    var lastVerifiedAt: String?
    var lastSelfcheck: FleetSelfcheckRecord?
    var selfcheck: FleetSelfcheckRecord?
    var lastMotion: FleetMotionRecord?
    var updatedAt: String?

    var displayLabel: String {
        var parts = [id, host ?? "未登记 IP"]
        if let name, !name.isEmpty, name != id { parts.append(name) }
        return parts.joined(separator: " · ")
    }

    /// Web/Windows 兼容：部分历史记录叫 selfcheck，新记录叫 lastSelfcheck。
    var effectiveSelfcheck: FleetSelfcheckRecord? { lastSelfcheck ?? selfcheck }
}

struct FleetSelfcheckSummary: Decodable, Equatable {
    var ok: Int?
    var warn: Int?
    var fail: Int?
    var unknown: Int?
}

struct FleetSelfcheckRecord: Decodable, Equatable {
    var at: String?
    var checkedHost: String?
    var staleForCurrentHost: Bool?
    var status: String?
    var hostname: String?
    var robotModel: String?
    var summary: FleetSelfcheckSummary?
    var criticalUnknown: Bool?
    var criticalUnknownIds: [Int]?
    var reportPath: String?
    var error: String?
}

struct FleetMotionRecord: Decodable, Equatable {
    var at: String?
    var inspectionId: String?
    var verdict: String?
    var verdictLabel: String?
    var healthyCount: Int?
    var testedCount: Int?
    var passedCount: Int?
    var confirmedCount: Int?
    var abnormalJointIds: [Int]?
    var disabledJointIds: [Int]?
    var pendingJointIds: [Int]?
    var pendingObservationJointIds: [Int]?
    var reportPath: String?
}

struct FleetSummary: Decodable, Equatable {
    var total: Int?
    var checked: Int?
    var healthy: Int?
    var warn: Int?
    var fail: Int?
    var unreachable: Int?
    var staleSelfcheck: Int?
    var withDisabledJoints: Int?
}

struct FleetPayload: Decodable {
    var ok: Bool?
    var robots: [FleetRobot]?
    var summary: FleetSummary?
}

/// /api/connect 409（SSH_HOST_KEY_CHANGED / SSH_HOST_KEY_UNVERIFIED）返回的主机指纹挑战。
struct HostKeyChallenge: Equatable, Identifiable {
    var id = UUID()
    var code: String
    var message: String
    var host: String
    var robotId: String
    var oldFingerprint: String
    var newFingerprint: String
    var newFingerprintsDisplay: String

    var canReset: Bool { !newFingerprint.isEmpty }

    static func from(error: APIError, fallbackHost: String, fallbackRobotId: String) -> HostKeyChallenge? {
        guard error.status == 409,
              let code = error.code,
              code == "SSH_HOST_KEY_CHANGED" || code == "SSH_HOST_KEY_UNVERIFIED"
        else { return nil }
        let root = error.payload?.objectValue ?? [:]
        let hk = root["hostKey"]?.objectValue ?? [:]
        let oldList = fingerprints(
            root["oldFingerprints"] ?? hk["oldFingerprints"],
            fallback: hk["recordedFingerprint"]?.stringValue
                ?? root["recordedFingerprint"]?.stringValue
                ?? hk["oldFingerprint"]?.stringValue ?? ""
        )
        let newList = fingerprints(
            root["newFingerprints"] ?? hk["newFingerprints"],
            fallback: hk["currentFingerprint"]?.stringValue
                ?? root["currentFingerprint"]?.stringValue
                ?? hk["newFingerprint"]?.stringValue ?? ""
        )
        let host = (root["host"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? fallbackHost
        let robotId = (root["robotId"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? fallbackRobotId
        return HostKeyChallenge(
            code: code,
            message: error.message,
            host: host,
            robotId: robotId,
            oldFingerprint: oldList.joined(separator: " / "),
            newFingerprint: newList.first ?? "",
            newFingerprintsDisplay: newList.joined(separator: " / ")
        )
    }

    private static func fingerprints(_ value: JSONValue?, fallback: String) -> [String] {
        var out: [String] = []
        if case .array(let items)? = value {
            for item in items {
                if let object = item.objectValue,
                   let fp = object["fingerprint"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !fp.isEmpty {
                    out.append(fp)
                } else if let text = item.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                    out.append(text)
                }
            }
        }
        if out.isEmpty {
            let text = fallback.trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { out.append(text) }
        }
        return out
    }
}

struct DisconnectBody: Encodable {
    var sessionId: String
    /// 指定只断开这台机器人（host）；nil 表示断开全部。
    var host: String? = nil
}

/// `/api/robot/exec`：高危 SSH 命令的人工确认执行（只有用户在确认弹窗勾选后才发 confirm=true）。
struct ExecBody: Encodable {
    var sessionId: String
    var command: String
    var confirm: Bool
    var robot: String? = nil
}

struct ExecResult: Decodable {
    var ok: Bool?
    var exitCode: Int?
    var timedOut: Bool?
    var durationMs: Double?
    var stdout: String?
    var stderr: String?
    var note: String?
    var blocked: Bool?
    var approvalRequired: Bool?
    var reasons: [String]?
}

struct ExecResponse: Decodable {
    var ok: Bool?
    var exec: ExecResult?
    var logs: [String]?
}

struct CreateSessionBody: Encodable {
    var title: String?
}

struct UploadBody: Encodable {
    var name: String?
    var mime: String
    var data: String
}

struct ObservationsBody: Encodable {
    var observations: [String: JSONValue]
}

struct ModelConfigBody: Encodable {
    var baseUrl: String?
    var model: String?
    var apiKey: String?
}

struct SettingsBody: Encodable {}
