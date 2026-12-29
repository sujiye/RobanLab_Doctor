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

    // 把最近 80 条日志拼成单个可选文本块：比 80 个 TextEdit 逐行重排快得多，
    // 同时仍支持拖选/复制。
    readonly property string logText: {
        if (!root.logsOpen || !root.run) return "";
        var logs = root.run.logs || [];
        var start = Math.max(0, logs.length - 80);
        var out = [];
        for (var i = start; i < logs.length; i++) {
            var l = logs[i] || ({});
            out.push(fmt.clock(l.ts || 0) + "  " + (l.level === "error" ? "[error] " : "") + (l.text || ""));
        }
        return out.join("\n");
    }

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
            model: (root.run.phases || []).length
            delegate: RowLayout {
                id: phaseRow
                required property int index
                readonly property var phase: (root.run.phases || [])[phaseRow.index] || ({})
                Layout.fillWidth: true
                spacing: 7
                Item {
                    width: 12; height: 12
                    Spinner { visible: phaseRow.phase.status === "start"; anchors.centerIn: parent; size: 9; color: pal.accent }
                    Icon {
                        visible: phaseRow.phase.status !== "start"
                        anchors.centerIn: parent
                        name: phaseRow.phase.status === "done" ? "checkmark.circle.fill" : phaseRow.phase.status === "skipped" ? "minus.circle" : phaseRow.phase.status === "error" ? "xmark.circle.fill" : phaseRow.phase.status === "stopped" ? "stop.circle" : "circle"
                        color: phaseRow.phase.status === "done" ? pal.ok : phaseRow.phase.status === "error" ? pal.red : phaseRow.phase.status === "stopped" ? pal.amber : pal.faint
                        size: 10
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: phaseRow.phase.label || phaseRow.phase.id || ""
                    color: phaseRow.phase.status === "error" ? pal.red : pal.text
                    font.pixelSize: 13
                    font.weight: phaseRow.phase.status === "start" ? Font.DemiBold : Font.Normal
                    elide: Text.ElideRight
                }
                Text {
                    visible: phaseRow.phase.ms !== null && phaseRow.phase.ms !== undefined && phaseRow.phase.ms > 0
                    text: fmt.duration(phaseRow.phase.ms || 0)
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
                text: "运行日志（" + (root.run.logCount !== undefined ? root.run.logCount : (root.run.logs || []).length) + "）"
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
                contentHeight: logTextItem.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                SelectableText {
                    id: logTextItem
                    width: logFlick.width
                    text: root.logText
                    color: pal.terminalText
                    font.pixelSize: 12
                    font.family: "Consolas"
                    selectionColor: pal.accent
                    selectedTextColor: pal.terminalBg
                }
            }
        }
    }
}
