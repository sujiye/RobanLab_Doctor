import SwiftUI

// MARK: - 修复执行

struct RepairCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let parallel = result.repairParallel {
            parallelCard(parallel)
        } else if let single = result.repair {
            ResultCard(
                symbol: "bolt",
                tone: "orange",
                title: "修复动作",
                sub: "\(single.action ?? "白名单动作") · \(single.status ?? "未知状态")"
            ) {
                CalloutView(
                    tone: single.status == "success" ? "ok" : "info",
                    text: single.status == "dry_run"
                        ? "本次为 dry-run，没有接触机器人。"
                        : (single.status == "success" ? "动作成功，需复检确认整体效果。" : "动作未执行或失败；请查看报告。")
                )
            }
        }
    }

    @ViewBuilder
    private func parallelCard(_ parallel: RepairParallelInfo) -> some View {
        let summary = parallel.summary
        let outcomes = parallel.outcomes ?? []
        ResultCard(
            symbol: "bolt",
            tone: "orange",
            title: "修复执行",
            sub: "\(parallel.mode == "apply" ? "本次为真实执行模式，已通过确认门禁。" : "本次为 dry-run：只做前置检查与计划，没有接触机器人。") · 并发上限 \(parallel.concurrency ?? 1) · 耗时 \(Fmt.duration(parallel.durationMs ?? 0))",
            tools: AnyView(
                HStack(spacing: 4) {
                    if let count = summary?.success, count > 0 { Pill(text: "成功 \(count)", tone: "ok") }
                    if let count = summary?.failed, count > 0 { Pill(text: "失败 \(count)", tone: "fail") }
                    if let count = summary?.blocked, count > 0 { Pill(text: "阻止 \(count)", tone: "warn") }
                    if let count = summary?.manual_required, count > 0 { Pill(text: "人工 \(count)", tone: "blue") }
                    if let count = summary?.dry_run, count > 0 { Pill(text: "DRY-RUN \(count)", tone: "violet") }
                }
            )
        ) {
            VStack(alignment: .leading, spacing: 7) {
                if outcomes.isEmpty {
                    Text("没有进入执行队列的单元。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                } else {
                    ForEach(outcomes) { outcome in
                        outcomeRow(outcome)
                    }
                }
                if result.demo == true {
                    CalloutView(tone: "info", text: "演示结果，不包含真实动作。", symbol: "sparkle")
                }
            }
        }
    }

    private func outcomeRow(_ outcome: RepairOutcome) -> some View {
        let meta = OutcomeMeta.of(outcome.status)
        return HStack(alignment: .top, spacing: 7) {
            Image(systemName: meta.symbol)
                .font(.system(size: 10))
                .foregroundStyle(palette.tone(meta.tone))
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(outcome.unitId ?? outcome.component ?? "未命名单元")
                        .font(.system(size: 11, weight: .medium))
                    Pill(text: meta.label, tone: meta.tone)
                    if let caseId = outcome.caseId {
                        Pill(text: caseId, tone: "blue")
                    }
                }
                HStack(spacing: 8) {
                    Text("来源 \(Labels.source[outcome.executedSource ?? outcome.planSource ?? ""] ?? (outcome.executedSource ?? outcome.planSource ?? "—"))")
                    if let duration = outcome.durationMs, duration > 0 {
                        Text(Fmt.duration(duration))
                    }
                    if let targets = outcome.targets, !targets.isEmpty {
                        Text("目标 \(targets.count) 项")
                    }
                }
                .font(.system(size: 9.5))
                .foregroundStyle(palette.faint)
                if let note = outcome.failureNote, !note.isEmpty {
                    Text(note)
                        .font(.system(size: 10))
                        .foregroundStyle(palette.red)
                }
                let attempts = outcome.attempts ?? []
                if !attempts.isEmpty {
                    HStack(spacing: 4) {
                        ForEach(Array(attempts.prefix(6).enumerated()), id: \.offset) { _, attempt in
                            Pill(
                                text: "\(attempt.action ?? "action") #\(attempt.attempt ?? 1) \(attempt.status ?? "")",
                                tone: attempt.status == "success" ? "ok" : attempt.status == "failed" ? "fail" : "muted"
                            )
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }
}
