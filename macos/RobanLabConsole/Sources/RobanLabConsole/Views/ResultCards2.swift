import SwiftUI

// MARK: - 通用：产物按钮

struct ArtifactButton: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    var path: String?
    var label: String
    var symbol: String = "doc.text"

    var body: some View {
        if let path, !path.isEmpty {
            Button {
                app.openArtifact(path: path)
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: symbol)
                        .foregroundStyle(palette.blue)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(label)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(palette.text)
                        Text(path)
                            .font(.system(size: 8.5, design: .monospaced))
                            .foregroundStyle(palette.faint)
                            .lineLimit(1)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 8))
                        .foregroundStyle(palette.faint)
                }
                .padding(6)
                .background(palette.panelAlt, in: Radii.shape(Radii.small))
                .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                .contentShape(Radii.shape(Radii.small))
            }
            .buttonStyle(.plain)
        }
    }
}

// MARK: - 零位标定

struct CalibrationCardsView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let cal = result.calibration {
            VStack(alignment: .leading, spacing: 10) {
                if cal.plan != nil || cal.measurement != nil {
                    planCard(cal)
                }
                if let offset = cal.offset {
                    offsetCard(offset)
                }
                if let verify = cal.verify {
                    verifyCard(verify)
                }
                if cal.reportPath != nil || cal.reportMarkdown != nil {
                    reportCard(cal)
                }
            }
        }
    }

    @ViewBuilder
    private func planCard(_ cal: CalibrationInfo) -> some View {
        let plan = cal.plan
        let measurement = cal.measurement
        let joint = plan?.jointId ?? measurement?.jointId
        let delta = plan?.delta ?? measurement?.delta
        let warnings = plan?.warnings ?? []
        let planBlocked = plan?.status == "blocked"
        ResultCard(
            symbol: "slider.horizontal.3",
            tone: planBlocked ? "fail" : "orange",
            title: "零位标定 · ID\(joint.map(String.init) ?? "—")",
            sub: "\(plan?.layer ?? measurement?.layer ?? "pose") 层 · 人工在环 · \(measurement?.source == "phone" ? "手机测量" : "人工测量")",
            tools: AnyView(Pill(text: planBlocked ? "BLOCKED" : "OFFSET ONLY", tone: planBlocked ? "fail" : "orange"))
        ) {
            VStack(alignment: .leading, spacing: 6) {
                KVRow(key: "期望角度", value: "\(Fmt.number(plan?.expectedAngle ?? measurement?.expectedAngle, digits: 2))°", mono: true)
                KVRow(key: "实测角度", value: "\(Fmt.number(plan?.actualAngle ?? measurement?.actualAngle, digits: 2))°", mono: true)
                KVRow(key: "偏差 delta", value: delta == nil ? "—" : "\(Fmt.number(delta, digits: 2))°", mono: true)
                KVRow(key: "offset 文件", value: plan?.layerPath ?? "—", mono: true)
                KVRow(key: "修正方向 sign", value: plan?.sign.map(String.init) ?? "—", mono: true)
                ForEach(Array(warnings.enumerated()), id: \.offset) { _, warning in
                    CalloutView(tone: "warn", text: warning, symbol: "exclamationmark.triangle")
                }
                if planBlocked {
                    CalloutView(
                        tone: "fail",
                        text: "偏差过大，流程已阻止。优先检查舵机臂齿位、连杆和装配，不要只靠软件 offset 补偿。",
                        symbol: "xmark.circle"
                    )
                }
            }
        }
    }

    private func offsetCard(_ offset: CalibrationOffset) -> some View {
        ResultCard(
            symbol: "bolt",
            tone: "amber",
            title: "候选 offset 已生成",
            sub: "\(offset.layer ?? "pose") 层 · ID\(offset.jointId.map(String.init) ?? "—") · 只生成补丁，不写机器人",
            tools: AnyView(Pill(text: "HUMAN APPLY", tone: "orange"))
        ) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("当前 offset")
                            .font(.system(size: 9))
                            .foregroundStyle(palette.muted)
                        Text("\(Fmt.number(offset.currentOffset, digits: 2))°")
                            .font(.system(size: 18, weight: .bold, design: .monospaced))
                    }
                    Image(systemName: "arrow.right")
                        .foregroundStyle(palette.faint)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("候选 offset")
                            .font(.system(size: 9))
                            .foregroundStyle(palette.muted)
                        Text("\(Fmt.number(offset.candidateOffset, digits: 2))°")
                            .font(.system(size: 18, weight: .bold, design: .monospaced))
                            .foregroundStyle(palette.orange)
                    }
                    Spacer()
                }
                .padding(10)
                .background(palette.panelAlt, in: Radii.shape(Radii.control))

                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array([
                        "由你审阅 \(Fmt.fileName(offset.applyScriptPath))，在机器人上手动运行。",
                        "手动重启 BodyHub（或在厂家流程下重新加载 offset）。agent 不会重启。",
                        "把关节放回同一参考姿态，再运行 offset 复检并人工目视确认。"
                    ].enumerated()), id: \.offset) { index, step in
                        HStack(alignment: .top, spacing: 6) {
                            Text("\(index + 1)")
                                .font(.system(size: 9, weight: .bold, design: .monospaced))
                                .foregroundStyle(palette.orange)
                                .frame(width: 12)
                            Text(step)
                                .font(.system(size: 10.5))
                                .foregroundStyle(palette.muted)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 4) {
                    SectionTitle(symbol: "doc.text", "生成的文件")
                    ArtifactButton(path: offset.backupPath, label: "原始 offset 备份")
                    ArtifactButton(path: offset.patchPath, label: "候选 offset 补丁")
                    ArtifactButton(path: offset.applyScriptPath, label: "人工 apply 脚本（agent 不执行）", symbol: "terminal")
                }

                HStack(spacing: 6) {
                    Button("复检 offset") {
                        app.calVerifyJoint = String(offset.jointId ?? 7)
                        app.calVerifyOffset = Fmt.number(offset.candidateOffset, digits: 2)
                        app.goCalibration(.calibrate)
                    }
                    .btn(.secondary, small: true)
                    Spacer()
                    Text("apply 必须由人工完成")
                        .font(.system(size: 9))
                        .foregroundStyle(palette.faint)
                }
            }
        }
    }

    private func verifyCard(_ verify: CalibrationVerifyInfo) -> some View {
        let ok = verify.matches == true
        return ResultCard(
            symbol: ok ? "checkmark.shield" : "exclamationmark.triangle",
            tone: ok ? "accent" : "fail",
            title: "offset 复检",
            sub: "只读比对 \(verify.layer ?? "pose") 层 · ID\(verify.jointId.map(String.init) ?? "—")",
            tools: AnyView(Pill(text: ok ? "MATCH" : "CHECK", tone: ok ? "ok" : "fail"))
        ) {
            VStack(alignment: .leading, spacing: 6) {
                KVRow(key: "当前 offset", value: "\(Fmt.number(verify.currentOffset, digits: 2))°", mono: true)
                KVRow(key: "期望 offset", value: "\(Fmt.number(verify.expectedOffset, digits: 2))°", mono: true)
                KVRow(key: "容差", value: "\(Fmt.number(verify.tolerance, digits: 2))°", mono: true)
                CalloutView(tone: "info", text: "offset 数值匹配不等于机械零点正确：仍需人工在参考姿态复测实际角度。", symbol: "eye")
            }
        }
    }

    @ViewBuilder
    private func reportCard(_ cal: CalibrationInfo) -> some View {
        ResultCard(
            symbol: "doc.text",
            tone: "blue",
            title: "标定记录",
            sub: cal.reportPath ?? "本次标定记录"
        ) {
            VStack(alignment: .leading, spacing: 8) {
                if let markdown = cal.reportMarkdown, !markdown.isEmpty {
                    DisclosureGroup {
                        MarkdownView(markdown)
                            .padding(.top, 6)
                    } label: {
                        Text("展开 Markdown 记录")
                            .font(.system(size: 10.5))
                            .foregroundStyle(palette.muted)
                    }
                }
                HStack(spacing: 6) {
                    if let path = cal.reportPath {
                        Button("打开报告") {
                            app.route = .reports
                            Task {
                                await app.loadReports()
                                await app.loadReport(id: path)
                            }
                        }
                        .btn(.secondary, small: true)
                        Button("复制路径") { app.copyToPasteboard(path) }
                            .btn(.ghost, small: true)
                    }
                    Spacer()
                    Button("打开标定页") { app.goCalibration(.calibrate) }
                        .btn(.ghost, small: true)
                }
            }
        }
    }
}

