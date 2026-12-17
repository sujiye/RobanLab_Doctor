import XCTest
import AppKit
@testable import RobanLabConsole

/// 退出行为：关窗即退出 + 退出时结束由 App 启动的本地服务。
final class LifecycleTests: XCTestCase {
    func testTerminateAfterLastWindowClosed() {
        let delegate = AppDelegate()
        XCTAssertTrue(delegate.applicationShouldTerminateAfterLastWindowClosed(NSApplication.shared))
    }

    func testStopLaunchedServerKillsChild() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // RobanLabConsoleTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // RobanLabConsole
            .deletingLastPathComponent() // macos
            .deletingLastPathComponent() // repo 根
        let port = 40000 + Int(ProcessInfo.processInfo.processIdentifier) % 10000
        let baseURL = URL(string: "http://127.0.0.1:\(port)")!
        try ServerLauncher.launch(repoPath: repo.path, serverURL: baseURL.absoluteString)

        var ready = false
        for _ in 0..<50 {
            try await Task.sleep(nanoseconds: 200_000_000)
            if await ServerLauncher.ping(baseURL: baseURL) {
                ready = true
                break
            }
        }
        XCTAssertTrue(ready, "测试用本地服务未启动")
        XCTAssertEqual(ServerLauncher.process?.isRunning, true)

        ServerLauncher.stopLaunchedServer()
        XCTAssertNil(ServerLauncher.process)
        try await Task.sleep(nanoseconds: 600_000_000)
        let alive = await ServerLauncher.ping(baseURL: baseURL)
        XCTAssertFalse(alive, "退出后本地服务仍在监听")
    }

    /// 输入 IP 点连接后：登记地址 → 立即只读探测 → SSH 不可达时回滚为「未连接」。
    @MainActor
    func testConnectVerifiesAndRollsBackOnUnreachableHost() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let port = 45000 + Int(ProcessInfo.processInfo.processIdentifier) % 5000
        let baseURL = URL(string: "http://127.0.0.1:\(port)")!
        try ServerLauncher.launch(repoPath: repo.path, serverURL: baseURL.absoluteString)
        var ready = false
        for _ in 0..<50 {
            try await Task.sleep(nanoseconds: 200_000_000)
            if await ServerLauncher.ping(baseURL: baseURL) { ready = true; break }
        }
        XCTAssertTrue(ready, "测试用本地服务未启动")

        let app = AppState()
        app.api.updateBaseURL(baseURL)
        await app.loadAttention()
        XCTAssertEqual(app.attention?.ok, true)

        app.connectHost = "192.0.2.1" // TEST-NET，必然不可达
        app.connectAck = true
        app.connectUser = "lemon"
        app.connectPort = "22"
        app.connectRobot() // 登记 + 触发只读探测验证

        var settled = false
        for _ in 0..<140 {
            try await Task.sleep(nanoseconds: 250_000_000)
            if !app.pendingConnectVerify,
               app.runs.values.contains(where: { $0.mode == "probe" && !$0.isRunning }) {
                settled = true
                break
            }
        }
        XCTAssertTrue(settled, "连接验证未在预期时间内结束")
        XCTAssertNil(app.activeSession?.robot, "SSH 不可达时应回滚为未连接")
        XCTAssertTrue(app.toasts.contains { $0.title == "连接失败" }, "应提示连接失败")

        ServerLauncher.stopLaunchedServer()
    }
}
