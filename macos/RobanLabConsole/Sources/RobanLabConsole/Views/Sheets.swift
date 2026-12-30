import SwiftUI

struct SheetHost: View {
    @EnvironmentObject var app: AppState
    let kind: SheetKind

    var body: some View {
        VStack(spacing: 0) {
            if app.motion.executing {
                MotionExecutionBanner()
            }
            Group {
                switch kind {
                case .connect:
                ConnectSheet()
            case .settings:
                SettingsSheet()
            case .model:
                ModelSheet()
            case .approval:
                ApprovalSheet()
            case .execConfirm:
                ExecConfirmSheet()
            case .control:
                ControlSheet()
            case .confirmStop:
                ConfirmSheet(mode: .stop)
            case .confirmDisconnect:
                ConfirmSheet(mode: .disconnect)
            case .confirmClearKey:
                ConfirmSheet(mode: .clearKey)
            case .confirmResetSettings:
                ConfirmSheet(mode: .resetSettings)
            case .artifact:
                ArtifactSheet()
            case .caseDetail:
                CaseDetailSheet()
                case .codeRepair:
                    CodeRepairSheet()
                }
            }
        }
        .environment(\.palette, app.palette)
    }
}

// MARK: - 连接

struct ConnectSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var robots: [RobotInfo] { app.activeSession?.robots ?? [] }

    private var hostCount: Int { AppState.parseHosts(app.connectHost).count }

    private var connectButtonTitle: String {
        if app.connectBusy { return "连接中…" }
        return robots.isEmpty ? "连接" : "连接 / 更新"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(
                title: robots.isEmpty ? "连接 Roban" : (robots.count > 1 ? "已连接 \(robots.count) 台机器人" : "机器人已连接"),
                sub: "支持同时连接多台（最多 8 台）· 地址与凭据仅本次会话",
                symbol: "wifi"
            )
            ScrollView {
                ConnectSheetBody(robots: robots)
            }
            SheetFooter {
                if !robots.isEmpty {
                    Button(robots.count > 1 ? "断开全部…" : "断开…") { app.sheet = .confirmDisconnect }
                        .btn(.danger, small: true)
                }
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button(connectButtonTitle) { app.connectRobot() }
                    .btn(.primary)
                    .disabled(app.connectBusy || app.hasRunningRun)
            }
        }
        .frame(width: 600, height: 600)
        .background(palette.bg)
    }
}

