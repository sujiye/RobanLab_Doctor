import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

Rectangle {
    id: root
    property string placeholder: "搜索…"
    property string text: ""
    signal edited(string text)
    implicitHeight: 28
    radius: 8
    color: pal.panel
    border.width: 1
    border.color: input.activeFocus ? pal.lineStrong : pal.line

    Row {
        anchors.fill: parent
        anchors.leftMargin: 8
        anchors.rightMargin: 8
        spacing: 5
        Icon {
            name: "magnifyingglass"
            color: pal.faint
            size: 10
            anchors.verticalCenter: parent.verticalCenter
        }
        TextField {
            id: input
            width: parent.width - 15
            anchors.verticalCenter: parent.verticalCenter
            placeholderText: root.placeholder
            placeholderTextColor: pal.faint
            color: pal.text
            selectionColor: pal.accent
            selectedTextColor: pal.accentInk
            font.pixelSize: 12
            background: null
            padding: 0
            selectByMouse: true
            onTextEdited: root.edited(text)
        }
    }
    Connections {
        target: root
        function onTextChanged() { if (input.text !== root.text) input.text = root.text; }
    }
    Component.onCompleted: input.text = root.text
}
