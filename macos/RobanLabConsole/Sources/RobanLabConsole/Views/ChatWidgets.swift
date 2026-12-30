import SwiftUI

// MARK: - 会话内联活动窗口（render_widget）

/// 模型回答中嵌入的可交互小窗口：快捷回复 / 运动测试规划 / 实验室台账。
struct ChatWidgetView: View {
    let widget: ChatWidget

    var body: some View {
        switch widget.kind {
        case "choices":
            ChoicesWidgetCard(widget: widget)
        case "motion_panel":
            MotionWidgetCard(widget: widget)
        case "fleet_panel":
            FleetWidgetCard(widget: widget)
        default:
            EmptyView()
        }
    }
}

/// 统一的「活动窗口」外框：标题栏 + 内容区，风格与主界面 PanelBox 保持一致。
struct ActivityWindowCard<Content: View>: View {
    @Environment(\.palette) private var palette
    let symbol: String
    let title: String
    let badge: String
    let content: () -> Content

    init(symbol: String, title: String, badge: String, @ViewBuilder content: @escaping () -> Content) {
        self.symbol = symbol
        self.title = title
        self.badge = badge
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                Image(systemName: symbol)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(palette.accentFg)
                Text(title)
                    .font(.system(size: 11.5, weight: .bold))
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                Spacer(minLength: 6)
                Text(badge)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(palette.violet)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(palette.violet.opacity(0.10), in: Capsule())
                    .overlay(Capsule().stroke(palette.violet.opacity(0.28), lineWidth: 0.8))
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.panelAlt)

            Rectangle()
                .fill(palette.line)
                .frame(height: 1)

            VStack(alignment: .leading, spacing: 9) {
                content()
            }
            .padding(11)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel)
        .clipShape(Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.lineStrong, lineWidth: 1))
        .shadow(color: palette.text.opacity(0.08), radius: 9, x: 0, y: 3)
    }
}

// MARK: - 快捷回复（GPT 式可点击选项）

