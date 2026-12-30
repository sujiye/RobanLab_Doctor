import QtQuick
import QtQuick.Layouts

PanelBox {
    id: root
    property var payload: ({})
    readonly property var msg: payload.message || ({})
    property bool thinkingOpen: false

    // 缓存与展示相关的字段：state 每次刷新都会把 payload 变成新的 QVariantMap，
    // 只有内容真正变化时才更新下面的属性，避免未变化的消息反复做 Markdown/文本重排。
    property string textValue: ""
    property string thinkingValue: ""
    property bool streamingNow: false
    property string errorValue: ""
    property var toolsList: []
    property var toolsSig: ""
    property var noticesList: []
    property var noticesSig: ""
    property var widgetsList: []
    property var widgetsSig: ""
    property var proposalObj: null
    property var proposalSig: ""
    property var payloadRef: null

    function syncFromPayload() {
        var p = root.payload;
        var m = (p && p.message) || ({});
        // 同一个 message 字典在 Python 侧原地修改；若引用未变且只是 state 刷新，直接跳过。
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

        var tools = m.tools || [];
        var toolSig = JSON.stringify(tools);
        if (toolSig !== root.toolsSig) {
            root.toolsSig = toolSig;
            root.toolsList = tools;
        }
        var notices = m.notices || [];
        var noticeSig = JSON.stringify(notices);
        if (noticeSig !== root.noticesSig) {
            root.noticesSig = noticeSig;
            root.noticesList = notices;
        }
        var widgets = m.widgets || [];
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
    padding: 12
    spacing: 8

    RowLayout {
        Layout.fillWidth: true
        spacing: 6
        Icon { name: "sparkles"; color: pal.violet; size: 11 }
        Text {
            text: "模型"
            color: pal.muted
            font.pixelSize: 12
            font.weight: Font.DemiBold
            font.letterSpacing: 0.6
        }
        Spinner { visible: root.streamingNow; size: 10; color: pal.violet }
        Item { Layout.fillWidth: true }
        Btn {
            visible: root.streamingNow
            text: "停止"
            kind: "ghost"
            small: true
            onClicked: app.stop_model_chat()
        }
    }

    // thinking
    ColumnLayout {
        visible: root.thinkingValue.length > 0
        Layout.fillWidth: true
        spacing: 4
        Item {
            Layout.preferredWidth: 96
            Layout.preferredHeight: 20
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: "思维过程"
                color: pal.faint
                font.pixelSize: 12
                font.weight: Font.Medium
            }
            MouseArea {
                anchors.fill: parent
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

    // tools
    Rectangle {
        visible: root.toolsList.length > 0
        Layout.fillWidth: true
        implicitHeight: toolsCol.implicitHeight + 16
        radius: 6
        color: pal.panelAlt
        ColumnLayout {
            id: toolsCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 8
            anchors.rightMargin: 8
            anchors.topMargin: 8
            spacing: 3
            Repeater {
                model: root.toolsList
                delegate: RowLayout {
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: 5
                    Icon {
                        name: modelData.ok === null || modelData.ok === undefined ? "circle.dotted" : (modelData.ok ? "checkmark.circle" : "xmark.circle")
                        color: modelData.ok === null || modelData.ok === undefined ? pal.faint : (modelData.ok ? pal.ok : pal.red)
                        size: 9
                    }
                    Text { text: modelData.label || modelData.name || ""; color: pal.muted; font.pixelSize: 12; font.family: "Consolas" }
                    Text {
                        visible: (modelData.summary || "").length > 0
                        Layout.fillWidth: true
                        text: modelData.summary ? ("· " + modelData.summary) : ""
                        color: pal.faint
                        font.pixelSize: 12
                        elide: Text.ElideRight
                    }
                }
            }
        }
    }

    // text：流式输出期间按纯文本渲染（避免每个 token 都重新解析 Markdown），结束后再做 Markdown 排版。
    SelectableText {
        visible: root.textValue.length > 0
        Layout.fillWidth: true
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
            color: pal.faint
            font.pixelSize: 12
        }
    }

    Callout {
        visible: root.errorValue.length > 0
        Layout.fillWidth: true
        tone: "fail"
        text: root.errorValue
    }
}
