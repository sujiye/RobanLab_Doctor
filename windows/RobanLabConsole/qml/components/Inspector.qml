import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

Rectangle {
    id: root
    color: pal.panel
    property int tab: 0
    readonly property var st: app.stateStore.data
    readonly property var run: st.currentRun || null
    readonly property var active: st.activeSession || null
    readonly property var plan: root.active ? root.active.lastPlan : null
    readonly property var attention: st.attention || null

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // segmented control
        Rectangle {
            Layout.fillWidth: true
            Layout.margins: 8
            implicitHeight: 26
            radius: 7
            color: pal.panelAlt
            Row {
                anchors.fill: parent
                anchors.margins: 2
                Repeater {
                    model: ["运行", "机器人", "规则"]
                    delegate: Rectangle {
                        required property var modelData
                        required property int index
                        width: parent.width / 3
                        height: parent.height
                        radius: 5
                        color: root.tab === index ? pal.panel : "transparent"
                        border.width: root.tab === index ? 1 : 0
                        border.color: pal.line
                        Text {
                            anchors.centerIn: parent
                            text: modelData
                            color: root.tab === index ? pal.text : pal.muted
                            font.pixelSize: 12
                            font.weight: root.tab === index ? Font.DemiBold : Font.Normal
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
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            ColumnLayout {
                id: content
                width: parent.width - 20
                x: 10
                y: 10
                spacing: 10

                // ---------------- run tab ----------------
                ColumnLayout {
                    visible: root.tab === 0
                    Layout.fillWidth: true
                    spacing: 10

                    Rectangle {
                        visible: root.run !== null
                        Layout.fillWidth: true
                        implicitHeight: runCol.implicitHeight + 20
                        radius: 8
                        color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.5)
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: runCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.leftMargin: 10
                            anchors.rightMargin: 10
                            anchors.topMargin: 10
                            spacing: 6
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 5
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
                            Row {
                                spacing: 5
                                Pill { visible: !!(root.run && root.run.demo === true); text: "演示"; tone: "violet" }
                                Pill { visible: !!(root.run && (root.run.command || "").length > 0); text: root.run ? (root.run.command || "") : ""; tone: "muted" }
                                Pill { visible: !!(root.run && root.run.rules && root.run.rules.sha256); text: root.run && root.run.rules && root.run.rules.sha256 ? ("rules " + String(root.run.rules.sha256).slice(0, 6)) : ""; tone: "muted" }
                            }
                            Repeater {
                                model: root.run ? (root.run.phases || []).length : 0
                                delegate: RowLayout {
                                    id: phaseRow
                                    required property int index
                                    readonly property var phase: {
                                        var phases = (root.run && root.run.phases) || [];
                                        return phases[phaseRow.index] || ({});
                                    }
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Icon {
                                        name: phaseRow.phase.status === "done" ? "checkmark" : phaseRow.phase.status === "skipped" ? "minus" : phaseRow.phase.status === "error" ? "xmark" : "circle.dotted"
                                        color: phaseRow.phase.status === "error" ? pal.red : pal.muted
                                        size: 8
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: phaseRow.phase.label || phaseRow.phase.id || ""
                                        color: pal.text
                                        font.pixelSize: 12
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        visible: phaseRow.phase.ms !== null && phaseRow.phase.ms !== undefined && phaseRow.phase.ms > 0
                                        text: fmt.duration(phaseRow.phase.ms || 0)
                                        color: pal.faint
                                        font.pixelSize: 11
                                        font.family: "Consolas"
                                    }
                                }
                            }
                        }
                    }
                    Text {
                        visible: root.run === null
                        Layout.fillWidth: true
                        text: "还没有运行。发送 /selfcheck 或点快捷动作开始。"
                        color: pal.faint
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }

                    SectionTitle {
                        visible: root.run !== null && (root.run.logs || []).length > 0
                        Layout.fillWidth: true
                        symbol: "terminal"
                        text: "日志尾部"
                    }
                    Rectangle {
                        visible: root.run !== null && (root.run.logs || []).length > 0
                        Layout.fillWidth: true
                        implicitHeight: logTailText.implicitHeight + 16
                        radius: 6
                        color: pal.terminalBg
                        border.width: 1
                        border.color: pal.line
                        Text {
                            id: logTailText
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 8
                            text: {
                                if (!root.run) return "";
                                var logs = root.run.logs || [];
                                var out = [];
                                for (var i = Math.max(0, logs.length - 30); i < logs.length; i++) out.push(logs[i].text || "");
                                return out.join("\n");
                            }
                            color: pal.terminalText
                            font.pixelSize: 11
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
                        text: "最近计划"
                    }
                    Rectangle {
                        visible: root.plan !== null
                        Layout.fillWidth: true
                        implicitHeight: planCol.implicitHeight + 16
                        radius: 8
                        color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.5)
                        border.width: 1
                        border.color: pal.line
                        ColumnLayout {
                            id: planCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.leftMargin: 8
                            anchors.rightMargin: 8
                            anchors.topMargin: 8
                            spacing: 3
                            Text {
                                Layout.fillWidth: true
                                text: {
                                    var s = root.plan ? (root.plan.planSummary || {}) : {};
                                    return (s.ready || 0) + " 可执行 · " + (s.manual || 0) + " 人工 · " + (s.blocked || 0) + " 阻止";
                                }
                                color: pal.text
                                font.pixelSize: 12
                            }
                            Text {
                                text: root.plan ? (fmt.relative(root.plan.at || 0) + " · " + (fmt.planFresh(root.plan.at || 0) ? "20 分钟内有效" : "已过期")) : ""
                                color: root.plan && fmt.planFresh(root.plan.at || 0) ? pal.ok : pal.warn
                                font.pixelSize: 11
                            }
                            Pill {
                                visible: !!(root.plan && ((root.plan.safety && root.plan.safety.motionActions) || []).length > 0)
                                text: root.plan && root.plan.safety && root.plan.safety.motionActions ? ("含 " + root.plan.safety.motionActions.length + " 个运动动作") : ""
                                tone: "orange"
                            }
                        }
                    }
                }

                // ---------------- robot tab ----------------
                ColumnLayout {
                    visible: root.tab === 1
                    Layout.fillWidth: true
                    spacing: 8
                    KVRow { Layout.fillWidth: true; key: "机器人"; value: root.active && root.active.robot ? root.active.robot.host : "未连接"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "SSH 用户"; value: root.active && root.active.robot ? root.active.robot.user : "—"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "端口"; value: root.active && root.active.robot ? String(root.active.robot.port) : "—"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "代理"; value: root.active && root.active.robot && root.active.robot.proxy ? root.active.robot.proxy : "—"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "服务端会话"; value: root.active && root.active.serverId ? (String(root.active.serverId).slice(0, 8) + "…") : "未创建"; mono: true }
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
                    Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }
                    Text {
                        Layout.fillWidth: true
                        text: "机器人地址只保存在本次客户端进程内存，不写磁盘、不进知识库。"
                        color: pal.faint
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                    Row {
                        spacing: 6
                        Btn {
                            text: root.active && root.active.robot ? "更换地址" : "连接机器人"
                            kind: "secondary"
                            small: true
                            onClicked: app.open_connect()
                        }
                        Btn {
                            visible: root.active && root.active.robot !== null && root.active !== null && root.active.robot !== undefined
                            text: "断开"
                            kind: "ghost"
                            small: true
                            onClicked: app.request_disconnect()
                        }
                    }
                }

                // ---------------- rules tab ----------------
                ColumnLayout {
                    visible: root.tab === 2
                    Layout.fillWidth: true
                    spacing: 8
                    RowLayout {
                        Layout.fillWidth: true
                        Pill {
                            text: root.attention && root.attention.ok === true ? "已生效" : "已阻断"
                            tone: root.attention && root.attention.ok === true ? "accent" : "fail"
                            symbol: "shield"
                        }
                        Item { Layout.fillWidth: true }
                    }
                    KVRow { Layout.fillWidth: true; key: "规则文件"; value: root.attention && root.attention.path ? root.attention.path : "ATTENTION/ATTENTION.md"; mono: true }
                    KVRow { Layout.fillWidth: true; key: "SHA-256"; value: String((root.attention && root.attention.sha256) || "—").slice(0, 16); mono: true }
                    KVRow { Layout.fillWidth: true; key: "读取时间"; value: root.attention && root.attention.loadedAt ? fmt.dateTimeIso(root.attention.loadedAt) : "—" }
                    Callout {
                        visible: root.attention && (root.attention.error || "").length > 0
                        Layout.fillWidth: true
                        tone: "fail"
                        text: root.attention ? (root.attention.error || "") : ""
                    }
                    Text {
                        Layout.fillWidth: true
                        text: "ATTENTION 每次运行前都会由代码重新读取；文件缺失或为空时拒绝执行。"
                        color: pal.faint
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                    Btn { text: "查看完整安全规则"; kind: "secondary"; small: true; onClicked: app.navigate("safety") }
                    Btn { text: "重新读取"; kind: "ghost"; small: true; onClicked: app.load_attention() }
                }
            }
        }
    }
}
