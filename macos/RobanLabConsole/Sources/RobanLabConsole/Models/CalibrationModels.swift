import Foundation

// MARK: - 标定

struct CalibrationPlan: Decodable {
    var jointId: Int?
    var layer: String?
    var expectedAngle: Double?
    var actualAngle: Double?
    var delta: Double?
    var sign: Int?
    var status: String?
    var layerPath: String?
    var warnings: [String]?
}

struct CalibrationMeasurement: Decodable {
    var jointId: Int?
    var layer: String?
    var expectedAngle: Double?
    var actualAngle: Double?
    var delta: Double?
    var source: String?
}

struct CalibrationOffset: Decodable {
    var jointId: Int?
    var layer: String?
    var currentOffset: Double?
    var candidateOffset: Double?
    var delta: Double?
    var sign: Int?
    var backupPath: String?
    var patchPath: String?
    var applyScriptPath: String?
    var reportPath: String?
    var warnings: [String]?
}

struct CalibrationVerifyInfo: Decodable {
    var jointId: Int?
    var layer: String?
    var currentOffset: Double?
    var expectedOffset: Double?
    var tolerance: Double?
    var matches: Bool?
}

struct CalibrationInfo: Decodable {
    var plan: CalibrationPlan?
    var measurement: CalibrationMeasurement?
    var offset: CalibrationOffset?
    var verify: CalibrationVerifyInfo?
    var reportPath: String?
    var reportMarkdown: String?
}
