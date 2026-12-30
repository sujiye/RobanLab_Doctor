import Foundation

// MARK: - 台账登记/编辑（POST /api/fleet/robot）

struct FleetRobotBody: Encodable {
    var id: String
    var host: String
    var name: String? = nil
    var user: String? = nil
    var port: Int? = nil
    var proxy: String? = nil
    var model: String? = nil
    var disabledJointIds: [Int]? = nil
    var notes: String? = nil
    var createOnly: Bool? = nil
}

struct FleetSaveResponse: Decodable {
    var ok: Bool? = nil
    var robot: FleetRobot? = nil
    var fleet: FleetPayload? = nil
}

struct FleetDeleteResponse: Decodable {
    var ok: Bool? = nil
    var removedId: String? = nil
    var fleet: FleetPayload? = nil
}

struct FleetExportMDResponse: Decodable {
    var ok: Bool? = nil
    var format: String? = nil
    var markdown: String? = nil
}

// MARK: - 多机只读对比与受控复检（/api/fleet/compare、/api/fleet/compare/repair）

struct FleetCompareBody: Encodable {
    var robotIds: [String]
    var password: String? = nil
}

struct FleetCompareRobot: Decodable, Equatable, Identifiable {
    var id: String
    var online: Bool? = nil
    var model: String? = nil
}

struct FleetCompareRow: Decodable, Equatable, Identifiable {
    var id: String
    var values: [String]? = nil
    var affected: [String]? = nil
    var verdict: String? = nil

    /// 非全部 ok 的行（Web 只渲染 interesting rows）。
    var isInteresting: Bool {
        guard let verdict else {
            return (values ?? []).contains { $0 != "ok" }
        }
        return verdict != "ok"
    }
}

struct FleetCompareCandidate: Decodable, Equatable {
    var robotId: String? = nil
    var action: String? = nil
    var differences: [JSONValue]? = nil

    var differenceTexts: [String] {
        (differences ?? []).map { item -> String in
            if case .string(let text) = item { return text }
            return item.compactValue
        }
    }
}

struct FleetCompareResult: Decodable, Equatable {
    var ok: Bool? = nil
    var comparisonId: String? = nil
    var robots: [FleetCompareRobot]? = nil
    var matrix: [FleetCompareRow]? = nil
    var reason: String? = nil
    var candidate: FleetCompareCandidate? = nil
    var planId: String? = nil
    var expires: Double? = nil
    var reportPath: String? = nil
    var reportWarning: String? = nil

    var interestingRows: [FleetCompareRow] {
        (matrix ?? []).filter(\.isInteresting)
    }
}

struct FleetRepairBody: Encodable {
    var planId: String
    var robotId: String
    var action: String
    var confirm: Bool
    var password: String? = nil
}

struct FleetRepairTarget: Decodable, Equatable, Identifiable {
    var id: String
    var status: String? = nil
}

struct FleetRepairOutcome: Decodable, Equatable {
    var ok: Bool? = nil
    var robotId: String? = nil
    var action: String? = nil
    var status: String? = nil
    var verified: Bool? = nil
    var recorded: Bool? = nil
    var comparisonId: String? = nil
    var targets: [FleetRepairTarget]? = nil
    var reportPath: String? = nil
    var reportWarning: String? = nil
}

// MARK: - 批量体检（POST /api/fleet/selfcheck、GET /api/fleet/batch/<id>）

struct FleetSelfcheckBody: Encodable {
    var robotIds: [String]? = nil
    var concurrency: Int? = nil
    var password: String? = nil
    var preserveRobotIdentity: Bool? = nil
}

struct FleetBatchItem: Decodable, Equatable, Identifiable {
    var id: String
    var name: String? = nil
    var host: String? = nil
    var status: String? = nil
    var summary: JSONValue? = nil
    var reportPath: String? = nil
    var error: String? = nil

    var statusLabel: String { FleetLabels.batchItemStatus(status) }
    var statusTone: String { FleetLabels.batchItemTone(status) }

    var summaryText: String {
        guard let summary else { return "" }
        if case .string(let text) = summary { return text }
        if case .object(let dict) = summary {
            let order = ["ok", "warn", "fail", "unknown"]
            let parts = order.compactMap { key -> String? in
                guard let value = dict[key] else { return nil }
                let label: String
                switch key {
                case "ok": label = "正常"
                case "warn": label = "注意"
                case "fail": label = "异常"
                default: label = "未知"
                }
                return "\(label) \(value.compactValue)"
            }
            return parts.joined(separator: " · ")
        }
        return summary.compactValue
    }
}

