import SwiftUI

// MARK: - 卡片容器

struct ResultCard<Content: View>: View {
    @Environment(\.palette) private var palette
    var symbol: String
    var tone: String = "accent"
    var title: String
    var sub: String = ""
    var tools: AnyView?
    @ViewBuilder var content: Content

    init(
        symbol: String,
        tone: String = "accent",
        title: String,
        sub: String = "",
        tools: AnyView? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.symbol = symbol
        self.tone = tone
        self.title = title
        self.sub = sub
        self.tools = tools
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ZStack {
                    Radii.shape(7).fill(palette.tone(tone).opacity(0.12)).frame(width: 26, height: 26)
                    Image(systemName: symbol)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.tone(tone))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: 12.5, weight: .bold))
                        .foregroundStyle(palette.text)
                    if !sub.isEmpty {
                        Text(sub)
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                    }
                }
                Spacer()
                if let tools { tools }
            }
            content
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 10, x: 0, y: 4)
    }
}

// MARK: - 结论总览

struct VerdictCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    private var summary: SummaryInfo { result.summary ?? SummaryInfo() }
    private var status: String { summary.status }

    private var toneColor: Color { palette.tone(status == "ok" ? "ok" : status == "warn" ? "warn" : status == "fail" ? "fail" : "unknown") }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                ZStack {
                    Radii.shape(10).fill(toneColor.opacity(0.14)).frame(width: 44, height: 44)
                    Image(systemName: statusIcon)
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(toneColor)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(Labels.verdictText(summary))
                        .font(.system(size: 19, weight: .black))
                        .foregroundStyle(palette.text)
                    Text(Labels.verdictSub(summary))
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                        .lineSpacing(2)
                    HStack(spacing: 5) {
                        if result.demo == true { Pill(text: "演示", tone: "violet", symbol: "sparkle") }
                        if let time = result.probe?.time {
                            Pill(text: time, tone: "muted", symbol: "clock")
                        }
                        Pill(text: "只读证据", tone: "accent", symbol: "lock")
                        Pill(text: "\(summary.total) 项检查", tone: "muted")
                    }
                    .padding(.top, 2)
                }
                Spacer()
            }
            segmentBar
            HStack(spacing: 0) {
                statCell("OK", summary.ok, palette.ok)
                statCell("WARN", summary.warn, palette.warn)
                statCell("FAIL", summary.fail, palette.red)
                statCell("UNKNOWN", summary.unknown, palette.unknown)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .overlay(alignment: .leading) {
            Capsule().fill(toneColor).frame(width: 3).padding(.vertical, 10)
        }
        .shadow(color: palette.text.opacity(0.10), radius: 10, x: 0, y: 4)
    }

    private var statusIcon: String {
        switch status {
        case "ok": return "checkmark.shield"
        case "warn": return "exclamationmark.triangle"
        case "fail": return "xmark.circle"
        default: return "questionmark.circle"
        }
    }

    private var segmentBar: some View {
        GeometryReader { geo in
            HStack(spacing: 2) {
                if summary.total > 0 {
                    segment(width: geo.size.width * CGFloat(summary.ok ?? 0) / CGFloat(summary.total), color: palette.ok)
                    segment(width: geo.size.width * CGFloat(summary.warn ?? 0) / CGFloat(summary.total), color: palette.warn)
                    segment(width: geo.size.width * CGFloat(summary.fail ?? 0) / CGFloat(summary.total), color: palette.red)
                    segment(width: geo.size.width * CGFloat(summary.unknown ?? 0) / CGFloat(summary.total), color: palette.unknown)
                }
            }
        }
        .frame(height: 7)
        .background(palette.panelAlt, in: Capsule())
    }

    private func segment(width: CGFloat, color: Color) -> some View {
        Capsule().fill(color).frame(width: max(0, width - 2))
    }

    private func statCell(_ label: String, _ value: Int?, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Circle().fill(color).frame(width: 5, height: 5)
                Text(label)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(palette.muted)
            }
            Text("\(value ?? 0)")
                .font(.system(size: 18, weight: .bold, design: .monospaced))
                .foregroundStyle(color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.small))
        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 0.5))
    }
}