// MARK: - 视觉诊断

struct VisualCardsView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let general = result.general {
            VStack(alignment: .leading, spacing: 10) {
                if let symptom = general.symptom, symptom.redFlags == true {
                    CalloutView(
                        tone: "fail",
                        text: "检测到高风险描述（冒烟/焦味/过热/跌落）。请先停止机器人并人工断电检查，不要继续运行或执行动作。",
                        symbol: "exclamationmark.triangle"
                    )
                }
                if let symptom = general.symptom {
                    symptomCard(symptom)
                }
                if let evidence = general.visualEvidence {
                    evidenceCard(evidence)
                }
                if let diagnosis = general.generalDiagnosis {
                    diagnosisCard(diagnosis)
                }
                if let path = general.reportPath {
                    ReportCardView(path: path)
                }
            }
        }
    }

    private func symptomCard(_ symptom: SymptomInfo) -> some View {
        ResultCard(
            symbol: "message",
            tone: "blue",
            title: "症状理解",
            sub: "自然语言只是证据，不是物理真值",
            tools: AnyView(Pill(text: symptom.severity ?? "low", tone: symptom.severity == "critical" ? "fail" : symptom.severity == "medium" ? "warn" : "muted"))
        ) {
            VStack(alignment: .leading, spacing: 6) {
                Text(symptom.description ?? "（未填写描述）")
                    .font(.system(size: 11.5))
                    .foregroundStyle(palette.text)
                if let tags = symptom.tags, !tags.isEmpty {
                    HStack(spacing: 4) {
                        ForEach(Array(tags.enumerated()), id: \.offset) { _, tag in
                            Pill(text: tag, tone: "violet")
                        }
                    }
                }
                if let questions = symptom.questions, !questions.isEmpty {
                    SectionTitle(symbol: "questionmark.circle", "建议补充")
                    ForEach(Array(questions.enumerated()), id: \.offset) { _, question in
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "questionmark.circle")
                                .font(.system(size: 9))
                                .foregroundStyle(palette.blue)
                                .padding(.top, 1)
                            Text(question)
                                .font(.system(size: 10.5))
                        }
                    }
                }
            }
        }
    }

    private func evidenceCard(_ evidence: VisualEvidenceInfo) -> some View {
        let obs = evidence.visionObservations
        return ResultCard(
            symbol: "camera",
            tone: "blue",
            title: "视觉证据",
            sub: "\(evidence.images?.count ?? 0) 张图片 · \(evidence.hasObservations == true ? "已填写结构化观察" : "尚未填写观察")",
            tools: AnyView(Pill(text: evidence.ready == true ? "READY" : "INCOMPLETE", tone: evidence.ready == true ? "ok" : "warn"))
        ) {
            VStack(alignment: .leading, spacing: 8) {
                if let images = evidence.images, !images.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 6)], spacing: 6) {
                        ForEach(Array(images.prefix(4).enumerated()), id: \.offset) { _, item in
                            if let path = item.path {
                                AsyncImage(url: app.api.imageURL(path: path)) { phase in
                                    if let image = phase.image {
                                        image.resizable().scaledToFill()
                                    } else {
                                        Rectangle().fill(palette.panelAlt)
                                            .overlay(Image(systemName: "photo").foregroundStyle(palette.faint))
                                    }
                                }
                                .frame(height: 84)
                                .clipShape(Radii.shape(Radii.small))
                                .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                            }
                        }
                    }
                }
                if let obs {
                    VStack(spacing: 4) {
                        kvIf("scene", "场景", obs.scene)
                        kvIf("robotPose", "机器人姿态", obs.robotPose)
                        kvIf("affectedPart", "受影响部位", obs.affectedPart)
                        kvIf("cables", "线缆", obs.cables)
                        kvIf("connectors", "接头", obs.connectors)
                        kvIf("leds", "指示灯", obs.leds)
                        kvIf("screenText", "屏幕文字", obs.screenText)
                        kvIf("damage", "损伤", obs.damage)
                    }
                }
                if let facts = obs?.visibleFacts, !facts.isEmpty {
                    SectionTitle(symbol: "eye", "画面中可见")
                    ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "eye").font(.system(size: 9)).foregroundStyle(palette.blue)
                            Text(fact).font(.system(size: 10.5))
                        }
                    }
                }
                if let uncertain = obs?.uncertainties, !uncertain.isEmpty {
                    SectionTitle(symbol: "questionmark.circle", "无法确认")
                    ForEach(Array(uncertain.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "questionmark.circle").font(.system(size: 9)).foregroundStyle(palette.warn)
                            Text(item).font(.system(size: 10.5))
                        }
                    }
                }
                if let missing = evidence.missing, !missing.isEmpty {
                    CalloutView(tone: "warn", text: missing.joined(separator: "；"), symbol: "exclamationmark.triangle")
                }
            }
        }
    }

    @ViewBuilder
    private func kvIf(_ key: String, _ label: String, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            KVRow(key: label, value: value)
        }
    }

    private func diagnosisCard(_ diagnosis: GeneralDiagnosisInfo) -> some View {
        ResultCard(
            symbol: "sparkles",
            tone: "violet",
            title: "候选原因",
            sub: "描述 + 视觉 + 软件证据交叉校验 · \(diagnosis.hypotheses?.count ?? 0) 个候选"
        ) {
            VStack(alignment: .leading, spacing: 8) {
                let hypotheses = diagnosis.hypotheses ?? []
                if hypotheses.isEmpty {
                    Text("没有可用候选原因。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.faint)
                }
                ForEach(hypotheses) { hypothesis in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(hypothesis.id ?? hypothesis.category ?? "candidate")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(palette.muted)
                            Pill(text: "置信度 \(confidenceLabel(hypothesis.confidence))", tone: "muted")
                        }
                        Text(hypothesis.cause ?? hypothesis.statement ?? "")
                            .font(.system(size: 11))
                            .foregroundStyle(palette.text)
                        if let evidence = hypothesis.evidence, !evidence.isEmpty {
                            HStack(spacing: 4) {
                                ForEach(Array(evidence.prefix(6).enumerated()), id: \.offset) { _, value in
                                    Pill(text: String(value), tone: "muted")
                                }
                            }
                        }
                        if let nextChecks = hypothesis.nextChecks, !nextChecks.isEmpty {
                            ForEach(Array(nextChecks.enumerated()), id: \.offset) { _, check in
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "arrow.right").font(.system(size: 8)).foregroundStyle(palette.blue)
                                    Text(check).font(.system(size: 10))
                                }
                            }
                        }
                        if let manual = hypothesis.manualActions, !manual.isEmpty {
                            ForEach(Array(manual.enumerated()), id: \.offset) { _, action in
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "lock").font(.system(size: 8)).foregroundStyle(palette.orange)
                                    Text(action).font(.system(size: 10))
                                }
                            }
                        }
                    }
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                }
                if let workflow = diagnosis.recommendedWorkflow, !workflow.isEmpty {
                    CalloutView(tone: "info", text: "推荐下一步：\(workflow)", symbol: "arrow.right")
                }
                Text("不能仅凭图片断言电机/编码器损坏；视觉诊断只读，白名单动作仍需用户确认。")
                    .font(.system(size: 9.5))
                    .foregroundStyle(palette.faint)
            }
        }
    }

    private func confidenceLabel(_ value: String?) -> String {
        switch value {
        case "high": return "高"
        case "medium": return "中"
        case "low": return "低"
        default: return value ?? "—"
        }
    }
}

