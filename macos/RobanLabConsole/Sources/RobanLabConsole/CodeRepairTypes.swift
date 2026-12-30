import Foundation

// MARK: - 模型动作 code_repair 的补丁参数

/// 模型在 propose_action(code_repair) 中给出的最小替换列表。
struct CodeEdit: Codable, Equatable {
    var oldText: String
    var newText: String
    var replaceAll: Bool?

    /// 从 SSE proposal.params.edits 解析；任一条缺少 oldText/newText 时丢弃该条。
    static func list(from value: JSONValue?) -> [CodeEdit]? {
        guard case .array(let items)? = value else { return nil }
        let edits = items.compactMap { item -> CodeEdit? in
            guard let object = item.objectValue,
                  let oldText = object["oldText"]?.stringValue,
                  let newText = object["newText"]?.stringValue
            else { return nil }
            var replaceAll: Bool? = nil
            if case .bool(let flag)? = object["replaceAll"] { replaceAll = flag }
            return CodeEdit(oldText: oldText, newText: newText, replaceAll: replaceAll)
        }
        return edits.isEmpty ? nil : edits
    }
}

// MARK: - 受控修复请求体

struct CodePreviewBody: Encodable {
    var sessionId: String
    var targetPath: String
    var mode: String?
    var edits: [CodeEdit]?
    var reason: String?
    var robot: String? = nil
}

struct CodeApplyBody: Encodable {
    var sessionId: String
    var planId: String
    var expectedBaseHash: String?
    var confirm: Bool
    var autoRollbackOnVerifyFail: Bool?
}

struct CodeRollbackBody: Encodable {
    var sessionId: String
    var targetPath: String
    var backupPath: String
    var mode: String?
    var confirm: Bool
    var robot: String? = nil
}

/// 服务端自主诊断 Agent（/api/code/diagnose、/api/code/generate-fix）的请求体。
/// protocol 固定为 anthropic：与 /api/chat 使用同一套 Messages 接口，避免在只配置
/// Anthropic 兼容端点（例如本地网关）时被误判成 OpenAI 协议。
struct CodeAgentBody: Encodable {
    var sessionId: String
    var targetPath: String
    var mode: String?
    var symptom: String?
    var errorText: String?
    var `protocol`: String?
    var maxRounds: Int?
    var robot: String? = nil
}

struct CodeFixBody: Encodable {
    var sessionId: String
    var targetPath: String
    var mode: String?
    var `protocol`: String?
    var maxRounds: Int?
    var robot: String? = nil
    /// repair（故障修复，需先诊断）或 modify（按自然语言需求受控修改）。
    var taskMode: String? = nil
    var instruction: String? = nil
}

/// 只读静态检查请求（/api/code/inspect）：不写文件、不写报告。
struct CodeInspectBody: Encodable {
    var sessionId: String
    var targetPath: String
    var mode: String?
    var robot: String? = nil
}

// MARK: - 受控修复响应

struct CodeDiff: Decodable, Equatable {
    var unified: String?
    var added: Int?
    var removed: Int?
    var hunks: Int?
}

struct CodeSyntaxCheck: Decodable, Equatable {
    var ok: Bool?
    var errorType: String?
    var line: Int?
    var offset: Int?
    var message: String?
}

struct CodeInspectSummary: Decodable, Equatable {
    var status: String?
    var blockingCount: Int?
    var warningCount: Int?
    var totalFindings: Int?
    var involvesMotion: Bool?
}

// MARK: - 课程动作帧静态安全分析

struct CodeActionCall: Decodable, Equatable, Identifiable {
    var callee: String?
    var line: Int?
    var frameCount: Int?
    var dynamic: Bool?
    var limitViolations: Int?
    var speedWarnings: Int?
    var mirrorWarnings: Int?
    var standingHipYawWarnings: Int?

    var id: String { "\(line ?? 0)|\(callee ?? "")|\(frameCount ?? 0)" }
}

struct CodeActionFinding: Decodable, Equatable, Identifiable {
    var id: String?
    var ruleId: String?
    var checkId: String?
    var severity: String?
    var category: String?
    var line: Int?
    var frame: Int?
    var jointId: Int?
    var actualDeg: Double?
    var limitDeg: [Double]?
    var speedDegPerSec: Double?
    var maxSpeedDegPerSec: Double?
    var message: String?
    var suggestion: String?

    var key: String { id ?? "\(ruleId ?? "")|\(line ?? 0)|\(frame ?? 0)|\(jointId ?? 0)|\(message ?? "")" }
    var isBlocking: Bool { severity == "blocking" || severity == "error" }
    var severityLabel: String { isBlocking ? "阻断" : (severity == "info" ? "提示" : "警告") }
    var severityTone: String { isBlocking ? "fail" : (severity == "info" ? "muted" : "warn") }
}