// MARK: - 检查明细

struct ChecksCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData
    @State private var expanded = false

    private var checks: [CheckItem] { result.checks ?? [] }
    private var summary: SummaryInfo { result.summary ?? SummaryInfo() }

    private var sorted: [CheckItem] {
        checks.sorted { a, b in
            let ra = rank(a.status), rb = rank(b.status)
            if ra != rb { return ra < rb }
            return a.id < b.id
        }
    }

    private func rank(_ status: String?) -> Int {
        switch status {
        case "fail": return 0
        case "warn": return 1
        case "unknown": return 2
        case "ok": return 3
        default: return 4
        }
    }

    private var visibleChecks: [CheckItem] {
        if expanded { return sorted }
        let abnormal = sorted.filter { $0.status != "ok" }.count
        let visible = abnormal + (abnormal > 0 ? 3 : min(6, sorted.count))
        return Array(sorted.prefix(visible))
    }

    var body: some View {
        ResultCard(
            symbol: "waveform.path.ecg",
            title: "检查明细",
            sub: "异常优先 · \(checks.count) 项只读检查\(result.demo == true ? " · 演示证据" : "")",
            tools: AnyView(
                HStack(spacing: 4) {
                    Pill(text: "\(summary.ok ?? 0)", tone: "ok")
                    Pill(text: "\(summary.warn ?? 0)", tone: "warn")
                    Pill(text: "\(summary.fail ?? 0)", tone: "fail")
                    Pill(text: "\(summary.unknown ?? 0)", tone: "unknown")
                }
            )
        ) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(visibleChecks) { check in
                    checkRow(check)
                }
                if sorted.count > visibleChecks.count || expanded {
                    Button(expanded ? "收起" : "展开其余 \(sorted.count - visibleChecks.count) 项") {
                        expanded.toggle()
                    }
                    .btn(.ghost, small: true)
                }
            }
        }
    }

    private func checkRow(_ check: CheckItem) -> some View {
        let meta = CheckMeta.of(check.status)
        return HStack(alignment: .top, spacing: 7) {
            Image(systemName: meta.symbol)
                .font(.system(size: 10))
                .foregroundStyle(palette.tone(meta.tone))
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(check.id)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(palette.text)
                    Pill(text: meta.label, tone: meta.tone)
                }
                if let detail = check.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.muted)
                        .lineSpacing(2)
                }
                if check.status != "ok", let evidence = check.evidence, evidence != .null {
                    Text(Fmt.truncate(evidence.compact, 220))
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .padding(.top, 1)
                        .textSelection(.enabled)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

// MARK: - 归因与建议

struct DiagnosisCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    private var findings: [Finding] { result.findings ?? [] }
    private var hypotheses: [Hypothesis] { result.hypotheses ?? [] }
    private var needs: [String] { result.needsUserInput ?? [] }

    var body: some View {
        ResultCard(
            symbol: "sparkles",
            tone: "violet",
            title: "归因与建议",
            sub: "\(findings.count) 条发现 · \(hypotheses.count) 个候选原因 · \(needs.count) 个待确认"
        ) {
            VStack(alignment: .leading, spacing: 10) {
                if !findings.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        SectionTitle(symbol: "activity", "发现")
                        ForEach(findings.prefix(12)) { finding in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Pill(text: Labels.severity[finding.severity ?? ""] ?? (finding.severity ?? "未知"), tone: finding.severity == "fail" ? "fail" : finding.severity == "warn" ? "warn" : "muted")
                                    Text(finding.id)
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(palette.muted)
                                    Text("\(finding.category ?? "other") · \(finding.confidence ?? "low")")
                                        .font(.system(size: 9.5))
                                        .foregroundStyle(palette.faint)
                                }
                                Text(finding.statement ?? "")
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.text)
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                        }
                    }
                }
                if !hypotheses.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        SectionTitle(symbol: "sparkles", "候选原因")
                        ForEach(hypotheses.prefix(10)) { hypothesis in
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(hypothesis.id ?? "hypothesis")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(palette.muted)
                                    Pill(text: "置信度 \(hypothesis.confidence ?? "low")", tone: "muted")
                                }
                                Text(hypothesis.statement ?? "")
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.text)
                                if let evidence = hypothesis.evidence, !evidence.isEmpty {
                                    HStack(spacing: 4) {
                                        ForEach(Array(evidence.prefix(6).enumerated()), id: \.offset) { _, value in
                                            Pill(text: String(value), tone: "muted")
                                        }
                                    }
                                }
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                        }
                    }
                }
                if !needs.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionTitle(symbol: "questionmark.circle", "还需要你确认")
                        ForEach(Array(needs.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .top, spacing: 6) {
                                Image(systemName: "exclamationmark.triangle")
                                    .font(.system(size: 9))
                                    .foregroundStyle(palette.warn)
                                    .padding(.top, 2)
                                Text(item)
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.text)
                            }
                        }
                    }
                }
            }
        }
    }
}

