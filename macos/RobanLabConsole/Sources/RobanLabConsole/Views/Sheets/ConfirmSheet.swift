import SwiftUI

// MARK: - 通用确认

struct ConfirmSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    enum Mode { case stop, disconnect, clearKey, resetSettings }
    let mode: Mode

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: title, sub: sub, symbol: symbol, tone: tone)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    CalloutView(tone: tone, text: bodyText, symbol: symbol)
                }
                .padding(16)
            }
            SheetFooter {
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button(confirmLabel) { perform() }
                    .btn(tone == "fail" ? .danger : .amber)
            }
        }
        .frame(width: 500, height: 320)
        .background(palette.bg)
    }

    private var title: String {
        switch mode {
        case .stop: return "停止运行？"
        case .disconnect: return "断开机器人？"
        case .clearKey: return "清除内存密钥？"
        case .resetSettings: return "恢复默认设置？"
        }
    }

    private var sub: String {
        switch mode {
        case .stop: return "只停止本地进程"
        case .disconnect: return "清除本次会话的机器人地址"
        case .clearKey: return "API Key 只保存在进程内存"
        case .resetSettings: return "主题、SSH 默认与并发"
        }
    }

    private var symbol: String {
        switch mode {
        case .stop: return "exclamationmark.triangle"
        case .disconnect: return "wifi.slash"
        case .clearKey: return "trash"
        case .resetSettings: return "arrow.counterclockwise"
        }
    }

    private var tone: String {
        switch mode {
        case .stop: return "fail"
        case .disconnect: return "warn"
        case .clearKey: return "warn"
        case .resetSettings: return "warn"
        }
    }

    private var bodyText: String {
        switch mode {
        case .stop:
            return "停止本地进程不等于停止机器人。机器人端已排队的指令可能继续执行。请用硬件急停/断电优先，前台终端 Ctrl-C 次之；关闭窗口或断开 SSH 不算停止。"
        case .disconnect:
            return "断开只会清除本次会话的机器人地址与计划，不会改变机器人状态，也不会停止机器人上正在执行的指令。"
        case .clearKey:
            return "清除后如无服务端环境变量密钥，模型对话将不可用。机器人任务与安全门禁不受影响。"
        case .resetSettings:
            return "主题、SSH 默认用户/端口、并发与服务地址会恢复默认；机器人 IP 本来就不在偏好中，无需清除。"
        }
    }

    private var confirmLabel: String {
        switch mode {
        case .stop: return "停止本地进程"
        case .disconnect: return "断开"
        case .clearKey: return "清除"
        case .resetSettings: return "恢复默认"
        }
    }

    private func perform() {
        switch mode {
        case .stop:
            app.cancelActiveRun()
        case .disconnect:
            app.disconnectRobot()
        case .clearKey:
            app.sheet = nil
            Task { await app.clearModelKey() }
        case .resetSettings:
            app.sheet = nil
            app.resetSettings()
        }
    }
}
