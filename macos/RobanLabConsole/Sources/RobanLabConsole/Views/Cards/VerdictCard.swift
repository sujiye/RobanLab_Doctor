import SwiftUI

// MARK: - 结论总览

struct VerdictCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    private var summary: SummaryInfo { result.summary ?? SummaryInfo() }
    private var status: String { summary.status }

    private var toneColor: Color { palette.tone(status == "ok" ? "ok" : status == "warn" ? "warn" : status == "fail" ? "fail" : "unknown") }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                ZStack {
                    Radii.shape(10).fill(toneColor.opacity(0.14)).frame(width: 44, height: 44)
                    Image(systemName: statusIcon)
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(toneColor)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(Labels.verdictText(summary))
                        .font(.system(size: 19, weight: .black))
                        .foregroundStyle(palette.text)
                    Text(Labels.verdictSub(summary))
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                        .lineSpacing(2)
                    HStack(spacing: 5) {
                        if result.demo == true { Pill(text: "演示", tone: "violet", symbol: "sparkle") }
                        if let time = result.probe?.time {
                            Pill(text: time, tone: "muted", symbol: "clock")
                        }
                        Pill(text: "只读证据", tone: "accent", symbol: "lock")
                        Pill(text: "\(summary.total) 项检查", tone: "muted")
                    }
                    .padding(.top, 2)
                }
                Spacer()
            }
            segmentBar
            HStack(spacing: 0) {
                statCell("OK", summary.ok, palette.ok)
                statCell("WARN", summary.warn, palette.warn)
                statCell("FAIL", summary.fail, palette.red)
                statCell("UNKNOWN", summary.unknown, palette.unknown)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.panel, in: Radii.shape(Radii.panel))
        .overlay(Radii.shape(Radii.panel).stroke(palette.line, lineWidth: 1))
        .overlay(alignment: .leading) {
            Capsule().fill(toneColor).frame(width: 3).padding(.vertical, 10)
        }
        .shadow(color: palette.text.opacity(0.10), radius: 10, x: 0, y: 4)
    }

    private var statusIcon: String {
        switch status {
        case "ok": return "checkmark.shield"
        case "warn": return "exclamationmark.triangle"
        case "fail": return "xmark.circle"
        default: return "questionmark.circle"
        }
    }

    private var segmentBar: some View {
        GeometryReader { geo in
            HStack(spacing: 2) {
                if summary.total > 0 {
                    segment(width: geo.size.width * CGFloat(summary.ok ?? 0) / CGFloat(summary.total), color: palette.ok)
                    segment(width: geo.size.width * CGFloat(summary.warn ?? 0) / CGFloat(summary.total), color: palette.warn)
                    segment(width: geo.size.width * CGFloat(summary.fail ?? 0) / CGFloat(summary.total), color: palette.red)
                    segment(width: geo.size.width * CGFloat(summary.unknown ?? 0) / CGFloat(summary.total), color: palette.unknown)
                }
            }
        }
        .frame(height: 7)
        .background(palette.panelAlt, in: Capsule())
    }

    private func segment(width: CGFloat, color: Color) -> some View {
        Capsule().fill(color).frame(width: max(0, width - 2))
    }

    private func statCell(_ label: String, _ value: Int?, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Circle().fill(color).frame(width: 5, height: 5)
                Text(label)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(palette.muted)
            }
            Text("\(value ?? 0)")
                .font(.system(size: 18, weight: .bold, design: .monospaced))
                .foregroundStyle(color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.panelAlt.opacity(0.5), in: Radii.shape(Radii.small))
        .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 0.5))
    }
}