/// 连接弹窗主体（无 ScrollView 包裹，便于用 ImageRenderer 做离屏冒烟渲染）。
struct ConnectSheetBody: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    var robots: [RobotInfo] = []

    private var hostField: Binding<String> {
        Binding(get: { app.connectHost }, set: { app.updateConnectHost($0) })
    }

    private var portField: Binding<String> {
        Binding(get: { app.connectPort }, set: { app.updateConnectPort($0) })
    }

    private var fleetSelection: Binding<String> {
        Binding(get: { app.connectRobotId }, set: { app.selectFleetRobot($0) })
    }

    private var robotIdField: Binding<String> {
        Binding(get: { app.connectRobotId }, set: { app.updateConnectRobotId($0) })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !robots.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("本次会话已连接 \(robots.count) / 8 台机器人（robot-1 为主机器人）")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(palette.muted)
                    ForEach(Array(robots.enumerated()), id: \.element.host) { index, robot in
                        HStack(spacing: 7) {
                            Pill(text: (robot.alias?.isEmpty == false ? robot.alias! : "robot-\(index + 1)"), tone: index == 0 ? "accent" : "violet", symbol: "cpu")
                            VStack(alignment: .leading, spacing: 1) {
                                Text(robot.id.map { "\($0) · \(robot.host)" } ?? robot.host)
                                    .font(.system(size: 12, design: .monospaced))
                                    .lineLimit(1)
                                if let hostname = robot.hostname, !hostname.isEmpty, hostname != robot.host {
                                    Text("hostname: \(hostname)")
                                        .font(.system(size: 9.5, design: .monospaced))
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                }
                            }
                            Spacer()
                            Pill(text: robot.sshOk == true ? "SSH 已验证" : "本次会话", tone: robot.sshOk == true ? "ok" : "accent")
                            if robot.authMode == "password_memory" {
                                Pill(text: "内存密码", tone: "warn")
                            } else if robot.authMode == "key" {
                                Pill(text: "免密", tone: "ok")
                            }
                            Button("断开") { app.disconnectRobot(host: robot.host) }
                                .btn(.ghost, small: true)
                                .disabled(app.connectBusy || app.hasRunningRun)
                        }
                        .padding(8)
                        .background(palette.panelAlt, in: Radii.shape(Radii.control))
                        .help(robot.hostKeyFingerprint.map { "主机指纹：\($0)" } ?? "尚未记录主机指纹")
                    }
                }
            }
            CalloutView(
                tone: "info",
                text: "地址与临时密码仅保存在当前会话内存中，断开连接或关闭客户端后清除。",
                symbol: "shield"
            )
            if !app.fleetRobots.isEmpty {
                HStack(alignment: .bottom, spacing: 10) {
                    LabeledField("从实验室台账选择") {
                        Picker("", selection: fleetSelection) {
                            Text("手动输入地址（不绑定台账）").tag("")
                            ForEach(app.fleetRobots) { robot in
                                Text(robot.displayLabel).tag(robot.id)
                            }
                        }
                        .labelsHidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    LabeledField("机器人编号") {
                        TextField("可选，例如 R01", text: robotIdField)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    .frame(width: 150)
                }
            } else {
                LabeledField("机器人编号（绑定台账，可选）") {
                    TextField("可选，例如 R01", text: robotIdField)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12, design: .monospaced))
                        .fieldBox()
                }
            }
            LabeledField("机器人 IP / 主机名（可填多个，空格 / 逗号 / 换行分隔）") {
                TextField("例如 192.0.2.10, 192.0.2.11（最多 8 台）", text: hostField, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12, design: .monospaced))
                    .lineLimit(1...3)
                    .fieldBox()
            }
            HStack(spacing: 10) {
                LabeledField("SSH 用户") {
                    TextField("lemon", text: $app.connectUser)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12, design: .monospaced))
                        .fieldBox()
                }
                LabeledField("SSH 端口") {
                    TextField("22", text: portField)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12, design: .monospaced))
                        .fieldBox()
                }
                .frame(width: 110)
            }
            LabeledField("SSH 密码（可选，仅驻留内存）") {
                SecureField("可选，留空优先免密公钥，仅驻留内存", text: $app.connectPassword)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12, design: .monospaced))
                    .fieldBox()
            }
            Toggle(isOn: $app.connectInstallKey) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("连接成功时自动安装本机公钥到机器人").font(.system(size: 11.5, weight: .semibold))
                    Text("追加写入机器人 ~/.ssh/authorized_keys，后续即使动态换 IP 也可直接免密认证。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
            }
            .toggleStyle(.checkbox)
            if let challenge = app.connectHostKeyChallenge {
                hostKeyChallengeCard(challenge)
            }
            DisclosureGroup("高级：代理 / 跳板配置") {
                LabeledField("SOCKS5 代理（host:port，可留空）") {
                    TextField("可留空，例如 127.0.0.1:7890", text: $app.connectProxy)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11.5, design: .monospaced))
                        .fieldBox()
                }
                .padding(.top, 6)
                Text("仅支持 SOCKS5 host:port（如 127.0.0.1:7890），不接受自定义 ProxyCommand。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                    .padding(.top, 3)
            }
            .font(.system(size: 10.5))
            Toggle(isOn: $app.connectAck) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("我确认这是目标机器人当前地址").font(.system(size: 11.5, weight: .semibold))
                    Text("确认后先做只读 SSH 连通验证（hostname），成功才登记到当前会话。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
            }
            .toggleStyle(.checkbox)
            CalloutView(tone: "info", text: "优先使用本机 SSH 公钥免密连接；也可输入临时密码或读取本地 .env 配置，勾选安装公钥后即可免密重连。", symbol: "key")
        }
        .padding(16)
    }

    private func authTone(_ robot: RobotInfo) -> String {
        switch robot.authMode {
        case "password_memory": return "warn"
        case "key": return "ok"
        default: return robot.sshOk == true ? "ok" : "accent"
        }
    }

    private func hostKeyChallengeCard(_ challenge: HostKeyChallenge) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 12))
                    .foregroundStyle(palette.amber)
                Text(challenge.code == "SSH_HOST_KEY_CHANGED"
                     ? "该 IP 的主机 SSH 指纹已变化（可能是动态 IP 分配给了另一台机器人）"
                     : "尚未核实目标主机的 SSH 指纹")
                    .font(.system(size: 11.5, weight: .bold))
            }
            Text(challenge.message)
                .font(.system(size: 10.5))
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if !challenge.oldFingerprint.isEmpty {
                Text("原记录指纹：\(challenge.oldFingerprint)")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.muted)
                    .textSelection(.enabled)
            }
            if !challenge.newFingerprintsDisplay.isEmpty {
                Text("当前扫描指纹：\(challenge.newFingerprintsDisplay)")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(palette.text)
                    .textSelection(.enabled)
            }
            HStack(spacing: 8) {
                if challenge.canReset {
                    Button("确认指纹并更新重连") { app.confirmResetHostKey() }
                        .btn(.amber, small: true)
                        .disabled(app.connectBusy)
                }
                Button("暂不更新") { app.dismissHostKeyChallenge() }
                    .btn(.ghost, small: true)
                    .disabled(app.connectBusy)
                Spacer()
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.amber.opacity(0.10), in: Radii.shape(Radii.control))
        .overlay(Radii.shape(Radii.control).stroke(palette.amber, lineWidth: 1))
    }
}

