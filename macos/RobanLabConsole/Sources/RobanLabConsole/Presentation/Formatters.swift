import Foundation

enum Fmt {
    private static let isoFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private static let isoFormatterPlain: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    static func parseISODate(_ value: String?) -> Date? {
        guard let value, !value.isEmpty else { return nil }
        return isoFormatter.date(from: value) ?? isoFormatterPlain.date(from: value)
    }

    static func clock(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: date)
    }

    static func dateString(_ ms: Double?) -> String {
        guard let ms, ms > 0 else { return "" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy/MM/dd"
        return formatter.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    static func dateTime(_ ms: Double?) -> String {
        guard let ms, ms > 0 else { return "" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy/MM/dd HH:mm"
        return formatter.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    static func dateTime(iso: String?) -> String {
        guard let date = parseISODate(iso) else { return iso ?? "" }
        return dateTime(date.timeIntervalSince1970 * 1000)
    }

    static func relative(_ ms: Double?) -> String {
        guard let ms, ms > 0 else { return "" }
        return relative(Date(timeIntervalSince1970: ms / 1000))
    }

    static func relative(_ date: Date) -> String {
        let diff = max(0, Date().timeIntervalSince(date))
        let minutes = Int(diff / 60)
        if minutes < 1 { return "刚刚" }
        if minutes < 60 { return "\(minutes) 分钟前" }
        let hours = minutes / 60
        if hours < 24 { return "\(hours) 小时前" }
        let days = hours / 24
        if days == 1 { return "昨天" }
        if days < 7 { return "\(days) 天前" }
        return dateString(date.timeIntervalSince1970 * 1000)
    }

    static func duration(_ ms: Double?) -> String {
        guard let ms, ms >= 0 else { return "" }
        if ms < 1000 { return "\(Int(ms.rounded())) ms" }
        if ms < 60000 {
            let seconds = ms / 1000
            return seconds < 10 ? String(format: "%.1f s", seconds) : String(format: "%.0f s", seconds)
        }
        let minutes = Int(ms / 60000)
        let seconds = Int((ms.truncatingRemainder(dividingBy: 60000)) / 1000)
        return "\(minutes)m \(seconds)s"
    }

    static func bytes(_ value: Double?) -> String {
        guard let value, value > 0 else { return "0 B" }
        if value < 1024 { return "\(Int(value)) B" }
        if value < 1024 * 1024 { return String(format: "%.1f KB", value / 1024) }
        return String(format: "%.1f MB", value / 1024 / 1024)
    }

    static func number(_ value: Double?, digits: Int = 0) -> String {
        guard let value, value.isFinite else { return "—" }
        return String(format: "%.\(digits)f", value)
    }

    static func signedNumber(_ value: Double?, digits: Int = 2) -> String {
        guard let value, value.isFinite else { return "—" }
        let text = String(format: "%.\(digits)f", value)
        return value > 0 ? "+\(text)" : text
    }

    static func fileName(_ path: String?) -> String {
        guard let path, !path.isEmpty else { return "" }
        return String(path.split(separator: "/").last ?? "")
    }

    static func truncate(_ text: String, _ max: Int) -> String {
        if text.count <= max { return text }
        return String(text.prefix(max - 1)) + "…"
    }
}

// MARK: - 元数据

struct CheckMeta {
    let label: String
    let symbol: String
    let tone: String

    static func of(_ status: String?) -> CheckMeta {
        switch status {
        case "ok": return CheckMeta(label: "正常", symbol: "checkmark.circle", tone: "ok")
        case "warn": return CheckMeta(label: "警告", symbol: "exclamationmark.triangle", tone: "warn")
        case "fail": return CheckMeta(label: "故障", symbol: "xmark.circle", tone: "fail")
        default: return CheckMeta(label: "未知", symbol: "questionmark.circle", tone: "unknown")
        }
    }
}

struct OutcomeMeta {
    let label: String
    let symbol: String
    let tone: String

    static func of(_ status: String?) -> OutcomeMeta {
        switch status {
        case "success": return OutcomeMeta(label: "成功", symbol: "checkmark", tone: "ok")
        case "failed": return OutcomeMeta(label: "失败", symbol: "xmark", tone: "fail")
        case "blocked": return OutcomeMeta(label: "阻止", symbol: "lock", tone: "warn")
        case "manual_required": return OutcomeMeta(label: "人工", symbol: "questionmark.circle", tone: "info")
        case "dry_run": return OutcomeMeta(label: "DRY-RUN", symbol: "eye", tone: "violet")
        case "skipped": return OutcomeMeta(label: "跳过", symbol: "minus", tone: "muted")
        default:
            let text = status ?? "未知"
            return OutcomeMeta(label: text, symbol: "questionmark.circle", tone: "muted")
        }
    }
}

enum Labels {
    static let planStatus: [String: String] = [
        "ready": "可执行",
        "manual": "人工",
        "blocked": "阻止",
        "done": "完成"
    ]

    static let source: [String: String] = [
        "kb": "知识库",
        "kb-manual": "知识库 · 人工",
        "generated": "自行尝试",
        "manual": "人工建议",
        "none": "无方案",
        "blocked": "安全阻止"
    ]

    static let severity: [String: String] = [
        "fail": "故障",
        "warn": "警告",
        "unknown": "未知",
        "ok": "正常"
    ]

    static let mode: [String: String] = [
        "probe": "只读探测",
        "selfcheck": "只读自检",
        "diagnose": "只读诊断",
        "all": "完整自检报告",
        "plan": "修复计划",
        "repair": "修复阶段（dry-run）",
        "verify": "修复与复检",
        "auto": "自动修复"
    ]

    static let modelSource: [String: String] = [
        "env": "服务端环境变量",
        "memory": "本次进程内存",
        "none": "未配置"
    ]

    static func verdictText(_ summary: SummaryInfo?) -> String {
        guard let summary else { return "尚未完成检测" }
        if (summary.fail ?? 0) > 0 { return "发现 \(summary.fail ?? 0) 项故障" }
        if (summary.warn ?? 0) > 0 { return "有 \(summary.warn ?? 0) 项需要注意" }
        if (summary.unknown ?? 0) > 0 { return "未发现明确故障" }
        return "各项检查正常"
    }

    static func verdictSub(_ summary: SummaryInfo?) -> String {
        guard let summary else { return "" }
        let total = summary.total
        if (summary.fail ?? 0) > 0 {
            return "共 \(total) 项检查，故障需要人工确认后再执行修复。"
        }
        if (summary.warn ?? 0) > 0 {
            return "共 \(total) 项检查。警告项不一定会自动修复，请结合知识库与现场观察判断。"
        }
        if (summary.unknown ?? 0) > 0 {
            return "共 \(total) 项检查。未知项通常是事件式发布或未接入的传感器，不代表故障。"
        }
        return "所有可判定检查项均正常。"
    }
}
