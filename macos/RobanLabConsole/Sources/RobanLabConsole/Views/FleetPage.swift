import SwiftUI

// MARK: - 页面入口

struct FleetPage: View {
    @EnvironmentObject var app: AppState

    var body: some View {
        ScrollView {
            FleetPageContent()
        }
        .task { await app.loadFleet() }
    }
}

/// 实验室台账页面主体（无 ScrollView 包裹，便于 ImageRenderer 离屏冒烟渲染）。
struct FleetPageContent: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var f: FleetState { app.fleet }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            if let error = f.error, !error.isEmpty {
                CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
            }
            if let error = f.exportError, !error.isEmpty {
                CalloutView(tone: "fail", text: "导出失败：\(error)", symbol: "xmark.circle")
            }
            if f.loading && !f.loaded && app.fleetRobots.isEmpty {
                PanelBox {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在加载实验室台账…")
                            .font(.system(size: 11.5))
                            .foregroundStyle(palette.muted)
                    }
                }
            } else {
                if let summary = f.summary ?? summaryFromRobots(app.fleetRobots) {
                    summaryTiles(summary)
                }
                registerPanel
                ledgerPanel
                if f.editingId != nil {
                    editPanel
                }
                if f.pendingDeleteId != nil {
                    deleteConfirmPanel
                }
                if f.bootstrapOpen {
                    bootstrapPanel
                }
                if f.comparing || f.compareResult != nil || f.compareError != nil || f.repairOutcome != nil || f.repairError != nil {
                    comparePanel
                }
                if f.batch != nil || f.batchStarting || f.batchError != nil || f.batchPolling {
                    batchPanel
                }
                if f.report != nil || f.reportLoading || f.reportError != nil {
                    reportPanel
                }
            }
        }
        .padding(18)
        .frame(maxWidth: 1180, alignment: .leading)
        .frame(maxWidth: .infinity)
    }

    private var header: some View {
        PageHeaderView(
            kicker: "FLEET LEDGER",
            title: "实验室台账",
            desc: "登记实验室机器人地址与隔离关节；支持多机只读对比、单次批准的受控复检、批量只读体检、公钥安装与单机综合验收报告。临时 SSH 密码只保存在本页内存，切走页面即清空，不写入磁盘或日志。",
            trailing: AnyView(
                HStack(spacing: 6) {
                    Button(f.loading ? "刷新中…" : "刷新台账") {
                        Task { await app.loadFleet(force: true) }
                    }
                    .btn(.secondary, small: true)
                    .disabled(f.loading)
                    Button(f.exporting ? "导出中…" : "导出 Markdown") {
                        Task { await app.fleetExportMarkdown() }
                    }
                    .btn(.secondary, small: true)
                    .disabled(f.exporting)
                    Button("导出 CSV") {
                        Task { await app.fleetExportCSV() }
                    }
                    .btn(.secondary, small: true)
                    .disabled(f.exporting)
                    Button(f.bootstrapOpen ? "收起公钥安装" : "安装公钥") {
                        app.fleetToggleBootstrap()
                    }
                    .btn(.ghost, small: true)
                }
            )
        )
    }

    private func summaryFromRobots(_ robots: [FleetRobot]) -> FleetSummary? {
        guard !robots.isEmpty else { return nil }
        var checked = 0
        var healthy = 0
        var warn = 0
        var fail = 0
        var unreachable = 0
        var stale = 0
        var withDisabled = 0
        for robot in robots {
            if let sc = robot.effectiveSelfcheck {
                if sc.staleForCurrentHost == true {
                    stale += 1
                } else {
                    checked += 1
                    switch sc.status {
                    case "ok", "pass": healthy += 1
                    case "warn": warn += 1
                    case "fail": fail += 1
                    default: unreachable += 1
                    }
                }
            }
            if !(robot.disabledJointIds ?? []).isEmpty { withDisabled += 1 }
        }
        return FleetSummary(
            total: robots.count,
            checked: checked,
            healthy: healthy,
            warn: warn,
            fail: fail,
            unreachable: unreachable,
            staleSelfcheck: stale,
            withDisabledJoints: withDisabled
        )
    }

    private func summaryTiles(_ summary: FleetSummary) -> some View {
        HStack(spacing: 8) {
            StatTile(label: "台账设备", value: "\(summary.total ?? 0)", sub: "\(summary.withDisabledJoints ?? 0) 台有隔离关节")
            StatTile(label: "已体检", value: "\(summary.checked ?? 0)", sub: "\(summary.staleSelfcheck ?? 0) 台主机变更需重检")
            StatTile(label: "正常", value: "\(summary.healthy ?? 0)", sub: "最近自检通过")
            StatTile(label: "注意 / 异常", value: "\(summary.warn ?? 0) / \(summary.fail ?? 0)", sub: "需要现场复核")
            StatTile(label: "不可达 / 未知", value: "\(summary.unreachable ?? 0)", sub: "SSH 不可达或未体检")
        }
    }

    // MARK: - 登记设备

    private var registerPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(
                    symbol: "plus.square",
                    "登记设备",
                    trailing: AnyView(Pill(text: "台账 robots.json", tone: "muted"))
                )
                HStack(alignment: .bottom, spacing: 8) {
                    LabeledField("编号 *") {
                        TextField("例如 robot-1", text: $app.fleet.registerId)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 130)
                    LabeledField("地址（主机名 / IPv4）*") {
                        TextField("192.168.1.20", text: $app.fleet.registerHost)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 190)
                    LabeledField("名称（可选）") {
                        TextField("默认同编号", text: $app.fleet.registerName)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    .frame(width: 150)
                    LabeledField("机型（可选）") {
                        TextField("Roban 2.0", text: $app.fleet.registerModel)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    .frame(width: 130)
                    Button(f.registering ? "登记中…" : "登记设备") {
                        Task { await app.fleetRegister() }
                    }
                    .btn(.primary, small: true)
                    .disabled(f.registering)
                    Spacer(minLength: 0)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    LabeledField("临时 SSH 密码（可选，仅本页内存）") {
                        SecureField("softdev / 123456 等，只用于本次对比/体检/公钥安装", text: $app.fleet.password)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .frame(width: 320)
                            .fieldBox()
                    }
                    Text("不会写入设置、磁盘或日志；离开本页立即清空。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                    Spacer(minLength: 0)
                }
                if let error = f.registerError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                DisclosureGroup("高级：登记时预设隔离关节（disabledJointIds，可选）") {
                    VStack(alignment: .leading, spacing: 5) {
                        FleetJointGrid(selected: f.registerJointIds) { id in
                            app.fleetToggleRegisterJoint(id)
                        }
                        Text(f.registerJointIds.isEmpty ? "未预设隔离关节" : "预设隔离：\(MotionTestOptions.jointList(Array(f.registerJointIds)))")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.muted)
                    }
                    .padding(.top, 6)
                }
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(palette.muted)
            }
        }
    }

    // MARK: - 设备台账

    private var ledgerPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "tablecells", "设备台账")
                    Spacer()
                    Text(f.selected.isEmpty ? "未选择" : "已选 \(f.selected.count) 台")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(f.selected.isEmpty ? palette.faint : palette.muted)
                    Button(f.selected.count == app.fleetRobots.count && !app.fleetRobots.isEmpty ? "清空选择" : "全选") {
                        let allSelected = !app.fleetRobots.isEmpty && f.selected.count == app.fleetRobots.count
                        app.fleetSelectAll(!allSelected)
                    }
                    .btn(.ghost, small: true)
                    .disabled(app.fleetRobots.isEmpty)
                    Button(f.comparing ? "对比中…" : "多机只读对比") {
                        Task { await app.fleetCompare() }
                    }
                    .btn(.primary, small: true)
                    .disabled(f.comparing || app.fleetRobots.isEmpty)
                    .help("勾选 2–20 台设备后执行只读 SSH 对比；可附带临时密码")
                    Button(f.batchStarting ? "启动中…" : (f.selected.isEmpty ? "批量体检全部" : "批量体检所选")) {
                        Task { await app.fleetStartBatch() }
                    }
                    .btn(.secondary, small: true)
                    .disabled(f.batchStarting || app.fleetRobots.isEmpty)
                    .help("未勾选时体检全部台账设备；勾选后只体检所选设备")
                    TextField("并发", text: $app.fleet.batchConcurrency)
                        .textFieldStyle(.plain)
                        .font(.system(size: 10, design: .monospaced))
                        .frame(width: 38)
                        .fieldBox()
                        .help("批量体检并发数（可选，默认由服务端限制）")
                }
                if let error = f.compareError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if app.fleetRobots.isEmpty {
                    EmptyStateView(
                        symbol: "server.rack",
                        title: "台账里还没有设备",
                        detail: "在上方填写编号和地址登记第一台机器人；也可在连接机器人时绑定台账编号自动同步。"
                    )
                } else {
                    ledgerHeader
                    Rectangle().fill(palette.line).frame(height: 1)
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(app.fleetRobots) { robot in
                            ledgerRow(robot)
                            Rectangle().fill(palette.line.opacity(0.45)).frame(height: 0.5)
                        }
                    }
                }
            }
        }
    }

    private var ledgerHeader: some View {
        HStack(spacing: 8) {
            Text("选").frame(width: 22, alignment: .center)
            Text("编号 / 名称").frame(width: 116, alignment: .leading)
            Text("地址").frame(width: 170, alignment: .leading)
            Text("机型").frame(width: 82, alignment: .leading)
            Text("隔离关节").frame(width: 112, alignment: .leading)
            Text("最近自检 / 运动").frame(width: 190, alignment: .leading)
            Text("操作").frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.system(size: 9, weight: .semibold))
        .textCase(.uppercase)
        .tracking(0.5)
        .foregroundStyle(palette.faint)
    }

    private func ledgerRow(_ robot: FleetRobot) -> some View {
        let selected = f.selected.contains(robot.id)
        let editing = f.editingId == robot.id
        return HStack(alignment: .top, spacing: 8) {
            Button {
                app.fleetToggleSelection(robot.id)
            } label: {
                Image(systemName: selected ? "checkmark.square.fill" : "square")
                    .font(.system(size: 12))
                    .foregroundStyle(selected ? palette.accent : palette.faint)
            }
            .buttonStyle(.plain)
            .frame(width: 22, alignment: .center)
            .help("勾选用于只读对比或批量体检")

            VStack(alignment: .leading, spacing: 1) {
                Text(robot.id)
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .lineLimit(1)
                if let name = robot.name, !name.isEmpty, name != robot.id {
                    Text(name)
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
            }
            .frame(width: 116, alignment: .leading)

            VStack(alignment: .leading, spacing: 1) {
                Text(robot.host ?? "—")
                    .font(.system(size: 10.5, design: .monospaced))
                    .lineLimit(1)
                Text("\(robot.user ?? "lemon") · 端口 \(robot.port ?? 22)")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
                    .lineLimit(1)
                if let proxy = robot.proxy, !proxy.isEmpty {
                    Text("代理 \(proxy)")
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
            }
            .frame(width: 170, alignment: .leading)

            Text(robot.model?.isEmpty == false ? robot.model! : "—")
                .font(.system(size: 10.5))
                .lineLimit(1)
                .frame(width: 82, alignment: .leading)

            Text(MotionTestOptions.jointList(robot.disabledJointIds ?? []))
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle((robot.disabledJointIds ?? []).isEmpty ? palette.faint : palette.amber)
                .lineLimit(2)
                .frame(width: 112, alignment: .leading)

            selfcheckCell(robot)
                .frame(width: 190, alignment: .leading)

            HStack(spacing: 4) {
                Button(f.reportGenerating && f.reportGeneratingRobotId == robot.id ? "生成中…" : "生成报告") {
                    Task { await app.fleetGenerateReport(robotId: robot.id) }
                }
                .btn(.secondary, small: true)
                .disabled(f.reportGenerating || f.reportLoading)
                Button("读最近") {
                    Task { await app.fleetLoadReport(robotId: robot.id) }
                }
                .btn(.ghost, small: true)
                .disabled(f.reportLoading || f.reportGenerating)
                Button("编辑") {
                    app.fleetBeginEdit(robot)
                }
                .btn(.ghost, small: true)
                .disabled(f.deleting || editing)
                Button("删除") {
                    app.fleetRequestDelete(robot)
                }
                .btn(.ghost, small: true)
                .foregroundStyle(palette.red)
                .disabled(f.deleting)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 4)
        .background(
            editing ? palette.blue.opacity(0.08) : (selected ? palette.accent.opacity(0.06) : Color.clear),
            in: Radii.shape(Radii.small)
        )
    }

    private func selfcheckCell(_ robot: FleetRobot) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Pill(text: FleetLabels.overallStatusText(robot), tone: FleetLabels.overallStatusTone(robot))
                if robot.effectiveSelfcheck?.criticalUnknown == true {
                    Pill(text: "关键未知", tone: "warn")
                }
            }
            if let sc = robot.effectiveSelfcheck {
                if sc.staleForCurrentHost == true {
                    Text("旧地址 \(sc.checkedHost ?? "—") 的结论已过期，请重新体检")
                        .font(.system(size: 8.5))
                        .foregroundStyle(palette.amber)
                        .lineLimit(2)
                } else {
                    let parts = selfcheckSummaryParts(sc)
                    if !parts.isEmpty {
                        Text(parts.joined(separator: " · "))
                            .font(.system(size: 8.5, design: .monospaced))
                            .foregroundStyle(palette.faint)
                            .lineLimit(2)
                    }
                }
                if let error = sc.error, !error.isEmpty {
                    Text(error)
                        .font(.system(size: 8.5))
                        .foregroundStyle(palette.red)
                        .lineLimit(2)
                }
            } else if let motion = robot.lastMotion {
                HStack(spacing: 4) {
                    Pill(text: "运动 \(motion.verdictLabel ?? motion.verdict ?? "—")", tone: MotionTestOptions.verdictTone(motion.verdict))
                    if let at = motion.at, !at.isEmpty {
                        Text(Fmt.dateTime(iso: at))
                            .font(.system(size: 8.5, design: .monospaced))
                            .foregroundStyle(palette.faint)
                    }
                }
                if let abnormal = motion.abnormalJointIds, !abnormal.isEmpty {
                    Text("异常关节：\(MotionTestOptions.jointList(abnormal))")
                        .font(.system(size: 8.5, design: .monospaced))
                        .foregroundStyle(palette.red)
                        .lineLimit(2)
                }
            } else {
                Text("尚未体检")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private func selfcheckSummaryParts(_ sc: FleetSelfcheckRecord) -> [String] {
        var parts: [String] = []
        if let at = sc.at, !at.isEmpty { parts.append(Fmt.dateTime(iso: at)) }
        if let summary = sc.summary {
            parts.append("正 \(summary.ok ?? 0) / 注 \(summary.warn ?? 0) / 异 \(summary.fail ?? 0)")
        }
        return parts
    }

    // MARK: - 编辑

    private var editPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    SectionTitle(symbol: "pencil", "编辑设备 \(f.editingId ?? "")")
                    Spacer()
                    Button("关闭") { app.fleetCancelEdit() }
                        .btn(.ghost, small: true)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    LabeledField("地址 *") {
                        TextField("192.168.1.20", text: $app.fleet.editHost)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(maxWidth: .infinity)
                    LabeledField("名称") {
                        TextField("显示名称", text: $app.fleet.editName)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    .frame(maxWidth: .infinity)
                    LabeledField("机型") {
                        TextField("Roban 2.0", text: $app.fleet.editModel)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    .frame(width: 130)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    LabeledField("SSH 用户") {
                        TextField("lemon", text: $app.fleet.editUser)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 130)
                    LabeledField("端口") {
                        TextField("22", text: $app.fleet.editPort)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 70)
                    LabeledField("代理（host:port，可留空）") {
                        TextField("可选", text: $app.fleet.editProxy)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 150)
                    LabeledField("备注") {
                        TextField("可选", text: $app.fleet.editNotes)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    .frame(maxWidth: .infinity)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text("隔离关节 disabledJointIds（保存时整体替换；点击切换）")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    FleetJointGrid(selected: f.editJointIds) { id in
                        app.fleetToggleEditJoint(id)
                    }
                    Text(f.editJointIds.isEmpty ? "未隔离任何关节" : "隔离：\(MotionTestOptions.jointList(Array(f.editJointIds)))")
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundStyle(palette.muted)
                }
                if let error = f.editError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                HStack(spacing: 6) {
                    Button(f.savingEdit ? "保存中…" : "保存修改") {
                        Task { await app.fleetSaveEdit() }
                    }
                    .btn(.primary, small: true)
                    .disabled(f.savingEdit)
                    Button("取消") { app.fleetCancelEdit() }
                        .btn(.ghost, small: true)
                    Spacer()
                }
            }
        }
    }

    // MARK: - 删除确认

    private var deleteConfirmPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(palette.red)
                    Text("确认删除台账设备 \(f.pendingDeleteId ?? "")\(f.pendingDeleteName.isEmpty ? "" : "（\(f.pendingDeleteName)）")？")
                        .font(.system(size: 11.5, weight: .semibold))
                }
                Text("删除后该设备不再出现在台账、批量体检与多机对比中；已生成的验收报告文件仍保留在数据目录，但不再能从台账直接读取。")
                    .font(.system(size: 10))
                    .foregroundStyle(palette.muted)
                if let error = f.deleteError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                HStack(spacing: 6) {
                    Button(f.deleting ? "删除中…" : "确认删除") {
                        Task { await app.fleetConfirmDelete() }
                    }
                    .btn(.danger, small: true)
                    .disabled(f.deleting)
                    Button("取消") { app.fleetCancelDelete() }
                        .btn(.ghost, small: true)
                    Spacer()
                }
            }
        }
    }

    // MARK: - 公钥安装

    private var bootstrapPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(
                    symbol: "key",
                    "安装本机 SSH 公钥（免密连接）",
                    trailing: AnyView(Button("收起") { app.fleetToggleBootstrap() }.btn(.ghost, small: true))
                )
                HStack(alignment: .bottom, spacing: 8) {
                    LabeledField("从台账选择（可选）") {
                        Picker("", selection: Binding(
                            get: { app.fleet.bootstrapRobotId },
                            set: { app.fleetBootstrapSelect(robotId: $0) }
                        )) {
                            Text("不选择，手动填写").tag("")
                            ForEach(app.fleetRobots) { robot in
                                Text("\(robot.id) · \(robot.host ?? "")").tag(robot.id)
                            }
                        }
                        .labelsHidden()
                        .frame(width: 170)
                    }
                    LabeledField("地址 *") {
                        TextField("192.168.1.20", text: $app.fleet.bootstrapHost)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 160)
                    LabeledField("用户 *") {
                        TextField("lemon", text: $app.fleet.bootstrapUser)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 90)
                    LabeledField("端口") {
                        TextField("22", text: $app.fleet.bootstrapPort)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 60)
                    LabeledField("代理（可选）") {
                        TextField("host:port", text: $app.fleet.bootstrapProxy)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 120)
                    LabeledField("临时密码（可选）") {
                        SecureField("仅本次使用", text: $app.fleet.bootstrapPassword)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .fieldBox()
                    }
                    .frame(width: 130)
                    Button(f.bootstrapRunning ? "安装中…" : "安装公钥") {
                        Task { await app.fleetSubmitBootstrap() }
                    }
                    .btn(.primary, small: true)
                    .disabled(f.bootstrapRunning)
                    Spacer(minLength: 0)
                }
                Text("把本机公钥写入目标机器人的 ~/.ssh/authorized_keys；已有相同公钥会直接返回已安装。临时密码只在本次请求使用，成功后立即清空输入框。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                if let error = f.bootstrapError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if let result = f.bootstrapResult {
                    CalloutView(
                        tone: "ok",
                        text: "\(result.alreadyInstalled == true ? "本机公钥已存在于目标机器人" : "公钥安装成功")\(result.message.map { " · \($0)" } ?? "") · \(result.user ?? app.fleet.bootstrapUser)@\(result.host ?? app.fleet.bootstrapHost):\(result.port ?? 22)",
                        symbol: "checkmark.seal"
                    )
                }
            }
        }
    }

    // MARK: - 多机只读对比与受控复检

    private var comparePanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "rectangle.split.3x1", "多机只读对比结果")
                    Spacer()
                    if let result = f.compareResult {
                        if let id = result.comparisonId, !id.isEmpty {
                            Text("对比 \(String(id.prefix(12)))")
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                        if let reportPath = f.compareReportPath ?? result.reportPath, !reportPath.isEmpty {
                            Text(reportPath)
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundStyle(palette.muted)
                                .textSelection(.enabled)
                        }
                    }
                }
                if f.comparing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在通过只读 SSH 采集并比较所选设备（可能需要数十秒）…")
                            .font(.system(size: 11))
                            .foregroundStyle(palette.muted)
                    }
                }
                if let error = f.compareError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if let result = f.compareResult {
                    compareContent(result)
                }
                if let warning = f.compareResult?.reportWarning, !warning.isEmpty {
                    CalloutView(tone: "warn", text: warning, symbol: "exclamationmark.triangle")
                }
                if let error = f.repairError, !error.isEmpty {
                    CalloutView(tone: "fail", text: "修复失败：\(error)", symbol: "xmark.circle")
                }
                if let outcome = f.repairOutcome {
                    repairOutcome(outcome)
                }
            }
        }
    }

    private func compareContent(_ result: FleetCompareResult) -> some View {
        let robots = result.robots ?? []
        let rows = result.interestingRows
        let allRows = result.matrix ?? []
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                ForEach(robots) { robot in
                    Pill(
                        text: robot.id,
                        tone: robot.online == true ? "ok" : "fail",
                        symbol: robot.online == true ? "wifi" : "wifi.slash"
                    )
                }
                Spacer()
                Text("矩阵 \(allRows.count) 项 · 差异/未知 \(rows.count) 项")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
            if let reason = result.reason, !reason.isEmpty {
                Text(reason)
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
            }
            if rows.isEmpty {
                CalloutView(tone: "ok", text: "所有参与对比的检查项一致（全部正常），未发现单机差异或未知项。", symbol: "checkmark.circle")
            } else {
                compareMatrix(robots: robots, rows: rows)
            }
            if let candidate = result.candidate {
                VStack(alignment: .leading, spacing: 6) {
                    Text("受控修复候选（只允许单机单次批准）")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    HStack(spacing: 5) {
                        if let robotId = candidate.robotId {
                            Pill(text: "目标 \(robotId)", tone: "warn")
                        }
                        if let action = candidate.action {
                            Pill(text: action, tone: "orange")
                        }
                        if let expires = result.expires {
                            Text("批准有效至 \(Fmt.dateTime(expires))")
                                .font(.system(size: 9))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    let differences = candidate.differenceTexts
                    if !differences.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(Array(differences.enumerated()), id: \.offset) { _, item in
                                Text("· \(item)")
                                    .font(.system(size: 10))
                                    .foregroundStyle(palette.text)
                            }
                        }
                    }
                    let planAvailable = !(result.planId ?? "").isEmpty
                    Toggle("我已核对上述差异，批准在 \(candidate.robotId ?? "—") 上执行一次 \(candidate.action ?? "—")", isOn: $app.fleet.repairApproved)
                        .toggleStyle(.checkbox)
                        .font(.system(size: 11, weight: .medium))
                        .disabled(!planAvailable || f.repairing)
                    HStack(spacing: 6) {
                        Button(f.repairing ? "受控修复与复检中…" : "确认并复检") {
                            Task { await app.fleetConfirmRepair() }
                        }
                        .btn(.amber, small: true)
                        .disabled(f.repairing || !planAvailable || !f.repairApproved)
                        if !planAvailable {
                            Text("该修复计划已提交或过期，请重新对比。")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                        Spacer()
                    }
                }
                .padding(9)
                .background(palette.warn.opacity(0.07), in: Radii.shape(Radii.control))
                .overlay(Radii.shape(Radii.control).stroke(palette.warn.opacity(0.3), lineWidth: 1))
            }
        }
    }

    private func compareMatrix(robots: [FleetCompareRobot], rows: [FleetCompareRow]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Text("检查项")
                        .frame(width: 190, alignment: .leading)
                    ForEach(robots) { robot in
                        Text(robot.id)
                            .frame(width: 96, alignment: .leading)
                            .lineLimit(1)
                    }
                    Text("判定")
                        .frame(width: 74, alignment: .leading)
                    Text("受影响设备")
                        .frame(width: 150, alignment: .leading)
                }
                .font(.system(size: 8.5, weight: .semibold))
                .textCase(.uppercase)
                .foregroundStyle(palette.faint)
                .padding(.vertical, 4)
                Rectangle().fill(palette.line).frame(height: 1)
                ForEach(rows) { row in
                    HStack(alignment: .top, spacing: 6) {
                        Text(row.id)
                            .font(.system(size: 9.5, design: .monospaced))
                            .lineLimit(2)
                            .frame(width: 190, alignment: .leading)
                        ForEach(Array(robots.enumerated()), id: \.offset) { index, _ in
                            let value = index < (row.values?.count ?? 0) ? row.values![index] : "unknown"
                            Pill(text: FleetLabels.cellLabel(value), tone: FleetLabels.cellTone(value))
                                .frame(width: 96, alignment: .leading)
                        }
                        Pill(text: FleetLabels.compareVerdict(row.verdict), tone: FleetLabels.compareVerdictTone(row.verdict))
                            .frame(width: 74, alignment: .leading)
                        Text((row.affected ?? []).joined(separator: "、"))
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.muted)
                            .frame(width: 150, alignment: .leading)
                    }
                    .padding(.vertical, 4)
                    Rectangle().fill(palette.line.opacity(0.45)).frame(height: 0.5)
                }
            }
        }
    }

    private func repairOutcome(_ outcome: FleetRepairOutcome) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 5) {
                Image(systemName: outcome.verified == true ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                    .foregroundStyle(outcome.verified == true ? palette.ok : palette.warn)
                Text("受控修复与复检结果")
                    .font(.system(size: 11, weight: .semibold))
                if let robotId = outcome.robotId { Pill(text: robotId, tone: "muted") }
                if let action = outcome.action { Pill(text: action, tone: "orange") }
                if let status = outcome.status { Pill(text: status, tone: FleetLabels.statusTone(status)) }
                if let verified = outcome.verified {
                    Pill(text: verified ? "复检通过" : "复检未通过", tone: verified ? "ok" : "warn")
                }
                if let recorded = outcome.recorded {
                    Pill(text: recorded ? "已写入台账" : "未写入台账", tone: recorded ? "ok" : "muted")
                }
            }
            if let targets = outcome.targets, !targets.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(targets) { target in
                        HStack(spacing: 5) {
                            Text(target.id)
                                .font(.system(size: 10, design: .monospaced))
                            Pill(text: FleetLabels.repairTargetStatus(target.status), tone: FleetLabels.statusTone(target.status))
                        }
                    }
                }
            }
            if let reportPath = outcome.reportPath, !reportPath.isEmpty {
                Text("复检报告：\(reportPath)")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.muted)
                    .textSelection(.enabled)
            }
            if let warning = outcome.reportWarning, !warning.isEmpty {
                Text(warning)
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.amber)
            }
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.ok.opacity(0.06), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.ok.opacity(0.3), lineWidth: 1))
    }

    // MARK: - 批量体检

    private var batchPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "checklist", "批量只读体检")
                    Spacer()
                    if let batch = f.batch {
                        Pill(text: FleetLabels.batchStatus(batch.status), tone: batch.status == "failed" ? "fail" : (batch.isRunning ? "warn" : "ok"))
                        Text("进度 \(batch.progressText)")
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(palette.muted)
                        if let concurrency = batch.concurrency {
                            Text("并发 \(concurrency)")
                                .font(.system(size: 9.5, design: .monospaced))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    if f.batchPolling {
                        ProgressView().controlSize(.small)
                        Text("轮询中…")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
                if let batch = f.batch {
                    if let started = batch.startedAt, !started.isEmpty {
                        Text("开始 \(Fmt.dateTime(iso: started))\(batch.finishedAt.map { " · 结束 \(Fmt.dateTime(iso: $0))" } ?? "")")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.faint)
                    }
                    let items = batch.allItems
                    if items.isEmpty {
                        Text("批量体检任务已创建，等待服务端返回设备列表…")
                            .font(.system(size: 10.5))
                            .foregroundStyle(palette.muted)
                    } else {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(items) { item in
                                batchItemRow(item)
                            }
                        }
                    }
                    if !batch.failedItems.isEmpty && !batch.isRunning {
                        HStack(spacing: 6) {
                            Button("重试失败项（\(batch.failedItems.count)）") {
                                Task { await app.fleetRetryFailed() }
                            }
                            .btn(.secondary, small: true)
                            .disabled(f.batchStarting)
                            Text("仅重新体检异常 / 不可达 / 执行失败的设备")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                            Spacer()
                        }
                    }
                }
                if f.batchStarting {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在启动批量体检…")
                            .font(.system(size: 11))
                            .foregroundStyle(palette.muted)
                    }
                }
                if let error = f.batchError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
            }
        }
    }

    private func batchItemRow(_ item: FleetBatchItem) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Pill(text: item.statusLabel, tone: item.statusTone)
            Text(item.id)
                .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                .frame(width: 110, alignment: .leading)
            Text(item.host ?? "—")
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(palette.muted)
                .frame(width: 130, alignment: .leading)
            let summary = item.summaryText
            if !summary.isEmpty {
                Text(summary)
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.text)
                    .frame(width: 190, alignment: .leading)
            }
            if let reportPath = item.reportPath, !reportPath.isEmpty {
                Text(reportPath)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(palette.faint)
                    .lineLimit(1)
                    .textSelection(.enabled)
            }
            if let error = item.error, !error.isEmpty {
                Text(error)
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.red)
                    .lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.small))
        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
    }

    // MARK: - 验收报告

    private var reportPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    SectionTitle(symbol: "doc.richtext", "单机综合验收报告")
                    Spacer()
                    if let report = f.report {
                        if let robotId = report.robotId {
                            Pill(text: robotId, tone: "muted")
                        }
                        if let status = report.overallStatus, !status.isEmpty {
                            Pill(text: status, tone: FleetLabels.reportStatusTone(status))
                        }
                        Button("保存 Markdown") { app.fleetSaveCurrentReport() }
                            .btn(.secondary, small: true)
                            .disabled((report.markdown ?? "").isEmpty)
                    }
                    Button("关闭") {
                        app.fleet.report = nil
                        app.fleet.reportError = nil
                        app.fleet.reportRobotId = nil
                    }
                    .btn(.ghost, small: true)
                }
                if f.reportLoading || f.reportGenerating {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(f.reportGenerating ? "正在生成综合验收报告（可能执行只读体检与运动汇总）…" : "正在读取最近验收报告…")
                            .font(.system(size: 11))
                            .foregroundStyle(palette.muted)
                    }
                }
                if let error = f.reportError, !error.isEmpty {
                    CalloutView(tone: "fail", text: error, symbol: "xmark.circle")
                }
                if let report = f.report {
                    if let path = report.reportPath, !path.isEmpty {
                        Text("文件：\(path)")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.muted)
                            .textSelection(.enabled)
                    }
                    if let recommendation = report.recommendation, !recommendation.isEmpty {
                        CalloutView(tone: "info", text: recommendation, symbol: "lightbulb")
                    }
                    if report.motionSummary != nil, !report.motionSummaryText.isEmpty {
                        Text("运动汇总：\(report.motionSummaryText)")
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(palette.muted)
                            .lineLimit(3)
                            .textSelection(.enabled)
                    }
                    if let markdown = report.markdown, !markdown.isEmpty {
                        MarkdownView(markdown)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(palette.panelAlt.opacity(0.45), in: Radii.shape(Radii.control))
                            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                    }
                }
            }
        }
    }
}

// MARK: - 22 关节小型选择器

struct FleetJointGrid: View {
    @Environment(\.palette) private var palette
    var selected: Set<Int>
    var onTap: (Int) -> Void

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 11), spacing: 4) {
            ForEach(1...22, id: \.self) { id in
                let isOn = selected.contains(id)
                Button {
                    onTap(id)
                } label: {
                    Text("J\(id)")
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                        .foregroundStyle(isOn ? palette.accentInk : palette.text)
                        .background(isOn ? palette.orange : palette.panelAlt, in: Radii.shape(Radii.small))
                        .overlay(Radii.shape(Radii.small).stroke(isOn ? palette.orange : palette.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .help("关节 J\(id)")
            }
        }
    }
}
