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
    implicitHeight: col.implicitHeight + 20
    radius: 8
    color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.06)
    border.width: 1
    border.color: Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.30)

    ColumnLayout {
        id: col
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 10
        anchors.rightMargin: 10
        anchors.topMargin: 10
        spacing: 6
        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            Pill {
                text: root.proposal.label || root.proposal.action || ""
                tone: root.proposal.safe === false ? "orange" : "violet"
                symbol: root.proposal.safe === false ? "exclamationmark.triangle" : "sparkles"
            }
            Item { Layout.fillWidth: true }
            Text { text: "模型只提议，不执行"; color: pal.faint; font.pixelSize: 11 }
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
                Text {
                    text: "将要执行的命令（需人工确认后才执行）"
                    color: pal.faint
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
            font.pixelSize: 12
            font.family: "Consolas"
        }
        Text {
            visible: (root.proposal.targetPath || "").length > 0
            Layout.fillWidth: true
            text: "目标脚本：" + (root.proposal.targetPath || "") + (root.proposal.robot ? " · 设备 " + root.proposal.robot : "")
            color: pal.muted
            font.pixelSize: 12
            font.family: "Consolas"
            wrapMode: Text.Wrap
            maximumLineCount: 2
            elide: Text.ElideMiddle
        }
        Text {
            visible: root.isCodeRepair && root.editCount > 0
            Layout.fillWidth: true
            text: "模型建议 " + root.editCount + " 处替换（写入前会先展示 Diff 预览）"
            color: pal.faint
            font.pixelSize: 12
        }
        Btn {
            text: root.proposal.button || "执行"
            iconName: root.proposal.safe === false ? "checkmark.shield" : "play"
            kind: root.proposal.safe === false ? "amber" : "primary"
            small: true
            onClicked: app.run_proposal(root.proposal)
        }
        Text {
            Layout.fillWidth: true
            text: root.isCodeRepair
                  ? "按钮只会生成只读 Diff 预览；写入前还需再次确认，模型不会直接改文件。"
                  : (root.isExecConfirm
                     ? "按钮会打开人工确认弹窗；只有你勾选确认后才执行这一次。"
                     : "按钮会进入客户端安全流程（连接/计划/审批）；模型不会自动运行。")
            color: pal.faint
            font.pixelSize: 11
            wrapMode: Text.Wrap
        }
    }
}
