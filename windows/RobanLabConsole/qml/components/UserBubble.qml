import QtQuick
import QtQuick.Effects

Item {
    id: root
    property var msg: ({})
    width: parent ? parent.width : 0
    implicitHeight: bubble.implicitHeight
    height: implicitHeight

    Rectangle {
        id: bubble
        anchors.right: parent.right
        anchors.top: parent.top
        readonly property real maxW: Math.max(120, root.width - 120)
        readonly property real naturalW: Math.max(headerText.implicitWidth, bodyMetrics.advanceWidth) + 24
        implicitWidth: Math.min(maxW, naturalW)
        implicitHeight: col.implicitHeight + 18
        width: implicitWidth
        height: implicitHeight
        radius: 12
        color: pal.accent
        border.width: 1
        border.color: pal.accent
        layer.enabled: true
        layer.effect: MultiEffect {
            shadowEnabled: true
            shadowColor: Qt.rgba(pal.text.r, pal.text.g, pal.text.b, 0.10)
            shadowBlur: 0.45
            shadowVerticalOffset: 2
        }
        TextMetrics {
            id: bodyMetrics
            font: bodyText.font
            text: bodyText.text
        }
        Column {
            id: col
            x: 12; y: 9
            width: bubble.width - 24
            spacing: 3
            Text {
                id: headerText
                text: "你 · " + fmt.clock(root.msg.at || 0)
                color: Qt.rgba(pal.accentInk.r, pal.accentInk.g, pal.accentInk.b, 0.55)
                font.pixelSize: 11
                font.weight: Font.DemiBold
                font.letterSpacing: 0.6
            }
            SelectableText {
                id: bodyText
                width: parent.width
                text: root.msg.text || ""
                color: pal.accentInk
                font.pixelSize: 14
                selectionColor: pal.accentInk
                selectedTextColor: pal.accent
            }
        }
    }
}
