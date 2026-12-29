import SwiftUI

struct WelcomeView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    @State private var quickHost = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            hero
            connectCard
            quickActions
            if app.modelStatus?.isConfigured != true {
                modelCard
            }
            trustStrip
        }
    }

    private var hero: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                ZStack {
                    Radii.shape(10).fill(palette.accent).frame(width: 46, height: 46)
                    Image(systemName: "stethoscope")
                        .font(.system(size: 22, weight: .bold))
                        .foregroundStyle(palette.accentInk)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("RobanLab Doctor")
                        .font(.system(size: 26, weight: .black))
                        .tracking(0.3)
                    Text("本机诊断工作台 · 证据优先 · 安全先于效率 · 人工在环")
                        .font(.system(size: 11.5))
                        .foregroundStyle(palette.muted)
                }
            }
            Text("对着机器人做一次只读自检；需要修复时先生成计划，再由你逐次确认。机器人 IP 只保存在本次进程内存。")
                .font(.system(size: 12))
                .foregroundStyle(palette.muted)
                .lineSpacing(3)
        }
        .padding(.top, 6)
    }

    private var connectedTitle: String {
        let robots = app.activeSession?.robots ?? []
        if robots.isEmpty { return "连接 Roban" }
        if robots.count == 1 { return "已连接 \(robots[0].host)" }
        return "已连接 \(robots.count) 台（\(robots.map { $0.displayAlias }.joined(separator: "、"))）"
    }

    private var connectCard: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 9) {
                HStack(spacing: 6) {
                    Image(systemName: "wifi")
                        .foregroundStyle(palette.accent)
                    Text(connectedTitle)
                        .font(.system(size: 12, weight: .semibold))
                    Spacer()
                    Pill(text: "IP 只在内存", tone: "accent", symbol: "lock")
                }
                HStack(spacing: 8) {
                    TextField("机器人 IP / 主机名，例如 192.0.2.10", text: $quickHost)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12, design: .monospaced))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .background(palette.panelAlt, in: Radii.shape(Radii.control))
                        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                    Button("连接…") {
                        if !quickHost.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            app.connectHost = quickHost.trimmingCharacters(in: .whitespacesAndNewlines)
                        }
                        app.openConnect()
                    }
                    .btn(.primary)
                    Button("只读演示") {
                        app.startActionRun(action: "demo", scenario: "camera")
                    }
                    .btn(.secondary)
                    .disabled(app.hasRunningRun)
                }
                Text("不要从历史报告、知识库或旧会话里找地址；连接后先运行只读自检验证。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private var quickActions: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionTitle(symbol: "bolt", "快捷动作")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 176), spacing: 10)], spacing: 10) {
                ForEach(Intents.quickActions) { action in
                    Button {
                        Task { await app.handle(action.intent) }
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Image(systemName: action.symbol)
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(palette.accent)
                                Spacer()
                                Text(action.slash)
                                    .font(.system(size: 9, design: .monospaced))
                                    .foregroundStyle(palette.faint)
                            }
                            Text(action.label)
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(palette.text)
                            Text(action.detail)
                                .font(.system(size: 10))
                                .foregroundStyle(palette.muted)
                                .lineLimit(2)
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, minHeight: 92, alignment: .topLeading)
                        .background(palette.panel, in: Radii.shape(Radii.panel))
                        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
                        .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
                        .contentShape(Radii.shape(Radii.panel))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var modelCard: some View {
        HStack(spacing: 8) {
            Image(systemName: "sparkles")
                .foregroundStyle(palette.violet)
            VStack(alignment: .leading, spacing: 1) {
                Text("接入模型（可选）")
                    .font(.system(size: 11.5, weight: .semibold))
                Text("模型只能调用只读工具和提交动作卡；API Key 只保存在本地服务进程内存。")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
            }
            Spacer()
            Button("模型与 API Key") { app.sheet = .model }
                .btn(.secondary, small: true)
        }
        .padding(10)
        .background(palette.violet.opacity(0.06), in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.violet.opacity(0.25), lineWidth: 1))
    }

    private var trustStrip: some View {
        HStack(spacing: 6) {
            Pill(text: "ATTENTION 每次重读", tone: "muted", symbol: "shield")
            Pill(text: "白名单修复", tone: "muted", symbol: "checkmark.shield")
            Pill(text: "计划一次性消费", tone: "muted", symbol: "clock")
            Pill(text: "运动逐次批准", tone: "muted", symbol: "hand.raised")
        }
        .padding(.top, 2)
    }
}
