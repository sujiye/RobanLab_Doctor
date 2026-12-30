import XCTest
@testable import RobanLabConsole

final class SyncParityTests: XCTestCase {
    func testSlashAliasesCaseInsensitiveAndLabels() {
        XCTAssertEqual(Intents.command(named: "VISUAL")?.name, "diagnose")
        XCTAssertEqual(Intents.command(named: "/reports")?.name, "report")
        XCTAssertEqual(Intents.command(named: "apply")?.run, "approval")
        XCTAssertEqual(Intents.command(named: "code-repair")?.name, "code")
        XCTAssertEqual(Intents.command(named: "modify")?.name, "code")
        XCTAssertEqual(Intents.infer("/modify").kind, .codeRepair)
        XCTAssertEqual(Intents.infer("/code-repair").kind, .codeRepair)
        XCTAssertEqual(Intents.label(Intent(kind: .navigate, page: "calibration")), "零位标定")
        XCTAssertEqual(Intents.label(Intent(kind: .navigate, page: "diagnosis")), "视觉诊断")
        XCTAssertEqual(Intents.label(Intent(kind: .navigate, page: "safety")), "安全须知")
        XCTAssertEqual(Intents.label(Intent(kind: .workflow, mode: "auto")), "修复 · 安全演练")
        XCTAssertEqual(Intents.label(Intent(kind: .codeRepair)), "代码修改")
        XCTAssertEqual(Intents.slashCommands.first { $0.name == "safety" }?.detail, "查看操作安全须知")
        XCTAssertEqual(Intents.slashCommands.first { $0.name == "kb" }?.detail, "浏览四层知识库与调用热力图")
        XCTAssertEqual(Intents.quickActions.first { $0.id == "selfcheck" }?.detail, "检测关节、BodyHub、相机与电源状态")
    }

    @MainActor
    func testConnectRobotIdUpdateClearsCredentialsAndBumpsGeneration() {
        let app = AppState()
        app.openConnect()
        app.updateConnectHost("192.0.2.10")
        app.connectAck = true
        app.connectPassword = "secret"
        app.connectInstallKey = true
        let before = app.connectGeneration
        app.updateConnectRobotId("R02")
        XCTAssertEqual(app.connectRobotId, "R02")
        XCTAssertGreaterThan(app.connectGeneration, before)
        XCTAssertEqual(app.connectPassword, "")
        XCTAssertFalse(app.connectAck)
        XCTAssertFalse(app.connectInstallKey)
        XCTAssertNil(app.connectHostKeyChallenge)
        // 同值不重复递增/清除
        let same = app.connectGeneration
        app.updateConnectRobotId("R02")
        XCTAssertEqual(app.connectGeneration, same)
    }

    @MainActor
    func testRobotFallbackAliasAllocationAndMerge() {
        let app = AppState()
        var robots: [RobotInfo] = []
        func make(_ host: String, alias: String? = nil, id: String? = nil) -> RobotInfo {
            RobotInfo(alias: alias, id: id, host: host, user: "lemon", port: 22, proxy: nil,
                      connectedAt: 1, sshOk: true, authMode: "key")
        }
        app.upsertRobot(make("192.0.2.10"), in: &robots)
        app.upsertRobot(make("192.0.2.11"), in: &robots)
        app.upsertRobot(make("192.0.2.12"), in: &robots)
        XCTAssertEqual(robots.map { $0.alias ?? "" }, ["robot-1", "robot-2", "robot-3"])
        // 同 host 替换保留旧别名与旧编号
        let old = robots[1]
        app.upsertRobot(make("192.0.2.11", alias: nil, id: nil).with(id: old.id), in: &robots)
        XCTAssertEqual(robots[1].alias, "robot-2")
        XCTAssertEqual(robots.count, 3)
        // 释放 robot-2 后按最小未占用分配
        robots.remove(at: 1)
        XCTAssertEqual(AppState.nextRobotAlias(in: robots), "robot-2")
        // 无 robots 响应时 upsertRobot 使用下一个可用别名
        app.upsertRobot(make("192.0.2.13"), in: &robots)
        XCTAssertEqual(robots.last?.alias, "robot-2")
        XCTAssertEqual(robots.count, 3)
    }

    @MainActor
    func testDiagnosisImageCapIsSix() {
        let app = AppState()
        for i in 0..<6 {
            app.addDiagnosisImages(data: Data([UInt8(i)]), name: "img\(i).png")
        }
        XCTAssertEqual(app.diagnosis.images.count, 6)
        app.toasts.removeAll()
        app.addDiagnosisImages(data: Data([9]), name: "overflow.png")
        XCTAssertEqual(app.diagnosis.images.count, 6, "第 7 张图片必须被拒绝")
        XCTAssertTrue(app.toasts.contains { $0.title == "最多上传 6 张图片" && $0.message == "请先移除已有图片后再添加" })
    }

    @MainActor
    func testMotionExecutingCountsAsRunningRun() {
        let app = AppState()
        app.motion.executing = true
        XCTAssertTrue(app.hasRunningRun)
        app.refreshRuntimeFlags()
        XCTAssertTrue(AppRuntime.hasActiveRun)
        XCTAssertTrue(AppRuntime.motionExecuting)
        app.motion.executing = false
        app.refreshRuntimeFlags()
        XCTAssertFalse(app.hasRunningRun)
        XCTAssertFalse(AppRuntime.hasActiveRun)
        XCTAssertFalse(AppRuntime.motionExecuting)
    }

