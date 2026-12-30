import SwiftUI

/// 学生代码受控修复弹窗：
/// 模型只提议 targetPath / edits；这里展示服务端内存预演的 Unified Diff，
/// 明确点击“确认写入并静态复测”后才落盘（自动备份，一次性 planId，20 分钟有效）。
struct CodeRepairSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(
                title: "学生代码受控修复",
                sub: "Agent 自主取证 → 只读预览 Diff · 明确确认后备份写入 · 仅静态复测",
                symbol: "chevron.left.forwardslash.chevron.right",
                tone: "violet"
            )
            ScrollView {
                CodeRepairBody()
            }
            SheetFooter {
                Button("刷新备份") {
                    Task { await app.loadCodeBackups() }
                }
                .btn(.ghost, small: true)
                .disabled(app.codeRepair.busy || app.codeRepair.targetPath.isEmpty)
                Spacer()
                Button("关闭") { app.sheet = nil }
                    .btn(.secondary, small: true)
            }
        }
        .frame(width: 780, height: 700)
        .background(palette.bg)
    }
}

/// 弹窗主体（无 ScrollView 包裹，便于用 ImageRenderer 做离屏冒烟渲染）。
struct CodeRepairBody: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    /// 仅用于离屏渲染冒烟测试：ImageRenderer 不绘制 ScrollView 内容。
    var scrollable = true

    private var state: CodeRepairState { app.codeRepair }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            targetCard
            actionAnalysisSection
            if let inspection = state.inspectResult, state.preview == nil, state.apply == nil {
                inspectSection(inspection)
            }
            if let error = state.error, !error.isEmpty {
                CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
            }
            if let hint = state.hint, !hint.isEmpty, state.preview == nil {
                CalloutView(tone: "info", text: hint, symbol: "info.circle")
            }
            if state.busy, state.preview == nil, state.apply == nil {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(busyText)
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                }
            }
            if let diagnosis = state.diagnosis {
                agentSection(diagnosis)
            }
            if let apply = state.apply {
                applySection(apply)
            } else if let preview = state.preview {
                previewSection(preview)
            }
            if let rollback = state.rollback {
                rollbackSection(rollback)
            }
            backupsSection
        }
        .padding(16)
    }

    private var busyText: String {
        if state.generating {
            return state.taskMode == "modify"
                ? "正在按需求生成受控修改补丁…"
                : "Agent 正在取证并生成修复补丁：只读检查脚本、查手册与知识库…"
        }
        if state.agentRunning { return "Agent 正在自主取证：只读检查脚本、查手册与知识库…" }
        return "正在只读检查并生成 Diff 预览…"
    }

    // MARK: - 表单绑定

    private var targetBinding: Binding<String> {
        Binding(get: { app.codeRepair.targetPath }, set: { app.setCodeRepairTarget($0) })
    }

    private var modeBinding: Binding<String> {
        Binding(get: { app.codeRepair.requestedMode }, set: { app.setCodeRepairMode($0) })
    }

    private var taskModeBinding: Binding<String> {
        Binding(get: { app.codeRepair.taskMode }, set: { app.setCodeRepairTaskMode($0) })
    }

    private var instructionBinding: Binding<String> {
        Binding(get: { app.codeRepair.instruction }, set: { app.setCodeRepairInstruction($0) })
    }

    private var robotBinding: Binding<String> {
        Binding(get: { app.codeRepair.robotAlias ?? "" }, set: { app.setCodeRepairRobot($0.isEmpty ? nil : $0) })
    }

    // MARK: - 目标文件

    private var targetCard: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.system(size: 13))
                        .foregroundStyle(palette.violet)
                        .padding(.top, 2)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("目标脚本与任务模式")
                            .font(.system(size: 11, weight: .bold))
                        Text(state.robotAlias.map { "目标设备：\($0)" } ?? "支持本地脚本与已连接机器人远端脚本")
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(palette.muted)
                    }
                    Spacer()
                    if !state.resolvedMode.isEmpty {
                        Pill(
                            text: state.resolvedMode == "remote" ? "REMOTE" : "LOCAL",
                            tone: state.resolvedMode == "remote" ? "blue" : "muted"
                        )
                    }
                    if !state.edits.isEmpty {
                        Pill(text: "替换 \(state.edits.count) 处", tone: "violet")
                    }
                }
                TextField("输入 Python 脚本路径（如 /home/lemon/.../head.py 或本地路径）", text: targetBinding)
                    .textFieldStyle(.plain)
                    .font(.system(size: 11.5, design: .monospaced))
                    .fieldBox()
                HStack(spacing: 8) {
                    Picker("", selection: modeBinding) {
                        Text("自动").tag("auto")
                        Text("本地").tag("local")
                        Text("远端").tag("remote")
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .frame(width: 180)
                    Picker("", selection: taskModeBinding) {
                        Text("故障修复").tag("repair")
                        Text("按需求修改").tag("modify")
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .frame(width: 190)
                    if let robots = app.activeSession?.robots, !robots.isEmpty {
                        Picker("", selection: robotBinding) {
                            Text("主机器人").tag("")
                            ForEach(robots, id: \.host) { robot in
                                Text("\(robot.displayAlias) · \(robot.host)").tag(robot.alias ?? robot.host)
                            }
                        }
                        .labelsHidden()
                        .frame(maxWidth: 190)
                    }
                    Spacer()
                }
                TextField(
                    state.taskMode == "modify"
                        ? "描述具体修改需求，例如：把摇头幅度降到 ±20°、动作重复两次并在结束时打印完成日志"
                        : "可选：补充现场现象或报错信息，辅助定位软件参数或动作帧超限",
                    text: instructionBinding,
                    axis: .vertical
                )
                .textFieldStyle(.plain)
                .font(.system(size: 11))
                .lineLimit(2...4)
                .fieldBox()
                if !state.reason.isEmpty {
                    Text("补丁说明：\(state.reason)")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 8) {
                    Button {
                        Task { await app.inspectCodeTarget() }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "magnifyingglass")
                            Text(state.busy && !state.generating ? "检查中…" : "只读检查")
                        }
                    }
                    .btn(.secondary, small: true)
                    .disabled(state.busy || state.targetPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .help("只读静态检查：语法、ROS 引用、依赖与课程动作帧静态安全分析，不写文件。")
                    Button {
                        Task { await app.generateCodeFix() }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: state.taskMode == "modify" ? "wand.and.stars" : "cpu")
                            Text(generateButtonTitle)
                        }
                    }
                    .btn(.primary, small: true)
                    .disabled(state.busy || state.targetPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .help("按任务模式调用服务端 Agent 生成受控补丁预览；写入仍需你明确确认。")
                    if state.apply == nil, !state.edits.isEmpty {
                        Button("重新预览") {
                            Task { await app.runCodePreview() }
                        }
                        .btn(.secondary, small: true)
                        .disabled(state.busy)
                    }
                    Spacer()
                    Text("先预览代码差异与动作安全检查，确认写入前自动备份并执行静态复测。")
                        .font(.system(size: 9))
                        .foregroundStyle(palette.faint)
                        .multilineTextAlignment(.trailing)
                }
            }
        }
    }

    private var generateButtonTitle: String {
        if state.generating { return "生成中…" }
        return state.taskMode == "modify" ? "AI 按需求生成补丁" : "AI 生成修复补丁"
    }

    // MARK: - 动作帧静态安全分析

    @ViewBuilder
    private var actionAnalysisSection: some View {
        if let analysis = state.effectiveActionAnalysis,
           (analysis.totalCalls ?? 0) > 0 || !(analysis.findings ?? []).isEmpty {
            PanelBox {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        SectionTitle(symbol: "shield", "动作帧静态安全分析")
                        Spacer()
                        Pill(text: "调用 \(analysis.totalCalls ?? 0) 处 · \(analysis.totalFrames ?? 0) 帧", tone: "muted")
                        if (analysis.blockingCount ?? 0) > 0 {
                            Pill(text: "阻断 \(analysis.blockingCount ?? 0) 项", tone: "fail")
                        } else {
                            Pill(text: "限位合规", tone: "ok")
                        }
                    }
                    let findings = analysis.findings ?? []
                    ForEach(Array(findings.prefix(10).enumerated()), id: \.offset) { _, finding in
                        actionFindingRow(finding)
                    }
                }
            }
        }
    }

    private func actionFindingRow(_ finding: CodeActionFinding) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Pill(text: finding.severityLabel, tone: finding.severityTone)
            Text(finding.line.map { "L\($0)" } ?? "—")
                .font(.system(size: 9.5, design: .monospaced))
                .foregroundStyle(palette.muted)
                .frame(width: 36, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                Text((finding.jointId.map { "J\($0) · " } ?? "") + (finding.message ?? finding.ruleId ?? ""))
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                if let suggestion = finding.suggestion, !suggestion.isEmpty {
                    Text(suggestion)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private func inspectSection(_ inspection: CodeInspectResult) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "checklist", "只读检查结果")
                    Spacer()
                    if let summary = inspection.summary {
                        Pill(
                            text: severityLabel(summary.status),
                            tone: summary.status == "PASS" ? "ok" : (summary.status == "FAIL" ? "fail" : "warn")
                        )
                        Pill(text: "阻断 \(summary.blockingCount ?? 0) · 警告 \(summary.warningCount ?? 0)", tone: "muted")
                    }
                }
                KVRow(key: "文件", value: inspection.targetPath ?? state.targetPath, mono: true)
                KVRow(key: "行数", value: "\(inspection.lineCount ?? 0)")
                if let syntax = inspection.syntax {
                    if syntax.ok == true {
                        KVRow(key: "语法", value: "通过")
                    } else if syntax.ok == false {
                        let line = syntax.line.map { "第 \($0) 行：" } ?? ""
                        KVRow(key: "语法", value: "未通过 — \(line)\(syntax.message ?? syntax.errorType ?? "")")
                    } else {
                        KVRow(key: "语法", value: "未验证 — \(syntax.message ?? syntax.errorType ?? "")")
                    }
                }
                let nonAction = (inspection.findings ?? []).filter { $0.checkId != "ACTION" && $0.ruleId?.hasPrefix("ACTION-") != true }
                ForEach(Array(nonAction.prefix(10).enumerated()), id: \.offset) { _, finding in
                    actionFindingRow(finding)
                }
            }
        }
    }

    private func severityLabel(_ status: String?) -> String {
        switch status {
        case "PASS": return "通过"
        case "FAIL": return "存在阻断"
        case "WARN": return "存在警告"
        default: return status ?? "—"
        }
    }

    // MARK: - Agent 自主诊断

    @ViewBuilder
    private func agentSection(_ diagnosis: CodeAgentDiagnosis) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "cpu", "Agent 自主诊断")
                    Spacer()
                    Pill(text: app.categoryLabel(diagnosis.faultCategory), tone: app.categoryTone(diagnosis.faultCategory))
                    if let confidence = diagnosis.confidence, !confidence.isEmpty {
                        Pill(text: confidenceLabel(confidence), tone: confidence == "confirmed" ? "ok" : "warn")
                    }
                }
                if let summary = diagnosis.summary, !summary.isEmpty {
                    Text(summary)
                        .font(.system(size: 11.5))
                        .lineSpacing(3)
                        .foregroundStyle(palette.text)
                        .textSelection(.enabled)
                }
                if let causes = diagnosis.rootCauses, !causes.isEmpty {
                    findingsList(
                        title: "候选根因",
                        items: causes.map {
                            CodeFindingDeltaItem(
                                id: $0.category,
                                line: nil,
                                message: [
                                    $0.cause ?? "",
                                    $0.evidence.map { "（证据：\($0)）" } ?? ""
                                ].joined()
                            )
                        },
                        tone: "warn"
                    )
                }
                if let next = diagnosis.nextSteps, !next.isEmpty {
                    findingsList(
                        title: "下一步建议",
                        items: next.map { CodeFindingDeltaItem(message: $0) },
                        tone: "info"
                    )
                }
                if let refs = diagnosis.manualRefs, !refs.isEmpty {
                    findingsList(
                        title: "手册依据",
                        items: refs.map {
                            CodeFindingDeltaItem(
                                id: nil,
                                line: $0.page,
                                message: "\($0.doc ?? "")\($0.note.map { " — \($0)" } ?? "")"
                            )
                        },
                        tone: "muted"
                    )
                }
                if !state.agentTrace.isEmpty {
                    agentTraceList
                }
                if !state.agentModel.isEmpty {
                    Text("模型 \(state.agentModel) · \(state.agentRoundsUsed ?? 0) 轮工具调用")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
                CalloutView(
                    tone: "info",
                    text: "Agent 只读取证据与生成补丁预演；写入仍需你确认，且不会自动运行脚本或让机器人运动。",
                    symbol: "info.circle"
                )
            }
        }
    }

    private var agentTraceList: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("工具调用轨迹")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.muted)
            // 同一轮里可能有多次同名工具调用，摘要也可能相同：按位置取 id，避免重复。
            ForEach(Array(state.agentTrace.enumerated()), id: \.offset) { _, item in
                HStack(spacing: 5) {
                    Image(systemName: item.ok == true ? "checkmark.circle" : "xmark.circle")
                        .font(.system(size: 9))
                        .foregroundStyle(item.ok == true ? palette.ok : palette.red)
                    Text("R\(item.round ?? 0)")
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .frame(width: 30, alignment: .leading)
                    Text(item.tool ?? "tool")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(palette.muted)
                    Text("· \(item.summary ?? "")")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.faint)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer()
                    if let ms = item.ms {
                        Text("\(Int(ms))ms")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.faint)
                    }
                }
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt, in: Radii.shape(Radii.small))
    }

    private func confidenceLabel(_ confidence: String) -> String {
        switch confidence {
        case "confirmed": return "已证实"
        case "suspected": return "高度怀疑"
        default: return "证据不足"
        }
    }

    // MARK: - 预览

    private func previewSection(_ preview: CodePreview) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PanelBox {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        SectionTitle(symbol: "eye", "补丁预览")
                        Spacer()
                        Pill(text: previewStatusLabel(preview.status), tone: previewStatusTone(preview.status))
                    }
                    KVRow(key: "文件", value: preview.targetPath ?? state.targetPath, mono: true)
                    KVRow(key: "改动", value: "+\(preview.diff?.added ?? 0) / -\(preview.diff?.removed ?? 0) 行（\(preview.diff?.hunks ?? 0) 个 hunk）")
                    if let syntax = preview.preflightSyntax {
                        if syntax.ok == true {
                            KVRow(key: "语法预检", value: "通过")
                        } else if syntax.ok == false {
                            let line = syntax.line.map { "第 \($0) 行：" } ?? ""
                            KVRow(key: "语法预检", value: "未通过 — \(line)\(syntax.message ?? syntax.errorType ?? "")")
                        } else {
                            KVRow(key: "语法预检", value: "未验证 — \(syntax.message ?? syntax.errorType ?? "无法完成语法检查")")
                        }
                    }
                    if let warnings = preview.warnings, !warnings.isEmpty {
                        ForEach(warnings, id: \.self) { warning in
                            CalloutView(tone: "warn", text: warning, symbol: "exclamationmark.triangle")
                        }
                    }
                    if let blocking = preview.newActionBlocking, !blocking.isEmpty {
                        CalloutView(
                            tone: "fail",
                            text: "补丁新增 \(blocking.count) 项动作帧安全阻断，服务端会拒绝写入（UNSAFE_ACTION_PATCH）。",
                            symbol: "xmark.shield"
                        )
                        ForEach(Array(blocking.prefix(10).enumerated()), id: \.offset) { _, finding in
                            actionFindingRow(finding)
                        }
                    }
                    if preview.canApply != true {
                        CalloutView(tone: "fail", text: "当前补丁未通过预检，服务端会拒绝写入。请重新检查文件或让模型修正补丁。", symbol: "xmark.shield")
                    }
                }
            }
            if let unified = preview.diff?.unified, !unified.isEmpty {
                DiffPanel(unified: unified, scrollable: scrollable)
            }
            HStack(spacing: 8) {
                Button {
                    Task { await app.applyCodeRepair() }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "checkmark.shield")
                        Text("确认写入并静态复测")
                    }
                }
                .btn(.amber, small: true)
                .disabled(state.busy || preview.canApply != true)
                Spacer()
            }
        }
    }

    // MARK: - 写入结果

    private func applySection(_ apply: CodeApply) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "checkmark.shield", "写入结果")
                    Spacer()
                    Pill(
                        text: verificationLabel(apply.verificationStatus),
                        tone: verificationTone(apply.verificationStatus)
                    )
                }
                if apply.autoRolledBack == true || apply.status == "rolled_back_after_verify_fail" {
                    CalloutView(tone: "warn", text: "静态复测未通过，已自动回滚到备份。", symbol: "arrow.counterclockwise")
                }
                KVRow(key: "文件", value: apply.targetPath ?? state.targetPath, mono: true)
                KVRow(key: "备份", value: apply.backupPath ?? "—", mono: true)
                if let delta = apply.delta {
                    KVRow(
                        key: "阻塞项",
                        value: "\(delta.beforeBlockingCount ?? 0) → \(delta.afterBlockingCount ?? 0)"
                    )
                    if let fixed = delta.fixedFindings, !fixed.isEmpty {
                        findingsList(title: "已消除", items: fixed, tone: "ok")
                    }
                    if let remaining = delta.remainingBlocking, !remaining.isEmpty {
                        findingsList(title: "仍存在阻塞项", items: remaining, tone: "fail")
                    }
                    if let added = delta.newFindings, !added.isEmpty {
                        findingsList(title: "新增发现", items: added, tone: "warn")
                    }
                }
                if let warnings = apply.warnings, !warnings.isEmpty {
                    ForEach(warnings, id: \.self) { warning in
                        CalloutView(tone: "warn", text: warning, symbol: "exclamationmark.triangle")
                    }
                }
            }
        }
    }

    private func findingsList(title: String, items: [CodeFindingDeltaItem], tone: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(palette.tone(tone))
            ForEach(items, id: \.key) { item in
                HStack(alignment: .top, spacing: 5) {
                    Text(item.line.map { "L\($0)" } ?? "—")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(palette.muted)
                        .frame(width: 36, alignment: .leading)
                    Text(item.message ?? item.id ?? "")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.text)
                        .textSelection(.enabled)
                }
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.tone(tone).opacity(0.06), in: Radii.shape(Radii.small))
        .overlay(Radii.shape(Radii.small).stroke(palette.tone(tone).opacity(0.25), lineWidth: 1))
    }

    // MARK: - 回滚结果

    private func rollbackSection(_ rollback: CodeRollback) -> some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "arrow.counterclockwise", "回滚结果")
                    Spacer()
                    Pill(text: "已回滚", tone: "ok")
                }
                KVRow(key: "文件", value: rollback.targetPath ?? state.targetPath, mono: true)
                KVRow(key: "来源备份", value: rollback.backupPath ?? "—", mono: true)
                if let syntax = rollback.verifyAfter?.syntax {
                    KVRow(key: "语法预检", value: syntaxLabel(syntax.ok))
                }
                if let summary = rollback.verifyAfter?.summary {
                    KVRow(key: "复检状态", value: summary.status ?? "—")
                }
            }
        }
    }

    // MARK: - 备份

    private var backupsSection: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(symbol: "clock.arrow.circlepath", "本会话备份")
                if state.backups.isEmpty {
                    Text("还没有该文件的备份。写入成功后会在目标目录 .roban-doctor-backups/ 生成。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                } else {
                    ForEach(state.backups) { item in
                        backupRow(item)
                    }
                }
                if let pending = state.pendingRollback {
                    VStack(alignment: .leading, spacing: 7) {
                        CalloutView(
                            tone: "warn",
                            text: "确认回滚？将用备份 \(Fmt.fileName(pending.backupPath)) 恢复目标文件并执行静态复检。",
                            symbol: "exclamationmark.triangle"
                        )
                        HStack(spacing: 8) {
                            Button("取消") { app.cancelCodeRollback() }
                                .btn(.secondary, small: true)
                                .disabled(state.busy)
                            Button("确认回滚") {
                                Task { await app.confirmCodeRollback() }
                            }
                            .btn(.danger, small: true)
                            .disabled(state.busy)
                            Spacer()
                        }
                    }
                }
            }
        }
    }

    private func backupRow(_ item: CodeBackupInfo) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: "archivebox")
                .font(.system(size: 10))
                .foregroundStyle(palette.muted)
            VStack(alignment: .leading, spacing: 1) {
                Text(Fmt.fileName(item.backupPath))
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text("\(Fmt.dateTime(iso: item.appliedAt)) · \(item.robotAlias.map { "\($0) · " } ?? "")\(item.mode ?? "local") · \(item.verificationStatus ?? "—")")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
            }
            Spacer()
            if item.rolledBackAt != nil {
                Pill(text: "已回滚", tone: "muted")
            } else {
                Button("回滚…") { app.requestCodeRollback(item) }
                    .btn(.secondary, small: true)
                    .disabled(state.busy)
            }
        }
        .padding(.vertical, 2)
    }

    // MARK: - 文案

    private func syntaxLabel(_ ok: Bool?) -> String {
        if ok == true { return "通过" }
        if ok == false { return "未通过" }
        return "未验证"
    }

    private func previewStatusLabel(_ status: String?) -> String {
        switch status {
        case "ready": return "READY"
        case "blocked_syntax": return "SYNTAX BLOCKED"
        case "blocked_forbidden": return "FORBIDDEN"
        case "blocked_motion_limit": return "ACTION BLOCKED"
        default: return (status ?? "preview").uppercased()
        }
    }

    private func previewStatusTone(_ status: String?) -> String {
        switch status {
        case "ready": return "ok"
        case "blocked_syntax", "blocked_forbidden", "blocked_motion_limit": return "fail"
        default: return "muted"
        }
    }

    private func verificationLabel(_ status: String?) -> String {
        switch status {
        case "static_verified": return "STATIC VERIFIED"
        case "partial_motion_unverified": return "MOTION UNVERIFIED"
        case "static_failed": return "STATIC FAILED"
        default: return (status ?? "applied").uppercased()
        }
    }

    private func verificationTone(_ status: String?) -> String {
        switch status {
        case "static_verified": return "ok"
        case "partial_motion_unverified": return "warn"
        case "static_failed": return "fail"
        default: return "muted"
        }
    }
}

