import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

Rectangle {
    id: root
    property string placeholder: "搜索…"
    property string text: ""
    signal edited(string text)
    signal accepted(string text)
    signal cleared()

    implicitHeight: 36
    radius: 8
    color: pal.panel
    border.width: 1
    border.color: input.activeFocus ? pal.lineStrong : pal.line

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: 10
        anchors.rightMargin: 8
        spacing: 8

        Icon {
            name: "magnifyingglass"
            color: pal.muted
            size: 13
            Layout.alignment: Qt.AlignVCenter
        }

        TextField {
            id: input
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignVCenter
            placeholderText: root.placeholder
            placeholderTextColor: pal.muted
            color: pal.text
            selectionColor: pal.accent
            selectedTextColor: pal.accentInk
            font.pixelSize: 14
            background: null
            padding: 0
            selectByMouse: true
            onTextEdited: root.edited(text)
            onAccepted: root.accepted(text)
        }

        Rectangle {
            id: clearBtn
            visible: input.text.length > 0
            implicitWidth: 24
            implicitHeight: 24
            radius: 12
            color: clearMouse.containsMouse ? pal.panelAlt : "transparent"
            Layout.alignment: Qt.AlignVCenter

            Icon {
                anchors.centerIn: parent
                name: "xmark"
                color: pal.muted
                size: 12
            }

            MouseArea {
                id: clearMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                    input.text = "";
                    root.edited("");
                    root.cleared();
                    input.forceActiveFocus();
                }
            }
        }
    }

    Connections {
        target: root
        function onTextChanged() { if (input.text !== root.text) input.text = root.text; }
    }
    Component.onCompleted: input.text = root.text
}