// MARK: - 设置

struct SettingsSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: "设置", sub: "偏好与本地服务信息", symbol: "gearshape")
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    SectionTitle(symbol: "paintbrush", "外观")
                    Picker("", selection: $app.settings.theme) {
                        Text("深色战术").tag("dark")
                        Text("浅色档案").tag("light")
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 260)

                    SectionTitle(symbol: "slider.horizontal.3", "运行")
                    HStack(spacing: 10) {
                        LabeledField("修复并发上限") {
                            Picker("", selection: $app.settings.concurrency) {
                                ForEach(1...5, id: \.self) { Text("\($0)").tag($0) }
                            }
                            .labelsHidden()
                            .frame(width: 80)
                        }
                        LabeledField("SSH 用户（默认）") {
                            TextField("lemon", text: $app.settings.sshUser)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                        }
                        LabeledField("SSH 端口（默认）") {
                            TextField("22", value: $app.settings.sshPort, format: .number)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                        }
                        .frame(width: 110)
                    }

                    SectionTitle(symbol: "network", "本地客户端服务")
                    LabeledField("服务地址") {
                        TextField("http://127.0.0.1:8790", text: $app.settings.serverURL)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    LabeledField("仓库路径（用于启动本地服务）") {
                        HStack(spacing: 6) {
                            TextField("/path/to/RobanLab_Doctor", text: $app.settings.repoPath)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .fieldBox()
                            Button(app.serverLaunching ? "启动中…" : "启动本地服务") {
                                app.launchLocalServer()
                            }
                            .btn(.secondary, small: true)
                            .disabled(app.serverLaunching)
                        }
                    }
                    HStack(spacing: 6) {
                        Circle().fill(app.connectedToServer ? palette.ok : palette.red).frame(width: 6, height: 6)
                        Text(app.connectedToServer ? "服务已连接 · \(app.api.baseURL.absoluteString)" : (app.serverError ?? "服务未连接"))
                            .font(.system(size: 10))
                            .foregroundStyle(palette.muted)
                    }

                    SectionTitle(symbol: "sparkles", "模型对话")
                    HStack(spacing: 7) {
                        Text(app.modelStatus?.isConfigured == true
                             ? "\(app.modelStatus?.provider ?? "模型") · \(app.modelStatus?.model ?? "")"
                             : "未配置（使用本机解析）")
                            .font(.system(size: 11))
                        Spacer()
                        Button("模型与 API Key") { app.sheet = .model }
                            .btn(.secondary, small: true)
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        KVRow(key: "本地偏好", value: "保存外观主题、默认 SSH 用户与端口、并发上限及服务地址", mono: false)
                    }
                }
                .padding(16)
            }
            SheetFooter {
                Button("恢复默认") { app.resetSettings() }
                    .btn(.danger, small: true)
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("保存") {
                    app.saveSettings()
                    app.sheet = nil
                }
                .btn(.primary)
            }
        }
        .frame(width: 600, height: 600)
        .background(palette.bg)
    }
}

// MARK: - 模型

