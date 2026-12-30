import XCTest
@testable import RobanLabConsole

/// 端到端：启动真实的 client/server.js，验证 Swift 客户端能跑通状态、计划门禁与 demo 运行。
final class APIClientTests: XCTestCase {
    static var process: Process?
    static var baseURL = URL(string: "http://127.0.0.1:8790")!
    static var codeSandboxDir = ""

    override class func setUp() {
        super.setUp()
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // RobanLabConsoleTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // RobanLabConsole
            .deletingLastPathComponent() // macos
            .deletingLastPathComponent() // repo 根
        let serverJS = repo.appendingPathComponent("client/server.js")
        guard FileManager.default.fileExists(atPath: serverJS.path) else {
            return
        }
        let sandbox = NSTemporaryDirectory() + "roban-swift-code-\(ProcessInfo.processInfo.processIdentifier)"
        try? FileManager.default.createDirectory(atPath: sandbox, withIntermediateDirectories: true)
        Self.codeSandboxDir = sandbox
        // 用独立数据目录隔离台账 robots.json / 报告写入，避免测试改动真实实验室台账。
        let dataDir = sandbox + "/data"
        try? FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        let repoReports = repo.appendingPathComponent("reports")
        let sandboxReports = URL(fileURLWithPath: dataDir).appendingPathComponent("reports")
        if FileManager.default.fileExists(atPath: repoReports.path) {
            try? FileManager.default.copyItem(at: repoReports, to: sandboxReports)
        }
        let port = 20000 + Int(ProcessInfo.processInfo.processIdentifier) % 20000
        Self.baseURL = URL(string: "http://127.0.0.1:\(port)")!
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", "client/server.js"]
        process.currentDirectoryURL = repo
        var environment = ProcessInfo.processInfo.environment
        environment["CLIENT_PORT"] = String(port)
        environment["CLIENT_HOST"] = "127.0.0.1"
        environment["ROBAN_CONNECT_CHECK"] = "0"
        environment["ROBAN_DATA_DIR"] = dataDir
        environment["ROBAN_KB_DIR"] = repo.appendingPathComponent("kb").path
        environment["ROBAN_DEFAULT_SSH_PASSWORDS"] = ""
        environment["CLIENT_CODE_LOCAL_ROOTS"] = sandbox
        environment["CLIENT_CODE_NO_REPORT"] = "1"
        environment["ROBAN_MODEL_API_KEY"] = ""
        environment["DEEPSEEK_API_KEY"] = ""
        environment["ANTHROPIC_AUTH_TOKEN"] = ""
        environment["ANTHROPIC_API_KEY"] = ""
        environment["api_key"] = ""
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try? process.run()
        Self.process = process

        let deadline = Date().addingTimeInterval(15)
        var ready = false
        while Date() < deadline {
            if ping() {
                ready = true
                break
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTAssertTrue(ready, "本地 client/server.js 未在 15 秒内就绪")
    }

    override class func tearDown() {
        Self.process?.terminate()
        Self.process = nil
        if !Self.codeSandboxDir.isEmpty {
            try? FileManager.default.removeItem(atPath: Self.codeSandboxDir)
        }
        super.tearDown()
    }

    private static func ping() -> Bool {
        var ok = false
        let semaphore = DispatchSemaphore(value: 0)
        var request = URLRequest(url: baseURL.appendingPathComponent("api/status"))
        request.timeoutInterval = 2
        URLSession.shared.dataTask(with: request) { _, response, _ in
            ok = (response as? HTTPURLResponse)?.statusCode == 200
            semaphore.signal()
        }.resume()
        _ = semaphore.wait(timeout: .now() + 3)
        return ok
    }

    private func makeAPI() -> APIClient {
        APIClient(baseURL: Self.baseURL)
    }

    func testStatusAndAttention() async throws {
        let api = makeAPI()
        let status: StatusInfo = try await api.get("/api/status")
        XCTAssertEqual(status.ok, true)
        XCTAssertEqual(status.safety?.ok, true)

        let attention: AttentionInfo = try await api.get("/api/attention")
        XCTAssertEqual(attention.ok, true)
        XCTAssertFalse((attention.markdown ?? "").isEmpty)
        XCTAssertEqual(attention.sha256?.count, 64)
    }

    func testKbAndReports() async throws {
        let api = makeAPI()
        let kb: KBPayload = try await api.get("/api/kb")
        XCTAssertGreaterThanOrEqual(kb.cases.count, 5)
        XCTAssertFalse(kb.cases.contains { ($0.title ?? "").range(of: #"\b(?:\d{1,3}\.){3}\d{1,3}\b"#, options: .regularExpression) != nil })

        let reports: ReportsPayload = try await api.get("/api/reports")
        XCTAssertFalse(reports.reports.isEmpty)
        if let first = reports.reports.first {
            let content: ReportContent = try await api.get(
                "/api/report",
                query: [URLQueryItem(name: "id", value: first.id)]
            )
            XCTAssertFalse((content.markdown ?? "").isEmpty)
        }
    }

    func testKnowledgeCatalogHeatmapSearch() async throws {
        let api = makeAPI()
        let catalog: KnowledgeCatalog = try await api.get("/api/knowledge/catalog")
        XCTAssertFalse((catalog.K1?.robotProfiles ?? []).isEmpty, "K1 设备档案应非空")
        XCTAssertFalse((catalog.K2?.experiments ?? []).isEmpty, "K2 课程实验应非空")
        XCTAssertFalse((catalog.K3?.documents ?? []).isEmpty, "K3 文档目录应非空")
        XCTAssertGreaterThan(catalog.K1?.rosNodesCount ?? 0, 0)
        XCTAssertNotNil(catalog.K4?.casesCount)

        let heat: KBHeatmap = try await api.get(
            "/api/knowledge/heatmap",
            query: [URLQueryItem(name: "limit", value: "80")]
        )
        XCTAssertEqual(heat.axes?.rows?.count, 4)
        XCTAssertEqual(heat.axes?.cols?.count, 9)
        XCTAssertNotNil(heat.totals?.totalCalls)
        XCTAssertNotNil(heat.totals?.maxCellCalls)
        let heat7: KBHeatmap = try await api.get(
            "/api/knowledge/heatmap",
            query: [URLQueryItem(name: "limit", value: "80"), URLQueryItem(name: "days", value: "7")]
        )
        XCTAssertNotNil(heat7.totals?.totalCalls)

        let result: KBSearchResult = try await api.get(
            "/api/knowledge/search",
            query: [
                URLQueryItem(name: "q", value: "下巴相机"),
                URLQueryItem(name: "limit", value: "8"),
                URLQueryItem(name: "recordTelemetry", value: "0")
            ]
        )
        XCTAssertEqual(result.query, "下巴相机")
        XCTAssertFalse((result.layers?["K1"] ?? []).isEmpty, "跨层检索应命中 K1 设备档案/话题")
        XCTAssertFalse(result.flattened().isEmpty)
        XCTAssertEqual(result.totalCount, (result.layers ?? [:]).values.reduce(0) { $0 + $1.count })

        let docResult: KBSearchResult = try await api.get(
            "/api/knowledge/search",
            query: [
                URLQueryItem(name: "q", value: "相机"),
                URLQueryItem(name: "layers", value: "K3"),
                URLQueryItem(name: "limit", value: "3"),
                URLQueryItem(name: "recordTelemetry", value: "0")
            ]
        )
        XCTAssertNotNil(docResult.layers?["K3"])
        // 服务端始终返回 K1–K4 四个键；未请求的层为空数组。
        XCTAssertTrue((docResult.layers?["K1"] ?? []).isEmpty)
        XCTAssertTrue((docResult.layers?["K2"] ?? []).isEmpty)

        do {
            let _: KBSearchResult = try await api.get(
                "/api/knowledge/search",
                query: [URLQueryItem(name: "q", value: "x"), URLQueryItem(name: "layers", value: "K9")]
            )
            XCTFail("非法 layers 应返回 400")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 400)
        }
    }

    func testPlanGateRejectsWithoutPlan() async throws {
        let api = makeAPI()
        let created: ServerSessionPayload = try await api.post(
            "/api/sessions",
            body: CreateSessionBody(title: "swift-plan-gate")
        )
        let sessionId = try XCTUnwrap(created.session?.id)
        _ = try await api.post(
            "/api/connect",
            body: ConnectBody(sessionId: sessionId, host: "192.0.2.10", user: "lemon", port: 22, proxy: nil)
        ) as ServerSessionPayload

        do {
            _ = try await api.post(
                "/api/runs",
                body: RunBody(
                    sessionId: sessionId,
                    action: "workflow",
                    mode: "auto",
                    approval: ApprovalBody(checked: true, confirmRepair: true)
                )
            ) as RunStartResponse
            XCTFail("确认执行在没有计划时应当被拒绝")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 428)
            XCTAssertEqual(error.code, "PLAN_REQUIRED")
        }

        do {
            _ = try await api.post(
                "/api/runs",
                body: RunBody(sessionId: sessionId, action: "joint-identify", params: RunParams(phase: "baseline"))
            ) as RunStartResponse
            XCTFail("控制读缺少 controlApproved 时应当被拒绝")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 428)
            XCTAssertEqual(error.code, "CONTROL_APPROVAL_REQUIRED")
        }
    }

    func testDemoRunStreamsToCompletion() async throws {
        let api = makeAPI()
        let created: ServerSessionPayload = try await api.post(
            "/api/sessions",
            body: CreateSessionBody(title: "swift-demo")
        )
        let sessionId = try XCTUnwrap(created.session?.id)
        let demo: RunStartResponse = try await api.post(
            "/api/runs",
            body: RunBody(sessionId: sessionId, action: "demo", scenario: "camera")
        )
        XCTAssertEqual(demo.demo, true)

        var result: RunData?
        var sawRules = false
        var sawPhase = false
        var ended = false
        for try await event in api.runEvents(runID: demo.runId) {
            if event.type == "rules" { sawRules = true }
            if event.type == "phase" { sawPhase = true }
            if event.type == "result" { result = event.data }
            if event.type == "run-end" {
                ended = true
                XCTAssertEqual(event.ok, true)
                break
            }
        }
        XCTAssertTrue(sawRules)
        XCTAssertTrue(sawPhase)
        XCTAssertTrue(ended)
        XCTAssertEqual(result?.demo, true)
        XCTAssertGreaterThanOrEqual(result?.checks?.count ?? 0, 20)
        XCTAssertFalse((result?.plans ?? []).isEmpty)
    }

    /// 事件流缺少 run-end 时，客户端用 GET /api/runs/{id} 核对终态并合成 run-end。
    func testReconcileRunEndReadsTerminalStatus() async throws {
        let api = makeAPI()
        let created: ServerSessionPayload = try await api.post(
            "/api/sessions",
            body: CreateSessionBody(title: "swift-reconcile")
        )
        let sessionId = try XCTUnwrap(created.session?.id)
        let demo: RunStartResponse = try await api.post(
            "/api/runs",
            body: RunBody(sessionId: sessionId, action: "demo", scenario: "camera")
        )
        var sawEnd = false
        for try await event in api.runEvents(runID: demo.runId) where event.type == "run-end" {
            sawEnd = true
            break
        }
        XCTAssertTrue(sawEnd)
        let end = await api.reconcileRunEnd(runID: demo.runId)
        XCTAssertEqual(end?.type, "run-end")
        XCTAssertEqual(end?.ok, true)
        let missing = await api.reconcileRunEnd(runID: "not-a-real-run")
        XCTAssertNil(missing)
    }

    func testModelConfigValidation() async throws {
        let api = makeAPI()
        do {
            _ = try await api.post(
                "/api/model/config",
                body: ModelConfigBody(baseUrl: "http://example.com", model: "x", apiKey: "k")
            ) as ModelStatusPayload
            XCTFail("非 localhost 的 http 端点应被拒绝")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 400)
        }
    }

    /// 学生的代码受控修复链路：preview（只读 Diff）→ apply（confirm + planId）→ backups → rollback。
    func testCodeRepairPreviewApplyRollback() async throws {
        let api = makeAPI()
        let scriptPath = Self.codeSandboxDir + "/student_cam.py"
        let original = "import json\nCAM_TOPIC = \"/chin_cam/image\"\ndef get_topic():\n    return CAM_TOPIC\n"
        try original.write(toFile: scriptPath, atomically: true, encoding: .utf8)

        let created: ServerSessionPayload = try await api.post(
            "/api/sessions",
            body: CreateSessionBody(title: "swift-code")
        )
        let sessionId = try XCTUnwrap(created.session?.id)
        // 会话存在性校验接口（客户端在服务端重启/过期后据此重建会话）。
        let fetched: ServerSessionPayload = try await api.get("/api/sessions/\(sessionId)")
        XCTAssertEqual(fetched.session?.id, sessionId)
        do {
            let _: ServerSessionPayload = try await api.get("/api/sessions/not-a-real-session")
            XCTFail("不存在的会话应返回 404")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
        }
        let edits = [CodeEdit(
            oldText: "CAM_TOPIC = \"/chin_cam/image\"",
            newText: "CAM_TOPIC = \"/chin_camera/image\"",
            replaceAll: nil
        )]

        let preview: CodePreviewResponse = try await api.post("/api/code/preview", body: CodePreviewBody(
            sessionId: sessionId,
            targetPath: scriptPath,
            mode: "local",
            edits: edits,
            reason: "修正下巴相机话题名"
        ))
        XCTAssertEqual(preview.preview?.status, "ready")
        XCTAssertEqual(preview.preview?.canApply, true)
        XCTAssertTrue((preview.preview?.diff?.unified ?? "").contains("+CAM_TOPIC = \"/chin_camera/image\""))
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), original, "预览不得写文件")

