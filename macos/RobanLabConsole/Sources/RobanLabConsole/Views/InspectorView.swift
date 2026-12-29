import SwiftUI

struct InspectorView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    @State private var tab = 0

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $tab) {
                Text("运行").tag(0)
                Text("机器人").tag(1)
                Text("规则").tag(2)
            }
            .pickerStyle(.segmented)
            .padding(8)
            Rectangle().fill(palette.line).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    switch tab {
                    case 0: runTab
                    case 1: robotTab
                    default: rulesTab
                    }
                }
                .padding(10)
            }
        }
        .background(palette.panel)
    }

    @ViewBuilder
    private var runTab: some View {
        if let run = app.currentRun {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Text(run.label)
                        .font(.system(size: 11.5, weight: .semibold))
                    Spacer()
                    Pill(text: run.isRunning ? "运行中" : (run.status == "completed" ? "完成" : "失败"), tone: run.isRunning ? "accent" : (run.status == "completed" ? "ok" : "fail"))
                }
                HStack(spacing: 5) {
                    if run.demo { Pill(text: "演示", tone: "violet") }
                    if let command = run.command {
                        Pill(text: command, tone: "muted")
                    }
                    if let rules = run.rules, let sha = rules.sha256 {
                        Pill(text: "rules \(String(sha.prefix(6)))", tone: "muted")
                    }
                }
                ForEach(run.phases) { phase in
                    HStack(spacing: 6) {
                        Image(systemName: phaseSymbol(phase.status))
                            .font(.system(size: 8))
                            .foregroundStyle(phase.status == "error" ? palette.red : palette.muted)
                        Text(phase.label)
                            .font(.system(size: 10))
                            .lineLimit(1)
                        Spacer()
                        if let ms = phase.ms, ms > 0 {
                            Text(Fmt.duration(ms))
                                .font(.system(size: 8.5, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                    }
                }
            }
            .padding(10)
            .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.control))
            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))

            if !run.logs.isEmpty {
                SectionTitle(symbol: "terminal", "日志尾部")
                Text(run.logs.suffix(30).map { $0.text }.joined(separator: "\n"))
                    .font(.system(size: 8.5, design: .monospaced))
                    .foregroundStyle(palette.terminalText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(palette.terminalBg, in: Radii.shape(Radii.small))
                    .textSelection(.enabled)
            }
            if let error = run.error {
                CalloutView(tone: "fail", text: error)
            }
        } else {
            Text("还没有运行。发送 /selfcheck 或点快捷动作开始。")
                .font(.system(size: 10.5))
                .foregroundStyle(palette.faint)
        }

        if let plan = app.activeSession?.lastPlan {
            SectionTitle(symbol: "book", "最近计划")
            VStack(alignment: .leading, spacing: 3) {
                Text("\(plan.planSummary.ready ?? 0) 可执行 · \(plan.planSummary.manual ?? 0) 人工 · \(plan.planSummary.blocked ?? 0) 阻止")
                    .font(.system(size: 10))
                Text("\(Fmt.relative(plan.at)) · \(plan.isFresh ? "20 分钟内有效" : "已过期")")
                    .font(.system(size: 9))
                    .foregroundStyle(plan.isFresh ? palette.ok : palette.warn)
                if !plan.motionActions.isEmpty {
                    Pill(text: "含 \(plan.motionActions.count) 个运动动作", tone: "orange")
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.control))
            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
        }
    }

    private func phaseSymbol(_ status: String) -> String {
        switch status {
        case "start": return "circle.dotted"
        case "done": return "checkmark"
        case "skipped": return "minus"
        case "error": return "xmark"
        default: return "stop"
        }
    }

    private var robotTab: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let session = app.activeSession {
                if session.robots.isEmpty {
                    KVRow(key: "机器人", value: "未连接", mono: true)
                } else {
                    ForEach(Array(session.robots.enumerated()), id: \.element.host) { index, robot in
                        KVRow(
                            key: index == 0 ? (session.robots.count > 1 ? "机器人（主）" : "机器人") : "机器人",
                            value: "\(robot.displayAlias) · \(robot.host)",
                            mono: true
                        )
                    }
                    KVRow(key: "SSH 用户", value: session.robot?.user ?? "—", mono: true)
                    KVRow(key: "端口", value: session.robot.map { String($0.port) } ?? "—", mono: true)
                    KVRow(key: "代理", value: session.robot?.proxy ?? "—", mono: true)
                }
                KVRow(key: "服务端会话", value: session.serverId.map { String($0.prefix(8)) + "…" } ?? "未创建", mono: true)
                KVRow(key: "会话状态", value: session.status)
                Divider()
                Text("机器人地址只保存在本次客户端进程内存，不写磁盘、不进知识库。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                HStack(spacing: 6) {
                    Button(session.robots.isEmpty ? "连接机器人" : "管理机器人") {
                        app.sheet = .connect
                    }
                    .btn(.secondary, small: true)
                    if !session.robots.isEmpty {
                        Button("断开全部") { app.sheet = .confirmDisconnect }
                            .btn(.ghost, small: true)
                    }
                }
            }
        }
    }

    private var rulesTab: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Pill(
                    text: app.attention?.ok == true ? "ENFORCED" : "BLOCKED",
                    tone: app.attention?.ok == true ? "accent" : "fail",
                    symbol: "shield"
                )
                Spacer()
            }
            KVRow(key: "规则文件", value: app.attention?.path ?? "ATTENTION/ATTENTION.md", mono: true)
            KVRow(key: "SHA-256", value: String((app.attention?.sha256 ?? "—").prefix(16)), mono: true)
            KVRow(key: "读取时间", value: app.attention?.loadedAt.map { Fmt.dateTime(iso: $0) } ?? "—")
            if let error = app.attention?.error {
                CalloutView(tone: "fail", text: error)
            }
            Text("ATTENTION 每次运行前都会由代码重新读取；文件缺失或为空时拒绝执行。")
                .font(.system(size: 9.5))
                .foregroundStyle(palette.faint)
            Button("查看完整安全规则") { app.navigate(.safety) }
                .btn(.secondary, small: true)
            Button("重新读取") {
                Task { await app.loadAttention() }
            }
            .btn(.ghost, small: true)
        }
    }
}
