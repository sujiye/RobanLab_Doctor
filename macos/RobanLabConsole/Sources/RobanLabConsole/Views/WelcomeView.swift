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
                }
            }
        }
        .padding(.top, 6)
    }

    private var connectedTitle: String {
        let robots = app.activeSession?.robots ?? []
        if robots.isEmpty { return "连接 Roban" }
        if robots.count == 1 { return "已连接 \(robots[0].host)" }
        return "已连接 \(robots.count) 台机器人 · 主 \(robots.first?.host ?? "")"
    }

    private var connectCard: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 9) {
                HStack(spacing: 6) {
                    Image(systemName: "wifi")
                        .foregroundStyle(palette.accentFg)
                    Text(connectedTitle)
                        .font(.system(size: 12, weight: .semibold))
                    Spacer()
                }
                HStack(spacing: 8) {
                    TextField("机器人 IP / 主机名（可填多个，空格或逗号分隔）", text: $quickHost)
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
                                    .foregroundStyle(palette.accentFg)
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
            }
            Spacer()
            Button("模型与 API Key") { app.sheet = .model }
                .btn(.secondary, small: true)
        }
        .padding(10)
        .background(palette.violet.opacity(0.06), in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.violet.opacity(0.25), lineWidth: 1))
    }
}