    func testKnowledgeModelsDecode() throws {
        let catalogJSON = """
        {"ok":true,"K1":{"robotProfiles":[{"profileId":"roban_1_0","robotModel":"Roban 1.0","reviewStatus":"verified_with_lab_unit","os":"Ubuntu 16.04","rosDistro":"kinetic","preferredPython":"python"}],"rosNodesCount":12,"interfaceCount":34},
         "K2":{"experiments":[{"id":"general_check","name":"通用实验前整机只读自检","courseWeeks":["全学期"],"mode":"hardware","summary":"基线检查","relatedPackages":["usb_cam"],"requiredChecks":["ssh"]}]},
         "K3":{"documents":[{"doc":"manual.pdf","title":"用户手册","sourceKind":"official_manual","pages":120,"chunks":400}]},
         "K4":{"casesCount":7}}
        """
        let catalog = try JSONDecoder().decode(KnowledgeCatalog.self, from: Data(catalogJSON.utf8))
        XCTAssertEqual(catalog.K1?.robotProfiles?.first?.profileId, "roban_1_0")
        XCTAssertEqual(catalog.K2?.experiments?.first?.courseWeeks, ["全学期"])
        XCTAssertEqual(catalog.K3?.documents?.first?.pages, 120)
        XCTAssertEqual(catalog.K4?.casesCount, 7)

        let heatJSON = """
        {"ok":true,"generatedAt":"2026-12-30T09:11:33.615Z","axes":{"rows":[{"id":"K1","label":"K1 设备档案与基线","shortLabel":"K1 设备基线"}],"cols":[{"id":"camera","label":"视觉与相机"}]},
         "matrix":[{"rowId":"K1","rowLabel":"K1 设备档案与基线","layer":"K1","colId":"camera","colLabel":"视觉与相机","calls":3,"hits":2,"citations":2,"hitRate":66.7,"intensity":1,"topCitations":[{"targetId":"roban_1_0","targetTitle":"设备档案：Roban 1.0","calls":2,"hits":2,"pages":[3]}]}],
         "topItems":[{"id":"roban_1_0","title":"设备档案：Roban 1.0","layer":"K1","calls":2,"hits":2,"hitRate":100,"pages":[3],"lastUsedAt":"2026-12-30T09:00:00Z"}],
         "recentCitations":[{"ts":"2026-12-30T09:00:00Z","layer":"K1","targetId":"roban_1_0","targetTitle":"设备档案：Roban 1.0","domain":"boot_system","domainLabel":"开机镜像与系统","caller":"api_search","query":"offset"}],
         "totals":{"totalCalls":3,"totalHits":2,"totalCitations":2,"hitRate":66.7,"activeLayers":1,"uniqueTargets":1,"maxCellCalls":3}}
        """
        let heat = try JSONDecoder().decode(KBHeatmap.self, from: Data(heatJSON.utf8))
        XCTAssertEqual(heat.cell(row: "K1", col: "camera")?.calls, 3)
        XCTAssertEqual(heat.cell(row: "K1", col: "camera")?.topCitations?.first?.targetId, "roban_1_0")
        XCTAssertEqual(heat.totals?.maxCellCalls, 3)
        XCTAssertEqual(heat.recentCitations?.first?.domainLabel, "开机镜像与系统")

        let searchJSON = """
        {"ok":true,"query":"下巴相机","domain":"camera","layers":{"K1":[{"layer":"K1","sourceKind":"topics_services","id":"ros-node:/chin_camera","title":"官方节点 /chin_camera","snippet":"发布: /chin_camera/image","score":15}],"K3":[{"layer":"K3","doc":"manual.pdf","title":"用户手册","sourceKind":"official_manual","page":12,"score":9,"snippet":"相机"}]}}
        """
        let result = try JSONDecoder().decode(KBSearchResult.self, from: Data(searchJSON.utf8))
        XCTAssertEqual(result.totalCount, 2)
        XCTAssertEqual(result.flattened().first?.title, "官方节点 /chin_camera")
        XCTAssertEqual(result.flattened().last?.page, 12)
    }

    func testSafetyInfoStopInstructionsDecode() throws {
        let json = #"{"approved":true,"stopInstructions":"1. 优先按下机器人硬件急停，或直接切断机器人电源。\n2. 在客户端点击「立即取消运动」；如在终端发起命令，可在终端按 Ctrl-C 终止前台进程。\n3. 关闭客户端或断开 SSH 不能替代停止，断连不等于停止。\n4. 如已产生运动队列，只能使用现场验证过的停止方式；未验证前不要继续下发新指令。"}"#
        let info = try JSONDecoder().decode(SafetyInfo.self, from: Data(json.utf8))
        XCTAssertEqual(info.approved, true)
        XCTAssertTrue(info.stopInstructions?.contains("立即取消运动") == true)
        XCTAssertEqual(info.stopInstructions?.split(separator: "\n").count, 4)
    }

    func testReviewStatusLabels() {
        XCTAssertEqual(AppState.kbReviewStatusLabel("verified_with_lab_unit"), "实机已核对")
        XCTAssertEqual(AppState.kbReviewStatusLabel("needs_hardware_spot_check"), "待实机复核")
        XCTAssertEqual(AppState.kbReviewStatusLabel("pending_lab_verification"), "待实机复核")
        XCTAssertEqual(AppState.kbReviewStatusLabel("unverified_fallback"), "通用兜底档案")
        XCTAssertEqual(AppState.kbReviewStatusLabel("other"), "已建档")
    }
}

private extension RobotInfo {
    func with(id: String?) -> RobotInfo {
        var copy = self
        copy.id = id
        return copy
    }
}