struct FleetBatch: Decodable, Equatable, Identifiable {
    var id: String
    var status: String? = nil
    var startedAt: String? = nil
    var finishedAt: String? = nil
    var concurrency: Int? = nil
    var total: Int? = nil
    var completed: Int? = nil
    var items: [FleetBatchItem]? = nil

    var isRunning: Bool { status == "running" || (status == nil && finishedAt == nil) }
    var allItems: [FleetBatchItem] { items ?? [] }
    var failedItems: [FleetBatchItem] {
        allItems.filter { ["fail", "error", "unreachable"].contains($0.status ?? "") }
    }
    var progressText: String {
        let done = completed ?? allItems.filter { !["pending", "running"].contains($0.status ?? "") }.count
        return "\(done)/\(total ?? allItems.count)"
    }
}

struct FleetBatchStartResponse: Decodable {
    var ok: Bool? = nil
    var batchId: String? = nil
    var batch: FleetBatch? = nil
}

struct FleetBatchStatusResponse: Decodable {
    var ok: Bool? = nil
    var batch: FleetBatch? = nil
}

// MARK: - 验收报告（/api/fleet/report）

struct FleetReportBody: Encodable {
    var robotId: String
    var inspectionId: String? = nil
    var supportMode: String? = nil
}

struct FleetReport: Decodable, Equatable {
    var ok: Bool? = nil
    var robotId: String? = nil
    var host: String? = nil
    var overallStatus: String? = nil
    var recommendation: String? = nil
    var reportPath: String? = nil
    var motionSummary: JSONValue? = nil
    var markdown: String? = nil

    var motionSummaryText: String {
        guard let motionSummary else { return "" }
        if case .string(let text) = motionSummary { return text }
        return motionSummary.compactValue
    }
}

// MARK: - 公钥安装（POST /api/ssh/bootstrap）

struct FleetBootstrapBody: Encodable {
    var host: String
    var user: String
    var port: Int
    var robotId: String? = nil
    var proxy: String? = nil
    var password: String? = nil
}

struct FleetBootstrapResponse: Decodable, Equatable {
    var ok: Bool? = nil
    var alreadyInstalled: Bool? = nil
    var message: String? = nil
    var host: String? = nil
    var user: String? = nil
    var port: Int? = nil
    var robotId: String? = nil
}

// MARK: - 文案与状态映射

enum FleetLabels {
    static func batchItemStatus(_ status: String?) -> String {
        switch status {
        case "pending": return "排队中"
        case "running": return "检查中"
        case "ok": return "通过"
        case "warn": return "注意"
        case "fail": return "异常"
        case "unreachable": return "不可达"
        case "error": return "执行失败"
        case "skipped_changed": return "跳过（主机指纹已变）"
        case "skipped_busy": return "跳过（正在运动测试）"
        case let value?: return value
        default: return "未知"
        }
    }

    static func batchItemTone(_ status: String?) -> String {
        switch status {
        case "ok": return "ok"
        case "warn", "skipped_busy", "skipped_changed": return "warn"
        case "fail", "unreachable", "error": return "fail"
        default: return "muted"
        }
    }

    static func batchStatus(_ status: String?) -> String {
        switch status {
        case "running": return "体检进行中"
        case "completed": return "体检已完成"
        case "failed": return "体检失败"
        case let value?: return value
        default: return "等待中"
        }
    }

    static func selfcheckStatus(_ status: String?) -> String {
        switch status {
        case "ok", "pass": return "通过"
        case "warn": return "注意"
        case "fail": return "异常"
        case "unreachable": return "不可达"
        case "unknown": return "未知"
        case "running": return "检查中"
        case let value?: return value
        default: return "未自检"
        }
    }

    static func statusTone(_ status: String?) -> String {
        switch status {
        case "ok", "pass", "healthy": return "ok"
        case "warn", "注意": return "warn"
        case "fail", "error", "unreachable": return "fail"
        default: return "muted"
        }
    }

    static func compareVerdict(_ verdict: String?) -> String {
        switch verdict {
        case "ok": return "一致"
        case "isolated": return "单机差异"
        case "common": return "多机共性"
        case "unknown": return "无法判定"
        case let value?: return value
        default: return "未知"
        }
    }

