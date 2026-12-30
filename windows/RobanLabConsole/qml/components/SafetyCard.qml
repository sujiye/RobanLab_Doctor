import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    readonly property var safety: L.obj(result.safety)
    readonly property bool approved: safety.approved === true
    readonly property var violations: L.list(safety.violations)
    readonly property var motion: L.list(safety.motionActions)
    readonly property var actions: L.list(safety.actions)
    visible: result.safety !== null && result.safety !== undefined

    symbol: "shield"
    tone: approved ? "accent" : "fail"
    title: "安全审查"
    sub: approved ? "本次操作已通过执行前安全检查" : "存在需要处理的安全阻断项"
    pills: [{ text: approved ? "已通过" : "已阻断", tone: approved ? "ok" : "fail" }]
    bodySpacing: 8

    KVRow {
        Layout.fillWidth: true
        key: "执行模式"
        value: root.safety.execute === true ? "真实执行" : "计划预演"
    }

    Callout {
        visible: root.motion.length > 0
        Layout.fillWidth: true
        tone: "warn"
        text: "包含 " + root.motion.length + " 个运动动作，需逐次确认并填写现场停止方式。"
        symbol: "exclamationmark.triangle"
    }

    ColumnLayout {
        visible: root.actions.length > 0
        Layout.fillWidth: true
        spacing: 3
        SectionTitle { symbol: "lock"; text: "受影响动作" }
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
                    font.pixelSize: 12
                    font.family: "Consolas"
                    elide: Text.ElideRight
                }
                Pill { visible: actRow.modelData.forbidden === true; text: "禁止"; tone: "fail" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion === true; text: "运动"; tone: "orange" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion !== true && actRow.modelData.allowed === true; text: "允许"; tone: "ok" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion !== true && actRow.modelData.allowed !== true; text: "待授权"; tone: "warn" }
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
            return "阻断 " + root.violations.length + " 项：" + text;
        }
    }
}