// MARK: - 修复计划

struct PlanCardView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let data: RunData
    let run: RunRecord?

    private var plans: [RepairPlan] { data.plans ?? [] }
    private var summary: PlanSummary? { data.planSummary }
    private var ready: [RepairPlan] { plans.filter { $0.status == "ready" } }
    private var manual: [RepairPlan] { plans.filter { $0.status == "manual" } }
    private var blocked: [RepairPlan] { plans.filter { $0.status == "blocked" } }
    private var lookups: [KbLookup] { data.kbLookups ?? [] }
    private var recurrences: [JSONValue] { data.recurrences ?? [] }
    private var demo: Bool { data.demo == true || run?.demo == true }
    private var safetyBlocked: Bool { data.safety?.approved == false }

    private var planFresh: Bool {
        app.activeSession?.lastPlan?.isFresh == true
    }

    private var canExecute: Bool {
        !ready.isEmpty && !demo && app.activeSession?.robot != nil && !safetyBlocked && planFresh
    }

    private var disabledReason: String {
        if canExecute { return "" }
        if demo { return "演示模式不会执行真实修复" }
        if safetyBlocked { return "安全审查未通过" }
        if app.activeSession?.robot == nil { return "先连接机器人并在 20 分钟内运行一次只读计划" }
        if !planFresh { return "计划已消费或超过 20 分钟，需要重新运行只读计划" }
        return "当前计划没有可自动执行的单元"
    }

    private var kbHits: Int {
        lookups.filter { $0.matched == true }.count
    }

    var body: some View {
        ResultCard(
            symbol: "book",
            tone: "violet",
            title: "修复计划",
            sub: summary.map {
                "\($0.units ?? plans.count) 个单元 · \($0.ready ?? ready.count) 可执行 · \($0.manual ?? manual.count) 人工 · \($0.blocked ?? blocked.count) 阻止 · \(kbHits) 条知识库命中"
            } ?? "\(plans.count) 个单元",
            tools: AnyView(
                (summary?.kbHits ?? 0) > 0
                    ? AnyView(Pill(text: "KB \(summary?.kbHits ?? 0)", tone: "blue", symbol: "book"))
                    : AnyView(EmptyView())
            )
        ) {
            VStack(alignment: .leading, spacing: 9) {
                table
                actionArea
                Text("知识库只提供“故障签名 → 修复剧本”，动作必须命中白名单；任何真实执行都会先在服务端复核计划与安全审查。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private var table: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("组件 / 检查项").frame(maxWidth: .infinity, alignment: .leading)
                Text("严重度").frame(width: 52, alignment: .leading)
                Text("知识库匹配").frame(width: 132, alignment: .leading)
                Text("来源").frame(width: 62, alignment: .leading)
                Text("状态").frame(width: 56, alignment: .leading)
            }
            .font(.system(size: 9, weight: .semibold))
            .textCase(.uppercase)
            .tracking(0.4)
            .foregroundStyle(palette.faint)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(palette.panelAlt)
            ForEach(plans) { plan in
                planRow(plan)
                Rectangle().fill(palette.line.opacity(0.6)).frame(height: 0.5)
            }
        }
        .clipShape(Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    private func planRow(_ plan: RepairPlan) -> some View {
        let lookup = lookups.first { $0.unitId == plan.unitId }
        let caseId = plan.caseId ?? lookup?.matchedCaseId
        let caseTitle = plan.caseTitle ?? lookup?.matchedTitle
        let score = plan.score ?? lookup?.score
        let checks = (plan.unit?.checks ?? plan.checks ?? []).joined(separator: ", ")
        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(plan.title ?? plan.unitId)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(palette.text)
                    .lineLimit(2)
                Text(checks.isEmpty ? plan.unitId : checks)
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Pill(text: Labels.severity[plan.severity ?? ""] ?? (plan.severity ?? "—"), tone: plan.severity == "fail" ? "fail" : plan.severity == "warn" ? "warn" : "muted")
                .frame(width: 52, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                if let caseId {
                    Text(caseTitle ?? caseId)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.blue)
                        .lineLimit(1)
                    Text("score \(Fmt.number(score, digits: 2))\(plan.recurrence == true ? " · 复发" : "")")
                        .font(.system(size: 8.5, design: .monospaced))
                        .foregroundStyle(palette.faint)
                } else {
                    Text("未命中")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
            }
            .frame(width: 132, alignment: .leading)
            Pill(text: Labels.source[plan.source ?? ""] ?? (plan.source ?? "—"), tone: "muted")
                .frame(width: 62, alignment: .leading)
            Pill(
                text: Labels.planStatus[plan.status ?? ""] ?? (plan.status ?? "—"),
                tone: plan.status == "ready" ? "accent" : plan.status == "blocked" ? "fail" : "blue"
            )
            .frame(width: 56, alignment: .leading)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .help(plan.reason ?? plan.advice ?? "")
    }

    @ViewBuilder
    private var actionArea: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !ready.isEmpty {
                HStack(spacing: 6) {
                    Pill(text: "真实执行需二次确认", tone: "orange", symbol: "bolt")
                    Text("\(ready.count) 个单元可自动执行；先 dry-run，确认后再动机器人。")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.muted)
                    Spacer()
                    Button("运行完整 dry-run") {
                        app.startActionRun(action: "workflow", mode: "auto")
                    }
                    .btn(.secondary, small: true)
                    .disabled(app.hasRunningRun)
                    Button("确认执行修复…") {
                        app.requestApproval()
                    }
                    .btn(.amber, small: true)
                    .disabled(!canExecute)
                    .help(disabledReason)
                }
            }
            if !manual.isEmpty {
                Pill(text: "\(manual.count) 个单元只能人工处理", tone: "blue")
                ForEach(manual.prefix(3)) { plan in
                    Text("\(plan.title ?? plan.unitId)：\(plan.reason ?? "需要人工检查。")")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.muted)
                }
                if manual.count > 3 {
                    Text("还有 \(manual.count - 3) 个单元，详见计划或报告。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
            }
            if !blocked.isEmpty {
                Pill(text: "\(blocked.count) 个单元被阻止", tone: "fail")
                ForEach(blocked.prefix(3)) { plan in
                    Text(plan.reason ?? "安全前置条件不满足或处于冷却期。")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.muted)
                }
            }
            if !recurrences.isEmpty {
                CalloutView(tone: "fail", text: "检测到冷却期复发。相同故障在修复后短时间复发，本次不会自动重启，请先检查线缆/供电/接口。", symbol: "exclamationmark.triangle")
            }
            if demo {
                CalloutView(tone: "info", text: "演示模式。以上是真实规则与知识库对合成证据的结果；不会执行修复，也不能点“确认执行”。", symbol: "sparkle")
            }
            if safetyBlocked, let safety = data.safety {
                let reasons = (safety.violations ?? []).map { "\($0.action ?? "动作")：\($0.reason ?? "")" }.joined(separator: "；")
                CalloutView(tone: "fail", text: "安全审查未通过。\(reasons.isEmpty ? "存在未授权或禁止动作。" : reasons)", symbol: "shield")
            }
        }
    }
}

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

