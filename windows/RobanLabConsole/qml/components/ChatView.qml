import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

Item {
    id: root
    objectName: "chatRoot"
    readonly property var st: app.stateStore.data
    readonly property var messages: L.list(st.activeMessages)
    readonly property bool isEmpty: root.messages.length === 0
    readonly property int logsCount: {
        var n = 0;
        var list = L.list(st.runList);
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
            cards += L.list(msg.widgets).length + (msg.proposal ? 1 : 0);
        }
        return root.messages.length * 10000 + cards * 1000 + root.logsCount;
    }

    property bool stickToBottom: true
    property int lastMsgCount: 0

    function isNearBottom() {
        if (flick.contentHeight <= flick.height + 16) return true;
        return (flick.contentY + flick.height) >= (flick.contentHeight - 72);
    }

    function scrollToBottomNow() {
        root.stickToBottom = true;
        flick.contentY = Math.max(0, flick.contentHeight - flick.height);
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.preferredHeight: 0

            Flickable {
                id: flick
                anchors.fill: parent
                clip: true
                contentWidth: width
                contentHeight: col.implicitHeight + 44
                boundsBehavior: Flickable.StopAtBounds
                boundsMovement: Flickable.StopAtBounds

                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                onContentYChanged: {
                    if (flick.moving || flick.dragging || !scrollTimer.running) {
                        root.stickToBottom = root.isNearBottom();
                    }
                }
                onContentHeightChanged: {
                    if (root.stickToBottom) scrollTimer.restart();
                }

                Column {
                    id: col
                    // 详情栏收起时铺满主内容区（右侧不再留对称空白）；展开详情栏时保留 1080px 阅读宽度并居中。
                    readonly property bool inspectorOpen: root.st.inspectorVisible === true
                    readonly property real availW: Math.max(320, flick.width - 48)
                    readonly property real outerW: root.inspectorOpen
                        ? (root.isEmpty ? Math.min(1080, availW) : Math.min(1380, availW))
                        : availW
                    readonly property real proseW: root.inspectorOpen ? Math.min(1080, outerW) : outerW
                    x: root.inspectorOpen ? Math.max(24, (flick.width - width) / 2) : 24
                    y: 22
                    width: outerW
                    spacing: 16

                    Loader {
                        visible: root.isEmpty
                        active: root.isEmpty
                        width: col.proseW
                        sourceComponent: welcomeComp
                    }

                    Repeater {
                        // 用消息数量作为稳定模型：避免长对话/流式输出时反复重建所有气泡
                        model: root.messages.length
                        delegate: Loader {
                            id: msgLoader
                            required property int index
                            readonly property var cur: root.messages[index] || ({})
                            readonly property string mtype: cur.type || ""
                            readonly property bool wideCard: mtype === "run" || mtype === "inspection"
                            width: wideCard ? col.outerW : col.proseW
                            sourceComponent: mtype === "user" ? userComp
                                : mtype === "notice" ? noticeComp
                                : mtype === "run" ? runComp
                                : mtype === "inspection" ? inspectionComp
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
            }

            // 用户向上翻阅历史时，不强制拉回底部，而是提供「回到最新消息」按钮
            Rectangle {
                visible: !root.isEmpty && !root.stickToBottom && flick.contentHeight > flick.height + 80
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 14
                implicitWidth: jumpRow.implicitWidth + 24
                implicitHeight: 36
                radius: 18
                color: pal.panel
                border.width: 1
                border.color: pal.lineStrong
                z: 10
                Row {
                    id: jumpRow
                    anchors.centerIn: parent
                    spacing: 6
                    Icon { name: "arrow.down"; color: pal.text; size: 13; anchors.verticalCenter: parent.verticalCenter }
                    Text { text: "回到最新消息"; color: pal.text; font.pixelSize: 13; font.weight: Font.DemiBold; anchors.verticalCenter: parent.verticalCenter }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.scrollToBottomNow()
                }
            }
        }

        Composer {
            Layout.fillWidth: true
        }
    }

    Timer {
        id: scrollTimer
        interval: 30
        onTriggered: {
            if (root.stickToBottom) {
                flick.contentY = Math.max(0, flick.contentHeight - flick.height);
            }
        }
    }
    onScrollKeyChanged: {
        if (root.stickToBottom) scrollTimer.restart();
    }
    onMessagesChanged: {
        var count = root.messages.length;
        if (count > root.lastMsgCount) {
            var last = root.messages[count - 1];
            if (last && (last.type === "user" || last.type === "run" || last.type === "inspection")) {
                root.stickToBottom = true;
            }
        }
        root.lastMsgCount = count;
        if (root.stickToBottom) scrollTimer.restart();
    }

    Component { id: welcomeComp; Welcome { width: col.proseW } }
    Component { id: userComp; UserBubble {} }
    Component { id: noticeComp; NoticeBubble {} }
    Component { id: runComp; RunMessage {} }
    Component { id: inspectionComp; InspectionCard {} }
    Component { id: modelComp; ModelMessage {} }
}
