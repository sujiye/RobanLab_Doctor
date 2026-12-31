import QtQuick
import QtQuick.Controls

Rectangle {
    id: root
    property string text: ""
    property string placeholder: ""
    property bool mono: false
    property int fontSize: 14
    property real minHeight: 64
    signal edited(string text)

    implicitHeight: root.minHeight
    radius: 8
    color: pal.panel
    border.width: 1
    border.color: area.activeFocus ? pal.accentFg : pal.lineStrong

    ScrollView {
        anchors.fill: parent
        anchors.margins: 6
        clip: true
        Component.onCompleted: {
            if (contentItem && contentItem.boundsBehavior !== undefined) {
                contentItem.boundsBehavior = Flickable.StopAtBounds
                contentItem.boundsMovement = Flickable.StopAtBounds
            }
        }
        TextArea {
            id: area
            placeholderText: root.placeholder
            placeholderTextColor: pal.faint
            color: pal.text
            selectionColor: pal.accent
            selectedTextColor: pal.accentInk
            font.pixelSize: root.fontSize
            font.family: root.mono ? "Consolas" : Qt.application.font.family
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
