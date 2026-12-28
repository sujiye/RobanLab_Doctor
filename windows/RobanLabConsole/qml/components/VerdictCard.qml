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
    readonly property string status: failN > 0 ? "fail" : warnN > 0 ? "warn" : unknownN > 0 ? "unknown" : "ok"
    readonly property color tc: status === "ok" ? pal.ok : status === "warn" ? pal.warn : status === "fail" ? pal.red : pal.blue
    readonly property string statusIcon: status === "ok" ? "checkmark.shield" : status === "warn" ? "exclamationmark.triangle" : status === "fail" ? "xmark.circle" : "questionmark.circle"
    implicitHeight: content.implicitHeight + 28
    radius: 10
    shadowOpacity: 0.10

    RowLayout {
        id: content
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 14
        anchors.rightMargin: 14
        anchors.topMargin: 14
        spacing: 12
        Rectangle {
            Layout.fillHeight: true
            Layout.preferredWidth: 3
            Layout.topMargin: -4
            Layout.bottomMargin: -4
            radius: 1.5
            color: root.tc
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 12
            RowLayout {
                Layout.fillWidth: true
                spacing: 12
                Rectangle {
                    Layout.alignment: Qt.AlignTop
                    width: 44; height: 44; radius: 10
                    color: Qt.rgba(root.tc.r, root.tc.g, root.tc.b, 0.14)
                    Icon { anchors.centerIn: parent; name: root.statusIcon; color: root.tc; size: 20 }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 4
                    Text {
                        Layout.fillWidth: true
                        text: L.verdictText(root.summary)
                        color: pal.text
                        font.pixelSize: 21
                        font.weight: Font.Black
                        wrapMode: Text.Wrap
                    }
                    Text {
                        Layout.fillWidth: true
                        text: L.verdictSub(root.summary)
                        color: pal.muted
                        font.pixelSize: 13
                        lineHeight: 1.18
                        wrapMode: Text.Wrap
                    }
                    RowLayout {
                        Layout.topMargin: 2
                        spacing: 5
                        Pill { visible: root.result.demo === true; text: "演示"; tone: "violet"; symbol: "sparkle" }
                        Pill {
                            visible: !!(root.result.probe && root.result.probe.time)
                            text: root.result.probe && root.result.probe.time ? root.result.probe.time : ""
                            tone: "muted"
                            symbol: "clock"
                        }
                        Pill { text: "只读证据"; tone: "accent"; symbol: "lock" }
                        Pill { text: root.total + " 项检查"; tone: "muted" }
                        Item { Layout.fillWidth: true }
                    }
                }
            }

            // segmented bar
            Item {
                id: segBar
                Layout.fillWidth: true
                Layout.preferredHeight: 7
                Rectangle { anchors.fill: parent; radius: 3.5; color: pal.panelAlt }
                Row {
                    anchors.fill: parent
                    spacing: 2
                    Rectangle { visible: root.okN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.okN / root.total - 2) : 0; height: segBar.height; radius: 3.5; color: pal.ok }
                    Rectangle { visible: root.warnN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.warnN / root.total - 2) : 0; height: segBar.height; radius: 3.5; color: pal.warn }
                    Rectangle { visible: root.failN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.failN / root.total - 2) : 0; height: segBar.height; radius: 3.5; color: pal.red }
                    Rectangle { visible: root.unknownN > 0; width: root.total > 0 ? Math.max(0, segBar.width * root.unknownN / root.total - 2) : 0; height: segBar.height; radius: 3.5; color: pal.blue }
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: 0
                Repeater {
                    model: [
                        { label: "OK", value: root.okN, color: pal.ok },
                        { label: "WARN", value: root.warnN, color: pal.warn },
                        { label: "FAIL", value: root.failN, color: pal.red },
                        { label: "UNKNOWN", value: root.unknownN, color: pal.blue }
                    ]
                    delegate: Rectangle {
                        id: statCell
                        required property var modelData
                        Layout.fillWidth: true
                        Layout.preferredHeight: 52
                        Layout.rightMargin: 4
                        radius: 6
                        color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.5)
                        border.width: 0.5
                        border.color: pal.line
                        ColumnLayout {
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: 12
                            anchors.rightMargin: 12
                            spacing: 2
                            RowLayout {
                                spacing: 4
                                Rectangle { width: 5; height: 5; radius: 2.5; color: statCell.modelData.color }
                                Text {
                                    text: statCell.modelData.label
                                    color: pal.muted
                                    font.pixelSize: 11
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
