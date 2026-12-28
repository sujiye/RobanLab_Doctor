import SwiftUI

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
