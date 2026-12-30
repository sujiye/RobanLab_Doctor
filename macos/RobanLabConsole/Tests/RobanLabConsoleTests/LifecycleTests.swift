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

    /// 自动跟随：模型提议的安全动作（演示）会自动运行，运行结束后把结果回喂给模型继续判断。
    @MainActor
    func testAutoFollowRunsSafeProposalAndFeedsResultBack() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let port = 51000 + Int(ProcessInfo.processInfo.processIdentifier) % 4000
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
        var settings = app.settings
        settings.autoFollow = true
        app.settings = settings
        XCTAssertTrue(app.autoFollowEnabled)
        guard let session = app.activeSession else {
            XCTFail("没有活动会话")
            return
        }
        app.appendToSession(session.id, .model(ModelMessage(id: "m1")))

        // 模型返回一张安全的动作卡：自动跟随应当直接把它交给客户端安全流程运行。
        app.applyChat(
            ChatEvent(type: "proposal", label: "演示", action: "demo", button: "运行演示", safe: true, reason: "先看一遍完整流程"),
            messageID: "m1"
        )
        XCTAssertTrue(app.agentFollowActive, "安全动作卡应被自动跟随接管")
        XCTAssertEqual(app.agentFollowRound, 1)

        var fed = false
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            let userTexts = app.activeSession?.messages.compactMap { item -> String? in
                if case .user(let text) = item.body { return text }
                return nil
            } ?? []
            if userTexts.contains(where: { $0.hasPrefix("[自动跟随]") }) { fed = true; break }
        }
        XCTAssertTrue(fed, "运行结束后应把结果回喂给模型")
        XCTAssertFalse(app.agentFollowActive, "回喂后本轮跟随应结束")

        ServerLauncher.stopLaunchedServer()
    }


    /// 一次输入多个 IP：逐台经服务端只读 SSH 验证连接，分配稳定别名 robot-1 / robot-2；
    /// 断开其中一台只影响那一台，其余机器人保持连接。
    @MainActor
    func testConnectMultipleRobotsAndDisconnectOne() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fakeDir = NSTemporaryDirectory() + "roban-fake-ssh-multi-\(ProcessInfo.processInfo.processIdentifier)"
        try FileManager.default.createDirectory(atPath: fakeDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: fakeDir) }
        let fakeSSH = fakeDir + "/ssh"
        try "#!/bin/sh\necho fake-roban-host\nexit 0\n".write(toFile: fakeSSH, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fakeSSH)

        let port = 52000 + Int(ProcessInfo.processInfo.processIdentifier) % 3000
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
        app.connectHost = "192.0.2.10 192.0.2.11"
        app.connectAck = true
        app.connectUser = "lemon"
        app.connectPort = "22"
        app.connectRobot()

        var settled = false
        for _ in 0..<120 {
            try await Task.sleep(nanoseconds: 250_000_000)
            if !app.connectBusy, (app.activeSession?.robots.count ?? 0) == 2 {
                settled = true
                break
            }
        }
        XCTAssertTrue(settled, "两台机器人都应通过 SSH 验证并登记")
        XCTAssertEqual(app.activeSession?.robots.map { $0.host }, ["192.0.2.10", "192.0.2.11"])
        XCTAssertEqual(app.activeSession?.robots.map { $0.displayAlias }, ["robot-1", "robot-2"])
        XCTAssertEqual(app.activeSession?.robot?.host, "192.0.2.10", "第一台是主机器人")
        XCTAssertNil(app.sheet, "全部连接成功后应关闭弹窗")

        app.disconnectRobot(host: "192.0.2.10")
        // 断开走服务端权威：等待 /api/disconnect 返回后再检查剩余机器人。
        var removed = false
        for _ in 0..<60 {
            try await Task.sleep(nanoseconds: 100_000_000)
            if app.activeSession?.robots.map({ $0.host }) == ["192.0.2.11"] {
                removed = true
                break
            }
        }
        XCTAssertTrue(removed, "断开一台后应只保留其余机器人")
        XCTAssertEqual(app.activeSession?.robots.map { $0.host }, ["192.0.2.11"])
        XCTAssertEqual(app.activeSession?.robot?.displayAlias, "robot-2", "断开主机器人后剩余机器人接任主机器人")
        // 等后台状态刷新完成，避免影响后续测试的端口关闭
        try await Task.sleep(nanoseconds: 300_000_000)

        ServerLauncher.stopLaunchedServer()
    }

    /// exec_confirm：打开确认弹窗、必须勾选后才调用 /api/robot/exec（confirm=true）；
    /// 服务端执行后把退出码与输出片段显示在对话里。
    @MainActor
    func testExecConfirmFlowThroughServer() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fakeDir = NSTemporaryDirectory() + "roban-fake-ssh-exec-\(ProcessInfo.processInfo.processIdentifier)"
        try FileManager.default.createDirectory(atPath: fakeDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: fakeDir) }
        let fakeSSH = fakeDir + "/ssh"
        try "#!/bin/sh\necho fake-roban-host\nexit 0\n".write(toFile: fakeSSH, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fakeSSH)

        let port = 55000 + Int(ProcessInfo.processInfo.processIdentifier) % 3000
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
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            if !app.connectBusy, app.activeSession?.robot != nil { break }
        }
        XCTAssertNotNil(app.activeSession?.robot)

        let proposal = ProposalInfo(
            action: "exec_confirm",
            label: "高危命令 · 人工确认",
            button: "审核并批准执行",
            safe: false,
            reason: "测试命令",
            description: nil,
            targetPath: nil,
            edits: nil,
            command: "echo hello",
            robot: nil
        )
        await app.runProposal(proposal)
        XCTAssertEqual(app.sheet, .execConfirm)
        XCTAssertEqual(app.execForm.command, "echo hello")

        // 未勾选确认不得执行
        await app.confirmExec()
        XCTAssertEqual(app.sheet, .execConfirm, "未勾选时仍停留在确认弹窗")

        app.execForm.checked = true
        await app.confirmExec()
        XCTAssertNil(app.execForm.error, "命令应执行成功：\(app.execForm.error ?? "")")
        XCTAssertNil(app.sheet, "执行完成后关闭确认弹窗")
        let hasNotice: Bool = {
            guard let messages = app.activeSession?.messages else { return false }
            return messages.contains { item in
                if case .notice(let text) = item.body {
                    return text.contains("高危命令已由你批准执行") && text.contains("exit=0") && text.contains("fake-roban-host")
                }
                return false
            }
        }()
        XCTAssertTrue(hasNotice, "对话里应出现批准执行的命令结果摘要")

        ServerLauncher.stopLaunchedServer()
    }

    /// 会话活动窗口的 Swift 状态层：只读规划/台账读取/填入运动页均走真实本地服务，
    /// 且只做状态填充，不确认故障、不生成预演、不执行运动。
    @MainActor
    func testChatWidgetMotionAndFleetHelpers() async throws {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let port = 53000 + Int(ProcessInfo.processInfo.processIdentifier) % 3000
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

        let plan = try await app.chatWidgetPlanMotion(joints: [3, 99, 3], supportMode: "ground_then_suspended")
        XCTAssertTrue(plan.disabledJointIds?.contains(3) ?? false)
        XCTAssertFalse(plan.allSteps.isEmpty)

        let registry = try await app.chatWidgetLoadMotionRegistry()
        XCTAssertFalse(registry.allCases.isEmpty)

        let preview = try await app.chatWidgetLoadMotionCase("CP-LEGS-ROLL-YAW-SUSPENDED")
        XCTAssertEqual(preview.testCase?.testId, "CP-LEGS-ROLL-YAW-SUSPENDED")

        await app.chatWidgetLoadFleet(force: true)
        XCTAssertNil(app.fleet.error)
        XCTAssertTrue(app.fleet.loaded)

        await app.chatWidgetApplyMotion(testId: "CP-LEGS-ROLL-YAW-SUSPENDED", joints: [3], supportMode: "suspended", faultText: "左腿不适")
        XCTAssertEqual(app.route, .motion)
        XCTAssertEqual(app.lastInspectRoute, .motion)
        XCTAssertEqual(app.motion.supportMode, "suspended")
        XCTAssertEqual(app.motion.selectedJoints, [3])
        XCTAssertEqual(app.motion.selectedCaseId, "CP-LEGS-ROLL-YAW-SUSPENDED")
        XCTAssertEqual(app.motion.faultText, "左腿不适")
        XCTAssertEqual(app.motion.casePreview?.testCase?.testId, "CP-LEGS-ROLL-YAW-SUSPENDED")
        XCTAssertNotNil(app.motion.plan)
        XCTAssertNil(app.motion.prepared, "填入活动窗口不得生成预演")
        XCTAssertNil(app.motion.confirmation, "填入活动窗口不得自动确认故障关节")
        XCTAssertNil(app.motion.faultDraft)
        XCTAssertFalse(app.motion.executing)

        app.chatWidgetOpenFleetPage(robotId: nil)
        XCTAssertEqual(app.route, .fleet)

        ServerLauncher.stopLaunchedServer()
    }
}
