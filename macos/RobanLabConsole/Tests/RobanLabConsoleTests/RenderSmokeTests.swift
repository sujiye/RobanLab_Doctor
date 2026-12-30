import XCTest
import SwiftUI
@testable import RobanLabConsole

/// UI 冒烟：用 ImageRenderer 离屏渲染主要视图，验证 SwiftUI 视图树能真实构建。
@MainActor
final class RenderSmokeTests: XCTestCase {
    private func render<V: View>(_ view: V, width: CGFloat = 900, height: CGFloat = 720) -> NSImage? {
        let renderer = ImageRenderer(content: view.frame(width: width, height: height))
        renderer.scale = 1
        return renderer.nsImage
    }

    /// 渲染产物写到 /tmp，便于人工检查界面效果（也作为 CI 快照的雏形）。
    private func save(_ image: NSImage?, _ name: String) {
        guard let image,
              let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { return }
        try? png.write(to: URL(fileURLWithPath: "/tmp/\(name).png"))
    }

    func testWelcomeRenders() {
        let app = AppState()
        let view = WelcomeView()
            .environmentObject(app)
            .environment(\.palette, .light)
            .background(Palette.light.bg)
        let image = render(view, width: 760, height: 700)
        save(image, "robanlab-render-welcome")
        XCTAssertNotNil(image)
    }

    func testRootViewRenders() {
        let app = AppState()
        let view = RootView()
            .environmentObject(app)
        let image = render(view, width: 1280, height: 820)
        save(image, "robanlab-render-root")
        XCTAssertNotNil(image)
    }

    func testResultCardsRender() throws {
        let app = AppState()
        let data = try JSONDecoder().decode(RunData.self, from: Data(Self.runSample.utf8))
        let view = ResultCardsView(result: data, run: nil)
            .environmentObject(app)
            .environment(\.palette, .light)
            .padding(14)
            .background(Color.white)
        let image = render(view, width: 780, height: 2600)
        save(image, "robanlab-render-cards")
        XCTAssertNotNil(image)
    }

    func testVisualAndCalibrationCardsRender() throws {
        let app = AppState()
        let data = try JSONDecoder().decode(RunData.self, from: Data(Self.visualSample.utf8))
        let view = ResultCardsView(result: data, run: nil)
            .environmentObject(app)
            .environment(\.palette, .dark)
            .padding(14)
            .background(Color.black)
        let image = render(view, width: 780, height: 1800)
        save(image, "robanlab-render-visual")
        XCTAssertNotNil(image)
    }

    func testCodeRepairSheetRenders() throws {
        let app = AppState()
        let previewJSON = """
        {
          "ok": true,
          "operation": "preview",
          "status": "ready",
          "canApply": true,
          "mode": "remote",
          "targetPath": "/home/lemon/student_ws/student_cam.py",
          "baseHash": "2f1c7a9b4c8e0d112233445566778899aabbccddeeff00112233445566778899",
          "proposedHash": "9b8a7c6d5e4f302112233445566778899aabbccddeeff00112233445566778899",
          "diff": {
            "unified": "--- a/student_cam.py\\n+++ b/student_cam.py\\n@@ -1,4 +1,4 @@\\n import json\\n-CAM_TOPIC = \\"/chin_cam/image\\"\\n+CAM_TOPIC = \\"/chin_camera/image\\"\\n def get_topic():\\n     return CAM_TOPIC",
            "added": 1, "removed": 1, "hunks": 1
          },
          "preflightSyntax": {"ok": true, "errorType": null, "line": null, "message": null},
          "motionRisk": {"involvesMotion": false, "hits": [], "newForbiddenHits": []},
          "warnings": [],
          "beforeSummary": {"status": "FAIL", "blockingCount": 1, "warningCount": 0, "totalFindings": 1, "involvesMotion": false}
        }
        """
        let preview = try JSONDecoder().decode(CodePreview.self, from: Data(previewJSON.utf8))
        var state = CodeRepairState()
        state.targetPath = "/home/lemon/student_ws/student_cam.py"
        state.resolvedMode = "remote"
        state.reason = "修正下巴相机话题名"
        state.edits = [CodeEdit(
            oldText: "CAM_TOPIC = \"/chin_cam/image\"",
            newText: "CAM_TOPIC = \"/chin_camera/image\"",
            replaceAll: nil
        )]
        state.planId = "plan-demo"
        state.preview = preview
        let diagnosisJSON = """
        {
          "faultCategory": "student_software",
          "confidence": "confirmed",
          "summary": "下巴相机话题名拼写错误，属于学生脚本问题",
          "rootCauses": [{"cause": "CAM_TOPIC 写成 /chin_cam/image", "category": "ros_topic", "evidence": "L3"}],
          "manualRefs": [{"doc": "使用入门", "page": 6, "note": "话题清单"}],
          "nextSteps": ["修正话题名后重跑脚本"],
          "shouldRepairCode": true
        }
        """
        state.diagnosis = try JSONDecoder().decode(CodeAgentDiagnosis.self, from: Data(diagnosisJSON.utf8))
        state.agentTrace = [
            CodeAgentTraceItem(round: 1, tool: "inspect_student_script", ok: true, summary: "完成", ms: 120),
            CodeAgentTraceItem(round: 2, tool: "search_manuals", ok: true, summary: "命中 2 条手册片段", ms: 8)
        ]
        state.agentModel = "deepseek-flash[1m]"
        state.agentRoundsUsed = 3
        app.codeRepair = state

        // ImageRenderer 不渲染 ScrollView 内容，这里用同一套 SheetHeader + CodeRepairBody 离屏预览。
        let view = VStack(alignment: .leading, spacing: 0) {
            SheetHeader(
                title: "学生代码受控修复",
                sub: "只读预览 Diff · 明确确认后备份写入 · 仅静态复测",
                symbol: "chevron.left.forwardslash.chevron.right",
                tone: "violet"
            )
            CodeRepairBody(scrollable: false)
        }
        .frame(width: 780, height: 700, alignment: .top)
        .background(Palette.light.bg)
        .environmentObject(app)
        .environment(\.palette, .light)
        let image = render(view, width: 780, height: 700)
        save(image, "robanlab-render-code-repair")
        XCTAssertNotNil(image)
    }