struct ModelSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    @State private var apiKey = ""
    @State private var showKey = false
    @State private var baseUrl = ""
    @State private var model = ""
    @State private var clearAlert = false

    private var configured: Bool { app.modelStatus?.isConfigured == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: "模型与 API Key", sub: "本地代理 · 流式对话 · 只读工具 + 动作提案", symbol: "sparkles", tone: "violet")
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Text(configured ? "\(app.modelStatus?.provider ?? "模型") · \(app.modelStatus?.model ?? "")" : "模型未配置")
                            .font(.system(size: 11.5, weight: .medium))
                        Spacer()
                        Pill(text: configured ? "已配置" : "未配置", tone: configured ? "ok" : "warn")
                        Pill(text: Labels.modelSource[app.modelStatus?.source ?? "none"] ?? "未配置", tone: "muted")
                    }
                    CalloutView(
                        tone: "info",
                        text: "API Key 仅保存在本机运行中的服务端内存中，关闭服务后清除；环境变量中配置的密钥会自动加载。",
                        symbol: "shield"
                    )
                    LabeledField("API Key \(configured ? "" : "（必填）")") {
                        HStack(spacing: 6) {
                            Group {
                                if showKey {
                                    TextField(configured ? "已配置；留空保持不变" : "粘贴 API Key", text: $apiKey)
                                } else {
                                    SecureField(configured ? "已配置；留空保持不变" : "粘贴 API Key", text: $apiKey)
                                }
                            }
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                            Button {
                                showKey.toggle()
                            } label: {
                                Image(systemName: showKey ? "eye.slash" : "eye")
                            }
                            .btn(.ghost, small: true)
                        }
                    }
                    Text("输入新 Key 会覆盖当前密钥；留空表示保持不变。只粘贴英文/数字密钥，中文或全角字符会被拒绝。\(app.modelStatus?.envAvailable == true ? " 当前还有服务端环境变量密钥可用。" : "")")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                    LabeledField("Base URL（Anthropic Messages 兼容端点）") {
                        TextField("https://api.deepseek.com/anthropic", text: $baseUrl)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    Text("必须 HTTPS；仅 localhost 允许 HTTP。DeepSeek 请填 https://api.deepseek.com/anthropic（只填域名会 404）。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                    LabeledField("模型") {
                        TextField("deepseek-flash[1m]", text: $model)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .fieldBox()
                    }
                    if let test = app.modelTest {
                        if test.ok == true {
                            CalloutView(
                                tone: "ok",
                                text: "连通成功 · \(test.provider ?? "") \(test.model ?? "") · \(Int(test.latencyMs ?? 0)) ms\(test.text.map { "\n\($0)" } ?? "")",
                                symbol: "checkmark.circle"
                            )
                        } else {
                            CalloutView(tone: "fail", text: "连通失败：\(test.error ?? "未知错误")", symbol: "xmark.circle")
                        }
                    }
                    Text("接入模型后可辅助调用只读探测、代码诊断与知识检索工具，高风险命令与写入操作均需确认后执行。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
                .padding(16)
            }
            SheetFooter {
                if app.modelStatus?.memoryKeyActive == true {
                    Button("清除内存密钥…") { clearAlert = true }
                        .btn(.danger, small: true)
                } else if app.modelStatus?.envAvailable == true {
                    Text("环境变量密钥可用").font(.system(size: 9.5)).foregroundStyle(palette.faint)
                }
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("保存并测试") {
                    Task {
                        await app.saveModelConfig(apiKey: apiKey, baseUrl: baseUrl, model: model)
                        apiKey = ""
                    }
                }
                .btn(.primary)
            }
        }
        .frame(width: 640, height: 600)
        .background(palette.bg)
        .onAppear {
            baseUrl = app.modelStatus?.baseUrl ?? "https://api.deepseek.com/anthropic"
            model = app.modelStatus?.model ?? "deepseek-flash[1m]"
        }
        .alert("清除内存密钥？", isPresented: $clearAlert) {
            Button("取消", role: .cancel) {}
            Button("清除", role: .destructive) {
                Task { await app.clearModelKey() }
            }
        } message: {
            Text("清除后如无环境变量密钥，模型对话将不可用；不会影响机器人任务。")
        }
    }
}

// MARK: - 审批

