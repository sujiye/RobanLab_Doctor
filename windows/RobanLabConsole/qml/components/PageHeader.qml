import QtQuick
import QtQuick.Layouts

RowLayout {
    id: root
    property string kicker: ""
    property string title: ""
    property string desc: ""
    default property alias trailingData: trailing.data
    spacing: 12
    Layout.fillWidth: true

    ColumnLayout {
        Layout.fillWidth: true
        spacing: 4
        Rectangle {
            implicitWidth: kickerText.implicitWidth + 12
            implicitHeight: kickerText.implicitHeight + 4
            radius: 4
            color: pal.accent
            Text {
                id: kickerText
                anchors.centerIn: parent
                text: root.kicker.toUpperCase()
                color: pal.accentInk
                font.pixelSize: 11
                font.weight: Font.Bold
                font.letterSpacing: 1.6
            }
        }
        Text {
            Layout.fillWidth: true
            text: root.title
            color: pal.text
            font.pixelSize: 26
            font.weight: Font.Black
        }
        Text {
            Layout.maximumWidth: 640
            Layout.fillWidth: true
            text: root.desc
            color: pal.muted
            font.pixelSize: 13
            lineHeight: 1.18
            wrapMode: Text.Wrap
        }
    }
    Item {
        id: trailing
        Layout.alignment: Qt.AlignTop
        Layout.preferredWidth: childrenRect.width
        Layout.preferredHeight: childrenRect.height
    }
}
