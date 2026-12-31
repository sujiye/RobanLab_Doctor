import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

PanelBox {
    id: root
    property var run: ({})
    property bool logsOpen: false
    readonly property var phases: L.list(run ? run.phases : null)
    readonly property var logs: L.list(run ? run.logs : null)
    readonly property bool isRunning: !!(run && run.status === "running")
    readonly property bool isFailed: !!(run && run.status === "failed")
    readonly property bool isCancelled: isFailed && /取消|停止/.test(String((run && run.error) || ""))
    width: parent ? parent.width : 0
    padding: 16
    spacing: 12

    readonly property string logText: {
        if (!root.logsOpen || !root.run) return "";
        var list = root.logs;
        var start = Math.max(0, list.length - 80);
        var out = [];
        for (var i = start; i < list.length; i++) {
            var l = list[i] || ({});
            out.push(fmt.clock(l.ts || 0) + "  " + (l.level === "error" ? "[error] " : "") + (l.text || ""));
        }
        return out.join("\n");
    }

    // 无阶段状态展示：区分准备中 / 已取消 / 失败 / 已完成无输出
    RowLayout {
        visible: root.phases.length === 0
        Layout.fillWidth: true
        spacing: 8
        Spinner { visible: root.isRunning; size: 13; color: pal.accent }
        Icon {
            visible: !root.isRunning
            name: root.isCancelled ? "stop.circle" : (root.isFailed ? "xmark.circle.fill" : "info.circle")
            color: root.isCancelled ? pal.warn : (root.isFailed ? pal.red : pal.muted)
            size: 15
        }
        Text {
            Layout.fillWidth: true
            text: root.isRunning ? "正在准备任务…"
                : (root.isCancelled ? "任务已中止。"
                : (root.isFailed ? "任务执行失败。" : "任务已结束，暂无更多结果明细。"))
            color: root.isFailed && !root.isCancelled ? pal.red : pal.muted
            font.pixelSize: 14
            wrapMode: Text.Wrap
        }
    }

    // 阶段进度
    ColumnLayout {
        visible: root.phases.length > 0
        Layout.fillWidth: true
        spacing: 8
        Repeater {
            model: root.phases.length
            delegate: RowLayout {
                id: phaseRow
                required property int index
                readonly property var phase: root.phases[phaseRow.index] || ({})
                Layout.fillWidth: true
                spacing: 10
                Item {
                    width: 18; height: 18
                    Spinner { visible: phaseRow.phase.status === "start"; anchors.centerIn: parent; size: 13; color: pal.accent }
                    Icon {
                        visible: phaseRow.phase.status !== "start"
                        anchors.centerIn: parent
                        name: phaseRow.phase.status === "done" ? "checkmark.circle.fill" : phaseRow.phase.status === "skipped" ? "minus.circle" : phaseRow.phase.status === "error" ? "xmark.circle.fill" : phaseRow.phase.status === "stopped" ? "stop.circle" : "circle"
                        color: phaseRow.phase.status === "done" ? pal.ok : phaseRow.phase.status === "error" ? pal.red : phaseRow.phase.status === "stopped" ? pal.warn : pal.muted
                        size: 14
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: phaseRow.phase.label || phaseRow.phase.id || ""
                    color: phaseRow.phase.status === "error" ? pal.red : pal.text
                    font.pixelSize: 14
                    font.weight: phaseRow.phase.status === "start" ? Font.DemiBold : Font.Normal
                    elide: Text.ElideRight
                }
                Text {
                    visible: phaseRow.phase.ms !== null && phaseRow.phase.ms !== undefined && phaseRow.phase.ms > 0
                    text: fmt.duration(phaseRow.phase.ms || 0)
                    color: pal.muted
                    font.pixelSize: 12
                    font.family: "Consolas"
                }
            }
        }
    }

    // 运行日志展开区
    ColumnLayout {
        visible: root.logs.length > 0
        Layout.fillWidth: true
        spacing: 6
        Rectangle {
            implicitWidth: logToggleRow.implicitWidth + 20
            implicitHeight: 32
            radius: 7
            color: logMouse.containsMouse ? pal.panelAlt : "transparent"
            border.width: 1
            border.color: pal.line
            Row {
                id: logToggleRow
                anchors.centerIn: parent
                spacing: 6
                Icon {
                    name: root.logsOpen ? "chevron.down" : "chevron.right"
                    color: pal.muted
                    size: 12
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: (root.logsOpen ? "收起日志" : "查看运行日志") + "（" + (root.run.logCount !== undefined ? root.run.logCount : root.logs.length) + " 行）"
                    color: pal.muted
                    font.pixelSize: 13
                    font.weight: Font.Medium
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            MouseArea {
                id: logMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.logsOpen = !root.logsOpen
            }
        }
        Rectangle {
            visible: root.logsOpen
            Layout.fillWidth: true
            Layout.preferredHeight: 200
            radius: 8
            color: pal.terminalBg
            clip: true
            Flickable {
                id: logFlick
                anchors.fill: parent
                anchors.margins: 10
                contentWidth: width
                contentHeight: logTextItem.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                boundsMovement: Flickable.StopAtBounds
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
