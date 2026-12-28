import Foundation

// MARK: - 报告 / 标定产物

struct ReportMeta: Decodable, Identifiable {
    var id: String
    var name: String
    var title: String?
    var kind: String?
    var kindLabel: String?
    var mtime: Double?
    var size: Double?
}

struct ReportsPayload: Decodable {
    var ok: Bool?
    var reports: [ReportMeta]
}

struct ReportContent: Decodable {
    var ok: Bool?
    var id: String?
    var markdown: String?
    var mtime: Double?
    var size: Double?
}

struct CalFile: Decodable, Identifiable {
    var id: String
    var name: String
    var mtime: Double?
    var size: Double?
}

struct CalGroup: Decodable {
    var label: String?
    var files: [CalFile]?
}

struct CalibrationPayload: Decodable {
    var ok: Bool?
    var groups: [String: CalGroup]?
    var images: [CalFile]?
}

struct ArtifactContent: Decodable {
    var ok: Bool?
    var path: String?
    var text: String?
    var size: Double?
    var mtime: Double?
}
