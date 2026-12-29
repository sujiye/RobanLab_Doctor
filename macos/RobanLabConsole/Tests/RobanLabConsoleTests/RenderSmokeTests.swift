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
}