    static func compareVerdictTone(_ verdict: String?) -> String {
        switch verdict {
        case "ok": return "ok"
        case "isolated": return "warn"
        case "common": return "fail"
        default: return "muted"
        }
    }

    static func cellLabel(_ value: String) -> String {
        switch value {
        case "ok": return "正常"
        case "fail", "error": return "异常"
        case "warn": return "注意"
        case "offline": return "离线"
        case "unknown": return "未知"
        default: return value
        }
    }

    static func cellTone(_ value: String) -> String {
        switch value {
        case "ok": return "ok"
        case "warn": return "warn"
        case "fail", "error", "offline": return "fail"
        default: return "muted"
        }
    }

    static func repairTargetStatus(_ status: String?) -> String {
        switch status {
        case "ok", "passed", "verified": return "正常"
        case "warn": return "注意"
        case "fail", "failed": return "异常"
        default: return status ?? "未知"
        }
    }

    static func reportStatusTone(_ status: String?) -> String {
        guard let status else { return "muted" }
        if status.contains("通过") || status.contains("正常") || status.lowercased() == "ok" || status.lowercased() == "healthy" { return "ok" }
        if status.contains("注意") || status.contains("进行中") || status.contains("待") || status.lowercased() == "warn" { return "warn" }
        if status.contains("异常") || status.contains("失败") || status.contains("不可达") || status.lowercased() == "fail" { return "fail" }
        return "accent"
    }

    static func overallStatusText(_ robot: FleetRobot) -> String {
        if let selfcheck = robot.effectiveSelfcheck {
            if selfcheck.staleForCurrentHost == true { return "主机已变更" }
            if let status = selfcheck.status, !status.isEmpty { return selfcheckStatus(status) }
        }
        if let motion = robot.lastMotion, let label = motion.verdictLabel, !label.isEmpty { return label }
        return "未体检"
    }

    static func overallStatusTone(_ robot: FleetRobot) -> String {
        if let selfcheck = robot.effectiveSelfcheck {
            if selfcheck.staleForCurrentHost == true { return "warn" }
            if let status = selfcheck.status { return statusTone(status) }
        }
        if let motion = robot.lastMotion {
            return MotionTestOptions.verdictTone(motion.verdict)
        }
        return "muted"
    }

    static func robotSubtitle(_ robot: FleetRobot) -> String {
        let host = robot.host ?? "未配置地址"
        let user = robot.user ?? "lemon"
        let port = robot.port ?? 22
        return "\(user)@\(host):\(port)"
    }
}

// MARK: - 页面状态

struct FleetState {
    var summary: FleetSummary?
    var loading = false
    var loaded = false
    var error: String?
    var message: String?
    var password = ""

    // 登记新机器人
    var registerId = ""
    var registerHost = ""
    var registerName = ""
    var registerModel = ""
    var registerJointIds: Set<Int> = []
    var registering = false
    var registerError: String?

    // 选择与对比
    var selected: Set<String> = []
    var comparing = false
    var compareError: String?
    var compareResult: FleetCompareResult?
    var compareReportPath: String?
    var repairApproved = false
    var repairing = false
    var repairError: String?
    var repairOutcome: FleetRepairOutcome?

    // 编辑
    var editingId: String?
    var editHost = ""
    var editName = ""
    var editModel = ""
    var editUser = ""
    var editPort = ""
    var editProxy = ""
    var editNotes = ""
    var editJointIds: Set<Int> = []
    var savingEdit = false
    var editError: String?

    // 删除确认
    var pendingDeleteId: String?
    var pendingDeleteName = ""
    var deleting = false
    var deleteError: String?

    // 批量体检
    var batch: FleetBatch?
    var batchStarting = false
    var batchError: String?
    var batchPolling = false
    var batchGeneration = 0
    var batchConcurrency = ""

    // 公钥安装
    var bootstrapOpen = false
    var bootstrapRobotId = ""
    var bootstrapHost = ""
    var bootstrapUser = "lemon"
    var bootstrapPort = "22"
    var bootstrapProxy = ""
    var bootstrapRunning = false
    var bootstrapError: String?
    var bootstrapResult: FleetBootstrapResponse?
    var bootstrapPassword = ""

    // 验收报告
    var report: FleetReport?
    var reportRobotId: String?
    var reportLoading = false
    var reportGenerating = false
    var reportGeneratingRobotId: String?
    var reportError: String?

    // 导出
    var exporting = false
    var exportError: String?

    var selectedRobots: [String] { selected.sorted() }
}
