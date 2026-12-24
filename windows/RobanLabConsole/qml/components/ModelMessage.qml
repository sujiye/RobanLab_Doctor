import QtQuick
import QtQuick.Layouts

PanelBox {
    id: root
    property var payload: ({})
    readonly property var msg: payload.message || ({})
    property bool thinkingOpen: false
    width: parent ? parent.width : 0
    padding: 12
    spacing: 8

    RowLayout {
        Layout.fillWidth: true
        spacing: 6
        Icon { name: "sparkles"; color: pal.violet; size: 11 }
        Text {
            text: "模型"
            color: pal.muted
            font.pixelSize: 10
            font.weight: Font.DemiBold
            font.letterSpacing: 0.6
        }
        Spinner { visible: root.msg.streaming === true; size: 10; color: pal.violet }
        Item { Layout.fillWidth: true }
        Btn {
            visible: root.msg.streaming === true
            text: "停止"
            kind: "ghost"
            small: true
            onClicked: app.stop_model_chat()
        }
    }

    // thinking
    ColumnLayout {
        visible: (root.msg.thinking || "").length > 0
        Layout.fillWidth: true
        spacing: 4
        Item {
            Layout.preferredWidth: 80
            Layout.preferredHeight: 16
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: "思维过程"
                color: pal.faint
                font.pixelSize: 10
                font.weight: Font.Medium
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.thinkingOpen = !root.thinkingOpen
            }
        }
        Text {
            visible: root.thinkingOpen
            Layout.fillWidth: true
            text: root.msg.thinking || ""
            color: pal.muted
            font.pixelSize: 11
            wrapMode: Text.Wrap
        }
    }

    // tools
    Rectangle {
        visible: (root.msg.tools || []).length > 0
        Layout.fillWidth: true
        implicitHeight: toolsCol.implicitHeight + 16
        radius: 6
        color: pal.panelAlt
        ColumnLayout {
            id: toolsCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 8
            anchors.rightMargin: 8
            anchors.topMargin: 8
            spacing: 3
            Repeater {
                model: root.msg.tools || []
                delegate: RowLayout {
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: 5
                    Icon {
                        name: modelData.ok === null || modelData.ok === undefined ? "circle.dotted" : (modelData.ok ? "checkmark.circle" : "xmark.circle")
                        color: modelData.ok === null || modelData.ok === undefined ? pal.faint : (modelData.ok ? pal.ok : pal.red)
                        size: 9
                    }
                    Text { text: modelData.label || modelData.name || ""; color: pal.muted; font.pixelSize: 10; font.family: "Consolas" }
                    Text {
                        visible: (modelData.summary || "").length > 0
                        Layout.fillWidth: true
                        text: modelData.summary ? ("· " + modelData.summary) : ""
                        color: pal.faint
                        font.pixelSize: 10
                        elide: Text.ElideRight
                    }
                }
            }
        }
    }

    // text
    Text {
        visible: (root.msg.text || "").length > 0
        Layout.fillWidth: true
        text: root.msg.text || ""
        textFormat: Text.MarkdownText
        color: pal.text
        font.pixelSize: 12
        lineHeight: 1.2
        wrapMode: Text.Wrap
    }

    ProposalCard {
        visible: root.msg.proposal !== null && root.msg.proposal !== undefined
        proposal: root.msg.proposal || ({})
    }

    Repeater {
        model: root.msg.notices || []
        delegate: Text {
            required property var modelData
            Layout.fillWidth: true
            text: modelData
            color: pal.faint
            font.pixelSize: 10
            wrapMode: Text.Wrap
        }
    }

    Callout {
        visible: (root.msg.error || "").length > 0
        Layout.fillWidth: true
        tone: "fail"
        text: root.msg.error || ""
    }
}
