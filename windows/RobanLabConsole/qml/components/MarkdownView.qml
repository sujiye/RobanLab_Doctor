import QtQuick
import QtQuick.Layouts

ColumnLayout {
    id: root
    property string source: ""
    spacing: 0
    Layout.fillWidth: true

    Text {
        Layout.fillWidth: true
        text: root.source
        textFormat: Text.MarkdownText
        color: pal.text
        linkColor: pal.blue
        font.pixelSize: 12
        lineHeight: 1.2
        wrapMode: Text.Wrap
        onLinkActivated: function(link) { Qt.openUrlExternally(link) }
    }
}