struct ApprovalSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var plan: PlanSnapshot? { app.approvalPlan }

    private var actions: [(action: String, note: String, component: String)] {
        guard let plan else { return [] }
        var result: [(String, String, String)] = []
        for item in plan.readyPlans {
            for step in item.playbook ?? [] {
                guard let action = step.action, !action.isEmpty else { continue }
                if !result.contains(where: { $0.0 == action }) {
                    result.append((action, step.note ?? "", item.title ?? item.unitId))
                }
            }
        }
        return result
    }

    private var motion: [String] { plan?.motionActions ?? [] }
    private var violations: [SafetyViolation] { plan?.safety?.violations ?? [] }
    private var blocked: Bool { plan?.blockedBySafety == true }

    private var canConfirm: Bool {
        guard let plan, !blocked, plan.isFresh else { return false }
        guard app.approvalForm.checked else { return false }
        if !motion.isEmpty {
            let stop = app.approvalForm.stopPlan.trimmingCharacters(in: .whitespacesAndNewlines)
            return app.approvalForm.motionAck && stop.count >= 6
        }
        return true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: "确认执行修复？", sub: "真实执行 · 不是 dry-run", symbol: "bolt", tone: "orange")
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Image(systemName: "wifi").foregroundStyle(palette.muted)
                        Text(approvalTargetText)
                            .font(.system(size: 11.5, design: .monospaced))
                        Text("· BodyHub 前置条件由服务端再次检查")
                            .font(.system(size: 10))
                            .foregroundStyle(palette.faint)
                        Spacer()
                        if let plan {
                            Pill(text: "计划 \(Fmt.relative(plan.at))", tone: "muted")
                        }
                    }
                    if !motion.isEmpty {
                        CalloutView(
                            tone: "fail",
                            text: "本计划包含关节运动操作。请确认机器人已支撑、周边净空且现场人员就位，并填写立即停止方式。",
                            symbol: "exclamationmark.triangle"
                        )
                    } else {
                        CalloutView(
                            tone: "warn",
                            text: "本计划将对机器人执行恢复操作并随后复检，请确认现场状态后继续。",
                            symbol: "exclamationmark.triangle"
                        )
                    }

                    SectionTitle(symbol: "bolt", "将执行的动作")
                    if actions.isEmpty {
                        CalloutView(tone: "warn", text: "计划中没有可执行动作。", symbol: "exclamationmark.triangle")
                    } else {
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(Array(actions.enumerated()), id: \.offset) { _, item in
                                HStack(alignment: .top, spacing: 7) {
                                    Image(systemName: "bolt")
                                        .font(.system(size: 9))
                                        .foregroundStyle(palette.orange)
                                        .padding(.top, 1)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(item.action)
                                            .font(.system(size: 11, design: .monospaced))
                                        Text("\(item.component)\(item.note.isEmpty ? "" : " · \(item.note)")")
                                            .font(.system(size: 9.5))
                                            .foregroundStyle(palette.muted)
                                    }
                                    Spacer()
                                }
                            }
                        }
                        .padding(8)
                        .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                        .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
                    }

                    VStack(spacing: 4) {
                        KVRow(
                            key: "知识库依据",
                            value: {
                                let cases = plan?.readyPlans.compactMap { $0.caseId ?? $0.caseTitle } ?? []
                                return cases.isEmpty ? "未命中知识库，将由安全阶梯自行尝试。" : cases.joined(separator: "、")
                            }()
                        )
                        KVRow(key: "安全审查", value: plan?.safety?.approved == true ? "通过" : "未通过")
                        KVRow(key: "计划年龄", value: agingText)
                        KVRow(key: "复检", value: "执行后会重新采集证据；复检通过才记为有效经验")
                    }

                    if blocked {
                        let reasons = violations.map { "\($0.action ?? "动作")：\($0.reason ?? "")" }.joined(separator: "；")
                        CalloutView(tone: "fail", text: "安全审查未通过，不能执行。\(reasons.isEmpty ? "存在未授权动作。" : reasons)", symbol: "xmark.circle")
                    }

                    Toggle(isOn: Binding(
                        get: { app.approvalForm.checked },
                        set: { app.approvalForm.checked = $0 }
                    )) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("我已阅读并理解上述动作与影响").font(.system(size: 11.5, weight: .semibold))
                            Text("该批准仅对本次计划有效；参数或机器人状态变化后需要重新确认。")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    .toggleStyle(.checkbox)
                    .disabled(blocked)

                    if !motion.isEmpty {
                        CalloutView(
                            tone: "fail",
                            text: "该计划包含 \(motion.count) 个运动动作。必须在现场确认支撑、风险与停止方式，并单独勾选。",
                            symbol: "exclamationmark.triangle"
                        )
                        Toggle(isOn: Binding(
                            get: { app.approvalForm.motionAck },
                            set: { app.approvalForm.motionAck = $0 }
                        )) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text("我已确认机器人已支撑，现场有人能执行急停").font(.system(size: 11.5, weight: .semibold))
                                Text("运动批准是逐次有效的，上次批准不算本次批准。")
                                    .font(.system(size: 9.5))
                                    .foregroundStyle(palette.faint)
                            }
                        }
                        .toggleStyle(.checkbox)
                        .disabled(blocked)
                        if let stopInfo = plan?.safety?.stopInstructions?.trimmingCharacters(in: .whitespacesAndNewlines), !stopInfo.isEmpty {
                            CalloutView(tone: "fail", text: "立即停止方式：\n\(stopInfo)", symbol: "exclamationmark.triangle")
                        }
                        LabeledField("立即停止方式（必填）") {
                            TextField(
                                "例如：操作员站在机器人右侧，手按硬件急停；客户端点击「立即取消运动」；终端发起命令时可 Ctrl-C。",
                                text: Binding(
                                    get: { app.approvalForm.stopPlan },
                                    set: { app.approvalForm.stopPlan = $0 }
                                ),
                                axis: .vertical
                            )
                            .textFieldStyle(.plain)
                            .font(.system(size: 11))
                            .lineLimit(2...4)
                            .fieldBox()
                        }
                    }

                    CalloutView(
                        tone: "info",
                        text: "确认后将核对计划有效期与目标机器人状态，按列表顺序执行并自动复检。",
                        symbol: "checkmark.shield"
                    )
                }
                .padding(16)
            }
            SheetFooter {
                Text("\(actions.count) 个动作 · \(plan?.readyPlans.count ?? 0) 个单元")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("确认执行") { app.confirmApproval() }
                    .btn(.amber)
                    .disabled(!canConfirm)
            }
        }
        .frame(width: 660, height: 640)
        .background(palette.bg)
    }

    private var agingText: String {
        guard let plan else { return "—" }
        let minutes = Int(Date().timeIntervalSince(plan.at) / 60)
        return "\(minutes) 分钟（20 分钟内有效）"
    }
}

