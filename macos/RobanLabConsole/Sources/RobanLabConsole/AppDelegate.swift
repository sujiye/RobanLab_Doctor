import AppKit

/// 供 AppDelegate 在退出流程中读取的运行时状态（由 AppState 在主线程更新）。
enum AppRuntime {
    static var hasActiveRun = false
    static var serverURL = URL(string: "http://127.0.0.1:8790")!
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    /// 关闭最后一个窗口 = 退出 App（SwiftUI 默认会留在后台）。
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    /// 退出前处理正在运行的机器人任务：提示风险，确认后请求服务端取消（会杀掉 adapter），
    /// 再终止由 App 启动的本地服务。取消退出时把窗口重新拉到前台，避免“无窗口还在后台”。
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard AppRuntime.hasActiveRun else { return .terminateNow }

        NSApp.windows.first?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "有机器人任务正在运行"
        alert.informativeText = "退出会停止本地客户端服务及其适配器进程。停止本地进程不等于停止机器人：机器人端已排队的指令可能仍继续执行，请现场确认。"
        alert.addButton(withTitle: "退出并停止本地进程")
        alert.addButton(withTitle: "取消")

        guard alert.runModal() == .alertFirstButtonReturn else {
            NSApp.windows.first?.makeKeyAndOrderFront(nil)
            return .terminateCancel
        }
        ServerLauncher.cancelActiveRunIfAny(baseURL: AppRuntime.serverURL)
        return .terminateNow
    }

    /// 退出时结束由本 App 启动的 node 服务；手动启动的服务不受影响。
    func applicationWillTerminate(_ notification: Notification) {
        ServerLauncher.stopLaunchedServer()
    }
}
