import SwiftUI

extension Notification.Name {
    static let robanNewSession = Notification.Name("roban.newSession")
    static let robanFocusComposer = Notification.Name("roban.focusComposer")
    static let robanRefresh = Notification.Name("roban.refresh")
}

@main
struct RobanLabConsoleApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var app = AppState()

    var body: some Scene {
        WindowGroup("RobanLab Console") {
            RootView()
                .environmentObject(app)
        }
        .windowStyle(.titleBar)
        .defaultSize(width: 1280, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("新建诊断会话") {
                    NotificationCenter.default.post(name: .robanNewSession, object: nil)
                }
                .keyboardShortcut("n", modifiers: .command)
            }
            CommandMenu("操作") {
                Button("聚焦输入框") {
                    NotificationCenter.default.post(name: .robanFocusComposer, object: nil)
                }
                .keyboardShortcut("k", modifiers: .command)
                Button("刷新状态") {
                    NotificationCenter.default.post(name: .robanRefresh, object: nil)
                }
                .keyboardShortcut("r", modifiers: .command)
            }
        }
    }
}
