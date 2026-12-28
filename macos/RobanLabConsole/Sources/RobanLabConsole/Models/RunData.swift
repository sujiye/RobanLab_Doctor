import Foundation

// MARK: - 运行数据（patch / result 共用）

struct RunData: Decodable {
    var probe: ProbeInfo?
    var checks: [CheckItem]?
    var summary: SummaryInfo?
    var findings: [Finding]?
    var hypotheses: [Hypothesis]?
    var repairCandidates: [JSONValue]?
    var needsUserInput: [String]?
    var units: [PlanUnit]?
    var plans: [RepairPlan]?
    var planSummary: PlanSummary?
    var kbLookups: [KbLookup]?
    var recurrences: [JSONValue]?
    var safety: SafetyInfo?
    var repairParallel: RepairParallelInfo?
    var repair: RepairActionInfo?
    var verify: VerifyInfo?
    var kbWrite: KbWriteInfo?
    var baseline: JSONValue?

    var symptom: SymptomInfo?
    var visualEvidence: VisualEvidenceInfo?
    var generalDiagnosis: GeneralDiagnosisInfo?
    var general: GeneralInfo?

    var calibration: CalibrationInfo?
    var calibrationPlan: CalibrationPlan?
    var calibrationMeasurement: CalibrationMeasurement?
    var calibrationOffset: CalibrationOffset?
    var calibrationVerify: CalibrationVerifyInfo?

    var jointIdentify: JointIdentifyInfo?
    var reportPath: String?
    var reportMarkdown: String?

    var demo: Bool?
    var demoNote: String?
    var status: String?
    var command: String?
    var task: String?
    var mode: String?

    mutating func merge(from other: RunData) {
        if let value = other.probe { probe = value }
        if let value = other.checks { checks = value }
        if let value = other.summary { summary = value }
        if let value = other.findings { findings = value }
        if let value = other.hypotheses { hypotheses = value }
        if let value = other.repairCandidates { repairCandidates = value }
        if let value = other.needsUserInput { needsUserInput = value }
        if let value = other.units { units = value }
        if let value = other.plans { plans = value }
        if let value = other.planSummary { planSummary = value }
        if let value = other.kbLookups { kbLookups = value }
        if let value = other.recurrences { recurrences = value }
        if let value = other.safety { safety = value }
        if let value = other.repairParallel { repairParallel = value }
        if let value = other.repair { repair = value }
        if let value = other.verify { verify = value }
        if let value = other.kbWrite { kbWrite = value }
        if let value = other.baseline { baseline = value }
        if let value = other.symptom { symptom = value }
        if let value = other.visualEvidence { visualEvidence = value }
        if let value = other.generalDiagnosis { generalDiagnosis = value }
        if let value = other.general { general = value }
        if let value = other.calibration { calibration = value }
        if let value = other.calibrationPlan {
            var cal = calibration ?? CalibrationInfo()
            cal.plan = value
            calibration = cal
        }
        if let value = other.calibrationMeasurement {
            var cal = calibration ?? CalibrationInfo()
            cal.measurement = value
            calibration = cal
        }
        if let value = other.calibrationOffset {
            var cal = calibration ?? CalibrationInfo()
            cal.offset = value
            calibration = cal
        }
        if let value = other.calibrationVerify {
            var cal = calibration ?? CalibrationInfo()
            cal.verify = value
            calibration = cal
        }
        if let value = other.jointIdentify { jointIdentify = value }
        if let value = other.reportPath { reportPath = value }
        if let value = other.reportMarkdown { reportMarkdown = value }
        if let value = other.demo { demo = value }
        if let value = other.demoNote { demoNote = value }
        if let value = other.status { status = value }
        if let value = other.command { command = value }
        if let value = other.task { task = value }
        if let value = other.mode { mode = value }
    }
}
