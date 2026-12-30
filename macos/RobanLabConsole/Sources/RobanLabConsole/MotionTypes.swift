import Foundation

// MARK: - 标准运动测试目录（GET /api/motion/registry）

struct MotionSkeleton: Decodable, Equatable {
    var parent: Int?
    var length: Double?
}

struct MotionJointInfo: Decodable, Equatable, Identifiable {
    var id: Int
    var label: String?
    var name: String?
    var group: String?
    var initPoseDeg: Double?
    var maxSpeedDegPerSec: Double?
    var requiresSuspension: Bool?
    var mappingStatus: String?
    var provisionalSoftLimitsDeg: [Double]?
    var skeleton: MotionSkeleton?

    var displayName: String { label ?? name ?? "J\(id)" }

    var groupLabel: String {
        switch group {
        case "head": return "头部"
        case "left_arm": return "左臂"
        case "right_arm": return "右臂"
        case "arms": return "双臂"
        case "left_leg": return "左腿"
        case "right_leg": return "右腿"
        case "legs": return "双腿"
        case "legs_roll_yaw": return "双腿滚转/偏航"
        default: return group ?? "关节"
        }
    }
}

struct MotionSymptom: Decodable, Equatable, Identifiable {
    var key: String?
    var region: String?
    var label: String?
    var text: String?
    var aliases: [String]?
    var jointIds: [Int]?
    var leftJointIds: [Int]?
    var rightJointIds: [Int]?

    var id: String { key ?? label ?? text ?? UUID().uuidString }
    var displayText: String { text ?? label ?? key ?? "" }
    var chipLabel: String { label ?? text ?? key ?? "" }
}

struct MotionTrajectorySpec: Decodable, Equatable {
    var amplitudeDeg: Double?
    var maxSpeedDegPerSec: Double?
    var holdMs: Double?
    var returnToStart: Bool?
    var scale: Double?
    var waypoints: JSONValue?
    /// 新轨迹（如缩放类轨迹）的目标路径点；非空表示参数使用 scale/speed，而不是 amplitudeDeg/speed。
    var targetWaypoints: JSONValue?
    var stagingPoseDeg: JSONValue?

    var hasWaypoints: Bool {
        guard let targetWaypoints else { return false }
        if case .array(let items) = targetWaypoints { return !items.isEmpty }
        return false
    }
}

struct MotionThresholds: Decodable, Equatable {
    var maxAbsErrorDeg: Double?
    var rmseDeg: Double?
    var endpointErrorDeg: Double?
    var holdDriftDeg: Double?
    var returnErrorDeg: Double?
    var maxResponseDelayMs: Double?
    var minSampleRateHz: Double?
    var maxDataAgeMs: Double?
    var baselineStatus: String?
}

struct MotionCatalogGroup: Decodable, Equatable, Identifiable {
    var key: String
    var label: String
    var count: Int

    var id: String { key }
}

struct MotionCase: Decodable, Equatable, Identifiable {
    var testId: String
    var version: Int?
    var jointIds: [Int]? = nil
    var mode: String? = nil
    var lifecycle: String? = nil
    var requiresSuspension: Bool? = nil
    var supportProfile: String? = nil
    var allowCommissioning: Bool? = nil
    var kinematicConstraint: String? = nil
    var trajectorySpec: MotionTrajectorySpec? = nil
    var thresholds: MotionThresholds? = nil
    var observationChecklist: [String]? = nil
    var testedJointIds: [Int]? = nil
    var clearanceJointIds: [Int]? = nil
    var supportJointIds: [Int]? = nil
    var avoidsJointIds: [Int]? = nil
    var title: String? = nil
    var name: String? = nil
    var catalogGroup: String? = nil
    var catalogOrder: Int? = nil
    var durationSec: Double? = nil
    var hwStatus: String? = nil
    var note: String? = nil
    var speedSummary: String? = nil
    var isSuspendedSpecial: Bool? = nil
    var usageHint: String? = nil

    var id: String { testId }
    var effectiveJointIds: [Int] { jointIds ?? testedJointIds ?? [] }
    var displayTitle: String { title ?? name ?? testId }
}

struct MotionRegistry: Decodable, Equatable {
    var ok: Bool? = nil
    var joints: [MotionJointInfo]? = nil
    var cases: [MotionCase]? = nil
    var defaultCaseId: String? = nil
    var catalogGroups: [MotionCatalogGroup]? = nil
    var plannerOnlyCount: Int? = nil
    var mirrorPairs: [[Int]]? = nil
    var mappingVersion: Int? = nil
    var coverage: JSONValue? = nil
    var suspensionKeys: [String]? = nil
    var symptomCatalog: [MotionSymptom]? = nil

    var allCases: [MotionCase] { cases ?? [] }
    var allCatalogGroups: [MotionCatalogGroup] { catalogGroups ?? [] }
    var allJoints: [MotionJointInfo] { joints ?? [] }
    var allSuspensionKeys: [String] { suspensionKeys ?? MotionTestOptions.suspensionKeys }
}

// MARK: - 用例预演（GET /api/motion/case、POST /api/motion/prepare）

struct MotionRequiredApprovals: Decodable, Equatable {
    var suspensionRequired: Bool?
    var commissioningRequired: Bool?
    var suspensionKeys: [String]?
}

struct MotionRecommendedAlternative: Decodable, Equatable, Identifiable {
    var testId: String?
    var title: String?
    var reason: String?
    var decisionReason: String?
    var blockedJointIds: [Int]?
    var jointIds: [Int]?

