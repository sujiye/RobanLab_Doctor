import SwiftUI

// MARK: - 分发器

struct ResultCardsView: View {
    @EnvironmentObject var app: AppState
    let result: RunData
    let run: RunRecord?

    private var isVisual: Bool { result.general != nil }

    private var hasDiagnosis: Bool {
        result.findings != nil || result.hypotheses != nil || result.needsUserInput != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if result.demo == true {
                CalloutView(
                    tone: "warn",
                    text: "演示运行。证据是合成的，规则与知识库是真实的；没有连接机器人，也不会写报告或知识库。",
                    symbol: "sparkle"
                )
            }
            if result.summary != nil {
                VerdictCardView(result: result)
            }
            if let checks = result.checks, !checks.isEmpty {
                ChecksCardView(result: result)
            }
            if hasDiagnosis {
                DiagnosisCardView(result: result)
            }
            if result.plans != nil || result.planSummary != nil {
                PlanCardView(data: result, run: run)
            }
            if result.repairParallel != nil || result.repair != nil {
                RepairCardView(result: result)
            }
            if result.verify != nil {
                VerifyCardView(result: result)
            }
            if !isVisual, result.safety != nil {
                SafetyCardView(result: result)
            }
            if result.kbWrite != nil {
                KBWriteCardView(result: result)
            }
            if result.calibration != nil {
                CalibrationCardsView(result: result)
            }
            if result.general != nil {
                VisualCardsView(result: result)
            }
            if result.jointIdentify != nil {
                JointIdentifyCardView(result: result)
            }
            if isVisual, result.safety != nil {
                SafetyCardView(result: result)
            }
            if let path = result.reportPath {
                ReportCardView(path: path)
            }
        }
    }
}
