import SwiftUI

struct ChatView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let session = app.activeSession {
                        if session.messages.isEmpty {
                            WelcomeView()
                        } else {
                            ForEach(session.messages) { item in
                                ChatItemView(item: item)
                                    .id(item.id)
                            }
                        }
                    } else {
                        WelcomeView()
                    }
                    Color.clear.frame(height: 1).id("chat-bottom")
                }
                .padding(18)
                .frame(maxWidth: 900, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: scrollKey) { _ in
                withAnimation(.easeOut(duration: 0.15)) {
                    proxy.scrollTo("chat-bottom", anchor: .bottom)
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ComposerView()
        }
        .background(Color.clear)
    }

    private var scrollKey: Int {
        let messages = app.activeSession?.messages.count ?? 0
        let runningLogs = app.runs.values.filter { $0.isRunning }.reduce(0) { $0 + $1.logs.count }
        // 活动窗口/动作卡到达时也滚动到底部，避免模型追加的交互卡片停在可视区域外。
        let cards = app.activeSession?.messages.reduce(0) { total, item in
            guard case .model(let message) = item.body else { return total }
            return total + message.widgets.count + (message.proposal == nil ? 0 : 1)
        } ?? 0
        return messages * 10000 + cards * 1000 + runningLogs
    }
}

struct ChatItemView: View {
    @EnvironmentObject var app: AppState
    let item: ChatItem

    var body: some View {
        switch item.body {
        case .user(let text):
            UserBubble(text: text)
        case .notice(let text):
            NoticeBubble(text: text)
        case .run(let id):
            if let run = app.runs[id] {
                RunMessageView(run: run)
            }
        case .model(let message):
            ModelMessageView(message: message)
        }
    }
}

struct UserBubble: View {
    @Environment(\.palette) private var palette
    let text: String

    var body: some View {
        HStack {
            Spacer(minLength: 120)
            VStack(alignment: .leading, spacing: 3) {
                Text("你 · \(Fmt.clock(Date()))")
                    .font(.system(size: 9, weight: .semibold))
                    .textCase(.uppercase)
                    .tracking(0.6)
                    .foregroundStyle(palette.accentInk.opacity(0.55))
                Text(text)
                    .font(.system(size: 12.5))
                    .foregroundStyle(palette.accentInk)
                    .textSelection(.enabled)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(palette.accent, in: Radii.shape(Radii.composer))
            .overlay(Radii.shape(Radii.composer).stroke(palette.accent, lineWidth: 1))
            .shadow(color: palette.text.opacity(0.10), radius: 6, x: 0, y: 2)
        }
    }
}

struct NoticeBubble: View {
    @Environment(\.palette) private var palette
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "sparkles")
                .font(.system(size: 11))
                .foregroundStyle(palette.violet)
                .padding(.top, 2)
            Text(text)
                .font(.system(size: 12))
                .foregroundStyle(palette.text)
                .lineSpacing(3)
                .textSelection(.enabled)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
    }
}