struct ChoicesWidgetCard: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let widget: ChatWidget
    @State private var picked: String?

    var body: some View {
        ActivityWindowCard(symbol: widget.symbol, title: widget.displayTitle, badge: "快捷回复") {
            if let question = widget.question, !question.isEmpty, question != widget.displayTitle {
                Text(question)
                    .font(.system(size: 11.5))
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            let options = widget.validOptions
            if options.isEmpty {
                Text("没有可用的回复选项")
                    .font(.system(size: 11))
                    .foregroundStyle(palette.faint)
            } else {
                VStack(spacing: 5) {
                    ForEach(options) { option in
                        optionButton(option)
                    }
                }
            }
            Text(footerText)
                .font(.system(size: 9.5))
                .foregroundStyle(palette.faint)
        }
    }

    private var footerText: String {
        if let note = widget.note, !note.isEmpty { return note }
        return "点击选项即作为你的下一条消息发送给模型"
    }

    private func optionButton(_ option: ChatWidgetOption) -> some View {
        let selected = picked == option.sendText
        let disabled = app.modelBusy || app.hasRunningRun
        return Button {
            picked = option.sendText
            app.chatWidgetSendQuickReply(option.sendText)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: selected ? "checkmark.circle.fill" : "arrow.up.right.circle")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(selected ? palette.accentFg : palette.violet)
                Text(option.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(palette.text)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                selected ? palette.accent.opacity(0.18) : palette.panelAlt,
                in: Radii.shape(Radii.small)
            )
            .overlay(
                Radii.shape(Radii.small)
                    .stroke(selected ? palette.accent : palette.line, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: Radii.small, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled && !selected ? 0.6 : 1)
    }
}

// MARK: - 运动测试规划活动窗口

struct MotionWidgetCard: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let widget: ChatWidget

    @State private var joints: Set<Int>
    @State private var supportMode: String
    @State private var testId: String
    @State private var registry: MotionRegistry?
    @State private var casePreview: MotionPrepared?
    @State private var caseLoading = false
    @State private var caseError: String?
    @State private var plan: MotionPlanSuiteResponse?
    @State private var planError: String?
    @State private var planning = false
    @State private var showAllSteps = false
    @State private var applying = false
    @State private var planGeneration = 0
    @State private var caseGeneration = 0

    init(
        widget: ChatWidget,
        initialRegistry: MotionRegistry? = nil,
        initialPlan: MotionPlanSuiteResponse? = nil
    ) {
        self.widget = widget
        _joints = State(initialValue: Set(widget.normalizedJoints))
        _supportMode = State(initialValue: widget.normalizedSupportMode)
        _testId = State(initialValue: (widget.testId ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
        _registry = State(initialValue: initialRegistry)
        _plan = State(initialValue: initialPlan)
    }

    private var planKey: String {
        "\(joints.sorted().map(String.init).joined(separator: ","))|\(supportMode)"
    }

    var body: some View {
        ActivityWindowCard(
            symbol: widget.symbol,
            title: widget.displayTitle,
            badge: "活动窗口 · 仅规划"
        ) {
            if !widget.trimmedFaultText.isEmpty {
                faultBox
            }
            jointsSection
            supportModeSection
            caseSection
            planSection
            actionRow
            Text(widget.note?.isEmpty == false
                 ? widget.note!
                 : "窗口只做只读规划，不驱动电机；执行仍需在运动测试页完成预演、逐次审批与立即停止确认。")
                .font(.system(size: 9.5))
                .foregroundStyle(palette.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .task {
            if registry == nil {
                registry = try? await app.chatWidgetLoadMotionRegistry()
            }
        }
        .task(id: planKey) {
            await refreshPlan()
        }
        .task(id: testId) {
            await loadCase()
        }
    }

    private var faultBox: some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "text.quote")
                .font(.system(size: 10))
                .foregroundStyle(palette.orange)
                .padding(.top, 1)
            Text(widget.trimmedFaultText)
                .font(.system(size: 11))
                .foregroundStyle(palette.muted)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt, in: Radii.shape(Radii.small))
    }

    private var jointsSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text("隔离关节（点选切换）")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(palette.muted)
                Spacer(minLength: 4)
                Text(joints.isEmpty ? "未隔离" : MotionTestOptions.jointList(Array(joints)))
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(joints.isEmpty ? palette.faint : palette.orange)
                    .lineLimit(1)
                if !joints.isEmpty {
                    Button("清空") { joints = [] }
                        .btn(.ghost, small: true)
                        .help("清空隔离关节")
                }
            }
            MotionJointToggleGrid(selected: $joints, joints: registry?.allJoints ?? [])
        }
    }

    private var supportModeSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("支撑工况")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(palette.muted)
            HStack(spacing: 5) {
                ForEach(MotionTestOptions.supportModes, id: \.0) { key, label in
                    let on = supportMode == key
                    Button(label) { supportMode = key }
                        .font(.system(size: 9.5, weight: .semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .foregroundStyle(on ? palette.accentInk : palette.muted)
                        .background(on ? palette.accent : palette.panelAlt, in: Capsule())
                        .overlay(Capsule().stroke(on ? palette.accent : palette.line, lineWidth: 1))
                        .buttonStyle(.plain)
                }
            }
        }
    }

    private var currentCase: MotionCase? {
        if let testCase = casePreview?.testCase { return testCase }
        return registry?.allCases.first { $0.testId == testId }
    }

    private var caseSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text("用例")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(palette.muted)
                if let registry, !registry.allCases.isEmpty {
                    Menu {
                        ForEach(registry.allCases) { item in
                            Button("\(item.testId) · \(item.displayTitle)") { testId = item.testId }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(testId.isEmpty ? "选择用例" : testId)
                                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.system(size: 8, weight: .semibold))
                        }
                        .foregroundStyle(palette.text)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(palette.panelAlt, in: Radii.shape(Radii.small))
                        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                } else {
                    Text(testId.isEmpty ? "—" : testId)
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(palette.text)
                }
                Spacer(minLength: 4)
                if caseLoading { ProgressView().controlSize(.mini) }
                if let testCase = currentCase {
                    Pill(text: MotionTestOptions.lifecycleLabel(testCase.lifecycle), tone: MotionTestOptions.lifecycleTone(testCase.lifecycle))
                    if testCase.requiresSuspension == true {
                        Pill(text: "需悬吊", tone: "warn")
                    }
                }
            }
            if let testCase = currentCase {
                let ids = testCase.effectiveJointIds
                let supportText = testCase.requiresSuspension == true ? "需动态悬吊" : "稳定支撑"
                Text("\(testCase.displayTitle) · 关节 \(MotionTestOptions.jointList(ids)) · \(supportText)")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.faint)
                    .lineLimit(2)
            } else if let caseError, !caseError.isEmpty {
                Text("用例信息读取失败：\(caseError)")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.red)
            }
        }
    }

    private var planSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text("降级验机队列")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(palette.muted)
                if planning {
                    ProgressView().controlSize(.mini)
                } else if let plan {
                    Pill(text: "\(plan.allSteps.count) 步", tone: "accent")
                    if plan.needsSuspension == true {
                        Pill(text: "需悬吊", tone: "warn")
                    }
                }
                Spacer(minLength: 0)
                Button {
                    Task { await refreshPlan() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 10, weight: .semibold))
                }
                .btn(.ghost, small: true)
                .help("重新生成降级验机队列")
                .disabled(planning)
            }
            if let planError, !planError.isEmpty {
                CalloutView(tone: "fail", text: planError)
            } else if let plan {
                let steps = plan.allSteps
                if steps.isEmpty {
                    Text("当前工况下没有可执行的验机步骤")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                } else {
                    let visible = showAllSteps ? steps : Array(steps.prefix(4))
                    VStack(spacing: 4) {
                        ForEach(visible) { step in
                            stepRow(step)
                        }
                    }
                    if steps.count > 4 {
                        Button(showAllSteps ? "收起步骤" : "展开全部 \(steps.count) 步") {
                            showAllSteps.toggle()
                        }
                        .btn(.ghost, small: true)
                    }
                }
                if let manual = plan.manualOrRepair, !manual.isEmpty {
                    let titles = manual.prefix(3).compactMap { item -> String? in
                        let id = item.jointId.map { "J\($0)" } ?? ""
                        let reason = item.title ?? item.reason ?? ""
                        let text = [id, reason].filter { !$0.isEmpty }.joined(separator: " ")
                        return text.isEmpty ? nil : text
                    }
                    if !titles.isEmpty {
                        Text("人工处理/维修：\(titles.joined(separator: "；"))\(manual.count > 3 ? " 等 \(manual.count) 项" : "")")
                            .font(.system(size: 10))
                            .foregroundStyle(palette.orange)
                            .lineLimit(2)
                    }
                }
            } else if !planning {
                Text("正在等待规划结果…")
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private func stepRow(_ step: MotionPlanStep) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text("\(step.stepNo ?? 0)")
                .font(.system(size: 9, weight: .bold, design: .monospaced))
                .foregroundStyle(palette.muted)
                .frame(width: 17, height: 17)
                .background(palette.panelAlt, in: Circle())
                .overlay(Circle().stroke(palette.line, lineWidth: 0.8))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(step.testId ?? "—")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundStyle(palette.text)
                        .lineLimit(1)
                    Text(step.title ?? "")
                        .font(.system(size: 10))
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                HStack(spacing: 4) {
                    let ids = step.testedJointIds ?? step.jointIds ?? []
                    if !ids.isEmpty {
                        Text("J" + ids.map(String.init).joined(separator: ","))
                            .font(.system(size: 9, design: .monospaced))
                            .foregroundStyle(palette.faint)
                            .lineLimit(1)
                    }
                    if step.degraded == true {
                        Pill(text: "降级", tone: "warn")
                    }
                    if step.requiresSuspension == true {
                        Pill(text: "需悬吊", tone: "orange")
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.55), in: Radii.shape(Radii.small))
        .help(step.decisionReason ?? step.clearanceNotice ?? "")
    }

    private var actionRow: some View {
        HStack(spacing: 6) {
            Button {
                Task { await applyToMotionPage() }
            } label: {
                HStack(spacing: 4) {
                    if applying {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.down.to.line")
                    }
                    Text(applying ? "正在填入…" : "填入运动测试页")
                }
            }
            .btn(.primary, small: true)
            .disabled(applying || planning)

            Button {
                app.chatWidgetOpenMotionPage(caseId: testId)
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.up.right.square")
                    Text("打开运动测试页")
                }
            }
            .btn(.secondary, small: true)
            Spacer(minLength: 0)
        }
    }

    private func refreshPlan() async {
        let js = Array(joints).sorted()
        let mode = supportMode
        planGeneration &+= 1
        let generation = planGeneration
        planning = true
        planError = nil
        do {
            let result = try await app.chatWidgetPlanMotion(joints: js, supportMode: mode)
            guard generation == planGeneration else { return }
            plan = result
            planning = false
            if testId.isEmpty, let first = result.allSteps.first?.testId, !first.isEmpty {
                testId = first
            }
        } catch {
            guard generation == planGeneration else { return }
            planError = error.localizedDescription
            planning = false
        }
    }

    private func loadCase() async {
        let current = testId.trimmingCharacters(in: .whitespacesAndNewlines)
        caseGeneration &+= 1
        let generation = caseGeneration
        guard !current.isEmpty else {
            casePreview = nil
            caseError = nil
            caseLoading = false
            return
        }
        caseLoading = true
        caseError = nil
        do {
            let preview = try await app.chatWidgetLoadMotionCase(current)
            guard generation == caseGeneration, current == testId else { return }
            casePreview = preview
            caseLoading = false
        } catch {
            guard generation == caseGeneration, current == testId else { return }
            casePreview = nil
            caseError = error.localizedDescription
            caseLoading = false
        }
    }

    private func applyToMotionPage() async {
        applying = true
        await app.chatWidgetApplyMotion(
            testId: testId,
            joints: Array(joints).sorted(),
            supportMode: supportMode,
            faultText: widget.trimmedFaultText
        )
        applying = false
    }
}