// MARK: - 控制读

extension ApprovalSheet {
    var approvalTargetText: String {
        if let robot = app.approvalRobot {
            return "\(robot.displayAlias) · \(robot.host)"
        }
        if let host = app.approvalPlan?.host, !host.isEmpty {
            return host
        }
        return "未连接"
    }
}

// MARK: - 高危命令确认（exec_confirm）

struct ExecConfirmSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: "确认执行高危命令？", sub: "高风险命令 · 需现场确认后执行", symbol: "exclamationmark.triangle", tone: "orange")
            ScrollView {
                ExecConfirmBody()
            }
            SheetFooter {
                Spacer()
                Button("取消") { app.cancelExecConfirm() }
                    .btn(.secondary)
                    .disabled(app.execForm.running)
                Button(app.execForm.running ? "执行中…" : "批准并执行") {
                    Task { await app.confirmExec() }
                }
                .btn(.amber)
                .disabled(app.execForm.running || !app.execForm.checked)
            }
        }
        .frame(width: 620, height: 540)
        .background(palette.bg)
    }
}

/// 高危命令确认弹窗主体（无 ScrollView 包裹，便于用 ImageRenderer 做离屏冒烟渲染）。
struct ExecConfirmBody: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var targetText: String {
        if let alias = app.execForm.robotAlias {
            if let robot = app.activeSession?.robots.first(where: { $0.alias == alias }) {
                return "\(robot.displayAlias) · \(robot.host)"
            }
            return alias
        }
        if let robot = app.activeSession?.robot {
            return "\(robot.displayAlias) · \(robot.host)"
        }
        return "未连接"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Image(systemName: "wifi").foregroundStyle(palette.muted)
                Text(targetText)
                    .font(.system(size: 11.5, design: .monospaced))
                Spacer()
                Pill(text: "高危 · 单次批准", tone: "orange")
            }
            CalloutView(
                tone: "warn",
                text: "这是一条高风险命令，请确认已理解命令内容与影响范围后再执行；如涉及运动或状态切换，请先确认机器人已支撑稳固且现场监护人与急停就绪。",
                symbol: "exclamationmark.triangle"
            )
            if !app.execForm.reason.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("模型给出的原因")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(palette.faint)
                    Text(app.execForm.reason)
                        .font(.system(size: 11.5))
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("原样命令（不可在此编辑）")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(palette.faint)
                Text(app.execForm.command)
                    .font(.system(size: 11, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(9)
            .background(palette.panelAlt, in: Radii.shape(Radii.control))
            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
            Toggle(isOn: Binding(
                get: { app.execForm.checked },
                set: { app.execForm.checked = $0 }
            )) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("我已核对命令并确认风险，批准执行这一次").font(.system(size: 11.5, weight: .semibold))
                    Text("批准仅对本次命令有效，执行完成后在下方显示输出。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
            }
            .toggleStyle(.checkbox)
            .disabled(app.execForm.running)
            if let error = app.execForm.error {
                CalloutView(tone: "fail", text: "执行失败：\(error)", symbol: "xmark.circle")
            }
        }
        .padding(16)
    }
}

