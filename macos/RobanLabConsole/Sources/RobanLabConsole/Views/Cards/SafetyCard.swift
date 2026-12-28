import SwiftUI

// MARK: - 安全审查

struct SafetyCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let safety = result.safety {
            let approved = safety.approved == true
            let rules = safety.rules
            let violations = safety.violations ?? []
            let motion = safety.motionActions ?? []
            let actions = safety.actions ?? []
            ResultCard(
                symbol: "shield",
                tone: approved ? "accent" : "fail",
                title: "安全审查",
                sub: "每次运行前由代码重新读取 ATTENTION",
                tools: AnyView(Pill(text: approved ? "APPROVED" : "BLOCKED", tone: approved ? "ok" : "fail"))
            ) {
                VStack(alignment: .leading, spacing: 8) {
                    VStack(spacing: 4) {
                        KVRow(key: "规则文件", value: shortPath(rules?.path), mono: true)
                        KVRow(key: "SHA-256", value: String((rules?.sha256 ?? "").prefix(24)) + ((rules?.sha256 ?? "").isEmpty ? "" : "…"), mono: true)
                        KVRow(key: "读取时间", value: rules?.loadedAt.map { Fmt.dateTime(iso: $0) } ?? "—")
                        KVRow(key: "执行模式", value: safety.execute == true ? "真实执行" : "计划 / dry-run")
                    }
                    if !motion.isEmpty {
                        CalloutView(tone: "warn", text: "包含 \(motion.count) 个运动动作。必须逐次批准并给出立即停止方式。", symbol: "exclamationmark.triangle")
                    }
                    if !actions.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            SectionTitle(symbol: "lock", "动作分类")
                            ForEach(Array(actions.prefix(8).enumerated()), id: \.offset) { _, item in
                                HStack(spacing: 6) {
                                    Text(item.action ?? "")
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundStyle(palette.text)
                                    Spacer()
                                    if item.forbidden == true {
                                        Pill(text: "禁止", tone: "fail")
                                    } else if item.motion == true {
                                        Pill(text: "运动", tone: "orange")
                                    } else if item.allowed == true {
                                        Pill(text: "允许", tone: "ok")
                                    } else {
                                        Pill(text: "未授权", tone: "warn")
                                    }
                                }
                            }
                        }
                    }
                    if !violations.isEmpty {
                        let text = violations.map { "\($0.action ?? "动作")：\($0.reason ?? "")" }.joined(separator: "；")
                        CalloutView(tone: "fail", text: "违规 \(violations.count) 项：\(text)", symbol: "xmark.circle")
                    }
                }
            }
        }
    }

    private func shortPath(_ path: String?) -> String {
        let components = (path ?? "ATTENTION/ATTENTION.md").split(separator: "/")
        return components.suffix(2).joined(separator: "/")
    }
}