/// 22 关节紧凑点选网格（运动活动窗口使用）。
struct MotionJointToggleGrid: View {
    @Environment(\.palette) private var palette
    @Binding var selected: Set<Int>
    let joints: [MotionJointInfo]

    var body: some View {
        let byId = Dictionary(uniqueKeysWithValues: joints.map { ($0.id, $0) })
        LazyVGrid(
            columns: Array(repeating: GridItem(.flexible(minimum: 22), spacing: 3), count: 11),
            spacing: 3
        ) {
            ForEach(1...22, id: \.self) { id in
                let on = selected.contains(id)
                Button {
                    if on { selected.remove(id) } else { selected.insert(id) }
                } label: {
                    Text("J\(id)")
                        .font(.system(size: 8.5, weight: .semibold, design: .monospaced))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .frame(maxWidth: .infinity, minHeight: 21)
                        .foregroundStyle(on ? palette.orange : palette.muted)
                        .background(
                            on ? palette.orange.opacity(0.14) : palette.panelAlt,
                            in: Radii.shape(Radii.small)
                        )
                        .overlay(
                            Radii.shape(Radii.small)
                                .stroke(on ? palette.orange : palette.line, lineWidth: on ? 1.4 : 0.8)
                        )
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(jointHelp(id, info: byId[id]))
            }
        }
    }

    private func jointHelp(_ id: Int, info: MotionJointInfo?) -> String {
        var parts = ["J\(id)"]
        if let info {
            if let label = info.label, !label.isEmpty { parts.append(label) }
            if let group = info.group, !group.isEmpty { parts.append(info.groupLabel) }
            if info.requiresSuspension == true { parts.append("需悬吊") }
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - 实验室台账活动窗口

struct FleetWidgetCard: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let widget: ChatWidget

    @State private var selectedId: String?
    @State private var showAllRobots = false
    @State private var report: FleetReport?
    @State private var reportRobotId: String?
    @State private var reportGenerating = false
    @State private var reportLoading = false
    @State private var reportError: String?
    @State private var expandedReport = false
    @State private var reportGeneration = 0

    init(widget: ChatWidget) {
        self.widget = widget
        let focus = (widget.robotId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        _selectedId = State(initialValue: focus.isEmpty ? nil : focus)
    }

    var body: some View {
        ActivityWindowCard(
            symbol: widget.symbol,
            title: widget.displayTitle,
            badge: "活动窗口 · 只读总览"
        ) {
            summaryRow
            if let error = app.fleet.error, app.fleetRobots.isEmpty {
                CalloutView(tone: "fail", text: "台账读取失败：\(error)")
                Button("重试") {
                    Task { await app.chatWidgetLoadFleet(force: true); syncSelection() }
                }
                .btn(.secondary, small: true)
            } else if app.fleetRobots.isEmpty && !app.fleet.loading {
                Text("台账中还没有登记机器人。")
                    .font(.system(size: 11))
                    .foregroundStyle(palette.faint)
                Button("打开台账页登记") {
                    app.chatWidgetOpenFleetPage(robotId: nil)
                }
                .btn(.secondary, small: true)
            } else {
                robotList
                if let robot = selectedRobot {
                    detailCard(robot)
                }
            }
            Text(widget.note?.isEmpty == false
                 ? widget.note!
                 : "只读总览；修改台账、连接机器人、批量体检、多机对比与修复请打开台账页按流程确认。")
                .font(.system(size: 9.5))
                .foregroundStyle(palette.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .task {
            await app.chatWidgetLoadFleet()
            syncSelection()
            await loadExistingReportIfAny()
        }
    }

    private var selectedRobot: FleetRobot? {
        guard let selectedId else { return nil }
        return app.fleetRobots.first { $0.id == selectedId }
    }

    private var summaryRow: some View {
        HStack(spacing: 5) {
            if let summary = app.fleet.summary {
                miniStat("总数", summary.total, tone: "muted")
                miniStat("正常", summary.healthy, tone: "ok")
                miniStat("注意", summary.warn, tone: "warn")
                miniStat("异常", summary.fail, tone: "fail")
                if let unreachable = summary.unreachable, unreachable > 0 {
                    miniStat("不可达", unreachable, tone: "fail")
                }
                if let disabled = summary.withDisabledJoints, disabled > 0 {
                    miniStat("带隔离关节", disabled, tone: "orange")
                }
            } else if app.fleet.loading {
                ProgressView().controlSize(.mini)
                Text("正在读取台账…")
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
            }
            Spacer(minLength: 0)
            Button {
                Task {
                    await app.chatWidgetLoadFleet(force: true)
                    syncSelection()
                }
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: "arrow.clockwise")
                    Text("刷新")
                }
            }
            .btn(.ghost, small: true)
            .disabled(app.fleet.loading)
        }
    }

    private func miniStat(_ label: String, _ value: Int?, tone: String) -> some View {
        HStack(spacing: 3) {
            Text(label).font(.system(size: 9.5)).foregroundStyle(palette.muted)
            Text("\(value ?? 0)")
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .foregroundStyle((value ?? 0) > 0 ? palette.tone(tone) : palette.faint)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(palette.panelAlt, in: Capsule())
        .overlay(Capsule().stroke(palette.line, lineWidth: 0.8))
    }

    private var robotList: some View {
        let robots = app.fleetRobots
        let visible = showAllRobots ? robots : Array(robots.prefix(6))
        return VStack(alignment: .leading, spacing: 4) {
            ForEach(visible) { robot in
                robotRow(robot)
            }
            if robots.count > 6 {
                Button(showAllRobots ? "收起列表" : "显示全部 \(robots.count) 台") {
                    showAllRobots.toggle()
                }
                .btn(.ghost, small: true)
            }
        }
    }

    private func robotRow(_ robot: FleetRobot) -> some View {
        let selected = selectedId == robot.id
        return Button {
            selectedId = robot.id
            Task { await loadExistingReportIfAny() }
        } label: {
            HStack(spacing: 7) {
                Circle()
                    .fill(palette.tone(FleetLabels.overallStatusTone(robot)))
                    .frame(width: 7, height: 7)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(robot.id)
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(palette.text)
                        if let name = robot.name, !name.isEmpty, name != robot.id {
                            Text(name)
                                .font(.system(size: 10.5))
                                .foregroundStyle(palette.muted)
                                .lineLimit(1)
                        }
                        if let model = robot.model, !model.isEmpty {
                            Text(model)
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                                .lineLimit(1)
                        }
                    }
                    Text(FleetLabels.robotSubtitle(robot))
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if let joints = robot.disabledJointIds, !joints.isEmpty {
                    Pill(text: "隔离 \(joints.count) 轴", tone: "warn")
                }
                Pill(text: FleetLabels.overallStatusText(robot), tone: FleetLabels.overallStatusTone(robot))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                selected ? palette.violet.opacity(0.09) : palette.panelAlt.opacity(0.55),
                in: Radii.shape(Radii.small)
            )
            .overlay(
                Radii.shape(Radii.small)
                    .stroke(selected ? palette.violet.opacity(0.55) : palette.line, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: Radii.small, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func detailCard(_ robot: FleetRobot) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(robot.name?.isEmpty == false ? "\(robot.id) · \(robot.name!)" : robot.id)
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let verified = robot.lastVerifiedAt, !verified.isEmpty {
                    Text("SSH 已验证")
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                }
            }
            HStack(spacing: 5) {
                if let motion = robot.lastMotion {
                    Pill(
                        text: "运动 \(motion.verdictLabel ?? MotionTestOptions.verdictLabel(motion.verdict))",
                        tone: MotionTestOptions.verdictTone(motion.verdict)
                    )
                    if let tested = motion.testedCount {
                        Text("已测 \(tested) 轴\(motion.healthyCount.map { " · 健康 \($0)" } ?? "")")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.muted)
                    }
                } else if let selfcheck = robot.effectiveSelfcheck {
                    Pill(text: "自检 \(FleetLabels.selfcheckStatus(selfcheck.status))", tone: FleetLabels.statusTone(selfcheck.status))
                } else {
                    Pill(text: "尚未体检", tone: "muted")
                }
                Spacer(minLength: 0)
            }
            if let joints = robot.disabledJointIds, !joints.isEmpty {
                Text("台账故障关节：\(MotionTestOptions.jointList(joints))")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.orange)
                    .lineLimit(1)
            }
            if let notes = robot.notes, !notes.isEmpty {
                Text(notes)
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 6) {
                Button {
                    Task { await generateReport(robot.id) }
                } label: {
                    HStack(spacing: 4) {
                        if reportGenerating {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "doc.badge.plus")
                        }
                        Text(reportGenerating ? "正在生成…" : "生成验收报告")
                    }
                }
                .btn(.primary, small: true)
                .disabled(reportGenerating)

                Button {
                    app.chatWidgetOpenFleetPage(robotId: robot.id)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.up.right.square")
                        Text("在台账页管理")
                    }
                }
                .btn(.secondary, small: true)
                Spacer(minLength: 0)
            }
            if let reportError, !reportError.isEmpty {
                CalloutView(tone: "fail", text: reportError)
            }
            if let report, reportRobotId == robot.id {
                reportView(report)
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.45), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }

    private func reportView(_ report: FleetReport) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Pill(
                    text: "综合状态 \(report.overallStatus ?? "—")",
                    tone: FleetLabels.reportStatusTone(report.overallStatus)
                )
                Spacer(minLength: 4)
                if let path = report.reportPath, !path.isEmpty {
                    Text(path)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
            }
            if let rec = report.recommendation, !rec.isEmpty {
                Text(rec)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.text)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !report.motionSummaryText.isEmpty {
                Text("运动汇总：\(report.motionSummaryText)")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
                    .lineLimit(2)
            }
            if let markdown = report.markdown, !markdown.isEmpty {
                DisclosureGroup(isExpanded: $expandedReport) {
                    ScrollView {
                        Text(markdown)
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(palette.text)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(6)
                    }
                    .frame(maxHeight: 200)
                    .background(palette.panel, in: Radii.shape(Radii.small))
                    .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                    .padding(.top, 4)
                } label: {
                    Text("查看报告全文")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(palette.violet)
                }
            }
        }
        .padding(7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.small))
        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
    }

    private func syncSelection() {
        if let id = selectedId, app.fleetRobots.contains(where: { $0.id == id }) { return }
        if let focus = widget.robotId, app.fleetRobots.contains(where: { $0.id == focus }) {
            selectedId = focus
            return
        }
        selectedId = app.fleetRobots.first?.id
    }

    private func loadExistingReportIfAny() async {
        guard let id = selectedId, !id.isEmpty else { return }
        guard let robot = app.fleetRobots.first(where: { $0.id == id }) else { return }
        if reportRobotId == id, report != nil { return }
        guard robot.lastMotion?.reportPath?.isEmpty == false else {
            if reportRobotId != id {
                report = nil
                reportRobotId = nil
                reportError = nil
                expandedReport = false
            }
            return
        }
        reportGeneration &+= 1
        let generation = reportGeneration
        reportLoading = true
        do {
            let fetched = try await app.chatWidgetLoadFleetReport(robotId: id)
            guard generation == reportGeneration, selectedId == id else { return }
            report = fetched
            reportRobotId = id
            reportError = nil
            expandedReport = false
        } catch {
            guard generation == reportGeneration, selectedId == id else { return }
            reportError = nil
        }
        reportLoading = false
    }

    private func generateReport(_ robotId: String) async {
        guard !reportGenerating else { return }
        reportGenerating = true
        reportError = nil
        expandedReport = false
        reportGeneration &+= 1
        let generation = reportGeneration
        do {
            let generated = try await app.chatWidgetGenerateFleetReport(robotId: robotId)
            guard generation == reportGeneration else { return }
            report = generated
            reportRobotId = robotId
            reportError = nil
            if selectedId == nil { selectedId = robotId }
        } catch {
            guard generation == reportGeneration else { return }
            reportError = error.localizedDescription
        }
        reportGenerating = false
    }
}
