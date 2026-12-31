import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

Rectangle {
    id: root
    color: pal.panel

    readonly property var st: app.stateStore.data
    readonly property var routes: [
        { id: "inspect", title: "标准运动", symbol: "activity" },
        { id: "kb", title: "课程知识库", symbol: "book" },
        { id: "fleet", title: "实验室台账", symbol: "network" },
        { id: "reports", title: "诊断报告", symbol: "doc.text" }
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
            var n = L.list(root.st.reports).length || ((root.st.status && root.st.status.counts && root.st.status.counts.reports) || 0);
            return n > 0 ? String(n) : "";
        }
        if (page === "fleet") {
            var sm = root.st.fleetSummary || ({});
            var total = (sm.total !== undefined && sm.total !== null) ? Number(sm.total) : L.list(root.st.fleetRobots).length;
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

    function sessionSub(item) {
        var rel = fmt.relative(item.updatedAt || 0);
        if (item.isDemo === true) return rel + " · 演示";
        var robots = L.list(item.robots);
        if (robots.length > 1) return rel + " · " + robots.length + " 台设备";
        if (item.robot) {
            var rid = item.robot.id || item.robot.robotId || item.robot.alias || "";
            return rel + " · " + (rid ? String(rid) : "已连接");
        }
        return rel;
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // 顶部品牌与新建会话
        ColumnLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 16
            Layout.rightMargin: 16
            Layout.topMargin: 16
            Layout.bottomMargin: 14
            spacing: 12

            RowLayout {
                Layout.fillWidth: true
                spacing: 10
                Rectangle {
                    width: 36; height: 36; radius: 9; color: pal.accent
                    Text {
                        anchors.centerIn: parent
                        text: "R"
                        color: pal.accentInk
                        font.pixelSize: 20
                        font.weight: Font.Black
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2
                    Text {
                        Layout.fillWidth: true
                        text: "RobanLab Doctor"
                        color: pal.text
                        font.pixelSize: 16
                        font.weight: Font.Black
                        elide: Text.ElideRight
                    }
                    Text {
                        Layout.fillWidth: true
                        text: "机器人实验诊断助手"
                        color: pal.muted
                        font.pixelSize: 13
                        elide: Text.ElideRight
                    }
                }
            }

            Rectangle {
                Layout.fillWidth: true
                implicitHeight: 44
                radius: 10
                color: newBtnMouse.pressed ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.78) : pal.accent
                border.width: 1
                border.color: pal.accent
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    spacing: 8
                    Icon { name: "plus"; color: pal.accentInk; size: 15 }
                    Text {
                        text: "新建诊断会话"
                        color: pal.accentInk
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                    }
                    Item { Layout.fillWidth: true }
                    Text {
                        text: "Ctrl+N"
                        color: Qt.rgba(pal.accentInk.r, pal.accentInk.g, pal.accentInk.b, 0.72)
                        font.pixelSize: 12
                        font.family: "Consolas"
                    }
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

        // 最近会话（占满剩余可滚动空间）
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 16
            Layout.rightMargin: 16
            Layout.topMargin: 14
            Layout.bottomMargin: 6
            Text {
                text: "诊断会话"
                color: pal.muted
                font.pixelSize: 13
                font.weight: Font.DemiBold
            }
            Item { Layout.fillWidth: true }
            Text {
                text: String(L.list(root.st.sessions).length)
                color: pal.muted
                font.pixelSize: 12
                font.family: "Consolas"
            }
        }

        ScrollView {
            id: sessionScroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 120
            clip: true
            contentWidth: availableWidth
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
            Component.onCompleted: {
                if (contentItem && contentItem.boundsBehavior !== undefined) {
                    contentItem.boundsBehavior = Flickable.StopAtBounds
                    contentItem.boundsMovement = Flickable.StopAtBounds
                }
            }
            Column {
                id: sessionCol
                x: 8
                width: Math.max(0, sessionScroll.availableWidth - 16)
                spacing: 4
                Repeater {
                    model: L.list(root.st.sessions).length
                    delegate: Rectangle {
                        id: row
                        required property int index
                        readonly property var sessionItem: L.list(root.st.sessions)[index] || ({})
                        readonly property bool active: sessionItem.id === root.st.activeSessionID && root.st.route === "chat"
                        width: sessionCol.width
                        height: 54
                        radius: 8
                        color: active ? pal.panelAlt : (rowMouse.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.55) : "transparent")
                        border.width: active ? 1 : 0
                        border.color: pal.line
                        Rectangle {
                            visible: row.active
                            x: 0; y: 8
                            width: 3; height: parent.height - 16
                            radius: 1.5
                            color: pal.accent
                        }
                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 12
                            anchors.rightMargin: 10
                            spacing: 9
                            Rectangle {
                                width: 8; height: 8; radius: 4
                                color: root.statusColor(row.sessionItem.status || "idle")
                                Layout.alignment: Qt.AlignTop
                                Layout.topMargin: 12
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 3
                                Text {
                                    Layout.fillWidth: true
                                    text: row.sessionItem.title || "新的诊断会话"
                                    color: pal.text
                                    font.pixelSize: 14
                                    font.weight: row.active ? Font.DemiBold : Font.Medium
                                    elide: Text.ElideRight
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: root.sessionSub(row.sessionItem)
                                    color: pal.muted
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

        // 专业工作区
        Text {
            text: "工作区"
            color: pal.muted
            font.pixelSize: 13
            font.weight: Font.DemiBold
            Layout.leftMargin: 16
            Layout.rightMargin: 16
            Layout.topMargin: 12
            Layout.bottomMargin: 6
        }

        Column {
            Layout.fillWidth: true
            Layout.bottomMargin: 10
            spacing: 2
            Repeater {
                model: root.routes
                delegate: Rectangle {
                    id: navItem
                    required property var modelData
                    readonly property bool active: root.routeActive(navItem.modelData.id)
                    readonly property string badgeText: root.badge(navItem.modelData.id)
                    width: root.width
                    height: 42
                    color: "transparent"
                    Rectangle {
                        x: 8; y: 2
                        width: parent.width - 16; height: parent.height - 4
                        radius: 8
                        color: navItem.active ? pal.panelAlt : (navMouse.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.5) : "transparent")
                        border.width: navItem.active ? 1 : 0
                        border.color: pal.line
                    }
                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 18
                        anchors.rightMargin: 18
                        spacing: 10
                        Icon {
                            name: navItem.modelData.symbol
                            color: navItem.active ? pal.accentFg : pal.text
                            size: 16
                        }
                        Text {
                            Layout.fillWidth: true
                            text: navItem.modelData.title
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: navItem.active ? Font.DemiBold : Font.Medium
                            elide: Text.ElideRight
                        }
                        Rectangle {
                            visible: navItem.badgeText !== ""
                            implicitWidth: Math.max(24, badgeLbl.implicitWidth + 12)
                            implicitHeight: 22
                            radius: 11
                            color: navItem.active ? pal.bg : pal.panelAlt
                            border.width: 1
                            border.color: pal.line
                            Text {
                                id: badgeLbl
                                anchors.centerIn: parent
                                text: navItem.badgeText
                                color: pal.muted
                                font.pixelSize: 12
                                font.family: "Consolas"
                            }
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

        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

        // 底部服务状态与清晰带字工具区
        ColumnLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 14
            Layout.rightMargin: 14
            Layout.topMargin: 12
            Layout.bottomMargin: 12
            spacing: 10

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Rectangle {
                    width: 8; height: 8; radius: 4
                    color: root.st.connectedToServer ? pal.ok : pal.red
                }
                Text {
                    Layout.fillWidth: true
                    text: root.st.connectedToServer ? "本地服务运行正常" : "本地服务未连接"
                    color: root.st.connectedToServer ? pal.muted : pal.red
                    font.pixelSize: 13
                    font.weight: Font.Medium
                    elide: Text.ElideRight
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: 6

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: 34
                    radius: 8
                    color: themeMouse.containsMouse ? pal.panelAlt : "transparent"
                    border.width: 1
                    border.color: pal.line
                    Row {
                        anchors.centerIn: parent
                        spacing: 5
                        Icon { name: root.st.settings.theme === "light" ? "moon" : "sun.max"; color: pal.text; size: 13; anchors.verticalCenter: parent.verticalCenter }
                        Text { text: root.st.settings.theme === "light" ? "深色" : "浅色"; color: pal.text; font.pixelSize: 13; font.weight: Font.Medium; anchors.verticalCenter: parent.verticalCenter }
                    }
                    MouseArea {
                        id: themeMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.toggle_theme()
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: 34
                    radius: 8
                    color: setMouse.containsMouse ? pal.panelAlt : "transparent"
                    border.width: 1
                    border.color: pal.line
                    Row {
                        anchors.centerIn: parent
                        spacing: 5
                        Icon { name: "gearshape"; color: pal.text; size: 13; anchors.verticalCenter: parent.verticalCenter }
                        Text { text: "设置"; color: pal.text; font.pixelSize: 13; font.weight: Font.Medium; anchors.verticalCenter: parent.verticalCenter }
                    }
                    MouseArea {
                        id: setMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.open_sheet("settings")
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: 34
                    radius: 8
                    color: root.st.route === "safety" ? pal.panelAlt : (safeMouse.containsMouse ? pal.panelAlt : "transparent")
                    border.width: 1
                    border.color: root.st.route === "safety" ? pal.lineStrong : pal.line
                    Row {
                        anchors.centerIn: parent
                        spacing: 5
                        Icon { name: "shield"; color: root.st.route === "safety" ? pal.accentFg : pal.text; size: 13; anchors.verticalCenter: parent.verticalCenter }
                        Text { text: "安全"; color: pal.text; font.pixelSize: 13; font.weight: Font.Medium; anchors.verticalCenter: parent.verticalCenter }
                    }
                    MouseArea {
                        id: safeMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.navigate("safety")
                    }
                }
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
            implicitWidth: 150
            color: pal.panel
            border.width: 1
            border.color: pal.line
            radius: 8
        }
    }
}
