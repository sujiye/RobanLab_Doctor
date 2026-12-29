import Foundation

struct Intent {
    enum Kind: String {
        case empty
        case command
        case workflow
        case approval
        case navigate
        case connect
        case demo
        case model
        case cancel
        case chat
        case unknown
    }

    var kind: Kind
    var mode: String?
    var page: String?
    var tab: String?
    var requiresRobot: Bool
    var origin: String?

    init(kind: Kind, mode: String? = nil, page: String? = nil, tab: String? = nil,
         requiresRobot: Bool = false, origin: String? = nil) {
        self.kind = kind
        self.mode = mode
        self.page = page
        self.tab = tab
        self.requiresRobot = requiresRobot
        self.origin = origin
    }
}

struct QuickAction: Identifiable {
    let id: String
    let label: String
    let detail: String
    let symbol: String
    let slash: String
    let intent: Intent
}

struct SlashCommand: Identifiable {
    let name: String
    let detail: String
    let symbol: String
    let run: String

    var id: String { name }
}

enum Intents {
    static let quickActions: [QuickAction] = [
        QuickAction(id: "selfcheck", label: "只读自检", detail: "关节 · BodyHub · 相机 · 电源",
                    symbol: "stethoscope", slash: "/selfcheck",
                    intent: Intent(kind: .workflow, mode: "selfcheck", requiresRobot: true)),
        QuickAction(id: "plan", label: "修复计划", detail: "故障分组 + 知识库检索",
                    symbol: "book", slash: "/plan",
                    intent: Intent(kind: .workflow, mode: "plan", requiresRobot: true)),
        QuickAction(id: "auto", label: "自动修复", detail: "完整 dry-run，不接触机器人",
                    symbol: "checkmark.shield", slash: "/auto",
                    intent: Intent(kind: .workflow, mode: "auto", requiresRobot: true)),
        QuickAction(id: "calibrate", label: "零位标定", detail: "人工测量，生成候选补丁",
                    symbol: "slider.horizontal.3", slash: "/calibrate",
                    intent: Intent(kind: .navigate, page: "calibration", tab: "calibrate")),
        QuickAction(id: "diagnosis", label: "视觉诊断", detail: "描述 + 图片 + 只读证据",
                    symbol: "camera", slash: "/diagnose",
                    intent: Intent(kind: .navigate, page: "diagnosis"))
    ]

    static let slashCommands: [SlashCommand] = [
        SlashCommand(name: "selfcheck", detail: "只读自检与归因", symbol: "stethoscope", run: "selfcheck"),
        SlashCommand(name: "plan", detail: "故障分组 + 知识库修复计划", symbol: "book", run: "plan"),
        SlashCommand(name: "auto", detail: "完整流程 dry-run，不动机器人", symbol: "checkmark.shield", run: "auto"),
        SlashCommand(name: "repair", detail: "请求执行修复（需要二次确认）", symbol: "bolt", run: "approval"),
        SlashCommand(name: "calibrate", detail: "零位标定（人工在环）", symbol: "slider.horizontal.3", run: "calibrate"),
        SlashCommand(name: "identify", detail: "手动转动识别关节 ID", symbol: "cpu", run: "identify"),
        SlashCommand(name: "diagnose", detail: "视觉 + 自然语言泛用诊断", symbol: "camera", run: "diagnosis"),
        SlashCommand(name: "report", detail: "打开历史报告", symbol: "doc.text", run: "reports"),
        SlashCommand(name: "kb", detail: "浏览知识库经验", symbol: "book", run: "kb"),
        SlashCommand(name: "safety", detail: "查看 ATTENTION 安全规则", symbol: "shield", run: "safety"),
        SlashCommand(name: "connect", detail: "登记机器人地址", symbol: "wifi", run: "connect"),
        SlashCommand(name: "demo", detail: "用合成证据运行一次演示", symbol: "sparkle", run: "demo"),
        SlashCommand(name: "model", detail: "模型与 API Key 设置", symbol: "slider.horizontal.3", run: "model")
    ]

    static func matches(_ query: String) -> [SlashCommand] {
        var text = query
        if text.hasPrefix("/") { text.removeFirst() }
        let lowered = text.lowercased()
        if lowered.isEmpty { return slashCommands }
        return slashCommands.filter { $0.name.hasPrefix(lowered) || $0.detail.contains(text) }
    }

    static func command(named name: String) -> SlashCommand? {
        var text = name
        if text.hasPrefix("/") { text.removeFirst() }
        return slashCommands.first { $0.name == text }
    }

    static func infer(_ raw: String) -> Intent {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return Intent(kind: .empty) }
        if text == "/" { return Intent(kind: .command) }

