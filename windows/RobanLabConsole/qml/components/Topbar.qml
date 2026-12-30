import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

Rectangle {
    id: root
    color: pal.panel

    readonly property var st: app.stateStore.data
    readonly property var active: st.activeSession || null
    readonly property var robot: active ? active.robot : null
    readonly property var robots: {
        var list = active ? L.list(active.robots) : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property var model: st.modelStatus || null
    readonly property bool modelOn: !!(model && model.configured === true)
    readonly property var running: st.runningRun || null

    implicitHeight: Math.max(60, bar.implicitHeight + 18)

    RowLayout {
        id: bar
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: 16
        anchors.rightMargin: 16
        spacing: 10

        // 侧栏折叠开关
        Rectangle {
            implicitWidth: 36
            implicitHeight: 36
            radius: 8
            color: sideToggleMouse.containsMouse ? pal.panelAlt : "transparent"
            border.width: 1
            border.color: sideToggleMouse.containsMouse ? pal.line : "transparent"
            Icon {
                anchors.centerIn: parent
                name: "sidebar.left"
                color: pal.text
                size: 16
            }
            MouseArea {
                id: sideToggleMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: app.toggle_sidebar()
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Text {
                Layout.fillWidth: true
                text: root.st.route === "chat" ? ((root.active && root.active.title) || "新的诊断会话") : ({
                    "kb": "课程知识库",
                    "reports": "诊断报告",
                    "fleet": "实验室台账",
                    "calibration": "检测与标定 · 零位标定",
                    "motion": "标准运动测试",
                    "diagnosis": "检测与标定 · 视觉诊断",
                    "safety": "操作安全须知"
                }[root.st.route] || "新的诊断会话")
                color: pal.text
                font.pixelSize: 17
                font.weight: Font.Bold
                elide: Text.ElideRight
            }
            Pill {
                visible: root.st.route === "chat" && root.active && root.active.isDemo === true
                text: "演示会话"
                tone: "violet"
                symbol: "sparkle"
            }
        }

        // 运行状态条
        Rectangle {
            visible: root.running !== null
            implicitWidth: runRow.implicitWidth + 20
            implicitHeight: 34
            radius: 17
            color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.14)
            border.width: 1
            border.color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.5)
            Row {
                id: runRow
                anchors.centerIn: parent
                spacing: 7
                Spinner { size: 12; color: pal.accent; anchors.verticalCenter: parent.verticalCenter }
                Text {
                    text: root.running ? root.running.label : ""
                    color: pal.text
                    font.pixelSize: 13
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                    width: Math.min(implicitWidth, 180)
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
        }

        // 安全配置异常告警（正常态不显示）
        Rectangle {
            visible: root.st.attention !== null && root.st.attention !== undefined && root.st.attention.ok === false
            implicitWidth: visible ? (attRow.implicitWidth + 20) : 0
            implicitHeight: 36
            radius: 9
            color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.12)
            border.width: 1
            border.color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.4)
            Row {
                id: attRow
                anchors.centerIn: parent
                spacing: 6
                Icon { name: "exclamationmark.triangle"; color: pal.red; size: 14; anchors.verticalCenter: parent.verticalCenter }
                Text { text: "安全配置异常"; color: pal.red; font.pixelSize: 13; font.weight: Font.DemiBold; anchors.verticalCenter: parent.verticalCenter }
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: app.navigate("safety")
            }
        }

        // 模型入口控件
        Rectangle {
            implicitWidth: modelRow.implicitWidth + 22
            implicitHeight: 36
            radius: 9
            color: root.modelOn
                ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, modelMouse.containsMouse ? 0.16 : 0.10)
                : (modelMouse.containsMouse ? pal.panelAlt : pal.bg)
            border.width: 1
            border.color: root.modelOn ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.36) : pal.lineStrong
            Row {
                id: modelRow
                anchors.centerIn: parent
                spacing: 7
                Icon {
                    name: "sparkles"
                    color: root.modelOn ? pal.violet : pal.muted
                    size: 14
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: {
                        if (!root.model) return "配置模型";
                        if (root.model.configured) return root.model.model || "已配置模型";
                        return "配置模型";
                    }
                    color: root.modelOn ? pal.violet : pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    width: Math.min(implicitWidth, 170)
                    elide: Text.ElideRight
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            MouseArea {
                id: modelMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: app.open_sheet("model")
            }
        }

        // 机器人连接控件（未连接时更醒目）
        Rectangle {
            implicitWidth: robotRow.implicitWidth + 22
            implicitHeight: 36
            radius: 9
            color: root.robots.length > 0
                ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, robotMouse.containsMouse ? 0.18 : 0.12)
                : (root.st.autoReconnecting === true
                   ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.18)
                   : (robotMouse.pressed ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.80) : pal.accent))
            border.width: 1
            border.color: root.robots.length > 0
                ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, 0.40)
                : pal.accent
            Row {
                id: robotRow
                anchors.centerIn: parent
                spacing: 7
                Icon {
                    name: "wifi"
                    color: root.robots.length > 0 ? pal.ok : (root.st.autoReconnecting === true ? pal.accentFg : pal.accentInk)
                    size: 14
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: root.robots.length > 1
                          ? (root.robots.length + " 台已连接")
                          : (root.robot
                             ? ((root.robot.id || root.robot.robotId) ? ((root.robot.id || root.robot.robotId) + " · " + root.robot.host) : root.robot.host)
                             : (root.st.autoReconnecting === true ? "正在重连…" : "连接机器人"))
                    color: root.robots.length > 0 ? pal.ok : (root.st.autoReconnecting === true ? pal.text : pal.accentInk)
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    width: Math.min(implicitWidth, 180)
                    elide: Text.ElideRight
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            MouseArea {
                id: robotMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: app.open_connect()
            }
        }

        // 演示按钮
        Btn {
            text: "演示"
            iconName: "sparkle"
            kind: "secondary"
            enabled: !root.st.hasRunningRun
            onClicked: app.start_action_run("demo", "", null, null, "camera")
        }

        // 详情面板开关
        Btn {
            visible: root.st.route === "chat"
            text: "详情"
            iconName: "sidebar.right"
            kind: root.st.inspectorVisible ? "secondary" : "ghost"
            onClicked: app.set_inspector_visible(!root.st.inspectorVisible)
        }
    }
}