// MARK: - 修复后复检

struct VerifyCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let verify = result.verify {
            let ok = verify.verified == true
            let changes = verify.changes ?? []
            ResultCard(
                symbol: ok ? "checkmark.shield" : "exclamationmark.triangle",
                tone: ok ? "accent" : "fail",
                title: "修复后复检",
                sub: "\(ok ? "目标检查项全部通过" : "目标检查项仍未全部通过") · 前后对比",
                tools: AnyView(Pill(text: ok ? "PASS" : "FAIL", tone: ok ? "ok" : "fail"))
            ) {
                VStack(alignment: .leading, spacing: 6) {
                    if !changes.isEmpty {
                        VStack(spacing: 0) {
                            HStack {
                                Text("检查项").frame(maxWidth: .infinity, alignment: .leading)
                                Text("修复前").frame(width: 70, alignment: .leading)
                                Text("修复后").frame(width: 70, alignment: .leading)
                            }
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(palette.faint)
                            .padding(.vertical, 4)
                            .padding(.horizontal, 6)
                            .background(palette.panelAlt)
                            ForEach(changes) { change in
                                HStack {
                                    Text(change.id)
                                        .font(.system(size: 10, design: .monospaced))
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Pill(text: Labels.severity[change.before ?? ""] ?? (change.before ?? "—"), tone: change.before == "fail" ? "fail" : change.before == "warn" ? "warn" : "muted")
                                        .frame(width: 70, alignment: .leading)
                                    Pill(text: Labels.severity[change.after ?? ""] ?? (change.after ?? "—"), tone: change.after == "ok" ? "ok" : change.after == "fail" ? "fail" : "muted")
                                        .frame(width: 70, alignment: .leading)
                                }
                                .padding(.vertical, 4)
                                .padding(.horizontal, 6)
                            }
                        }
                        .clipShape(Radii.shape(Radii.small))
                        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                    }
                    if !ok {
                        Text("复检未通过时，本次修复不会被记为“有效经验”。")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
            }
        }
    }
}

