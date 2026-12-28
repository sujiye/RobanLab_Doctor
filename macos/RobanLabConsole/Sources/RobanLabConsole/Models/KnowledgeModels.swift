import Foundation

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
