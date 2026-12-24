import QtQuick
import QtQuick.Layouts

Column {
    id: root
    property string symbol: "circle"
    property string title: ""
    property string detail: ""
    Layout.fillWidth: true
    spacing: 6
    Item { width: 1; height: 22 }
    Item {
        width: parent.width
        height: 22
        Icon { anchors.centerIn: parent; name: root.symbol; color: pal.faint; size: 22 }
    }
    Text {
        width: parent.width
        horizontalAlignment: Text.AlignHCenter
        text: root.title
        color: pal.muted
        font.pixelSize: 12
        font.weight: Font.DemiBold
    }
    Text {
        width: parent.width
        horizontalAlignment: Text.AlignHCenter
        text: root.detail
        color: pal.faint
        font.pixelSize: 10
        wrapMode: Text.Wrap
    }
    Item { width: 1; height: 22 }
}
