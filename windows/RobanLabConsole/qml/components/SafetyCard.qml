import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    property bool actionsExpanded: false
    readonly property var safety: L.obj(result.safety)
    readonly property bool approved: safety.approved === true
    readonly property var violations: L.list(safety.violations)
    readonly property var motion: L.list(safety.motionActions)
    readonly property var actions: L.list(safety.actions)
    readonly property var visibleActions: actionsExpanded ? actions : actions.slice(0, 8)
    visible: result.safety !== null && result.safety !== undefined

    symbol: "shield"
    tone: approved ? "accent" : "fail"
    title: "安全审查"
    sub: approved ? "本次操作已通过执行前安全检查" : "存在需要处理的安全阻断项"
    pills: [{ text: approved ? "已通过" : "已阻断", tone: approved ? "ok" : "fail" }]
    bodySpacing: 10

    KVRow {
        Layout.fillWidth: true
        key: "执行模式"
        value: root.safety.execute === true ? "真实执行" : "计划预演"
    }

    Callout {
        visible: root.motion.length > 0
        Layout.fillWidth: true
        tone: "warn"
        text: "包含 " + root.motion.length + " 个运动相关动作，执行前请完成现场环境安全确认。"
        symbol: "exclamationmark.triangle"
    }

    ColumnLayout {
        visible: root.actions.length > 0
        Layout.fillWidth: true
        spacing: 6
        SectionTitle { symbol: "lock"; text: "受影响动作" }
        Repeater {
            model: root.visibleActions
            delegate: RowLayout {
                id: actRow
                required property var modelData
                Layout.fillWidth: true
                spacing: 8
                Text {
                    Layout.fillWidth: true
                    text: actRow.modelData.action || ""
                    color: pal.text
                    font.pixelSize: 13
                    font.family: "Consolas"
                    elide: Text.ElideRight
                }
                Pill { visible: actRow.modelData.forbidden === true; text: "禁止"; tone: "fail" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion === true; text: "运动"; tone: "orange" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion !== true && actRow.modelData.allowed === true; text: "允许"; tone: "ok" }
                Pill { visible: actRow.modelData.forbidden !== true && actRow.modelData.motion !== true && actRow.modelData.allowed !== true; text: "待授权"; tone: "warn" }
            }
        }
        Btn {
            visible: root.actions.length > 8
            text: root.actionsExpanded ? "收起动作列表" : ("展开全部 " + root.actions.length + " 项动作")
            kind: "ghost"
            onClicked: root.actionsExpanded = !root.actionsExpanded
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
