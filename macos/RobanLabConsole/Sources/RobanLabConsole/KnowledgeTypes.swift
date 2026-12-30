import Foundation

// MARK: - 四层知识库（K1 设备档案 / K2 课程实验 / K3 官方手册与源码 / K4 故障案例）

struct KnowledgeLayerInfo: Decodable, Identifiable, Equatable {
    var id: String
    var label: String?
    var shortLabel: String?
    var description: String?
}

struct KnowledgeDomainInfo: Decodable, Identifiable, Equatable {
    var id: String
    var label: String?
    var keywords: [String]?
}

struct K1RobotProfile: Decodable, Identifiable, Equatable {
    var profileId: String?
    var robotModel: String?
    var reviewStatus: String?
    var os: String?
    var rosDistro: String?
    var preferredPython: String?

    var id: String { profileId ?? robotModel ?? "unknown" }
}

struct K2Experiment: Decodable, Identifiable, Equatable {
    var id: String
    var name: String?
    var courseWeeks: [String]?
    var domain: String?
    var mode: String?
    var summary: String?
    var requiredChecks: [String]?
    var relatedPackages: [String]?
}

struct K3Document: Decodable, Identifiable, Equatable {
    var doc: String
    var title: String?
    var sourceKind: String?
    var pages: Int?
    var chunks: Int?

    var id: String { doc }
}

struct KnowledgeCatalogK1: Decodable {
    var robotProfiles: [K1RobotProfile]?
    var baselineSchemaVersion: JSONValue?
    var rosNodesCount: Int?
    var interfaceCount: Int?
}

struct KnowledgeCatalogK2: Decodable {
    var experiments: [K2Experiment]?
}

struct KnowledgeCatalogK3: Decodable {
    var documents: [K3Document]?
    var totalChunks: Int?
    var officialManualsCount: Int?
    var sourceDigestsCount: Int?
    var projectDocsCount: Int?
}

struct KnowledgeCatalogK4: Decodable {
    var casesCount: Int?
}

struct KnowledgeCatalog: Decodable {
    var layers: [KnowledgeLayerInfo]?
    var domains: [KnowledgeDomainInfo]?
    var K1: KnowledgeCatalogK1?
    var K2: KnowledgeCatalogK2?
    var K3: KnowledgeCatalogK3?
    var K4: KnowledgeCatalogK4?
}

// MARK: - 知识调用热力图

struct KBAxisRow: Decodable, Identifiable, Equatable {
    var id: String
    var label: String?
    var shortLabel: String?
    var description: String?
}

struct KBAxisCol: Decodable, Identifiable, Equatable {
    var id: String
    var label: String?
}

struct KBTopCitation: Decodable, Equatable {
    var targetId: String?
    var targetTitle: String?
    var sourceKind: String?
    var calls: Int?
    var hits: Int?
    var pages: [Int]?
}

struct KBHeatmapCell: Decodable, Equatable {
    var rowId: String
    var rowLabel: String?
    var layer: String?
    var colId: String
    var colLabel: String?
    var calls: Int?
    var hits: Int?
    var citations: Int?
    var hitRate: Double?
    var intensity: Double?
    var topCitations: [KBTopCitation]?
}

struct KBLayerSummary: Decodable, Equatable {
    var layer: String?
    var label: String?
    var shortLabel: String?
    var calls: Int?
    var hits: Int?
    var citations: Int?
    var hitRate: Double?
    var uniqueTargets: Int?
}

struct KBHeatmapTopItem: Decodable, Equatable {
    var id: String?
    var targetId: String?
    var title: String?
    var targetTitle: String?
    var displayTitle: String?
    var layer: String?
    var sourceKind: String?
    var calls: Int?
    var hits: Int?
    var hitRate: Double?
    var pages: [Int]?
    var lastUsedAt: String?
}

struct KBRecentCitation: Decodable, Equatable {
    var ts: String?
    var layer: String?
    var sourceKind: String?
    var targetId: String?
    var targetTitle: String?
    var page: Int?
    var domain: String?
    var domainLabel: String?
    var caller: String?
    var query: String?
}

struct KBHeatmapTotals: Decodable, Equatable {
    var totalCalls: Int?
    var totalHits: Int?
    var totalCitations: Int?
    var hitRate: Double?
    var activeLayers: Int?
    var uniqueTargets: Int?
    var maxCellCalls: Int?
}

struct KBHeatmapAxes: Decodable, Equatable {
    var rows: [KBAxisRow]?
    var cols: [KBAxisCol]?
}

struct KBHeatmap: Decodable {
    var ok: Bool?
    var generatedAt: String?
    var axes: KBHeatmapAxes?
    var matrix: [KBHeatmapCell]?
    var layerSummary: [KBLayerSummary]?
    var topItems: [KBHeatmapTopItem]?
    var recentCitations: [KBRecentCitation]?
    var totals: KBHeatmapTotals?

    func cell(row: String, col: String) -> KBHeatmapCell? {
        matrix?.first { $0.rowId == row && $0.colId == col }
    }
}

// MARK: - 跨层检索与条目摘要

struct KBHit: Decodable, Equatable {
    var layer: String?
    var sourceKind: String?
    var id: String?
    var doc: String?
    var title: String?
    var snippet: String?
    var score: Double?
    var page: Int?
    var domain: String?
}

struct KBSearchResult: Decodable {
    var ok: Bool?
    var query: String?
    var domain: String?
    var layers: [String: [KBHit]]?

    /// 按层展开（K1…K4），每层最多取前 4 条，再按分数降序。
    func flattened(perLayer: Int = 4) -> [KBHit] {
        var out: [KBHit] = []
        for key in ["K1", "K2", "K3", "K4"] {
            let hits = Array((layers?[key] ?? []).prefix(perLayer))
            out.append(contentsOf: hits)
        }
        return out.enumerated().sorted { lhs, rhs in
            let ls = lhs.element.score ?? 0
            let rs = rhs.element.score ?? 0
            if ls != rs { return ls > rs }
            return lhs.offset < rhs.offset
        }.map { $0.element }
    }

    var totalCount: Int {
        (layers ?? [:]).values.reduce(0) { $0 + $1.count }
    }
}

struct KBSourceItem: Decodable, Equatable, Identifiable {
    var layer: String?
    var id: String?
    var title: String?
    var snippet: String?
    var page: Int?
    var sourceKind: String?
    var isPrimary: Bool?

    var ident: String { "\(layer ?? "")|\(id ?? "")|\(title ?? "")|\(page ?? 0)" }
    var idKey: String { ident }
}

struct KBSourceDetail: Decodable, Equatable {
    var layer: String
    var query: String
    var exactId: String
    var items: [KBSourceItem]
    var relatedItems: [KBSourceItem]
    var error: String
}
