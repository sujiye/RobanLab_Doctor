import QtQuick
import QtQuick.Layouts

ColumnLayout {
    id: root
    property string quickHost: ""
    readonly property var st: app.stateStore.data
    readonly property var active: st.activeSession || null
    readonly property var robot: active ? active.robot : null
    readonly property var robots: {
        var list = (active && Array.isArray(active.robots)) ? active.robots : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property var model: st.modelStatus || null
    readonly property bool modelOn: !!(model && model.configured === true)
    spacing: 16

    // hero
    ColumnLayout {
        Layout.fillWidth: true
        Layout.topMargin: 6
        spacing: 8
        RowLayout {
            spacing: 10
            Rectangle {
                width: 46; height: 46; radius: 10; color: pal.accent
                Icon { anchors.centerIn: parent; name: "stethoscope"; color: pal.accentInk; size: 22 }
            }
            ColumnLayout {
                spacing: 2
                Text {
                    text: "RobanLab Doctor"
                    color: pal.text
                    font.pixelSize: 28
                    font.weight: Font.Black
                    font.letterSpacing: 0.3
                }
                Text {
                    text: "本机诊断工作台 · 证据优先 · 安全先于效率 · 人工在环"
                    color: pal.muted
                    font.pixelSize: 14
                }
            }
            Item { Layout.fillWidth: true }
        }
        Text {
            Layout.fillWidth: true
            text: "先对机器人做只读自检与证据采集，需要修复或修改脚本时先生成预览计划，再由你逐次确认执行。"
            color: pal.muted
            font.pixelSize: 14
            lineHeight: 1.18
            wrapMode: Text.Wrap
        }
    }

    // connect card
    PanelBox {
        Layout.fillWidth: true
        spacing: 9
        RowLayout {
                Layout.fillWidth: true
                spacing: 6
                Icon { name: "wifi"; color: pal.accentFg; size: 11 }
                Text {
                    text: root.robots.length > 1
                        ? ("已连接 " + root.robots.length + " 台机器人 · 主 " + (root.robot ? root.robot.host : ""))
                        : (root.robot ? ("已连接 " + root.robot.host) : "连接 Roban")
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                }
                Item { Layout.fillWidth: true }
                Pill { text: "IP 仅驻留内存"; tone: "accent"; symbol: "lock" }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                InputField {
                    id: quickField
                    Layout.fillWidth: true
                    text: root.quickHost
                    placeholder: "机器人 IP / 主机名（可填多个，空格或逗号分隔）"
                    mono: true
                    fontSize: 14
                    onEdited: function(t) { root.quickHost = t; }
                }
                Btn {
                    text: "连接…"
                    kind: "primary"
                    onClicked: {
                        var h = root.quickHost.trim();
                        app.open_connect(h);
                    }
                }
                Btn {
                    text: "只读演示"
                    kind: "secondary"
                    enabled: !root.st.hasRunningRun
                    onClicked: app.start_action_run("demo", null, null, null, "camera")
                }
            }
        Text {
            Layout.fillWidth: true
            text: "不要从历史报告、知识库或旧会话里找地址；确认后立即通过 SSH 验证，再运行只读自检。"
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }

    // quick actions
    ColumnLayout {
        Layout.fillWidth: true
        spacing: 8
        SectionTitle { symbol: "bolt"; text: "快捷动作" }
        GridLayout {
            id: grid
            Layout.fillWidth: true
            columns: Math.max(2, Math.floor(width / 186))
            columnSpacing: 10
            rowSpacing: 10
            Repeater {
                model: root.st.quickActions || []
                delegate: ShadowCard {
                    required property var modelData
                    Layout.fillWidth: true
                    Layout.minimumHeight: 92
                    implicitHeight: 92
                    radius: 10
                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 11
                        spacing: 6
                        RowLayout {
                            Layout.fillWidth: true
                            Icon { name: modelData.symbol; color: pal.accentFg; size: 13 }
                            Item { Layout.fillWidth: true }
                            Text { text: modelData.slash; color: pal.faint; font.pixelSize: 11; font.family: "Consolas" }
                        }
                        Text {
                            text: modelData.label
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: Font.Bold
                        }
                        Text {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            text: modelData.detail
                            color: pal.muted
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                            maximumLineCount: 2
                            elide: Text.ElideRight
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.handle_intent(modelData.intent)
                    }
                }
            }
        }
    }

    // model card
    Rectangle {
        visible: !root.modelOn
        Layout.fillWidth: true
        implicitHeight: modelRow.implicitHeight + 20
        radius: 10
        color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.06)
        border.width: 1
        border.color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.25)
        RowLayout {
            id: modelRow
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            anchors.leftMargin: 10
            anchors.rightMargin: 10
            spacing: 8
            Icon { name: "sparkles"; color: pal.violet; size: 12 }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 1
                Text { Layout.fillWidth: true; text: "接入模型（可选）"; color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold  }
                Text {
                    Layout.fillWidth: true
                    text: "模型可自主调用只读工具取证并提交动作卡；API Key 只保存在本地服务进程内存。"
                    color: pal.muted; font.pixelSize: 12; wrapMode: Text.Wrap
                }
            }
            Btn { text: "模型与 API Key"; kind: "secondary"; small: true; onClicked: app.open_sheet("model") }
        }
    }

    // trust strip
    Row {
        Layout.topMargin: 2
        spacing: 6
        Pill { text: "安全红线每次校验"; tone: "muted"; symbol: "shield" }
        Pill { text: "白名单修复"; tone: "muted"; symbol: "checkmark.shield" }
        Pill { text: "计划一次性消费"; tone: "muted"; symbol: "clock" }
        Pill { text: "运动逐次批准"; tone: "muted"; symbol: "hand.raised" }
    }
}
