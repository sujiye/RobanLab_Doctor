import Foundation

// MARK: - 视觉诊断

struct SymptomInfo: Decodable {
    var description: String?
    var tags: [String]?
    var severity: String?
    var redFlags: Bool?
    var questions: [String]?
}

struct EvidenceImage: Decodable {
    var path: String?
    var label: String?
}

struct VisionObservations: Decodable {
    var scene: String?
    var robotPose: String?
    var affectedPart: String?
    var cables: String?
    var connectors: String?
    var leds: String?
    var screenText: String?
    var damage: String?
    var visibleFacts: [String]?
    var uncertainties: [String]?
}

struct VisualEvidenceInfo: Decodable {
    var images: [EvidenceImage]?
    var hasObservations: Bool?
    var ready: Bool?
    var missing: [String]?
    var visionObservations: VisionObservations?
}

struct GeneralHypothesis: Decodable, Identifiable {
    var id: String?
    var category: String?
    var cause: String?
    var statement: String?
    var confidence: String?
    var evidence: [String]?
    var nextChecks: [String]?
    var manualActions: [String]?
}

struct GeneralDiagnosisInfo: Decodable {
    var hypotheses: [GeneralHypothesis]?
    var needsUserInput: [String]?
    var recommendedWorkflow: String?
}

struct GeneralInfo: Decodable {
    var symptom: SymptomInfo?
    var visualEvidence: VisualEvidenceInfo?
    var generalDiagnosis: GeneralDiagnosisInfo?
    var reportPath: String?
    var reportMarkdown: String?
}
