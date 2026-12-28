import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    property string label: ""
    property string value: ""
    property string sub: ""
    Layout.fillWidth: true
    implicitHeight: col.implicitHeight + 20
    radius: 8
    color: pal.panel
    border.width: 1
    border.color: pal.line

    Column {
        id: col
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 10
        spacing: 2
        Text {
            text: root.label.toUpperCase()
            color: pal.faint
            font.pixelSize: 11
            font.weight: Font.DemiBold
            font.letterSpacing: 0.6
        }
        Text {
            text: root.value
            color: pal.text
            font.pixelSize: 22
            font.weight: Font.Bold
            font.family: "Consolas"
        }
        Text {
            width: parent.width
            text: root.sub
            color: pal.faint
            font.pixelSize: 11
            elide: Text.ElideRight
            wrapMode: Text.NoWrap
        }
    }
}