struct ControlSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    private var phase: String { app.controlRequest?.phase ?? "baseline" }
    private var joint: String {
        if let joint = app.controlRequest?.jointId { return "ID\(joint)" }
        return "指定关节"
    }

    private var phaseMeta: (title: String, desc: String) {
        switch phase {
        case "diff":
            return ("批准这次控制读（识别）", "再次读取 22 个关节角度，比较变化量以识别刚转动的关节。")
        case "zero":
            return ("批准这次控制读（零点）", "读取指定关节当前的零位角度，作为偏移补丁的实际角度。")
        default:
            return ("批准这次控制读（基线）", "刷新并读取 22 个关节当前角度，保存为后续对比基线。")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: phaseMeta.title, sub: "逐次批准 · 仅本次有效", symbol: "lock", tone: "orange")
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Image(systemName: "wifi").foregroundStyle(palette.muted)
                        Text(app.activeSession?.robot?.host ?? "未连接")
                            .font(.system(size: 11.5, design: .monospaced))
                        Spacer()
                        Pill(text: phase, tone: "orange")
                    }
                    CalloutView(
                        tone: "warn",
                        text: "本次读取将短暂刷新 22 个关节角度并自动释放状态机，请确认机器人已支撑稳固。",
                        symbol: "exclamationmark.triangle"
                    )
                    VStack(spacing: 4) {
                        KVRow(key: "本次阶段", value: phaseMeta.desc)
                        KVRow(key: "目标关节", value: joint, mono: true)
                        KVRow(key: "前置条件", value: "机器人已支撑稳固，处于就绪待机状态")
                        KVRow(key: "自动恢复", value: "读取完成后自动释放状态机并回到待机状态")
                        KVRow(key: "立即停止", value: "物理停止请使用硬件急停或断电开关。")
                    }
                    CalloutView(
                        tone: "fail",
                        text: "如果读取失败、状态机未释放，或机器人不在 preReady，立即停止，不要继续标定。本次批准只对这一个阶段有效。",
                        symbol: "xmark.circle"
                    )
                    Toggle(isOn: $app.controlChecked) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("我确认机器人已支撑、现场安全，并批准这一次控制读")
                                .font(.system(size: 11.5, weight: .semibold))
                            Text("执行后自动释放状态机并返回最新关节角。")
                                .font(.system(size: 9.5))
                                .foregroundStyle(palette.faint)
                        }
                    }
                    .toggleStyle(.checkbox)
                }
                .padding(16)
            }
            SheetFooter {
                Text("只读刷新，不是运动")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button("批准并读取") { app.confirmControl() }
                    .btn(.amber)
                    .disabled(!app.controlChecked)
            }
        }
        .frame(width: 580, height: 520)
        .background(palette.bg)
    }
}

// MARK: - 通用确认

