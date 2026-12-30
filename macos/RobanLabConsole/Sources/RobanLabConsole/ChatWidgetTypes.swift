import Foundation

// MARK: - 会话内联活动窗口（/api/chat 的 widget SSE 事件）

/// 活动窗口里可点击的快捷选项（choices 窗口）。
struct ChatWidgetOption: Decodable, Equatable, Identifiable {
    var label: String
    var value: String? = nil

    var id: String { "\(label)|\(value ?? "")" }

    /// 点击后发给模型的文本：优先 value，其次 label。
    var sendText: String {
        let v = (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !v.isEmpty { return v }
        return label.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// 服务端 `render_widget` 工具生成的交互窗口描述。
/// 只携带轻量参数；具体目录/台账数据由客户端实时读取本地服务，避免把 IP 等明细塞进模型上下文。
struct ChatWidget: Decodable, Equatable, Identifiable {
    var id: String
    var kind: String
    var title: String? = nil
    var question: String? = nil
    var options: [ChatWidgetOption]? = nil
    var testId: String? = nil
    var disabledJointIds: [Int]? = nil
    var supportMode: String? = nil
    var faultText: String? = nil
    var robotId: String? = nil
    var note: String? = nil

    var isSupported: Bool {
        kind == "choices" || kind == "motion_panel" || kind == "fleet_panel"
    }

    var kindLabel: String {
        switch kind {
        case "choices": return "快捷回复选项"
        case "motion_panel": return "运动测试规划窗口"
        case "fleet_panel": return "实验室台账窗口"
        default: return "活动窗口"
        }
    }

    var symbol: String {
        switch kind {
        case "choices": return "text.bubble"
        case "motion_panel": return "figure.run"
        case "fleet_panel": return "server.rack"
        default: return "rectangle.on.rectangle"
        }
    }

    var displayTitle: String {
        let trimmed = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        switch kind {
        case "choices": return "需要你选择"
        case "motion_panel": return "运动测试规划"
        case "fleet_panel": return "实验室台账"
        default: return "活动窗口"
        }
    }

    var normalizedJoints: [Int] {
        MotionTestOptions.normalizeJoints(disabledJointIds ?? [])
    }

    var normalizedSupportMode: String {
        let mode = (supportMode ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return ["standing", "suspended", "ground_then_suspended"].contains(mode) ? mode : "ground_then_suspended"
    }

    /// 非空且可发送的选项（choices 窗口）。
    var validOptions: [ChatWidgetOption] {
        (options ?? []).filter { !$0.sendText.isEmpty }
    }

    var trimmedFaultText: String {
        (faultText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

enum ChatWidgetLabels {
    static func supportMode(_ key: String) -> String {
        MotionTestOptions.supportLabel(key)
    }
}
