import SwiftUI

struct RunMessageView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let run: RunRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if run.isRunning || run.result == nil {
                RunCardView(run: run)
            } else if let result = run.result {
                ResultCardsView(result: result, run: run)
            }
            if let error = run.error, !run.isRunning {
                CalloutView(tone: "fail", text: error)
            }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: run.isRunning ? "hourglass" : "waveform.path.ecg")
                .font(.system(size: 11))
                .foregroundStyle(run.isRunning ? palette.accent : palette.muted)
            Text(run.label)
                .font(.system(size: 12, weight: .semibold))
            if let alias = run.robotAlias, !alias.isEmpty {
                Pill(text: alias, tone: "accent", symbol: "cpu")
                    .help(run.robotHost ?? alias)
            }
            if run.demo {
                Pill(text: "演示", tone: "violet", symbol: "sparkle")
            }
            Pill(
                text: run.isRunning ? "运行中" : (run.status == "completed" ? "完成" : "失败"),
                tone: run.isRunning ? "accent" : (run.status == "completed" ? "ok" : "fail")
            )
            if let rules = run.rules, let sha = rules.sha256 {
                Text("rules \(String(sha.prefix(8)))")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
            }
            Spacer()
            if run.isRunning {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    Text(Fmt.duration(Date().timeIntervalSince(run.startedAt) * 1000))
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(palette.faint)
                }
                Button("停止…") { app.requestCancelRun() }
                    .btn(.ghost, small: true)
            } else if let endedAt = run.endedAt {
                Text(Fmt.duration(endedAt.timeIntervalSince(run.startedAt) * 1000))
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(palette.faint)
            }
        }
    }
}

struct RunCardView: View {
    @Environment(\.palette) private var palette
    let run: RunRecord
    @State private var logsExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            if run.phases.isEmpty {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("正在准备…")
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                }
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(run.phases) { phase in
                        PhaseRowView(phase: phase)
                    }
                }
            }
            if !run.logs.isEmpty {
                DisclosureGroup(isExpanded: $logsExpanded) {
                    logList
                } label: {
                    Text("运行日志（\(run.logs.count)）")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(palette.faint)
                }
                .foregroundStyle(palette.faint)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
    }

    private var logList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 1) {
                ForEach(Array(run.logs.suffix(80))) { line in
                    HStack(alignment: .top, spacing: 6) {
                        Text(Fmt.clock(line.ts))
                            .foregroundStyle(palette.terminalText.opacity(0.45))
                        Text(line.text)
                            .foregroundStyle(line.level == "error" ? Color(hex: 0xFF8A7A) : palette.terminalText)
                    }
                    .font(.system(size: 9.5, design: .monospaced))
                }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxHeight: 180)
        .background(palette.terminalBg, in: Radii.shape(Radii.small))
        .clipShape(Radii.shape(Radii.small))
    }
}

struct PhaseRowView: View {
    @Environment(\.palette) private var palette
    let phase: PhaseRecord

    var body: some View {
        HStack(spacing: 7) {
            symbolView
                .frame(width: 12)
            Text(phase.label)
                .font(.system(size: 11, weight: phase.status == "start" ? .semibold : .regular))
                .foregroundStyle(phase.status == "error" ? palette.red : palette.text)
            Spacer()
            if let ms = phase.ms, ms > 0 {
                Text(Fmt.duration(ms))
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    @ViewBuilder
    private var symbolView: some View {
        switch phase.status {
        case "start":
            ProgressView().controlSize(.mini)
        case "done":
            Image(systemName: "checkmark.circle.fill").font(.system(size: 10)).foregroundStyle(palette.ok)
        case "skipped":
            Image(systemName: "minus.circle").font(.system(size: 10)).foregroundStyle(palette.faint)
        case "error":
            Image(systemName: "xmark.circle.fill").font(.system(size: 10)).foregroundStyle(palette.red)
        case "stopped":
            Image(systemName: "stop.circle").font(.system(size: 10)).foregroundStyle(palette.amber)
        default:
            Image(systemName: "circle").font(.system(size: 9)).foregroundStyle(palette.faint)
        }
    }
}
