import SwiftUI

// MARK: - 检查明细

struct ChecksCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData
    @State private var expanded = false

    private var checks: [CheckItem] { result.checks ?? [] }
    private var summary: SummaryInfo { result.summary ?? SummaryInfo() }

    private var sorted: [CheckItem] {
        checks.sorted { a, b in
            let ra = rank(a.status), rb = rank(b.status)
            if ra != rb { return ra < rb }
            return a.id < b.id
        }
    }

    private func rank(_ status: String?) -> Int {
        switch status {
        case "fail": return 0
        case "warn": return 1
        case "unknown": return 2
        case "ok": return 3
        default: return 4
        }
    }

    private var visibleChecks: [CheckItem] {
        if expanded { return sorted }
        let abnormal = sorted.filter { $0.status != "ok" }.count
        let visible = abnormal + (abnormal > 0 ? 3 : min(6, sorted.count))
        return Array(sorted.prefix(visible))
    }

    var body: some View {
        ResultCard(
            symbol: "waveform.path.ecg",
            title: "检查明细",
            sub: "异常优先 · \(checks.count) 项只读检查\(result.demo == true ? " · 演示证据" : "")",
            tools: AnyView(
                HStack(spacing: 4) {
                    Pill(text: "\(summary.ok ?? 0)", tone: "ok")
                    Pill(text: "\(summary.warn ?? 0)", tone: "warn")
                    Pill(text: "\(summary.fail ?? 0)", tone: "fail")
                    Pill(text: "\(summary.unknown ?? 0)", tone: "unknown")
                }
            )
        ) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(visibleChecks) { check in
                    checkRow(check)
                }
                if sorted.count > visibleChecks.count || expanded {
                    Button(expanded ? "收起" : "展开其余 \(sorted.count - visibleChecks.count) 项") {
                        expanded.toggle()
                    }
                    .btn(.ghost, small: true)
                }
            }
        }
    }

    private func checkRow(_ check: CheckItem) -> some View {
        let meta = CheckMeta.of(check.status)
        return HStack(alignment: .top, spacing: 7) {
            Image(systemName: meta.symbol)
                .font(.system(size: 10))
                .foregroundStyle(palette.tone(meta.tone))
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(check.id)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(palette.text)
                    Pill(text: meta.label, tone: meta.tone)
                }
                if let detail = check.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 10.5))
                        .foregroundStyle(palette.muted)
                        .lineSpacing(2)
                }
                if check.status != "ok", let evidence = check.evidence, evidence != .null {
                    Text(Fmt.truncate(evidence.compact, 220))
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(palette.faint)
                        .padding(.top, 1)
                        .textSelection(.enabled)
                }
            }
            Spacer(minLength: 0)
        }
    }
}
