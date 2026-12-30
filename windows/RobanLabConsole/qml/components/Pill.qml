import QtQuick

Rectangle {
    id: root
    property string text: ""
    property string tone: "muted"
    property string symbol: ""
    property bool uppercase: false
    property real maxTextWidth: 0

    function toneColor(name) {
        switch (name) {
        case "ok": case "success": return pal.ok;
        case "warn": case "amber": return pal.warn;
        case "fail": case "red": return pal.red;
        case "unknown": case "blue": return pal.blue;
        case "violet": return pal.violet;
        case "orange": return pal.orange;
        case "accent": return pal.accent;
        default: return pal.muted;
        }
    }
    readonly property color tc: toneColor(tone)
    readonly property color fg: tone === "accent" ? pal.accentInk : tc
    readonly property color bgColor: tone === "accent" ? pal.accent : (tone === "muted" ? pal.panelAlt : Qt.rgba(tc.r, tc.g, tc.b, 0.10))
    readonly property color bdColor: tone === "accent" ? pal.accent : (tone === "muted" ? pal.line : Qt.rgba(tc.r, tc.g, tc.b, 0.35))

    implicitWidth: row.implicitWidth + 16
    implicitHeight: row.implicitHeight + 6
    width: implicitWidth
    height: implicitHeight
    radius: height / 2
    color: bgColor
    border.width: 0.8
    border.color: bdColor

    Row {
        id: row
        anchors.centerIn: parent
        spacing: 4
        Icon {
            visible: root.symbol.length > 0
            name: root.symbol
            color: root.fg
            size: 9
            anchors.verticalCenter: parent.verticalCenter
        }
        Text {
            text: root.uppercase ? root.text.toUpperCase() : root.text
            color: root.fg
            font.pixelSize: 12
            font.weight: Font.DemiBold
            font.letterSpacing: 0.3
            width: root.maxTextWidth > 0 ? Math.min(implicitWidth, root.maxTextWidth) : implicitWidth
            elide: root.maxTextWidth > 0 ? Text.ElideRight : Text.ElideNone
            anchors.verticalCenter: parent.verticalCenter
        }
    }
}