// MARK: - 关节 ID 识别

struct JointIdentifyCardView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let result: RunData

    private struct StatusMeta {
        var title: String
        var tone: String
        var text: String
    }

    private var meta: StatusMeta {
        let status = result.jointIdentify?.status ?? "unknown"
        switch status {
        case "baseline_saved":
            return StatusMeta(title: "基线已保存", tone: "ok", text: "22 个关节的软件缓存角已记录。现在请手动大幅转动一个关节，其他关节保持不动。")
        case "identified":
            return StatusMeta(title: "已识别关节", tone: "ok", text: "按变化量最大的关节作为候选。请确认后，把它手动放到正确零点。")
        case "ambiguous":
            return StatusMeta(title: "无法唯一识别", tone: "warn", text: "多个关节同时变化。请只转动一个关节，或重新做 baseline。")
        case "no_clear_motion":
            return StatusMeta(title: "没有明显变化", tone: "warn", text: "最大变化小于 1.5°。确认关节已解锁/可自由转动，并再大幅转动一次。")
        case "need_baseline":
            return StatusMeta(title: "需要先做 baseline", tone: "warn", text: "还没有基线数据，先读取一次 22 个关节。")
        case "zero_captured":
            return StatusMeta(title: "零点角度已读取", tone: "ok", text: "可以把 zeroAngle 作为实际角度，生成候选 offset。")
        case "blocked":
            return StatusMeta(title: "控制读被阻止", tone: "fail", text: "缺少用户批准或安全前置条件不满足。")
        case "release_failed":
            return StatusMeta(title: "状态机未释放", tone: "fail", text: "立即停止，人工确认 BodyHub 状态后再决定是否继续。")
        case "refresh_failed":
            return StatusMeta(title: "刷新读取失败", tone: "fail", text: "本次控制读失败，不要继续标定。")
        default:
            return StatusMeta(title: status, tone: "warn", text: result.jointIdentify?.message ?? "")
        }
    }

    var body: some View {
        if let data = result.jointIdentify {
            let candidates = data.candidates ?? []
            let values = data.values ?? []
            let maxDelta = max(candidates.map { abs($0.delta ?? 0) }.max() ?? 0, 1)
            ResultCard(
                symbol: meta.tone == "fail" ? "xmark.circle" : (meta.tone == "warn" ? "exclamationmark.triangle" : "cpu"),
                tone: meta.tone,
                title: "关节 ID 识别 · \(meta.title)",
                sub: "控制读：StateJump setStatus → reset · 不运动、不改扭矩",
                tools: AnyView(Pill(text: data.status ?? "unknown", tone: meta.tone))
            ) {
                VStack(alignment: .leading, spacing: 9) {
                    CalloutView(
                        tone: meta.tone == "fail" ? "fail" : meta.tone == "warn" ? "warn" : "info",
                        text: data.message ?? meta.text,
                        symbol: meta.tone == "fail" ? "xmark.circle" : "info.circle"
                    )
                    if !candidates.isEmpty {
                        SectionTitle(symbol: "activity", "变化量前 5 名")
                        ForEach(Array(candidates.prefix(5).enumerated()), id: \.offset) { index, candidate in
                            HStack(spacing: 7) {
                                Text("ID\(candidate.jointId)")
                                    .font(.system(size: 10, design: .monospaced))
                                    .frame(width: 40, alignment: .leading)
                                GeometryReader { geo in
                                    ZStack(alignment: .leading) {
                                        Capsule().fill(palette.panelAlt)
                                        Capsule()
                                            .fill(index == 0 ? palette.accent : palette.blue.opacity(0.6))
                                            .frame(width: max(2, geo.size.width * CGFloat(abs(candidate.delta ?? 0) / maxDelta)))
                                    }
                                }
                                .frame(height: 7)
                                Text(Fmt.signedNumber(candidate.delta, digits: 2) + "°")
                                    .font(.system(size: 9.5, design: .monospaced))
                                    .frame(width: 56, alignment: .trailing)
                                if index == 0 {
                                    Pill(text: "TOP", tone: "accent")
                                }
                            }
                        }
                    }
                    if data.status == "zero_captured", let zero = data.zeroAngle {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("软件角度 zeroAngle")
                                    .font(.system(size: 9))
                                    .foregroundStyle(palette.muted)
                                Text("\(Fmt.number(zero, digits: 2))°")
                                    .font(.system(size: 18, weight: .bold, design: .monospaced))
                            }
                            Image(systemName: "arrow.right").foregroundStyle(palette.faint)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("建议修正量（sign=-1）")
                                    .font(.system(size: 9))
                                    .foregroundStyle(palette.muted)
                                Text("\(Fmt.number(-zero, digits: 2))°")
                                    .font(.system(size: 18, weight: .bold, design: .monospaced))
                                    .foregroundStyle(palette.orange)
                            }
                            Spacer()
                        }
                        .padding(10)
                        .background(palette.panelAlt, in: Radii.shape(Radii.control))
                    }
                    if !values.isEmpty {
                        DisclosureGroup {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 58), spacing: 4)], spacing: 4) {
                                ForEach(Array(values.enumerated()), id: \.offset) { index, value in
                                    VStack(spacing: 1) {
                                        Text("\(index + 1)")
                                            .font(.system(size: 8))
                                            .foregroundStyle(palette.faint)
                                        Text("\(Fmt.number(value, digits: 1))°")
                                            .font(.system(size: 9, design: .monospaced))
                                    }
                                    .padding(3)
                                    .frame(maxWidth: .infinity)
                                    .background(palette.panelAlt, in: Radii.shape(4))
                                }
                            }
                            .padding(.top, 6)
                        } label: {
                            Text("查看本次读到的 \(values.count) 个关节角")
                                .font(.system(size: 10))
                                .foregroundStyle(palette.muted)
                        }
                    }
                    HStack(spacing: 6) {
                        if data.status == "baseline_saved" {
                            Button("读取并识别关节") { app.requestControl(phase: "diff", jointId: nil) }
                                .btn(.primary, small: true)
                        } else if data.status == "identified" {
                            Button("读取 ID\(data.jointId.map(String.init) ?? "") 零点") {
                                app.requestControl(phase: "zero", jointId: data.jointId)
                            }
                            .btn(.primary, small: true)
                        } else if data.status == "zero_captured" {
                            Button("用此角度生成 offset") {
                                app.calibrationForm.jointId = data.jointId ?? 7
                                app.calibrationForm.actualAngle = Fmt.number(data.zeroAngle, digits: 2)
                                app.calibrationForm.sign = -1
                                app.goCalibration(.calibrate)
                            }
                            .btn(.amber, small: true)
                        } else if ["ambiguous", "no_clear_motion", "need_baseline", "refresh_failed"].contains(data.status ?? "") {
                            Button("重新 baseline") { app.requestControl(phase: "baseline", jointId: nil) }
                                .btn(.secondary, small: true)
                            Button("再识别一次") { app.requestControl(phase: "diff", jointId: nil) }
                                .btn(.primary, small: true)
                        }
                        Spacer()
                    }
                    Text("控制读会短暂占用 BodyHub 状态机并立即 reset；每次读取都需要逐次批准。失败时不要继续标定。")
                        .font(.system(size: 9.5))
                        .foregroundStyle(palette.faint)
                }
            }
        }
    }
}
