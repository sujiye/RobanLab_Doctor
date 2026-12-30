import SwiftUI

// MARK: - 页面入口

struct MotionTestPage: View {
    @EnvironmentObject var app: AppState

    var body: some View {
        ScrollView {
            MotionPageContent()
        }
        .task { await app.loadMotion() }
    }
}

/// 运动测试页面主体（无 ScrollView 包裹，便于 ImageRenderer 离屏冒烟渲染）。
struct MotionPageContent: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var m: MotionState { app.motion }
    @State private var showSuspension = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            InspectSubNav()
            header
            if let registry = m.registry {
                realRunCard(registry)
                stats(registry)
                if let error = m.error, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                HStack(alignment: .top, spacing: 12) {
                    faultPanel(registry)
                        .frame(maxWidth: .infinity)
                    jointPanel(registry)
                        .frame(width: 376)
                }
                casePanel(registry)
                planPanel()
                if m.preparing {
                    PanelBox {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("正在生成预演计划…")
                                .font(.system(size: 11))
                                .foregroundStyle(palette.muted)
                        }
                    }
                }
                if let prepared = m.prepared {
                    preparedPanel(prepared)
                } else if let error = m.executeError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if let record = m.record {
                    recordPanel(record, registry: registry)
                }
                historyPanel()
            } else if m.loading {
                PanelBox {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在加载标准运动测试目录…")
                            .font(.system(size: 11.5))
                            .foregroundStyle(palette.muted)
                    }
                }
            } else {
                PanelBox {
                    VStack(spacing: 10) {
                        EmptyStateView(
                            symbol: "figure.run",
                            title: "运动测试目录未能加载",
                            detail: "请确认本地客户端服务已启动，然后刷新目录。"
                        )
                        if let error = m.error, !error.isEmpty {
                            CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                        }
                        Button("重新加载") {
                            Task { await app.loadMotion(force: true) }
                        }
                        .btn(.primary, small: true)
                    }
                }
            }
        }
        .padding(18)
        .frame(maxWidth: 1180, alignment: .leading)
        .frame(maxWidth: .infinity)
        .onChange(of: m.prepared?.motionPlanId) { _ in
            showSuspension = m.prepared != nil && app.motionRequiresSuspension(for: m.prepared!)
        }
        .onChange(of: app.motion.observation.notes) { value in
            if value.count > 2000 {
                app.motion.observation.notes = String(value.prefix(2000))
            }
        }
    }

    private var header: some View {
        PageHeaderView(
            kicker: "MOTION TEST",
            title: "运动测试",
            desc: "标准 22 关节测试目录：先用通俗原话隔离故障关节，再生成降级验机队列；每次执行前都必须完成预演轨迹核对、逐次审批与立即停止方式，悬吊场景还需逐项确认安全检查。模型只会打开本页或填入建议，不能代替你批准或执行运动。",
            trailing: AnyView(
                Button(m.loading ? "刷新中…" : "刷新目录") {
                    Task { await app.loadMotion(force: true) }
                }
                .btn(.secondary, small: true)
                .disabled(m.loading)
            )
        )
    }

    // MARK: - 实机运行（始终可见的连接入口、模式切换、四步指引与执行中取消条）

    private var readyToExecute: Bool {
        guard let prepared = m.prepared else { return false }
        let a = m.approval
        guard a.confirm, a.motionApproved, a.previewConfirmed, a.operatorPresent, a.workspaceClear, a.supportConfirmed else {
            return false
        }
        if app.motionRequiresCommissioning(for: prepared) && !a.commissioningApproved { return false }
        if app.motionRequiresSuspension(for: prepared) {
            let keys = app.motionSuspensionKeys(for: prepared)
            if keys.isEmpty { return false }
            if keys.contains(where: { a.suspension[$0] != true }) { return false }
        }
        return !a.stopPlan.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func shortCaseTitle(_ testId: String) -> String {
        if let item = m.registry?.allCases.first(where: { $0.testId == testId }) {
            let title = item.displayTitle
            if !title.isEmpty, title != testId { return title }
        }
        if let title = m.casePreview?.testCase?.displayTitle, m.selectedCaseId == testId,
           !title.isEmpty, title != testId {
            return title
        }
        return testId
    }

    private var executingTitleText: String {
        let id = m.executingTestId ?? ""
        let base = id.isEmpty ? "当前计划" : "\(shortCaseTitle(id))（\(id)）"
        var text = "正在执行运动测试：\(base)"
        if m.cancelState == "cancel_requested" { text += " · 已发出取消请求，等待停止…" }
        return text
    }

    private struct RealStep {
        let no: String
        let title: String
        let sub: String
        let done: Bool
        let active: Bool
    }

    private func realSteps(connected: Bool, robotCount: Int) -> [RealStep] {
        let preparedDone = m.prepared != nil || m.executing || m.record != nil
        let approvedDone = m.prepared != nil && readyToExecute
        let recordDone = m.record != nil
        return [
            RealStep(
                no: "1", title: "连接机器人",
                sub: connected ? "已连接 \(robotCount) 台" : "填写当前 IP 并验证 SSH",
                done: connected, active: !connected
            ),
            RealStep(
                no: "2", title: "选择用例并生成预演",
                sub: m.prepared != nil ? "预演计划已就绪" : "在下方 ① 选择用例，② 生成预演",
                done: preparedDone, active: connected && !preparedDone
            ),
            RealStep(
                no: "3", title: "逐项审批并填停机方式",
                sub: approvedDone ? "审批已齐全" : "勾选全部审批项 + 立即停止方式",
                done: approvedDone, active: connected && preparedDone && !approvedDone && !recordDone
            ),
            RealStep(
                no: "4", title: "执行并回填观察",
                sub: recordDone ? "已生成评估记录" : "现场监护下执行",
                done: recordDone, active: m.executing
            )
        ]
    }

    private func stepColor(_ step: RealStep) -> Color {
        if step.done { return palette.ok }
        if step.active { return palette.accent }
        return palette.muted
    }

    private func realRunCard(_ registry: MotionRegistry) -> some View {
        let robots = app.activeSession?.robots ?? []
        let connected = !robots.isEmpty
        let steps = realSteps(connected: connected, robotCount: robots.count)
        return PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    SectionTitle(symbol: "wifi", "实机运行")
                    Spacer()
                    Button(connected ? "管理连接" : "连接机器人") {
                        app.openConnect()
                    }
                    .btn(connected ? .secondary : .primary, small: true)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), spacing: 6)], alignment: .leading, spacing: 6) {
                    Pill(
                        text: connected
                            ? "已连接 \(robots.count) 台 · 主 \(robots.first?.displayAlias ?? "robot-1")"
                            : "未连接机器人",
                        tone: connected ? "ok" : "warn"
                    )
                    ForEach(Array(robots.enumerated()), id: \.offset) { index, robot in
                        Pill(
                            text: "\(robot.displayAlias) · \(robot.host)\(index == 0 ? "（主）" : "")",
                            tone: index == 0 ? "ok" : "blue"
                        )
                    }
                }
                HStack(spacing: 6) {
                    Text("执行模式")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    Button("仿真演练") {
                        app.setMotionMode("simulate")
                    }
                    .btn(m.mode == "simulate" ? .primary : .secondary, small: true)
                    Button("实机运行") {
                        app.setMotionMode("remote")
                    }
                    .btn(m.mode == "remote" ? .amber : .secondary, small: true)
                    Spacer(minLength: 0)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 6)], alignment: .leading, spacing: 6) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                        HStack(alignment: .top, spacing: 6) {
                            Text(step.done ? "✓" : step.no)
                                .font(.system(size: 13, weight: .bold))
                                .foregroundStyle(stepColor(step))
                                .frame(minWidth: 14, alignment: .leading)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(step.title)
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .foregroundStyle(palette.text)
                                Text(step.sub)
                                    .font(.system(size: 10))
                                    .foregroundStyle(palette.faint)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(stepColor(step).opacity(0.10), in: Radii.shape(6))
                        .overlay(Radii.shape(6).stroke(stepColor(step).opacity(0.45), lineWidth: 1))
                    }
                }
                if m.executing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(executingTitleText)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(palette.text)
                        Spacer()
                        Button(m.canceling ? "正在中止…" : "立即取消运动") {
                            Task { await app.cancelMotion() }
                        }
                        .btn(.danger, small: true)
                        .disabled(!m.executing || m.canceling)
                    }
                    .padding(9)
                    .background(palette.red.opacity(0.10), in: Radii.shape(8))
                    .overlay(Radii.shape(8).stroke(palette.red, lineWidth: 1))
                }
            }
        }
    }

    private func stats(_ registry: MotionRegistry) -> some View {
        let cases = registry.allCases
        let approved = cases.filter { MotionTestOptions.isHardwareApproved($0.lifecycle) }.count
        let highRisk = cases.filter { $0.requiresSuspension == true }.count
        return HStack(spacing: 8) {
            StatTile(
                label: "标准用例",
                value: "\(cases.count)",
                sub: "\(approved) 个实机已批准 · \(highRisk) 个需悬吊"
            )
            StatTile(
                label: "关节",
                value: "\(registry.allJoints.count)",
                sub: "\(Set(registry.allJoints.compactMap(\.group)).count) 个分组 · 映射 v\(registry.mappingVersion ?? 0)"
            )
            StatTile(
                label: "当前隔离关节",
                value: m.selectedJoints.isEmpty ? "无" : "\(m.selectedJoints.count) 个",
                sub: m.selectedJoints.isEmpty ? "未确认故障关节" : MotionTestOptions.jointList(m.selectedJoints)
            )
            StatTile(
                label: "历史执行",
                value: "\(m.executions.count + m.persistedExecutions.count)",
                sub: m.record.map { "当前：\(MotionTestOptions.verdictLabel($0.effectiveVerdict))" } ?? "未选择执行记录"
            )
        }
    }

    // MARK: - 1. 故障描述与关节隔离

    private func faultPanel(_ registry: MotionRegistry) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(
                    symbol: "bandage",
                    "1 · 故障描述与关节隔离",
                    trailing: AnyView(Pill(text: "自然语言", tone: "violet"))
                )
                Text("示例：右胳膊平举抬不起来，左膝盖弯不了。规则解析无需模型 Key；有歧义或未识别片段会提示人工核对。")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.faint)
                if let symptoms = registry.symptomCatalog, !symptoms.isEmpty {
                    symptomChips(Array(symptoms.prefix(12)))
                }
                TextEditor(text: $app.motion.faultText)
                    .font(.system(size: 11.5))
                    .scrollContentBackground(.hidden)
                    .frame(height: 62)
                    .padding(6)
                    .background(palette.panel, in: Radii.shape(Radii.control))
                    .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                HStack(alignment: .bottom, spacing: 8) {
                    LabeledField("支撑模式") {
                        Picker("", selection: supportModeBinding) {
                            ForEach(MotionTestOptions.supportModes, id: \.0) { value, label in
                                Text(label).tag(value)
                            }
                        }
                        .labelsHidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    LabeledField("解析方式") {
                        Picker("", selection: $app.motion.faultLlmMode) {
                            ForEach(MotionTestOptions.llmModes, id: \.0) { value, label in
                                Text(label).tag(value)
                            }
                        }
                        .labelsHidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                Toggle("确认后把有效的隔离关节写入实验室台账（disabledJointIds）", isOn: $app.motion.saveToFleet)
                    .toggleStyle(.checkbox)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
                HStack(spacing: 6) {
                    Button(m.faultParsing ? "解析中…" : "解析故障关节") {
                        Task { await app.parseMotionFaults() }
                    }
                    .btn(.secondary, small: true)
                    .disabled(m.faultParsing || m.confirming || m.faultText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                    Button(m.confirming ? "确认中…" : "确认隔离并生成方案") {
                        Task { await app.confirmMotionFaults() }
                    }
                    .btn(.primary, small: true)
                    .disabled(m.confirming || m.selectedJoints.isEmpty)

                    if m.confirmation != nil || !m.selectedJoints.isEmpty {
                        Button("清除临时隔离") {
                            Task { await app.clearMotionConfirmation() }
                        }
                        .btn(.ghost, small: true)
                        .disabled(m.confirming)
                    }
                    Spacer()
                    if m.faultParsing || m.confirming {
                        ProgressView().controlSize(.small)
                    }
                }
                if let error = m.faultError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if let draft = m.faultDraft {
                    draftCard(draft)
                }
                if let confirmation = m.confirmation {
                    confirmationCard(confirmation)
                }
            }
        }
    }

    private func symptomChips(_ items: [MotionSymptom]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 108), spacing: 4)], alignment: .leading, spacing: 4) {
            ForEach(items) { item in
                Button {
                    let text = item.displayText
                    let trimmed = app.motion.faultText.trimmingCharacters(in: .whitespacesAndNewlines)
                    app.motion.faultText = trimmed.isEmpty ? text : trimmed + "，" + text
                } label: {
                    Text(item.chipLabel)
                        .font(.system(size: 9.5, weight: .medium))
                        .lineLimit(1)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .foregroundStyle(palette.text)
                        .background(palette.panelAlt, in: Radii.shape(Radii.small))
                        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .help("点击填入故障描述：\(item.displayText)")
            }
        }
    }

    private func draftCard(_ draft: MotionFaultDraft) -> some View {
        let candidates = draft.candidateJoints
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Text("解析结果")
                    .font(.system(size: 11, weight: .semibold))
                Pill(text: draftStatusLabel(draft.status), tone: draft.needsClarification == true ? "warn" : "accent")
                Pill(text: sourceLabel(draft.source), tone: draft.source == "hybrid" ? "violet" : "muted")
                if draft.llmUsed == true { Pill(text: "LLM", tone: "blue") }
                Spacer()
                if let id = draft.draftId, !id.isEmpty {
                    Text("草稿 \(String(id.prefix(10)))")
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                }
            }
            if let summary = draft.llmSummary, !summary.isEmpty {
                Text(summary)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
            }
            if let reason = draft.fallbackReason, !reason.isEmpty {
                Text("模型未参与：\(reason)")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
            HStack(alignment: .top, spacing: 4) {
                Text("建议隔离")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(palette.muted)
                Text(MotionTestOptions.jointList(draft.resolvedJointIds ?? []))
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                Spacer()
                if let merged = draft.mergedDisabledJointIds, !merged.isEmpty {
                    Text("合并台账/草稿：\(MotionTestOptions.jointList(merged))")
                        .font(.system(size: 9))
                        .foregroundStyle(palette.faint)
                }
            }
            if let matches = draft.matches, !matches.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(matches.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .top, spacing: 5) {
                            Pill(text: "J\(item.id ?? 0)", tone: "warn")
                            VStack(alignment: .leading, spacing: 1) {
                                Text([item.plainName, item.symptom].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(.system(size: 10.5, weight: .medium))
                                if let text = matchDetail(item) {
                                    Text(text)
                                        .font(.system(size: 9.5))
                                        .foregroundStyle(palette.muted)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
            if !candidates.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("候选关节（点击加入 / 移除隔离）：")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: 4)], alignment: .leading, spacing: 4) {
                        ForEach(candidates) { candidate in
                            candidateChip(candidate)
                        }
                    }
                }
            }
            let groups = (draft.ambiguous ?? []) + (draft.disagreements ?? [])
            ForEach(groups) { group in
                VStack(alignment: .leading, spacing: 3) {
                    if let question = group.question, !question.isEmpty {
                        Text("需要澄清：\(question)")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(palette.amber)
                    }
                    if let clause = group.clause, !clause.isEmpty {
                        Text("原话：\(clause)")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.muted)
                    }
                    if let candidates = group.candidates, !candidates.isEmpty {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: 4)], alignment: .leading, spacing: 4) {
                            ForEach(candidates) { candidate in
                                candidateChip(candidate)
                            }
                        }
                    }
                }
            }
            if !draftJsonTexts(draft.excluded).isEmpty {
                draftNote("已排除片段", draftJsonTexts(draft.excluded).joined(separator: "；"))
            }
            if !draftJsonTexts(draft.repairedSuggestions).isEmpty {
                draftNote("修正建议", draftJsonTexts(draft.repairedSuggestions).joined(separator: "；"))
            }
            if !draftJsonTexts(draft.unmatched).isEmpty {
                draftNote("未识别片段", draftJsonTexts(draft.unmatched).joined(separator: "；"))
            }
            if draft.poseCheckRequired == true {
                draftNote("姿态核对", "解析结果要求先核对当前姿态与零位；执行前务必在预演与现场确认。")
            }
            if let fleet = draft.fleetDisabledJointIds, !fleet.isEmpty {
                draftNote("台账已隔离", MotionTestOptions.jointList(fleet))
            }
            HStack(spacing: 6) {
                Button("采用全部建议关节") {
                    let merged = draft.mergedDisabledJointIds ?? draft.resolvedJointIds ?? []
                    app.setMotionSelectedJoints(merged)
                }
                .btn(.ghost, small: true)
                Spacer()
                Button("清空所选") {
                    app.setMotionSelectedJoints([])
                }
                .btn(.ghost, small: true)
                .disabled(m.selectedJoints.isEmpty)
            }
        }
        .padding(8)
        .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    private func candidateChip(_ candidate: MotionFaultCandidate) -> some View {
        let id = candidate.id ?? 0
        let selected = app.motion.selectedJoints.contains(id)
        return Button {
            app.toggleMotionJoint(id)
        } label: {
            HStack(spacing: 3) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 9))
                Text("J\(id) \(candidate.displayName)")
                    .font(.system(size: 9.5, weight: .medium))
                    .lineLimit(1)
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(selected ? palette.accentInk : palette.text)
            .background(selected ? palette.accent : palette.panel, in: Radii.shape(Radii.small))
            .overlay(Radii.shape(Radii.small).stroke(selected ? palette.accent : palette.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(id < 1 || id > 22)
    }

    private func draftNote(_ title: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 4) {
            Text(title + "：")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.muted)
            Text(text)
                .font(.system(size: 9.5))
                .foregroundStyle(palette.muted)
        }
    }

    private func matchDetail(_ item: MotionFaultMatch) -> String? {
        var parts: [String] = []
        if let clause = item.clause, !clause.isEmpty { parts.append("原话：\(clause)") }
        if let reason = item.reason, !reason.isEmpty { parts.append(reason) }
        if let status = item.mappingStatus, !status.isEmpty { parts.append(status) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func draftStatusLabel(_ status: String?) -> String {
        switch status {
        case "needs_clarification": return "需人工核对"
        case "pending_confirmation": return "待确认"
        case "confirmed": return "已确认"
        case let value?: return value.isEmpty ? "解析" : value
        default: return "解析"
        }
    }

    private var supportModeBinding: Binding<String> {
        Binding(
            get: { app.motion.supportMode },
            set: { value in Task { await app.setMotionSupportMode(value) } }
        )
    }

    private func sourceLabel(_ source: String?) -> String {
        MotionTestOptions.sourceLabel(source)
    }

    private func draftJsonTexts(_ values: [JSONValue]?) -> [String] {
        (values ?? []).map { item in
            if case .string(let text) = item { return text }
            if let obj = item.objectValue {
                let parts = ["text", "clause", "reason", "note", "suggestion"].compactMap { key in obj[key]?.stringValue }
                if !parts.isEmpty { return parts.joined(separator: " · ") }
            }
            return item.compactValue
        }.filter { !$0.isEmpty }
    }

    private func confirmationCard(_ confirmation: MotionConfirmation) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Image(systemName: "checkmark.seal.fill")
                    .foregroundStyle(palette.ok)
                Text("已确认临时隔离")
                    .font(.system(size: 11, weight: .semibold))
                if confirmation.savedToFleet == true {
                    Pill(text: "已写入台账", tone: "ok")
                }
                Spacer()
                if let expires = confirmation.expiresAt {
                    Text("有效至 \(Fmt.dateTime(expires))")
                        .font(.system(size: 9))
                        .foregroundStyle(palette.faint)
                }
            }
            HStack(spacing: 4) {
                Text("生效隔离：")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
                Text(MotionTestOptions.jointList(confirmation.effectiveDisabledJointIds ?? []))
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
            }
            if let id = confirmation.faultConfirmationId, !id.isEmpty {
                Text("确认编号：\(id)")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
            }
        }
        .padding(8)
        .background(palette.ok.opacity(0.07), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.ok.opacity(0.3), lineWidth: 1))
    }

    // MARK: - 隔离关节面板

    private var jointPresets: [(String, [Int])] {
        [
            ("左腿 1–6", Array(1...6)),
            ("右腿 7–12", Array(7...12)),
            ("右臂 13–15", [13, 14, 15]),
            ("左臂 16–18", [16, 17, 18]),
            ("双手 19–20", [19, 20]),
            ("头部 21–22", [21, 22])
        ]
    }

    private func jointPanel(_ registry: MotionRegistry) -> some View {
        let joints = registry.allJoints.isEmpty
            ? (1...22).map { MotionJointInfo(id: $0, label: nil, name: nil, group: nil, initPoseDeg: nil, maxSpeedDegPerSec: nil, requiresSuspension: nil, mappingStatus: nil, provisionalSoftLimitsDeg: nil, skeleton: nil) }
            : registry.allJoints.sorted { $0.id < $1.id }
        return PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(
                    symbol: "wrench.and.screwdriver",
                    "隔离关节（1–22）",
                    trailing: AnyView(Pill(text: "已选 \(m.selectedJoints.count)", tone: m.selectedJoints.isEmpty ? "muted" : "warn"))
                )
                Text("橙点表示该关节本身需要悬吊保护。点击选择/取消；切换选择会使旧的确认与预演失效。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4)], alignment: .leading, spacing: 4) {
                    ForEach(Array(jointPresets.enumerated()), id: \.offset) { _, preset in
                        presetButton(preset.0, preset.1)
                    }
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 11), spacing: 4) {
                    ForEach(joints) { joint in
                        jointButton(joint)
                    }
                }
                if !m.selectedJoints.isEmpty {
                    Text("已选：\(MotionTestOptions.jointList(m.selectedJoints))")
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                        .lineLimit(3)
                }
                HStack(spacing: 6) {
                    Button("清除选择") {
                        if app.motion.confirmation != nil {
                            Task { await app.clearMotionConfirmation() }
                        } else {
                            app.setMotionSelectedJoints([])
                        }
                    }
                    .btn(.ghost, small: true)
                    .disabled(m.confirming || (m.selectedJoints.isEmpty && m.confirmation == nil))
                    Spacer()
                    if m.confirmation != nil {
                        Pill(text: "临时隔离已确认", tone: "ok", symbol: "checkmark.seal")
                    }
                }
            }
        }
    }

    private func presetButton(_ label: String, _ ids: [Int]) -> some View {
        let allSelected = ids.allSatisfy { m.selectedJoints.contains($0) }
        return Button {
            Task { await app.applyMotionPreset(csv: ids.map(String.init).joined(separator: ",")) }
        } label: {
            Text(label)
                .font(.system(size: 9.5, weight: .semibold))
                .lineLimit(1)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .frame(maxWidth: .infinity)
                .foregroundStyle(allSelected ? palette.accentInk : palette.muted)
                .background(allSelected ? palette.accent : palette.panelAlt, in: Radii.shape(Radii.small))
                .overlay(Radii.shape(Radii.small).stroke(allSelected ? palette.accent : palette.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .help("应用隔离预设并刷新验机队列：\(MotionTestOptions.jointList(ids))")
    }

    private func jointButton(_ joint: MotionJointInfo) -> some View {
        let selected = m.selectedJoints.contains(joint.id)
        return Button {
            app.toggleMotionJoint(joint.id)
        } label: {
            ZStack(alignment: .topTrailing) {
                Text("J\(joint.id)")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 5)
                    .foregroundStyle(selected ? palette.accentInk : palette.text)
                    .background(selected ? palette.orange : palette.panelAlt, in: Radii.shape(Radii.small))
                    .overlay(Radii.shape(Radii.small).stroke(selected ? palette.orange : palette.line, lineWidth: 1))
                if joint.requiresSuspension == true {
                    Circle()
                        .fill(selected ? palette.accentInk : palette.orange)
                        .frame(width: 5, height: 5)
                        .padding(2)
                }
            }
        }
        .buttonStyle(.plain)
        .help("\(joint.displayName)（\(joint.groupLabel)）\(joint.requiresSuspension == true ? " · 需要悬吊" : "")")
    }

    // MARK: - 2. 用例目录与预演

    private func filteredCases(_ registry: MotionRegistry) -> [MotionCase] {
        let query = m.caseFilter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !query.isEmpty else { return registry.allCases }
        return registry.allCases.filter { item in
            var haystack = [item.testId, item.title, item.name, item.mode, item.lifecycle, item.supportProfile, item.kinematicConstraint]
                .compactMap { $0 }
                .joined(separator: " ")
            haystack += " " + item.effectiveJointIds.map { "J\($0)" }.joined(separator: " ")
            haystack += " " + (item.testedJointIds ?? []).map { "J\($0)" }.joined(separator: " ")
            if haystack.lowercased().contains(query) { return true }
            if query.hasPrefix("j"), let id = Int(query.dropFirst()) {
                return item.effectiveJointIds.contains(id)
            }
            return false
        }
    }

    private func casePanel(_ registry: MotionRegistry) -> some View {
        let cases = filteredCases(registry)
        return PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(
                    symbol: "list.bullet.rectangle",
                    "2 · 标准用例目录与预演",
                    trailing: AnyView(Pill(text: "\(cases.count)/\(registry.allCases.count) 个用例", tone: "muted"))
                )
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        SearchBox(placeholder: "搜索用例编号、标题、关节 J13…", text: $app.motion.caseFilter)
                        ScrollView {
                            LazyVStack(alignment: .leading, spacing: 4) {
                                ForEach(cases) { item in
                                    caseRow(item)
                                }
                                if cases.isEmpty {
                                    Text("没有匹配的用例")
                                        .font(.system(size: 10.5))
                                        .foregroundStyle(palette.faint)
                                        .padding(.vertical, 12)
                                }
                            }
                            .padding(.trailing, 2)
                        }
                        .frame(height: 430)
                    }
                    .frame(width: 286)
                    Rectangle().fill(palette.line).frame(width: 1)
                    caseDetailColumn()
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private func caseRow(_ item: MotionCase) -> some View {
        let selected = item.testId == m.selectedCaseId
        return Button {
            Task { await app.selectMotionCase(item.testId) }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    Text(item.testId)
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    Spacer()
                    Pill(text: MotionTestOptions.lifecycleLabel(item.lifecycle), tone: MotionTestOptions.lifecycleTone(item.lifecycle))
                    if item.requiresSuspension == true {
                        Pill(text: "悬吊", tone: "warn")
                    }
                }
                Text(item.displayTitle)
                    .font(.system(size: 11, weight: selected ? .semibold : .regular))
                    .foregroundStyle(palette.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 4) {
                    Text(MotionTestOptions.jointList(item.effectiveJointIds))
                    if let mode = item.mode, !mode.isEmpty {
                        Text("· \(mode)")
                    }
                    Text("· v\(item.version ?? 1)")
                }
                .font(.system(size: 8.5))
                .foregroundStyle(palette.faint)
                .lineLimit(1)
            }
            .padding(7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? palette.accent.opacity(0.12) : palette.panelAlt.opacity(0.55), in: Radii.shape(Radii.small))
            .overlay(Radii.shape(Radii.small).stroke(selected ? palette.accent : palette.line, lineWidth: selected ? 1.4 : 1))
            .contentShape(Radii.shape(Radii.small))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func caseDetailColumn() -> some View {
        if m.caseLoading && m.casePreview == nil {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text("正在加载用例预演…")
                    .font(.system(size: 11))
                    .foregroundStyle(palette.muted)
            }
            .padding(.vertical, 20)
        } else if let preview = m.casePreview {
            caseDetail(preview)
        } else if let error = m.caseError, !error.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                Button("重新加载用例") {
                    Task { await app.selectMotionCase(app.motion.selectedCaseId) }
                }
                .btn(.secondary, small: true)
            }
        } else {
            EmptyStateView(symbol: "list.bullet.rectangle", title: "请选择要预演的用例", detail: "从左侧目录选择标准测试，查看轨迹参数与机构示意。")
        }
    }

    private func caseDetail(_ preview: MotionPrepared) -> some View {
        let testCase = preview.testCase
        let spec = testCase?.trajectorySpec
        let testId = testCase?.testId ?? m.selectedCaseId
        let title = testCase?.displayTitle ?? ""
        let lifecycle = testCase?.lifecycle
        let remoteBlocked = m.mode == "remote" && !MotionTestOptions.isHardwareApproved(lifecycle)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(testId)
                            .font(.system(size: 13, weight: .bold, design: .monospaced))
                        Pill(text: MotionTestOptions.lifecycleLabel(lifecycle), tone: MotionTestOptions.lifecycleTone(lifecycle))
                        if let mode = testCase?.mode, !mode.isEmpty { Pill(text: mode, tone: "muted") }
                        if MotionTestOptions.requiredSuspension(testCase) {
                            Pill(text: "需悬吊", tone: "warn", symbol: "exclamationmark.triangle")
                        } else {
                            Pill(text: "无需悬吊", tone: "muted")
                        }
                    }
                    if !title.isEmpty {
                        Text(title)
                            .font(.system(size: 12, weight: .semibold))
                    }
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    Text("prepared preview")
                        .font(.system(size: 8.5))
                        .foregroundStyle(palette.faint)
                    Text(String((preview.motionPlanId ?? "—").prefix(12)))
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                    if let expires = preview.expiresAt {
                        Text("有效至 \(Fmt.dateTime(expires))")
                            .font(.system(size: 8.5))
                            .foregroundStyle(palette.faint)
                    }
                }
            }

            VStack(alignment: .leading, spacing: 3) {
                detailLine("测试关节", MotionTestOptions.jointList(preview.testedJointIds ?? testCase?.testedJointIds ?? testCase?.effectiveJointIds ?? []))
                if let clearance = preview.clearanceJointIds ?? testCase?.clearanceJointIds, !clearance.isEmpty {
                    detailLine("随动/净空", MotionTestOptions.jointList(clearance))
                }
                if let support = preview.supportJointIds ?? testCase?.supportJointIds, !support.isEmpty {
                    detailLine("支撑关节", MotionTestOptions.jointList(support))
                }
                if let disabled = preview.disabledJointIds, !disabled.isEmpty {
                    detailLine("当前隔离", MotionTestOptions.jointList(disabled))
                }
                if let spec = testCase?.trajectorySpec {
                    detailLine("轨迹参数", trajectoryText(spec))
                }
                if let constraint = preview.kinematicConstraint ?? testCase?.kinematicConstraint.map({ JSONValue.string($0) }) {
                    detailLine("运动学约束", constraint.compactValue)
                }
            }

            HStack(spacing: 8) {
                SegmentChips(options: [("simulate", "仿真演练"), ("remote", "实机运行")], selection: modeBinding)
                Spacer()
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("参数设置（留空用默认值）")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    Button("填入安全参数") { app.fillMotionSafeParams() }
                        .btn(.ghost, small: true)
                    Button("清空参数") { app.clearMotionParams() }
                        .btn(.ghost, small: true)
                    Spacer(minLength: 0)
                }
                HStack(alignment: .bottom, spacing: 10) {
                    if spec?.hasWaypoints == true {
                        paramField(
                            "缩放倍率 scale（0.25 – 1）",
                            scalePlaceholder(spec: spec, testCase: testCase),
                            get: { app.motion.paramScale },
                            set: { app.setMotionParamScale($0) }
                        )
                    } else {
                        paramField(
                            "幅度 amplitudeDeg（°）",
                            amplitudePlaceholder(spec: spec, testCase: testCase),
                            get: { app.motion.paramAmplitude },
                            set: { app.setMotionParamAmplitude($0) }
                        )
                    }
                    paramField(
                        "速度 speedDegPerSec（2 – \(maxSpeedText(spec)) °/s）",
                        speedPlaceholder(spec: spec),
                        get: { app.motion.paramSpeed },
                        set: { app.setMotionParamSpeed($0) }
                    )
                    Spacer(minLength: 0)
                }
                Text(paramHelpText(spec: spec, testCase: testCase))
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Toggle("保存调试轨迹产物", isOn: $app.motion.debug)
                        .toggleStyle(.checkbox)
                        .font(.system(size: 10.5))
                    Spacer()
                    Button(m.preparing ? "生成中…" : (m.mode == "remote" ? "生成实机预演计划" : "生成仿真预演计划")) {
                        Task { await app.prepareMotion() }
                    }
                    .btn(.primary, small: true)
                    .disabled(m.preparing || m.executing || m.selectedCaseId.isEmpty)
                }
            }
            .padding(8)
            .background(palette.panelAlt.opacity(0.45), in: Radii.shape(Radii.control))
            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))

            if remoteBlocked {
                Text("提示：实机运行需要用例已批准（hardware_approved/enabled），或允许调试试运行（allowCommissioning）并按实机试运行上限填写参数；否则服务端会拒绝。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.amber)
            }

            if let error = m.prepareError, !error.isEmpty {
                CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
            }

            if !m.prepareBlockedJointIds.isEmpty || m.prepareDecisionReason != nil {
                VStack(alignment: .leading, spacing: 5) {
                    if !m.prepareBlockedJointIds.isEmpty {
                        HStack(spacing: 4) {
                            Pill(text: "受阻关节", tone: "fail")
                            Text(MotionTestOptions.jointList(m.prepareBlockedJointIds))
                                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                            if m.prepareNeedsSuspension == true { Pill(text: "需要悬吊", tone: "warn") }
                        }
                    }
                    if let reason = m.prepareDecisionReason, !reason.isEmpty {
                        Text(reason)
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                    }
                    if !m.prepareAlternatives.isEmpty {
                        Text("推荐替代用例")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(palette.muted)
                        ForEach(m.prepareAlternatives) { alt in
                            HStack(alignment: .top, spacing: 6) {
                                Button(alt.displayText.isEmpty ? "替代用例" : alt.displayText) {
                                    if let id = alt.testId, !id.isEmpty {
                                        Task { await app.selectMotionCase(id) }
                                    }
                                }
                                .btn(.secondary, small: true)
                                .disabled(alt.testId == nil || alt.testId?.isEmpty == true)
                                VStack(alignment: .leading, spacing: 1) {
                                    if let reason = alt.reason ?? alt.decisionReason, !reason.isEmpty {
                                        Text(reason)
                                            .font(.system(size: 9.5))
                                            .foregroundStyle(palette.muted)
                                    }
                                    if let blocked = alt.blockedJointIds, !blocked.isEmpty {
                                        Text("受阻：\(MotionTestOptions.jointList(blocked))")
                                            .font(.system(size: 9))
                                            .foregroundStyle(palette.faint)
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                        }
                    }
                }
                .padding(8)
                .background(palette.warn.opacity(0.07), in: Radii.shape(Radii.control))
                .overlay(Radii.shape(Radii.control).stroke(palette.warn.opacity(0.3), lineWidth: 1))
            }

            if let warning = preview.warning, !warning.isEmpty {
                CalloutView(tone: "warn", text: warning, symbol: "exclamationmark.triangle")
            }

            if let frames = preview.schematicFrames, !frames.isEmpty {
                MotionSchematicPlayer(
                    frames: frames,
                    disabledJointIds: Set(preview.disabledJointIds ?? m.selectedJoints),
                    height: 228,
                    caption: "机构示意（schematicFrames）"
                )
                .id("case-\(preview.motionPlanId ?? preview.trajectoryHash ?? testId)-\(frames.count)")
            }

            if let phases = preview.phaseTimeline, !phases.isEmpty {
                phaseList(phases)
            }

            if !preview.stopText.isEmpty {
                stopCallout(preview.stopText)
            }
        }
    }

    private func detailLine(_ key: String, _ value: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text(key)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.faint)
                .frame(width: 60, alignment: .leading)
            Text(value)
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundStyle(palette.text)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
    }

    private func trajectoryText(_ spec: MotionTrajectorySpec) -> String {
        var parts: [String] = []
        if let v = spec.amplitudeDeg { parts.append("幅度 \(Fmt.number(v, digits: 1))°") }
        if let v = spec.maxSpeedDegPerSec { parts.append("速度 \(Fmt.number(v, digits: 1))°/s") }
        if let v = spec.holdMs { parts.append("保持 \(Fmt.number(v, digits: 0)) ms") }
        if let v = spec.scale { parts.append("缩放 \(Fmt.number(v, digits: 2))") }
        if let ret = spec.returnToStart { parts.append(ret ? "回到起点" : "不回起点") }
        if spec.hasWaypoints, let target = spec.targetWaypoints {
            parts.append("目标路径 \(target.compact)")
        }
        if let waypoints = spec.waypoints { parts.append("路径 \(waypoints.compact)") }
        return parts.isEmpty ? "—" : parts.joined(separator: " · ")
    }

    private var modeBinding: Binding<String> {
        Binding(
            get: { app.motion.mode },
            set: { app.setMotionMode($0) }
        )
    }

    private func jsNumberText(_ value: Double) -> String {
        guard value.isFinite else { return "—" }
        return value == value.rounded() ? "\(Int64(value))" : String(value)
    }

    private func caseMaxSpeed(_ spec: MotionTrajectorySpec?) -> Double? {
        guard let v = spec?.maxSpeedDegPerSec, v.isFinite, v > 0 else { return nil }
        return v
    }

    private func caseDefaultAmp(_ spec: MotionTrajectorySpec?) -> Double? {
        guard let v = spec?.amplitudeDeg, v.isFinite else { return nil }
        return v
    }

    private func isRemoteTrial(_ testCase: MotionCase?) -> Bool {
        MotionParamValidator.isRemoteTrial(testCase: testCase, mode: m.mode)
    }

    private func maxSpeedText(_ spec: MotionTrajectorySpec?) -> String {
        if let mx = caseMaxSpeed(spec) { return jsNumberText(mx) }
        return "上限"
    }

    private func scalePlaceholder(spec: MotionTrajectorySpec?, testCase: MotionCase?) -> String {
        isRemoteTrial(testCase) ? "实机建议 0.5；留空默认 1" : "0.25 – 1；留空默认 1"
    }

    private func amplitudePlaceholder(spec: MotionTrajectorySpec?, testCase: MotionCase?) -> String {
        let amp = caseDefaultAmp(spec)
        if isRemoteTrial(testCase), let amp, amp > 20 { return "实机需填写 ≤20，如 10" }
        return "例如 10；留空默认 \(amp != nil ? "\(jsNumberText(amp!))°" : "用例默认值")"
    }

    private func speedPlaceholder(spec: MotionTrajectorySpec?) -> String {
        if let mx = caseMaxSpeed(spec) {
            return "例如 \(jsNumberText(min(10, mx)))；留空默认 \(jsNumberText(mx))°/s"
        }
        return "例如 10"
    }

    private func paramHelpText(spec: MotionTrajectorySpec?, testCase: MotionCase?) -> String {
        let mx = caseMaxSpeed(spec)
        let mxText = mx != nil ? "\(jsNumberText(mx!))°/s" : "—"
        if spec?.hasWaypoints == true {
            var text = "范围：缩放 0.25–1（默认 1）· 速度 2–\(mxText)（默认 \(mxText)）"
            if isRemoteTrial(testCase) { text += " · 实机试运行建议缩放 0.5" }
            return text
        }
        let amp = caseDefaultAmp(spec)
        var text = "范围：幅度 ≥2°（默认 \(amp != nil ? "\(jsNumberText(amp!))°" : "用例默认值")）· 速度 2–\(mxText)（默认 \(mxText)）"
        if isRemoteTrial(testCase) {
            text += " · 实机试运行上限：幅度 ≤20°、速度 ≤20°/s"
            if let amp, amp > 20 { text += "（默认幅度 \(jsNumberText(amp))° 超限，请填写或点「填入安全参数」）" }
            if let mx, mx > 20 { text += "（默认速度 \(jsNumberText(mx))°/s 超限，请填写或点「填入安全参数」）" }
        }
        return text
    }

    private func paramField(_ title: String, _ placeholder: String,
                            get: @escaping () -> String, set: @escaping (String) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.text)
            TextField(placeholder, text: Binding(get: get, set: set))
                .textFieldStyle(.plain)
                .font(.system(size: 10.5, design: .monospaced))
                .frame(width: 200)
                .fieldBox()
        }
    }

    private func phaseList(_ phases: [MotionPhaseStep]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("阶段时间线")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.muted)
            ForEach(Array(phases.enumerated()), id: \.offset) { _, step in
                HStack(alignment: .top, spacing: 6) {
                    Text("\(step.index ?? 0)")
                        .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                        .frame(width: 16, height: 16)
                        .background(palette.panelAlt, in: Circle())
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 4) {
                            Text(step.label ?? step.phase ?? "阶段")
                                .font(.system(size: 10.5, weight: .semibold))
                            if let phase = step.phase, phase != step.label {
                                Text(phase)
                                    .font(.system(size: 9, design: .monospaced))
                                    .foregroundStyle(palette.faint)
                            }
                        }
                        Text(phaseTimingText(step))
                            .font(.system(size: 9, design: .monospaced))
                            .foregroundStyle(palette.muted)
                        if let targets = step.targets, targets != .null {
                            Text("目标：\(targetsText(targets))")
                                .font(.system(size: 9))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    private func phaseTimingText(_ step: MotionPhaseStep) -> String {
        let start = Fmt.number(step.startSec, digits: 2)
        let reach = Fmt.number(step.reachSec, digits: 2)
        let hold = Fmt.number(step.holdEndSec, digits: 2)
        return "开始 \(start)s → 到位 \(reach)s → 保持结束 \(hold)s"
    }

    private func targetsText(_ targets: JSONValue) -> String {
        guard let obj = targets.objectValue else { return targets.compactValue }
        let sortedKeys = obj.keys.sorted { a, b in
            (Int(a) ?? 0) < (Int(b) ?? 0)
        }
        var parts: [String] = []
        for key in sortedKeys {
            guard let value = obj[key] else { continue }
            let name: String
            if let id = Int(key) {
                name = "J\(id)"
            } else {
                name = key
            }
            parts.append("\(name) \(value.compactValue)")
        }
        return parts.joined(separator: " · ")
    }

    private func stopCallout(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Image(systemName: "hand.raised.fill")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.red)
                Text("立即停止方式：")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(palette.red)
            }
            Text(text)
                .font(.system(size: 10.5))
                .foregroundStyle(palette.text)
                .textSelection(.enabled)
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.red.opacity(0.07), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.red.opacity(0.25), lineWidth: 1))
    }

    // MARK: - 3. 降级验机队列

    private func planPanel() -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    SectionTitle(symbol: "list.number", "3 · 降级验机队列")
                    Spacer()
                    Toggle("头", isOn: $app.motion.includeHead).toggleStyle(.checkbox).font(.system(size: 10.5))
                    Toggle("双臂", isOn: $app.motion.includeArms).toggleStyle(.checkbox).font(.system(size: 10.5))
                    Toggle("双腿", isOn: $app.motion.includeLegs).toggleStyle(.checkbox).font(.system(size: 10.5))
                    Button(m.planning ? "生成中…" : "生成标准/降级验机队列") {
                        Task { await app.planMotionSuite() }
                    }
                    .btn(.secondary, small: true)
                    .disabled(m.planning)
                }
                if let error = m.planError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if let plan = m.plan {
                    planContent(plan)
                } else {
                    Text("按当前隔离关节、支撑模式与部位筛选生成标准/降级验机队列；确认故障关节后会自动刷新。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                }
            }
        }
    }

    private func planContent(_ plan: MotionPlanSuiteResponse) -> some View {
        let disabled = plan.disabledJointIds ?? m.selectedJoints
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Pill(text: "队列 \(plan.allSteps.count) 步", tone: "accent")
                if let mode = plan.supportMode {
                    Pill(text: MotionTestOptions.supportModeShort[mode] ?? mode, tone: "muted")
                }
                if plan.needsSuspension == true {
                    Pill(text: "需要悬吊", tone: "warn", symbol: "exclamationmark.triangle")
                }
                Pill(text: "隔离 \(MotionTestOptions.jointList(disabled))", tone: disabled.isEmpty ? "muted" : "warn")
                Spacer()
                if let inspectionId = plan.inspectionId, !inspectionId.isEmpty {
                    Text("验机 \(String(inspectionId.prefix(12)))")
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                }
            }
            if let planned = plan.plannedJointIds, !planned.isEmpty {
                Text("计划覆盖关节：\(MotionTestOptions.jointList(planned))")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.muted)
            }
            if !(plan.pendingSuspensionJointIds ?? []).isEmpty {
                Text("等待悬吊后才能测试：\(MotionTestOptions.jointList(plan.pendingSuspensionJointIds ?? []))")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.amber)
            }
            if !(plan.clearanceOnlyJointIds ?? []).isEmpty {
                Text("仅净空/随动检查：\(MotionTestOptions.jointList(plan.clearanceOnlyJointIds ?? []))")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.muted)
            }
            if plan.allSteps.isEmpty {
                Text("当前隔离与部位筛选下没有可执行的验机步骤。")
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
            } else {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(plan.allSteps) { step in
                        planStepRow(step)
                    }
                }
            }
            if let manual = plan.manualOrRepair, !manual.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("人工处理或修复")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(palette.warn)
                    ForEach(manual) { item in
                        HStack(alignment: .top, spacing: 5) {
                            if let jointId = item.jointId { Pill(text: "J\(jointId)", tone: "warn") }
                            VStack(alignment: .leading, spacing: 1) {
                                if let title = item.title, !title.isEmpty {
                                    Text(title).font(.system(size: 10.5, weight: .medium))
                                }
                                if let reason = item.reason, !reason.isEmpty {
                                    Text(reason).font(.system(size: 9.5)).foregroundStyle(palette.muted)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(8)
                .background(palette.warn.opacity(0.07), in: Radii.shape(Radii.control))
                .overlay(Radii.shape(Radii.control).stroke(palette.warn.opacity(0.3), lineWidth: 1))
            }
            if let blocked = plan.blockedInCurrentMode, !blocked.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text("当前支撑模式下受限")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(palette.faint)
                    ForEach(Array(blocked.enumerated()), id: \.offset) { _, item in
                        Text("· \(blockedItemText(item))")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.muted)
                    }
                }
            }
            if let upgrades = plan.suspendedUpgradeSteps, !upgrades.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("切换全程悬吊后可升级的步骤（\(upgrades.count)）")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    ForEach(upgrades) { step in
                        planStepRow(step)
                    }
                }
            }
            if let tree = plan.decisionTree, !tree.isEmpty {
                DisclosureGroup("决策依据（\(tree.count) 项）") {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(tree.enumerated()), id: \.offset) { _, item in
                            Text("· \(blockedItemText(item))")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.muted)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.top, 4)
                }
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(palette.muted)
            }
        }
    }

    private func planStepRow(_ step: MotionPlanStep) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text("\(step.stepNo ?? 0)")
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .frame(width: 22, height: 22)
                .foregroundStyle(palette.accentInk)
                .background(palette.accent, in: Circle())
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    if let testId = step.testId, !testId.isEmpty {
                        Text(testId)
                            .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    }
                    Text(step.title ?? "")
                        .font(.system(size: 11, weight: .semibold))
                        .lineLimit(1)
                    if let group = step.group, !group.isEmpty {
                        Pill(text: motionGroupLabel(group), tone: "muted")
                    }
                    if step.requiresSuspension == true { Pill(text: "需悬吊", tone: "warn") }
                    if step.degraded == true { Pill(text: "降级", tone: "orange") }
                    Spacer(minLength: 4)
                    if let testId = step.testId, !testId.isEmpty {
                        Button("预演选用") {
                            Task { await app.selectMotionCase(testId) }
                        }
                        .btn(.ghost, small: true)
                    }
                }
                HStack(spacing: 6) {
                    Text("关节 \(MotionTestOptions.jointList(step.testedJointIds ?? step.jointIds ?? []))")
                    if let clearance = step.clearanceJointIds, !clearance.isEmpty {
                        Text("· 净空 \(MotionTestOptions.jointList(clearance))")
                    }
                    if let support = step.supportJointIds, !support.isEmpty {
                        Text("· 支撑 \(MotionTestOptions.jointList(support))")
                    }
                }
                .font(.system(size: 9, design: .monospaced))
                .foregroundStyle(palette.muted)
                if let params = step.recommendedParams {
                    Text("建议参数：幅度 \(Fmt.number(params.amplitudeDeg, digits: 1))° · 速度 \(Fmt.number(params.speedDegPerSec, digits: 1))°/s · 缩放 \(Fmt.number(params.scale, digits: 2))")
                        .font(.system(size: 9))
                        .foregroundStyle(palette.faint)
                }
                if let reason = step.decisionReason, !reason.isEmpty {
                    Text(reason)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.muted)
                }
                if let notice = step.clearanceNotice, !notice.isEmpty {
                    Text(notice)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.amber)
                }
                if let reason = step.reason, !reason.isEmpty {
                    Text(reason)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.muted)
                }
            }
        }
        .padding(7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.small))
        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
    }

    private func blockedItemText(_ item: JSONValue) -> String {
        if case .string(let text) = item { return text }
        if let obj = item.objectValue {
            let keys = ["title", "testId", "label", "reason", "message", "group", "jointIds"]
            let parts = keys.compactMap { key -> String? in
                guard let value = obj[key], value != .null else { return nil }
                if case .string(let text) = value { return text }
                return value.compactValue
            }
            if !parts.isEmpty { return parts.joined(separator: " · ") }
        }
        return item.compactValue
    }

    private func motionGroupLabel(_ group: String) -> String {
        switch group {
        case "head": return "头部"
        case "left_arm": return "左臂"
        case "right_arm": return "右臂"
        case "arms": return "双臂"
        case "left_leg": return "左腿"
        case "right_leg": return "右腿"
        case "legs": return "双腿"
        case "legs_roll_yaw": return "双腿滚转/偏航"
        case "gripper": return "手爪"
        default: return group
        }
    }

    // MARK: - 4. 预演与审批

    private func preparedPanel(_ prepared: MotionPrepared) -> some View {
        let testCase = prepared.testCase
        let testId = testCase?.testId ?? m.selectedCaseId
        let displayTitle = testCase?.displayTitle ?? ""
        let shortTitle = (!displayTitle.isEmpty && displayTitle != testId) ? displayTitle : testId
        let modeKey = prepared.mode ?? m.mode
        let modeLabel = modeKey == "remote" ? "实机运行" : "仿真演练"
        let keys = app.motionSuspensionKeys(for: prepared)
        let requiresSuspension = app.motionRequiresSuspension(for: prepared)
        let requiresCommissioning = app.motionRequiresCommissioning(for: prepared)
        let disabledForPlan = prepared.disabledJointIds ?? []
        let supportRequirement = testCase?.requiresSuspension == true ? "需全程悬空" : "平地支撑"
        let durationSec = prepared.phaseTimeline?.compactMap(\.holdEndSec).max() ?? prepared.plan?.timeoutSec
        var metaParts = ["隔离关节：\(MotionTestOptions.jointList(disabledForPlan))", "支撑要求：\(supportRequirement)"]
        if let durationSec, durationSec > 0 {
            metaParts.append("预计时长：约 \(Int(durationSec.rounded())) 秒")
        }
        let preparedHeading = "预演计划已就绪 · \(shortTitle)（\(testId)） · \(modeLabel)（20 分钟内有效）"
        return PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 5) {
                            SectionTitle(symbol: "play.circle", "4 · 预演与执行")
                            Pill(text: "预演已准备", tone: "ok")
                            Pill(text: modeLabel, tone: modeKey == "remote" ? "orange" : "blue")
                        }
                        Text(preparedHeading)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(palette.text)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(metaParts.joined(separator: " · "))
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 1) {
                        if let expires = prepared.expiresAt {
                            Text("预演有效至 \(Fmt.dateTime(expires))")
                                .font(.system(size: 9))
                                .foregroundStyle(requiresSuspension ? palette.amber : palette.faint)
                        }
                        if let planId = prepared.motionPlanId {
                            Text("plan \(String(planId.prefix(12)))")
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                    }
                }

                if requiresSuspension {
                    CalloutView(
                        tone: "warn",
                        text: "该用例或所选腿部关节需要悬吊保护。执行前必须逐项确认下方 \(keys.count) 项悬吊安全检查；服务端会再次校验，未通过返回 SUSPENSION_REQUIRED。",
                        symbol: "exclamationmark.triangle"
                    )
                }

                if let warning = prepared.warning, !warning.isEmpty {
                    CalloutView(tone: "warn", text: warning, symbol: "exclamationmark.triangle")
                }

                if let frames = prepared.schematicFrames, !frames.isEmpty {
                    MotionSchematicPlayer(
                        frames: frames,
                        disabledJointIds: Set(prepared.disabledJointIds ?? m.selectedJoints),
                        height: 236,
                        caption: "预演轨迹示意（\(frames.count) 帧，播放前请核对方向、幅度与净空）"
                    )
                    .id("prepared-\(prepared.motionPlanId ?? prepared.trajectoryHash ?? testId)-\(frames.count)")
                }

                if let phases = prepared.phaseTimeline, !phases.isEmpty {
                    phaseList(phases)
                }

                if !prepared.stopText.isEmpty {
                    stopCallout(prepared.stopText)
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("本次审批（逐项人工确认，缺一不可）")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    approvalToggle("确认执行本用例", "我已阅读预演轨迹、风险与立即停止方式", $app.motion.approval.confirm)
                    approvalToggle("批准本次运动（逐次审批）", "同意按本次预演计划驱动关节运动", $app.motion.approval.motionApproved)
                    approvalToggle("已核对预演轨迹与现场净空", "已核对方向、幅度、保持与回位高度", $app.motion.approval.previewConfirmed)
                    approvalToggle("现场操作员在场监护", "操作员全程在场，手可触达急停", $app.motion.approval.operatorPresent)
                    approvalToggle("工作区清空、人员远离", "机器人运动范围内无人、无障碍物", $app.motion.approval.workspaceClear)
                    approvalToggle("支撑/防跌/吊挂已确认", "已按当前支撑模式完成固定与检查", $app.motion.approval.supportConfirmed)
                    if requiresCommissioning {
                        approvalToggle("调试试运行批准", "该用例为首次实机试运行阶段，需明确勾选批准", $app.motion.approval.commissioningApproved)
                    }
                    Text("立即停止方式（必填）")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.faint)
                    TextField("写出本现场可立即执行的停止方式，例如：现场人员扶稳并断开电源 / 停止控制脚本", text: $app.motion.approval.stopPlan)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11))
                        .fieldBox()
                }
                .padding(8)
                .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.control))
                .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))

                if requiresSuspension {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Button(showSuspension ? "收起吊挂安全清单" : "展开吊挂/悬空安全清单（\(keys.count) 项）") {
                                showSuspension.toggle()
                            }
                            .btn(.ghost, small: true)
                            Spacer()
                        }
                        if showSuspension {
                            HStack(spacing: 5) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundStyle(palette.amber)
                                Text("悬吊安全检查清单（全部确认后才能执行）")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(palette.amber)
                            }
                            ForEach(keys, id: \.self) { key in
                                Toggle(MotionTestOptions.suspensionLabels[key] ?? key, isOn: suspensionBinding(key))
                                    .toggleStyle(.checkbox)
                                    .font(.system(size: 11))
                            }
                        }
                    }
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.warn.opacity(0.07), in: Radii.shape(Radii.control))
                    .overlay(Radii.shape(Radii.control).stroke(palette.warn.opacity(0.3), lineWidth: 1))
                }

                if m.executing {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(executingTitleText)
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(palette.amber)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                }

                HStack(spacing: 8) {
                    Button(m.executing ? "执行中…" : (m.mode == "remote" ? "执行实机运动测试" : "执行仿真预演")) {
                        Task { await app.executeMotion() }
                    }
                    .btn(m.mode == "remote" ? .amber : .primary)
                    .disabled(!readyToExecute || m.executing || m.preparing)
                    if m.executing {
                        Button(m.canceling ? "正在中止…" : "立即取消运动") {
                            Task { await app.cancelMotion() }
                        }
                        .btn(.danger, small: true)
                        .disabled(!m.executing || m.canceling)
                    }
                    Spacer()
                    if m.debug {
                        Pill(text: "debug 产物", tone: "muted")
                    }
                    if let state = m.cancelState, m.executing {
                        Pill(text: "取消请求 \(state)", tone: "warn")
                    }
                }

                if let state = m.cancelState, m.executing {
                    CalloutView(
                        tone: "warn",
                        text: "已发出取消请求（\(state)），请继续等待执行器停止并回传控制权状态；不要重复点击执行。",
                        symbol: "exclamationmark.octagon"
                    )
                }
                if let cancelError = m.cancelError, !cancelError.isEmpty {
                    CalloutView(tone: "fail", text: "取消失败：\(cancelError)", symbol: "xmark.circle")
                }
                if let executeError = m.executeError, !executeError.isEmpty {
                    CalloutView(tone: "fail", text: "执行失败：\(executeError)", symbol: "xmark.circle")
                }
            }
        }
    }

    private func approvalToggle(_ title: String, _ detail: String, _ binding: Binding<Bool>) -> some View {
        Toggle(isOn: binding) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.system(size: 11, weight: .medium))
                Text(detail)
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
        }
        .toggleStyle(.checkbox)
    }

    private func suspensionBinding(_ key: String) -> Binding<Bool> {
        Binding(
            get: { app.motion.approval.suspension[key] ?? false },
            set: { app.motion.approval.suspension[key] = $0 }
        )
    }

    // MARK: - 5. 执行结果与人工观察

    private func recordPanel(_ record: MotionExecutionRecord, registry: MotionRegistry) -> some View {
        let verdict = record.effectiveVerdict
        let triage = record.effectiveTriage
        let result = record.result
        let recordMode = record.mode ?? ""
        let isRemoteRecord = recordMode == "remote"
        let cancelWarning = record.effectiveCancelled
            || record.effectiveCancelState != nil
            || (isRemoteRecord && record.effectiveControlReleased != true)
        let warnResult: MotionExecutionResult? = {
            if let result { return result }
            if record.effectiveCancelled || record.effectiveCancelState != nil || record.effectiveControlReleased != nil {
                return MotionExecutionResult(
                    errors: record.errors,
                    stoppedSafely: record.effectiveStoppedSafely,
                    cancelled: record.effectiveCancelled,
                    cancelState: record.effectiveCancelState,
                    controlReleased: record.effectiveControlReleased,
                    durationMs: record.effectiveDurationMs,
                    preflight: nil,
                    postState: nil
                )
            }
            return nil
        }()
        let showControlWarning = cancelWarning && warnResult != nil
        return PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    SectionTitle(symbol: "waveform.path.ecg", "5 · 执行结果与人工观察")
                    Spacer()
                    if let testId = record.testId, !testId.isEmpty {
                        Pill(text: testId, tone: "muted")
                    }
                    if let mode = record.mode, !mode.isEmpty {
                        Pill(text: mode, tone: mode == "remote" ? "orange" : "blue")
                    }
                }
                HStack(spacing: 5) {
                    Pill(text: "结论 \(MotionTestOptions.verdictLabel(verdict))", tone: MotionTestOptions.verdictTone(verdict))
                    Pill(text: "归因 \(MotionTestOptions.triageLabel(triage))", tone: MotionTestOptions.triageTone(triage))
                    if let software = record.effectiveSoftwareStatus, !software.isEmpty {
                        Pill(text: "软件 \(software)", tone: MotionTestOptions.softwareTone(software))
                    }
                    if let duration = record.effectiveDurationMs {
                        Pill(text: Fmt.duration(duration), tone: "muted")
                    }
                    if let stopped = result?.stoppedSafely {
                        Pill(text: stopped ? "已安全停止" : "未确认安全停止", tone: stopped ? "ok" : "fail")
                    }
                    if let released = result?.controlReleased {
                        Pill(text: released ? "控制权已释放" : "控制权未释放", tone: released ? "ok" : "fail")
                    }
                    if record.effectiveCancelled {
                        Pill(text: "已取消", tone: "warn")
                    }
                    Spacer(minLength: 0)
                }
                HStack(spacing: 8) {
                    if let id = record.executionId, !id.isEmpty {
                        Text("执行 \(String(id.prefix(12)))")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.muted)
                    }
                    if let started = record.startedAt, !started.isEmpty {
                        Text("开始 \(Fmt.dateTime(iso: started))")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }

                if showControlWarning, let warnResult {
                    CalloutView(
                        tone: MotionTestOptions.cancelStateTone(warnResult),
                        text: MotionTestOptions.cancelStateLabel(warnResult),
                        symbol: "exclamationmark.octagon"
                    )
                }

                if !record.effectiveErrors.isEmpty {
                    let errText = record.effectiveErrors
                        .map { "\($0)（\(MotionTestOptions.motionErrorHint($0))）" }
                        .joined(separator: "；")
                    CalloutView(tone: "fail", text: "执行错误：\(errText)", symbol: "exclamationmark.triangle")
                }

                if !record.effectiveReasons.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("评估依据")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(palette.muted)
                        ForEach(Array(record.effectiveReasons.enumerated()), id: \.offset) { _, item in
                            Text("· \(item)")
                                .font(.system(size: 10))
                                .foregroundStyle(palette.muted)
                                .textSelection(.enabled)
                        }
                    }
                }

                let joints = record.effectiveJoints
                if !joints.isEmpty {
                    jointMetricsTable(joints)
                }
                if let imu = record.evaluation?.imuSummary {
                    HStack(spacing: 6) {
                        Text("IMU")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(palette.muted)
                        if let available = imu.available {
                            Pill(text: available ? "可用" : "不可用", tone: available ? "ok" : "muted")
                        }
                        if let samples = imu.sampleCount {
                            Text("采样 \(samples)")
                        }
                        if let roll = imu.maxRollDriftDeg {
                            Text("最大 Roll 漂移 \(Fmt.number(roll, digits: 2))°")
                        }
                        if let pitch = imu.maxPitchDriftDeg {
                            Text("最大 Pitch 漂移 \(Fmt.number(pitch, digits: 2))°")
                        }
                        Spacer(minLength: 0)
                    }
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.muted)
                }
                if let report = record.report, !report.isEmpty {
                    Text("报告：\(report)")
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                        .textSelection(.enabled)
                }

                if let testCase = registry.allCases.first(where: { $0.testId == record.testId }) ?? m.casePreview?.testCase,
                   let checklist = testCase.observationChecklist, !checklist.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("现场观察清单（\(testCase.testId)）")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(palette.muted)
                        ForEach(Array(checklist.enumerated()), id: \.offset) { _, item in
                            Text("· \(item)")
                                .font(.system(size: 10))
                                .foregroundStyle(palette.muted)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Text("人工观察补录")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(palette.muted)
                        Text("现场逐项选择“是/否”，提交后服务端会重新评估结论与归因")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                        Spacer()
                    }
                    MotionTriStateField(title: "实际运动与预演一致", value: $app.motion.observation.physicalMotionMatchesPreview)
                    MotionTriStateField(title: "运动方向正确", value: $app.motion.observation.directionCorrect)
                    MotionTriStateField(title: "可见姿态偏移 / 下垂", value: $app.motion.observation.visiblePoseOffset)
                    MotionTriStateField(title: "异常噪声或打滑", value: $app.motion.observation.unusualNoiseOrSlip)
                    MotionTriStateField(title: "无法保持位置", value: $app.motion.observation.inabilityToHold)
                    ZStack(alignment: .topLeading) {
                        if app.motion.observation.notes.isEmpty {
                            Text("现场观察补充说明（最多 2000 字）")
                                .font(.system(size: 11))
                                .foregroundStyle(palette.faint)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 10)
                                .allowsHitTesting(false)
                        }
                        TextEditor(text: $app.motion.observation.notes)
                            .font(.system(size: 11))
                            .scrollContentBackground(.hidden)
                            .frame(height: 48)
                            .padding(5)
                            .background(Color.clear)
                    }
                    .background(palette.panel, in: Radii.shape(Radii.control))
                    .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                    HStack(spacing: 8) {
                        Button(m.observing ? "提交中…" : "提交人工观察并评估") {
                            Task { await app.submitMotionObservation() }
                        }
                        .btn(.primary, small: true)
                        .disabled(m.observing || (record.executionId ?? "").isEmpty)
                        if m.observing { ProgressView().controlSize(.small) }
                        Spacer()
                        if let obs = record.effectiveObservation, observationSummary(obs) != nil {
                            Text("已记录：\(observationSummary(obs) ?? "")")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.muted)
                                .lineLimit(2)
                        }
                    }
                    if let error = m.observeError, !error.isEmpty {
                        CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                    }
                }
                .padding(8)
                .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.control))
                .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
            }
        }
    }

    private func observationSummary(_ obs: MotionObservation) -> String? {
        var parts: [String] = []
        if let v = obs.physicalMotionMatchesPreview { parts.append("与预演一致：\(v ? "是" : "否")") }
        if let v = obs.directionCorrect { parts.append("方向正确：\(v ? "是" : "否")") }
        if let v = obs.visiblePoseOffset { parts.append("姿态偏移：\(v ? "是" : "否")") }
        if let v = obs.unusualNoiseOrSlip { parts.append("异响/打滑：\(v ? "是" : "否")") }
        if let v = obs.inabilityToHold { parts.append("无法保持：\(v ? "是" : "否")") }
        if let notes = obs.notes, !notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            parts.append("备注：\(Fmt.truncate(notes, 40))")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func jointMetricsTable(_ joints: [MotionJointEvaluation]) -> some View {
        let columns: [(String, CGFloat)] = [
            ("关节", 46), ("数据质量", 92), ("最大误差°", 72), ("RMSE°", 62),
            ("终点°", 62), ("保持漂移°", 76), ("回位°", 62), ("延迟ms", 62),
            ("采样Hz", 62), ("阈值", 52)
        ]
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                ForEach(Array(columns.enumerated()), id: \.offset) { _, column in
                    Text(column.0)
                        .font(.system(size: 8.5, weight: .semibold))
                        .textCase(.uppercase)
                        .foregroundStyle(palette.faint)
                        .frame(width: column.1, alignment: .leading)
                }
            }
            .padding(.vertical, 4)
            Rectangle().fill(palette.line).frame(height: 1)
            ForEach(Array(joints.enumerated()), id: \.offset) { _, joint in
                HStack(spacing: 6) {
                    Text("J\(joint.id ?? 0)")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .frame(width: columns[0].1, alignment: .leading)
                    Text(joint.dataQuality ?? "—")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(joint.dataQuality == "valid" ? palette.muted : palette.amber)
                        .frame(width: columns[1].1, alignment: .leading)
                    metricCell(joint.maxAbsErrorDeg, width: columns[2].1, digits: 3)
                    metricCell(joint.rmseDeg, width: columns[3].1, digits: 3)
                    metricCell(joint.endpointErrorDeg, width: columns[4].1, digits: 3)
                    metricCell(joint.holdDriftDeg, width: columns[5].1, digits: 3)
                    metricCell(joint.returnErrorDeg, width: columns[6].1, digits: 3)
                    metricCell(joint.responseDelayMs, width: columns[7].1, digits: 1)
                    metricCell(joint.sampleRateHz, width: columns[8].1, digits: 1)
                    Group {
                        if let within = joint.withinThresholds {
                            Text(within ? "通过" : "超限")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(within ? palette.ok : palette.red)
                        } else {
                            Text("—")
                                .foregroundStyle(palette.faint)
                        }
                    }
                    .frame(width: columns[9].1, alignment: .leading)
                }
                .padding(.vertical, 4)
                Rectangle().fill(palette.line.opacity(0.5)).frame(height: 0.5)
            }
        }
    }

    private func metricCell(_ value: Double?, width: CGFloat, digits: Int) -> some View {
        Text(Fmt.number(value, digits: digits))
            .font(.system(size: 10, design: .monospaced))
            .foregroundStyle(value == nil ? palette.faint : palette.text)
            .frame(width: width, alignment: .leading)
    }

    // MARK: - 6. 历史记录

    private func historyPanel() -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "clock.arrow.circlepath", "6 · 历史执行记录")
                    Spacer()
                    Pill(text: "本次会话 \(m.executions.count)", tone: "muted")
                    Pill(text: "持久化 \(m.persistedExecutions.count)", tone: "muted")
                    Button("刷新") {
                        Task { await app.loadMotionExecutions() }
                    }
                    .btn(.ghost, small: true)
                }
                if m.executions.isEmpty && m.persistedExecutions.isEmpty {
                    Text("本次会话或台账绑定机器人尚无可查看的执行记录。执行完成后记录会出现在这里，可回看指标或补录人工观察。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                } else {
                    if !m.executions.isEmpty {
                        historyList("本次会话", m.executions)
                    }
                    if !m.persistedExecutions.isEmpty {
                        historyList("台账机器人持久化历史", m.persistedExecutions)
                    }
                }
            }
        }
    }

    private func historyList(_ title: String, _ items: [MotionExecutionRecord]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.faint)
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                historyRow(item)
            }
        }
    }

    private func historyRow(_ item: MotionExecutionRecord) -> some View {
        let verdict = item.effectiveVerdict
        let triage = item.effectiveTriage
        let selected = !(item.executionId ?? "").isEmpty && item.executionId == m.record?.executionId
        return Button {
            app.selectMotionRecord(item)
        } label: {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        Text(item.testId ?? "—")
                            .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        Pill(text: MotionTestOptions.verdictLabel(verdict), tone: MotionTestOptions.verdictTone(verdict))
                        Pill(text: MotionTestOptions.triageLabel(triage), tone: MotionTestOptions.triageTone(triage))
                        if item.effectiveCancelled { Pill(text: "已取消", tone: "warn") }
                        if let obs = item.effectiveObservation, observationSummary(obs) != nil {
                            Pill(text: "已观察", tone: "blue")
                        }
                    }
                    HStack(spacing: 6) {
                        if let id = item.executionId, !id.isEmpty {
                            Text("执行 \(String(id.prefix(10)))")
                        }
                        if let started = item.startedAt, !started.isEmpty {
                            Text("· \(Fmt.dateTime(iso: started))")
                        }
                        if let count = item.jointMetrics?.count, count > 0 {
                            Text("· \(count) 关节指标")
                        }
                        if let duration = item.effectiveDurationMs {
                            Text("· \(Fmt.duration(duration))")
                        }
                    }
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
                }
                Spacer(minLength: 4)
                Text(selected ? "当前查看" : "查看 / 补录观察")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(selected ? palette.accentInk : palette.muted)
            }
            .padding(7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? palette.accent.opacity(0.14) : palette.panelAlt.opacity(0.45), in: Radii.shape(Radii.small))
            .overlay(Radii.shape(Radii.small).stroke(selected ? palette.accent : palette.line, lineWidth: selected ? 1.4 : 1))
            .contentShape(Radii.shape(Radii.small))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - 三态观察字段

