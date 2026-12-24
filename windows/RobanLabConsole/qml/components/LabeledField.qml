import QtQuick
import QtQuick.Layouts

ColumnLayout {
    id: root
    property string label: ""
    default property alias contentData: inner.data
    spacing: 4
    Layout.fillWidth: true

    Text {
        text: root.label
        color: pal.muted
        font.pixelSize: 10
        font.weight: Font.DemiBold
    }
    ColumnLayout {
        id: inner
        Layout.fillWidth: true
        spacing: 0
    }
}
