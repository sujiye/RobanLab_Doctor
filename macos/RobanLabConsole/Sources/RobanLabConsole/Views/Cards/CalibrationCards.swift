import SwiftUI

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
