import SwiftUI

// MARK: - 修复后复检

struct VerifyCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let verify = result.verify {
            let ok = verify.verified == true
            let changes = verify.changes ?? []
            ResultCard(
                symbol: ok ? "checkmark.shield" : "exclamationmark.triangle",
                tone: ok ? "accent" : "fail",
                title: "修复后复检",
                sub: "\(ok ? "目标检查项全部通过" : "目标检查项仍未全部通过") · 前后对比",
                tools: AnyView(Pill(text: ok ? "PASS" : "FAIL", tone: ok ? "ok" : "fail"))
            ) {
                VStack(alignment: .leading, spacing: 6) {
                    if !changes.isEmpty {
                        VStack(spacing: 0) {
                            HStack {
                                Text("检查项").frame(maxWidth: .infinity, alignment: .leading)
                                Text("修复前").frame(width: 70, alignment: .leading)
                                Text("修复后").frame(width: 70, alignment: .leading)
                            }
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(palette.faint)
                            .padding(.vertical, 4)
                            .padding(.horizontal, 6)
                            .background(palette.panelAlt)
                            ForEach(changes) { change in
                                HStack {
                                    Text(change.id)
                                        .font(.system(size: 10, design: .monospaced))
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Pill(text: Labels.severity[change.before ?? ""] ?? (change.before ?? "—"), tone: change.before == "fail" ? "fail" : change.before == "warn" ? "warn" : "muted")
                                        .frame(width: 70, alignment: .leading)
                                    Pill(text: Labels.severity[change.after ?? ""] ?? (change.after ?? "—"), tone: change.after == "ok" ? "ok" : change.after == "fail" ? "fail" : "muted")
                                        .frame(width: 70, alignment: .leading)
                                }
                                .padding(.vertical, 4)
                                .padding(.horizontal, 6)
                            }
                        }
                        .clipShape(Radii.shape(Radii.small))
                        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
                    }
                    if !ok {
                        Text("复检未通过时，本次修复不会被记为“有效经验”。")
                            .font(.system(size: 9.5))
                            .foregroundStyle(palette.faint)
                    }
                }
            }
        }
    }
}
