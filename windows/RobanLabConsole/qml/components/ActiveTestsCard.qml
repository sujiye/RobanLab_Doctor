import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var activeTests: null
    readonly property var steps: activeTests ? L.list(activeTests.steps) : []
    visible: activeTests !== null && steps.length > 0

    symbol: "stethoscope"
    tone: "orange"
    title: "现场实测"
    sub: "按描述自动发出的只读指令 · " + steps.length + " 项"
         + (activeTests && activeTests.time ? (" · " + activeTests.time) : "")
    pills: [{ text: "只读指令", tone: "accent", symbol: "lock" }]
    bodySpacing: 8

    readonly property bool jointRelated: {
        var ts = activeTests ? L.list(activeTests.tests) : [];
        return ts.indexOf("joints") >= 0 || ts.indexOf("servo_scan") >= 0;
    }

    function statusIcon(s) {
        if (s === "ok") return "checkmark.circle";
        if (s === "warn") return "exclamationmark.triangle";
        if (s === "fail") return "xmark.circle";
        return "questionmark.circle";
    }

    Repeater {
        model: root.steps
        delegate: RowLayout {
            id: stepRow
            required property var modelData
            Layout.fillWidth: true
            spacing: 7
            Icon {
                Layout.alignment: Qt.AlignTop
                Layout.topMargin: 1
                name: root.statusIcon(stepRow.modelData.status)
                color: root.toneColor(stepRow.modelData.status === "ok" ? "ok"
                    : stepRow.modelData.status === "warn" ? "warn"
                    : stepRow.modelData.status === "fail" ? "fail" : "muted")
                size: 10
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Text {
                        Layout.fillWidth: true
                        text: stepRow.modelData.title || ""
                        color: pal.text
                        font.pixelSize: 13
                        font.weight: Font.Medium
                        wrapMode: Text.Wrap
                    }
                    Pill {
                        text: L.severityText(stepRow.modelData.status || "unknown")
                        tone: stepRow.modelData.status || "muted"
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: stepRow.modelData.detail || ""
                    color: pal.muted
                    font.pixelSize: 13
                    lineHeight: 1.18
                    wrapMode: Text.Wrap
                }
                Text {
                    visible: (stepRow.modelData.command || "").length > 0
                    Layout.fillWidth: true
                    text: stepRow.modelData.command || ""
                    color: pal.faint
                    font.pixelSize: 11
                    font.family: "Consolas"
                    wrapMode: Text.Wrap
                }
            }
        }
    }

    RowLayout {
        visible: root.jointRelated
        Layout.fillWidth: true
        spacing: 8
        Text {
            Layout.fillWidth: true
            text: "还可以批准一次「控制读」实测：只执行 StateJump setStatus → reset 刷新缓存并读取 22 个关节角（不运动、不改扭矩；每次单独批准）。"
            color: pal.muted
            font.pixelSize: 12
            lineHeight: 1.18
            wrapMode: Text.Wrap
        }
        Btn {
            text: "批准控制读 · 实测关节角"
            kind: "amber"
            small: true
            onClicked: app.request_control("baseline", null)
        }
    }

    Text {
        Layout.fillWidth: true
        text: "以上自动步骤均为只读查询指令：不运动、不改扭矩、不调用 StateJump、不重启节点、不写机器人文件。需要运动或控制读的测试仍按 ATTENTION 逐次批准，不会自动绕过。"
        color: pal.faint
        font.pixelSize: 12
        lineHeight: 1.18
        wrapMode: Text.Wrap
    }
}
