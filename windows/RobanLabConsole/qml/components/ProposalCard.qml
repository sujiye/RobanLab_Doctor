import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    property var proposal: ({})
    readonly property bool isCodeRepair: proposal && proposal.action === "code_repair"
    readonly property bool isMotionTest: proposal && proposal.action === "motion_test"
    readonly property bool isExecConfirm: proposal && proposal.action === "exec_confirm"
    readonly property string commandText: proposal ? String(proposal.command || "") : ""
    readonly property int editCount: {
        var e = proposal ? proposal.edits : null;
        if (!e) return 0;
        return e.length !== undefined ? Number(e.length) : 0;
    }
    Layout.fillWidth: true
    implicitHeight: col.implicitHeight + 32
    radius: 10
    color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.06)
    border.width: 1
    border.color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.30)

    ColumnLayout {
        id: col
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 16
        anchors.rightMargin: 16
        anchors.topMargin: 16
        spacing: 10
        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Pill {
                text: root.proposal.label || root.proposal.action || ""
                tone: root.proposal.safe === false ? "orange" : "violet"
                symbol: root.proposal.safe === false ? "exclamationmark.triangle" : "sparkles"
            }
            Item { Layout.fillWidth: true }
            Text { text: "建议操作"; color: pal.muted; font.pixelSize: 12 }
        }
        SelectableText {
            visible: (root.proposal.reason || "").length > 0
            Layout.fillWidth: true
            text: root.proposal.reason || ""
            color: pal.text
            font.pixelSize: 14
        }
        Rectangle {
            visible: root.isExecConfirm && root.commandText.length > 0
            Layout.fillWidth: true
            implicitHeight: cmdCol.implicitHeight + 20
            radius: 8
            color: pal.terminalBg
            border.width: 1
            border.color: pal.line
            ColumnLayout {
                id: cmdCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.leftMargin: 12
                anchors.rightMargin: 12
                anchors.topMargin: 10
                spacing: 4
                Text {
                    text: "待确认执行的命令"
                    color: pal.muted
                    font.pixelSize: 12
                }
                SelectableText {
                    Layout.fillWidth: true
                    text: root.commandText
                    color: pal.terminalText
                    font.pixelSize: 13
                    font.family: "Consolas"
                    selectionColor: pal.accent
                    selectedTextColor: pal.terminalBg
                }
            }
        }
        Text {
            visible: root.isMotionTest && !!(root.proposal && (root.proposal.testId || (root.proposal.params && root.proposal.params.testId)))
            Layout.fillWidth: true
            text: "推荐运动用例：" + String((root.proposal && (root.proposal.testId || (root.proposal.params && root.proposal.params.testId))) || "")
            color: pal.muted
            font.pixelSize: 13
            font.family: "Consolas"
        }
        Text {
            visible: (root.proposal.targetPath || "").length > 0
            Layout.fillWidth: true
            text: "目标脚本：" + (root.proposal.targetPath || "") + (root.proposal.robot ? " · 设备 " + root.proposal.robot : "")
            color: pal.muted
            font.pixelSize: 13
            font.family: "Consolas"
            wrapMode: Text.Wrap
            maximumLineCount: 2
            elide: Text.ElideMiddle
        }
        Text {
            visible: root.isCodeRepair && root.editCount > 0
            Layout.fillWidth: true
            text: "已准备 " + root.editCount + " 处代码修改，点击后可查看完整 Diff 预览。"
            color: pal.muted
            font.pixelSize: 13
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            Btn {
                text: root.proposal.button || "继续"
                iconName: root.proposal.safe === false ? "checkmark.shield" : "play"
                kind: root.proposal.safe === false ? "amber" : "primary"
                onClicked: app.run_proposal(root.proposal)
            }
            Text {
                Layout.fillWidth: true
                text: root.isCodeRepair
                      ? "先预览差异，确认后再写入并做静态检查。"
                      : (root.isExecConfirm
                         ? "打开确认窗口，批准后再执行该命令。"
                         : "进入对应流程继续处理。")
                color: pal.muted
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
        }
    }
}
