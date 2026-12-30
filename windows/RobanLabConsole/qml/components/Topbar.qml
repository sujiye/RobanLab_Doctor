import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    color: pal.panel

    readonly property var st: app.stateStore.data
    readonly property var active: st.activeSession || null
    readonly property var robot: active ? active.robot : null
    readonly property var robots: {
        var list = (active && active.robots && active.robots.length) ? active.robots : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property var model: st.modelStatus || null
    readonly property bool modelOn: !!(model && model.configured === true)
    readonly property var running: st.runningRun || null

    implicitHeight: bar.implicitHeight + 16

    RowLayout {
        id: bar
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: 14
        anchors.rightMargin: 14
        spacing: 10

        ColumnLayout {
            spacing: 1
            Layout.fillWidth: true
            Text {
                Layout.fillWidth: true
                text: root.st.route === "chat" ? ((root.active && root.active.title) || "会话") : ({
                    "kb": "知识库", "reports": "报告", "calibration": "检测与标定 · 零位标定",
                    "motion": "检测与标定 · 运动测试", "diagnosis": "检测与标定 · 视觉诊断", "safety": "操作安全须知"
                }[root.st.route] || "会话")
                color: pal.text
                font.pixelSize: 16
                font.weight: Font.Bold
                elide: Text.ElideRight
            }
            Text {
                text: ({
                    "chat": "对话诊断 · 工具取证与受控操作",
                    "kb": "K1–K4 分层领域知识与检索统计",
                    "reports": "单机体检、多机对比与标定报告",
                    "calibration": "零位测量、偏移补丁生成与复检",
                    "motion": "22 关节标准动作与降级验机",
                    "diagnosis": "现场主诉、实拍照片与运行数据交叉分析",
                    "safety": "实验室操作安全须知与风险确认分级"
                }[root.st.route] || "Roban 机器人桌面诊断控制台")
                color: pal.muted
                font.pixelSize: 12
                elide: Text.ElideRight
            }
        }

        // running chip
        Rectangle {
            visible: root.running !== null
            implicitWidth: runRow.implicitWidth + 18
            implicitHeight: runRow.implicitHeight + 8
            radius: height / 2
            color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.14)
            border.width: 1
            border.color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.5)
            Row {
                id: runRow
                anchors.centerIn: parent
                spacing: 6
                Spinner { size: 10; color: pal.accent; anchors.verticalCenter: parent.verticalCenter }
                Text {
                    text: root.running ? root.running.label : ""
                    color: pal.text
                    font.pixelSize: 12
                    font.weight: Font.Medium
                    elide: Text.ElideRight
                    width: Math.min(implicitWidth, 180)
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
        }

        // 安全规则异常告警（正常态不常驻显示）
        Item {
            visible: root.st.attention !== null && root.st.attention !== undefined && root.st.attention.ok === false
            implicitWidth: visible ? attPill.implicitWidth : 0
            implicitHeight: visible ? attPill.implicitHeight : 0
            Pill {
                id: attPill
                text: "安全配置异常"
                tone: "fail"
                symbol: "exclamationmark.triangle"
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: app.navigate("safety")
            }
        }

        // model pill
        Item {
            implicitWidth: modelPill.implicitWidth
            implicitHeight: modelPill.implicitHeight
            Pill {
                id: modelPill
                maxTextWidth: 150
                text: {
                    if (!root.model) return "模型";
                    if (root.model.configured) return root.model.model || "模型";
                    return "模型未配置";
                }
                tone: root.modelOn ? "violet" : "muted"
                symbol: "sparkles"
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: app.open_sheet("model")
            }
        }

        // robot pill
        Item {
            implicitWidth: robotPill.implicitWidth
            implicitHeight: robotPill.implicitHeight
            Pill {
                id: robotPill
                maxTextWidth: 140
                text: root.robots.length > 1 ? (root.robots.length + " 台已连接") : (root.robot ? root.robot.host : "未连接")
                tone: root.robots.length > 0 ? "ok" : "muted"
                symbol: "wifi"
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: app.open_connect()
            }
        }

        Btn {
            text: "代码检查"
            iconName: "terminal"
            kind: "ghost"
            small: true
            onClicked: app.open_code_repair_proactive()
        }

        Btn {
            text: "演示"
            kind: "secondary"
            small: true
            enabled: !root.st.hasRunningRun
            onClicked: app.start_action_run("demo", "", null, null, "camera")
        }

        Btn {
            visible: root.st.route === "chat"
            iconName: "sidebar.right"
            kind: "ghost"
            small: true
            onClicked: app.set_inspector_visible(!root.st.inspectorVisible)
        }
    }
}
