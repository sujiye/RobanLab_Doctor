import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    readonly property var safety: L.obj(result.safety)
    readonly property bool approved: safety.approved === true
    readonly property var rules: L.obj(safety.rules)
    readonly property var violations: L.list(safety.violations)
    readonly property var motion: L.list(safety.motionActions)
    readonly property var actions: L.list(safety.actions)
    visible: result.safety !== null && result.safety !== undefined

    symbol: "shield"
    tone: approved ? "accent" : "fail"
    title: "安全审查"
    sub: "每次运行前由代码重新读取 ATTENTION"
    pills: [{ text: approved ? "APPROVED" : "BLOCKED", tone: approved ? "ok" : "fail" }]
    bodySpacing: 8

    ColumnLayout {
        Layout.fillWidth: true
        spacing: 4
        KVRow { Layout.fillWidth: true; key: "规则文件"; value: root.shortPath(root.rules.path); mono: true }
        KVRow {
            Layout.fillWidth: true
            key: "SHA-256"
            mono: true
            value: {
                var s = String(root.rules.sha256 || "");
                return s.length > 0 ? s.slice(0, 24) + "…" : "";
            }
        }
        KVRow { Layout.fillWidth: true; key: "读取时间"; value: root.rules.loadedAt ? fmt.dateTimeIso(root.rules.loadedAt) : "—" }
        KVRow { Layout.fillWidth: true; key: "执行模式"; value: root.safety.execute === true ? "真实执行" : "计划 / dry-run" }
    }

    Callout {
        visible: root.motion.length > 0
        Layout.fillWidth: true
        tone: "warn"
        text: "包含 " + root.motion.length + " 个运动动作。必须逐次批准并给出立即停止方式。"
        symbol: "exclamationmark.triangle"
    }

    ColumnLayout {
        visible: root.actions.length > 0
        Layout.fillWidth: true
        spacing: 3
        SectionTitle { symbol: "lock"; text: "动作分类" }
        Repeater {
            model: root.actions.slice(0, 8)
            delegate: RowLayout {
                id: actRow
                required property var modelData
                Layout.fillWidth: true
                spacing: 6
                Text {
                    Layout.fillWidth: true
                    text: actRow.modelData.action || ""
                    color: pal.text
                    font.pixelSize: 10
                    font.family: "Consolas"
                    elide: Text.ElideRight
                }
                Pill { visible: actRow.modelData.forbidden === true; text: "禁止"; tone: "fail" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion === true; text: "运动"; tone: "orange" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion !== true && actRow.modelData.allowed === true; text: "允许"; tone: "ok" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion !== true && actRow.modelData.allowed !== true; text: "未授权"; tone: "warn" }
            }
        }
    }

    Callout {
        visible: root.violations.length > 0
        Layout.fillWidth: true
        tone: "fail"
        symbol: "xmark.circle"
        text: {
            var text = root.violations.map(function (v) { return (v.action || "动作") + "：" + (v.reason || ""); }).join("；");
            return "违规 " + root.violations.length + " 项：" + text;
        }
    }

    function shortPath(path) {
        var parts = String(path || "ATTENTION/ATTENTION.md").split("/");
        return parts.slice(-2).join("/");
    }
}