        let planId = try XCTUnwrap(preview.planId)
        let apply: CodeApplyResponse = try await api.post("/api/code/apply", body: CodeApplyBody(
            sessionId: sessionId,
            planId: planId,
            expectedBaseHash: preview.preview?.baseHash,
            confirm: true,
            autoRollbackOnVerifyFail: nil
        ))
        XCTAssertEqual(apply.apply?.verificationStatus, "static_verified")
        XCTAssertEqual(apply.apply?.delta?.afterBlockingCount, 0)
        XCTAssertTrue(try String(contentsOfFile: scriptPath, encoding: .utf8).contains("/chin_camera/image"))

        // 两次提交同一 planId 必须被拒绝（一次性消费）。
        do {
            _ = try await api.post("/api/code/apply", body: CodeApplyBody(
                sessionId: sessionId,
                planId: planId,
                expectedBaseHash: preview.preview?.baseHash,
                confirm: true,
                autoRollbackOnVerifyFail: nil
            )) as CodeApplyResponse
            XCTFail("已消费的 planId 不应再次生效")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 428)
            XCTAssertEqual(error.code, "PLAN_REQUIRED")
        }

        let backups: CodeBackupsResponse = try await api.get("/api/code/backups", query: [
            URLQueryItem(name: "sessionId", value: sessionId),
            URLQueryItem(name: "targetPath", value: scriptPath)
        ])
        XCTAssertEqual(backups.backups?.count, 1)
        let backupPath = try XCTUnwrap(backups.backups?.first?.backupPath)

        let rollback: CodeRollbackResponse = try await api.post("/api/code/rollback", body: CodeRollbackBody(
            sessionId: sessionId,
            targetPath: scriptPath,
            backupPath: backupPath,
            mode: "local",
            confirm: true
        ))
        XCTAssertEqual(rollback.rollback?.status, "rolled_back")
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), original)
    }

    /// Swift 端完整状态机：模型动作卡 → 预览 → 确认写入 → 备份 → 确认回滚。
    @MainActor
    func testCodeRepairStateFlow() async throws {
        let scriptPath = Self.codeSandboxDir + "/state_flow.py"
        let original = "import json\nTOPIC = \"/chin_cam/image\"\ndef run():\n    return TOPIC\n"
        try original.write(toFile: scriptPath, atomically: true, encoding: .utf8)

        let app = AppState()
        app.api.updateBaseURL(Self.baseURL)
        let proposal = ProposalInfo(
            action: "code_repair",
            label: "学生代码受控修复",
            button: "预览代码补丁",
            safe: false,
            reason: "修正下巴相机话题名",
            description: nil,
            targetPath: scriptPath,
            edits: [CodeEdit(
                oldText: "TOPIC = \"/chin_cam/image\"",
                newText: "TOPIC = \"/chin_camera/image\"",
                replaceAll: nil
            )]
        )

        await app.openCodeRepair(proposal)
        XCTAssertEqual(app.sheet, .codeRepair)
        XCTAssertFalse(app.codeRepair.busy)
        XCTAssertNil(app.codeRepair.error)
        XCTAssertEqual(app.codeRepair.preview?.canApply, true)
        XCTAssertEqual(app.codeRepair.preview?.mode, "local")
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), original, "打开预览不得写文件")

        await app.applyCodeRepair()
        XCTAssertNil(app.codeRepair.error)
        XCTAssertEqual(app.codeRepair.apply?.verificationStatus, "static_verified")
        XCTAssertTrue(try String(contentsOfFile: scriptPath, encoding: .utf8).contains("/chin_camera/image"))
        XCTAssertEqual(app.codeRepair.backups.count, 1)

        let backup = try XCTUnwrap(app.codeRepair.backups.first)
        app.requestCodeRollback(backup)
        XCTAssertNotNil(app.codeRepair.pendingRollback)
        await app.confirmCodeRollback()
        XCTAssertNil(app.codeRepair.error)
        XCTAssertEqual(app.codeRepair.rollback?.status, "rolled_back")
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), original)
        XCTAssertNil(app.codeRepair.pendingRollback)
    }

    /// 代码只读检查与自然语言受控修改相关的服务端门禁：
    /// /api/code/inspect 返回动作帧静态安全分析；引入动作帧阻断的补丁预览必须被 blocked_motion_limit 拦截。
    @MainActor
    func testCodeInspectActionAnalysisAndBlockedPreview() async throws {
        let normalFrames = """
        ([0,0,0,0,0,0,0,0,0,0,0,0,0,-61,-18,0,61,18,0,0,0,0],1000,0)
        """
        let overFrames = """
        ([0,0,0,0,0,0,0,0,0,0,0,0,7,-49,-24,7,49,24,0,0,-90,0],400,200)
        """
        let script = """
        #!/usr/bin/env python
        # coding=utf-8

        def main():
            shake_head_frames = [
                \(normalFrames),
                ([0,0,0,0,0,0,0,0,0,0,0,0,0,-49,-24,0,49,24,0,0,0,0],400,200),
                ([0,0,0,0,0,0,0,0,0,0,0,0,0,-49,-24,0,49,24,0,0,0,0],600,300)
            ]
            client_action.action(shake_head_frames)
        """
        let scriptPath = Self.codeSandboxDir + "/action_frames.py"
        try script.write(toFile: scriptPath, atomically: true, encoding: .utf8)

        let app = AppState()
        app.api.updateBaseURL(Self.baseURL)
        app.openCodeRepairProactive()
        XCTAssertEqual(app.sheet, .codeRepair)
        app.setCodeRepairTarget(scriptPath)
        app.setCodeRepairMode("local")
        await app.inspectCodeTarget()
        XCTAssertNil(app.codeRepair.error)
        XCTAssertEqual(app.codeRepair.inspectResult?.mode, "local")
        XCTAssertNotEqual(app.codeRepair.inspectResult?.summary?.status, "FAIL")
        XCTAssertEqual(app.codeRepair.actionAnalysis?.hasActionCalls, true)
        XCTAssertEqual(app.codeRepair.actionAnalysis?.totalCalls, 1)
        XCTAssertEqual(app.codeRepair.actionAnalysis?.totalFrames, 3)
        XCTAssertEqual(app.codeRepair.actionAnalysis?.blockingCount, 0)
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), script, "只读检查不得写文件")

        // 模型提议的补丁引入越界动作帧：预览必须被动作帧安全门禁拦截，且不写文件。
        let proposal = ProposalInfo(
            action: "code_repair",
            label: "学生代码受控修复",
            button: "预览代码补丁",
            safe: false,
            reason: "加入过度摇头动作",
            description: nil,
            targetPath: scriptPath,
            edits: [CodeEdit(
                oldText: normalFrames.trimmingCharacters(in: .whitespacesAndNewlines),
                newText: overFrames.trimmingCharacters(in: .whitespacesAndNewlines),
                replaceAll: nil
            )],
            mode: "local",
            taskMode: "repair"
        )
        await app.openCodeRepair(proposal)
        XCTAssertEqual(app.codeRepair.requestedMode, "local")
        XCTAssertNil(app.codeRepair.error)
        XCTAssertEqual(app.codeRepair.preview?.status, "blocked_motion_limit")
        XCTAssertEqual(app.codeRepair.preview?.canApply, false)
        XCTAssertEqual(app.codeRepair.preview?.newActionBlocking?.first?.ruleId, "ACTION-JOINT-LIMIT")
        XCTAssertGreaterThan(app.codeRepair.actionAnalysis?.blockingCount ?? 0, 0)
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), script, "预览被拦截后不得写文件")

        // 未通过预检的预览在客户端即拒绝写入，不会落盘。
        await app.applyCodeRepair()
        XCTAssertEqual(app.codeRepair.error, "当前补丁未通过预检，服务端会拒绝写入。")
        XCTAssertEqual(try String(contentsOfFile: scriptPath, encoding: .utf8), script, "被拦截的补丁不得写文件")

        // 按需求修改模式缺少需求时应在本地拦截，不发请求。
        app.setCodeRepairTaskMode("modify")
        app.setCodeRepairInstruction("")
        await app.generateCodeFix()
        XCTAssertEqual(app.codeRepair.error, "按需求修改模式下请填写具体修改需求。")
        XCTAssertFalse(app.codeRepair.busy)
    }

    /// 标准运动测试端到端：目录 → 用例预演 → 自然语言故障解析 → 确认隔离 → 降级队列 → 预演 → 审批门禁 → 仿真执行 → 人工观察 → 历史记录 → 无活动时取消报错。
    func testMotionRegistryParsePlanExecuteObserve() async throws {
        let api = makeAPI()
        let registry: MotionRegistry = try await api.get("/api/motion/registry")
        XCTAssertEqual(registry.allJoints.count, 22)
        XCTAssertEqual(registry.allCases.count, 37)
        XCTAssertEqual(registry.allSuspensionKeys.count, 7)
        XCTAssertFalse((registry.symptomCatalog ?? []).isEmpty)

        let casePreview: MotionPrepared = try await api.get(
            "/api/motion/case",
            query: [URLQueryItem(name: "id", value: "CP-LEGS-ROLL-YAW-SUSPENDED")]
        )
        XCTAssertEqual(casePreview.testCase?.testId, "CP-LEGS-ROLL-YAW-SUSPENDED")
        XCTAssertEqual(casePreview.requiredApprovals?.suspensionRequired, true)
        XCTAssertFalse(casePreview.stopText.isEmpty)
        XCTAssertFalse((casePreview.schematicFrames ?? []).isEmpty)
        XCTAssertFalse((casePreview.plan?.samples ?? []).isEmpty)
        XCTAssertFalse((casePreview.phaseTimeline ?? []).isEmpty)
        XCTAssertEqual((casePreview.schematicFrames ?? []).first?.joints?.count, 22)

        let created: ServerSessionPayload = try await api.post(
            "/api/sessions",
            body: CreateSessionBody(title: "swift-motion")
        )
        let sessionId = try XCTUnwrap(created.session?.id)

        let draft: MotionFaultDraft = try await api.post(
            "/api/motion/parse-faults",
            body: MotionParseFaultsBody(
                sessionId: sessionId,
                text: "右胳膊平举抬不起来，左膝盖弯不了",
                supportMode: "ground_then_suspended",
                llmMode: "off"
            )
        )
        XCTAssertEqual(draft.ok, true)
        XCTAssertEqual(draft.status, "pending_confirmation")
        XCTAssertEqual(draft.resolvedJointIds, [4, 14])
        XCTAssertEqual(draft.mergedDisabledJointIds, [4, 14])
        XCTAssertEqual(draft.needsClarification, false)
        let draftId = try XCTUnwrap(draft.draftId)
        XCTAssertFalse((draft.matches ?? []).isEmpty)

        let confirmation: MotionConfirmation = try await api.post(
            "/api/motion/confirm-faults",
            body: MotionConfirmFaultsBody(
                sessionId: sessionId,
                confirmedJointIds: draft.mergedDisabledJointIds ?? [4, 14],
                clarificationResolved: true,
                saveToFleet: false,
                draftId: draftId,
                clearJointIds: nil
            )
        )
        XCTAssertEqual(confirmation.status, "confirmed")
        XCTAssertEqual(confirmation.effectiveDisabledJointIds, [4, 14])
        XCTAssertEqual(confirmation.savedToFleet, false)
        let faultConfirmationId = try XCTUnwrap(confirmation.faultConfirmationId)
        XCTAssertFalse(faultConfirmationId.isEmpty)

        let plan: MotionPlanSuiteResponse = try await api.post(
            "/api/motion/plan-suite",
            body: MotionPlanSuiteBody(
                sessionId: sessionId,
                disabledJointIds: [4, 14],
                supportMode: "ground_then_suspended",
                includeHead: true,
                includeArms: true,
                includeLegs: true
            )
        )
        XCTAssertEqual(plan.status, "confirmed")
        XCTAssertEqual(plan.disabledJointIds, [4, 14])
        XCTAssertFalse(plan.allSteps.isEmpty)
        XCTAssertTrue(plan.allSteps.allSatisfy { ($0.testId ?? "").isEmpty == false })
        XCTAssertTrue(plan.allSteps.allSatisfy { ($0.recommendedParams?.scale ?? 1) > 0 })
        XCTAssertNotNil(plan.decisionTree)

        let prepared: MotionPrepared = try await api.postMotion(
            "/api/motion/prepare",
            body: MotionPrepareBody(
                sessionId: sessionId,
                testId: "CP-LEGS-ROLL-YAW-SUSPENDED",
                mode: "simulate",
                disabledJointIds: [4, 14],
                params: nil
            )
        )
        XCTAssertEqual(prepared.mode, "simulate")
        let planId = try XCTUnwrap(prepared.motionPlanId)
        let trajectoryHash = try XCTUnwrap(prepared.trajectoryHash)
        XCTAssertFalse(planId.isEmpty)
        XCTAssertFalse(trajectoryHash.isEmpty)
        XCTAssertEqual(prepared.requiredApprovals?.suspensionRequired, true)

        func executeBody(checklist: [String: Bool]) -> MotionExecuteBody {
            MotionExecuteBody(
                sessionId: sessionId,
                motionPlanId: planId,
                mode: "simulate",
                testId: "CP-LEGS-ROLL-YAW-SUSPENDED",
                trajectoryHash: trajectoryHash,
                confirm: true,
                motionApproved: true,
                previewConfirmed: true,
                operatorPresent: true,
                workspaceClear: true,
                supportConfirmed: true,
                commissioningApproved: false,
                stopPlan: "现场按下急停并断开动力",
                suspensionChecklist: checklist,
                debug: false,
                disabledJointIds: [4, 14]
            )
        }

        // CP-LEGS-ROLL-YAW-SUSPENDED 需要悬吊：缺少安全检查清单时服务端必须拒绝，且不消耗计划。
        do {
            _ = try await api.postMotion("/api/motion/execute", body: executeBody(checklist: [:])) as MotionExecutionRecord
            XCTFail("缺少悬吊安全检查清单时应被拒绝")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 428)
            XCTAssertEqual(error.code, "SUSPENSION_REQUIRED")
        }

        let fullChecklist = Dictionary(uniqueKeysWithValues: MotionTestOptions.suspensionKeys.map { ($0, true) })
        let record: MotionExecutionRecord = try await api.postMotion(
            "/api/motion/execute",
            body: executeBody(checklist: fullChecklist)
        )
        XCTAssertEqual(record.ok, true)
        let executionId = try XCTUnwrap(record.executionId)
        XCTAssertEqual(record.testId, "CP-LEGS-ROLL-YAW-SUSPENDED")
        XCTAssertEqual(record.mode, "simulate")
        XCTAssertEqual(record.effectiveVerdict, "inconclusive")
        XCTAssertEqual(record.effectiveTriage, "insufficient_evidence")
        XCTAssertEqual(record.result?.stoppedSafely, true)
        XCTAssertEqual(record.effectiveSoftwareStatus, "ok")
        XCTAssertEqual(record.effectiveJoints.count, 6)
        XCTAssertEqual(record.effectiveJoints.first?.withinThresholds, true)

        // 人工观察补录：全部确认一致后结论转为通过（学生软件层面）。
        let updated: MotionExecutionRecord = try await api.post(
            "/api/motion/observe",
            body: MotionObserveBody(
                sessionId: sessionId,
                executionId: executionId,
                observation: MotionObservation(
                    physicalMotionMatchesPreview: true,
                    directionCorrect: true,
                    visiblePoseOffset: false,
                    unusualNoiseOrSlip: false,
                    inabilityToHold: false,
                    notes: "运动平稳，无异响"
                )
            )
        )
        XCTAssertEqual(updated.effectiveVerdict, "pass")
        XCTAssertEqual(updated.effectiveTriage, "student_software")
        XCTAssertEqual(updated.effectiveObservation?.physicalMotionMatchesPreview, true)
        XCTAssertEqual(updated.effectiveObservation?.notes, "运动平稳，无异响")

        let executions: MotionExecutionsResponse = try await api.get(
            "/api/motion/executions",
            query: [URLQueryItem(name: "sessionId", value: sessionId)]
        )
        XCTAssertTrue((executions.executions ?? []).contains { $0.executionId == executionId })
        XCTAssertNotNil(executions.persistedExecutions)

        // 无活动运动时取消返回 409 NO_ACTIVE_MOTION。
        do {
            let _: MotionCancelResponse = try await api.post(
                "/api/motion/cancel",
                body: MotionCancelBody(sessionId: sessionId, motionPlanId: planId)
            )
            XCTFail("没有活动运动时取消应返回 409")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 409)
            XCTAssertEqual(error.code, "NO_ACTIVE_MOTION")
        }
    }

    /// 实验室台账：登记 / 重复校验 / 编辑 / 导出 MD+CSV / 验收报告 / 多机对比 / 删除。
    func testFleetLedgerCrudExportsReportCompareDelete() async throws {
        let api = makeAPI()
        let idA = "swift-fleet-a"
        let idB = "swift-fleet-b"

        let savedA: FleetSaveResponse = try await api.post(
            "/api/fleet/robot",
            body: FleetRobotBody(
                id: idA,
                host: "127.0.0.1",
                name: "Swift A",
                user: "lemon",
                port: 1,
                proxy: nil,
                model: "Roban 2.0",
                disabledJointIds: [14, 4],
                notes: "初始登记",
                createOnly: true
            )
        )
        XCTAssertEqual(savedA.ok, true)
        XCTAssertEqual(savedA.robot?.id, idA)
        XCTAssertEqual(savedA.robot?.disabledJointIds, [4, 14])
        XCTAssertEqual(savedA.robot?.host, "127.0.0.1")
        XCTAssertEqual(savedA.robot?.port, 1)
        XCTAssertTrue((savedA.fleet?.robots ?? []).contains { $0.id == idA })

        // 重复编号/地址：createOnly 必须拒绝，不能静默覆盖。
        do {
            let _: FleetSaveResponse = try await api.post(
                "/api/fleet/robot",
                body: FleetRobotBody(id: idA, host: "127.0.0.9", createOnly: true)
            )
            XCTFail("重复编号登记应返回 409")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 409)
        }

        let savedB: FleetSaveResponse = try await api.post(
            "/api/fleet/robot",
            body: FleetRobotBody(
                id: idB,
                host: "127.0.0.2",
                name: "Swift B",
                user: "lemon",
                port: 1,
                model: "Roban 2.0",
                disabledJointIds: [],
                createOnly: true
            )
        )
        XCTAssertEqual(savedB.robot?.id, idB)
        XCTAssertEqual(savedB.robot?.disabledJointIds, [])

        // 编辑：地址、机型、隔离关节（显式 [] 表示清空）、备注整体替换。
        let edited: FleetSaveResponse = try await api.post(
            "/api/fleet/robot",
            body: FleetRobotBody(
                id: idA,
                host: "127.0.0.3",
                name: "Swift A2",
                user: "lemon",
                port: 1,
                proxy: "",
                model: "Roban 2.1",
                disabledJointIds: [7],
                notes: "已编辑"
            )
        )
        XCTAssertEqual(edited.robot?.host, "127.0.0.3")
        XCTAssertEqual(edited.robot?.name, "Swift A2")
        XCTAssertEqual(edited.robot?.model, "Roban 2.1")
        XCTAssertEqual(edited.robot?.disabledJointIds, [7])
        XCTAssertEqual(edited.robot?.notes, "已编辑")
        XCTAssertNil(edited.robot?.proxy)

        let fleet: FleetPayload = try await api.get("/api/fleet")
        XCTAssertTrue((fleet.robots ?? []).contains { $0.id == idA && $0.host == "127.0.0.3" })
        XCTAssertTrue((fleet.robots ?? []).contains { $0.id == idB })
        XCTAssertGreaterThanOrEqual(fleet.summary?.total ?? 0, 2)
        XCTAssertGreaterThanOrEqual(fleet.summary?.withDisabledJoints ?? 0, 1)

        // 导出 Markdown 与 CSV（CSV 原始字节保留 UTF-8 BOM）。
        let md: FleetExportMDResponse = try await api.get(
            "/api/fleet/export",
            query: [URLQueryItem(name: "format", value: "md")]
        )
        XCTAssertEqual(md.ok, true)
        XCTAssertTrue((md.markdown ?? "").contains(idA))
        let csvData = try await api.getRaw(
            "/api/fleet/export",
            query: [URLQueryItem(name: "format", value: "csv")]
        )
        XCTAssertGreaterThan(csvData.count, 3)
        XCTAssertEqual(Array(csvData.prefix(3)), [0xEF, 0xBB, 0xBF])
        let csvText = String(decoding: csvData, as: UTF8.self)
        XCTAssertTrue(csvText.contains(idA))
        XCTAssertTrue(csvText.contains("127.0.0.3"))

        // 单机综合验收报告：离线台账也能生成并再次读取。
        let generated: FleetReport = try await api.postFleet(
            "/api/fleet/report",
            body: FleetReportBody(robotId: idA)
        )
        XCTAssertEqual(generated.ok, true)
        XCTAssertEqual(generated.robotId, idA)
        XCTAssertFalse((generated.reportPath ?? "").isEmpty)
        XCTAssertTrue((generated.reportPath ?? "").contains("reports/fleet/"))
        XCTAssertFalse((generated.markdown ?? "").isEmpty)
        XCTAssertFalse((generated.overallStatus ?? "").isEmpty)
        let loaded: FleetReport = try await api.get(
            "/api/fleet/report",
            query: [URLQueryItem(name: "robotId", value: idA)]
        )
        XCTAssertFalse((loaded.markdown ?? "").isEmpty)
        XCTAssertEqual(loaded.robotId, idA)

        // 已登记但尚未生成报告的设备返回 REPORT_NOT_FOUND；未登记设备返回 ROBOT_NOT_FOUND。
        do {
            let _: FleetReport = try await api.get(
                "/api/fleet/report",
                query: [URLQueryItem(name: "robotId", value: idB)]
            )
            XCTFail("尚未生成报告的设备应返回 404")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
            XCTAssertEqual(error.code, "REPORT_NOT_FOUND")
        }
        do {
            let _: FleetReport = try await api.get(
                "/api/fleet/report",
                query: [URLQueryItem(name: "robotId", value: "not-registered-robot")]
            )
            XCTFail("不存在的机器人报告应返回 404")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
            XCTAssertEqual(error.code, "ROBOT_NOT_FOUND")
        }

        // 多机对比参数校验：少于 2 台应拒绝。
        do {
            let _: FleetCompareResult = try await api.postFleet(
                "/api/fleet/compare",
                body: FleetCompareBody(robotIds: [idA], password: nil)
            )
            XCTFail("少于 2 台设备的对比应返回 400")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 400)
        }

        // 两台离线设备：只读对比返回在线状态与对比报告，不允许单机修复候选。
        let compare: FleetCompareResult = try await api.postFleet(
            "/api/fleet/compare",
            body: FleetCompareBody(robotIds: [idA, idB], password: nil)
        )
        XCTAssertEqual(compare.ok, true)
        XCTAssertEqual(compare.robots?.count, 2)
        XCTAssertTrue((compare.robots ?? []).allSatisfy { $0.online == false })
        XCTAssertFalse((compare.comparisonId ?? "").isEmpty)
        XCTAssertFalse((compare.reason ?? "").isEmpty)
        XCTAssertNil(compare.candidate)
        XCTAssertNil(compare.planId)
        XCTAssertTrue((compare.reportPath ?? "").contains("reports/fleet/compare-"))

        // 删除并验证列表/详情同步消失；再次删除返回 404。
        let removed: FleetDeleteResponse = try await api.delete(
            "/api/fleet/robot",
            query: [URLQueryItem(name: "id", value: idB)]
        )
        XCTAssertEqual(removed.removedId, idB)
        XCTAssertFalse((removed.fleet?.robots ?? []).contains { $0.id == idB })
        do {
            let _: FleetDeleteResponse = try await api.delete(
                "/api/fleet/robot",
                query: [URLQueryItem(name: "id", value: idB)]
            )
            XCTFail("删除不存在的台账设备应返回 404")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
        }
    }

    /// Swift AppState 运动测试完整状态机：目录 → 解析 → 确认隔离（自动刷新队列）→ 预演 → 本地审批拦截 → 执行 → 观察 → 历史。
    @MainActor
    func testMotionAppStateFlow() async throws {
        let app = AppState()
        app.api.updateBaseURL(Self.baseURL)
        app.createSession()

        await app.loadMotion(force: true)
        XCTAssertNotNil(app.motion.registry)
        XCTAssertNil(app.motion.error)
        XCTAssertEqual(app.motion.selectedCaseId, "CP-ARMS-FULL")
        XCTAssertNotNil(app.motion.casePreview)
        XCTAssertFalse(app.motion.caseLoading)
        XCTAssertNil(app.motion.caseError)

        app.motion.faultText = "右胳膊平举抬不起来，左膝盖弯不了"
        app.motion.faultLlmMode = "off"
        await app.parseMotionFaults()
        XCTAssertNil(app.motion.faultError)
        XCTAssertFalse(app.motion.faultParsing)
        XCTAssertEqual(app.motion.selectedJoints, [4, 14])
        XCTAssertNotNil(app.motion.faultDraft)

        await app.confirmMotionFaults()
        XCTAssertNil(app.motion.planError)
        XCTAssertFalse(app.motion.confirming)
        XCTAssertNotNil(app.motion.confirmation)
        XCTAssertEqual(app.motion.selectedJoints, [4, 14])
        // 确认成功后自动生成验机队列。
        XCTAssertNotNil(app.motion.plan)
        XCTAssertFalse(app.motion.planning)
        XCTAssertFalse((app.motion.plan?.allSteps ?? []).isEmpty)

        // 切到未受 [4, 14] 阻塞的悬空用例，验证预演与 7 项悬空审批检查。
        await app.selectMotionCase("CP-LEGS-ROLL-YAW-SUSPENDED")
        await app.prepareMotion()
        XCTAssertNil(app.motion.prepareError)
        XCTAssertFalse(app.motion.preparing)
        let prepared = try XCTUnwrap(app.motion.prepared)
        XCTAssertEqual(prepared.mode, "simulate")
        XCTAssertEqual(app.motion.approval.suspension.count, 7)
        XCTAssertTrue(app.motionRequiresSuspension(for: prepared))

        // 审批未完成时本地拦截，不发送执行请求。
        await app.executeMotion()
        XCTAssertNil(app.motion.record)
        XCTAssertNotNil(app.motion.prepared)
        XCTAssertFalse(app.motion.executing)

        app.motion.approval.confirm = true
        app.motion.approval.motionApproved = true
        app.motion.approval.previewConfirmed = true
        app.motion.approval.operatorPresent = true
        app.motion.approval.workspaceClear = true
        app.motion.approval.supportConfirmed = true
        app.motion.approval.stopPlan = "现场按下急停并断开动力"
        for key in app.motionSuspensionKeys(for: prepared) {
            app.motion.approval.suspension[key] = true
        }
        await app.executeMotion()
        XCTAssertNil(app.motion.executeError)
        XCTAssertFalse(app.motion.executing)
        XCTAssertNil(app.motion.prepared)
        let record = try XCTUnwrap(app.motion.record)
        XCTAssertEqual(record.effectiveVerdict, "inconclusive")
        XCTAssertEqual(record.effectiveTriage, "insufficient_evidence")
        XCTAssertTrue(app.motion.executions.contains { $0.executionId == record.executionId })

        app.motion.observation.physicalMotionMatchesPreview = true
        app.motion.observation.directionCorrect = true
        app.motion.observation.visiblePoseOffset = false
        app.motion.observation.unusualNoiseOrSlip = false
        app.motion.observation.inabilityToHold = false
        app.motion.observation.notes = "运行平稳"
        await app.submitMotionObservation()
        XCTAssertNil(app.motion.observeError)
        XCTAssertFalse(app.motion.observing)
        XCTAssertEqual(app.motion.record?.effectiveVerdict, "pass")
        XCTAssertEqual(app.motion.record?.effectiveTriage, "student_software")
        XCTAssertEqual(app.motion.record?.effectiveObservation?.notes, "运行平稳")

        // 重新读取历史并选择记录，观察表单应随记录回填。
        await app.loadMotionExecutions()
        let history = try XCTUnwrap(app.motion.executions.first { $0.executionId == record.executionId })
        app.selectMotionRecord(history)
        XCTAssertEqual(app.motion.observation.notes, "运行平稳")
        XCTAssertEqual(app.motion.observation.physicalMotionMatchesPreview, true)
    }

    /// Swift AppState 台账状态机：登记 → 编辑（含隔离关节）→ 生成验收报告 → 对比参数校验 → 删除确认。
    @MainActor
    func testFleetAppStateRegisterEditReportDelete() async throws {
        let app = AppState()
        app.api.updateBaseURL(Self.baseURL)
        await app.loadFleet(force: true)
        XCTAssertTrue(app.fleet.loaded)
        XCTAssertNil(app.fleet.error)
        let baseCount = app.fleetRobots.count

        app.fleet.registerId = "swift-state-bot"
        app.fleet.registerHost = "127.0.0.1"
        app.fleet.registerName = "状态机测试"
        await app.fleetRegister()
        XCTAssertNil(app.fleet.registerError)
        XCTAssertFalse(app.fleet.registering)
        XCTAssertEqual(app.fleet.registerId, "")
        XCTAssertTrue(app.fleetRobots.contains { $0.id == "swift-state-bot" })
        XCTAssertEqual(app.fleet.summary?.total, baseCount + 1)

        let created = try XCTUnwrap(app.fleetRobots.first { $0.id == "swift-state-bot" })
        app.fleetBeginEdit(created)
        app.fleet.editName = "状态机测试-已编辑"
        app.fleet.editPort = "1"
        app.fleet.editNotes = "只读登记"
        app.fleetToggleEditJoint(4)
        app.fleetToggleEditJoint(14)
        XCTAssertEqual(app.fleet.editJointIds, [4, 14])
        await app.fleetSaveEdit()
        XCTAssertNil(app.fleet.editError)
        XCTAssertNil(app.fleet.editingId)
        let updated = try XCTUnwrap(app.fleetRobots.first { $0.id == "swift-state-bot" })
        XCTAssertEqual(updated.name, "状态机测试-已编辑")
        XCTAssertEqual(updated.disabledJointIds, [4, 14])
        XCTAssertEqual(updated.port, 1)

        await app.fleetGenerateReport(robotId: "swift-state-bot")
        XCTAssertNil(app.fleet.reportError)
        XCTAssertFalse(app.fleet.reportGenerating)
        XCTAssertNil(app.fleet.reportGeneratingRobotId)
        XCTAssertEqual(app.fleet.report?.robotId, "swift-state-bot")
        XCTAssertFalse((app.fleet.report?.markdown ?? "").isEmpty)
        XCTAssertFalse((app.fleet.report?.reportPath ?? "").isEmpty)

        // 只选 1 台时本地拒绝对比，不发出请求。
        app.fleet.selected = ["swift-state-bot"]
        await app.fleetCompare()
        XCTAssertNotNil(app.fleet.compareError)
        XCTAssertNil(app.fleet.compareResult)
        XCTAssertFalse(app.fleet.comparing)

        // 临时密码只在页面状态中，离开/清理即空。
        app.fleet.password = "tmp-pass"
        app.fleet.bootstrapPassword = "tmp-pass-2"
        app.fleetClearCredentials()
        XCTAssertTrue(app.fleet.password.isEmpty)
        XCTAssertTrue(app.fleet.bootstrapPassword.isEmpty)

        app.fleetRequestDelete(updated)
        XCTAssertEqual(app.fleet.pendingDeleteId, "swift-state-bot")
        await app.fleetConfirmDelete()
        XCTAssertNil(app.fleet.deleteError)
        XCTAssertFalse(app.fleet.deleting)
        XCTAssertNil(app.fleet.pendingDeleteId)
        XCTAssertFalse(app.fleetRobots.contains { $0.id == "swift-state-bot" })
    }
}