    @MainActor
    func testMotionAndFleetPagesRender() throws {
        // 运动测试页：目录、故障草稿、隔离确认、验机队列、预演审批、执行结果与历史都渲染一次。
        let app = AppState()
        let jointsJSON = (1...22).map { id -> String in
            let group: String
            if id <= 6 { group = "left_leg" }
            else if id <= 12 { group = "right_leg" }
            else if id <= 15 { group = "right_arm" }
            else if id <= 18 { group = "left_arm" }
            else if id <= 20 { group = "gripper" }
            else { group = "head" }
            let suspension = id <= 12 ? "true" : "false"
            return "{\"id\":\(id),\"label\":\"关节 J\(id)\",\"group\":\"\(group)\",\"requiresSuspension\":\(suspension)}"
        }.joined(separator: ",")
        let suspensionKeysJSON = "[" + MotionTestOptions.suspensionKeys.map { "\"\($0)\"" }.joined(separator: ",") + "]"
        let registryJSON = """
        {
          "ok": true,
          "joints": [\(jointsJSON)],
          "cases": [
            {"testId":"SJ-01","version":1,"jointIds":[1],"mode":"single_axis","lifecycle":"draft","requiresSuspension":true,"title":"单轴慢速摆动","testedJointIds":[1],"observationChecklist":["核对实际关节、方向和幅度","观察保持下垂、异响和打滑"]},
            {"testId":"SJ-04","version":1,"jointIds":[4],"mode":"single_axis","lifecycle":"hardware_approved","requiresSuspension":true,"title":"左膝屈伸"}
          ],
          "mappingVersion": 1,
          "suspensionKeys": \(suspensionKeysJSON),
          "symptomCatalog": [{"key":"knee","label":"膝盖","text":"膝盖弯曲 / 伸直"}]
        }
        """
        let pointsJSON = (0..<22).map { index -> String in
            let x = Double(index % 6 - 3) * 0.06
            let y = 0.4 - Double(index / 6) * 0.1
            return "{\"x\":\(x),\"y\":\(y),\"z\":0}"
        }.joined(separator: ",")
        let previewJSON = """
        {
          "ok": true,
          "testCase": {"testId":"SJ-01","version":1,"jointIds":[1],"mode":"single_axis","lifecycle":"draft","requiresSuspension":true,"title":"单轴慢速摆动","observationChecklist":["核对实际关节、方向和幅度","观察保持下垂、异响和打滑"]},
          "params": {"amplitudeDeg":8,"speedDegPerSec":8,"scale":1},
          "plan": {"samples":[{"t":0,"targets":{"1":0}},{"t":0.5,"targets":{"1":8}}],"timeoutSec":12,"jointIds":[1]},
          "trajectoryHash": "0123456789abcdef0123456789abcdef",
          "previewFrames": [{"t":0,"anglesDeg":[0]},{"t":0.5,"anglesDeg":[8]}],
          "schematicFrames": [{"t":0,"joints":[\(pointsJSON)]},{"t":0.5,"joints":[\(pointsJSON)]}],
          "warning": "SJ-01 为草案用例，需要悬吊保护后才能执行。",
          "stopInstructions": "现场按下急停并断开动力 / 调用取消接口",
          "phaseTimeline": [{"index":0,"phase":"sweep","label":"动作 1","startSec":0,"reachSec":0.5,"holdEndSec":0.9,"targets":{"1":8}}],
          "requiredApprovals": {"suspensionRequired":true,"commissioningRequired":false,"suspensionKeys":\(suspensionKeysJSON)},
          "disabledJointIds": [4,14],
          "motionPlanId": "plan-smoke-motion",
          "mode": "simulate",
          "expiresAt": \(Date().timeIntervalSince1970 * 1000 + 1200000)
        }
        """
        app.motion.registry = try JSONDecoder().decode(MotionRegistry.self, from: Data(registryJSON.utf8))
        let preview = try JSONDecoder().decode(MotionPrepared.self, from: Data(previewJSON.utf8))
        app.motion.casePreview = preview
        app.motion.prepared = preview
        app.motion.selectedCaseId = "SJ-01"
        app.motion.selectedJoints = [4, 14]
        app.motion.faultText = "右胳膊平举抬不起来，左膝盖弯不了"
        app.motion.approval.operatorPresent = true
        app.motion.approval.stopPlan = "现场按下急停"
        app.motion.faultDraft = try JSONDecoder().decode(MotionFaultDraft.self, from: Data("""
        {"ok":true,"draftId":"fd-smoke","status":"pending_confirmation","source":"rules","resolvedJointIds":[4,14],
         "matches":[{"id":14,"plainName":"右肩外展（右臂向体侧平举展开）","clause":"右胳膊平举","reason":"涉及平举动作","mappingStatus":"pending_hardware_check"}],
         "unmatched":[],"needsClarification":false}
        """.utf8))
        app.motion.confirmation = try JSONDecoder().decode(MotionConfirmation.self, from: Data("""
        {"ok":true,"status":"confirmed","faultConfirmationId":"fc-smoke","confirmedJointIds":[4,14],"effectiveDisabledJointIds":[4,14],"savedToFleet":false,"expiresAt":\(Date().timeIntervalSince1970 * 1000 + 1200000)}
        """.utf8))
        app.motion.plan = try JSONDecoder().decode(MotionPlanSuiteResponse.self, from: Data("""
        {"ok":true,"status":"confirmed","supportMode":"ground_then_suspended","disabledJointIds":[4,14],"needsSuspension":true,
         "steps":[{"stepNo":1,"group":"head","testId":"SJ-01","title":"单轴慢速摆动","testedJointIds":[1],"requiresSuspension":true,"recommendedParams":{"amplitudeDeg":8,"speedDegPerSec":8,"scale":1},"decisionReason":"避开已隔离的 J4、J14"}],
         "manualOrRepair":[{"jointId":4,"title":"左膝需人工检查","reason":"已隔离关节不作为运动测试目标"}],
         "decisionTree":[{"testId":"SJ-01","reason":"优先标准单轴"}]}
        """.utf8))
        app.motion.record = try JSONDecoder().decode(MotionExecutionRecord.self, from: Data("""
        {"ok":true,"executionId":"exec-smoke-1234","testId":"SJ-01","mode":"simulate","startedAt":"2026-12-30T01:02:03.000Z",
         "verdict":"pass","triage":"student_software",
         "evaluation":{"verdict":"pass","triage":"student_software","softwareStatus":"ok","feedbackSource":"simulated_kinematics",
           "reasons":["仿真反馈与目标一致"],"joints":[{"id":1,"dataQuality":"valid","maxAbsErrorDeg":0.21,"rmseDeg":0.11,"endpointErrorDeg":0.08,"holdDriftDeg":0.02,"returnErrorDeg":0.03,"responseDelayMs":40,"sampleRateHz":50,"withinThresholds":true}]},
         "result":{"stoppedSafely":true,"cancelled":false,"controlReleased":true,"durationMs":7200,"errors":[]},
         "observation":{"physicalMotionMatchesPreview":true,"directionCorrect":true,"unusualNoiseOrSlip":false,"notes":"运动平稳"}}
        """.utf8))
        app.motion.executions = [app.motion.record!]

        // 离屏渲染时 ScrollView 只绘制当前窗口；用非滚动内容验证同一套视图树。
        let motionImage = render(
            MotionPageContent()
                .background(Palette.light.bg)
                .environmentObject(app)
                .environment(\.palette, .light),
            width: 1180,
            height: 3400
        )
        save(motionImage, "robanlab-render-motion")
        XCTAssertNotNil(motionImage)

        // 实验室台账：台账表格、只读对比结果、批量体检与验收报告。
        let fleetApp = AppState()
        let fleetJSON = """
        {
          "ok": true,
          "robots": [
            {"id":"robot-1","name":"一号","host":"192.168.1.20","user":"lemon","port":22,"model":"Roban 2.0","disabledJointIds":[4,14],"notes":"左膝与右肩",
             "lastSelfcheck":{"at":"2026-12-30T01:02:03.000Z","checkedHost":"192.168.1.20","staleForCurrentHost":false,"status":"warn","summary":{"ok":18,"warn":2,"fail":0,"unknown":0},"criticalUnknown":false,"criticalUnknownIds":[],"reportPath":"reports/fleet/selfcheck-robot-1.md"},
             "lastMotion":{"at":"2026-12-29T10:00:00.000Z","verdict":"pass","verdictLabel":"通过","testedCount":18,"passedCount":17}},
            {"id":"robot-2","name":"二号","host":"192.168.1.21","user":"lemon","port":22,"model":"Roban 2.0","disabledJointIds":[],
             "lastSelfcheck":{"at":"2026-12-20T01:02:03.000Z","checkedHost":"192.168.1.99","staleForCurrentHost":true,"status":"ok","summary":{"ok":20,"warn":0,"fail":0}}},
            {"id":"robot-3","name":"三号","host":"192.168.1.22","user":"lemon","port":22,"model":"Roban 2.0","disabledJointIds":[]}
          ],
          "summary": {"total":3,"checked":1,"healthy":0,"warn":1,"fail":0,"unreachable":0,"staleSelfcheck":1,"withDisabledJoints":1}
        }
        """
        let fleetPayload = try JSONDecoder().decode(FleetPayload.self, from: Data(fleetJSON.utf8))
        fleetApp.applyFleetPayload(fleetPayload)
        fleetApp.fleet.loaded = true
        fleetApp.fleet.selected = ["robot-1", "robot-2"]
        fleetApp.fleet.compareResult = try JSONDecoder().decode(FleetCompareResult.self, from: Data("""
        {"ok":true,"comparisonId":"cmp-smoke","robots":[{"id":"robot-1","online":true,"model":"Roban 2.0"},{"id":"robot-2","online":false,"model":"UNKNOWN"}],
         "matrix":[{"id":"camera.chin","values":["ok","offline"],"affected":["robot-2"],"verdict":"isolated"}],
         "reason":"存在离线设备，禁止退回单机修复。","reportPath":"reports/fleet/compare-cmp-smoke.md"}
        """.utf8))
        fleetApp.fleet.batch = try JSONDecoder().decode(FleetBatch.self, from: Data("""
        {"id":"batch-smoke","status":"completed","startedAt":"2026-12-30T01:02:03.000Z","finishedAt":"2026-12-30T01:03:03.000Z","concurrency":3,"total":2,"completed":2,
         "items":[{"id":"robot-1","host":"192.168.1.20","status":"ok","summary":{"ok":18,"warn":2,"fail":0},"reportPath":"reports/fleet/selfcheck-robot-1.md"},
                  {"id":"robot-2","host":"192.168.1.21","status":"unreachable","error":"连接超时"}]}
        """.utf8))
        fleetApp.fleet.report = try JSONDecoder().decode(FleetReport.self, from: Data("""
        {"ok":true,"robotId":"robot-1","host":"192.168.1.20","overallStatus":"注意","recommendation":"建议先人工复核 J4 膝关节后再执行悬吊验机。","reportPath":"reports/fleet/acceptance-robot-1.md","markdown":"# 单机综合验收报告\\n\\n## 结论\\n- 状态：注意，建议人工复核。"}
        """.utf8))
        let fleetImage = render(
            FleetPageContent()
                .background(Palette.light.bg)
                .environmentObject(fleetApp)
                .environment(\.palette, .light),
            width: 1180,
            height: 2400
        )
        save(fleetImage, "robanlab-render-fleet")
        XCTAssertNotNil(fleetImage)
    }

