import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

PanelBox {
    id: root
    readonly property bool inspectorOpen: {
        var d = app.stateStore.data || ({});
        return d.inspectorVisible === true;
    }
    property var payload: ({})
    readonly property var msg: payload.message || ({})
    property bool thinkingOpen: false

    property string textValue: ""
    property string thinkingValue: ""
    property bool streamingNow: false
    property string errorValue: ""
    property var toolsList: []
    property string toolsSig: ""
    property var noticesList: []
    property string noticesSig: ""
    property var widgetsList: []
    property string widgetsSig: ""
    property var proposalObj: null
    property string proposalSig: ""
    property var payloadRef: null

    function syncFromPayload() {
        var p = root.payload;
        var m = (p && p.message) || ({});
        if (p === root.payloadRef) return;
        root.payloadRef = p;

        var t = String(m.text || "");
        if (t !== root.textValue) root.textValue = t;
        var th = String(m.thinking || "");
        if (th !== root.thinkingValue) root.thinkingValue = th;
        var st = m.streaming === true;
        if (st !== root.streamingNow) root.streamingNow = st;
        var er = String(m.error || "");
        if (er !== root.errorValue) root.errorValue = er;

        var tools = L.list(m.tools);
        var toolSig = JSON.stringify(tools);
        if (toolSig !== root.toolsSig) {
            root.toolsSig = toolSig;
            root.toolsList = tools;
        }
        var notices = L.list(m.notices);
        var noticeSig = JSON.stringify(notices);
        if (noticeSig !== root.noticesSig) {
            root.noticesSig = noticeSig;
            root.noticesList = notices;
        }
        var widgets = L.list(m.widgets);
        var widgetSig = JSON.stringify(widgets);
        if (widgetSig !== root.widgetsSig) {
            root.widgetsSig = widgetSig;
            root.widgetsList = widgets;
        }
        var prop = m.proposal || null;
        var propSig = prop ? JSON.stringify(prop) : "";
        if (propSig !== root.proposalSig) {
            root.proposalSig = propSig;
            root.proposalObj = prop;
        }
    }

    onPayloadChanged: syncFromPayload()
    Component.onCompleted: syncFromPayload()

    width: parent ? parent.width : 0
    padding: 16
    spacing: 12

    RowLayout {
        Layout.fillWidth: true
        spacing: 8
        Icon { name: "sparkles"; color: pal.violet; size: 14 }
        Text {
            text: "RobanLab 助手"
            color: pal.muted
            font.pixelSize: 13
            font.weight: Font.DemiBold
        }
        Spinner { visible: root.streamingNow; size: 12; color: pal.violet }
        Item { Layout.fillWidth: true }
        Btn {
            visible: root.streamingNow
            text: "停止回复"
            kind: "secondary"
            small: true
            onClicked: app.stop_model_chat()
        }
    }

    // 思维过程
    ColumnLayout {
        visible: root.thinkingValue.length > 0
        Layout.fillWidth: true
        spacing: 6
        Rectangle {
            implicitWidth: thinkRow.implicitWidth + 16
            implicitHeight: 28
            radius: 6
            color: thinkMouse.containsMouse ? pal.panelAlt : "transparent"
            Row {
                id: thinkRow
                anchors.centerIn: parent
                spacing: 5
                Icon { name: root.thinkingOpen ? "chevron.down" : "chevron.right"; color: pal.muted; size: 11; anchors.verticalCenter: parent.verticalCenter }
                Text {
                    text: root.thinkingOpen ? "收起分析过程" : "查看分析过程"
                    color: pal.muted
                    font.pixelSize: 13
                    font.weight: Font.Medium
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            MouseArea {
                id: thinkMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.thinkingOpen = !root.thinkingOpen
            }
        }
        SelectableText {
            visible: root.thinkingOpen
            Layout.fillWidth: true
            text: root.thinkingValue
            color: pal.muted
            font.pixelSize: 13
        }
    }

    // 工具调用过程
    Rectangle {
        visible: root.toolsList.length > 0
        Layout.fillWidth: true
        implicitHeight: toolsCol.implicitHeight + 20
        radius: 8
        color: pal.panelAlt
        border.width: 1
        border.color: pal.line
        ColumnLayout {
            id: toolsCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 12
            anchors.rightMargin: 12
            anchors.topMargin: 10
            spacing: 6
            Repeater {
                model: root.toolsList
                delegate: RowLayout {
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: 7
                    Icon {
                        name: modelData.ok === null || modelData.ok === undefined ? "circle.dotted" : (modelData.ok ? "checkmark.circle" : "xmark.circle")
                        color: modelData.ok === null || modelData.ok === undefined ? pal.muted : (modelData.ok ? pal.ok : pal.red)
                        size: 13
                    }
                    Text {
                        text: modelData.label || modelData.name || ""
                        color: pal.text
                        font.pixelSize: 13
                        font.weight: Font.Medium
                    }
                    Text {
                        visible: (modelData.summary || "").length > 0
                        Layout.fillWidth: true
                        text: modelData.summary ? ("· " + modelData.summary) : ""
                        color: pal.muted
                        font.pixelSize: 13
                        elide: Text.ElideRight
                    }
                }
            }
        }
    }

    // 正文（流式期间纯文本，完成后 Markdown 渲染；宽屏下限制正文行宽增强可读性）
    SelectableText {
        visible: root.textValue.length > 0
        Layout.fillWidth: true
        Layout.maximumWidth: root.inspectorOpen ? 940 : 100000
        text: root.textValue
        markdown: !root.streamingNow
        color: pal.text
        font.pixelSize: 14
    }

    Repeater {
        model: root.widgetsList
        delegate: ChatWidget {
            required property var modelData
            widget: modelData
        }
    }

    ProposalCard {
        visible: root.proposalObj !== null
        proposal: root.proposalObj || ({})
    }

    Repeater {
        model: root.noticesList
        delegate: SelectableText {
            required property var modelData
            Layout.fillWidth: true
            text: modelData
            color: pal.muted
            font.pixelSize: 13
        }
    }

    Callout {
        visible: root.errorValue.length > 0
        Layout.fillWidth: true
        tone: "fail"
        text: root.errorValue
    }
}
