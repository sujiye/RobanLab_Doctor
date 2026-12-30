import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ColumnLayout {
    id: root
    property string quickHost: ""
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
    readonly property var starterPrompts: [
        {
            symbol: "activity",
            text: "机器人能识别红球，但转头方向总是反的，帮我查一下。"
        },
        {
            symbol: "camera",
            text: "这是机器人站立时的照片，右腿明显比左腿弯，可能是什么原因？"
        },
        {
            symbol: "terminal",
            text: "帮我检查 follow_ball.py，让机器人丢失目标后停止移动。"
        }
    ]
    spacing: 20

    // 顶部欢迎标题与当前连接概览
    ColumnLayout {
        Layout.fillWidth: true
        Layout.topMargin: 10
        spacing: 8

        RowLayout {
            Layout.fillWidth: true
            spacing: 14
            Rectangle {
                width: 48; height: 48; radius: 12; color: pal.accent
                Icon { anchors.centerIn: parent; name: "stethoscope"; color: pal.accentInk; size: 24 }
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4
                Text {
                    Layout.fillWidth: true
                    text: "今天想检查什么？"
                    color: pal.text
                    font.pixelSize: 28
                    font.weight: Font.Black
                    elide: Text.ElideRight
                }
                Text {
                    Layout.fillWidth: true
                    text: root.robots.length > 1
                        ? ("当前会话已连接 " + root.robots.length + " 台设备（主设备 " + (root.robot ? root.robot.host : "") + "），可直接发起体检、多机排查或脚本修改。")
                        : (root.robot
                           ? ("已连接 " + ((root.robot.id || root.robot.robotId) ? ((root.robot.id || root.robot.robotId) + " · ") : "") + root.robot.host + "，可直接开始综合体检、现象排障或脚本修改。")
                           : "连接机器人后可直接开展软硬件体检与排查；也可以先上传现场照片或体验演示流程。")
                    color: pal.muted
                    font.pixelSize: 14
                    wrapMode: Text.Wrap
                }
            }
        }
    }

    // 精简连接条
    PanelBox {
        Layout.fillWidth: true
        padding: 16
        spacing: 12

        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            visible: root.robots.length === 0
            Icon { name: "wifi"; color: pal.accentFg; size: 16 }
            InputField {
                id: quickField
                Layout.fillWidth: true
                text: root.quickHost
                placeholder: "输入机器人 IP 或主机名（支持多台，空格或逗号分隔）"
                mono: true
                fontSize: 14
                onEdited: function(t) { root.quickHost = t; }
            }
            Btn {
                text: "连接机器人"
                iconName: "wifi"
                kind: "primary"
                onClicked: app.open_connect(root.quickHost.trim())
            }
            Btn {
                text: "从台账选择"
                iconName: "network"
                kind: "secondary"
                onClicked: app.open_connect("")
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 12
            visible: root.robots.length > 0
            Rectangle {
                width: 10; height: 10; radius: 5
                color: pal.ok
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2
                Text {
                    Layout.fillWidth: true
                    text: root.robots.length > 1
                        ? ("已连接 " + root.robots.length + " 台机器人 · 主设备 " + (root.robot ? root.robot.host : ""))
                        : ("已连接 " + ((root.robot && (root.robot.id || root.robot.robotId)) ? ((root.robot.id || root.robot.robotId) + " · ") : "") + (root.robot ? root.robot.host : ""))
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                }
                Text {
                    Layout.fillWidth: true
                    text: "连接就绪，可以直接运行综合体检或在下方输入问题。"
                    color: pal.muted
                    font.pixelSize: 13
                    elide: Text.ElideRight
                }
            }
            Btn {
                text: "开始综合体检"
                iconName: "stethoscope"
                kind: "primary"
                enabled: !root.st.hasRunningRun
                onClicked: {
                    if (typeof app.start_comprehensive_inspection === "function") {
                        app.start_comprehensive_inspection();
                    } else {
                        app.start_action_run("workflow", "selfcheck");
                    }
                }
            }
            Btn {
                text: "切换设备"
                kind: "secondary"
                onClicked: app.open_connect("")
            }
        }
    }

    // 三大核心场景卡
    GridLayout {
        Layout.fillWidth: true
        columns: root.width < 760 ? 1 : 3
        columnSpacing: 14
        rowSpacing: 14

        // 场景 1：一键综合体检
        ShadowCard {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 196
            implicitHeight: card1Col.implicitHeight + 32
            radius: 12
            strokeColor: card1Mouse.containsMouse ? pal.accent : pal.lineStrong
            ColumnLayout {
                id: card1Col
                anchors.fill: parent
                anchors.margins: 16
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    Rectangle {
                        width: 36; height: 36; radius: 9
                        color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.20)
                        Icon { anchors.centerIn: parent; name: "stethoscope"; color: pal.accentFg; size: 18 }
                    }
                    Pill { text: "软硬件一体"; tone: "accent" }
                    Item { Layout.fillWidth: true }
                }
                Text {
                    Layout.fillWidth: true
                    text: "一键综合体检"
                    color: pal.text
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                }
                Text {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    text: "检查系统、传感器与标准关节运动，自动关联实验室台账并生成验收记录。"
                    color: pal.muted
                    font.pixelSize: 13
                    lineHeight: 1.35
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        text: "开始体检"
                        iconName: "play"
                        kind: "primary"
                        enabled: !root.st.hasRunningRun
                        onClicked: {
                            if (typeof app.start_comprehensive_inspection === "function") {
                                app.start_comprehensive_inspection();
                            } else {
                                app.handle_intent({ kind: "workflow", mode: "selfcheck", requiresRobot: true });
                            }
                        }
                    }
                    Item { Layout.fillWidth: true }
                }
            }
            MouseArea {
                id: card1Mouse
                anchors.fill: parent
                hoverEnabled: true
                acceptedButtons: Qt.NoButton
            }
        }

        // 场景 2：实验排障（显式突出视觉传图）
        ShadowCard {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 196
            implicitHeight: card2Col.implicitHeight + 32
            radius: 12
            strokeColor: card2Mouse.containsMouse ? pal.blue : pal.lineStrong
            ColumnLayout {
                id: card2Col
                anchors.fill: parent
                anchors.margins: 16
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    Rectangle {
                        width: 36; height: 36; radius: 9
                        color: Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.14)
                        Icon { anchors.centerIn: parent; name: "camera"; color: pal.blue; size: 18 }
                    }
                    Pill { text: "支持现场图"; tone: "blue"; symbol: "photo" }
                    Item { Layout.fillWidth: true }
                }
                Text {
                    Layout.fillWidth: true
                    text: "实验排障"
                    color: pal.text
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                }
                Text {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    text: "描述异常现象或上传现场照片，结合课程知识库与现场实测判断软硬件原因。"
                    color: pal.muted
                    font.pixelSize: 13
                    lineHeight: 1.35
                    wrapMode: Text.Wrap
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        text: "描述问题"
                        iconName: "message"
                        kind: "secondary"
                        onClicked: app.focus_composer()
                    }
                    Btn {
                        text: "上传现场图"
                        iconName: "camera"
                        kind: "blue"
                        onClicked: app.open_composer_image_picker()
                    }
                }
            }
            MouseArea {
                id: card2Mouse
                anchors.fill: parent
                hoverEnabled: true
                acceptedButtons: Qt.NoButton
            }
        }

        // 场景 3：脚本检查与修改
        ShadowCard {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 196
            implicitHeight: card3Col.implicitHeight + 32
            radius: 12
            strokeColor: card3Mouse.containsMouse ? pal.violet : pal.lineStrong
            ColumnLayout {
                id: card3Col
                anchors.fill: parent
                anchors.margins: 16
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    Rectangle {
                        width: 36; height: 36; radius: 9
                        color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.14)
                        Icon { anchors.centerIn: parent; name: "terminal"; color: pal.violet; size: 18 }
                    }
                    Pill { text: "Diff 预览"; tone: "violet" }
                    Item { Layout.fillWidth: true }
                }
                Text {
                    Layout.fillWidth: true
                    text: "脚本检查与修改"
                    color: pal.text
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                }
                Text {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    text: "指定机器人端或本地 Python 脚本，自动检查语法与动作帧限位，预览修改后写入。"
                    color: pal.muted
                    font.pixelSize: 13
                    lineHeight: 1.35
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        text: "选择脚本"
                        iconName: "terminal"
                        kind: "secondary"
                        onClicked: app.open_code_repair_proactive()
                    }
                    Item { Layout.fillWidth: true }
                }
            }
            MouseArea {
                id: card3Mouse
                anchors.fill: parent
                hoverEnabled: true
                acceptedButtons: Qt.NoButton
            }
        }
    }

    // 自然语言示例引导
    ColumnLayout {
        Layout.fillWidth: true
        spacing: 10
        Text {
            text: "你可以这样直接提问"
            color: pal.muted
            font.pixelSize: 13
            font.weight: Font.DemiBold
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 8
            Repeater {
                model: root.starterPrompts
                delegate: Rectangle {
                    id: promptItem
                    required property var modelData
                    Layout.fillWidth: true
                    implicitHeight: promptRow.implicitHeight + 22
                    radius: 10
                    color: promptMouse.containsMouse ? pal.panelAlt : pal.panel
                    border.width: 1
                    border.color: promptMouse.containsMouse ? pal.lineStrong : pal.line
                    RowLayout {
                        id: promptRow
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: 14
                        anchors.rightMargin: 14
                        spacing: 10
                        Icon { name: promptItem.modelData.symbol; color: pal.muted; size: 15 }
                        Text {
                            Layout.fillWidth: true
                            text: promptItem.modelData.text
                            color: pal.text
                            font.pixelSize: 14
                            wrapMode: Text.Wrap
                        }
                        Icon { name: "arrow.right"; color: pal.muted; size: 14 }
                    }
                    MouseArea {
                        id: promptMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.prefill_composer(promptItem.modelData.text)
                    }
                }
            }
        }
    }

    // 次级快捷入口（台账 + 演示 + 模型引导）
    RowLayout {
        Layout.fillWidth: true
        spacing: 10
        Btn {
            text: "查看实验室台账"
            iconName: "network"
            kind: "ghost"
            onClicked: app.navigate("fleet")
        }
        Btn {
            text: "体验相机故障演示"
            iconName: "sparkle"
            kind: "ghost"
            enabled: !root.st.hasRunningRun
            onClicked: app.start_action_run("demo", "", null, null, "camera")
        }
        Item { Layout.fillWidth: true }
        Btn {
            visible: !root.modelOn
            text: "配置 AI 模型"
            iconName: "sparkles"
            kind: "secondary"
            onClicked: app.open_sheet("model")
        }
    }
}
