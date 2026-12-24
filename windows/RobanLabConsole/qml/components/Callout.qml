import QtQuick

Rectangle {
    id: root
    property string tone: "info"
    property string text: ""
    property string symbol: ""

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
    readonly property string sym: symbol.length > 0 ? symbol : (tone === "ok" ? "checkmark.circle" : tone === "warn" ? "exclamationmark.triangle" : tone === "fail" ? "xmark.circle" : "info.circle")

    implicitHeight: row.implicitHeight + 20
    radius: 8
    color: Qt.rgba(tc.r, tc.g, tc.b, 0.08)
    border.width: 1
    border.color: Qt.rgba(tc.r, tc.g, tc.b, 0.30)

    Row {
        id: row
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 10
        anchors.rightMargin: 10
        anchors.topMargin: 10
        spacing: 7
        Icon {
            name: root.sym
            color: root.tc
            size: 11
            anchors.top: parent.top
            anchors.topMargin: 1
        }
        Text {
            width: parent.width - 18
            text: root.text
            textFormat: Text.MarkdownText
            color: pal.text
            font.pixelSize: 12
            lineHeight: 1.18
            wrapMode: Text.Wrap
        }
    }
}
