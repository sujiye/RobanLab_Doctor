import QtQuick
import QtQuick.Controls

ComboBox {
    id: root
    property var options: []
    property string currentKey: ""
    signal picked(string key)

    model: root.options
    textRole: "label"
    valueRole: "key"
    readonly property int popupItemCount: popupList.count
    readonly property real popupImplicitHeight: popup.implicitHeight
    readonly property bool invalidSelection: root.currentIndex < 0 && String(root.currentKey || "").length > 0

    implicitHeight: 32
    implicitWidth: 160
    font.pixelSize: 13
    font.family: Qt.application.font.family
    hoverEnabled: true

    function optKey(i) {
        var list = root.options || [];
        var v = (i >= 0 && i < list.length) ? list[i] : null;
        if (v === null || v === undefined) return "";
        return String(v.key !== undefined ? v.key : v);
    }
    function optLabel(i) {
        var list = root.options || [];
        var v = (i >= 0 && i < list.length) ? list[i] : null;
        if (v === null || v === undefined) return "";
        return String(v.label !== undefined ? v.label : v);
    }

    currentIndex: {
        var list = root.options || [];
        var k = String(root.currentKey !== undefined && root.currentKey !== null ? root.currentKey : "");
        for (var i = 0; i < list.length; i++) if (root.optKey(i) === k) return i;
        if (k.length > 0) return -1;
        return list.length > 0 ? 0 : -1;
    }
    onActivated: function (index) {
        var list = root.options || [];
        if (index >= 0 && index < list.length) root.picked(root.optKey(index));
    }

    background: Rectangle {
        radius: 8
        color: pal.panel
        border.width: 1
        border.color: root.invalidSelection ? pal.warn : (root.activeFocus ? pal.accentFg : pal.lineStrong)
    }
    contentItem: Text {
        id: mainLabel
        leftPadding: 10
        rightPadding: 28
        text: root.currentIndex >= 0
              ? root.optLabel(root.currentIndex)
              : (root.invalidSelection ? ("选项已失效 (" + root.currentKey + ")") : "请选择")
        color: root.invalidSelection ? pal.warn : (root.currentIndex >= 0 ? pal.text : pal.faint)
        font: root.font
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }
    ToolTip.visible: root.hovered && mainLabel.truncated
    ToolTip.text: mainLabel.text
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
        width: Math.max(0, popupList.width - (popupScroll.visible ? 12 : 0))
        height: 30
        leftPadding: 10
        rightPadding: 10
        highlighted: root.highlightedIndex === del.index
        contentItem: Text {
            id: delText
            text: root.optLabel(del.index)
            color: del.index === root.currentIndex ? pal.accentInk : pal.text
            font.pixelSize: 13
            font.family: Qt.application.font.family
            verticalAlignment: Text.AlignVCenter
            elide: Text.ElideRight
        }
        ToolTip.visible: del.hovered && delText.truncated
        ToolTip.text: delText.text
        background: Rectangle {
            radius: 5
            color: del.index === root.currentIndex
                   ? pal.accent
                   : ((del.highlighted || del.hovered) ? pal.panelAlt : pal.panel)
        }
    }
    popup: Popup {
        y: root.height + 4
        width: root.width
        implicitHeight: Math.min(Math.max((root.options || []).length, 1) * 30 + 8, 260)
        padding: 4
        contentItem: ListView {
            id: popupList
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            boundsMovement: Flickable.StopAtBounds
            implicitHeight: Math.min(Math.max((root.options || []).length, 1) * 30, 252)
            model: root.popup.visible ? root.delegateModel : null
            currentIndex: root.highlightedIndex
            ScrollBar.vertical: ScrollBar { id: popupScroll; policy: ScrollBar.AsNeeded }
        }
        background: Rectangle {
            radius: 8
            color: pal.panel
            border.width: 1
            border.color: pal.line
        }
    }
}
