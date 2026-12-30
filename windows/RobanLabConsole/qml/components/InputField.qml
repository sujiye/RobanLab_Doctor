import QtQuick
import QtQuick.Controls

Rectangle {
    id: root
    property string text: ""
    property string placeholder: ""
    property bool mono: false
    property int fontSize: 14
    property bool password: false
    property bool readOnly: false
    signal edited(string text)
    signal accepted()

    implicitHeight: input.implicitHeight + 12
    radius: 8
    color: pal.panel
    border.width: 1
    border.color: input.activeFocus ? pal.accentFg : pal.lineStrong

    TextField {
        id: input
        anchors.fill: parent
        anchors.leftMargin: 8
        anchors.rightMargin: 8
        placeholderText: root.placeholder
        placeholderTextColor: pal.faint
        color: pal.text
        selectionColor: pal.accent
        selectedTextColor: pal.accentInk
        font.pixelSize: root.fontSize
        font.family: root.mono ? "Consolas" : Qt.application.font.family
        echoMode: root.password ? TextInput.Password : TextInput.Normal
        readOnly: root.readOnly
        selectByMouse: true
        background: null
        leftPadding: 0
        rightPadding: 0
        topPadding: 0
        bottomPadding: 0
        verticalAlignment: TextInput.AlignVCenter
        onTextEdited: root.edited(text)
        onAccepted: root.accepted()
    }
    Connections {
        target: root
        function onTextChanged() {
            if (input.text !== root.text) input.text = root.text;
        }
    }
    Component.onCompleted: input.text = root.text
}