    static let runSample = """
    {
      "summary": {"ok": 18, "warn": 2, "fail": 1, "unknown": 1},
      "probe": {"time": "2026-12-10 10:00", "robotModel": "Roban 2.0", "bodyhubState": "preReady"},
      "checks": [
        {"id": "bodyhub.state", "status": "ok", "detail": "preReady"},
        {"id": "camera.chin", "status": "fail", "detail": "未发现 /chin_camera 节点", "evidence": {"nodes": "missing"}},
        {"id": "joint.temperature", "status": "warn", "detail": "ID12 温度 63°C"}
      ],
      "findings": [
        {"id": "F-01", "severity": "fail", "category": "camera", "statement": "下巴相机节点缺失", "confidence": "high"}
      ],
      "hypotheses": [
        {"id": "H-01", "statement": "下巴相机启动顺序问题", "confidence": "medium", "evidence": ["camera.chin fail", "other camera ok"]}
      ],
      "needsUserInput": ["确认最近是否改动过 chin_camera 启动脚本"],
      "plans": [
        {"unitId": "u-camera", "title": "下巴相机启动顺序", "severity": "fail", "status": "ready", "source": "kb", "caseId": "camera-chin-startup-order", "caseTitle": "下巴相机启动顺序", "score": 0.82, "playbook": [{"action": "restart-chin-camera", "note": "白名单动作"}], "unit": {"id": "u-camera", "title": "下巴相机", "checks": ["camera.chin"]}},
        {"unitId": "u-temp", "title": "ID12 温度偏高", "severity": "warn", "status": "manual", "source": "manual", "reason": "需要现场检查散热"}
      ],
      "planSummary": {"units": 2, "ready": 1, "manual": 1, "blocked": 0, "kbHits": 1},
      "kbLookups": [{"unitId": "u-camera", "matched": true, "matchedCaseId": "camera-chin-startup-order", "matchedTitle": "下巴相机启动顺序", "score": 0.82}],
      "safety": {
        "approved": true,
        "execute": false,
        "motionActions": [],
        "violations": [],
        "actions": [{"action": "restart-chin-camera", "allowed": true}, {"action": "reboot", "forbidden": true}],
        "rules": {"path": "ATTENTION/ATTENTION.md", "sha256": "746a1d337610a9b8436277b0c7e0c76000000000000000000000000000000000", "loadedAt": "2026-12-10T10:00:00Z"}
      },
      "repairParallel": {
        "mode": "dry_run",
        "concurrency": 3,
        "durationMs": 2400,
        "summary": {"total": 1, "success": 0, "failed": 0, "blocked": 0, "manual_required": 0, "dry_run": 1},
        "outcomes": [{"unitId": "u-camera", "status": "dry_run", "planSource": "kb", "durationMs": 1200, "attempts": [{"action": "restart-chin-camera", "attempt": 1, "status": "dry_run"}]}]
      },
      "verify": {"verified": true, "changes": [{"id": "camera.chin", "before": "fail", "after": "ok"}]},
      "kbWrite": {"eventsWritten": 1, "casesWritten": 0, "casesUpdated": 1},
      "reportPath": "reports/roban-selfcheck-demo.md"
    }
    """

