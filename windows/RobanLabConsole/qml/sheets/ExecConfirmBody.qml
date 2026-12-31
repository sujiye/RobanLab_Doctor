import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var ec: st.execConfirm || ({})
    readonly property string command: ec ? String(ec.command || "") : ""
    readonly property string reason: ec ? String(ec.reason || "") : ""
    readonly property bool ack: ec ? ec.ack === true : false
    readonly property bool busy: ec ? ec.busy === true : false
    readonly property bool done: ec ? ec.done === true : false
    readonly property var result: (ec && ec.result) ? ec.result : null
    readonly property string errorText: ec ? String(ec.error || "") : ""
    clip: true
    contentWidth: availableWidth
    contentHeight: contentCol.implicitHeight + 32
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
    Component.onCompleted: {
        if (contentItem && contentItem.boundsBehavior !== undefined) {
            contentItem.boundsBehavior = Flickable.StopAtBounds
            contentItem.boundsMovement = Flickable.StopAtBounds
        }
    }

    ColumnLayout {
        id: contentCol
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        Callout {
            Layout.fillWidth: true
            tone: "fail"
            symbol: "exclamationmark.triangle"
            text: "这是一条高风险命令，请确认已理解命令内容与影响范围后再执行；如涉及运动或状态切换，请先确认机器人已支撑稳固且现场监护人与急停就绪。"
        }

        PanelBox {
            Layout.fillWidth: true
            padding: 12
            spacing: 8
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 2; name: "terminal"; color: pal.orange; size: 13 }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2
                    Text { Layout.fillWidth: true; text: "将要执行的机器人命令（原样）"; color: pal.text; font.pixelSize: 13; font.weight: Font.Bold }
                    Text {
                        Layout.fillWidth: true
                        text: scroll.reason.length > 0 ? ("模型理由：" + scroll.reason) : "模型未填写理由"
                        color: pal.muted
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
                Pill { text: "高危确认"; tone: "orange" }
            }
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: cmdCol.implicitHeight + 16
                radius: 6
                color: pal.terminalBg
                border.width: 1
                border.color: pal.line
                ColumnLayout {
                    id: cmdCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.leftMargin: 8
                    anchors.rightMargin: 8
                    anchors.topMargin: 8
                    spacing: 2
                    SelectableText {
                        Layout.fillWidth: true
                        text: scroll.command.length > 0 ? scroll.command : "（空）"
                        color: pal.terminalText
                        font.pixelSize: 13
                        font.family: "Consolas"
                        selectionColor: pal.accent
                        selectedTextColor: pal.terminalBg
                    }
                }
            }
            Text {
                Layout.fillWidth: true
                text: "确认后将在当前已连接机器人上执行一次，执行完成后在下方显示输出。"
                color: pal.faint
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
        }

        CheckLine {
            checked: scroll.ack
            enabled: !scroll.busy && !scroll.done
            title: "我已阅读上述命令，并确认由我个人批准执行这一次"
            subtitle: "批准仅对本次命令有效，执行完成后在下方显示输出。"
            onToggled: function (value) { app.set_exec_ack(value) }
        }

        Callout {
            visible: scroll.busy
            Layout.fillWidth: true
            tone: "info"
            symbol: "clock"
            text: "正在机器人上执行已批准的命令…"
        }

        Callout {
            visible: scroll.errorText.length > 0
            Layout.fillWidth: true
            tone: "fail"
            symbol: "xmark.circle"
            text: scroll.errorText
        }

        PanelBox {
            visible: scroll.result !== null
            Layout.fillWidth: true
            padding: 12
            spacing: 8
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Icon { name: "checkmark.circle"; color: pal.ok; size: 13 }
                Text { text: "执行结果"; color: pal.text; font.pixelSize: 13; font.weight: Font.Bold }
                Item { Layout.fillWidth: true }
                Pill {
                    text: scroll.result && scroll.result.exitCode !== undefined && scroll.result.exitCode !== null ? ("退出码 " + scroll.result.exitCode) : "已完成"
                    tone: (scroll.result && scroll.result.ok === true) ? "ok" : "warn"
                }
            }
            Rectangle {
                visible: scroll.result !== null
                Layout.fillWidth: true
                implicitHeight: Math.min(320, outCol.implicitHeight + 16)
                radius: 6
                color: pal.terminalBg
                border.width: 1
                border.color: pal.line
                clip: true
                Flickable {
                    id: outFlick
                    anchors.fill: parent
                    anchors.margins: 8
                    contentWidth: width
                    contentHeight: outCol.implicitHeight
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    boundsMovement: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                    ColumnLayout {
                        id: outCol
                        width: outFlick.width
                        spacing: 4
                        SelectableText {
                            Layout.fillWidth: true
                            visible: String((scroll.result && scroll.result.stdout) || "").length > 0
                            text: scroll.result && scroll.result.stdout ? String(scroll.result.stdout) : ""
                            color: pal.terminalText
                            font.pixelSize: 12
                            font.family: "Consolas"
                            selectionColor: pal.accent
                            selectedTextColor: pal.terminalBg
                        }
                        SelectableText {
                            Layout.fillWidth: true
                            visible: String((scroll.result && scroll.result.stderr) || "").length > 0
                            text: scroll.result && scroll.result.stderr ? String(scroll.result.stderr) : ""
                            color: "#FF8A7A"
                            font.pixelSize: 12
                            font.family: "Consolas"
                            selectionColor: pal.accent
                            selectedTextColor: pal.terminalBg
                        }
                        SelectableText {
                            Layout.fillWidth: true
                            visible: String((scroll.result && scroll.result.note) || "").length > 0
                            text: scroll.result && scroll.result.note ? String(scroll.result.note) : ""
                            color: pal.faint
                            font.pixelSize: 12
                            selectionColor: pal.accent
                            selectedTextColor: pal.terminalBg
                        }
                    }
                }
            }
        }
    }
}
