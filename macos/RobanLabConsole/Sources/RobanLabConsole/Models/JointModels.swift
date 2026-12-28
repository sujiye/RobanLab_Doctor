import Foundation

// MARK: - 关节识别

struct JointCandidate: Decodable, Identifiable {
    var jointId: Int
    var delta: Double?

    var id: Int { jointId }
}

struct JointIdentifyInfo: Decodable {
    var phase: String?
    var status: String?
    var jointId: Int?
    var zeroAngle: Double?
    var candidates: [JointCandidate]?
    var values: [Double]?
    var message: String?
}
