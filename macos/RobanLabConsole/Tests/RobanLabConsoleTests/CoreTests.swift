import XCTest
@testable import RobanLabConsole

final class CoreTests: XCTestCase {
    func testIntentInference() {
        XCTAssertEqual(Intents.infer("帮我自检一下").kind, .workflow)
        XCTAssertEqual(Intents.infer("帮我自检一下").mode, "selfcheck")
        XCTAssertEqual(Intents.infer("/plan").mode, "plan")
        XCTAssertEqual(Intents.infer("确认执行").kind, .approval)
        XCTAssertEqual(Intents.infer("打开知识库").page, "kb")
        XCTAssertEqual(Intents.infer("/demo").kind, .demo)
    }

    func testMarkdownHeadings() {
        let blocks = MarkdownParser.parse("# 标题\n正文 **加粗**\n- 条目\n")
        guard case .heading(let level, let text) = blocks.first else {
            return XCTFail("缺少标题块")
        }
        XCTAssertEqual(level, 1)
        XCTAssertEqual(text, "标题")
        XCTAssertTrue(blocks.contains { if case .list = $0 { return true }; return false })
    }

    func testJSONValueDecode() throws {
        let data = Data(#"{"a":1,"b":[true,null,"x"]}"#.utf8)
        let value = try JSONDecoder().decode([String: JSONValue].self, from: data)
        XCTAssertEqual(value["a"], .number(1))
        XCTAssertEqual(value["b"], .array([.bool(true), .null, .string("x")]))
    }

    func testMarkdownTable() {
        let blocks = MarkdownParser.parse("| 项 | 状态 |\n|---|---|\n| A | ok |\n| B | fail |\n")
        guard case .table(let header, let rows) = blocks.first else {
            return XCTFail("缺少表格块")
        }
        XCTAssertEqual(header, ["项", "状态"])
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[1], ["B", "fail"])
    }

    func testSlashMatches() {
        XCTAssertTrue(Intents.matches("/").count == Intents.slashCommands.count)
        XCTAssertEqual(Intents.matches("/sel").first?.name, "selfcheck")
        XCTAssertEqual(Intents.command(named: "repair")?.run, "approval")
    }

    func testRunDataMerge() throws {
        let patch = Data(#"{"summary":{"ok":3,"warn":0,"fail":1,"unknown":0},"plans":[{"unitId":"u1","status":"ready"}]}"#.utf8)
        let decoded = try JSONDecoder().decode(RunData.self, from: patch)
        var merged = RunData()
        merged.merge(from: decoded)
        XCTAssertEqual(merged.summary?.fail, 1)
        XCTAssertEqual(merged.plans?.count, 1)
        XCTAssertEqual(merged.plans?.first?.status, "ready")

        let second = try JSONDecoder().decode(RunData.self, from: Data(#"{"safety":{"approved":true}}"#.utf8))
        merged.merge(from: second)
        XCTAssertEqual(merged.safety?.approved, true)
        XCTAssertEqual(merged.summary?.ok, 3, "未出现在第二个 patch 的字段应保留")
    }

    func testPlanSnapshotGate() {
        let plan = RepairPlan(unitId: "u1", status: "ready")
        let summary = PlanSummary(units: 1, ready: 1, manual: 0, blocked: 0, kbHits: 0)
        let snapshot = PlanSnapshot(at: Date(), host: "192.0.2.10", runID: "r1", plans: [plan], planSummary: summary, recurrences: [], safety: SafetyInfo(approved: true))
        XCTAssertTrue(snapshot.isFresh)
        XCTAssertEqual(snapshot.readyPlans.count, 1)
        XCTAssertFalse(snapshot.blockedBySafety)

        let expired = PlanSnapshot(at: Date().addingTimeInterval(-21 * 60), host: nil, runID: "r1", plans: [plan], planSummary: summary, recurrences: [], safety: nil)
        XCTAssertFalse(expired.isFresh)
    }
}
