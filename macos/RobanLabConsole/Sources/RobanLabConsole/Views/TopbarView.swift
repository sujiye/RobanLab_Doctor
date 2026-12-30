import SwiftUI

struct TopbarView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 10) {
            Text(routeTitle)
                .font(.system(size: 13.5, weight: .bold))
                .lineLimit(1)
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
            if app.attention?.ok == false {
                Button {
                    app.navigate(.safety)
                } label: {
                    Pill(text: "安全配置异常", tone: "fail", symbol: "exclamationmark.triangle")
                }
                .buttonStyle(.plain)
                .help("安全规范文件无法读取，点击查看操作安全须知")
            }

            Button {
                app.sheet = .model
            } label: {
                Pill(
                    text: modelText,
                    tone: app.modelStatus?.isConfigured == true ? "violet" : "muted",
                    symbol: "sparkles",
                    maxTextWidth: 150
                )
            }
            .buttonStyle(.plain)

            Button {
                app.sheet = .connect
            } label: {
                Pill(
                    text: robotText,
                    tone: robotTone,
                    symbol: "wifi",
                    maxTextWidth: 140
                )
            }
            .buttonStyle(.plain)
            .help(robotHelp)

            Button("代码检查") {
                app.openCodeRepairProactive()
            }
            .btn(.secondary, small: true)
            .help("只读检查学生脚本、动作帧静态安全分析与 AI 受控改码")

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

    private var routeTitle: String {
        switch app.route {
        case .chat: return app.activeSession?.title ?? "会话"
        case .kb: return "知识库"
        case .reports: return "报告"
        case .calibration: return "检测与标定 · 零位标定"
        case .motion: return "检测与标定 · 运动测试"
        case .diagnosis: return "检测与标定 · 视觉诊断"
        case .fleet: return "实验室台账"
        case .safety: return "操作安全须知"
        }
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
        return "\(robots.count) 台已连接"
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
