import QtQuick
import QtQuick.Controls

ComboBox {
    id: root
    property var options: []
    property string currentKey: ""
    signal picked(string key)

    implicitHeight: 32
    implicitWidth: 160
    font.pixelSize: 12
    font.family: "Segoe UI"
    hoverEnabled: true

    function optKey(i) {
        var v = (i >= 0 && i < root.options.length) ? root.options[i] : null;
        if (v === null || v === undefined) return "";
        return String(v.key !== undefined ? v.key : v);
    }
    function optLabel(i) {
        var v = (i >= 0 && i < root.options.length) ? root.options[i] : null;
        if (v === null || v === undefined) return "";
        return String(v.label !== undefined ? v.label : v);
    }

    currentIndex: {
        var k = String(root.currentKey);
        for (var i = 0; i < root.options.length; i++) if (root.optKey(i) === k) return i;
        return 0;
    }
    onActivated: function (index) {
        if (index >= 0 && index < root.options.length) root.picked(root.optKey(index));
    }

    background: Rectangle {
        radius: 8
        color: pal.panel
        border.width: 1
        border.color: root.activeFocus ? pal.lineStrong : pal.line
    }
    contentItem: Text {
        leftPadding: 10
        rightPadding: 28
        text: root.optLabel(root.currentIndex)
        color: pal.text
        font: root.font
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }
    indicator: Icon {
        x: root.width - width - 8
        y: (root.height - height) / 2
        name: "chevron.down"
        color: pal.muted
        size: 11
    }
    delegate: ItemDelegate {
        id: del
        required property int index
        width: root.width
        height: 30
        contentItem: Text {
            text: root.optLabel(del.index)
            color: del.index === root.currentIndex ? pal.accentInk : pal.text
            font.pixelSize: 12
            verticalAlignment: Text.AlignVCenter
            elide: Text.ElideRight
        }
        background: Rectangle {
            color: del.index === root.currentIndex ? pal.accent : (del.hovered ? pal.panelAlt : pal.panel)
        }
    }
    popup: Popup {
        y: root.height + 4
        width: root.width
        implicitHeight: Math.min(contentItem.implicitHeight + 8, 260)
        padding: 4
        contentItem: ListView {
            clip: true
            implicitHeight: contentHeight
            model: root.popup.visible ? root.delegateModel : null
            currentIndex: root.highlightedIndex
            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
        }
        background: Rectangle {
            radius: 8
            color: pal.panel
            border.width: 1
            border.color: pal.line
        }
    }
}
