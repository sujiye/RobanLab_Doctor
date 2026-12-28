import Foundation

// MARK: - 聊天（模型）

struct ChatMessageIn: Encodable {
    var role: String
    var content: String
}

struct ChatRequestBody: Encodable {
    var sessionId: String?
    var messages: [ChatMessageIn]
    var context: [String: JSONValue]
}

struct ChatEvent: Decodable {
    var type: String
    var text: String?
    var model: String?
    var provider: String?
    var name: String?
    var label: String?
    var ok: Bool?
    var summary: String?
    var message: String?
    var code: String?
    var action: String?
    var button: String?
    var safe: Bool?
    var reason: String?
    var params: JSONValue?
    var stopReason: String?
    var usage: JSONValue?
    var durationMs: Double?
}
