import SwiftUI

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
                        Text(app.activeSession?.robot?.host ?? "未连接")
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
                            text: "这一步会真正让机器人运动。请确认机器人已支撑、动作范围/速度/时长和现场人员，并按下方要求逐次批准、填写立即停止方式。",
                            symbol: "exclamationmark.triangle"
                        )
                    } else {
                        CalloutView(
                            tone: "warn",
                            text: "这一步会真正接触机器人。白名单动作不会让关节运动，但会改变机器人上的进程状态。执行前请确认现场安全。",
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
                        LabeledField("立即停止方式（必填）") {
                            TextField(
                                "例如：操作员站在机器人右侧，手按硬件急停；终端前台保持打开可 Ctrl-C。",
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
                        text: "服务端会再次校验：计划必须在 20 分钟内、机器人地址一致、没有 blocked/violation、且已勾选确认。任何一项不满足都会拒绝执行；本计划只会被消费一次。",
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
