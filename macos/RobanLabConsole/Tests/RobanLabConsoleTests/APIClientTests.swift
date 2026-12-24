import XCTest
@testable import RobanLabConsole

/// 端到端：启动真实的 client/server.js，验证 Swift 客户端能跑通状态、计划门禁与 demo 运行。
final class APIClientTests: XCTestCase {
    static var process: Process?
    static var baseURL = URL(string: "http://127.0.0.1:8790")!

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
        let port = 20000 + Int(ProcessInfo.processInfo.processIdentifier) % 20000
        Self.baseURL = URL(string: "http://127.0.0.1:\(port)")!
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", "client/server.js"]
        process.currentDirectoryURL = repo
        var environment = ProcessInfo.processInfo.environment
        environment["CLIENT_PORT"] = String(port)
        environment["CLIENT_HOST"] = "127.0.0.1"
        environment["ROBAN_MODEL_API_KEY"] = ""
        environment["ANTHROPIC_AUTH_TOKEN"] = ""
        environment["ANTHROPIC_API_KEY"] = ""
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
}
