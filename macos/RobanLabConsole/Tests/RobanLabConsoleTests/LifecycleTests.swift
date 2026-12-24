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

    /// 输入 IP 点连接后：服务端 /api/connect 先做只读 SSH 验证；
    /// 不可达时不登记地址、保留连接弹窗并提示连接失败。
    @MainActor
    func testConnectRejectsUnreachableHost() async throws {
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

        app.openConnect()
        app.connectHost = "192.0.2.1" // TEST-NET，必然不可达
        app.connectAck = true
        app.connectUser = "lemon"
        app.connectPort = "22"
        app.connectRobot() // 服务端会先执行只读 SSH 验证

        var settled = false
        for _ in 0..<160 { // ConnectTimeout=8s，最多等待 40s
            try await Task.sleep(nanoseconds: 250_000_000)
            if !app.connectBusy, app.activeSession?.robot == nil,
               app.toasts.contains(where: { $0.title == "连接失败" }) {
                settled = true
                break
            }
        }
        XCTAssertTrue(settled, "SSH 不可达时应被服务端验证拒绝并提示连接失败")
        XCTAssertNil(app.activeSession?.robot, "SSH 不可达时不应登记机器人地址")
        XCTAssertEqual(app.sheet, .connect, "连接失败时应保留连接弹窗")

        ServerLauncher.stopLaunchedServer()
    }

    /// 连接成功分支：服务端完成 SSH 验证（sshOk=true）后登记地址、关闭弹窗并提示；
    /// 不再额外启动只读 probe 运行。用假的 ROBAN_SSH_BIN 模拟可达机器人。
    @MainActor
    func testConnectSucceedsAfterServerVerification() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fakeDir = NSTemporaryDirectory() + "roban-fake-ssh-\(ProcessInfo.processInfo.processIdentifier)"
        try FileManager.default.createDirectory(atPath: fakeDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: fakeDir) }
        let fakeSSH = fakeDir + "/ssh"
        try "#!/bin/sh\necho fake-roban-host\nexit 0\n".write(toFile: fakeSSH, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fakeSSH)

        let port = 50000 + Int(ProcessInfo.processInfo.processIdentifier) % 5000
        let baseURL = URL(string: "http://127.0.0.1:\(port)")!
        try ServerLauncher.launch(
            repoPath: repo.path,
            serverURL: baseURL.absoluteString,
            extraEnvironment: ["ROBAN_SSH_BIN": fakeSSH]
        )
        var ready = false
        for _ in 0..<50 {
            try await Task.sleep(nanoseconds: 200_000_000)
            if await ServerLauncher.ping(baseURL: baseURL) { ready = true; break }
        }
        XCTAssertTrue(ready, "测试用本地服务未启动")

        let app = AppState()
        app.api.updateBaseURL(baseURL)
        await app.loadAttention()
        app.openConnect()
        app.connectHost = "192.0.2.10"
        app.connectAck = true
        app.connectUser = "lemon"
        app.connectPort = "22"
        app.connectRobot()

        var settled = false
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            if !app.connectBusy, app.activeSession?.robot != nil {
                settled = true
                break
            }
        }
        XCTAssertTrue(settled, "服务端返回成功连接后应登记机器人地址")
        XCTAssertEqual(app.activeSession?.robot?.host, "192.0.2.10")
        XCTAssertEqual(app.activeSession?.robot?.sshOk, true, "服务端验证成功应返回 sshOk=true")
        XCTAssertNil(app.sheet, "连接成功后应关闭连接弹窗")
        XCTAssertFalse(app.hasRunningRun, "连接成功后不应再自动启动只读探测运行")
        XCTAssertTrue(app.toasts.contains { $0.title == "SSH 已验证" })

        ServerLauncher.stopLaunchedServer()
    }
}
