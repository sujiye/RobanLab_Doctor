import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

Item {
    id: root
    objectName: "chatRoot"
    readonly property var st: app.stateStore.data
    readonly property var messages: st.activeMessages || []
    readonly property int logsCount: {
        var n = 0;
        var list = st.runList || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].status === "running") n += (list[i].logCount || 0);
        }
        return n;
    }
    readonly property int scrollKey: {
        var cards = 0;
        for (var i = 0; i < root.messages.length; i++) {
            var item = root.messages[i] || ({});
            if (item.type !== "model") continue;
            var msg = item.message || ({});
            cards += (msg.widgets || []).length + (msg.proposal ? 1 : 0);
        }
        return root.messages.length * 10000 + cards * 1000 + root.logsCount;
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Flickable {
            id: flick
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.preferredHeight: 0
            clip: true
            contentWidth: width
            contentHeight: col.implicitHeight + 36
            boundsBehavior: Flickable.StopAtBounds

            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

            Column {
                id: col
                x: Math.max(18, (flick.width - width) / 2)
                y: 18
                width: Math.min(900, flick.width - 36)
                spacing: 14

                Loader {
                    visible: root.messages.length === 0
                    width: col.width
                    sourceComponent: welcomeComp
                }
                Repeater {
                    // 用消息数量作为稳定模型：每次 state 刷新时只更新已有 delegate 的绑定，
                    // 避免整个 Repeater 销毁重建所有消息气泡（长对话/流式输出时会冻结 UI）。
                    model: root.messages.length
                    delegate: Loader {
                        id: msgLoader
                        required property int index
                        readonly property var cur: root.messages[index] || ({})
                        readonly property string mtype: cur.type || ""
                        width: col.width
                        sourceComponent: mtype === "user" ? userComp
                            : mtype === "notice" ? noticeComp
                            : mtype === "run" ? runComp
                            : mtype === "model" ? modelComp : null
                        onLoaded: {
                            if (!item) return;
                            if (msgLoader.mtype === "model") {
                                item.payload = Qt.binding(function() { return root.messages[msgLoader.index] || ({}); });
                            } else {
                                item.msg = Qt.binding(function() { return root.messages[msgLoader.index] || ({}); });
                            }
                        }
                    }
                }
            }
            onContentHeightChanged: scrollTimer.restart()
        }

        Composer {
            Layout.fillWidth: true
        }
    }

    Timer {
        id: scrollTimer
        interval: 30
        onTriggered: {
            flick.contentY = Math.max(0, flick.contentHeight - flick.height);
        }
    }
    onScrollKeyChanged: scrollTimer.restart()
    Connections {
        target: root
        function onMessagesChanged() { scrollTimer.restart(); }
    }

    Component { id: welcomeComp; Welcome { width: col.width } }
    Component { id: userComp; UserBubble {} }
    Component { id: noticeComp; NoticeBubble {} }
    Component { id: runComp; RunMessage {} }
    Component { id: modelComp; ModelMessage {} }
}
