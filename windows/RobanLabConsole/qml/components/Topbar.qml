import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

Rectangle {
    id: root
    color: pal.panel

    readonly property var st: app.stateStore.data
    readonly property var active: st.activeSession || null
    readonly property var robot: active ? active.robot : null
    readonly property var robots: {
        var list = active ? L.list(active.robots) : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property var fleetRobots: L.list(st.fleetRobots)
    readonly property var unconnectedRecent: {
        var all = root.fleetRobots || [];
        var byId = {};
        for (var i = 0; i < all.length; i++) {
            var r = all[i];
            if (r && r.id) byId[String(r.id)] = r;
        }
        var hiddenList = (root.st.settings && root.st.settings.hiddenRecentIds)
            ? L.list(root.st.settings.hiddenRecentIds) : [];
        var hiddenSet = {};
        for (var h = 0; h < hiddenList.length; h++) {
            var hid = String(hiddenList[h] || "");
            if (hid) hiddenSet[hid] = true;
        }
        var connected = root.robots || [];
        function isConn(dev) {
            if (!dev) return false;
            for (var c = 0; c < connected.length; c++) {
                var cr = connected[c];
                if (!cr) continue;
                if (dev.id && (cr.id === dev.id || cr.robotId === dev.id)) return true;
                if (dev.host && cr.host === dev.host) return true;
            }
            return false;
        }
        var out = [];
        var seen = {};
        var prefIds = (root.st.settings && root.st.settings.recentRobotIds)
            ? L.list(root.st.settings.recentRobotIds) : [];
        for (var j = 0; j < prefIds.length && out.length < 4; j++) {
            var rid = String(prefIds[j] || "");
            if (rid && byId[rid] && !seen[rid] && !hiddenSet[rid] && !isConn(byId[rid])) {
                out.push(byId[rid]);
                seen[rid] = true;
            }
        }
        for (var k = 0; k < all.length && out.length < 4; k++) {
            var r2 = all[k];
            var rid2 = r2 && r2.id ? String(r2.id) : "";
            if (rid2 && !seen[rid2] && !hiddenSet[rid2] && !isConn(r2)) {
                out.push(r2);
                seen[rid2] = true;
            }
        }
        return out;
    }
    readonly property var model: st.modelStatus || null
    readonly property bool modelOn: !!(model && model.configured === true)
    readonly property var running: st.runningRun || null
    readonly property bool motionExecuting: !!(st.motion && (st.motion.executing === true || st.motion.resetting === true))
    readonly property bool inspectionMotionExecuting: !!(st.activeInspectionMotion && st.activeInspectionMotion.executing === true)
    readonly property bool anyMotionExecuting: motionExecuting || inspectionMotionExecuting
    readonly property bool deviceMenuOpen: deviceMenu.visible

    function closeDeviceMenu() {
        if (deviceMenu.visible) deviceMenu.close();
    }

    function openDeviceMenu() {
        if (root.st.sheet) return;
        var hostParent = deviceMenu.parent || root;
        var menuW = 316;
        var pt = robotBtn.mapToItem(hostParent, robotBtn.width - menuW, robotBtn.height + 6);
        var maxX = Math.max(12, hostParent.width - menuW - 12);
        deviceMenu.x = Math.max(12, Math.min(pt.x, maxX));
        deviceMenu.y = Math.max(12, pt.y);
        deviceMenu.open();
    }

    onAnyMotionExecutingChanged: if (anyMotionExecuting) closeDeviceMenu()
    Connections {
        target: app
        function onStateChanged() {
            if (root.st.sheet && deviceMenu.visible) deviceMenu.close();
            if (root.robots.length === 0 && deviceMenu.visible) deviceMenu.close();
        }
    }

    implicitHeight: Math.max(60, bar.implicitHeight + 18)

    RowLayout {
        id: bar
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: 16
        anchors.rightMargin: 16
        spacing: 10

        // 侧栏折叠开关
        Rectangle {
            implicitWidth: 36
            implicitHeight: 36
            radius: 8
            color: sideToggleMouse.containsMouse ? pal.panelAlt : "transparent"
            border.width: 1
            border.color: sideToggleMouse.containsMouse ? pal.line : "transparent"
            Icon {
                anchors.centerIn: parent
                name: "sidebar.left"
                color: pal.text
                size: 16
            }
            MouseArea {
                id: sideToggleMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: app.toggle_sidebar()
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Text {
                Layout.fillWidth: true
                text: root.st.route === "chat" ? ((root.active && root.active.title) || "新的诊断会话") : ({
                    "kb": "课程知识库",
                    "reports": "诊断报告",
                    "fleet": "实验室台账",
                    "calibration": "检测与标定 · 零位标定",
                    "motion": "标准运动测试",
                    "diagnosis": "检测与标定 · 视觉诊断",
                    "safety": "操作安全须知"
                }[root.st.route] || "新的诊断会话")
                color: pal.text
                font.pixelSize: 17
                font.weight: Font.Bold
                elide: Text.ElideRight
            }
            Pill {
                visible: root.st.route === "chat" && root.active && root.active.isDemo === true
                text: "演示会话"
                tone: "violet"
                symbol: "sparkle"
            }
        }

        // 运行状态条
        Rectangle {
            visible: root.running !== null
            implicitWidth: runRow.implicitWidth + 20
            implicitHeight: 34
            radius: 17
            color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.14)
            border.width: 1
            border.color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.5)
            Row {
                id: runRow
                anchors.centerIn: parent
                spacing: 7
                Spinner { size: 12; color: pal.accent; anchors.verticalCenter: parent.verticalCenter }
                Text {
                    text: root.running ? root.running.label : ""
                    color: pal.text
                    font.pixelSize: 13
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                    width: Math.min(implicitWidth, 180)
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
        }

        // 安全配置异常告警（正常态不显示）
        Rectangle {
            visible: root.st.attention !== null && root.st.attention !== undefined && root.st.attention.ok === false
            implicitWidth: visible ? (attRow.implicitWidth + 20) : 0
            implicitHeight: 36
            radius: 9
            color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.12)
            border.width: 1
            border.color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.4)
            Row {
                id: attRow
                anchors.centerIn: parent
                spacing: 6
                Icon { name: "exclamationmark.triangle"; color: pal.red; size: 14; anchors.verticalCenter: parent.verticalCenter }
                Text { text: "安全配置异常"; color: pal.red; font.pixelSize: 13; font.weight: Font.DemiBold; anchors.verticalCenter: parent.verticalCenter }
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: app.navigate("safety")
            }
        }

        // 模型入口控件
        Rectangle {
            implicitWidth: modelRow.implicitWidth + 22
            implicitHeight: 36
            radius: 9
            color: root.modelOn
                ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, modelMouse.containsMouse ? 0.16 : 0.10)
                : (modelMouse.containsMouse ? pal.panelAlt : pal.bg)
            border.width: 1
            border.color: root.modelOn ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.36) : pal.lineStrong
            Row {
                id: modelRow
                anchors.centerIn: parent
                spacing: 7
                Icon {
                    name: "sparkles"
                    color: root.modelOn ? pal.violet : pal.muted
                    size: 14
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: {
                        if (!root.model) return "配置模型";
                        if (root.model.configured) return root.model.model || "已配置模型";
                        return "配置模型";
                    }
                    color: root.modelOn ? pal.violet : pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    width: Math.min(implicitWidth, 170)
                    elide: Text.ElideRight
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            MouseArea {
                id: modelMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: app.open_sheet("model")
            }
        }

        // 机器人连接与快速切换控件（未连接时更醒目，已连接时点开菜单一步切主设备）
        Rectangle {
            id: robotBtn
            objectName: "topbarRobotBtn"
            implicitWidth: robotRow.implicitWidth + 22
            implicitHeight: 36
            radius: 9
            color: root.robots.length > 0
                ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, (robotMouse.containsMouse || deviceMenu.visible) ? 0.18 : 0.12)
                : (root.st.autoReconnecting === true || root.st.connectBusy === true
                   ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.18)
                   : (robotMouse.pressed ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.80) : pal.accent))
            border.width: 1
            border.color: root.robots.length > 0
                ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, 0.40)
                : pal.accent
            Row {
                id: robotRow
                anchors.centerIn: parent
                spacing: 7
                Icon {
                    name: "wifi"
                    color: root.robots.length > 0 ? pal.ok : ((root.st.autoReconnecting === true || root.st.connectBusy === true) ? pal.accentFg : pal.accentInk)
                    size: 14
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    id: robotBtnLabel
                    objectName: "topbarRobotLabel"
                    text: {
                        if (root.st.connectBusy === true) return "正在连接…";
                        if (root.robots.length > 1) {
                            var p = root.robot || root.robots[0];
                            var pName = (p && (p.id || p.robotId)) ? String(p.id || p.robotId) : (p ? String(p.host || "") : "");
                            return pName + " · +" + (root.robots.length - 1);
                        }
                        if (root.robot) {
                            var rid = root.robot.id || root.robot.robotId;
                            return rid ? (String(rid) + " · " + String(root.robot.host || "")) : String(root.robot.host || "");
                        }
                        return root.st.autoReconnecting === true ? "正在重连…" : "连接机器人";
                    }
                    color: root.robots.length > 0 ? pal.ok : ((root.st.autoReconnecting === true || root.st.connectBusy === true) ? pal.text : pal.accentInk)
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    width: Math.min(implicitWidth, 190)
                    elide: Text.ElideRight
                    anchors.verticalCenter: parent.verticalCenter
                }
                Icon {
                    visible: root.robots.length > 0
                    name: "chevron.down"
                    color: pal.ok
                    size: 12
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            MouseArea {
                id: robotMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                    if (root.robots.length === 0) {
                        app.open_connect();
                    } else if (deviceMenu.visible) {
                        deviceMenu.close();
                    } else {
                        root.openDeviceMenu();
                    }
                }
            }
        }

        // 演示按钮
        Btn {
            text: "演示"
            iconName: "sparkle"
            kind: "secondary"
            enabled: !root.st.hasRunningRun
            onClicked: app.start_action_run("demo", "", null, null, "camera")
        }

        // 详情面板开关
        Btn {
            visible: root.st.route === "chat"
            text: "详情"
            iconName: "sidebar.right"
            kind: root.st.inspectorVisible ? "secondary" : "ghost"
            onClicked: app.set_inspector_visible(!root.st.inspectorVisible)
        }
    }

    // 顶栏多机快速切换浮层（挂在 Overlay.overlay，低于 globalMotionBanner 的 z: 9999）
    Popup {
        id: deviceMenu
        objectName: "topbarDeviceMenu"
        parent: Overlay.overlay || root
        width: 316
        padding: 0
        modal: false
        dim: false
        focus: true
        z: 200
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

        background: Rectangle {
            radius: 10
            color: pal.panel
            border.width: 1
            border.color: pal.lineStrong
        }

        contentItem: ColumnLayout {
            id: menuWrapper
            spacing: 0

            // 运行中状态提示
            Rectangle {
                visible: root.st.hasRunningRun === true
                Layout.fillWidth: true
                implicitHeight: busyHintText.implicitHeight + 16
                color: Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.12)
                Text {
                    id: busyHintText
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    text: root.anyMotionExecuting ? "运动测试中，请先停止运动" : "任务运行中，结束后可切换设备"
                    color: pal.warn
                    font.pixelSize: 13
                    font.weight: Font.Medium
                    wrapMode: Text.Wrap
                }
            }

            ScrollView {
                id: menuScroll
                Layout.fillWidth: true
                Layout.preferredHeight: Math.min(menuCol.implicitHeight + 16, 360)
                clip: true
                contentWidth: availableWidth
                contentHeight: menuCol.implicitHeight + 16
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                Component.onCompleted: {
                    if (contentItem && contentItem.boundsBehavior !== undefined) {
                        contentItem.boundsBehavior = Flickable.StopAtBounds;
                        contentItem.boundsMovement = Flickable.StopAtBounds;
                    }
                }

                ColumnLayout {
                    id: menuCol
                    x: 8
                    y: 8
                    width: menuScroll.availableWidth - 16
                    spacing: 4

                    Text {
                        Layout.leftMargin: 6
                        Layout.topMargin: 2
                        Layout.bottomMargin: 2
                        text: root.robots.length > 1 ? ("已连接（" + root.robots.length + " 台）") : "已连接"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }

                    Repeater {
                        model: root.robots
                        delegate: Rectangle {
                            id: connItem
                            required property var modelData
                            required property int index
                            readonly property bool isPrimary: index === 0
                            readonly property bool canSwitch: !isPrimary && !root.st.hasRunningRun && !root.st.connectBusy
                            Layout.fillWidth: true
                            implicitHeight: connRow.implicitHeight + 14
                            radius: 7
                            color: connItemMouse.containsMouse && connItem.canSwitch
                                   ? pal.panelAlt
                                   : (connItem.isPrimary ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, 0.08) : "transparent")
                            RowLayout {
                                id: connRow
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 8
                                anchors.rightMargin: 8
                                spacing: 8
                                Item {
                                    Layout.preferredWidth: 16
                                    Layout.preferredHeight: 16
                                    Icon {
                                        anchors.centerIn: parent
                                        visible: connItem.isPrimary
                                        name: "checkmark"
                                        color: pal.ok
                                        size: 14
                                    }
                                }
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 1
                                    Text {
                                        Layout.fillWidth: true
                                        text: (connItem.modelData.id || connItem.modelData.robotId)
                                              ? String(connItem.modelData.id || connItem.modelData.robotId)
                                              : String(connItem.modelData.host || "")
                                        color: connItem.canSwitch || connItem.isPrimary ? pal.text : pal.muted
                                        font.pixelSize: 14
                                        font.weight: connItem.isPrimary ? Font.DemiBold : Font.Medium
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        visible: !!(connItem.modelData.id || connItem.modelData.robotId)
                                        Layout.fillWidth: true
                                        text: String(connItem.modelData.host || "")
                                        color: pal.muted
                                        font.pixelSize: 13
                                        font.family: "Consolas"
                                        elide: Text.ElideRight
                                    }
                                }
                                Pill {
                                    visible: connItem.isPrimary
                                    text: "主设备"
                                    tone: "ok"
                                    uppercase: false
                                }
                            }
                            MouseArea {
                                id: connItemMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                enabled: connItem.canSwitch
                                cursorShape: connItem.canSwitch ? Qt.PointingHandCursor : Qt.ArrowCursor
                                onClicked: {
                                    deviceMenu.close();
                                    app.set_primary_robot(String(connItem.modelData.host || connItem.modelData.id || connItem.modelData.alias || ""));
                                }
                            }
                        }
                    }

                    // 最近使用（未连接）
                    Rectangle {
                        visible: root.unconnectedRecent.length > 0
                        Layout.fillWidth: true
                        Layout.topMargin: 4
                        Layout.bottomMargin: 4
                        implicitHeight: 1
                        color: pal.line
                    }

                    Text {
                        visible: root.unconnectedRecent.length > 0
                        Layout.leftMargin: 6
                        Layout.bottomMargin: 2
                        text: "最近使用"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }

                    Text {
                        visible: root.unconnectedRecent.length > 0 && root.robots.length >= 8
                        Layout.leftMargin: 6
                        Layout.rightMargin: 6
                        Layout.fillWidth: true
                        text: "已达 8 台连接上限，管理连接后可新增"
                        color: pal.muted
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }

                    Repeater {
                        model: root.unconnectedRecent
                        delegate: Rectangle {
                            id: recItem
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: recRow.implicitHeight + 12
                            radius: 7
                            color: "transparent"
                            RowLayout {
                                id: recRow
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 8
                                anchors.rightMargin: 6
                                spacing: 8
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 1
                                    Text {
                                        Layout.fillWidth: true
                                        text: String(recItem.modelData.id || "")
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.weight: Font.Medium
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: String(recItem.modelData.host || "")
                                        color: pal.muted
                                        font.pixelSize: 13
                                        font.family: "Consolas"
                                        elide: Text.ElideRight
                                    }
                                }
                                Btn {
                                    text: "连接并切换"
                                    kind: "secondary"
                                    small: true
                                    enabled: !root.st.hasRunningRun && !root.st.connectBusy && root.robots.length < 8
                                    onClicked: {
                                        deviceMenu.close();
                                        app.connect_saved_robot_mode(String(recItem.modelData.id || ""), "append_primary");
                                    }
                                }
                            }
                        }
                    }
                }
            }

            Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

            Rectangle {
                id: manageBtn
                objectName: "topbarManageDevicesBtn"
                Layout.fillWidth: true
                implicitHeight: 42
                radius: 0
                color: manageMouse.containsMouse ? pal.panelAlt : "transparent"
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    spacing: 8
                    Icon { name: "plus"; color: pal.text; size: 14 }
                    Text {
                        Layout.fillWidth: true
                        text: "连接与管理设备…"
                        color: pal.text
                        font.pixelSize: 14
                        font.weight: Font.Medium
                    }
                }
                MouseArea {
                    id: manageMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        deviceMenu.close();
                        app.open_connect();
                    }
                }
            }
        }
    }
}
