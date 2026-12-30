import QtQuick

Item {
    id: root
    property string key: ""
    property string value: ""
    property bool mono: false
    height: Math.max(keyText.implicitHeight, valueText.implicitHeight)

    Text {
        id: keyText
        width: 92
        text: root.key
        color: pal.muted
        font.pixelSize: 14
        wrapMode: Text.Wrap
        anchors.left: parent.left
        anchors.top: parent.top
    }
    Text {
        id: valueText
        anchors.left: keyText.right
        anchors.leftMargin: 10
        anchors.right: parent.right
        anchors.top: parent.top
        text: root.value
        color: pal.text
        font.pixelSize: 14
        font.family: root.mono ? "Consolas" : Qt.application.font.family
        wrapMode: Text.Wrap
    }
}
