import AppKit
import XCTest
@testable import RobanLabConsole

final class CoreTests: XCTestCase {
    @MainActor
    func testChatWidgetDecodeAndApply() throws {
        let motionJSON = """
        {"type":"widget","widget":{"id":"w-abc123","kind":"motion_panel","title":"运动测试规划","testId":"SJ-01","disabledJointIds":[3,4,4,99],"supportMode":"suspended","faultText":"右腿抬不起来","note":"仅规划"}}
        """
        let event = try JSONDecoder().decode(ChatEvent.self, from: Data(motionJSON.utf8))
        XCTAssertEqual(event.type, "widget")
        let widget = try XCTUnwrap(event.widget)
        XCTAssertEqual(widget.id, "w-abc123")
        XCTAssertTrue(widget.isSupported)
        XCTAssertEqual(widget.normalizedJoints, [3, 4])
        XCTAssertEqual(widget.normalizedSupportMode, "suspended")
        XCTAssertEqual(widget.trimmedFaultText, "右腿抬不起来")
        XCTAssertEqual(widget.displayTitle, "运动测试规划")
        XCTAssertEqual(widget.symbol, "figure.run")

        let choicesJSON = """
        {"type":"widget","widget":{"id":"w-c1","kind":"choices","title":"选择部位","question":"哪条腿？","options":[{"label":"右腿","value":"右腿抬不起来"},{"label":"左腿"}],"note":"点击选项发送"}}
        """
        let choices = try XCTUnwrap(try JSONDecoder().decode(ChatEvent.self, from: Data(choicesJSON.utf8)).widget)
        XCTAssertEqual(choices.validOptions.count, 2)
        XCTAssertEqual(choices.validOptions[0].sendText, "右腿抬不起来")
        XCTAssertEqual(choices.validOptions[1].sendText, "左腿")
        XCTAssertEqual(choices.displayTitle, "选择部位")

        let fleetJSON = """
        {"type":"widget","widget":{"id":"w-f1","kind":"fleet_panel","title":"实验室台账","robotId":null}}
        """
        let fleet = try XCTUnwrap(try JSONDecoder().decode(ChatEvent.self, from: Data(fleetJSON.utf8)).widget)
        XCTAssertEqual(fleet.kind, "fleet_panel")
        XCTAssertNil(fleet.robotId)
        XCTAssertEqual(fleet.normalizedSupportMode, "ground_then_suspended")

        let unknown = ChatWidget(id: "w-x", kind: "unknown_kind")
        XCTAssertFalse(unknown.isSupported)

        // applyChat：活动窗口追加到模型消息，重复 id 去重，未知类型忽略。
        let app = AppState()
        let sid = try XCTUnwrap(app.activeSessionID)
        app.appendToSession(sid, .model(ModelMessage(id: "m-widget", streaming: true)))
        app.applyChat(event, messageID: "m-widget")
        app.applyChat(event, messageID: "m-widget")
        let badEvent = try JSONDecoder().decode(ChatEvent.self, from: Data(#"{"type":"widget","widget":{"id":"w-bad","kind":"nope"}}"#.utf8))
        app.applyChat(badEvent, messageID: "m-widget")
        let message = try XCTUnwrap(app.activeSession?.messages.compactMap { item -> ModelMessage? in
            if case .model(let message) = item.body { return message }
            return nil
        }.first { $0.id == "m-widget" })
        XCTAssertEqual(message.widgets.map(\.id), ["w-abc123"])

        // 客户端在模型上下文中声明支持活动窗口。
        let context = app.buildModelContext()
        XCTAssertEqual(context["supportsWidgets"]?.boolValue, true)
    }

    @MainActor
    func testChatWidgetQuickReplyAppendsUserMessage() async throws {
        let app = AppState()
        app.chatWidgetSendQuickReply("打开知识库")
        let userTexts = app.activeSession?.messages.compactMap { item -> String? in
            if case .user(let text) = item.body { return text }
            return nil
        } ?? []
        XCTAssertTrue(userTexts.contains("打开知识库"), "快捷回复应写入对话的用户消息")

        // 未配置模型时回退本地意图路由（异步）。
        for _ in 0..<20 {
            if app.route == .kb { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(app.route, .kb)
    }

    func testAllUISymbolsResolve() {
        let symbols = Set(
            Intents.quickActions.map(\.symbol)
                + Intents.slashCommands.map(\.symbol)
                + [Route.motion.symbol, "figure.run", "stethoscope", "camera", "slider.horizontal.3"]
        )
        for symbol in symbols {
            XCTAssertNotNil(NSImage(systemSymbolName: symbol, accessibilityDescription: nil), "缺少 SF Symbol: \(symbol)")
        }
    }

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

    /// 真实 learn 事件：kbWrite.casesWritten / casesUpdated 是案例 ID 数组（如 updated_cases=1），
    /// 旧样例可能是计数数字；两种形状都必须能解码，否则事件流会在该帧中断并误报“事件流已断开”。
    func testRunEventDecodesKbWriteArrayShape() throws {
        let patch = Data(#"{"type":"patch","phase":"learn","data":{"kbWrite":{"dir":"kb","eventsFile":"kb/events.jsonl","eventsWritten":1,"casesWritten":[],"casesUpdated":["camera-chin-startup-order"],"skippedOutcomes":[]}}}"#.utf8)
        let event = try JSONDecoder().decode(RunEvent.self, from: patch)
        XCTAssertEqual(event.type, "patch")
        XCTAssertEqual(event.data?.kbWrite?.eventsWritten, 1)
        XCTAssertEqual(event.data?.kbWrite?.casesWritten, 0)
        XCTAssertEqual(event.data?.kbWrite?.casesUpdated, 1)
        XCTAssertEqual(event.data?.kbWrite?.skippedOutcomes?.count, 0)
        XCTAssertEqual(event.data?.kbWrite?.dir, "kb")

        let legacy = Data(#"{"type":"patch","data":{"kbWrite":{"eventsWritten":1,"casesWritten":1,"casesUpdated":0}}}"#.utf8)
        let decoded = try JSONDecoder().decode(RunEvent.self, from: legacy)
        XCTAssertEqual(decoded.data?.kbWrite?.casesWritten, 1)
        XCTAssertEqual(decoded.data?.kbWrite?.casesUpdated, 0)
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

    /// 服务端自主诊断 Agent（/api/code/diagnose）与补丁生成器（/api/code/generate-fix）可完整解码。
    func testCodeAgentAndFixResponseDecode() throws {
        let agentJSON = """
        {
          "ok": true,
          "agent": {
            "ok": true,
            "mode": "remote",
            "targetPath": "/home/lemon/student_ws/student_cam.py",
            "model": {"model": "deepseek-flash[1m]", "protocol": "anthropic", "roundsUsed": 3},
            "diagnosis": {
              "faultCategory": "student_software",
              "confidence": "confirmed",
              "summary": "下巴相机话题名拼写错误，属于学生脚本问题",
              "rootCauses": [{"cause": "CAM_TOPIC 写成 /chin_cam/image", "category": "ros_topic", "evidence": "L3"}],
              "evidenceRefs": ["rosRefs: /chin_cam/image 不在话题清单"],
              "manualRefs": [{"doc": "使用入门", "page": 6, "note": "话题清单"}],
              "nextSteps": ["修正话题名后重跑脚本"],
              "shouldRepairCode": true
            },
            "inspection": {
              "targetPath": "/home/lemon/student_ws/student_cam.py",
              "mode": "remote",
              "baseHash": "abc123",
              "lineCount": 12,
              "syntax": {"ok": true, "errorType": null, "line": null, "message": null},
              "summary": {"status": "FAIL", "blockingCount": 1, "warningCount": 0, "totalFindings": 1, "involvesMotion": false}
            },
            "trace": [{"round": 1, "tool": "inspect_student_script", "ok": true, "summary": "完成", "ms": 120}],
            "diagnosedAt": "2026-12-24T02:00:00.000Z"
          }
        }
        """
        let agent = try JSONDecoder().decode(CodeAgentResponse.self, from: Data(agentJSON.utf8))
        XCTAssertEqual(agent.agent?.diagnosis?.faultCategory, "student_software")
        XCTAssertEqual(agent.agent?.diagnosis?.shouldRepairCode, true)
        XCTAssertEqual(agent.agent?.diagnosis?.rootCauses?.first?.evidence, "L3")
        XCTAssertEqual(agent.agent?.model?.roundsUsed, 3)
        XCTAssertEqual(agent.agent?.trace?.first?.tool, "inspect_student_script")
        XCTAssertEqual(agent.agent?.inspection?.syntax?.ok, true)

        // 原始字符串：JSON 里的 \" 与 \n 原样保留，不被 Swift 再转义一次。
        let fixJSON = #"""
        {
          "ok": true,
          "planId": "plan-agent-1",
          "expiresAt": 1790000000000,
          "fixer": {
            "ok": true,
            "targetPath": "/home/lemon/student_ws/student_cam.py",
            "proposedPatch": {
              "targetPath": "/home/lemon/student_ws/student_cam.py",
              "edits": [{"oldText": "CAM_TOPIC = \"/chin_cam/image\"", "newText": "CAM_TOPIC = \"/chin_camera/image\""}],
              "reason": "修正话题名",
              "preview": {
                "ok": true, "status": "ready", "canApply": true, "mode": "remote",
                "targetPath": "/home/lemon/student_ws/student_cam.py",
                "baseHash": "abc123", "proposedHash": "def456",
                "diff": {"unified": "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new", "added": 1, "removed": 1, "hunks": 1},
                "preflightSyntax": {"ok": true}
              }
            }
          }
        }
        """#
        let fix = try JSONDecoder().decode(CodeFixResponse.self, from: Data(fixJSON.utf8))
        XCTAssertEqual(fix.planId, "plan-agent-1")
        XCTAssertEqual(fix.fixer?.proposedPatch?.preview?.canApply, true)
        XCTAssertEqual(fix.fixer?.proposedPatch?.edits?.first?.newText, "CAM_TOPIC = \"/chin_camera/image\"")
    }

    // MARK: - 多机器人 / exec_confirm 同步

    func testServerSessionDecodeRobotsAndAliases() throws {
        let json = """
        {
          "ok": true,
          "session": {
            "id": "s1",
            "title": "多机",
            "robot": {"alias": "robot-1", "host": "192.0.2.10", "user": "lemon", "port": 22, "sshOk": true},
            "robots": [
              {"alias": "robot-1", "host": "192.0.2.10", "user": "lemon", "port": 22, "proxy": null, "connectedAt": 1, "sshOk": true, "sshCheckedAt": "t", "sshLatencyMs": 12},
              {"alias": "robot-2", "host": "192.0.2.11", "user": "lemon", "port": 22, "connectedAt": 2, "sshOk": null}
            ]
          }
        }
        """
        let payload = try JSONDecoder().decode(ServerSessionPayload.self, from: Data(json.utf8))
        let session = try XCTUnwrap(payload.session)
        XCTAssertEqual(session.allRobots.count, 2)
        XCTAssertEqual(session.robots?.map { $0.displayAlias }, ["robot-1", "robot-2"])
        XCTAssertEqual(session.robots?.last?.host, "192.0.2.11")
        XCTAssertEqual(session.robot?.displayAlias, "robot-1")

        // 旧响应没有 robots 数组时回退到 robot 字段。
        let legacy = """
        {"id": "s2", "robot": {"host": "192.0.2.12", "user": "lemon", "port": 22}}
        """
        let old = try JSONDecoder().decode(ServerSession.self, from: Data(legacy.utf8))
        XCTAssertEqual(old.allRobots.map { $0.host }, ["192.0.2.12"])
        XCTAssertEqual(old.allRobots.first?.displayAlias, "robot-1")
    }

    func testExecConfirmProposalAndResponseDecode() throws {
        let json = """
        {
          "type": "proposal",
          "action": "exec_confirm",
          "label": "高危命令 · 人工确认",
          "button": "审核并批准执行",
          "safe": false,
          "reason": "切换状态机需要人工批准",
          "params": {"command": "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'", "robot": "robot-2"}
        }
        """
        let event = try JSONDecoder().decode(ChatEvent.self, from: Data(json.utf8))
        let params = event.params?.objectValue
        XCTAssertEqual(event.action, "exec_confirm")
        XCTAssertEqual(params?["command"]?.stringValue, "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'")
        XCTAssertEqual(params?["robot"]?.stringValue, "robot-2")

        let responseJSON = """
        {"ok": true, "exec": {"ok": false, "exitCode": 2, "timedOut": false, "stdout": "out", "stderr": "err", "note": "n"}, "logs": ["[robot-exec]"]}
        """
        let response = try JSONDecoder().decode(ExecResponse.self, from: Data(responseJSON.utf8))
        XCTAssertEqual(response.exec?.exitCode, 2)
        XCTAssertEqual(response.exec?.stdout, "out")
        XCTAssertEqual(response.logs?.count, 1)

        let runResponse = try JSONDecoder().decode(RunStartResponse.self, from: Data(#"{"ok":true,"runId":"r1","label":"只读自检","robot":{"alias":"robot-2","host":"192.0.2.11"}}"#.utf8))
        XCTAssertEqual(runResponse.robot?.alias, "robot-2")
    }

    @MainActor
    func testRobotsAndMessageParsingHelpers() {
        XCTAssertEqual(AppState.parseHosts("192.0.2.10 192.0.2.11"), ["192.0.2.10", "192.0.2.11"])
        XCTAssertEqual(AppState.parseHosts("192.0.2.10, 192.0.2.11\n192.0.2.10；192.0.2.12"), ["192.0.2.10", "192.0.2.11", "192.0.2.12"])
        XCTAssertTrue(AppState.parseHosts("  ,，;； ").isEmpty)

        XCTAssertEqual(AppState.extractIPv4s("两台 192.0.2.10 和 192.0.2.11 都黑屏了，不是 3.4"), ["192.0.2.10", "192.0.2.11"])
        // 中文紧邻 IP（ICU 的 \b 在中文与数字之间不成立）：必须仍能识别。
        XCTAssertEqual(AppState.extractIPv4s("机器人192.0.2.10和192.0.2.11都黑屏了"), ["192.0.2.10", "192.0.2.11"])
        XCTAssertTrue(AppState.looksLikeProblem("右臂没反应，是不是坏了"))
        XCTAssertFalse(AppState.looksLikeProblem("帮我看一下手册里怎么写"))
        XCTAssertEqual(
            AppState.redactModelIps("连接 192.0.2.10 的机器人，版本 1.2.3"),
            "连接 [REDACTED_IP] 的机器人，版本 1.2.3"
        )
        XCTAssertEqual(
            AppState.redactModelIps("连接192.0.2.10的机器人"),
            "连接[REDACTED_IP]的机器人"
        )
    }

    @MainActor
    func testPerRobotPlansAndApprovalTargetSelection() async {
        let app = AppState()
        let robots = [
            RobotInfo(alias: "robot-1", host: "192.0.2.10", user: "lemon", port: 22, proxy: nil, connectedAt: 1, sshOk: true),
            RobotInfo(alias: "robot-2", host: "192.0.2.11", user: "lemon", port: 22, proxy: nil, connectedAt: 2, sshOk: true)
        ]
        let sessionID = try! XCTUnwrap(app.activeSessionID)
        app.sessions[0].robots = robots
        XCTAssertEqual(app.activeSession?.robot?.host, "192.0.2.10")
        XCTAssertEqual(app.activeSession?.robot(forAlias: "robot-2")?.host, "192.0.2.11")

        let plan1 = RepairPlan(unitId: "u1", status: "ready")
        let plan2 = RepairPlan(unitId: "u2", status: "ready")
        let summary = PlanSummary(units: 1, ready: 1, manual: 0, blocked: 0, kbHits: 0)
        func data(_ plan: RepairPlan) -> RunData {
            var d = RunData()
            d.plans = [plan]
            d.planSummary = summary
            return d
        }
        let run1 = RunRecord(id: "r1", sessionLocalID: sessionID, robotAlias: "robot-1", robotHost: "192.0.2.10", label: "修复计划", action: "workflow", command: "plan", mode: "plan", demo: false, confirmed: false, status: "completed", startedAt: Date(), endedAt: Date(), phases: [], logs: [], data: RunData(), result: nil, error: nil, exitCode: nil, rules: nil)
        let run2 = RunRecord(id: "r2", sessionLocalID: sessionID, robotAlias: "robot-2", robotHost: "192.0.2.11", label: "修复计划", action: "workflow", command: "plan", mode: "plan", demo: false, confirmed: false, status: "completed", startedAt: Date(), endedAt: Date(), phases: [], logs: [], data: RunData(), result: nil, error: nil, exitCode: nil, rules: nil)
        app.registerPlan(run: run1, data: data(plan1), sessionLocalID: sessionID)
        app.registerPlan(run: run2, data: data(plan2), sessionLocalID: sessionID)

        XCTAssertEqual(app.activeSession?.plansByHost["192.0.2.10"]?.plans.first?.unitId, "u1")
        XCTAssertEqual(app.activeSession?.plansByHost["192.0.2.11"]?.plans.first?.unitId, "u2")
        XCTAssertEqual(app.activeSession?.plan(forAlias: "robot-2")?.plans.first?.unitId, "u2")

        // 为 robot-2 请求审批时，打开的应是 robot-2 自己的计划（而不是最近生成的 robot-1 计划覆盖）。
        app.attention = AttentionInfo(ok: true, path: nil, markdown: nil, sha256: nil, bytes: nil, loadedAt: nil, error: nil)
        app.requestApproval(robotAlias: "robot-2")
        XCTAssertEqual(app.sheet, .approval)
        XCTAssertEqual(app.approvalRobot?.displayAlias, "robot-2")
        XCTAssertEqual(app.approvalPlan?.plans.first?.unitId, "u2")

        // 默认（不指定别名）应指向主机器人 robot-1 的计划。
        app.sheet = nil
        app.approvalRobotAlias = nil
        app.approvalPlanHost = nil
        app.requestApproval(robotAlias: nil)
        XCTAssertEqual(app.sheet, .approval)
        XCTAssertEqual(app.approvalRobot?.displayAlias, "robot-1")
        XCTAssertEqual(app.approvalPlan?.plans.first?.unitId, "u1")
        app.sheet = nil
    }

    @MainActor
    func testExecConfirmFlowOpensSheetAndRequiresCheck() async {
        let app = AppState()
        app.sessions[0].robots = [
            RobotInfo(alias: "robot-1", host: "192.0.2.10", user: "lemon", port: 22, proxy: nil, connectedAt: 1, sshOk: true)
        ]
        let proposal = ProposalInfo(
            action: "exec_confirm",
            label: "高危命令 · 人工确认",
            button: "审核并批准执行",
            safe: false,
            reason: "需要人工批准",
            description: nil,
            targetPath: nil,
            edits: nil,
            command: "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'",
            robot: nil
        )
        await app.runProposal(proposal)
        XCTAssertEqual(app.sheet, .execConfirm)
        XCTAssertEqual(app.execForm.command, proposal.command)
        XCTAssertFalse(app.execForm.checked)

        // 未勾选时不得发起执行请求。
        await app.confirmExec()
        XCTAssertEqual(app.sheet, .execConfirm)
        XCTAssertNil(app.execForm.error)

        app.cancelExecConfirm()
        XCTAssertNil(app.sheet)

        // 没有命令的动作卡不会打开弹窗。
        await app.runProposal(ProposalInfo(action: "exec_confirm", label: "高危", button: "审核", safe: false, reason: "r", description: nil, targetPath: nil, edits: nil, command: nil, robot: nil))
        XCTAssertNotEqual(app.sheet, .execConfirm)
    }

    // MARK: - 连接增强（密码 / 公钥安装 / 台账 / 主机指纹挑战）

    func testConnectBodyAndFleetDecode() throws {
        let body = ConnectBody(
            sessionId: "s1", host: "192.0.2.10", user: "lemon", port: 22, proxy: nil, append: true,
            robotId: "R01", password: "secret", installKey: true,
            resetHostKey: true, expectedFingerprint: "SHA256:newfp"
        )
        let data = try JSONEncoder().encode(body)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(object["robotId"] as? String, "R01")
        XCTAssertEqual(object["password"] as? String, "secret")
        XCTAssertEqual(object["installKey"] as? Bool, true)
        XCTAssertEqual(object["resetHostKey"] as? Bool, true)
        XCTAssertEqual(object["expectedFingerprint"] as? String, "SHA256:newfp")
        // 未勾选安装公钥 / 无密码时不应发送敏感或多余字段。
        let bare = try JSONEncoder().encode(ConnectBody(sessionId: "s1", host: "192.0.2.10", user: "lemon", port: 22, proxy: nil))
        let bareObj = try XCTUnwrap(JSONSerialization.jsonObject(with: bare) as? [String: Any])
        XCTAssertNil(bareObj["password"])
        XCTAssertNil(bareObj["installKey"])
        XCTAssertNil(bareObj["resetHostKey"])

        let fleetJSON = """
        {"ok":true,"robots":[{"id":"R01","name":"一号机","host":"192.0.2.10","user":"lemon","port":22,"proxy":null,"hostKeyFingerprint":"SHA256:abc"}]}
        """
        let fleet = try JSONDecoder().decode(FleetPayload.self, from: Data(fleetJSON.utf8))
        XCTAssertEqual(fleet.robots?.first?.id, "R01")
        XCTAssertEqual(fleet.robots?.first?.displayLabel, "R01 · 192.0.2.10 · 一号机")
    }

    func testHostKeyChallengeFromErrorPayload() throws {
        let json = """
        {
          "ok": false,
          "error": "目标主机密钥指纹与台账 R01 记录不一致，请核对指纹后确认刷新",
          "code": "SSH_HOST_KEY_CHANGED",
          "robotId": "R01",
          "host": "192.0.2.10",
          "port": 22,
          "oldFingerprints": [{"fingerprint": "SHA256:old", "keyType": "recorded"}],
          "newFingerprints": [{"fingerprint": "SHA256:new1", "keyType": "verified"}, {"fingerprint": "SHA256:new2", "keyType": "verified"}]
        }
        """
        let payload = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
        let error = APIError(message: "目标主机密钥指纹与台账 R01 记录不一致", status: 409, code: "SSH_HOST_KEY_CHANGED", payload: payload)
        let challenge = try XCTUnwrap(HostKeyChallenge.from(error: error, fallbackHost: "192.0.2.99", fallbackRobotId: ""))
        XCTAssertEqual(challenge.code, "SSH_HOST_KEY_CHANGED")
        XCTAssertEqual(challenge.host, "192.0.2.10")
        XCTAssertEqual(challenge.robotId, "R01")
        XCTAssertEqual(challenge.oldFingerprint, "SHA256:old")
        XCTAssertEqual(challenge.newFingerprint, "SHA256:new1")
        XCTAssertEqual(challenge.newFingerprintsDisplay, "SHA256:new1 / SHA256:new2")
        XCTAssertTrue(challenge.canReset)

        // 未核实指纹（无新指纹）：允许展示但不能一键刷新。
        let unverified = APIError(
            message: "无法确认主机指纹", status: 409, code: "SSH_HOST_KEY_UNVERIFIED",
            payload: .object([
                "host": .string("192.0.2.11"),
                "oldFingerprints": .array([.object(["fingerprint": .string("SHA256:rec")])]),
                "newFingerprints": .array([])
            ])
        )
        let challenge2 = try XCTUnwrap(HostKeyChallenge.from(error: unverified, fallbackHost: "x", fallbackRobotId: ""))
        XCTAssertFalse(challenge2.canReset)
        XCTAssertEqual(challenge2.oldFingerprint, "SHA256:rec")
        XCTAssertEqual(challenge2.newFingerprint, "")

        // 其它 409 错误不当作指纹挑战。
        let other = APIError(message: "正在验证", status: 409, code: "CONNECT_IN_PROGRESS", payload: nil)
        XCTAssertNil(HostKeyChallenge.from(error: other, fallbackHost: "h", fallbackRobotId: ""))
    }

    // MARK: - 代码检查与自然语言受控修改

    func testInspectAndModifyResponseDecode() throws {
        let inspectJSON = #"""
        {
          "ok": true,
          "inspection": {
            "ok": true,
            "mode": "local",
            "targetPath": "/tmp/shake.py",
            "baseHash": "abc123",
            "lineCount": 20,
            "syntax": {"ok": true},
            "actionAnalysis": {
              "hasActionCalls": true,
              "totalCalls": 1,
              "totalFrames": 5,
              "blockingCount": 1,
              "warningCount": 0,
              "infoCount": 0,
              "calls": [{"callee": "client_action.action", "line": 15, "frameCount": 5, "limitViolations": 1}],
              "findings": [{
                "id": "action_limit_0_2_J21",
                "ruleId": "ACTION-JOINT-LIMIT",
                "severity": "blocking",
                "line": 9,
                "frame": 2,
                "jointId": 21,
                "actualDeg": -90,
                "limitDeg": [-60, 60],
                "message": "第 2 帧（第 9 行）J21 目标角 -90° 超出项目基准软限位",
                "suggestion": "调整到 [-60°, 60°] 内"
              }]
            },
            "findings": [{"id": "action_limit_0_2_J21", "ruleId": "ACTION-JOINT-LIMIT", "severity": "blocking", "message": "超限"}],
            "summary": {"status": "FAIL", "blockingCount": 1, "warningCount": 0, "totalFindings": 1, "involvesMotion": true}
          }
        }
        """#
        let inspect = try JSONDecoder().decode(CodeInspectResponse.self, from: Data(inspectJSON.utf8))
        XCTAssertEqual(inspect.inspection?.mode, "local")
        XCTAssertEqual(inspect.inspection?.actionAnalysis?.totalCalls, 1)
        XCTAssertEqual(inspect.inspection?.actionAnalysis?.totalFrames, 5)
        XCTAssertEqual(inspect.inspection?.actionAnalysis?.blockingCount, 1)
        let finding = try XCTUnwrap(inspect.inspection?.actionAnalysis?.findings?.first)
        XCTAssertEqual(finding.ruleId, "ACTION-JOINT-LIMIT")
        XCTAssertEqual(finding.jointId, 21)
        XCTAssertEqual(finding.limitDeg, [-60, 60])
        XCTAssertTrue(finding.isBlocking)
        XCTAssertEqual(finding.severityLabel, "阻断")

        let fixJSON = #"""
        {
          "ok": true,
          "taskMode": "modify",
          "planId": "plan-mod-1",
          "expiresAt": 1790000000000,
          "fixer": {
            "ok": true,
            "taskMode": "modify",
            "targetPath": "/tmp/shake.py",
            "proposedPatch": {
              "targetPath": "/tmp/shake.py",
              "taskMode": "modify",
              "instruction": "把摇头幅度降到 ±20°",
              "edits": [{"oldText": "old", "newText": "new"}],
              "reason": "降低第 2 帧关节角",
              "preview": {
                "ok": true, "status": "blocked_motion_limit", "canApply": false, "mode": "local",
                "targetPath": "/tmp/shake.py", "baseHash": "abc", "proposedHash": "def",
                "newActionBlocking": [{
                  "ruleId": "ACTION-JOINT-LIMIT", "severity": "blocking", "line": 9, "frame": 2,
                  "jointId": 21, "actualDeg": -90, "message": "超限"
                }],
                "actionAnalysis": {"hasActionCalls": true, "totalCalls": 1, "totalFrames": 5, "blockingCount": 1, "findings": []}
              }
            }
          }
        }
        """#
        let fix = try JSONDecoder().decode(CodeFixResponse.self, from: Data(fixJSON.utf8))
        XCTAssertEqual(fix.taskMode, "modify")
        XCTAssertEqual(fix.fixer?.proposedPatch?.taskMode, "modify")
        XCTAssertEqual(fix.fixer?.proposedPatch?.instruction, "把摇头幅度降到 ±20°")
        XCTAssertEqual(fix.fixer?.proposedPatch?.preview?.status, "blocked_motion_limit")
        XCTAssertEqual(fix.fixer?.proposedPatch?.preview?.canApply, false)
        XCTAssertEqual(fix.fixer?.proposedPatch?.preview?.newActionBlocking?.first?.ruleId, "ACTION-JOINT-LIMIT")
        XCTAssertEqual(fix.fixer?.proposedPatch?.preview?.actionAnalysis?.blockingCount, 1)
    }

    func testCodeRepairIntentsAndSlash() {
        XCTAssertEqual(Intents.infer("/code").kind, .codeRepair)
        XCTAssertEqual(Intents.infer("/code_repair").kind, .codeRepair)
        XCTAssertEqual(Intents.infer("帮我修改一下学生代码，把摇头幅度降低").kind, .codeRepair)
        XCTAssertEqual(Intents.infer("检查一下动作帧是否超限").kind, .codeRepair)
        // 普通“修复”仍走只读修复流程，不被代码修复抢走。
        XCTAssertEqual(Intents.infer("运行修复").kind, .workflow)
        XCTAssertTrue(Intents.quickActions.contains { $0.id == "codeRepair" && $0.slash == "/code" })
        XCTAssertNotNil(Intents.command(named: "/code"))
    }

    @MainActor
    func testCodeRepairFieldChangesInvalidatePlan() {
        let app = AppState()
        app.codeRepair.targetPath = "/tmp/a.py"
        app.codeRepair.requestedMode = "local"
        app.codeRepair.reason = "旧补丁"
        app.codeRepair.edits = [CodeEdit(oldText: "a", newText: "b", replaceAll: nil)]
        app.codeRepair.planId = "plan-old"
        app.codeRepair.preview = try? JSONDecoder().decode(CodePreview.self, from: Data(#"{"ok":true,"status":"ready","canApply":true}"#.utf8))
        app.codeRepair.actionAnalysis = CodeActionAnalysis(hasActionCalls: true, totalCalls: 1, totalFrames: 1, blockingCount: 0, warningCount: 0, infoCount: 0, calls: [], findings: [])
        let before = app.codeRepairGeneration

        app.setCodeRepairTaskMode("modify")
        app.setCodeRepairInstruction("把幅度降到 20 度")
        XCTAssertEqual(app.codeRepair.taskMode, "modify")
        // 改任务模式/需求不影响已生成计划，只有目标/模式/机器人变化才作废。
        XCTAssertEqual(app.codeRepair.planId, "plan-old")
        XCTAssertEqual(app.codeRepairGeneration, before)

        app.setCodeRepairTarget("/tmp/b.py")
        XCTAssertGreaterThan(app.codeRepairGeneration, before)
        XCTAssertNil(app.codeRepair.planId)
        XCTAssertNil(app.codeRepair.preview)
        XCTAssertNil(app.codeRepair.actionAnalysis)
        XCTAssertTrue(app.codeRepair.edits.isEmpty)
        XCTAssertEqual(app.codeRepair.reason, "")
        XCTAssertEqual(app.codeRepair.taskMode, "modify", "切换目标不应丢失任务模式")
        XCTAssertEqual(app.codeRepair.instruction, "把幅度降到 20 度", "切换目标不应丢失修改需求")
    }

    func testMotionAndFleetIntentsAndHelpers() {
        XCTAssertEqual(Intents.infer("/motion").page, "motion")
        XCTAssertEqual(Intents.infer("/fleet").page, "fleet")
        XCTAssertEqual(Intents.infer("帮我打开运动测试").page, "motion")
        XCTAssertEqual(Intents.infer("做一下3D预演").page, "motion")
        XCTAssertEqual(Intents.infer("看看降级验机队列").page, "motion")
        XCTAssertEqual(Intents.infer("打开实验室台账").page, "fleet")
        XCTAssertEqual(Intents.infer("批量体检一下").page, "fleet")
        XCTAssertEqual(Intents.infer("多机对比看看").page, "fleet")
        XCTAssertEqual(Intents.infer("生成一台机器人的验收报告").page, "fleet")
        // 原有“只读自检/修复/报告”等意图不被新关键词抢走。
        XCTAssertEqual(Intents.infer("帮我自检一下").kind, .workflow)
        XCTAssertEqual(Intents.infer("打开历史报告").page, "reports")
        XCTAssertNotNil(Intents.command(named: "/motion"))
        XCTAssertNotNil(Intents.command(named: "/fleet"))
        XCTAssertTrue(Intents.quickActions.contains { $0.id == "motion" && $0.slash == "/motion" })
        XCTAssertTrue(Intents.quickActions.contains { $0.id == "fleet" && $0.slash == "/fleet" })
        XCTAssertEqual(Intents.label(Intent(kind: .navigate, page: "motion")), "运动测试")
        XCTAssertEqual(Intents.label(Intent(kind: .navigate, page: "fleet")), "实验室台账")
        XCTAssertEqual(Route.motion.title, "运动测试")
        XCTAssertEqual(Route.fleet.title, "实验室台账")

        XCTAssertEqual(MotionTestOptions.normalizeJoints([14, 4, 4, 0, 99]), [4, 14])
        XCTAssertEqual(MotionTestOptions.jointList([14, 4, 4]), "J4、J14")
        XCTAssertEqual(MotionTestOptions.jointList([]), "无")
        XCTAssertEqual(MotionTestOptions.verdictLabel("inconclusive"), "待现场观察确认")
        XCTAssertEqual(MotionTestOptions.triageTone("hardware_fault"), "fail")
        XCTAssertEqual(MotionTestOptions.cancelStateLabel(nil), "")
    }

    func testMotionAndFleetModelDecoding() throws {
        let draftJSON = """
        {
          "ok": true, "draftId": "fd-1", "status": "needs_clarification", "source": "rules",
          "resolvedJointIds": [4],
          "ambiguous": [{"question": "哪一侧？", "candidates": [
            {"id": 14, "plainName": "右肩外展"}, {"id": 16, "plainName": "左肩前举"}
          ]}],
          "matches": [{"id": 4, "plainName": "左膝", "reason": "膝盖"}],
          "unmatched": ["不太灵"]
        }
        """
        let draft = try JSONDecoder().decode(MotionFaultDraft.self, from: Data(draftJSON.utf8))
        XCTAssertEqual(draft.draftId, "fd-1")
        XCTAssertEqual(draft.needsClarification, nil)
        XCTAssertEqual(draft.ambiguous?.first?.question, "哪一侧？")
        XCTAssertEqual(draft.candidateJoints.compactMap(\.id), [14, 16])
        XCTAssertEqual(draft.matches?.first?.id, 4)

        let persistedJSON = """
        {
          "ok": true,
          "executions": [],
          "persistedExecutions": [{
            "executionId": "exec-1", "testId": "SJ-01", "mode": "remote",
            "startedAt": "2026-12-30T01:02:03.000Z", "verdict": "abnormal", "triage": "suspected_device",
            "softwareStatus": "normal", "reasons": ["关节误差超限"],
            "stoppedSafely": true, "durationMs": 1800,
            "jointMetrics": {"1": {"maxAbsErrorDeg": 2.4, "rmseDeg": 1.1, "returnErrorDeg": 0.7, "sampleRateHz": 50, "dataQuality": "valid", "withinThresholds": false}},
            "observation": {"physicalMotionMatchesPreview": false, "notes": "实际未动"}
          }]
        }
        """
        let executions = try JSONDecoder().decode(MotionExecutionsResponse.self, from: Data(persistedJSON.utf8))
        let record = try XCTUnwrap(executions.persistedExecutions?.first)
        XCTAssertEqual(record.effectiveVerdict, "abnormal")
        XCTAssertEqual(record.effectiveTriage, "suspected_device")
        XCTAssertEqual(record.effectiveReasons, ["关节误差超限"])
        XCTAssertEqual(record.effectiveJoints.count, 1)
        XCTAssertEqual(record.effectiveJoints.first?.id, 1)
        XCTAssertEqual(record.effectiveJoints.first?.maxAbsErrorDeg, 2.4)
        XCTAssertEqual(record.effectiveJoints.first?.withinThresholds, false)
        XCTAssertEqual(record.effectiveObservation?.physicalMotionMatchesPreview, false)
        XCTAssertEqual(record.effectiveObservation?.notes, "实际未动")
        XCTAssertEqual(record.effectiveDurationMs, 1800)
        XCTAssertEqual(record.effectiveStoppedSafely, true)

        let cancelJSON = """
        {"ok":true,"executionId":"exec-2","result":{"stoppedSafely":true,"cancelled":true,"cancelState":"executor_stopped","controlReleased":true,"errors":[]}}
        """
        let cancelled = try JSONDecoder().decode(MotionExecutionRecord.self, from: Data(cancelJSON.utf8))
        XCTAssertTrue(cancelled.effectiveCancelled)
        XCTAssertEqual(cancelled.effectiveCancelState, "executor_stopped")
        XCTAssertEqual(cancelled.effectiveControlReleased, true)
        XCTAssertEqual(MotionTestOptions.cancelStateTone(cancelled.result), "warn")
        XCTAssertTrue(MotionTestOptions.cancelStateLabel(cancelled.result).contains("已安全中止"))

        let unconfirmed = MotionExecutionResult(errors: nil, stoppedSafely: true, cancelled: true, cancelState: "executor_stopped", controlReleased: false, durationMs: nil, preflight: nil, postState: nil)
        XCTAssertEqual(MotionTestOptions.cancelStateTone(unconfirmed), "fail")
        XCTAssertTrue(MotionTestOptions.cancelStateLabel(unconfirmed).contains("控制权尚未释放"))

        let batchJSON = """
        {"id":"b1","status":"completed","total":3,"completed":3,"items":[
          {"id":"a","status":"ok","summary":{"ok":10,"warn":1}},
          {"id":"b","status":"fail","error":"ssh fail"},
          {"id":"c","status":"unreachable"}
        ]}
        """
        let batch = try JSONDecoder().decode(FleetBatch.self, from: Data(batchJSON.utf8))
        XCTAssertFalse(batch.isRunning)
        XCTAssertEqual(batch.progressText, "3/3")
        XCTAssertEqual(batch.failedItems.map(\.id), ["b", "c"])
        XCTAssertEqual(batch.allItems.first?.summaryText, "正常 10 · 注意 1")
        XCTAssertEqual(FleetLabels.batchItemTone("skipped_busy"), "warn")
        XCTAssertEqual(FleetLabels.compareVerdictTone("isolated"), "warn")
        XCTAssertEqual(FleetLabels.cellLabel("offline"), "离线")

        let rowOK = try JSONDecoder().decode(FleetCompareRow.self, from: Data(#"{"id":"camera.chin","values":["ok","ok"],"verdict":"ok"}"#.utf8))
        XCTAssertFalse(rowOK.isInteresting)
        let rowDiff = try JSONDecoder().decode(FleetCompareRow.self, from: Data(#"{"id":"camera.chin","values":["ok","fail"],"verdict":"isolated","affected":["r2"]}"#.utf8))
        XCTAssertTrue(rowDiff.isInteresting)
        let rowInferred = try JSONDecoder().decode(FleetCompareRow.self, from: Data(#"{"id":"camera.chin","values":["ok","unknown"]}"#.utf8))
        XCTAssertTrue(rowInferred.isInteresting)
    }

    func testFleetRobotBodyEncodingContract() throws {
        func object(_ body: FleetRobotBody) throws -> [String: Any] {
            let data = try JSONEncoder().encode(body)
            return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        let minimal = try object(FleetRobotBody(id: "r1", host: "192.0.2.1"))
        XCTAssertEqual(minimal["id"] as? String, "r1")
        XCTAssertEqual(minimal["host"] as? String, "192.0.2.1")
        XCTAssertNil(minimal["disabledJointIds"], "未提供 disabledJointIds 时必须省略，服务端才会保留原隔离列表")
        XCTAssertNil(minimal["proxy"], "未提供 proxy 时必须省略，服务端才不清空原代理")
        XCTAssertNil(minimal["createOnly"])

        let explicit = try object(FleetRobotBody(
            id: "r1", host: "192.0.2.1", name: "一号", user: "lemon", port: 22,
            proxy: "", model: "Roban 2.0", disabledJointIds: [], notes: "无隔离", createOnly: true
        ))
        XCTAssertEqual(explicit["proxy"] as? String, "")
        XCTAssertEqual(explicit["disabledJointIds"] as? [Int], [])
        XCTAssertEqual(explicit["createOnly"] as? Bool, true)
        XCTAssertEqual(explicit["port"] as? Int, 22)
    }

    @MainActor
    func testMotionStateInvalidatesStaleConfirmationAndApproval() throws {
        let app = AppState()
        app.motion.selectedJoints = [4]
        app.motion.confirmation = try JSONDecoder().decode(MotionConfirmation.self, from: Data(#"{"ok":true,"status":"confirmed","effectiveDisabledJointIds":[4]}"#.utf8))
        app.motion.plan = try JSONDecoder().decode(MotionPlanSuiteResponse.self, from: Data(#"{"ok":true,"steps":[{"stepNo":1,"testId":"SJ-04"}]}"#.utf8))
        app.motion.prepared = try JSONDecoder().decode(MotionPrepared.self, from: Data(#"{"ok":true,"testCase":{"testId":"SJ-04"},"motionPlanId":"plan-1"}"#.utf8))
        app.motion.prepareError = "旧错误"
        app.motion.executeError = "旧执行错误"
        app.motion.approval.reset(keys: MotionTestOptions.suspensionKeys)
        XCTAssertEqual(app.motion.approval.suspension.count, 7)
        XCTAssertTrue(app.motion.approval.suspension.values.allSatisfy { $0 == false })

        // 切换隔离关节必须作废旧确认、旧方案、旧预演与错误提示。
        app.toggleMotionJoint(14)
        XCTAssertEqual(app.motion.selectedJoints, [4, 14])
        XCTAssertNil(app.motion.confirmation)
        XCTAssertNil(app.motion.plan)
        XCTAssertNil(app.motion.prepared)
        XCTAssertNil(app.motion.prepareError)
        XCTAssertNil(app.motion.executeError)
        XCTAssertNil(app.motion.cancelState)

        // 非法关节被忽略；重复设置同一集合不误清空。
        app.toggleMotionJoint(99)
        XCTAssertEqual(app.motion.selectedJoints, [4, 14])
        app.motion.confirmation = try JSONDecoder().decode(MotionConfirmation.self, from: Data(#"{"ok":true,"status":"confirmed","effectiveDisabledJointIds":[4,14]}"#.utf8))
        app.setMotionSelectedJoints([14, 4, 4])
        XCTAssertNotNil(app.motion.confirmation)

        app.motionSuspensionKeys(for: try JSONDecoder().decode(MotionPrepared.self, from: Data(#"{"ok":true,"testCase":{"testId":"SJ-01","requiresSuspension":true,"jointIds":[1]},"requiredApprovals":{"suspensionRequired":true}}"#.utf8)))
        XCTAssertEqual(app.motionRequiresSuspension(for: try JSONDecoder().decode(MotionPrepared.self, from: Data(#"{"ok":true,"testCase":{"testId":"SJ-01","requiresSuspension":true,"jointIds":[1]},"requiredApprovals":{"suspensionRequired":true}}"#.utf8))), true)
        XCTAssertEqual(app.motionRequiresCommissioning(for: try JSONDecoder().decode(MotionPrepared.self, from: Data(#"{"ok":true,"mode":"simulate","testCase":{"testId":"SJ-01","lifecycle":"draft"},"requiredApprovals":{"commissioningRequired":false}}"#.utf8))), false)

        // 临时 SSH 密码只存在页面内存，清理方法同时清空普通与公钥安装密码。
        app.fleet.password = "secret-1"
        app.fleet.bootstrapPassword = "secret-2"
        app.fleetClearCredentials()
        XCTAssertTrue(app.fleet.password.isEmpty)
        XCTAssertTrue(app.fleet.bootstrapPassword.isEmpty)
    }
}