struct MotionTriStateField: View {
    @Environment(\.palette) private var palette
    var title: String
    @Binding var value: Bool?

    var body: some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 11))
                .frame(maxWidth: .infinity, alignment: .leading)
            Picker("", selection: $value) {
                Text("未选").tag(Bool?.none)
                Text("是").tag(Bool?.some(true))
                Text("否").tag(Bool?.some(false))
            }
            .labelsHidden()
            .pickerStyle(.segmented)
            .frame(width: 168)
        }
    }
}

// MARK: - 机构示意播放器

struct MotionSchematicPlayer: View {
    @Environment(\.palette) private var palette
    var frames: [MotionSchematicFrame]
    var disabledJointIds: Set<Int>
    var height: CGFloat = 220
    var caption: String

    @State private var frameIndex = 0
    @State private var playing = false

    private var safeIndex: Int {
        guard !frames.isEmpty else { return 0 }
        return min(max(frameIndex, 0), frames.count - 1)
    }

    private var currentFrame: MotionSchematicFrame? {
        guard !frames.isEmpty else { return nil }
        return frames[safeIndex]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(caption)
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(palette.muted)
                Spacer()
                if let frame = currentFrame, let t = frame.t {
                    Text(String(format: "t = %.2fs · %d/%d", t, safeIndex + 1, frames.count))
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                }
                Button(playing ? "暂停" : "播放") {
                    if frames.count > 1 { playing.toggle() }
                }
                .btn(.ghost, small: true)
                .disabled(frames.count < 2)
            }
            ZStack {
                RoundedRectangle(cornerRadius: Radii.small, style: .continuous)
                    .fill(palette.panelAlt)
                if frames.isEmpty || (currentFrame?.joints ?? []).isEmpty {
                    Text("暂无可绘制的机构示意数据")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                } else {
                    Canvas { context, size in
                        draw(context: &context, size: size)
                    }
                }
            }
            .frame(height: height)
            .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
            Slider(
                value: Binding(
                    get: { Double(safeIndex) },
                    set: {
                        frameIndex = Int($0.rounded())
                        playing = false
                    }
                ),
                in: 0...Double(max(frames.count - 1, 1)),
                step: 1
            )
            .disabled(frames.count < 2)
            HStack(spacing: 8) {
                legendDot(palette.blue, "骨骼")
                legendDot(palette.red, "已隔离关节")
                Spacer()
                Text(disabledJointIds.isEmpty ? "未隔离关节" : "隔离 \(MotionTestOptions.jointList(Array(disabledJointIds)))")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
            }
        }
        .task(id: playing) {
            guard playing, frames.count > 1 else { return }
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 90_000_000)
                if Task.isCancelled { break }
                let next = (safeIndex + 1) % frames.count
                frameIndex = next
            }
        }
        .onChange(of: frames.count) { _ in
            frameIndex = 0
            playing = false
        }
    }

    private func legendDot(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 3) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(text)
                .font(.system(size: 9))
                .foregroundStyle(palette.muted)
        }
    }

    private func draw(context: inout GraphicsContext, size: CGSize) {
        guard let joints = currentFrame?.joints, joints.count >= 2 else { return }
        // 所有帧共用同一坐标范围，避免播放时抖动。
        var minX = Double.infinity
        var maxX = -Double.infinity
        var minY = Double.infinity
        var maxY = -Double.infinity
        for frame in frames {
            for point in frame.joints ?? [] {
                minX = min(minX, point.x)
                maxX = max(maxX, point.x)
                minY = min(minY, point.y)
                maxY = max(maxY, point.y)
            }
        }
        guard minX.isFinite, maxX.isFinite, minY.isFinite, maxY.isFinite else { return }
        let spanX = max(maxX - minX, 0.05)
        let spanY = max(maxY - minY, 0.05)
        let pad: CGFloat = 18
        let scale = min((size.width - pad * 2) / CGFloat(spanX), (size.height - pad * 2) / CGFloat(spanY))
        let midX = (minX + maxX) / 2
        let midY = (minY + maxY) / 2
        func map(_ point: MotionPoint) -> CGPoint {
            CGPoint(
                x: size.width / 2 + CGFloat(point.x - midX) * scale,
                y: size.height / 2 - CGFloat(point.y - midY) * scale
            )
        }
        let points = joints.map(map)

        // 躯干辅助线（若关键点齐全）。
        if points.count >= 21 {
            let hip = CGPoint(x: (points[0].x + points[6].x) / 2, y: (points[0].y + points[6].y) / 2)
            let shoulder = CGPoint(x: (points[12].x + points[15].x) / 2, y: (points[12].y + points[15].y) / 2)
            var torso = Path()
            torso.move(to: hip)
            torso.addLine(to: shoulder)
            torso.addLine(to: points[20])
            context.stroke(torso, with: .color(palette.muted.opacity(0.45)), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            var shoulders = Path()
            shoulders.move(to: points[12])
            shoulders.addLine(to: points[15])
            context.stroke(shoulders, with: .color(palette.muted.opacity(0.35)), lineWidth: 1.2)
        }

        let chains: [[Int]] = [
            [0, 1, 2, 3, 4, 5],
            [6, 7, 8, 9, 10, 11],
            [12, 13, 14, 18],
            [15, 16, 17, 19],
            [20, 21]
        ]
        for chain in chains {
            guard let last = chain.last, last < points.count else { continue }
            for index in chain.dropLast() {
                let next = index + 1
                guard next <= last, next < points.count else { continue }
                let disabled = disabledJointIds.contains(index + 1) || disabledJointIds.contains(next + 1)
                var path = Path()
                path.move(to: points[index])
                path.addLine(to: points[next])
                let color = disabled ? palette.red : (chain.contains(12) || chain.contains(15) ? palette.violet : palette.blue)
                context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: disabled ? 3.2 : 2.6, lineCap: .round))
            }
        }

        for (index, point) in points.enumerated() where index < 22 {
            let disabled = disabledJointIds.contains(index + 1)
            let radius: CGFloat = disabled ? 4.2 : 3.0
            let rect = CGRect(x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2)
            context.fill(Path(ellipseIn: rect), with: .color(disabled ? palette.red : palette.panel))
            context.stroke(
                Path(ellipseIn: rect),
                with: .color(disabled ? palette.red : palette.blue),
                lineWidth: 1.3
            )
        }
    }
}
