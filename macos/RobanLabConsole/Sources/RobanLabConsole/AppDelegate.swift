import AppKit

/// 供 AppDelegate 在退出流程中读取的运行时状态（由 AppState 在主线程更新）。
enum AppRuntime {
    static var hasActiveRun = false
    static var motionExecuting = false
    static var motionPlanId: String?
    static var motionSessionId: String?
    static var serverURL = URL(string: "http://127.0.0.1:8790")!
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    /// 关闭最后一个窗口 = 退出 App（SwiftUI 默认会留在后台）。
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    /// 退出前处理正在运行的机器人任务：提示风险，确认后请求服务端中止运动/取消运行，
    /// 再终止由 App 启动的本地服务。取消退出时把窗口重新拉到前台，避免“无窗口还在后台”。
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard AppRuntime.hasActiveRun else { return .terminateNow }

        NSApp.windows.first?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        let motionExec = AppRuntime.motionExecuting
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = motionExec
            ? "当前有运动或检测任务正在运行，确定退出客户端？"
            : "当前有任务在本地运行，确定退出客户端？"
        alert.informativeText = "退出客户端将尝试中止本地任务并结束控制台进程。\n如需立即停止机器人动作，请直接使用现场硬件急停或断电。"
        alert.addButton(withTitle: "仍然退出")
        alert.addButton(withTitle: "取消")

        guard alert.runModal() == .alertFirstButtonReturn else {
            NSApp.windows.first?.makeKeyAndOrderFront(nil)
            return .terminateCancel
        }
        if motionExec { Self.cancelMotionAndWait() }
        ServerLauncher.cancelActiveRunIfAny(baseURL: AppRuntime.serverURL)
        return .terminateNow
    }

    /// 退出前尽力同步请求 /api/motion/cancel（最多等待约 1.5 秒），让执行器有机会安全停止。
    private static func cancelMotionAndWait() {
        guard let planId = AppRuntime.motionPlanId, !planId.isEmpty,
              let sessionId = AppRuntime.motionSessionId, !sessionId.isEmpty,
              let url = URL(string: "/api/motion/cancel", relativeTo: AppRuntime.serverURL) else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["sessionId": sessionId, "motionPlanId": planId])
        request.timeoutInterval = 1.5
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { _, _, _ in sem.signal() }.resume()
        _ = sem.wait(timeout: .now() + 1.5)
    }

    /// 退出时结束由本 App 启动的 node 服务；手动启动的服务不受影响。
    func applicationWillTerminate(_ notification: Notification) {
        ServerLauncher.stopLaunchedServer()
    }
}
