import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    color: pal.panel

    readonly property var st: app.stateStore.data
    readonly property var active: st.activeSession || null
    readonly property var robot: active ? active.robot : null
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
                    "kb": "知识库", "reports": "报告", "calibration": "零位标定",
                    "motion": "运动测试", "diagnosis": "视觉诊断", "safety": "安全规则"
                }[root.st.route] || "会话")
                color: pal.text
                font.pixelSize: 16
                font.weight: Font.Bold
                elide: Text.ElideRight
            }
            Text {
                text: "证据优先 · 安全先于效率 · 人工在环"
                color: pal.muted
                font.pixelSize: 12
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

        // ATTENTION pill
        Item {
            implicitWidth: attPill.implicitWidth
            implicitHeight: attPill.implicitHeight
            Pill {
                id: attPill
                text: (root.st.attention && root.st.attention.ok === true) ? "ATTENTION ✓" : "ATTENTION ×"
                tone: (root.st.attention && root.st.attention.ok === true) ? "accent" : "fail"
                symbol: "shield"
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
                text: root.robot ? root.robot.host : "未连接"
                tone: root.robot ? "ok" : "muted"
                symbol: "wifi"
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: app.open_connect()
            }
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