struct ConfirmSheet: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette

    enum Mode { case stop, disconnect, clearKey, resetSettings }
    let mode: Mode

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHeader(title: title, sub: sub, symbol: symbol, tone: tone)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    CalloutView(tone: tone, text: bodyText, symbol: symbol)
                }
                .padding(16)
            }
            SheetFooter {
                Spacer()
                Button("取消") { app.sheet = nil }
                    .btn(.secondary)
                Button(confirmLabel) { perform() }
                    .btn(tone == "fail" ? .danger : .amber)
            }
        }
        .frame(width: 500, height: 320)
        .background(palette.bg)
    }

    private var title: String {
        switch mode {
        case .stop: return app.motion.executing ? "停止当前任务？" : "停止运行？"
        case .disconnect:
            let n = app.activeSession?.robots.count ?? 0
            return n > 1 ? "断开全部 \(n) 台机器人？" : "断开机器人？"
        case .clearKey: return "清除内存密钥？"
        case .resetSettings: return "恢复默认设置？"
        }
    }

    private var sub: String {
        switch mode {
        case .stop: return app.motion.executing ? "将中止运动并停止本地任务" : "只停止本地进程"
        case .disconnect:
            let n = app.activeSession?.robots.count ?? 0
            return n > 1 ? "清除本次会话全部 \(n) 台机器人的地址" : "清除本次会话的机器人地址"
        case .clearKey: return "API Key 只保存在进程内存"
        case .resetSettings: return "主题、SSH 默认与并发"
        }
    }

    private var symbol: String {
        switch mode {
        case .stop: return "exclamationmark.triangle"
        case .disconnect: return "wifi.slash"
        case .clearKey: return "trash"
        case .resetSettings: return "arrow.counterclockwise"
        }
    }

    private var tone: String {
        switch mode {
        case .stop: return "fail"
        case .disconnect: return "warn"
        case .clearKey: return "warn"
        case .resetSettings: return "warn"
        }
    }

    private var bodyText: String {
        switch mode {
        case .stop:
            return "立即中断当前任务。如需物理停止机器人运动，请优先使用硬件急停或断电开关。"
        case .disconnect:
            let n = app.activeSession?.robots.count ?? 0
            return n > 1
                ? "断开后将清除当前会话全部 \(n) 台机器人的连接与待执行计划，机器人端运行状态保持不变。"
                : "断开后将清除当前会话的机器人连接与待执行计划，机器人端运行状态保持不变。"
        case .clearKey:
            return "清除本地保存的模型 API Key，后续若需使用模型对话可重新配置。"
        case .resetSettings:
            return "将外观主题、默认 SSH 参数、并发上限和服务地址恢复为默认值。"
        }
    }

    private var confirmLabel: String {
        switch mode {
        case .stop: return app.motion.executing ? "停止当前任务" : "停止本地进程"
        case .disconnect: return "断开"
        case .clearKey: return "清除"
        case .resetSettings: return "恢复默认"
        }
    }

    private func perform() {
        switch mode {
        case .stop:
            app.cancelActiveRun()
        case .disconnect:
            app.disconnectRobot()
        case .clearKey:
            app.sheet = nil
            Task { await app.clearModelKey() }
        case .resetSettings:
            app.sheet = nil
            app.resetSettings()
        }
    }
}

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
                            Pill(text: item.component ?? "通用", tone: "muted")
                            if item.degraded == true {
                                Pill(text: "暂停自动采用", tone: "fail")
                            } else {
                                Pill(text: item.autoRepairable == true ? "可自动" : "人工处理", tone: item.autoRepairable == true ? "accent" : "blue")
                            }
                            Pill(text: item.source == "seed" ? "预置案例" : "现场习得", tone: "muted")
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
                            if let cooldown = item.cooldownMs, Int(cooldown / 60000) > 0 {
                                Text("· 再次自动尝试前需等待 \(Int(cooldown / 60000)) 分钟")
                            }
                            if let recurrences = item.recurrences, recurrences > 0 {
                                Text("· 复发 \(recurrences) 次")
                            }
                        }
                        .font(.system(size: 10))
                        .foregroundStyle(palette.muted)
                        if item.containsIp == true {
                            CalloutView(tone: "warn", text: "该案例记录中的历史地址已脱敏处理。", symbol: "info.circle")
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
                        SectionTitle(symbol: "figure.run", "故障签名")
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

// MARK: - 通用组件

struct SheetHeader: View {
    @Environment(\.palette) private var palette
    var title: String
    var sub: String
    var symbol: String
    var tone: String = "accent"

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                ZStack {
                    Radii.shape(Radii.control).fill(palette.tone(tone).opacity(0.14)).frame(width: 34, height: 34)
                    Image(systemName: symbol)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(palette.tone(tone))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.system(size: 15, weight: .bold))
                    Text(sub).font(.system(size: 10)).foregroundStyle(palette.muted)
                }
                Spacer()
                Button {
                    // 关闭由各 sheet 自己的按钮处理；这里不发通知
                } label: {
                    EmptyView()
                }
                .frame(width: 0, height: 0)
            }
            .padding(14)
            Rectangle().fill(palette.line).frame(height: 1)
        }
    }
}

struct SheetFooter<Content: View>: View {
    @Environment(\.palette) private var palette
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(palette.line).frame(height: 1)
            HStack(spacing: 8) {
                content
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .background(palette.panel)
    }
}

struct LabeledField<Content: View>: View {
    @Environment(\.palette) private var palette
    var label: String
    @ViewBuilder var content: Content

    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(palette.muted)
            content
        }
    }
}

extension View {
    func fieldBox() -> some View {
        modifier(FieldBoxModifier())
    }
}

private struct FieldBoxModifier: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(palette.panel, in: Radii.shape(Radii.control))
            .overlay(Radii.shape(Radii.control).stroke(palette.line, lineWidth: 1))
    }
}
