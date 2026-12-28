import QtQuick
import QtQuick.Layouts

ColumnLayout {
    id: root
    property string source: ""
    spacing: 0
    Layout.fillWidth: true

    SelectableText {
        Layout.fillWidth: true
        text: root.source
        markdown: true
        color: pal.text
        font.pixelSize: 14
    }
}
