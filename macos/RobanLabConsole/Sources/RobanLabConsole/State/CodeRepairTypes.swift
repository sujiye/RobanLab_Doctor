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

// MARK: - Sheet 状态机

/// 学生代码受控修复弹窗的状态：预览计划（一次性、20 分钟内有效）→ 明确确认写入 → 静态复测 → 可选回滚。
struct CodeRepairState {
    var targetPath = ""
    var resolvedMode = ""
    var edits: [CodeEdit] = []
    var reason = ""
    var serverSessionId = ""
    var planId: String?
    var preview: CodePreview?
    var apply: CodeApply?
    var rollback: CodeRollback?
    var backups: [CodeBackupInfo] = []
    var pendingRollback: CodeBackupInfo?
    var busy = false
    var error: String?
}