    static let visualSample = """
    {
      "general": {
        "symptom": {
          "description": "右臂抬不起来，肘部明显下垂",
          "tags": ["手臂", "无力"],
          "severity": "medium",
          "redFlags": false,
          "questions": ["是否拆装过舵机臂？"]
        },
        "visualEvidence": {
          "images": [],
          "hasObservations": true,
          "ready": true,
          "missing": [],
          "visionObservations": {
            "scene": "实验室桌面",
            "robotPose": "站立，右臂下垂",
            "visibleFacts": ["右臂肘部低于左臂", "线缆未见脱落"],
            "uncertainties": ["肘部后方被遮挡"]
          }
        },
        "generalDiagnosis": {
          "hypotheses": [
            {"id": "G-01", "category": "hardware", "cause": "伺服掉电或线缆松动", "confidence": "medium", "evidence": ["可见下垂"], "nextChecks": ["检查 ID5 线缆"], "manualActions": ["断电后检查接头"]}
          ],
          "recommendedWorkflow": "先运行只读自检确认关节状态"
        },
        "reportPath": "diagnosis/reports/roban-general-demo.md"
      },
      "calibration": {
        "plan": {"jointId": 5, "layer": "pose", "expectedAngle": 0, "actualAngle": 3.2, "delta": 3.2, "sign": -1, "status": "ok", "layerPath": "~/.lejuconfig/offset.yaml", "warnings": []},
        "offset": {"jointId": 5, "layer": "pose", "currentOffset": 1.2, "candidateOffset": -2.0, "backupPath": "calibration/backups/offset.bak", "patchPath": "calibration/patches/id5.patch", "applyScriptPath": "calibration/scripts/apply-offset-5.sh"},
        "verify": {"jointId": 5, "layer": "pose", "currentOffset": -2.0, "expectedOffset": -2.0, "tolerance": 0.1, "matches": true},
        "reportPath": "calibration/reports/roban-calibration-demo.md"
      },
      "safety": {"approved": true, "execute": false, "violations": [], "motionActions": [], "rules": {"path": "ATTENTION/ATTENTION.md", "sha256": "abcdef", "loadedAt": "2026-12-10T10:00:00Z"}}
    }
    """


