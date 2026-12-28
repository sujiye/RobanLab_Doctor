import Foundation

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
    var eventsWritten: Int?
    var casesWritten: Int?
    var casesUpdated: Int?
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
