import QtQuick
import QtQuick.Effects

Rectangle {
    id: root
    property real radius: 10
    property color fillColor: pal.panel
    property color strokeColor: pal.line
    property real strokeWidth: 1
    property bool shadow: true
    property real shadowOpacity: 0.08
    default property alias contentData: content.data
    color: "transparent"

    Rectangle {
        id: bg
        anchors.fill: parent
        radius: root.radius
        color: root.fillColor
        border.width: root.strokeWidth
        border.color: root.strokeColor
        layer.enabled: root.shadow
        layer.effect: MultiEffect {
            shadowEnabled: true
            shadowColor: Qt.rgba(pal.text.r, pal.text.g, pal.text.b, root.shadowOpacity)
            shadowBlur: 0.62
            shadowVerticalOffset: 4
            shadowHorizontalOffset: 0
        }
    }
    Item {
        id: content
        anchors.fill: parent
        z: 1
    }
}