    @MainActor
    func testExecConfirmAndMultiRobotConnectSheetsRender() {
        let app = AppState()
        let robots = [
            RobotInfo(alias: "robot-1", host: "192.0.2.10", user: "lemon", port: 22, proxy: nil, connectedAt: 1, sshOk: true),
            RobotInfo(alias: "robot-2", host: "192.0.2.11", user: "lemon", port: 22, proxy: nil, connectedAt: 2, sshOk: true)
        ]
        app.sessions[0].robots = robots
        app.execForm = ExecCommandFormState(
            command: "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'",
            reason: "模型建议切换状态机前需要人工批准",
            robotAlias: "robot-2",
            checked: true,
            running: false,
            error: nil
        )
        let exec = ExecConfirmBody()
            .environmentObject(app)
            .environment(\.palette, .light)
            .background(Palette.light.bg)
        let execImage = render(exec, width: 620, height: 470)
        save(execImage, "robanlab-render-exec-confirm")
        XCTAssertNotNil(execImage)

        app.connectHost = "192.0.2.12 192.0.2.13"
        let connect = ConnectSheetBody(robots: robots)
            .environmentObject(app)
            .environment(\.palette, .dark)
            .background(Palette.dark.bg)
        let connectImage = render(connect, width: 600, height: 520)
        save(connectImage, "robanlab-render-connect-multi")
        XCTAssertNotNil(connectImage)
    }

    func testKnowledgeSafetyAndMotionBannerRender() throws {
        let app = AppState()
        let kbJSON = """
        {"ok":true,"cases":[{"id":"camera-chin-startup-order","file":"kb/cases/camera-chin-startup-order.json","title":"下巴相机启动顺序","component":"camera.chin","autoRepairable":true,"checkIds":["camera_chin","usb_cam_device"],"source":"seed","stats":{"attempts":2,"successes":2},"degraded":false,"recurrences":0}],
         "events":[{"ts":"2026-12-30T09:00:00.000Z","kind":"repair-attempt","unitId":"U1","caseId":"camera-chin-startup-order","status":"success","note":"复检通过"}],
         "summary":{"cases":1,"autoRepairable":1,"degraded":0,"learned":0,"attempts":2,"successes":2,"events":1,"successRate":100}}
        """
        app.kb = try JSONDecoder().decode(KBPayload.self, from: Data(kbJSON.utf8))
        let catalogJSON = """
        {"ok":true,"K1":{"robotProfiles":[{"profileId":"roban_1_0","robotModel":"Roban 1.0","reviewStatus":"verified_with_lab_unit","os":"Ubuntu 16.04 LTS","rosDistro":"kinetic","preferredPython":"python"}],"rosNodesCount":12,"interfaceCount":34},
         "K2":{"experiments":[{"id":"general_check","name":"通用实验前整机只读自检","courseWeeks":["全学期"],"mode":"hardware","summary":"未指定具体实验时的默认无副作用基线检查。","relatedPackages":["usb_cam"],"requiredChecks":["ssh"]}]},
         "K3":{"documents":[{"doc":"manual.pdf","title":"Roban 用户手册","sourceKind":"official_manual","pages":120,"chunks":400},{"doc":"digest.md","title":"核心源码摘要","sourceKind":"source_digest","pages":40,"chunks":90}]},
         "K4":{"casesCount":1}}
        """
        app.kbCatalog = try JSONDecoder().decode(KnowledgeCatalog.self, from: Data(catalogJSON.utf8))
        let heatJSON = """
        {"ok":true,"generatedAt":"2026-12-30T09:11:33.615Z","axes":{"rows":[{"id":"K1","label":"K1 设备档案与基线","shortLabel":"K1 设备基线"},{"id":"K2","label":"K2 课程实验档案","shortLabel":"K2 实验档案"},{"id":"K3","label":"K3 官方手册与源码摘要","shortLabel":"K3 手册/源码"},{"id":"K4","label":"K4 历史故障案例库","shortLabel":"K4 经验案例"}],"cols":[{"id":"camera","label":"视觉与相机"},{"id":"servo_joint","label":"舵机与关节"},{"id":"bodyhub_ros","label":"BodyHub 与 ROS"}]},
         "matrix":[{"rowId":"K1","layer":"K1","colId":"camera","colLabel":"视觉与相机","calls":3,"hits":2,"citations":2,"hitRate":66.7,"intensity":1,"topCitations":[{"targetId":"roban_1_0","targetTitle":"设备档案：Roban 1.0","calls":2,"hits":2,"pages":[3]}]},
                   {"rowId":"K2","layer":"K2","colId":"servo_joint","colLabel":"舵机与关节","calls":1,"hits":1,"citations":1,"hitRate":100,"intensity":0.33,"topCitations":[]}],
         "topItems":[{"id":"roban_1_0","title":"设备档案：Roban 1.0","layer":"K1","calls":2,"hits":2,"hitRate":100,"pages":[3],"lastUsedAt":"2026-12-30T09:00:00Z"}],
         "recentCitations":[{"ts":"2026-12-30T09:00:00Z","layer":"K1","targetId":"roban_1_0","targetTitle":"设备档案：Roban 1.0","domain":"boot_system","domainLabel":"开机镜像与系统","caller":"api_search","query":"offset"}],
         "totals":{"totalCalls":4,"totalHits":3,"totalCitations":3,"hitRate":75,"activeLayers":2,"uniqueTargets":1,"maxCellCalls":3}}
        """
        app.kbHeatmap = try JSONDecoder().decode(KBHeatmap.self, from: Data(heatJSON.utf8))
        app.kbSearchQuery = "下巴相机"
        let searchJSON = """
        {"ok":true,"query":"下巴相机","domain":"camera","layers":{"K1":[{"layer":"K1","sourceKind":"topics_services","id":"ros-node:/chin_camera","title":"官方节点 /chin_camera","snippet":"发布: /chin_camera/image；下巴相机故障时该 topic 应仍有数据","score":15}]}}
        """
        app.kbSearchResult = try JSONDecoder().decode(KBSearchResult.self, from: Data(searchJSON.utf8))

        let kbView = KBPageContent()
            .environmentObject(app)
            .environment(\.palette, .light)
            .background(Palette.light.bg)
        let kbImage = render(kbView, width: 1180, height: 2800)
        save(kbImage, "robanlab-render-kb")
        XCTAssertNotNil(kbImage)

        app.kbSourceDetail = KBSourceDetail(
            layer: "K1",
            query: "Roban 1.0",
            exactId: "roban_1_0",
            items: [KBSourceItem(layer: "K1", id: "roban_1_0", title: "Roban 1.0", snippet: "系统环境：Ubuntu 16.04 LTS\nROS 发行版：kinetic\n默认 Python：python\n核对状态：实机已核对", page: nil, sourceKind: "robot_profile", isPrimary: true)],
            relatedItems: [KBSourceItem(layer: "K1", id: "roban_2_pro", title: "Roban 2 Pro", snippet: "相关资料示例", page: nil, sourceKind: "robot_profile", isPrimary: false)],
            error: ""
        )
        let sourceView = KBSourceDetailOverlay(detail: app.kbSourceDetail!)
            .environmentObject(app)
            .environment(\.palette, .dark)
        let sourceImage = render(sourceView, width: 760, height: 560)
        save(sourceImage, "robanlab-render-kb-source")
        XCTAssertNotNil(sourceImage)
        app.kbSourceDetail = nil

        let safetyView = SafetyPageContent()
            .environmentObject(app)
            .environment(\.palette, .light)
            .background(Palette.light.bg)
        let safetyImage = render(safetyView, width: 1180, height: 760)
        save(safetyImage, "robanlab-render-safety")
        XCTAssertNotNil(safetyImage)

        app.motion.executing = true
        app.motion.executingTestId = "SJ-01"
        app.motion.cancelState = "cancel_requested"
        let bannerView = MotionExecutionBanner()
            .environmentObject(app)
            .environment(\.palette, .dark)
        let bannerImage = render(bannerView, width: 760, height: 44)
        save(bannerImage, "robanlab-render-motion-banner")
        XCTAssertNotNil(bannerImage)
        app.motion.executing = false
        app.motion.executingTestId = nil
        app.motion.cancelState = nil
    }

