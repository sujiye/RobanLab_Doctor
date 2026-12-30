import SwiftUI

struct RootView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        content
            .environment(\.palette, app.palette)
            .preferredColorScheme(app.settings.theme == "light" ? .light : .dark)
            .frame(minWidth: 1100, minHeight: 700)
            .task {
                if app.status == nil {
                    await app.boot()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .robanNewSession)) { _ in
                app.createSession()
                app.route = .chat
            }
            .onReceive(NotificationCenter.default.publisher(for: .robanFocusComposer)) { _ in
                app.composerFocusToken += 1
            }
            .onReceive(NotificationCenter.default.publisher(for: .robanRefresh)) { _ in
                Task { await app.refreshAll() }
            }
            .sheet(item: $app.sheet) { kind in
                SheetHost(kind: kind)
                    .environmentObject(app)
                    .environment(\.palette, app.palette)
            }
            .overlay(alignment: .bottomTrailing) {
                ToastsView()
                    .environmentObject(app)
                    .environment(\.palette, app.palette)
                    .padding(16)
            }
    }

    private var content: some View {
        HStack(spacing: 0) {
            SidebarView()
                .frame(width: 246)
            Rectangle().fill(palette.line).frame(width: 1)
            VStack(spacing: 0) {
                TopbarView()
                Rectangle().fill(palette.line).frame(height: 1)
                if !app.connectedToServer {
                    ServerBanner()
                    Rectangle().fill(palette.line).frame(height: 1)
                }
                if app.motion.executing {
                    MotionExecutionBanner()
                }
                Group {
                    if app.route == .chat {
                        ChatView()
                    } else {
                        PageHost()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if app.route == .chat && app.inspectorVisible {
                Rectangle().fill(palette.line).frame(width: 1)
                InspectorView()
                    .frame(width: 296)
            }
        }
        .background(BlueprintBackground())
    }
}


/// 全局运动执行横幅：任何页面/弹窗都可见，保证「立即取消运动」随时可点。
struct MotionExecutionBanner: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text(bannerText)
                .font(.system(size: 11.5, weight: .semibold))
                .lineLimit(1)
            Spacer()
            if app.route != .motion {
                Button("查看运动页") {
                    app.sheet = nil
                    app.navigate(.motion)
                }
                .btn(.secondary, small: true)
            }
            Button(app.motion.canceling ? "正在中止…" : "立即取消运动") {
                Task { await app.cancelMotion() }
            }
            .btn(.danger, small: true)
            .disabled(app.motion.canceling)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(palette.red.opacity(0.12))
        .overlay(alignment: .bottom) {
            Rectangle().fill(palette.red.opacity(0.45)).frame(height: 1)
        }
    }

    private var bannerText: String {
        var text = "运动测试运行中：" + (app.motion.executingTestId ?? "当前计划")
        if app.motion.cancelState == "cancel_requested" {
            text += " · 已发出取消请求，等待停止…"
        }
        return text
    }
}

struct ServerBanner: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(palette.red)
            VStack(alignment: .leading, spacing: 1) {
                Text("无法连接本地客户端服务")
                    .font(.system(size: 11.5, weight: .semibold))
                Text(app.serverError ?? "请确认 node client/server.js 仍在运行（默认 127.0.0.1:8790）。")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
            }
            Spacer()
            Button("重试") {
                Task { await app.refreshAll() }
            }
            .btn(.secondary, small: true)
            if !app.settings.repoPath.isEmpty {
                Button(app.serverLaunching ? "启动中…" : "启动本地服务") {
                    app.launchLocalServer()
                }
                .btn(.primary, small: true)
                .disabled(app.serverLaunching)
            }
            Button("设置") { app.sheet = .settings }
                .btn(.ghost, small: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(palette.red.opacity(0.08))
    }
}

struct ToastsView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            ForEach(app.toasts) { toast in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: symbol(toast.tone))
                        .foregroundStyle(palette.tone(toast.tone))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(toast.title)
                            .font(.system(size: 11.5, weight: .semibold))
                        if !toast.message.isEmpty {
                            Text(toast.message)
                                .font(.system(size: 10.5))
                                .foregroundStyle(palette.muted)
                                .lineLimit(3)
                        }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(palette.panel, in: Radii.shape(Radii.panel))
                .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
                .shadow(color: palette.text.opacity(0.12), radius: 10, x: 0, y: 4)
                .frame(maxWidth: 380, alignment: .leading)
                .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.2), value: app.toasts.count)
    }

    private func symbol(_ tone: String) -> String {
        switch tone {
        case "ok": return "checkmark.circle"
        case "fail": return "xmark.circle"
        case "warn": return "exclamationmark.triangle"
        default: return "info.circle"
        }
    }
}

struct PageHost: View {
    @EnvironmentObject var app: AppState

    var body: some View {
        switch app.route {
        case .kb:
            KBPage()
        case .reports:
            ReportsPage()
        case .calibration:
            CalibrationPage()
        case .diagnosis:
            DiagnosisPage()
        case .motion:
            MotionTestPage()
        case .fleet:
            FleetPage()
        case .safety:
            SafetyPage()
        case .chat:
            ChatView()
        }
    }
}
