import QtQuick
import QtQuick.Layouts

Item {
    id: root
    property bool checked: false
    property string title: ""
    property string subtitle: ""
    signal toggled(bool value)
    Layout.fillWidth: true
    implicitWidth: Math.max(120, box.width + 7 + textCol.implicitWidth)
    implicitHeight: Math.max(box.height, textCol.implicitHeight)
    opacity: enabled ? 1 : 0.5

    Rectangle {
        id: box
        width: 15
        height: 15
        radius: 3
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.topMargin: 1
        color: root.checked ? pal.accent : pal.panel
        border.width: 1
        border.color: root.checked ? pal.accent : pal.lineStrong
        Icon {
            visible: root.checked
            anchors.centerIn: parent
            name: "checkmark"
            color: pal.accentInk
            size: 10
        }
    }
    Column {
        id: textCol
        anchors.left: box.right
        anchors.leftMargin: 7
        anchors.right: parent.right
        anchors.top: parent.top
        spacing: 1
        Text {
            width: parent.width
            text: root.title
            color: pal.text
            font.pixelSize: 14
            font.weight: Font.DemiBold
            wrapMode: Text.Wrap
        }
        Text {
            visible: root.subtitle.length > 0
            width: parent.width
            text: root.subtitle
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }
    MouseArea {
        anchors.fill: parent
        enabled: root.enabled
        cursorShape: Qt.PointingHandCursor
        onClicked: root.toggled(!root.checked)
    }
}