struct ModelMessageView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let message: ModelMessage

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "sparkles")
                    .foregroundStyle(palette.violet)
                Text("模型")
                    .font(.system(size: 10, weight: .semibold))
                    .textCase(.uppercase)
                    .tracking(0.6)
                    .foregroundStyle(palette.muted)
                if message.streaming {
                    ProgressView().controlSize(.small)
                }
                Spacer()
                if message.streaming {
                    Button("停止") { app.stopModelChat() }
                        .btn(.ghost, small: true)
                }
            }
            if !message.thinking.isEmpty {
                DisclosureGroup {
                    Text(message.thinking)
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                        .padding(.top, 4)
                        .textSelection(.enabled)
                } label: {
                    Text("思维过程")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(palette.faint)
                }
            }
            if !message.tools.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(message.tools) { tool in
                        HStack(spacing: 5) {
                            Image(systemName: tool.ok == nil ? "circle.dotted" : (tool.ok == true ? "checkmark.circle" : "xmark.circle"))
                                .font(.system(size: 9))
                                .foregroundStyle(tool.ok == nil ? palette.faint : (tool.ok == true ? palette.ok : palette.red))
                            Text(tool.label)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(palette.muted)
                            if let summary = tool.summary {
                                Text("· \(summary)")
                                    .font(.system(size: 10))
                                    .foregroundStyle(palette.faint)
                            }
                        }
                    }
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.panelAlt, in: Radii.shape(Radii.small))
            }
            if !message.text.isEmpty {
                Text(inlineMarkdown(message.text))
                    .font(.system(size: 12.5))
                    .lineSpacing(3)
                    .textSelection(.enabled)
            }
            ForEach(message.widgets) { widget in
                ChatWidgetView(widget: widget)
            }
            if let proposal = message.proposal {
                ProposalCard(proposal: proposal)
            }
            ForEach(Array(message.notices.enumerated()), id: \.offset) { _, note in
                Text(note)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.faint)
            }
            if let error = message.error {
                CalloutView(tone: "fail", text: error)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
    }

    private func inlineMarkdown(_ text: String) -> AttributedString {
        (try? AttributedString(
            markdown: text,
            options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(text)
    }
}

struct ProposalCard: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let proposal: ProposalInfo

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Pill(text: proposal.label ?? proposal.action, tone: proposal.safe == false ? "orange" : "violet", symbol: proposal.safe == false ? "exclamationmark.triangle" : "sparkles")
                Spacer()
                Text("建议操作")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
            }
            if let reason = proposal.reason, !reason.isEmpty {
                Text(reason)
                    .font(.system(size: 11.5))
                    .foregroundStyle(palette.text)
            }
            if let robot = proposal.robot, !robot.isEmpty {
                Text("目标机器人：\(robot)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(palette.muted)
            }
            if let command = proposal.command, !command.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text("待批准的高危命令")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(palette.faint)
                    Text(command)
                        .font(.system(size: 10.5, design: .monospaced))
                        .textSelection(.enabled)
                        .lineLimit(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(7)
                .background(palette.panelAlt, in: Radii.shape(Radii.small))
            }
            if let target = proposal.targetPath, !target.isEmpty {
                Text("目标脚本：\(target)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(palette.muted)
                    .textSelection(.enabled)
                    .lineLimit(2)
            }
            if let edits = proposal.edits, !edits.isEmpty {
                Text("模型建议 \(edits.count) 处替换（写入前会先展示 Diff 预览）")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.faint)
            }
            Button {
                Task { await app.runProposal(proposal) }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: proposal.safe == false ? "checkmark.shield" : "play")
                    Text(proposal.button ?? "执行")
                }
            }
            .btn(proposal.safe == false ? .amber : .primary, small: true)
            Text(proposalFooter)
                .font(.system(size: 9))
                .foregroundStyle(palette.faint)
        }
        .padding(10)
        .background(palette.violet.opacity(0.06), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.violet.opacity(0.3), lineWidth: 1))
    }

    private var proposalFooter: String {
        switch proposal.action {
        case "code_repair":
            return "点击后进入代码差异预览，确认后再写入并执行静态复测。"
        case "exec_confirm":
            return "点击后打开确认窗口，确认后再执行该命令。"
        default:
            return "点击后进入对应检测或配置流程。"
        }
    }
}

struct CalloutView: View {
    @Environment(\.palette) private var palette
    var tone: String
    var text: String
    var symbol: String?

    var body: some View {
        HStack(alignment: .top, spacing: 7) {
            Image(systemName: symbol ?? defaultSymbol)
                .font(.system(size: 11))
                .foregroundStyle(palette.tone(tone))
                .padding(.top, 1)
            Text(.init(text))
                .font(.system(size: 11.5))
                .foregroundStyle(palette.text)
                .lineSpacing(2)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.tone(tone).opacity(0.08), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.tone(tone).opacity(0.3), lineWidth: 1))
    }

    private var defaultSymbol: String {
        switch tone {
        case "ok": return "checkmark.circle"
        case "warn": return "exclamationmark.triangle"
        case "fail": return "xmark.circle"
        default: return "info.circle"
        }
    }
}
