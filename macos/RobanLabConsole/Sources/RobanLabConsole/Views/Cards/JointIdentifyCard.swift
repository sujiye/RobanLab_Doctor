import SwiftUI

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
