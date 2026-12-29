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
}
