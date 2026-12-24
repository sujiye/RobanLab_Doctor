import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    property var msg: ({})
    width: parent ? parent.width : 0
    implicitHeight: row.implicitHeight + 24
    height: implicitHeight
    radius: 10
    color: pal.panel
    border.width: 1
    border.color: pal.line

    Row {
        id: row
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 12
        anchors.rightMargin: 12
        anchors.topMargin: 12
        spacing: 8
        Icon { name: "sparkles"; color: pal.violet; size: 11; anchors.top: parent.top; anchors.topMargin: 2 }
        Text {
            width: parent.width - 19
            text: root.msg.text || ""
            color: pal.text
            font.pixelSize: 12
            lineHeight: 1.18
            wrapMode: Text.Wrap
        }
    }
}