    var id: String { testId ?? title ?? reason ?? "alternative" }
    var displayText: String {
        [testId, title].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct MotionParams: Codable, Equatable {
    var amplitudeDeg: Double? = nil
    var speedDegPerSec: Double? = nil
    var scale: Double? = nil
}

struct MotionParamsPayload: Encodable, Equatable {
    var amplitudeDeg: Double? = nil
    var speedDegPerSec: Double? = nil
    var scale: Double? = nil

    var isEmpty: Bool { amplitudeDeg == nil && speedDegPerSec == nil && scale == nil }
}

struct MotionPlanSample: Decodable, Equatable {
    var t: Double?
    var targets: [String: Double]?
}

struct MotionPlanSummary: Decodable, Equatable {
    var testId: String?
    var version: Int?
    var jointIds: [Int]?
    var samples: [MotionPlanSample]?
    var holds: [JSONValue]?
    var softLimits: JSONValue?
    var maxSpeedDegPerSec: Double?
    var timeoutSec: Double?
    var ctlId: JSONValue?
    var transport: String?
    var startPoseToleranceDeg: Double?
}

struct MotionPhaseStep: Decodable, Equatable, Identifiable {
    var index: Int?
    var phase: String?
    var label: String?
    var startSec: Double?
    var reachSec: Double?
    var holdEndSec: Double?
    var targets: JSONValue?

    var id: String { "\(index ?? 0)|\(label ?? phase ?? "")|\(startSec ?? 0)" }
}

struct MotionPreviewFrame: Decodable, Equatable {
    var t: Double?
    var anglesDeg: [Double]?
}

struct MotionPoint: Decodable, Equatable {
    var x: Double
    var y: Double
    var z: Double
}

struct MotionSchematicFrame: Decodable, Equatable {
    var t: Double?
    var joints: [MotionPoint]?
    /// 末端位姿（键为关节编号 "6"/"12"/"19"/"20"/"22"），用于绘制脚板、手爪、头部目镜与 3D 轨迹弧。
    var endEffectors: [String: MotionPoint]? = nil
}

/// `/api/motion/case` 与 `/api/motion/prepare` 共用的预演模型（响应字段全部可选以兼容两端差异）。
struct MotionPrepared: Decodable, Equatable {
    var ok: Bool? = nil
    var testCase: MotionCase? = nil
    var params: MotionParams? = nil
    var plan: MotionPlanSummary? = nil
    var trajectoryHash: String? = nil
    var joints: [MotionJointInfo]? = nil
    var previewFrames: [MotionPreviewFrame]? = nil
    var schematicFrames: [MotionSchematicFrame]? = nil
    var warning: String? = nil
    var stopInstructions: JSONValue? = nil
    var phaseTimeline: [MotionPhaseStep]? = nil
    var kinematicConstraint: JSONValue? = nil
    /// 新轨迹用例（targetWaypoints）返回 {关节编号: 角度} 对象；旧用例为 null。保留 JSONValue 兼容两种形态。
    var stagingPoseDeg: JSONValue? = nil
    var scale: Double? = nil
    var testedJointIds: [Int]? = nil
    var clearanceJointIds: [Int]? = nil
    var supportJointIds: [Int]? = nil
    var avoidsJointIds: [Int]? = nil
    var mirrorPairs: [[Int]]? = nil
    var supportProfile: String? = nil
    var disabledJointIds: [Int]? = nil
    var recommendedAlternatives: [MotionRecommendedAlternative]? = nil
    var requiredApprovals: MotionRequiredApprovals? = nil
    var mode: String? = nil
    var robotBinding: String? = nil
    var motionPlanId: String? = nil
    var expiresAt: Double? = nil
    var suspensionKeys: [String]? = nil

    var effectiveTestCase: MotionCase? { testCase }
    var stopText: String {
        guard let stopInstructions else { return "" }
        if case .string(let text) = stopInstructions { return text }
        if case .array(let items) = stopInstructions {
            return items.compactMap { $0.stringValue }.joined(separator: "\n")
        }
        return stopInstructions.compactValue
    }
}

extension JSONValue {
    var doubleValue: Double? {
        if case .number(let value) = self { return value }
        if case .string(let text) = self { return Double(text) }
        return nil
    }

    var intValue: Int? {
        if case .number(let value) = self { return Int(value) }
        if case .string(let text) = self { return Int(text) }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var compactValue: String {
        if case .string(let text) = self { return text }
        if case .number(let n) = self { return n == n.rounded() ? "\(Int64(n))" : "\(n)" }
        return compact
    }
}

// MARK: - 自然语言故障申报

struct MotionFaultCandidate: Decodable, Equatable, Identifiable {
    var id: Int?
    var plainName: String?
    var label: String?
    var name: String?

    var key: String { "\(id ?? 0)|\(plainName ?? label ?? "")" }
    var displayName: String { plainName ?? label ?? name ?? (id.map { "J\($0)" } ?? "") }
}

struct MotionFaultGroup: Decodable, Equatable, Identifiable {
    var question: String?
    var clause: String?
    var candidates: [MotionFaultCandidate]?

    var id: String { "\(question ?? clause ?? "")|\((candidates ?? []).map(\.key).joined(separator: ","))" }
}

struct MotionFaultMatch: Decodable, Equatable, Identifiable {
    var id: Int?
    var label: String?
    var plainName: String?
    var mappingStatus: String?
    var clause: String?
    var symptom: String?
    var reason: String?

    var key: String { "\(id ?? 0)|\(clause ?? "")|\(reason ?? "")" }
}

struct MotionFaultParse: Decodable, Equatable {
    var text: String? = nil
    var status: String? = nil
    var source: String? = nil
    var llmUsed: Bool? = nil
    var fallbackReason: String? = nil
    var llmSummary: String? = nil
    var resolvedJointIds: [Int]? = nil
    var matches: [MotionFaultMatch]? = nil
    var excluded: [JSONValue]? = nil
    var repairedSuggestions: [JSONValue]? = nil
    var ambiguous: [MotionFaultGroup]? = nil
    var disagreements: [MotionFaultGroup]? = nil
    var unmatched: [JSONValue]? = nil
    var needsClarification: Bool? = nil
    var poseCheckRequired: Bool? = nil
    var candidates: [MotionFaultCandidate]? = nil
}

/// `/api/motion/parse-faults` 与 `/api/motion/fault-draft` 响应（顶层直接是解析字段 + 草稿元数据）。
struct MotionFaultDraft: Decodable, Equatable {
    var ok: Bool? = nil
    var draftId: String? = nil
    var robotId: String? = nil
    var text: String? = nil
    var status: String? = nil
    var source: String? = nil
    var llmUsed: Bool? = nil
    var fallbackReason: String? = nil
    var llmSummary: String? = nil
    var resolvedJointIds: [Int]? = nil
    var matches: [MotionFaultMatch]? = nil
    var excluded: [JSONValue]? = nil
    var repairedSuggestions: [JSONValue]? = nil
    var ambiguous: [MotionFaultGroup]? = nil
    var disagreements: [MotionFaultGroup]? = nil
    var unmatched: [JSONValue]? = nil
    var needsClarification: Bool? = nil
    var poseCheckRequired: Bool? = nil
    var candidates: [MotionFaultCandidate]? = nil
    var fleetDisabledJointIds: [Int]? = nil
    var mergedDisabledJointIds: [Int]? = nil
    var suggestedPlan: MotionPlanSuiteResponse? = nil

    var candidateJoints: [MotionFaultCandidate] {
        var out: [MotionFaultCandidate] = []
        var seen = Set<String>()
        for group in (ambiguous ?? []) + (disagreements ?? []) {
            for item in group.candidates ?? [] where !seen.contains(item.key) {
                seen.insert(item.key)
                out.append(item)
            }
        }
        for item in candidates ?? [] where !seen.contains(item.key) {
            seen.insert(item.key)
            out.append(item)
        }
        return out
    }
}

// MARK: - 验机队列（POST /api/motion/plan-suite）

struct MotionPlanStep: Decodable, Equatable, Identifiable {
    var stepNo: Int? = nil
    var group: String? = nil
    var testId: String? = nil
    var title: String? = nil
    var jointIds: [Int]? = nil
    var testedJointIds: [Int]? = nil
    var clearanceJointIds: [Int]? = nil
    var supportJointIds: [Int]? = nil
    var avoidsJointIds: [Int]? = nil
    var requiresSuspension: Bool? = nil
    var supportProfile: String? = nil
    var degraded: Bool? = nil
    var recommendedParams: MotionParams? = nil
    var decisionReason: String? = nil
    var clearanceNotice: String? = nil
    var reason: String? = nil

    var id: String { "\(stepNo ?? 0)|\(testId ?? title ?? "")" }
}

struct MotionManualRepairItem: Decodable, Equatable, Identifiable {
    var jointId: Int? = nil
    var reason: String? = nil
    var title: String? = nil

    var id: String { "\(jointId ?? 0)|\(reason ?? title ?? "")" }
}

struct MotionPlanSuiteResponse: Decodable, Equatable {
    var ok: Bool? = nil
    var status: String? = nil
    var faultConfirmationId: String? = nil
    var robotId: String? = nil
    var inspectionId: String? = nil
    var supportMode: String? = nil
    var disabledJointIds: [Int]? = nil
    var steps: [MotionPlanStep]? = nil
    var manualOrRepair: [MotionManualRepairItem]? = nil
    var blockedInCurrentMode: [JSONValue]? = nil
    var suspendedUpgradeSteps: [MotionPlanStep]? = nil
    var decisionTree: [JSONValue]? = nil
    var needsSuspension: Bool? = nil
    var coverage: JSONValue? = nil
    var plannedJointIds: [Int]? = nil
    var clearanceOnlyJointIds: [Int]? = nil
    var pendingSuspensionJointIds: [Int]? = nil
    var manualOrRepairJointIds: [Int]? = nil

    var allSteps: [MotionPlanStep] { steps ?? [] }
}

struct MotionConfirmation: Decodable, Equatable {
    var ok: Bool? = nil
    var status: String? = nil
    var faultConfirmationId: String? = nil
    var robotId: String? = nil
    var confirmedJointIds: [Int]? = nil
    var clearJointIds: [Int]? = nil
    var effectiveDisabledJointIds: [Int]? = nil
    var savedToFleet: Bool? = nil
    var expiresAt: Double? = nil
}

// MARK: - 执行、评估与人工观察

struct MotionObservation: Codable, Equatable {
    var physicalMotionMatchesPreview: Bool? = nil
    var directionCorrect: Bool? = nil
    var visiblePoseOffset: Bool? = nil
    var unusualNoiseOrSlip: Bool? = nil
    var inabilityToHold: Bool? = nil
    var notes: String? = nil
}

struct MotionJointMetric: Decodable, Equatable {
    var maxAbsErrorDeg: Double?
    var rmseDeg: Double?
    var returnErrorDeg: Double?
    var sampleRateHz: Double?
    var dataQuality: String?
    var withinThresholds: Bool?
}

struct MotionJointEvaluation: Decodable, Equatable, Identifiable {
    var id: Int?
    var dataQuality: String?
    var maxAbsErrorDeg: Double?
    var rmseDeg: Double?
    var endpointErrorDeg: Double?
    var holdDriftDeg: Double?
    var returnErrorDeg: Double?
    var responseDelayMs: Double?
    var sampleRateHz: Double?
    var withinThresholds: Bool?

    var key: String { "\(id ?? 0)" }
}

struct MotionIMUSummary: Decodable, Equatable {
    var available: Bool?
    var sampleCount: Int?
    var baselineRollDeg: Double?
    var baselinePitchDeg: Double?
    var maxRollDriftDeg: Double?
    var maxPitchDriftDeg: Double?
}

struct MotionEvaluation: Decodable, Equatable {
    var verdict: String? = nil
    var triage: String? = nil
    var softwareStatus: String? = nil
    var feedbackSource: String? = nil
    var scope: String? = nil
    var reasons: [String]? = nil
    var joints: [MotionJointEvaluation]? = nil
    var imuSummary: MotionIMUSummary? = nil
    var symmetry: [JSONValue]? = nil
    var baselineStatus: String? = nil
    var independentMeasurement: Bool? = nil
}

struct MotionExecutionResult: Decodable, Equatable {
    var errors: [JSONValue]? = nil
    var stoppedSafely: Bool? = nil
    var cancelled: Bool? = nil
    var cancelState: String? = nil
    var controlReleased: Bool? = nil
    var durationMs: Double? = nil
    var preflight: JSONValue? = nil
    var postState: JSONValue? = nil

    var errorTexts: [String] {
        (errors ?? []).map { item -> String in
            if case .string(let text) = item { return text }
            return item.compactValue
        }
    }
}

/// 执行记录（`/api/motion/execute`、`/api/motion/observe`、`/api/motion/executions` 共用）。
/// 持久化历史条目是扁平字段（jointMetrics/reasons/stoppedSafely/errors），这里全部可选兼容。
struct MotionExecutionRecord: Decodable, Equatable, Identifiable {
    var ok: Bool? = nil
    var executionId: String? = nil
    var testId: String? = nil
    var mode: String? = nil
    var startedAt: String? = nil
    var updatedAt: String? = nil
    var trajectoryHash: String? = nil
    var verdict: String? = nil
    var triage: String? = nil
    var observation: MotionObservation? = nil
    var evaluation: MotionEvaluation? = nil
    var result: MotionExecutionResult? = nil
    var report: String? = nil
    var cancelled: Bool? = nil
    var cancelState: String? = nil
    var controlReleased: Bool? = nil
    var entry: FlatEntry? = nil

    // 持久化历史（summarizeRecord）字段
    var reasons: [String]? = nil
    var jointMetrics: [String: MotionJointMetric]? = nil
    var softwareStatus: String? = nil
    var stoppedSafely: Bool? = nil
    var errors: [JSONValue]? = nil
    var durationMs: Double? = nil
    var inspectionId: String? = nil
    var robotId: String? = nil
    var supportProfile: String? = nil
    var disabledJointIds: [Int]? = nil
    var params: MotionParams? = nil

    struct FlatEntry: Decodable, Equatable {
        var observation: MotionObservation? = nil
        var evaluation: MotionEvaluation? = nil
        var verdict: String? = nil
        var triage: String? = nil
        var executionId: String? = nil
    }

    var id: String { executionId ?? UUID().uuidString }
    var displayExecutionId: String { String((executionId ?? "").prefix(8)) }
    var effectiveVerdict: String { verdict ?? evaluation?.verdict ?? entry?.verdict ?? "unknown" }
    var effectiveTriage: String { triage ?? evaluation?.triage ?? entry?.triage ?? "insufficient_evidence" }
    var effectiveObservation: MotionObservation? { observation ?? entry?.observation }
    var effectiveReasons: [String] {
        evaluation?.reasons ?? reasons ?? []
    }
    var effectiveSoftwareStatus: String? {
        evaluation?.softwareStatus ?? softwareStatus
    }
    var effectiveTestId: String? { testId }

    /// 合并当前测试记录与持久化历史里的关节指标（持久化项为 [String: MotionJointMetric]）。
    var effectiveJoints: [MotionJointEvaluation] {
        if let joints = evaluation?.joints, !joints.isEmpty { return joints }
        guard let metrics = jointMetrics else { return [] }
        return metrics.compactMap { key, value in
            MotionJointEvaluation(
                id: Int(key) ?? 0,
                dataQuality: value.dataQuality,
                maxAbsErrorDeg: value.maxAbsErrorDeg,
                rmseDeg: value.rmseDeg,
                endpointErrorDeg: nil,
                holdDriftDeg: nil,
                returnErrorDeg: value.returnErrorDeg,
                responseDelayMs: nil,
                sampleRateHz: value.sampleRateHz,
                withinThresholds: value.withinThresholds
            )
        }.sorted { ($0.id ?? 0) < ($1.id ?? 0) }
    }

    var effectiveCancelled: Bool { result?.cancelled ?? cancelled ?? false }
    var effectiveCancelState: String? { result?.cancelState ?? cancelState }
    var effectiveControlReleased: Bool? { result?.controlReleased ?? controlReleased }
    var effectiveStoppedSafely: Bool? { result?.stoppedSafely ?? stoppedSafely }
    var effectiveErrors: [String] { result?.errorTexts ?? (errors ?? []).map(\.compactValue) }
    var effectiveDurationMs: Double? { result?.durationMs ?? durationMs }

    /// 合并 `{entry:{...}}` 包装后的记录（与 Web/Windows slimMotionRecord 对齐）。
    var unwrapped: MotionExecutionRecord {
        guard let entry else { return self }
        var copy = self
        copy.verdict = verdict ?? entry.verdict
        copy.triage = triage ?? entry.triage
        copy.observation = observation ?? entry.observation
        copy.evaluation = evaluation ?? entry.evaluation
        copy.executionId = executionId ?? entry.executionId
        return copy
    }
}

struct MotionExecutionsResponse: Decodable {
    var ok: Bool? = nil
    var executions: [MotionExecutionRecord]? = nil
    var persistedExecutions: [MotionExecutionRecord]? = nil
}

struct MotionCancelResponse: Decodable {
    var ok: Bool? = nil
    var cancelled: Bool? = nil
    var alreadyRequested: Bool? = nil
    var cancelState: String? = nil
    var sessionId: String? = nil
    var motionPlanId: String? = nil
    var testId: String? = nil
    var mode: String? = nil
    var message: String? = nil
}

// MARK: - 请求体

struct MotionParseFaultsBody: Encodable {
    var sessionId: String
    var text: String
    var supportMode: String
    var llmMode: String
}

struct MotionConfirmFaultsBody: Encodable {
    var sessionId: String
    var confirmedJointIds: [Int]
    var clarificationResolved: Bool
    var saveToFleet: Bool
    var draftId: String? = nil
    var clearJointIds: [Int]? = nil
}

struct MotionPlanSuiteBody: Encodable {
    var sessionId: String
    var disabledJointIds: [Int]
    var supportMode: String
    var includeHead: Bool
    var includeArms: Bool
    var includeLegs: Bool
}

struct MotionPrepareBody: Encodable {
    var sessionId: String
    var testId: String
    var mode: String
    var disabledJointIds: [Int]
    var params: MotionParamsPayload? = nil
}

struct MotionExecuteBody: Encodable {
    var sessionId: String
    var motionPlanId: String
    var mode: String
    var testId: String
    var trajectoryHash: String
    var confirm: Bool
    var motionApproved: Bool
    var previewConfirmed: Bool
    var operatorPresent: Bool
    var workspaceClear: Bool
    var supportConfirmed: Bool
    var commissioningApproved: Bool
    var stopPlan: String
    var suspensionChecklist: [String: Bool]
    var debug: Bool
    var disabledJointIds: [Int]
}

struct MotionObserveBody: Encodable {
    var sessionId: String
    var executionId: String
    var observation: MotionObservation
}

struct MotionCancelBody: Encodable {
    var sessionId: String
    var motionPlanId: String
}

// MARK: - 状态与选项

enum MotionTestOptions {
    static let supportModes: [(String, String)] = [
        ("ground_then_suspended", "先平地后悬空"),
        ("standing", "仅平地"),
        ("suspended", "全程悬空")
    ]
    static let supportModeShort: [String: String] = [
        "ground_then_suspended": "先平地后悬空",
        "suspended": "全程悬空",
        "standing": "仅平地"
    ]
    static let llmModes: [(String, String)] = [
        ("auto", "自动判断"),
        ("always", "总是复核"),
        ("off", "仅本机解析")
    ]
    static let suspensionKeys = [
        "dynamicLoadApproved", "anchorInspected", "legClearance", "cablesClear",
        "stableSuspension", "supervisorAndEmergencyStop", "suspendedOnly"
    ]
    static let suspensionLabels: [String: String] = [
        "dynamicLoadApproved": "动态载荷已评估批准",
        "anchorInspected": "吊点与吊带已检查可靠",
        "legClearance": "腿部全行程净空确认",
        "cablesClear": "线缆无缠绕拉扯",
        "stableSuspension": "悬吊稳定无晃动",
        "supervisorAndEmergencyStop": "现场监护人与急停就绪",
        "suspendedOnly": "确认全程悬空不触地"
    ]

    static func supportLabel(_ key: String) -> String {
        supportModes.first { $0.0 == key }?.1 ?? key
    }

    static func lifecycleLabel(_ lifecycle: String?) -> String {
        switch lifecycle {
        case "hardware_approved": return "实机已批准"
        case "enabled": return "已启用"
        case "simulation_checked": return "仿真已验证"
        default: return "草案"
        }
    }

    static func lifecycleTone(_ lifecycle: String?) -> String {
        switch lifecycle {
        case "hardware_approved", "enabled": return "ok"
        case "simulation_checked": return "accent"
        default: return "warn"
        }
    }

    /// 故障解析来源标签（与 Windows MotionPage.sourceLabel / 提示文案一致）。
    static func sourceLabel(_ source: String?) -> String {
        switch source {
        case "rules": return "本机解析"
        case "llm": return "DeepSeek 语义复核"
        case "hybrid": return "联合语义复核"
        case let value?: return value.isEmpty ? "本机解析" : value
        default: return "本机解析"
        }
    }

    static func isHardwareApproved(_ lifecycle: String?) -> Bool {
        lifecycle == "hardware_approved" || lifecycle == "enabled"
    }

    static func verdictLabel(_ verdict: String?) -> String {
        switch verdict {
        case "pass": return "通过"
        case "fail", "abnormal": return "异常"
        case "warn": return "注意"
        case "inconclusive": return "待现场观察确认"
        case "aborted": return "已中止"
        case let value?: return value.isEmpty ? "待确认" : value
        default: return "待确认"
        }
    }

    /// 执行器 / 服务端错误码 → 可读中文提示（前缀匹配；STREAM_LATE_OR_DISCONNECTED 必须排在 STREAM_LATE 之前）。
    static func motionErrorHint(_ code: String) -> String {
        let c = code
        if c.hasPrefix("OVER_TEMP") { return "舵机温度超过 70°C，请冷却后再测" }
        if c.hasPrefix("START_POSE") { return "起始姿态偏离初始姿态超过 3°，请先恢复标准初始姿态" }
        if c.hasPrefix("SUPPORT_POSE") { return "承重/支撑关节偏离初始姿态，请恢复标准初始姿态" }
        if c.hasPrefix("STREAM_LATE_OR_DISCONNECTED") { return "控制指令流延迟或订阅端断开，执行器已安全停止" }
        if c.hasPrefix("PUBLISHER_DISCONNECTED") { return "BodyHub 指令订阅端未连接，执行器已安全停止" }
        if c.hasPrefix("STREAM_LATE") { return "控制指令流延迟超过阈值，执行器已安全停止" }
        if c.hasPrefix("FEEDBACK_TIMEOUT") { return "关节反馈超时，执行器已安全停止" }
        if c.hasPrefix("CONTROL_LOST") { return "控制权丢失，已停止发送指令" }
        if c.hasPrefix("ACQUIRE_FAILED") { return "申请控制权失败（可能被其他主控占用）" }
        if c.hasPrefix("BUSY") { return "BodyHub 忙或未处于 preReady/主控空闲状态" }
        if c.hasPrefix("DISABLED_JOINT_OFFSET") { return "隔离关节偏转超出容差" }
        if c.hasPrefix("LIMIT_EXCEEDED") { return "超出限位或速度限制" }
        if c.hasPrefix("CANCELLED") { return "已取消" }
        if c.hasPrefix("REMOTE_RESULT_UNKNOWN") { return "远端结果未知，请现场核对停止状态" }
        return c
    }

    static func verdictTone(_ verdict: String?) -> String {
        switch verdict {
        case "pass": return "ok"
        case "fail", "abnormal": return "fail"
        case "warn", "inconclusive": return "warn"
        default: return "muted"
        }
    }

    static func triageLabel(_ triage: String?) -> String {
        switch triage {
        case "normal": return "软硬件正常"
        case "software_fault": return "软件或参数问题"
        case "hardware_fault": return "疑似硬件故障"
        case "mixed_or_calibration": return "零位偏移或软硬混合"
        case "insufficient_evidence": return "等待现场观察补全"
        case let value?: return value.isEmpty ? "待归因" : value
        default: return "待归因"
        }
    }

    static func triageTone(_ triage: String?) -> String {
        switch triage {
        case "normal": return "ok"
        case "software_fault", "mixed_or_calibration": return "warn"
        case "hardware_fault": return "fail"
        default: return "muted"
        }
    }

    static func softwareTone(_ status: String?) -> String {
        switch status {
        case "ok": return "ok"
        case "insufficient_evidence": return "warn"
        case "abnormal", "aborted": return "fail"
        default: return "muted"
        }
    }

    static func requiredSuspension(_ testCase: MotionCase?) -> Bool {
        guard let testCase else { return false }
        let standing = testCase.requiresSuspension == false
            && testCase.supportProfile == "flat_ground_standing_guarded"
            && testCase.mode == "coupled"
            && ["closed_chain_squat", "parallelogram_lateral_sway", "closed_chain_stand_combined"].contains(testCase.kinematicConstraint ?? "")
        if testCase.requiresSuspension == true { return true }
        if !standing && testCase.effectiveJointIds.contains(where: { $0 <= 12 }) { return true }
        return false
    }

    static func jointList(_ ids: [Int]) -> String {
        let unique = Array(Set(ids.filter { $0 >= 1 && $0 <= 22 })).sorted()
        return unique.isEmpty ? "无" : unique.map { "J\($0)" }.joined(separator: "、")
    }

    static func normalizeJoints(_ ids: [Int]) -> [Int] {
        Array(Set(ids.filter { $0 >= 1 && $0 <= 22 })).sorted()
    }

    static func cancelStateLabel(_ res: MotionExecutionResult?) -> String {
        guard let res else { return "" }
        let cs = res.cancelState ?? ""
        let rel = res.controlReleased
        if cs == "control_released" && rel == true { return "已安全中止，机器人控制权已释放" }
        if cs == "executor_stopped" && rel == true { return "仿真执行器已安全中止" }
        if rel == false { return "执行器已停止，但机器人控制权尚未释放，请立即现场检查并按停止预案处置" }
        if cs == "cancel_requested" { return "已发出取消请求，等待执行器停止并回传控制权状态" }
        if cs == "stop_unconfirmed_check_on_site" || rel == nil { return "运动停止状态未知，请立即现场核对并按停止预案处置" }
        return "本次运动已中止，请核对现场状态"
    }

    static func cancelStateTone(_ res: MotionExecutionResult?) -> String {
        guard let res else { return "warn" }
        if res.controlReleased == true && (res.cancelState == "control_released" || res.cancelState == "executor_stopped") {
            return "warn"
        }
        return "fail"
    }
}

// MARK: - 预演参数校验（与 Windows motion.py `_validate_motion_params` 对齐）

struct MotionParamValidation: Equatable {
    var params: MotionParamsPayload
    var error: String
}

struct MotionSafeParams: Equatable {
    var amplitudeDeg: String
    var speedDegPerSec: String
    var scale: String
}

enum MotionParamValidator {
    /// 与 Windows motion.py 的 float 解析保持一致：去空白、空串视为未填。
    private static func trimmed(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func isWaypoint(_ spec: MotionTrajectorySpec?) -> Bool {
        spec?.hasWaypoints == true
    }

    /// 实机试运行阶段：remote 模式且用例尚未获批（已批准/已启用/实机已批准之外的均可试运行）。
    static func isRemoteTrial(testCase: MotionCase?, mode: String) -> Bool {
        guard mode == "remote", let testCase else { return false }
        let lifecycle = testCase.lifecycle ?? ""
        if ["approved", "hardware_approved", "enabled"].contains(lifecycle) { return false }
        return testCase.allowCommissioning == true
    }

    /// 按用例轨迹类型校验并过滤参数：新轨迹仅接受 scale/speed，旧轨迹接受 amplitudeDeg/speed。
    static func validate(
        amplitudeDeg: String,
        speedDegPerSec: String,
        scale: String,
        testCase: MotionCase?,
        mode: String
    ) -> MotionParamValidation {
        let spec = testCase?.trajectorySpec
        let waypoint = isWaypoint(spec)
        var errors: [String] = []
        var params = MotionParamsPayload()

        func parseNum(_ raw: String, _ label: String) -> Double? {
            let val = trimmed(raw)
            if val.isEmpty { return nil }
            guard let f = Double(val) else {
                errors.append("\(label)「\(val)」格式不正确，请只填写数字（例如 0.5 或 10）")
                return nil
            }
            if !f.isFinite {
                errors.append("\(label)必须是有限数字")
                return nil
            }
            return f
        }

        let maxSpeed: Double? = {
            guard let value = spec?.maxSpeedDegPerSec, value.isFinite else { return nil }
            return value
        }()
        let speedVal = parseNum(speedDegPerSec, "速度")
        if waypoint {
            if let scaleVal = parseNum(scale, "缩放倍率") {
                if scaleVal < 0.25 || scaleVal > 1 {
                    errors.append("缩放倍率 scale 需在 0.25 – 1 之间（例如 0.5）")
                } else {
                    params.scale = scaleVal
                }
            }
        } else {
            if let ampVal = parseNum(amplitudeDeg, "幅度") {
                if ampVal < 2 {
                    errors.append("幅度 amplitudeDeg 必须不小于 2°（例如 10）")
                } else {
                    params.amplitudeDeg = ampVal
                }
            }
        }
        if let speedVal {
            if speedVal < 2 {
                errors.append("速度 speedDegPerSec 必须不小于 2°/s（例如 10）")
            } else if let maxSpeed, speedVal > maxSpeed {
                errors.append(String(format: "速度 speedDegPerSec 不能超过当前用例上限 %.0f°/s（例如 %.0f）", maxSpeed, min(10.0, maxSpeed)))
            } else {
                params.speedDegPerSec = speedVal
            }
        }

        let remoteTrial = isRemoteTrial(testCase: testCase, mode: mode)
        if remoteTrial, let spec, !waypoint {
            let defaultAmp = spec.amplitudeDeg
            if let effAmp = params.amplitudeDeg ?? defaultAmp, effAmp > 20 {
                let detail: String
                if params.amplitudeDeg != nil {
                    detail = String(format: "当前填写 %.0f°", effAmp)
                } else {
                    detail = String(format: "留空会沿用默认 %.0f°", defaultAmp ?? 0)
                }
                errors.append("实机试运行幅度上限为 20°（\(detail)），请填写幅度（例如 10）或点击「填入安全参数」")
            }
            let defaultSpeed = spec.maxSpeedDegPerSec
            if let effSpeed = params.speedDegPerSec ?? defaultSpeed, effSpeed > 20 {
                let detail: String
                if params.speedDegPerSec != nil {
                    detail = String(format: "当前填写 %.0f°/s", effSpeed)
                } else {
                    detail = String(format: "留空会沿用默认 %.0f°/s", defaultSpeed ?? 0)
                }
                errors.append("实机试运行速度上限为 20°/s（\(detail)），请填写速度（例如 10）")
            }
        }

        return MotionParamValidation(params: params, error: errors.joined(separator: "；"))
    }

    /// 「填入安全参数」：按用例轨迹类型与实机试运行上限填入保守参数。
    static func safeParams(testCase: MotionCase?) -> MotionSafeParams {
        let spec = testCase?.trajectorySpec
        let waypoint = isWaypoint(spec)
        var amplitude = ""
        var scale = ""
        var speed = ""
        if waypoint {
            scale = "0.5"
            if let ms = spec?.maxSpeedDegPerSec, ms.isFinite {
                speed = fmtG(max(2.0, min(ms, 15.0)))
            }
        } else {
            let rawAmp = spec?.amplitudeDeg.flatMap { $0.isFinite ? $0 : nil } ?? 10.0
            amplitude = fmtG(max(2.0, min(rawAmp, 20.0)))
            let rawSpeed: Double = {
                if let ms = spec?.maxSpeedDegPerSec, ms.isFinite { return ms }
                return 10.0
            }()
            speed = fmtG(max(2.0, min(rawSpeed, 20.0)))
        }
        return MotionSafeParams(amplitudeDeg: amplitude, speedDegPerSec: speed, scale: scale)
    }

    private static func fmtG(_ value: Double) -> String {
        String(format: "%g", value)
    }
}

// MARK: - 设备台账隔离关节严格校验（清除临时隔离时保留台账固有故障）

enum MotionFleetLedger {
    static func error(_ message: String) -> APIError {
        APIError(message: message, status: nil, code: nil)
    }

    /// 校验 `GET /api/fleet` 的 robots 数组并按当前机器人（台账编号 id / 连接 host）提取其固有 disabledJointIds。
    /// 任何格式异常或台账编号/地址不一致都抛出带明确中文信息的 APIError，调用方必须放弃清除。
    static func strictDisabledJointIds(robots: JSONValue?, robotId: String, host: String) throws -> [Int] {
        guard let robots else { throw error("设备台账响应格式异常") }
        guard case .array(let items) = robots else { throw error("设备台账响应格式异常") }
        for item in items {
            guard item.objectValue != nil else { throw error("设备台账条目格式异常") }
        }
        let rid = robotId.trimmingCharacters(in: .whitespacesAndNewlines)
        let hostKey = host.trimmingCharacters(in: .whitespacesAndNewlines)
        if rid.isEmpty && hostKey.isEmpty { return [] }
        func field(_ item: JSONValue, _ key: String) -> String {
            guard let value = item.objectValue?[key] else { return "" }
            if case .string(let text) = value { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
            if case .number(let n) = value, n == n.rounded() { return String(Int64(n)) }
            return ""
        }
        let byId = items.filter { !rid.isEmpty && field($0, "id") == rid }
        let byHost = items.filter { !hostKey.isEmpty && field($0, "host") == hostKey }
        if byId.count > 1 || byHost.count > 1 {
            throw error("设备台账存在重复记录")
        }
        var matched: JSONValue?
        if !rid.isEmpty {
            guard let first = byId.first else { throw error("台账中未找到已登记设备 \(rid)") }
            matched = first
            if !hostKey.isEmpty {
                let matchedHost = field(first, "host")
                if matchedHost != hostKey || (byHost.first.map { $0 != first } ?? false) {
                    throw error("台账设备编号与当前连接地址不一致")
                }
            }
        } else if let first = byHost.first {
            matched = first
        }
        guard let matched else { return [] }
        guard let raw = matched.objectValue?["disabledJointIds"], case .array(let rawItems) = raw else {
            throw error("设备台账故障关节字段缺失或格式异常")
        }
        var out = Set<Int>()
        for item in rawItems {
            if case .bool = item { throw error("设备台账故障关节编号无效") }
            guard case .number(let n) = item, n.isFinite, n == n.rounded(), n >= 1, n <= 22 else {
                throw error("设备台账故障关节编号无效")
            }
            out.insert(Int(n))
        }
        return out.sorted()
    }
}

// MARK: - 页面状态

struct MotionApprovalState: Equatable {
    var confirm = false
    var motionApproved = false
    var previewConfirmed = false
    var operatorPresent = false
    var workspaceClear = false
    var supportConfirmed = false
    var commissioningApproved = false
    var stopPlan = ""
    var suspension: [String: Bool] = [:]

    mutating func reset(keys: [String]) {
        confirm = false
        motionApproved = false
        previewConfirmed = false
        operatorPresent = false
        workspaceClear = false
        supportConfirmed = false
        commissioningApproved = false
        stopPlan = ""
        var fresh: [String: Bool] = [:]
        for key in keys { fresh[key] = false }
        suspension = fresh
    }
}

struct MotionObservationForm: Equatable {
    var physicalMotionMatchesPreview: Bool? = nil
    var directionCorrect: Bool? = nil
    var visiblePoseOffset: Bool? = nil
    var unusualNoiseOrSlip: Bool? = nil
    var inabilityToHold: Bool? = nil
    var notes = ""

    mutating func reset() {
        physicalMotionMatchesPreview = nil
        directionCorrect = nil
        visiblePoseOffset = nil
        unusualNoiseOrSlip = nil
        inabilityToHold = nil
        notes = ""
    }

    var payload: MotionObservation {
        MotionObservation(
            physicalMotionMatchesPreview: physicalMotionMatchesPreview,
            directionCorrect: directionCorrect,
            visiblePoseOffset: visiblePoseOffset,
            unusualNoiseOrSlip: unusualNoiseOrSlip,
            inabilityToHold: inabilityToHold,
            notes: String(notes.prefix(2000))
        )
    }
}

struct MotionState {
    var registry: MotionRegistry?
    var loading = false
    var error: String?
    var selectedCaseId = "CP-ARMS-FULL"
    var catalogGroup = "primary"
    var casePreview: MotionPrepared?
    var caseLoading = false
    var caseError: String?
    var caseFilter = ""
    var faultText = ""
    var faultLlmMode = "auto"
    var supportMode = "ground_then_suspended"
    var includeHead = true
    var includeArms = true
    var includeLegs = true
    var saveToFleet = false
    var faultDraft: MotionFaultDraft?
    var faultParsing = false
    var faultError: String?
    var selectedJoints: [Int] = []
    var confirming = false
    var confirmation: MotionConfirmation?
    var plan: MotionPlanSuiteResponse?
    var planning = false
    var planError: String?
    var prepared: MotionPrepared?
    var preparing = false
    var prepareError: String?
    var prepareAlternatives: [MotionRecommendedAlternative] = []
    var prepareBlockedJointIds: [Int] = []
    var prepareDecisionReason: String?
    var prepareNeedsSuspension: Bool?
    var cancelError: String?
    var mode = "simulate"
    var paramAmplitude = ""
    var paramSpeed = ""
    var paramScale = ""
    var debug = false
    var approval = MotionApprovalState()
    var executing = false
    var canceling = false
    var executingPlanId: String?
    var executingTestId: String?
    var executingSessionId: String?
    var cancelState: String?
    var executeError: String?
    var record: MotionExecutionRecord?
    var executions: [MotionExecutionRecord] = []
    var persistedExecutions: [MotionExecutionRecord] = []
    var observing = false
    var observeError: String?
    var observation = MotionObservationForm()
    var loadGeneration = 0
    var caseGeneration = 0
    var executionGeneration = 0
    var faultGeneration = 0
    /// 预演请求代次：任何参数/关节/模式/用例变化都会递增，迟到响应不得覆盖新状态。
    var prepareGeneration = 0
    /// 故障确认/清除操作代次：防止迟到的确认/清除响应落到已切换的会话或机器人上。
    var faultOpGeneration = 0
}
