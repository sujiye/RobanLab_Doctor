import SwiftUI

struct TopbarView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(app.route == .chat ? (app.activeSession?.title ?? "会话") : app.route.title)
                    .font(.system(size: 13.5, weight: .bold))
                    .lineLimit(1)
                Text("证据优先 · 安全先于效率 · 人工在环")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.muted)
            }
            Spacer()
            if let run = app.runs.values.first(where: { $0.isRunning }) {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text(run.label)
                        .font(.system(size: 10.5, weight: .medium))
                        .lineLimit(1)
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(palette.accent.opacity(0.14))
                .overlay(Capsule().stroke(palette.accent.opacity(0.5), lineWidth: 1))
                .clipShape(Capsule())
            }
            Button {
                app.navigate(.safety)
            } label: {
                Pill(
                    text: app.attention?.ok == true ? "ATTENTION ✓" : "ATTENTION ×",
                    tone: app.attention?.ok == true ? "accent" : "fail",
                    symbol: "shield"
                )
            }
            .buttonStyle(.plain)
            .help("ATTENTION 是最高优先级规则，点击查看")

            Button {
                app.sheet = .model
            } label: {
                Pill(
                    text: modelText,
                    tone: app.modelStatus?.isConfigured == true ? "violet" : "muted",
                    symbol: "sparkles"
                )
            }
            .buttonStyle(.plain)

            Button {
                app.sheet = .connect
            } label: {
                Pill(
                    text: robotText,
                    tone: robotTone,
                    symbol: "wifi"
                )
            }
            .buttonStyle(.plain)

            Button("演示") {
                app.startActionRun(action: "demo", scenario: "camera")
            }
            .btn(.secondary, small: true)
            .disabled(app.hasRunningRun)

            if app.route == .chat {
                Button {
                    app.inspectorVisible.toggle()
                } label: {
                    Image(systemName: "sidebar.right")
                }
                .btn(.ghost, small: true)
                .help("显示/隐藏检查器")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(palette.panel)
    }

    private var modelText: String {
        guard let model = app.modelStatus else { return "模型" }
        if model.isConfigured {
            return model.model ?? "模型"
        }
        return "模型未配置"
    }

    private var robotText: String {
        if app.pendingConnectVerify {
            return "验证中…"
        }
        if let robot = app.activeSession?.robot {
            return robot.host
        }
        return "未连接"
    }

    private var robotTone: String {
        if app.pendingConnectVerify { return "warn" }
        return app.activeSession?.robot != nil ? "ok" : "muted"
    }
}
