import SwiftUI

// MARK: - 产物与案例

struct ArtifactSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: Fmt.fileName(app.artifactPath), sub: app.artifactPath, symbol: "doc.text")
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if let error = app.artifactError {
                        CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                    } else if app.artifactText.isEmpty {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.small)
                            Text("读取中…").font(.system(size: 10.5)).foregroundStyle(palette.muted)
                        }
                    } else {
                        Text(app.artifactText)
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(palette.terminalText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(palette.terminalBg, in: Radii.shape(Radii.control))
                            .textSelection(.enabled)
                    }
                }
                .padding(16)
            }
            SheetFooter {
                Button("复制内容") { app.copyToPasteboard(app.artifactText) }
                    .btn(.secondary, small: true)
                Spacer()
                Button("关闭") { app.sheet = nil }
                    .btn(.ghost)
            }
        }
        .frame(width: 720, height: 560)
        .background(palette.bg)
    }
}

struct CaseDetailSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let item = app.selectedCase {
                SheetHeader(title: "知识库案例", sub: item.id, symbol: "book", tone: "violet")
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(spacing: 6) {
                            Pill(text: item.component ?? "unknown", tone: "muted")
                            if item.degraded == true { Pill(text: "DEGRADED", tone: "fail") }
                            Pill(text: item.autoRepairable == true ? "可自动" : "人工", tone: item.autoRepairable == true ? "accent" : "blue")
                            Pill(text: item.source == "seed" ? "SEED" : "LEARNED", tone: "muted")
                        }
                        Text(item.title ?? "")
                            .font(.system(size: 15, weight: .bold))
                        let attempts = item.stats?.attempts ?? 0
                        let successes = item.stats?.successes ?? 0
                        HStack(spacing: 8) {
                            Text(attempts > 0 ? "\(successes)/\(attempts) 成功" : "未运行")
                            if let updated = item.updatedAt {
                                Text("· 更新于 \(Fmt.relative(Fmt.parseISODate(updated)?.timeIntervalSince1970))")
                            }
                            if let cooldown = item.cooldownMs {
                                Text("· 冷却 \(Int(cooldown / 60000)) 分钟")
                            }
                            if let recurrences = item.recurrences, recurrences > 0 {
                                Text("· 复发 \(recurrences) 次")
                            }
                        }
                        .font(.system(size: 10))
                        .foregroundStyle(palette.muted)
                        if item.containsIp == true {
                            CalloutView(tone: "fail", text: "该案例文本包含 IP，已做展示脱敏。连接地址不会被采用，也不应用于任何运行。", symbol: "exclamationmark.triangle")
                        }
                        SectionTitle(symbol: "bolt", "修复剧本")
                        let playbook = item.playbook ?? []
                        if playbook.isEmpty {
                            Text("没有可执行剧本，仅人工建议。")
                                .font(.system(size: 10.5))
                                .foregroundStyle(palette.faint)
                        } else {
                            ForEach(Array(playbook.enumerated()), id: \.offset) { index, step in
                                HStack(alignment: .top, spacing: 6) {
                                    Text("\(index + 1)")
                                        .font(.system(size: 9, weight: .bold, design: .monospaced))
                                        .foregroundStyle(palette.orange)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(step.action ?? "")
                                            .font(.system(size: 11, design: .monospaced))
                                        if let note = step.note, !note.isEmpty {
                                            Text(note)
                                                .font(.system(size: 10))
                                                .foregroundStyle(palette.muted)
                                        }
                                    }
                                }
                            }
                        }
                        if let pre = item.preconditions {
                            SectionTitle(symbol: "lock", "前置条件")
                            Text(pre.compact)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(palette.muted)
                                .textSelection(.enabled)
                        }
                        if let verification = item.verification {
                            SectionTitle(symbol: "checkmark.circle", "验证")
                            Text(verification.compact)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(palette.muted)
                                .textSelection(.enabled)
                        }
                        SectionTitle(symbol: "activity", "故障签名")
                        HStack(spacing: 4) {
                            ForEach(Array((item.checkIds ?? []).enumerated()), id: \.offset) { _, id in
                                Pill(text: id, tone: "muted")
                            }
                        }
                        if let notes = item.notes, !notes.isEmpty {
                            SectionTitle(symbol: "doc.text", "现场备注")
                            Text(notes).font(.system(size: 11))
                        }
                        let caveats = item.caveats ?? []
                        if !caveats.isEmpty {
                            SectionTitle(symbol: "exclamationmark.triangle", "注意事项")
                            ForEach(Array(caveats.enumerated()), id: \.offset) { _, caveat in
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "exclamationmark.triangle").font(.system(size: 9)).foregroundStyle(palette.warn)
                                    Text(caveat).font(.system(size: 10.5))
                                }
                            }
                        }
                    }
                    .padding(16)
                }
                SheetFooter {
                    Button("复制文件路径") { app.copyToPasteboard(item.file ?? item.id) }
                        .btn(.secondary, small: true)
                    Spacer()
                    Button("关闭") { app.sheet = nil }
                        .btn(.ghost)
                }
            }
        }
        .frame(width: 640, height: 600)
        .background(palette.bg)
    }
}