    func testChatWidgetsRender() throws {
        let app = AppState()
        let fleetJSON = """
        [{"id":"R01","name":"A组机器人","host":"192.168.10.21","user":"lemon","port":22,"model":"Roban 2.0","disabledJointIds":[3],"notes":"左腿髋关节异常，已隔离","lastVerifiedAt":"2026-12-30T09:00:00Z","lastMotion":{"verdict":"abnormal","verdictLabel":"异常","testedCount":18,"healthyCount":16,"passedCount":16,"abnormalJointIds":[3]}},
         {"id":"R02","name":"B组机器人","host":"192.168.10.22","model":"Roban 2.0","disabledJointIds":[]}]
        """
        app.fleetRobots = try JSONDecoder().decode([FleetRobot].self, from: Data(fleetJSON.utf8))
        app.fleet.summary = FleetSummary(total: 2, checked: 1, healthy: 0, warn: 0, fail: 1, unreachable: 0, staleSelfcheck: 0, withDisabledJoints: 1)
        app.fleet.loaded = true

        let registryJSON = """
        {"ok":true,"joints":[{"id":3,"label":"左腿髋俯仰","group":"left_leg"}],"cases":[{"testId":"SJ-01","jointIds":[1],"lifecycle":"draft","requiresSuspension":true},{"testId":"CP-HEAD-SWEEP","jointIds":[21,22],"lifecycle":"simulation_checked","requiresSuspension":false}]}
        """
        let registry = try JSONDecoder().decode(MotionRegistry.self, from: Data(registryJSON.utf8))
        let planJSON = """
        {"ok":true,"status":"confirmed","supportMode":"ground_then_suspended","disabledJointIds":[3],"steps":[{"stepNo":1,"group":"head","testId":"CP-HEAD-SWEEP","title":"头部左右+俯仰联动","jointIds":[21,22],"testedJointIds":[21,22],"requiresSuspension":false,"degraded":false,"decisionReason":"头部双轴正常"},{"stepNo":2,"group":"left_leg_pitch","testId":"CP-LEG-LEFT-NO-HIP-PITCH","title":"悬空左腿无髋俯仰降级（4/5）","jointIds":[4,5],"testedJointIds":[4,5],"requiresSuspension":true,"degraded":true,"decisionReason":"J3 已隔离，降级检测膝关节与踝关节"}],"manualOrRepair":[],"needsSuspension":true}
        """
        let plan = try JSONDecoder().decode(MotionPlanSuiteResponse.self, from: Data(planJSON.utf8))

        let choices = ChatWidget(
            id: "w-choices",
            kind: "choices",
            title: "确认故障部位",
            question: "你描述的是哪一侧的腿？",
            options: [
                ChatWidgetOption(label: "右腿", value: "右腿"),
                ChatWidgetOption(label: "左腿", value: "左腿"),
                ChatWidgetOption(label: "双侧", value: "双侧")
            ]
        )
        let motion = ChatWidget(
            id: "w-motion",
            kind: "motion_panel",
            title: "运动测试规划",
            testId: "SJ-01",
            disabledJointIds: [3],
            supportMode: "ground_then_suspended",
            faultText: "左腿髋关节抬不起来"
        )
        let fleet = ChatWidget(id: "w-fleet", kind: "fleet_panel", title: "实验室台账", robotId: "R01")

        let view = VStack(alignment: .leading, spacing: 10) {
            ChoicesWidgetCard(widget: choices)
            MotionWidgetCard(widget: motion, initialRegistry: registry, initialPlan: plan)
            FleetWidgetCard(widget: fleet)
        }
        .environmentObject(app)
        .environment(\.palette, .light)
        .padding(14)
        .background(Palette.light.bg)
        let image = render(view, width: 780, height: 1500)
        save(image, "robanlab-render-chat-widgets")
        XCTAssertNotNil(image)

        let dark = VStack(alignment: .leading, spacing: 10) {
            ChoicesWidgetCard(widget: choices)
        }
        .environmentObject(app)
        .environment(\.palette, .dark)
        .padding(14)
        .background(Palette.dark.bg)
        let darkImage = render(dark, width: 780, height: 260)
        save(darkImage, "robanlab-render-chat-widgets-dark")
        XCTAssertNotNil(darkImage)
    }

