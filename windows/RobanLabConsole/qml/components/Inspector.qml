import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

Rectangle {
    id: root
    color: pal.panel
    property int tab: 0
    readonly property var st: app.stateStore.data
    readonly property var active: st.activeSession || null
    readonly property var run: {
        var r = st.currentRun || null;
        if (!r || !active) return null;
        if (r.sessionLocalID && r.sessionLocalID !== active.id) return null;
        return r;
    }
    readonly property var plan: root.active ? root.active.lastPlan : null
    readonly property var robots: {
        var list = root.active ? L.list(root.active.robots) : [];
        if (!list.length && root.active && root.active.robot) list = [root.active.robot];
        return list;
    }
    readonly property var matchedFleetRobot: {
        if (!root.active || !root.active.robot) return null;
        var host = String(root.active.robot.host || "");
        var list = L.list(root.st.fleetRobots);
        for (var i = 0; i < list.length; i++) {
            if (list[i] && String(list[i].host || "") === host) return list[i];
        }
        return null;
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // 面板标题栏
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 16
            Layout.rightMargin: 12
            Layout.topMargin: 12
            Layout.bottomMargin: 8
            spacing: 8
            Text {
                Layout.fillWidth: true
                text: "会话详情"
                color: pal.text
                font.pixelSize: 16
                font.weight: Font.DemiBold
            }
            Btn {
                iconName: "xmark"
                kind: "ghost"
                small: true
                onClicked: app.set_inspector_visible(false)
            }
        }

        // 分段切换
        Rectangle {
            Layout.fillWidth: true
            Layout.leftMargin: 16
            Layout.rightMargin: 16
            Layout.bottomMargin: 10
            implicitHeight: 34
            radius: 8
            color: pal.panelAlt
            Row {
                anchors.fill: parent
                anchors.margins: 3
                Repeater {
                    model: ["运行记录", "当前设备"]
                    delegate: Rectangle {
                        required property var modelData
                        required property int index
                        width: parent.width / 2
                        height: parent.height
                        radius: 6
                        color: root.tab === index ? pal.panel : "transparent"
                        border.width: root.tab === index ? 1 : 0
                        border.color: pal.line
                        Text {
                            anchors.centerIn: parent
                            text: modelData
                            color: root.tab === index ? pal.text : pal.muted
                            font.pixelSize: 13
                            font.weight: root.tab === index ? Font.DemiBold : Font.Medium
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.tab = index
                        }
                    }
                }
            }
        }
        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

        ScrollView {
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            contentWidth: availableWidth
            contentHeight: content.implicitHeight + 32
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            Component.onCompleted: {
                if (contentItem && contentItem.boundsBehavior !== undefined) {
                    contentItem.boundsBehavior = Flickable.StopAtBounds
                    contentItem.boundsMovement = Flickable.StopAtBounds
                }
            }
            ColumnLayout {
                id: content
                width: Math.max(0, parent.width - 32)
                x: 16
                y: 16
                spacing: 14

                // ---------------- 运行记录 ----------------
                ColumnLayout {
                    visible: root.tab === 0
                    Layout.fillWidth: true
                    spacing: 14

                    Rectangle {
                        visible: root.run !== null
                        Layout.fillWidth: true
                        implicitHeight: runCol.implicitHeight + 28
                        radius: 10
                        color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.6)
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: runCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.leftMargin: 14
                            anchors.rightMargin: 14
                            anchors.topMargin: 14
                            spacing: 8
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                Text {
                                    Layout.fillWidth: true
                                    text: root.run ? (root.run.label || "") : ""
                                    color: pal.text
                                    font.pixelSize: 14
                                    font.weight: Font.DemiBold
                                    elide: Text.ElideRight
                                }
                                Pill {
                                    text: root.run && root.run.status === "running" ? "运行中" : ((root.run && root.run.status === "completed") ? "完成" : "失败")
                                    tone: root.run && root.run.status === "running" ? "accent" : ((root.run && root.run.status === "completed") ? "ok" : "fail")
                                }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 6
                                Pill { visible: !!(root.run && root.run.demo === true); text: "演示"; tone: "violet" }
                                Pill { visible: !!(root.run && (root.run.command || "").length > 0); text: root.run ? (root.run.command || "") : ""; tone: "muted"; maxTextWidth: 160 }
                            }
                            Repeater {
                                model: root.run ? L.list(root.run.phases).length : 0
                                delegate: RowLayout {
                                    id: phaseRow
                                    required property int index
                                    readonly property var phase: L.list(root.run ? root.run.phases : null)[phaseRow.index] || ({})
                                    Layout.fillWidth: true
                                    spacing: 8
                                    Icon {
                                        name: phaseRow.phase.status === "done" ? "checkmark" : phaseRow.phase.status === "skipped" ? "minus" : phaseRow.phase.status === "error" ? "xmark" : "circle.dotted"
                                        color: phaseRow.phase.status === "error" ? pal.red : (phaseRow.phase.status === "done" ? pal.ok : pal.muted)
                                        size: 12
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: phaseRow.phase.label || phaseRow.phase.id || ""
                                        color: pal.text
                                        font.pixelSize: 13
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
                    }

                    Text {
                        visible: root.run === null
                        Layout.fillWidth: true
                        text: "当前会话暂无运行记录。发起一键体检或排查任务后，这里会展示阶段进度与日志。"
                        color: pal.muted
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }

                    SectionTitle {
                        visible: root.run !== null && L.list(root.run.logs).length > 0
                        Layout.fillWidth: true
                        symbol: "terminal"
                        text: "最近日志"
                    }
                    Rectangle {
                        visible: root.run !== null && L.list(root.run.logs).length > 0
                        Layout.fillWidth: true
                        implicitHeight: logTailText.implicitHeight + 20
                        radius: 8
                        color: pal.terminalBg
                        border.width: 1
                        border.color: pal.line
                        Text {
                            id: logTailText
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 10
                            text: {
                                if (!root.run) return "";
                                var logs = L.list(root.run.logs);
                                var out = [];
                                for (var i = Math.max(0, logs.length - 30); i < logs.length; i++) out.push(logs[i].text || "");
                                return out.join("\n");
                            }
                            color: pal.terminalText
                            font.pixelSize: 12
                            font.family: "Consolas"
                            wrapMode: Text.Wrap
                        }
                    }
                    Callout {
                        visible: root.run !== null && (root.run.error || "").length > 0
                        Layout.fillWidth: true
                        tone: "fail"
                        text: root.run ? (root.run.error || "") : ""
                    }

                    SectionTitle {
                        visible: root.plan !== null
                        Layout.fillWidth: true
                        symbol: "book"
                        text: "最近修复计划"
                    }
                    Rectangle {
                        visible: root.plan !== null
                        Layout.fillWidth: true
                        implicitHeight: planCol.implicitHeight + 24
                        radius: 10
                        color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.6)
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: planCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.leftMargin: 12
                            anchors.rightMargin: 12
                            anchors.topMargin: 12
                            spacing: 6
                            Text {
                                Layout.fillWidth: true
                                text: {
                                    var s = root.plan ? (root.plan.planSummary || {}) : {};
                                    return (s.ready || 0) + " 可执行 · " + (s.manual || 0) + " 人工 · " + (s.blocked || 0) + " 阻止";
                                }
                                color: pal.text
                                font.pixelSize: 13
                                font.weight: Font.Medium
                            }
                            Text {
                                text: root.plan ? (fmt.relative(root.plan.at || 0) + " · " + (fmt.planFresh(root.plan.at || 0) ? "20 分钟内有效" : "已过期")) : ""
                                color: root.plan && fmt.planFresh(root.plan.at || 0) ? pal.ok : pal.warn
                                font.pixelSize: 12
                            }
                            Pill {
                                visible: !!(root.plan && L.list(root.plan.safety && root.plan.safety.motionActions).length > 0)
                                text: root.plan && root.plan.safety && root.plan.safety.motionActions ? ("含 " + L.list(root.plan.safety.motionActions).length + " 个运动动作") : ""
                                tone: "orange"
                            }
                        }
                    }
                }

                // ---------------- 当前设备 ----------------
                ColumnLayout {
                    visible: root.tab === 1
                    Layout.fillWidth: true
                    spacing: 12
                    KVRow {
                        Layout.fillWidth: true
                        key: root.robots.length > 1 ? "主设备" : "机器人"
                        value: root.active && root.active.robot
                               ? (((root.active.robot.id || root.active.robot.robotId) ? ((root.active.robot.id || root.active.robot.robotId) + " · ") : "") + root.active.robot.host)
                               : "未连接"
                        mono: true
                    }
                    KVRow { visible: root.robots.length <= 1; Layout.fillWidth: true; key: "已连数量"; value: root.robots.length > 0 ? (root.robots.length + " 台") : "0 台" }
                    KVRow { Layout.fillWidth: true; key: "SSH 用户"; value: root.active && root.active.robot ? root.active.robot.user : "—"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "端口"; value: root.active && root.active.robot ? String(root.active.robot.port) : "—"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "台账登记"; value: root.matchedFleetRobot ? (String(root.matchedFleetRobot.id || "") + (root.matchedFleetRobot.name ? " · " + root.matchedFleetRobot.name : "")) : (root.active && root.active.robot ? "未登记" : "—") }
                    KVRow {
                        Layout.fillWidth: true
                        key: "会话状态"
                        value: {
                            var s = root.active ? (root.active.status || "idle") : "";
                            if (s === "idle") return "空闲";
                            if (s === "running") return "运行中";
                            if (s === "completed") return "已完成";
                            if (s === "failed") return "异常";
                            return s || "—";
                        }
                    }

                    // 多机已连接列表：一键设为主设备或单台断开
                    ColumnLayout {
                        visible: root.robots.length > 1
                        Layout.fillWidth: true
                        spacing: 6
                        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }
                        Text {
                            text: "已连接设备（" + root.robots.length + " 台）"
                            color: pal.muted
                            font.pixelSize: 12
                            font.weight: Font.DemiBold
                        }
                        Repeater {
                            model: root.robots
                            delegate: Rectangle {
                                id: insRobotRow
                                required property var modelData
                                required property int index
                                Layout.fillWidth: true
                                implicitHeight: insRowInner.implicitHeight + 12
                                radius: 8
                                color: pal.panelAlt
                                border.width: 1
                                border.color: index === 0 ? pal.lineStrong : pal.line
                                RowLayout {
                                    id: insRowInner
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.verticalCenter: parent.verticalCenter
                                    anchors.leftMargin: 10
                                    anchors.rightMargin: 8
                                    spacing: 6
                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        spacing: 1
                                        Text {
                                            Layout.fillWidth: true
                                            text: (insRobotRow.modelData.id || insRobotRow.modelData.robotId)
                                                  ? String(insRobotRow.modelData.id || insRobotRow.modelData.robotId)
                                                  : String(insRobotRow.modelData.host || "")
                                            color: pal.text
                                            font.pixelSize: 13
                                            font.weight: insRobotRow.index === 0 ? Font.DemiBold : Font.Medium
                                            elide: Text.ElideRight
                                        }
                                        Text {
                                            visible: !!(insRobotRow.modelData.id || insRobotRow.modelData.robotId)
                                            Layout.fillWidth: true
                                            text: String(insRobotRow.modelData.host || "")
                                            color: pal.muted
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                            elide: Text.ElideRight
                                        }
                                    }
                                    Pill {
                                        visible: insRobotRow.index === 0
                                        text: "主设备"
                                        tone: "ok"
                                        uppercase: false
                                    }
                                    Btn {
                                        visible: insRobotRow.index > 0
                                        text: "设为主设备"
                                        kind: "secondary"
                                        small: true
                                        enabled: !root.st.connectBusy && !root.st.hasRunningRun
                                        onClicked: app.set_primary_robot(String(insRobotRow.modelData.host || insRobotRow.modelData.id || insRobotRow.modelData.alias || ""))
                                    }
                                    Btn {
                                        text: "断开"
                                        kind: "ghost"
                                        small: true
                                        enabled: !root.st.connectBusy && !root.st.hasRunningRun
                                        onClicked: app.disconnect_robot_host(String(insRobotRow.modelData.host || ""))
                                    }
                                }
                            }
                        }
                    }

                    Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }
                    Flow {
                        Layout.fillWidth: true
                        spacing: 8
                        Btn {
                            text: root.active && root.active.robot ? "管理连接" : "连接机器人"
                            kind: "secondary"
                            onClicked: app.open_connect()
                        }
                        Btn {
                            visible: root.matchedFleetRobot !== null
                            text: "查看台账"
                            kind: "ghost"
                            onClicked: app.chat_widget_open_fleet(String(root.matchedFleetRobot.id || ""))
                        }
                        Btn {
                            visible: !!(root.active && root.active.robot)
                            text: root.robots.length > 1 ? "断开全部" : "断开"
                            kind: "ghost"
                            onClicked: app.request_disconnect()
                        }
                    }
                }
            }
        }
    }
}
