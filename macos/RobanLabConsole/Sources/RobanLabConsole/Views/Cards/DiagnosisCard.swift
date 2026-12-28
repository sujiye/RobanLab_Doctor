import SwiftUI

// MARK: - 归因与建议

struct DiagnosisCardView: View {
    @Environment(\.palette) private var palette
    let result: RunData

    private var findings: [Finding] { result.findings ?? [] }
    private var hypotheses: [Hypothesis] { result.hypotheses ?? [] }
    private var needs: [String] { result.needsUserInput ?? [] }

    var body: some View {
        ResultCard(
            symbol: "sparkles",
            tone: "violet",
            title: "归因与建议",
            sub: "\(findings.count) 条发现 · \(hypotheses.count) 个候选原因 · \(needs.count) 个待确认"
        ) {
            VStack(alignment: .leading, spacing: 10) {
                if !findings.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        SectionTitle(symbol: "activity", "发现")
                        ForEach(findings.prefix(12)) { finding in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Pill(text: Labels.severity[finding.severity ?? ""] ?? (finding.severity ?? "未知"), tone: finding.severity == "fail" ? "fail" : finding.severity == "warn" ? "warn" : "muted")
                                    Text(finding.id)
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(palette.muted)
                                    Text("\(finding.category ?? "other") · \(finding.confidence ?? "low")")
                                        .font(.system(size: 9.5))
                                        .foregroundStyle(palette.faint)
                                }
                                Text(finding.statement ?? "")
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.text)
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                        }
                    }
                }
                if !hypotheses.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        SectionTitle(symbol: "sparkles", "候选原因")
                        ForEach(hypotheses.prefix(10)) { hypothesis in
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(hypothesis.id ?? "hypothesis")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(palette.muted)
                                    Pill(text: "置信度 \(hypothesis.confidence ?? "low")", tone: "muted")
                                }
                                Text(hypothesis.statement ?? "")
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.text)
                                if let evidence = hypothesis.evidence, !evidence.isEmpty {
                                    HStack(spacing: 4) {
                                        ForEach(Array(evidence.prefix(6).enumerated()), id: \.offset) { _, value in
                                            Pill(text: String(value), tone: "muted")
                                        }
                                    }
                                }
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(palette.panelAlt.opacity(0.6), in: Radii.shape(Radii.control))
                        }
                    }
                }
                if !needs.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionTitle(symbol: "questionmark.circle", "还需要你确认")
                        ForEach(Array(needs.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .top, spacing: 6) {
                                Image(systemName: "exclamationmark.triangle")
                                    .font(.system(size: 9))
                                    .foregroundStyle(palette.warn)
                                    .padding(.top, 2)
                                Text(item)
                                    .font(.system(size: 11))
                                    .foregroundStyle(palette.text)
                            }
                        }
                    }
                }
            }
        }
    }
}
