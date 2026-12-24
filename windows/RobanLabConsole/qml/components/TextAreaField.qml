import QtQuick
import QtQuick.Controls

Rectangle {
    id: root
    property string text: ""
    property string placeholder: ""
    property bool mono: false
    property int fontSize: 12
    property real minHeight: 64
    signal edited(string text)

    implicitHeight: root.minHeight
    radius: 8
    color: pal.panel
    border.width: 1
    border.color: area.activeFocus ? pal.lineStrong : pal.line

    ScrollView {
        anchors.fill: parent
        anchors.margins: 6
        clip: true
        TextArea {
            id: area
            placeholderText: root.placeholder
            placeholderTextColor: pal.faint
            color: pal.text
            selectionColor: pal.accent
            selectedTextColor: pal.accentInk
            font.pixelSize: root.fontSize
            font.family: root.mono ? "Consolas" : ""
            wrapMode: TextArea.Wrap
            background: null
            padding: 0
            selectByMouse: true
            onTextChanged: if (activeFocus && text !== root.text) root.edited(text)
        }
    }
    Connections {
        target: root
        function onTextChanged() {
            if (area.text !== root.text) area.text = root.text;
        }
    }
    Component.onCompleted: area.text = root.text
}
