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
            .help(robotHelp)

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
        if app.connectBusy { return "验证中…" }
        let robots = app.activeSession?.robots ?? []
        if robots.isEmpty { return "未连接" }
        if robots.count == 1 { return robots[0].host }
        return "\(robots.count) 台 · " + robots.map { $0.displayAlias }.joined(separator: " ")
    }

    private var robotTone: String {
        if app.connectBusy { return "warn" }
        return (app.activeSession?.robots.isEmpty == false) ? "ok" : "muted"
    }

    private var robotHelp: String {
        let robots = app.activeSession?.robots ?? []
        if robots.isEmpty { return "未连接机器人；点击输入 IP 连接" }
        return robots.enumerated().map { index, robot in
            "\(robot.displayAlias)\(index == 0 ? "（主）" : "") · \(robot.host)"
        }.joined(separator: "\n")
    }
}