struct CodeActionAnalysis: Decodable, Equatable {
    var hasActionCalls: Bool?
    var totalCalls: Int?
    var totalFrames: Int?
    var blockingCount: Int?
    var warningCount: Int?
    var infoCount: Int?
    var calls: [CodeActionCall]?
    var findings: [CodeActionFinding]?
}

/// /api/code/inspect 返回的只读检查结果。
struct CodeInspectResult: Decodable, Equatable {
    var ok: Bool?
    var mode: String?
    var targetPath: String?
    var realPath: String?
    var baseHash: String?
    var lineCount: Int?
    var syntax: CodeSyntaxCheck?
    var motionRisk: JSONValue?
    var actionAnalysis: CodeActionAnalysis?
    var findings: [CodeActionFinding]?
    var summary: CodeInspectSummary?
}

struct CodeInspectResponse: Decodable {
    var ok: Bool?
    var inspection: CodeInspectResult?
    var logs: [String]?
}

struct CodeFindingDeltaItem: Decodable, Equatable {
    var id: String?
    var line: Int?
    var message: String?

    var key: String { "\(id ?? "")|\(line ?? 0)|\(message ?? "")" }
}

struct CodeDelta: Decodable, Equatable {
    var beforeBlockingCount: Int?
    var afterBlockingCount: Int?
    var fixedFindings: [CodeFindingDeltaItem]?
    var remainingBlocking: [CodeFindingDeltaItem]?
    var newFindings: [CodeFindingDeltaItem]?
}

struct CodeVerifyBundle: Decodable, Equatable {
    var baseHash: String?
    var summary: CodeInspectSummary?
    var syntax: CodeSyntaxCheck?
    var findings: [CodeFindingDeltaItem]?
    var motionRisk: JSONValue?
    var actionAnalysis: CodeActionAnalysis?
}

struct CodePreview: Decodable, Equatable {
    var ok: Bool?
    var operation: String?
    var status: String?
    var canApply: Bool?
    var mode: String?
    var targetPath: String?
    var baseHash: String?
    var proposedHash: String?
    var candidateBackupPath: String?
    var reason: String?
    var diff: CodeDiff?
    var preflightSyntax: CodeSyntaxCheck?
    var motionRisk: JSONValue?
    var warnings: [String]?
    var beforeSummary: CodeInspectSummary?
    var actionAnalysis: CodeActionAnalysis?
    /// 本次补丁新增的动作帧阻断项（非空时服务端以 422 UNSAFE_ACTION_PATCH 拒绝写入）。
    var newActionBlocking: [CodeActionFinding]?
    var previewedAt: String?
}

struct CodePreviewResponse: Decodable {
    var ok: Bool?
    var planId: String?
    var expiresAt: Double?
    var preview: CodePreview?
    var logs: [String]?
}

struct CodeApply: Decodable, Equatable {
    var ok: Bool?
    var operation: String?
    var status: String?
    var mode: String?
    var targetPath: String?
    var baseHash: String?
    var newHash: String?
    var backupPath: String?
    var reason: String?
    var diff: CodeDiff?
    var verificationStatus: String?
    var autoRolledBack: Bool?
    var delta: CodeDelta?
    var verifyBefore: CodeVerifyBundle?
    var verifyAfter: CodeVerifyBundle?
    var warnings: [String]?
    var appliedAt: String?
}

struct CodeApplyResponse: Decodable {
    var ok: Bool?
    var apply: CodeApply?
    var postFixDiagnosis: JSONValue?
    var recheckError: JSONValue?
    var reportPath: String?
    var backup: CodeBackupInfo?
    var logs: [String]?
}

struct CodeRollback: Decodable, Equatable {
    var ok: Bool?
    var operation: String?
    var status: String?
    var mode: String?
    var targetPath: String?
    var backupPath: String?
    var restoredHash: String?
    var verifyAfter: CodeVerifyBundle?
    var rolledBackAt: String?
}

struct CodeRollbackResponse: Decodable {
    var ok: Bool?
    var rollback: CodeRollback?
    var reportPath: String?
    var logs: [String]?
}

struct CodeBackupInfo: Decodable, Equatable, Identifiable {
    var id: String
    var appliedAt: String?
    var mode: String?
    var robotAlias: String?
    var targetPath: String?
    var baseHash: String?
    var newHash: String?
    var backupPath: String?
    var reason: String?
    var verificationStatus: String?
    var rolledBackAt: String?
}

struct CodeBackupsResponse: Decodable {
    var ok: Bool?
    var backups: [CodeBackupInfo]?
}

// MARK: - 服务端自主诊断 Agent

/// Agent 单轮工具调用记录（skills/code-diagnose.js 的 trace）。
struct CodeAgentTraceItem: Decodable, Equatable, Identifiable {
    var round: Int?
    var tool: String?
    var ok: Bool?
    var summary: String?
    var ms: Double?

    var id: String { "\(round ?? 0)|\(tool ?? "")|\(summary ?? "")" }
}

