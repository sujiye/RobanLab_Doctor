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
}
