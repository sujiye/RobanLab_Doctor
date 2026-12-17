import SwiftUI

struct CalibrationPage: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                PageHeaderView(
                    kicker: "CALIBRATION",
                    title: "零位标定",
                    desc: "软件读不到机械零位。这里只做“人工测量 + 自动计算 + 生成补丁”，apply 和重启 BodyHub 必须由你手动完成。",
                    trailing: AnyView(
                        HStack(spacing: 6) {
                            Button("刷新产物") { Task { await app.loadCalibration(force: true) } }
                                .btn(.secondary, small: true)
                            Button("安全边界") { app.navigate(.safety) }
                                .btn(.ghost, small: true)
                        }
                    )
                )
                tabs
                switch app.calTab {
                case .calibrate: calibrateTab
                case .identify: identifyTab
                case .artifacts: artifactsTab
                }
            }
            .padding(18)
            .frame(maxWidth: 1180, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .task { await app.loadCalibration() }
    }

    private var tabs: some View {
        HStack(spacing: 4) {
            ForEach(CalTab.allCases) { tab in
                Button {
                    app.calTab = tab
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: tab.symbol).font(.system(size: 9))
                        Text(tab.title)
                    }
                }
                .btn(app.calTab == tab ? .primary : .secondary, small: true)
            }
            Spacer()
        }
    }

    // MARK: 零位标定

    private var calibrateTab: some View {
        HStack(alignment: .top, spacing: 12) {
            calibrationForm
                .frame(width: 430)
            VStack(alignment: .leading, spacing: 10) {
                resultPanel
                verifyForm
                artifactsPanel
            }
        }
    }

    private var calibrationForm: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Image(systemName: "slider.horizontal.3").foregroundStyle(palette.orange)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("生成候选 offset").font(.system(size: 12, weight: .bold))
                        Text("只读取 offset 与生成补丁，不写机器人")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                    Pill(text: "人工在环", tone: "orange")
                }
                LabeledField("关节 ID") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 11), spacing: 3) {
                        ForEach(1...22, id: \.self) { id in
                            Button {
                                app.calibrationForm.jointId = id
                            } label: {
                                Text("\(id)")
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 5)
                                    .foregroundStyle(app.calibrationForm.jointId == id ? palette.accentInk : palette.text)
                                    .background(app.calibrationForm.jointId == id ? palette.accent : palette.panelAlt, in: Radii.shape(Radii.small))
                                    .overlay(Radii.shape(Radii.small).stroke(app.calibrationForm.jointId == id ? palette.accent : palette.line, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                HStack(spacing: 10) {
                    LabeledField("offset 层") {
                        Picker("", selection: $app.calibrationForm.layer) {
                            Text("pose").tag("pose")
                            Text("pack").tag("pack")
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                    }
                    LabeledField("修正方向 sign") {
                        Picker("", selection: $app.calibrationForm.sign) {
                            Text("+1").tag(1)
                            Text("-1（归零常用）").tag(-1)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                    }
                }
                Text("pose · ~/.lejuconfig/offset.yaml ｜ pack · bodyhub_new/config/offset.yaml")
                    .font(.system(size: 8.5))
                    .foregroundStyle(palette.faint)
                HStack(spacing: 10) {
                    LabeledField("期望角度 *") {
                        TextField("0", text: $app.calibrationForm.expectedAngle)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    LabeledField("实际角度（手填）") {
                        TextField("例如 3.2", text: $app.calibrationForm.actualAngle)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                }
                LabeledField("或选择手机测量 capture JSON") {
                    Picker("", selection: $app.calibrationForm.capture) {
                        Text("使用手填实际角度").tag("")
                        ForEach(captureFiles) { file in
                            Text(file.name).tag(file.id)
                        }
                    }
                    .labelsHidden()
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text("选择 capture 后优先使用其 angleDeg；单张照片必须由你确认。")
                    .font(.system(size: 8.5))
                    .foregroundStyle(palette.faint)
                LabeledField("现场备注") {
                    TextField("是否拆装过舵机臂、测量工具、现场观察…", text: $app.calibrationForm.note, axis: .vertical)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11))
                        .lineLimit(2...4)
                        .fieldBox()
                }
                CalloutView(
                    tone: "warn",
                    text: "sign 不确定时先做小角度测试。偏差 >15° 会警告机械安装问题，>45° 会阻止只靠软件补偿。",
                    symbol: "exclamationmark.triangle"
                )
                Button("生成候选 offset") { app.submitCalibration() }
                    .btn(.amber)
                    .frame(maxWidth: .infinity)
                Text("不会写 offset、不会重启 BodyHub、不会让关节运动")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private var captureFiles: [CalFile] {
        app.calibrationData?.groups?["captures"]?.files ?? []
    }

    @ViewBuilder
    private var resultPanel: some View {
        if let run = app.runs.values.first(where: { $0.isRunning && ($0.action == "calibration" || $0.action == "calibration-verify") }) {
            PanelBox {
                VStack(alignment: .leading, spacing: 8) {
                    Text("本次标定 · 运行中").font(.system(size: 12, weight: .bold))
                    RunCardView(run: run)
                }
            }
        }
        if let result = app.calResult {
            PanelBox {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Text("本次标定").font(.system(size: 12, weight: .bold))
                        Spacer()
                        if result.demo == true { Pill(text: "演示", tone: "violet") }
                    }
                    CalibrationCardsView(result: result)
                }
            }
        } else if app.runs.values.first(where: { $0.isRunning && $0.action.hasPrefix("calibration") }) == nil {
            PanelBox {
                EmptyStateView(
                    symbol: "slider.horizontal.3",
                    title: "还没有标定结果",
                    detail: "在左侧选择关节并填写期望/实测角度，生成候选 offset；过程不会写机器人。"
                )
            }
        }
    }

    private var verifyForm: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.clockwise").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("apply 之后复检").font(.system(size: 12, weight: .bold))
                        Text("只读读取当前 offset 并比对；不校验机械真值")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                    Pill(text: "人工在环", tone: "orange")
                }
                HStack(spacing: 10) {
                    LabeledField("关节 ID") {
                        TextField("7", text: $app.calVerifyJoint)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 90)
                    LabeledField("期望 offset") {
                        TextField("例如 8.2", text: $app.calVerifyOffset)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                }
                CalloutView(
                    tone: "info",
                    text: "先由你手动运行 apply 脚本并手动重启 BodyHub，再回来复检；数值匹配后仍要人工复测机械角度。",
                    symbol: "info.circle"
                )
                Button("开始只读复检") { app.submitCalibrationVerify() }
                    .btn(.secondary)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private var artifactsPanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "doc.text").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("最近产物").font(.system(size: 12, weight: .bold))
                        Text("点击查看文本内容")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                    Spacer()
                    Button("刷新") { Task { await app.loadCalibration(force: true) } }
                        .btn(.ghost, small: true)
                }
                artifactGroups
            }
        }
    }

    @ViewBuilder
    private var artifactGroups: some View {
        let groups = app.calibrationData?.groups
        let order: [(String, String)] = [
            ("patches", "候选补丁"),
            ("scripts", "人工 apply 脚本"),
            ("backups", "原始备份"),
            ("captures", "手机测量 JSON"),
            ("reports", "标定记录"),
            ("state", "识别状态")
        ]
        let filled = order.filter { key, _ in !(groups?[key]?.files ?? []).isEmpty }
        if filled.isEmpty {
            EmptyStateView(
                symbol: "doc.text",
                title: "还没有标定产物",
                detail: "生成候选 offset 后，备份、补丁和 apply 脚本会出现在这里。"
            )
        } else {
            ForEach(Array(filled.enumerated()), id: \.offset) { _, group in
                let key = group.0
                let label = group.1
                let files = groups?[key]?.files ?? []
                VStack(alignment: .leading, spacing: 3) {
                    SectionTitle(symbol: key == "scripts" ? "terminal" : "doc.text", "\(label)（\(files.count)）")
                    ForEach(Array(files.prefix(8))) { file in
                        ArtifactButton(
                            path: file.id,
                            label: file.name,
                            symbol: key == "scripts" ? "terminal" : (key == "captures" ? "camera" : "doc.text")
                        )
                    }
                }
            }
        }
    }

    // MARK: 关节识别

    private var identifyTab: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 10) {
                identifyControlPanel
                phonePanel
            }
            .frame(width: 430)
            VStack(alignment: .leading, spacing: 10) {
                if let run = app.runs.values.first(where: { $0.isRunning && $0.action == "joint-identify" }) {
                    RunCardView(run: run)
                }
                if let result = app.identifyResult {
                    JointIdentifyCardView(result: result)
                } else {
                    PanelBox {
                        EmptyStateView(
                            symbol: "cpu",
                            title: "还没有识别结果",
                            detail: "先读取基线。每个阶段都会弹出控制读批准窗口，说明本次动作与前置条件。"
                        )
                    }
                }
            }
        }
    }

    private var identifyControlPanel: some View {
        let status = app.identifyResult?.jointIdentify?.status
        let step1 = status == nil ? "active" : "done"
        let step2 = status == "baseline_saved" ? "active" : (["identified", "zero_captured"].contains(status ?? "") ? "done" : "")
        let step3 = status == "identified" ? "active" : (status == "zero_captured" ? "done" : "")
        return PanelBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Image(systemName: "cpu").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("手动转动识别关节").font(.system(size: 12, weight: .bold))
                        Text("每一步控制读都需要逐次批准")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
                HStack(spacing: 5) {
                    stepChip("1", "基线", step1)
                    stepChip("2", "转动 / 识别", step2)
                    stepChip("3", "零点 / offset", step3)
                }
                CalloutView(
                    tone: "warn",
                    text: "控制读不是运动。只执行 StateJump setStatus → reset 刷新缓存，不发布运动、不改扭矩；但会短暂占用 BodyHub 状态机，每次都必须由你批准。",
                    symbol: "exclamationmark.triangle"
                )
                VStack(alignment: .leading, spacing: 4) {
                    manualStep("读取基线", "机器人支撑好，处于 preReady，masterID=0。读取 22 个关节。")
                    manualStep("只转动一个关节", "其他关节保持不动，然后读取并比较变化量。")
                    manualStep("把候选关节放到正确零点", "再读一次软件角度，作为候选 offset 的实际角度。")
                }
                HStack(spacing: 6) {
                    Button("读取基线") { app.requestControl(phase: "baseline", jointId: nil) }
                        .btn(.secondary, small: true)
                    Button("识别关节") { app.requestControl(phase: "diff", jointId: nil) }
                        .btn(.secondary, small: true)
                        .disabled(status == nil)
                    Spacer()
                    TextField("ID", text: $app.identifyJoint)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11, design: .monospaced))
                        .frame(width: 44)
                        .fieldBox()
                    Button("读取零点") { app.startIdentify(phase: "zero") }
                        .btn(.primary, small: true)
                        .disabled(Int(app.identifyJoint) == nil)
                }
                Text("失败或状态机未释放时立即停止，不要继续标定。")
                    .font(.system(size: 9))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private func stepChip(_ number: String, _ label: String, _ state: String) -> some View {
        HStack(spacing: 4) {
            ZStack {
                Circle()
                    .fill(state == "done" ? palette.ok : (state == "active" ? palette.accent : palette.panelAlt))
                    .frame(width: 16, height: 16)
                Text(number)
                    .font(.system(size: 8.5, weight: .bold))
                    .foregroundStyle(state.isEmpty ? palette.faint : palette.accentInk)
            }
            Text(label)
                .font(.system(size: 9.5))
                .foregroundStyle(state.isEmpty ? palette.faint : palette.text)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .overlay(Capsule().stroke(palette.line, lineWidth: 1))
        .clipShape(Capsule())
    }

    private func manualStep(_ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 5) {
            Image(systemName: "arrow.right")
                .font(.system(size: 8))
                .foregroundStyle(palette.faint)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 10.5, weight: .semibold))
                Text(detail).font(.system(size: 9.5)).foregroundStyle(palette.muted)
            }
        }
    }

    private var phonePanel: some View {
        PanelBox {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "camera").foregroundStyle(palette.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("手机测量辅助").font(.system(size: 12, weight: .bold))
                        Text("单张手持照片不能作为绝对零位")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
                Text("在仓库根目录运行 node tools/phone-camera/server.js，手机与电脑连同一 Wi-Fi，用页面标出基座参考线和连杆方向。")
                    .font(.system(size: 10.5))
                    .foregroundStyle(palette.muted)
                HStack(spacing: 6) {
                    Text("node tools/phone-camera/server.js")
                        .font(.system(size: 10, design: .monospaced))
                        .padding(6)
                        .background(palette.terminalBg, in: Radii.shape(Radii.small))
                        .foregroundStyle(palette.terminalText)
                    Button {
                        app.copyToPasteboard("node tools/phone-camera/server.js")
                    } label: {
                        Image(systemName: "doc.on.doc")
                    }
                    .btn(.ghost, small: true)
                }
            }
        }
    }

    // MARK: 产物

    private var artifactsTab: some View {
        HStack(alignment: .top, spacing: 12) {
            PanelBox {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Image(systemName: "doc.text").foregroundStyle(palette.muted)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("标定产物").font(.system(size: 12, weight: .bold))
                            Text("备份 / 补丁 / apply 脚本 / 测量记录")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                        Spacer()
                        Button("刷新") { Task { await app.loadCalibration(force: true) } }
                            .btn(.ghost, small: true)
                    }
                    artifactGroups
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                PanelBox {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("手机测量页").font(.system(size: 12, weight: .bold))
                        manualStep("启动本地服务", "node tools/phone-camera/server.js，终端会打印局域网地址。")
                        manualStep("连接", "手机和电脑连接同一 Wi-Fi，打开该地址。")
                        manualStep("测量", "固定手机，画面包含基座参考线；标出参考线两点和连杆两点，提交测量。")
                        manualStep("使用", "把生成的 calibration/captures/capture-*.json 选进零位标定表单。")
                        CalloutView(
                            tone: "info",
                            text: "手机页面只做人工测量辅助：手机要固定、画面要有基座参考线；手持单张照片不能当绝对零位真值。",
                            symbol: "info.circle"
                        )
                    }
                }
                PanelBox {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("apply 之后").font(.system(size: 12, weight: .bold))
                        manualStep("审阅并手动运行", "calibration/scripts/apply-offset-*.sh")
                        manualStep("手动重启 BodyHub", "或按厂家流程重新加载 offset。")
                        manualStep("复测", "回到同一参考姿态复测，运行 offset 复检并目视确认。")
                    }
                }
            }
        }
    }
}
