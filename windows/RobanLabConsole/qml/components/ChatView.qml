import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

Item {
    id: root
    objectName: "chatRoot"
    readonly property var st: app.state
    readonly property var active: st.activeSession || null
    readonly property var messages: active ? (active.messages || []) : []
    readonly property int logsCount: {
        var runs = st.runs || {};
        var n = 0;
        for (var id in runs) {
            if (runs[id] && runs[id].status === "running") n += (runs[id].logs || []).length;
        }
        return n;
    }
    readonly property int scrollKey: messages.length * 1000 + logsCount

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
                    model: root.messages
                    delegate: Loader {
                        id: msgLoader
                        required property var modelData
                        readonly property string mtype: modelData.type || ""
                        width: col.width
                        sourceComponent: mtype === "user" ? userComp
                            : mtype === "notice" ? noticeComp
                            : mtype === "run" ? runComp
                            : mtype === "model" ? modelComp : null
                        onLoaded: {
                            if (!item) return;
                            if (msgLoader.mtype === "model") {
                                item.payload = Qt.binding(function() { return msgLoader.modelData; });
                            } else {
                                item.msg = Qt.binding(function() { return msgLoader.modelData; });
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