// MARK: - Unified Diff 面板

struct DiffPanel: View {
    @Environment(\.palette) private var palette
    let unified: String
    var scrollable = true

    private var lines: [String] { unified.components(separatedBy: "\n") }

    private var viewportHeight: CGFloat {
        let content = CGFloat(min(lines.count, 18)) * 16 + 12
        return max(52, min(content, 300))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "doc.text").font(.system(size: 10))
                Text("UNIFIED DIFF")
                    .font(.system(size: 9.5, weight: .semibold))
                    .tracking(0.6)
                Spacer()
                Text("+ 新增 / - 删除")
                    .font(.system(size: 9))
            }
            .foregroundStyle(palette.muted)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            Rectangle().fill(palette.line).frame(height: 1)
            if scrollable {
                ScrollView([.horizontal, .vertical], showsIndicators: true) {
                    linesStack
                }
                .frame(height: viewportHeight)
            } else {
                linesStack
            }
        }
        .background(palette.panelAlt, in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    private var linesStack: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line.isEmpty ? " " : line)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(color(for: line))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 1)
            }
        }
        .padding(.vertical, 5)
    }

    private func color(for line: String) -> Color {
        if line.hasPrefix("+++") || line.hasPrefix("---") { return palette.muted }
        if line.hasPrefix("+") { return palette.ok }
        if line.hasPrefix("-") { return palette.red }
        if line.hasPrefix("@@") { return palette.blue }
        return palette.text
    }
}