struct CodeAgentRootCause: Decodable, Equatable, Identifiable {
    var cause: String?
    var category: String?
    var evidence: String?

    var id: String { "\(category ?? "")|\(cause ?? "")" }
}

struct CodeAgentManualRef: Decodable, Equatable, Identifiable {
    var doc: String?
    var page: Int?
    var note: String?

    var id: String { "\(doc ?? "")|\(page ?? 0)" }
}

struct CodeAgentDiagnosis: Decodable, Equatable {
    var faultCategory: String?
    var confidence: String?
    var summary: String?
    var rootCauses: [CodeAgentRootCause]?
    var evidenceRefs: [String]?
    var manualRefs: [CodeAgentManualRef]?
    var nextSteps: [String]?
    var shouldRepairCode: Bool?
}

/// 静态体检摘要（Agent 的初始证据，字段与 /api/code/* 复用）。
struct CodeAgentInspection: Decodable, Equatable {
    var targetPath: String?
    var mode: String?
    var baseHash: String?
    var lineCount: Int?
    var syntax: CodeSyntaxCheck?
    var actionAnalysis: CodeActionAnalysis?
    var findings: [CodeActionFinding]?
    var summary: CodeInspectSummary?
}

struct CodeAgentModelInfo: Decodable, Equatable {
    var model: String?
    var `protocol`: String?
    var roundsUsed: Int?
}

/// /api/code/diagnose 的 agent 字段。
struct CodeAgentResult: Decodable, Equatable {
    var ok: Bool?
    var mode: String?
    var targetPath: String?
    var model: CodeAgentModelInfo?
    var diagnosis: CodeAgentDiagnosis?
    var inspection: CodeAgentInspection?
    var trace: [CodeAgentTraceItem]?
    var diagnosedAt: String?
}

struct CodeAgentResponse: Decodable {
    var ok: Bool?
    var agent: CodeAgentResult?
    var logs: [String]?
}

/// code-fixer 生成的最小补丁（只在服务端内存预演）。
struct CodeProposedPatch: Decodable, Equatable {
    var targetPath: String?
    var taskMode: String?
    var instruction: String?
    var edits: [CodeEdit]?
    var reason: String?
    var preview: CodePreview?
}

struct CodeFixerResult: Decodable, Equatable {
    var ok: Bool?
    var taskMode: String?
    var targetPath: String?
    var summary: String?
    var message: String?
    var inspection: CodeInspectResult?
    var proposedPatch: CodeProposedPatch?
}

/// /api/code/generate-fix 响应：planId 一次性、20 分钟有效，可直接用于 /api/code/apply。
struct CodeFixResponse: Decodable {
    var ok: Bool?
    var taskMode: String?
    var planId: String?
    var expiresAt: Double?
    var fixer: CodeFixerResult?
    var logs: [String]?
}

// MARK: - Sheet 状态机

/// 学生代码受控修复弹窗的状态：预览计划（一次性、20 分钟内有效）→ 明确确认写入 → 静态复测 → 可选回滚。
struct CodeRepairState {
    var targetPath = ""
    /// 多机器人会话：目标机器人别名（nil 表示主机器人）。
    var robotAlias: String? = nil
    var resolvedMode = ""
    /// 用户请求的代码模式：auto / local / remote。
    var requestedMode = "auto"
    /// repair（故障修复）或 modify（按自然语言需求受控修改）。
    var taskMode = "repair"
    /// 修改需求，或 repair 模式下可选的现场现象/报错补充。
    var instruction = ""
    var edits: [CodeEdit] = []
    var reason = ""
    var serverSessionId = ""
    var planId: String?
    var preview: CodePreview?
    var apply: CodeApply?
    var rollback: CodeRollback?
    /// 只读检查（/api/code/inspect）结果与课程动作帧静态安全分析。
    var inspectResult: CodeInspectResult?
    var actionAnalysis: CodeActionAnalysis?
    var backups: [CodeBackupInfo] = []
    var pendingRollback: CodeBackupInfo?
    var busy = false
    var error: String?
    /// 提示（非错误）：例如模型没有给 edits、Agent 判定无需改代码。
    var hint: String?
    /// 服务端 Agent 的自主诊断结果与工具调用轨迹。
    var diagnosis: CodeAgentDiagnosis?
    var agentTrace: [CodeAgentTraceItem] = []
    var agentModel = ""
    var agentRoundsUsed: Int?
    /// Agent 正在执行诊断/生成补丁（与一般 busy 区分，用于文案）。
    var agentRunning = false
    /// 正在调用模型生成补丁（repair 或 modify）。
    var generating = false

    /// 优先展示本次预览/检查返回的动作帧分析。
    var effectiveActionAnalysis: CodeActionAnalysis? {
        actionAnalysis ?? preview?.actionAnalysis ?? inspectResult?.actionAnalysis
    }
}
