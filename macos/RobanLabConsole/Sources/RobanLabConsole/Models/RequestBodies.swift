import Foundation

// MARK: - 请求体

struct ApprovalBody: Encodable {
    var checked: Bool?
    var confirmRepair: Bool?
    var motionAck: Bool?
    var motionApproved: Bool?
    var stopPlan: String?
    var controlApproved: Bool?
}

struct RunParams: Encodable {
    var jointId: Int?
    var layer: String?
    var expectedAngle: Double?
    var actualAngle: Double?
    var expectedOffset: Double?
    var capture: String?
    var sign: Int?
    var note: String?
    var phase: String?
    var expectedZero: Double?
    var description: String?
    var part: String?
    var since: String?
    var recent: String?
    var error: String?
    var images: [String]?
    var captures: [String]?
    var observations: String?
}

struct RunSettings: Encodable {
    var concurrency: Int?
}

struct RunBody: Encodable {
    var sessionId: String
    var action: String
    var mode: String?
    var params: RunParams?
    var approval: ApprovalBody?
    var scenario: String?
    var settings: RunSettings?
}

struct ConnectBody: Encodable {
    var sessionId: String
    var host: String
    var user: String?
    var port: Int?
    var proxy: String?
}

struct DisconnectBody: Encodable {
    var sessionId: String
}

struct CreateSessionBody: Encodable {
    var title: String?
}

struct UploadBody: Encodable {
    var name: String?
    var mime: String
    var data: String
}

struct ObservationsBody: Encodable {
    var observations: [String: JSONValue]
}

struct ModelConfigBody: Encodable {
    var baseUrl: String?
    var model: String?
    var apiKey: String?
}

struct SettingsBody: Encodable {}
