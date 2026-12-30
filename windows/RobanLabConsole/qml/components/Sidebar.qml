import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

Rectangle {
    id: root
    color: pal.panel

    readonly property var st: app.stateStore.data
    readonly property var routes: [
        { id: "inspect", title: "检测与标定", symbol: "activity" },
        { id: "kb", title: "知识库", symbol: "book" },
        { id: "reports", title: "报告", symbol: "doc.text" },
        { id: "fleet", title: "实验室台账", symbol: "network" }
    ]
    property string contextSessionId: ""

    function routeActive(itemId) {
        var r = root.st.route || "";
        if (itemId === "inspect") return r === "motion" || r === "diagnosis" || r === "calibration";
        return r === itemId;
    }

    function badge(page) {
        if (page === "kb") {
            var kb = root.st.kb;
            if (kb && kb.summary && kb.summary.cases !== undefined && kb.summary.cases !== null) return String(kb.summary.cases);
            if (root.st.status && root.st.status.counts && root.st.status.counts.kbCases !== undefined) return String(root.st.status.counts.kbCases);
            return "";
        }
        if (page === "reports") {
            var n = (root.st.reports && root.st.reports.length) ? root.st.reports.length : ((root.st.status && root.st.status.counts && root.st.status.counts.reports) || 0);
            return n > 0 ? String(n) : "";
        }
        if (page === "fleet") {
            var sm = root.st.fleetSummary || ({});
            var total = (sm.total !== undefined && sm.total !== null) ? Number(sm.total) : ((root.st.fleetRobots || []).length);
            return total > 0 ? String(total) : "";
        }
        return "";
    }
    function statusColor(status) {
        if (status === "running") return pal.accent;
        if (status === "failed") return pal.red;
        if (status === "completed") return pal.ok;
        return pal.faint;
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // header
        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: 12
            spacing: 8
            RowLayout {
                spacing: 8
                Rectangle {
                    width: 26; height: 26; radius: 6; color: pal.accent
                    Text {
                        anchors.centerIn: parent
                        text: "R"
                        color: pal.accentInk
                        font.pixelSize: 17
                        font.weight: Font.Black
                    }
                }
                ColumnLayout {
                    spacing: 0
                    Text {
                        text: "ROBANLAB DOCTOR"
                        color: pal.text
                        font.pixelSize: 14
                        font.weight: Font.Black
                        font.letterSpacing: 0.5
                    }
                    Text {
                        text: "桌面诊断控制台"
                        color: pal.muted
                        font.pixelSize: 12
                    }
                }
                Item { Layout.fillWidth: true }
            }
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: 30
                radius: 8
                color: newBtnMouse.pressed ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.75) : pal.accent
                border.width: 1
                border.color: pal.accent
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    spacing: 5
                    Icon { name: "plus"; color: pal.accentInk; size: 11 }
                    Text { text: "新建诊断会话"; color: pal.accentInk; font.pixelSize: 14; font.weight: Font.DemiBold }
                    Item { Layout.fillWidth: true }
                    Text { text: "Ctrl+N"; color: Qt.rgba(pal.accentInk.r, pal.accentInk.g, pal.accentInk.b, 0.68); font.pixelSize: 11; font.family: "Consolas" }
                }
                MouseArea {
                    id: newBtnMouse
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: app.create_session()
                }
            }
        }
        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

        // sessions
        Text {
            text: "会话"
            color: pal.faint
            font.pixelSize: 12
            font.weight: Font.DemiBold
            font.letterSpacing: 1
            Layout.leftMargin: 12
            Layout.rightMargin: 12
            Layout.topMargin: 10
            Layout.bottomMargin: 4
        }
        ScrollView {
            id: sessionScroll
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(240, sessionCol.implicitHeight + 6)
            Layout.maximumHeight: 240
            clip: true
            contentWidth: availableWidth
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            Column {
                id: sessionCol
                x: 6
                width: sessionScroll.availableWidth - 12
                spacing: 2
                Repeater {
                    model: (root.st.sessions || []).length
                    delegate: Rectangle {
                        id: row
                        required property int index
                        readonly property var sessionItem: (root.st.sessions || [])[index] || ({})
                        readonly property bool active: sessionItem.id === root.st.activeSessionID
                        width: sessionCol.width
                        height: 42
                        radius: 6
                        color: active ? pal.panelAlt : (rowMouse.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.5) : "transparent")
                        Rectangle {
                            visible: row.active
                            x: 0; y: 4
                            width: 2; height: parent.height - 8
                            radius: 1
                            color: pal.accent
                        }
                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 8
                            anchors.rightMargin: 6
                            spacing: 7
                            Rectangle {
                                width: 6; height: 6; radius: 3
                                color: root.statusColor(row.sessionItem.status || "idle")
                                Layout.alignment: Qt.AlignTop
                                Layout.topMargin: 6
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 1
                                Text {
                                    Layout.fillWidth: true
                                    text: row.sessionItem.title || "新的诊断会话"
                                    color: pal.text
                                    font.pixelSize: 14
                                    font.weight: row.active ? Font.DemiBold : Font.Normal
                                    elide: Text.ElideRight
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: fmt.relative(row.sessionItem.updatedAt || 0) + (row.sessionItem.robot ? " · 已连接" : "")
                                    color: pal.faint
                                    font.pixelSize: 12
                                    elide: Text.ElideRight
                                }
                            }
                        }
                        MouseArea {
                            id: rowMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            acceptedButtons: Qt.LeftButton | Qt.RightButton
                            cursorShape: Qt.PointingHandCursor
                            onClicked: function(mouse) {
                                if (mouse.button === Qt.RightButton) {
                                    root.contextSessionId = row.sessionItem.id;
                                    contextMenu.x = mouse.x;
                                    contextMenu.y = mouse.y;
                                    contextMenu.open();
                                } else {
                                    app.select_session(row.sessionItem.id);
                                }
                            }
                        }
                    }
                }
            }
        }
        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

        // pages
        Text {
            text: "工作区"
            color: pal.faint
            font.pixelSize: 12
            font.weight: Font.DemiBold
            font.letterSpacing: 1
            Layout.leftMargin: 12
            Layout.rightMargin: 12
            Layout.topMargin: 10
            Layout.bottomMargin: 4
        }
        Column {
            Layout.fillWidth: true
            spacing: 0
            Repeater {
                model: root.routes
                delegate: Rectangle {
                    id: navItem
                    required property var modelData
                    readonly property bool active: root.routeActive(navItem.modelData.id)
                    width: root.width
                    height: 30
                    color: "transparent"
                    Rectangle {
                        x: 6; y: 2
                        width: parent.width - 12; height: parent.height - 4
                        radius: 6
                        color: navItem.active ? pal.panelAlt : (navMouse.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.45) : "transparent")
                    }
                    Row {
                        anchors.left: parent.left
                        anchors.leftMargin: 12
                        anchors.right: parent.right
                        anchors.rightMargin: 12
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 8
                        Icon { name: navItem.modelData.symbol; color: pal.text; size: 11; width: 16; anchors.verticalCenter: parent.verticalCenter }
                        Text {
                            text: navItem.modelData.title
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: navItem.active ? Font.DemiBold : Font.Normal
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Item { width: Math.max(0, parent.width - 16 - 8 - 90); height: 1 }
                        Text {
                            visible: root.badge(navItem.modelData.id) !== ""
                            text: root.badge(navItem.modelData.id)
                            color: pal.muted
                            font.pixelSize: 12
                            font.family: "Consolas"
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    MouseArea {
                        id: navMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.navigate(navItem.modelData.id)
                    }
                }
            }
        }
        Item { Layout.fillHeight: true }
        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

        // footer
        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: 12
            spacing: 6
            RowLayout {
                spacing: 6
                Rectangle { width: 6; height: 6; radius: 3; color: root.st.connectedToServer ? pal.ok : pal.red }
                Text {
                    text: root.st.connectedToServer ? "本地服务已连接" : "本地服务未连接"
                    color: pal.muted
                    font.pixelSize: 12
                }
                Item { Layout.fillWidth: true }
                Text {
                    Layout.maximumWidth: 120
                    text: String(root.st.serverBase || "").replace("http://", "").replace("https://", "")
                    color: pal.faint
                    font.pixelSize: 11
                    font.family: "Consolas"
                    elide: Text.ElideRight
                }
            }
            RowLayout {
                spacing: 6
                Btn { iconName: root.st.settings.theme === "light" ? "moon" : "sun.max"; kind: "ghost"; small: true; onClicked: app.toggle_theme() }
                Btn { iconName: "gearshape"; kind: "ghost"; small: true; onClicked: app.open_sheet("settings") }
                Btn {
                    text: "操作安全须知"
                    iconName: "shield"
                    kind: root.st.route === "safety" ? "secondary" : "ghost"
                    small: true
                    onClicked: app.navigate("safety")
                }
                Item { Layout.fillWidth: true }
                Text { text: "v2.0"; color: pal.faint; font.pixelSize: 11; font.family: "Consolas" }
            }
        }
    }

    Menu {
        id: contextMenu
        MenuItem {
            text: "删除会话"
            onTriggered: if (root.contextSessionId) app.delete_session(root.contextSessionId)
        }
        background: Rectangle {
            implicitWidth: 140
            color: pal.panel
            border.width: 1
            border.color: pal.line
            radius: 6
        }
    }
}