// MARK: - 安全审查

struct SafetyCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let safety = result.safety {
            let approved = safety.approved == true
            let rules = safety.rules
            let violations = safety.violations ?? []
            let motion = safety.motionActions ?? []
            let actions = safety.actions ?? []
            ResultCard(
                symbol: "shield",
                tone: approved ? "accent" : "fail",
                title: "安全审查",
                sub: "每次运行前由代码重新读取 ATTENTION",
                tools: AnyView(Pill(text: approved ? "APPROVED" : "BLOCKED", tone: approved ? "ok" : "fail"))
            ) {
                VStack(alignment: .leading, spacing: 8) {
                    VStack(spacing: 4) {
                        KVRow(key: "规则文件", value: shortPath(rules?.path), mono: true)
                        KVRow(key: "SHA-256", value: String((rules?.sha256 ?? "").prefix(24)) + ((rules?.sha256 ?? "").isEmpty ? "" : "…"), mono: true)
                        KVRow(key: "读取时间", value: rules?.loadedAt.map { Fmt.dateTime(iso: $0) } ?? "—")
                        KVRow(key: "执行模式", value: safety.execute == true ? "真实执行" : "计划 / dry-run")
                    }
                    if !motion.isEmpty {
                        CalloutView(tone: "warn", text: "包含 \(motion.count) 个运动动作。必须逐次批准并给出立即停止方式。", symbol: "exclamationmark.triangle")
                    }
                    if !actions.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            SectionTitle(symbol: "lock", "动作分类")
                            ForEach(Array(actions.prefix(8).enumerated()), id: \.offset) { _, item in
                                HStack(spacing: 6) {
                                    Text(item.action ?? "")
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundStyle(palette.text)
                                    Spacer()
                                    if item.forbidden == true {
                                        Pill(text: "禁止", tone: "fail")
                                    } else if item.motion == true {
                                        Pill(text: "运动", tone: "orange")
                                    } else if item.allowed == true {
                                        Pill(text: "允许", tone: "ok")
                                    } else {
                                        Pill(text: "未授权", tone: "warn")
                                    }
                                }
                            }
                        }
                    }
                    if !violations.isEmpty {
                        let text = violations.map { "\($0.action ?? "动作")：\($0.reason ?? "")" }.joined(separator: "；")
                        CalloutView(tone: "fail", text: "违规 \(violations.count) 项：\(text)", symbol: "xmark.circle")
                    }
                }
            }
        }
    }

    private func shortPath(_ path: String?) -> String {
        let components = (path ?? "ATTENTION/ATTENTION.md").split(separator: "/")
        return components.suffix(2).joined(separator: "/")
    }
}

