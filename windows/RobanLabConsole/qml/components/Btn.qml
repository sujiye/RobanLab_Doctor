import QtQuick
import QtQuick.Effects

Rectangle {
    id: root
    property string text: ""
    property string iconName: ""
    property string kind: "secondary"
    property bool small: false
    signal clicked()

    readonly property color fg: kind === "primary" ? pal.accentInk
        : kind === "amber" ? (pal.mode === "dark" ? pal.accentInk : "#ffffff")
        : kind === "blue" ? (pal.mode === "dark" ? pal.accentInk : "#ffffff")
        : kind === "violet" ? (pal.mode === "dark" ? pal.accentInk : "#ffffff")
        : kind === "danger" ? "#ffffff" : pal.text
    readonly property color bgColor: kind === "primary" ? pal.accent
        : kind === "amber" ? pal.orange
        : kind === "blue" ? pal.blue
        : kind === "violet" ? pal.violet
        : kind === "danger" ? (pal.mode === "dark" ? "#B83226" : pal.red)
        : kind === "secondary" ? pal.panel : "transparent"
    readonly property color bdColor: kind === "primary" ? pal.accent
        : kind === "amber" ? pal.orange
        : kind === "blue" ? pal.blue
        : kind === "violet" ? pal.violet
        : kind === "danger" ? (pal.mode === "dark" ? "#B83226" : pal.red)
        : kind === "secondary" ? pal.lineStrong : "transparent"
    readonly property real hpad: small ? 10 : 14
    readonly property real vpad: small ? 5 : 7
    readonly property real fs: small ? 13 : 14

    implicitWidth: row.implicitWidth + hpad * 2
    implicitHeight: row.implicitHeight + vpad * 2
    width: implicitWidth
    height: implicitHeight
    radius: small ? 6 : 8
    color: "transparent"
    opacity: enabled ? 1 : 0.42

    Rectangle {
        id: bg
        anchors.fill: parent
        radius: root.radius
        color: root.bgColor
        border.width: root.kind === "ghost" ? 0 : 1
        border.color: root.bdColor
        opacity: mouse.pressed ? 0.75 : 1
        layer.enabled: root.kind !== "ghost" && enabled
        layer.effect: MultiEffect {
            shadowEnabled: true
            shadowColor: Qt.rgba(pal.text.r, pal.text.g, pal.text.b, 0.10)
            shadowBlur: 0.45
            shadowVerticalOffset: 2
            shadowHorizontalOffset: 0
        }
    }

    Row {
        id: row
        anchors.centerIn: parent
        spacing: 5
        Icon {
            visible: root.iconName.length > 0
            name: root.iconName
            color: root.fg
            size: root.small ? 11 : 12
            anchors.verticalCenter: parent.verticalCenter
        }
        Text {
            visible: root.text.length > 0
            text: root.text
            color: root.fg
            font.pixelSize: root.fs
            font.weight: Font.DemiBold
            anchors.verticalCenter: parent.verticalCenter
        }
    }

    MouseArea {
        id: mouse
        anchors.fill: parent
        enabled: root.enabled
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.clicked()
    }
}
