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

    /// 模型权限更新：code_repair 动作卡应解析 targetPath / edits。
    func testProposalParamsCodeRepair() throws {
        let json = """
        {
          "type": "proposal",
          "action": "code_repair",
          "label": "学生代码受控修复",
          "button": "预览代码补丁",
          "safe": false,
          "reason": "修正下巴相机话题名",
          "params": {
            "targetPath": "/home/lemon/student_ws/camera.py",
            "edits": [
              {"oldText": "TOPIC = \\"/chin_cam/image\\"", "newText": "TOPIC = \\"/chin_camera/image\\""}
            ]
          }
        }
        """
        let event = try JSONDecoder().decode(ChatEvent.self, from: Data(json.utf8))
        let params = event.params?.objectValue
        XCTAssertEqual(event.action, "code_repair")
        XCTAssertEqual(event.safe, false)
        XCTAssertEqual(params?["targetPath"]?.stringValue, "/home/lemon/student_ws/camera.py")
        let edits = CodeEdit.list(from: params?["edits"])
        XCTAssertEqual(edits?.count, 1)
        XCTAssertEqual(edits?.first?.oldText, "TOPIC = \"/chin_cam/image\"")
        XCTAssertEqual(edits?.first?.newText, "TOPIC = \"/chin_camera/image\"")
        XCTAssertNil(CodeEdit.list(from: params?["missing"]))
    }

    /// 服务端 /api/code/preview 与 /api/code/apply 的响应模型可完整解码。
    func testCodePreviewResponseDecode() throws {
        let json = """
        {
          "ok": true,
          "planId": "plan-1",
          "expiresAt": 1790000000000,
          "preview": {
            "ok": true,
            "operation": "preview",
            "status": "ready",
            "canApply": true,
            "mode": "local",
            "targetPath": "/tmp/student_cam.py",
            "baseHash": "abcdef0123456789",
            "proposedHash": "fedcba9876543210",
            "diff": {"unified": "--- a/x\\n+++ b/x\\n@@ -1 +1 @@\\n-old\\n+new", "added": 1, "removed": 1, "hunks": 1},
            "preflightSyntax": {"ok": true, "errorType": null, "line": null, "message": null},
            "motionRisk": {"involvesMotion": false, "hits": [], "newForbiddenHits": []},
            "warnings": [],
            "beforeSummary": {"status": "FAIL", "blockingCount": 1, "warningCount": 0, "totalFindings": 1, "involvesMotion": false}
          }
        }
        """
        let response = try JSONDecoder().decode(CodePreviewResponse.self, from: Data(json.utf8))
        XCTAssertEqual(response.planId, "plan-1")
        XCTAssertEqual(response.preview?.canApply, true)
        XCTAssertEqual(response.preview?.diff?.added, 1)
        XCTAssertEqual(response.preview?.preflightSyntax?.ok, true)
        XCTAssertEqual(response.preview?.beforeSummary?.blockingCount, 1)
    }

    func testCodeApplyAndBackupsDecode() throws {
        let applyJSON = """
        {
          "ok": true,
          "apply": {
            "ok": true,
            "operation": "apply",
            "status": "applied",
            "mode": "local",
            "targetPath": "/tmp/student_cam.py",
            "baseHash": "oldhash",
            "newHash": "newhash",
            "backupPath": "/tmp/.roban-doctor-backups/student_cam.py.2026.bak",
            "verificationStatus": "static_verified",
            "autoRolledBack": false,
            "delta": {
              "beforeBlockingCount": 1,
              "afterBlockingCount": 0,
              "fixedFindings": [{"id": "f1", "message": "ROS 话题拼写"}],
              "remainingBlocking": [],
              "newFindings": []
            },
            "warnings": []
          },
          "backup": {
            "id": "b1",
            "appliedAt": "2026-12-24T00:00:00.000Z",
            "mode": "local",
            "targetPath": "/tmp/student_cam.py",
            "backupPath": "/tmp/.roban-doctor-backups/student_cam.py.2026.bak",
            "verificationStatus": "static_verified",
            "rolledBackAt": null
          }
        }
        """
        let response = try JSONDecoder().decode(CodeApplyResponse.self, from: Data(applyJSON.utf8))
        XCTAssertEqual(response.apply?.verificationStatus, "static_verified")
        XCTAssertEqual(response.apply?.delta?.afterBlockingCount, 0)
        XCTAssertEqual(response.backup?.id, "b1")

        let backupsJSON = #"{"ok":true,"backups":[{"id":"b1","backupPath":"/tmp/x.bak"}]}"#
        let backups = try JSONDecoder().decode(CodeBackupsResponse.self, from: Data(backupsJSON.utf8))
        XCTAssertEqual(backups.backups?.count, 1)
    }
}