// MARK: - 知识库写入

struct KBWriteCardView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let write = result.kbWrite {
            let skipped = write.skipped == true
            ResultCard(
                symbol: "book",
                tone: "violet",
                title: "知识库经验",
                sub: skipped ? "本次未写入" : "成功/失败经验已记录（写入前自动 IP 脱敏）",
                tools: AnyView(
                    Button("查看") { app.navigate(.kb) }
                        .btn(.ghost, small: true)
                )
            ) {
                if skipped {
                    CalloutView(tone: "info", text: write.reason ?? "本次没有写入知识库。", symbol: "info.circle")
                } else {
                    VStack(spacing: 4) {
                        KVRow(key: "新增事件", value: "\(write.eventsWritten ?? 0)", mono: true)
                        KVRow(key: "新案例", value: "\(write.casesWritten ?? 0)", mono: true)
                        KVRow(key: "更新案例", value: "\(write.casesUpdated ?? 0)", mono: true)
                    }
                }
            }
        }
    }
}

// MARK: - 报告

struct ReportCardView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let path: String

    var body: some View {
        ResultCard(symbol: "doc.text", tone: "blue", title: "诊断报告", sub: "Markdown 已写入本地报告目录") {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    app.openArtifact(path: path)
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "doc.text")
                            .foregroundStyle(palette.blue)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(Fmt.fileName(path))
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(palette.text)
                            Text(path)
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9))
                            .foregroundStyle(palette.faint)
                    }
                    .padding(8)
                    .background(palette.panelAlt, in: Radii.shape(Radii.control))
                    .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                    .contentShape(Radii.shape(Radii.control))
                }
                .buttonStyle(.plain)
                HStack(spacing: 6) {
                    Button("在报告中查看") {
                        app.route = .reports
                        Task {
                            await app.loadReports()
                            await app.loadReport(id: path)
                        }
                    }
                    .btn(.secondary, small: true)
                    Button("复制路径") { app.copyToPasteboard(path) }
                        .btn(.ghost, small: true)
                    Spacer()
                    Text(path)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .lineLimit(1)
                }
            }
        }
    }
}

// MARK: - 分发器

struct ResultCardsView: View {
    @EnvironmentObject var app: AppState
    let result: RunData
    let run: RunRecord?

    private var isVisual: Bool { result.general != nil }

    private var hasDiagnosis: Bool {
        result.findings != nil || result.hypotheses != nil || result.needsUserInput != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if result.demo == true {
                CalloutView(
                    tone: "warn",
                    text: "演示运行。证据是合成的，规则与知识库是真实的；没有连接机器人，也不会写报告或知识库。",
                    symbol: "sparkle"
                )
            }
            if result.summary != nil {
                VerdictCardView(result: result)
            }
            if let checks = result.checks, !checks.isEmpty {
                ChecksCardView(result: result)
            }
            if hasDiagnosis {
                DiagnosisCardView(result: result)
            }
            if result.plans != nil || result.planSummary != nil {
                PlanCardView(data: result, run: run)
            }
            if result.repairParallel != nil || result.repair != nil {
                RepairCardView(result: result)
            }
            if result.verify != nil {
                VerifyCardView(result: result)
            }
            if !isVisual, result.safety != nil {
                SafetyCardView(result: result)
            }
            if result.kbWrite != nil {
                KBWriteCardView(result: result)
            }
            if result.calibration != nil {
                CalibrationCardsView(result: result)
            }
            if result.general != nil {
                VisualCardsView(result: result)
            }
            if result.jointIdentify != nil {
                JointIdentifyCardView(result: result)
            }
            if isVisual, result.safety != nil {
                SafetyCardView(result: result)
            }
            if let path = result.reportPath {
                ReportCardView(path: path)
            }
        }
    }
}