        if text.hasPrefix("/") {
            let first = String(text.dropFirst().split(separator: " ").first ?? "").lowercased()
            switch first {
            case "selfcheck", "plan", "auto", "probe":
                return Intent(kind: .workflow, mode: first, requiresRobot: true, origin: "slash")
            case "repair", "apply":
                return Intent(kind: .approval, requiresRobot: true, origin: "slash")
            case "calibrate":
                return Intent(kind: .navigate, page: "calibration", tab: "calibrate", origin: "slash")
            case "identify":
                return Intent(kind: .navigate, page: "calibration", tab: "identify", origin: "slash")
            case "diagnose", "visual":
                return Intent(kind: .navigate, page: "diagnosis", origin: "slash")
            case "report", "reports":
                return Intent(kind: .navigate, page: "reports", origin: "slash")
            case "kb":
                return Intent(kind: .navigate, page: "kb", origin: "slash")
            case "safety":
                return Intent(kind: .navigate, page: "safety", origin: "slash")
            case "connect":
                return Intent(kind: .connect, origin: "slash")
            case "demo":
                return Intent(kind: .demo, origin: "slash")
            case "model":
                return Intent(kind: .model, origin: "slash")
            default:
                return Intent(kind: .unknown, origin: "slash")
            }
        }

        if matchesRegex(text, "取消|停止运行|停止任务|停一下") { return Intent(kind: .cancel) }
        if matchesRegex(text, "模型设置|接入模型|API\\s*Key|apiKey", caseInsensitive: true) { return Intent(kind: .model) }
        if matchesRegex(text, "演示|demo", caseInsensitive: true) { return Intent(kind: .demo) }
        if matchesRegex(text, "视觉|看图|图片|照片|摄像头|画面|拍一张") {
            return Intent(kind: .navigate, page: "diagnosis")
        }
        if matchesRegex(text, "关节.*识别|识别.*关节|不知道.*(id|编号)|哪个关节", caseInsensitive: true) {
            return Intent(kind: .navigate, page: "calibration", tab: "identify")
        }
        if matchesRegex(text, "标定|零点|零位|offset", caseInsensitive: true) {
            return Intent(kind: .navigate, page: "calibration", tab: "calibrate")
        }
        if matchesRegex(text, "确认执行|真正修复|开始修复|执行修复|真修|帮我修|修复一下|apply", caseInsensitive: true) {
            return Intent(kind: .approval, requiresRobot: true)
        }
        if matchesRegex(text, "修复|自动修复|repair", caseInsensitive: true) {
            return Intent(kind: .workflow, mode: "auto", requiresRobot: true)
        }
        if matchesRegex(text, "计划|plan|知识库.*(修|方案)", caseInsensitive: true) {
            return Intent(kind: .workflow, mode: "plan", requiresRobot: true)
        }
        if matchesRegex(text, "自检|检查|体检|状态|健康|诊断") {
            return Intent(kind: .workflow, mode: "selfcheck", requiresRobot: true)
        }
        if matchesRegex(text, "报告|历史记录|上次") { return Intent(kind: .navigate, page: "reports") }
        if matchesRegex(text, "知识库|案例|经验|kb", caseInsensitive: true) { return Intent(kind: .navigate, page: "kb") }
        if matchesRegex(text, "安全|规则|attention", caseInsensitive: true) { return Intent(kind: .navigate, page: "safety") }
        if matchesRegex(text, "连接|ip|地址|机器人地址", caseInsensitive: true) { return Intent(kind: .connect) }
        if matchesRegex(text, "^(你好|hi|hello|嗨|在吗)[!！。\\s]*$", caseInsensitive: true) { return Intent(kind: .chat) }
        return Intent(kind: .unknown)
    }

    static func label(_ intent: Intent) -> String {
        switch intent.kind {
        case .empty: return "安全优先"
        case .command: return "命令"
        case .model: return "模型设置"
        case .workflow:
            switch intent.mode {
            case "selfcheck": return "只读"
            case "probe": return "只读 · 探测"
            case "plan": return "只读 · 计划"
            case "auto": return "修复 · dry-run"
            default: return "只读"
            }
        case .approval: return "修复 · 需确认"
        case .navigate:
            switch intent.page {
            case "calibration": return "人工在环"
            case "diagnosis": return "多证据诊断"
            case "kb": return "知识库"
            case "reports": return "报告"
            case "safety": return "安全规则"
            default: return "页面"
            }
        case .demo: return "演示"
        case .connect: return "连接"
        case .cancel: return "取消"
        case .chat: return "对话"
        case .unknown: return "未识别"
        }
    }

    private static func matchesRegex(_ text: String, _ pattern: String, caseInsensitive: Bool = false) -> Bool {
        let options: String.CompareOptions = caseInsensitive ? [.regularExpression, .caseInsensitive] : [.regularExpression]
        return text.range(of: pattern, options: options) != nil
    }
}
