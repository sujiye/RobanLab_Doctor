import QtQuick

Row {
    id: root
    property string symbol: ""
    property string text: ""
    spacing: 6

    Icon {
        visible: root.symbol.length > 0
        name: root.symbol
        color: pal.muted
        size: 11
        anchors.verticalCenter: parent.verticalCenter
    }
    Text {
        text: root.text.toUpperCase()
        color: pal.muted
        font.pixelSize: 11
        font.weight: Font.DemiBold
        font.letterSpacing: 0.8
        anchors.verticalCenter: parent.verticalCenter
    }
}
