import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    property var proposal: ({})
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
            Text { text: "模型只提议，不执行"; color: pal.faint; font.pixelSize: 9 }
        }
        Text {
            visible: (root.proposal.reason || "").length > 0
            Layout.fillWidth: true
            text: root.proposal.reason || ""
            color: pal.text
            font.pixelSize: 12
            wrapMode: Text.Wrap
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
            text: "按钮会进入客户端安全流程（连接/计划/审批）；模型不会自动运行。"
            color: pal.faint
            font.pixelSize: 9
            wrapMode: Text.Wrap
        }
    }
}
