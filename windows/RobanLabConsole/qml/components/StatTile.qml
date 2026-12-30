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
            text: root.label
            color: pal.muted
            font.pixelSize: 12
            font.weight: Font.DemiBold
        }
        Text {
            text: root.value
            color: pal.text
            font.pixelSize: 22
            font.weight: Font.Bold
            font.family: /^[0-9A-Za-z\s.%+\-\/:—]+$/.test(root.value) ? "Consolas" : Qt.application.font.family
        }
        Text {
            width: parent.width
            text: root.sub
            color: pal.faint
            font.pixelSize: 12
            elide: Text.ElideRight
            wrapMode: Text.NoWrap
        }
    }
}
