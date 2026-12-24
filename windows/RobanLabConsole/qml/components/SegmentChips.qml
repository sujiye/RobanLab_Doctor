import QtQuick

Row {
    id: root
    property var options: []
    property string selection: ""
    signal selected(string key)
    spacing: 4

    function optKey(v) {
        if (v === null || v === undefined) return "";
        if (Array.isArray(v)) return String(v[0]);
        if (typeof v.length === "number" && typeof v !== "string") return String(v[0]);
        return String(v.key !== undefined ? v.key : "");
    }
    function optLabel(v) {
        if (v === null || v === undefined) return "";
        if (Array.isArray(v)) return String(v[1]);
        if (typeof v.length === "number" && typeof v !== "string") return String(v[1]);
        return String(v.label !== undefined ? v.label : "");
    }

    Repeater {
        model: root.options
        delegate: Rectangle {
            id: chip
            required property var modelData
            readonly property string key: root.optKey(modelData)
            readonly property string label: root.optLabel(modelData)
            readonly property bool active: root.selection === key
            implicitWidth: labelText.implicitWidth + 18
            implicitHeight: labelText.implicitHeight + 8
            width: implicitWidth
            height: implicitHeight
            radius: height / 2
            color: active ? pal.accent : pal.panel
            border.width: 1
            border.color: active ? pal.accent : pal.line

            Text {
                id: labelText
                anchors.centerIn: parent
                text: chip.label
                color: chip.active ? pal.accentInk : pal.muted
                font.pixelSize: 10
                font.weight: Font.DemiBold
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.selected(chip.key)
            }
        }
    }
}
