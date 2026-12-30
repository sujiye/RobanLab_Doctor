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
            text: "如需读取实时 22 个关节角，可点击右侧按钮确认刷新一次实时关节读数。"
            color: pal.muted
            font.pixelSize: 12
            lineHeight: 1.18
            wrapMode: Text.Wrap
        }
        Btn {
            text: "刷新实时关节角"
            kind: "amber"
            small: true
            onClicked: app.request_control("baseline", null)
        }
    }

    Text {
        Layout.fillWidth: true
        text: "以上步骤为只读运行状态采样；涉及关节控制读或运动测试的项目需单独确认后执行。"
        color: pal.faint
        font.pixelSize: 12
        lineHeight: 1.18
        wrapMode: Text.Wrap
    }
}
