import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ShadowCard {
    id: root
    property var result: ({})
    readonly property var summary: L.obj(result.summary)
    readonly property int okN: summary.ok || 0
    readonly property int warnN: summary.warn || 0
    readonly property int failN: summary.fail || 0
    readonly property int unknownN: summary.unknown || 0
    readonly property int total: okN + warnN + failN + unknownN
    readonly property string status: total === 0 ? "unknown" : (failN > 0 ? "fail" : warnN > 0 ? "warn" : unknownN > 0 ? "unknown" : "ok")
    readonly property color tc: status === "ok" ? pal.ok : status === "warn" ? pal.warn : status === "fail" ? pal.red : pal.blue
    readonly property string statusIcon: status === "ok" ? "checkmark.shield" : status === "warn" ? "exclamationmark.triangle" : status === "fail" ? "xmark.circle" : "questionmark.circle"
    implicitHeight: content.implicitHeight + 32
    radius: 10
    shadowOpacity: 0.10

    RowLayout {
        id: content
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 16
        anchors.rightMargin: 16
        anchors.topMargin: 16
        spacing: 14
        Rectangle {
            Layout.fillHeight: true
            Layout.preferredWidth: 4
            Layout.topMargin: -4
            Layout.bottomMargin: -4
            radius: 2
            color: root.tc
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 14
            RowLayout {
                Layout.fillWidth: true
                spacing: 14
                Rectangle {
                    Layout.alignment: Qt.AlignTop
                    width: 46; height: 46; radius: 10
                    color: Qt.rgba(root.tc.r, root.tc.g, root.tc.b, 0.14)
                    Icon { anchors.centerIn: parent; name: root.statusIcon; color: root.tc; size: 22 }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 4
                    Text {
                        Layout.fillWidth: true
                        text: root.total === 0 ? "暂无有效检查结果" : L.verdictText(root.summary)
                        color: pal.text
                        font.pixelSize: 20
                        font.weight: Font.Black
                        wrapMode: Text.Wrap
                    }
                    Text {
                        Layout.fillWidth: true
                        text: root.total === 0 ? "本次未采集到设备检查项，请确认机器人连接后重试。" : L.verdictSub(root.summary)
                        color: pal.muted
                        font.pixelSize: 13
                        lineHeight: 1.25
                        wrapMode: Text.Wrap
                    }
                    Flow {
                        Layout.fillWidth: true
                        Layout.topMargin: 4
                        spacing: 6
                        Pill { visible: root.result.demo === true; text: "演示"; tone: "violet"; symbol: "sparkle" }
                        Pill {
                            visible: !!(root.result.probe && root.result.probe.time)
                            text: root.result.probe && root.result.probe.time ? root.result.probe.time : ""
                            tone: "muted"
                            symbol: "clock"
                        }
                        Pill { text: "只读体检"; tone: "accent"; symbol: "lock" }
                        Pill { text: root.total + " 项检查"; tone: "muted" }
                    }
                }
            }

            // 分段进度条
            Item {
                id: segBar
                visible: root.total > 0
                Layout.fillWidth: true
                Layout.preferredHeight: 8
                Rectangle { anchors.fill: parent; radius: 4; color: pal.panelAlt }
                Row {
                    anchors.fill: parent
                    spacing: 2
                    Rectangle { visible: root.okN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.okN / root.total - 2) : 0; height: segBar.height; radius: 4; color: pal.ok }
                    Rectangle { visible: root.warnN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.warnN / root.total - 2) : 0; height: segBar.height; radius: 4; color: pal.warn }
                    Rectangle { visible: root.failN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.failN / root.total - 2) : 0; height: segBar.height; radius: 4; color: pal.red }
                    Rectangle { visible: root.unknownN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.unknownN / root.total - 2) : 0; height: segBar.height; radius: 4; color: pal.blue }
                }
            }

            GridLayout {
                Layout.fillWidth: true
                columns: root.width < 520 ? 2 : 4
                columnSpacing: 8
                rowSpacing: 8
                Repeater {
                    model: [
                        { label: "正常", value: root.okN, color: pal.ok },
                        { label: "警告", value: root.warnN, color: pal.warn },
                        { label: "故障", value: root.failN, color: pal.red },
                        { label: "未知", value: root.unknownN, color: pal.blue }
                    ]
                    delegate: Rectangle {
                        id: statCell
                        required property var modelData
                        Layout.fillWidth: true
                        Layout.preferredHeight: 58
                        radius: 8
                        color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.55)
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: 14
                            anchors.rightMargin: 14
                            spacing: 2
                            RowLayout {
                                spacing: 6
                                Rectangle { width: 6; height: 6; radius: 3; color: statCell.modelData.color }
                                Text {
                                    text: statCell.modelData.label
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                }
                            }
                            Text {
                                text: String(statCell.modelData.value)
                                color: statCell.modelData.color
                                font.pixelSize: 20
                                font.weight: Font.Bold
                                font.family: "Consolas"
                            }
                        }
                    }
                }
            }
        }
    }
}