    /// 3D 机构示意（真实 SJ-01 的 schematicFrames 采样）：验证 3D 投影、按 skeleton.parent 连骨、
    /// 末端轨迹弧、地面网格与 HUD 在离屏渲染下都能画出来。
    func testMotionSchematic3DRender() throws {
        let parents = [0, 1, 2, 3, 4, 5, 0, 7, 8, 9, 10, 11, 0, 13, 14, 0, 16, 17, 15, 18, 0, 21]
        let joints = parents.enumerated().map { index, parent in
            MotionJointInfo(
                id: index + 1, label: "J\(index + 1)", name: nil, group: nil,
                initPoseDeg: nil, maxSpeedDegPerSec: nil, requiresSuspension: nil,
                mappingStatus: nil, provisionalSoftLimitsDeg: nil,
                skeleton: MotionSkeleton(parent: parent, length: nil)
            )
        }
        // 截自 /api/motion/case?id=SJ-01 的首帧 / 中帧 / 末帧（保留 4 位小数）。
        let framesJSON = """
        [{"t":0.0,"joints":[{"x":-0.06,"y":0.0,"z":0.0},{"x":-0.06,"y":-0.03,"z":0.0},{"x":-0.0609,"y":-0.06,"z":0.0},{"x":-0.0654,"y":-0.2015,"z":0.0495},{"x":-0.07,"y":-0.3462,"z":0.0102},{"x":-0.0709,"y":-0.3762,"z":0.0102},{"x":0.06,"y":0.0,"z":0.0},{"x":0.06,"y":-0.03,"z":0.0},{"x":0.0609,"y":-0.06,"z":0.0},{"x":0.0654,"y":-0.2015,"z":0.0495},{"x":0.07,"y":-0.3462,"z":0.0102},{"x":0.0709,"y":-0.3762,"z":0.0102},{"x":0.15,"y":0.28,"z":0.0},{"x":0.15,"y":0.25,"z":0.0},{"x":0.2013,"y":0.109,"z":0.0},{"x":-0.15,"y":0.28,"z":0.0},{"x":-0.15,"y":0.25,"z":0.0},{"x":-0.2013,"y":0.109,"z":0.0},{"x":0.2509,"y":-0.0271,"z":0.0388},{"x":-0.2509,"y":-0.0271,"z":0.0388},{"x":0.0,"y":0.36,"z":0.0},{"x":0.0,"y":0.4,"z":0.0}],"endEffectors":{"6":{"x":-0.0709,"y":-0.4062,"z":0.0102},"12":{"x":0.0709,"y":-0.4062,"z":0.0102},"19":{"x":0.2608,"y":-0.0543,"z":0.0466},"20":{"x":-0.2608,"y":-0.0543,"z":0.0466},"22":{"x":0.0,"y":0.43,"z":0.0}}},{"t":3.6,"joints":[{"x":-0.06,"y":0.0,"z":0.0},{"x":-0.06,"y":-0.03,"z":0.0},{"x":-0.0609,"y":-0.06,"z":-0.0},{"x":-0.0668,"y":-0.2015,"z":0.0494},{"x":-0.0703,"y":-0.3462,"z":0.0099},{"x":-0.0712,"y":-0.3762,"z":0.0099},{"x":0.06,"y":0.0,"z":0.0},{"x":0.06,"y":-0.03,"z":0.0},{"x":0.0609,"y":-0.06,"z":0.0},{"x":0.0654,"y":-0.2015,"z":0.0495},{"x":0.07,"y":-0.3462,"z":0.0102},{"x":0.0709,"y":-0.3762,"z":0.0102},{"x":0.15,"y":0.28,"z":0.0},{"x":0.15,"y":0.25,"z":0.0},{"x":0.2013,"y":0.109,"z":0.0},{"x":-0.15,"y":0.28,"z":0.0},{"x":-0.15,"y":0.25,"z":0.0},{"x":-0.2013,"y":0.109,"z":0.0},{"x":0.2509,"y":-0.0271,"z":0.0388},{"x":-0.2509,"y":-0.0271,"z":0.0388},{"x":0.0,"y":0.36,"z":0.0},{"x":0.0,"y":0.4,"z":0.0}],"endEffectors":{"6":{"x":-0.0712,"y":-0.4062,"z":0.0099},"12":{"x":0.0709,"y":-0.4062,"z":0.0102},"19":{"x":0.2608,"y":-0.0543,"z":0.0466},"20":{"x":-0.2608,"y":-0.0543,"z":0.0466},"22":{"x":0.0,"y":0.43,"z":0.0}}},{"t":7.2,"joints":[{"x":-0.06,"y":0.0,"z":0.0},{"x":-0.06,"y":-0.03,"z":0.0},{"x":-0.0609,"y":-0.06,"z":0.0},{"x":-0.0654,"y":-0.2015,"z":0.0495},{"x":-0.07,"y":-0.3462,"z":0.0102},{"x":-0.0709,"y":-0.3762,"z":0.0102},{"x":0.06,"y":0.0,"z":0.0},{"x":0.06,"y":-0.03,"z":0.0},{"x":0.0609,"y":-0.06,"z":0.0},{"x":0.0654,"y":-0.2015,"z":0.0495},{"x":0.07,"y":-0.3462,"z":0.0102},{"x":0.0709,"y":-0.3762,"z":0.0102},{"x":0.15,"y":0.28,"z":0.0},{"x":0.15,"y":0.25,"z":0.0},{"x":0.2013,"y":0.109,"z":0.0},{"x":-0.15,"y":0.28,"z":0.0},{"x":-0.15,"y":0.25,"z":0.0},{"x":-0.2013,"y":0.109,"z":0.0},{"x":0.2509,"y":-0.0271,"z":0.0388},{"x":-0.2509,"y":-0.0271,"z":0.0388},{"x":0.0,"y":0.36,"z":0.0},{"x":0.0,"y":0.4,"z":0.0}],"endEffectors":{"6":{"x":-0.0709,"y":-0.4062,"z":0.0102},"12":{"x":0.0709,"y":-0.4062,"z":0.0102},"19":{"x":0.2608,"y":-0.0543,"z":0.0466},"20":{"x":-0.2608,"y":-0.0543,"z":0.0466},"22":{"x":0.0,"y":0.43,"z":0.0}}}]
        """
        let phasesJSON = """
        [{"index":0,"phase":"sweep","label":"动作 1","startSec":0,"reachSec":1.5,"holdEndSec":1.9},{"index":1,"phase":"sweep","label":"动作 2","startSec":1.9,"reachSec":4.9,"holdEndSec":5.3},{"index":2,"phase":"return-to-init","label":"回到初始姿态","startSec":5.3,"reachSec":6.8,"holdEndSec":7.2}]
        """
        let frames = try JSONDecoder().decode([MotionSchematicFrame].self, from: Data(framesJSON.utf8))
        let phases = try JSONDecoder().decode([MotionPhaseStep].self, from: Data(phasesJSON.utf8))
        XCTAssertEqual(frames.count, 3)
        XCTAssertEqual(frames[0].endEffectors?.count, 5)

        // 非零 J21/J22（头部水平/俯仰）与 J1（腿部根关节）：验证头部朝向与足部旋转路径。
        func angleFrame(_ overrides: [Int: Double]) -> [Double] {
            var angles = [Double](repeating: 0, count: 22)
            for (id, value) in overrides { angles[id - 1] = value }
            return angles
        }
        let previewFrames = [
            MotionPreviewFrame(t: 0, anglesDeg: angleFrame([1: -8, 21: 22, 22: 8])),
            MotionPreviewFrame(t: 3.6, anglesDeg: angleFrame([1: 8, 21: 22, 22: 8])),
            MotionPreviewFrame(t: 7.2, anglesDeg: angleFrame([1: 0, 21: 22, 22: 8]))
        ]

        let light = MotionSchematicPlayer(
            frames: frames,
            disabledJointIds: [4],
            previewFrames: previewFrames,
            height: 320,
            caption: "3D 运动预演（3 帧）",
            joints: joints,
            testedJointIds: [1],
            clearanceJointIds: [],
            activeJointIds: [1],
            requiresSuspension: true,
            phases: phases,
            caseId: "SJ-01"
        )
        .environment(\.palette, .light)
        .padding(14)
        .background(Palette.light.bg)
        let lightImage = render(light, width: 760, height: 520)
        save(lightImage, "robanlab-render-motion-3d")
        XCTAssertNotNil(lightImage)

        let dark = MotionSchematicPlayer(
            frames: frames,
            disabledJointIds: [4],
            previewFrames: previewFrames,
            height: 320,
            caption: "3D 运动预演（3 帧）",
            joints: joints,
            testedJointIds: [1],
            clearanceJointIds: [],
            activeJointIds: [1],
            requiresSuspension: true,
            phases: phases,
            caseId: "SJ-01"
        )
        .environment(\.palette, .dark)
        .padding(14)
        .background(Palette.dark.bg)
        let darkImage = render(dark, width: 760, height: 520)
        save(darkImage, "robanlab-render-motion-3d-dark")
        XCTAssertNotNil(darkImage)

        // 多视角快照：检查不同相机角度下的面片朝向、遮挡顺序与关节定位环。
        let samplePose = try XCTUnwrap(MotionSchematicSampler.pose(frames: frames, at: 3.6))
        let cameras: [MotionSchematicCamera] = [
            MotionSchematicCamera(yaw: 0, pitch: 0.08),
            MotionSchematicCamera(yaw: .pi / 2, pitch: 0.08),
            MotionSchematicCamera(yaw: .pi, pitch: 0.24),
            MotionSchematicCamera(yaw: -0.9, pitch: 1.0)
        ]
        let sheet = HStack(spacing: 0) {
            ForEach(cameras.indices, id: \.self) { index in
                Canvas { context, size in
                    let renderer = MotionRobotRenderer(
                        pose: samplePose,
                        frames: frames,
                        angles: nil,
                        activeJointIds: [1],
                        camera: cameras[index],
                        palette: .light,
                        testedJointIds: [1],
                        clearanceJointIds: [6],
                        isolatedJointIds: [4],
                        requiresSuspension: false,
                        simTime: 3.6
                    )
                    renderer.draw(context: &context, size: size)
                }
                .frame(width: 300, height: 340)
                .background(Palette.light.panelAlt)
            }
        }
        .background(Palette.light.panelAlt)
        let sheetImage = render(sheet, width: 1200, height: 340)
        save(sheetImage, "robanlab-render-motion-robot-views")
        XCTAssertNotNil(sheetImage)
    }

}
