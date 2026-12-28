import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

PanelBox {
    id: root
    property var run: ({})
    property bool logsOpen: false
    width: parent ? parent.width : 0
    padding: 12
    spacing: 9

    // preparing
    RowLayout {
        visible: (root.run.phases || []).length === 0
        Layout.fillWidth: true
        spacing: 6
        Spinner { size: 10; color: pal.accent }
        Text { text: "正在准备…"; color: pal.muted; font.pixelSize: 13 }
    }

    // phases
    ColumnLayout {
        visible: (root.run.phases || []).length > 0
        Layout.fillWidth: true
        spacing: 4
        Repeater {
            model: root.run.phases || []
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 7
                Item {
                    width: 12; height: 12
                    Spinner { visible: modelData.status === "start"; anchors.centerIn: parent; size: 9; color: pal.accent }
                    Icon {
                        visible: modelData.status !== "start"
                        anchors.centerIn: parent
                        name: modelData.status === "done" ? "checkmark.circle.fill" : modelData.status === "skipped" ? "minus.circle" : modelData.status === "error" ? "xmark.circle.fill" : modelData.status === "stopped" ? "stop.circle" : "circle"
                        color: modelData.status === "done" ? pal.ok : modelData.status === "error" ? pal.red : modelData.status === "stopped" ? pal.amber : pal.faint
                        size: 10
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: modelData.label || modelData.id || ""
                    color: modelData.status === "error" ? pal.red : pal.text
                    font.pixelSize: 13
                    font.weight: modelData.status === "start" ? Font.DemiBold : Font.Normal
                    elide: Text.ElideRight
                }
                Text {
                    visible: modelData.ms !== null && modelData.ms !== undefined && modelData.ms > 0
                    text: fmt.duration(modelData.ms || 0)
                    color: pal.faint
                    font.pixelSize: 12
                    font.family: "Consolas"
                }
            }
        }
    }

    // logs
    ColumnLayout {
        visible: (root.run.logs || []).length > 0
        Layout.fillWidth: true
        spacing: 4
        Item {
            Layout.preferredWidth: 200
            Layout.preferredHeight: 16
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: "运行日志（" + (root.run.logs || []).length + "）"
                color: pal.faint
                font.pixelSize: 12
                font.weight: Font.DemiBold
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.logsOpen = !root.logsOpen
            }
        }
        Rectangle {
            visible: root.logsOpen
            Layout.fillWidth: true
            Layout.preferredHeight: 180
            radius: 6
            color: pal.terminalBg
            clip: true
            Flickable {
                id: logFlick
                anchors.fill: parent
                anchors.margins: 8
                contentWidth: width
                contentHeight: logCol.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                Column {
                    id: logCol
                    width: logFlick.width
                    spacing: 1
                    Repeater {
                        model: (root.run.logs || []).slice(-80)
                        delegate: Row {
                            required property var modelData
                            width: logCol.width
                            spacing: 6
                            Text {
                                text: fmt.clock(modelData.ts || 0)
                                color: Qt.rgba(pal.terminalText.r, pal.terminalText.g, pal.terminalText.b, 0.45)
                                font.pixelSize: 12
                                font.family: "Consolas"
                            }
                            SelectableText {
                                width: logCol.width - 40
                                text: modelData.text || ""
                                color: modelData.level === "error" ? "#FF8A7A" : pal.terminalText
                                font.pixelSize: 12
                                font.family: "Consolas"
                                selectionColor: pal.accent
                                selectedTextColor: pal.terminalBg
                            }
                        }
                    }
                }
            }
        }
    }
}
