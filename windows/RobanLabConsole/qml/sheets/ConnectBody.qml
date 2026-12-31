import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var robot: st.activeSession ? (st.activeSession.robot || null) : null
    readonly property var robots: {
        var a = st.activeSession;
        var list = (a && a.robots) ? L.list(a.robots) : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property var fleetRobots: L.list(st.fleetRobots)
    readonly property var hkChallenge: st.connectHostKeyChallenge || null
    readonly property string connectMode: String(st.connectMode || (st.connectMultiMode === true ? "append" : "append_primary"))
    readonly property bool multiMode: connectMode === "append"
    readonly property bool showPwd: st.connectShowPassword === true
    readonly property real preferredBodyHeight: contentCol.implicitHeight + 32
    property string pwdText: ""
    property int seenPwdClearToken: 0

    Connections {
        target: app
        function onStateChanged() {
            var tok = Number(scroll.st.connectPasswordClearToken || 0);
            if (tok !== scroll.seenPwdClearToken) {
                scroll.seenPwdClearToken = tok;
                scroll.pwdText = "";
            }
        }
    }
    Component.onCompleted: {
        scroll.seenPwdClearToken = Number(scroll.st.connectPasswordClearToken || 0);
        if (contentItem && contentItem.boundsBehavior !== undefined) {
            contentItem.boundsBehavior = Flickable.StopAtBounds;
            contentItem.boundsMovement = Flickable.StopAtBounds;
        }
    }

    readonly property var recentDevices: {
        var all = scroll.fleetRobots || [];
        var byId = {};
        for (var i = 0; i < all.length; i++) {
            var r = all[i];
            if (r && r.id) byId[String(r.id)] = r;
        }
        var hiddenList = (scroll.st.settings && scroll.st.settings.hiddenRecentIds)
            ? L.list(scroll.st.settings.hiddenRecentIds) : [];
        var hiddenSet = {};
        for (var h = 0; h < hiddenList.length; h++) {
            var hid = String(hiddenList[h] || "");
            if (hid) hiddenSet[hid] = true;
        }
        var out = [];
        var seen = {};
        var prefIds = (scroll.st.settings && scroll.st.settings.recentRobotIds)
            ? L.list(scroll.st.settings.recentRobotIds) : [];
        for (var j = 0; j < prefIds.length; j++) {
            var rid = String(prefIds[j] || "");
            if (rid && byId[rid] && !seen[rid] && !hiddenSet[rid] && !scroll.isConnectedDevice(byId[rid])) {
                out.push(byId[rid]);
                seen[rid] = true;
            }
        }
        for (var k = 0; k < all.length && out.length < 4; k++) {
            var r2 = all[k];
            var rid2 = r2 && r2.id ? String(r2.id) : "";
            if (rid2 && !seen[rid2] && !hiddenSet[rid2] && !scroll.isConnectedDevice(r2)) {
                out.push(r2);
                seen[rid2] = true;
            }
        }
        return out.slice(0, 4);
    }

    function isPrimaryDevice(dev) {
        if (!dev || !scroll.robot) return false;
        if (dev.id && (scroll.robot.id === dev.id || scroll.robot.robotId === dev.id)) return true;
        return !!(dev.host && scroll.robot.host === dev.host);
    }

    function isConnectedDevice(dev) {
        if (!dev) return false;
        for (var i = 0; i < scroll.robots.length; i++) {
            var r = scroll.robots[i];
            if (!r) continue;
            if (dev.id && (r.id === dev.id || r.robotId === dev.id)) return true;
            if (dev.host && r.host === dev.host) return true;
        }
        return false;
    }

    clip: true
    contentWidth: availableWidth
    contentHeight: contentCol.implicitHeight + 32
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

    ColumnLayout {
        id: contentCol
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        // 当前已连接设备
        ColumnLayout {
            visible: scroll.robots.length > 0
            Layout.fillWidth: true
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                Text {
                    text: scroll.robots.length > 1
                          ? ("已连接 " + scroll.robots.length + " 台设备")
                          : "当前已连接"
                    color: pal.muted
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                }
                Item { Layout.fillWidth: true }
            }
            Text {
                visible: scroll.robots.length > 1
                Layout.fillWidth: true
                text: "主设备用于当前操作，其他已连接设备可在聊天中指定查询或对比。"
                color: pal.muted
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
            Repeater {
                model: scroll.robots
                delegate: Rectangle {
                    id: robotRowBox
                    required property var modelData
                    required property int index
                    Layout.fillWidth: true
                    implicitHeight: rrRow.implicitHeight + 14
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: index === 0 ? pal.lineStrong : pal.line
                    RowLayout {
                        id: rrRow
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: 10
                        anchors.rightMargin: 8
                        spacing: 6
                        Icon { name: "wifi"; color: robotRowBox.index === 0 ? pal.ok : pal.muted; size: 13 }
                        Text {
                            Layout.fillWidth: true
                            text: ((modelData.id || modelData.robotId) ? ((modelData.id || modelData.robotId) + " · ") : "") + (modelData.host || "")
                            color: pal.text
                            font.pixelSize: 13
                            font.family: "Consolas"
                            elide: Text.ElideRight
                        }
                        Pill {
                            visible: robotRowBox.index === 0
                            text: "主设备"
                            tone: "ok"
                            uppercase: false
                        }
                        Pill {
                            visible: modelData.authMode === "key"
                            text: "免密"
                            tone: "ok"
                            uppercase: false
                        }
                        Btn {
                            visible: robotRowBox.index > 0
                            text: "设为主设备"
                            kind: "secondary"
                            small: true
                            enabled: !scroll.st.connectBusy && !scroll.st.hasRunningRun
                            onClicked: app.set_primary_robot(String(modelData.host || modelData.id || modelData.alias || ""))
                        }
                        Btn {
                            text: "断开"
                            kind: "ghost"
                            small: true
                            enabled: !scroll.st.connectBusy && !scroll.st.hasRunningRun
                            onClicked: app.disconnect_robot_host(modelData.host)
                        }
                    }
                }
            }
        }

        // 最近使用设备（一键连接 / 切换）
        ColumnLayout {
            visible: scroll.recentDevices.length > 0
            Layout.fillWidth: true
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                Text {
                    text: "最近使用"
                    color: pal.muted
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                }
                Item { Layout.fillWidth: true }
                Item {
                    implicitWidth: allLinkRow.implicitWidth
                    implicitHeight: allLinkRow.implicitHeight
                    Row {
                        id: allLinkRow
                        spacing: 3
                        Text {
                            text: "台账管理"
                            color: pal.muted
                            font.pixelSize: 12
                        }
                        Icon {
                            name: "chevron.right"
                            color: pal.muted
                            size: 10
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            app.close_sheet();
                            app.navigate("fleet");
                        }
                    }
                }
            }
            Repeater {
                model: scroll.recentDevices
                delegate: Rectangle {
                    id: recentRow
                    required property var modelData
                    readonly property bool isPrimary: scroll.isPrimaryDevice(modelData)
                    readonly property bool isConnected: scroll.isConnectedDevice(modelData)
                    Layout.fillWidth: true
                    implicitHeight: recInner.implicitHeight + 14
                    radius: 8
                    color: recMouse.containsMouse ? pal.panelAlt : pal.panel
                    border.width: 1
                    border.color: recentRow.isPrimary ? pal.lineStrong : pal.line
                    MouseArea {
                        id: recMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: Qt.NoButton
                    }
                    RowLayout {
                        id: recInner
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: 10
                        anchors.rightMargin: 8
                        spacing: 8
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 6
                                Text {
                                    text: String(recentRow.modelData.id || "")
                                    color: pal.text
                                    font.pixelSize: 13
                                    font.family: "Consolas"
                                    font.weight: Font.DemiBold
                                }
                                Text {
                                    visible: !!(recentRow.modelData.name && recentRow.modelData.name !== recentRow.modelData.id)
                                    Layout.fillWidth: true
                                    text: String(recentRow.modelData.name || "")
                                    color: pal.muted
                                    font.pixelSize: 12
                                    elide: Text.ElideRight
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                text: String(recentRow.modelData.host || "")
                                color: pal.faint
                                font.pixelSize: 12
                                font.family: "Consolas"
                                elide: Text.ElideRight
                            }
                        }
                        Btn {
                            text: scroll.connectMode === "append" ? "添加"
                                  : (scroll.connectMode === "replace" ? "仅连接"
                                  : (scroll.robots.length > 0 ? "连接并切换" : "连接"))
                            kind: "secondary"
                            small: true
                            enabled: !scroll.st.connectBusy && !scroll.st.hasRunningRun && (scroll.robots.length < 8 || scroll.connectMode === "replace")
                            onClicked: app.connect_saved_robot_mode(recentRow.modelData.id, scroll.connectMode)
                        }
                        Btn {
                            text: ""
                            iconName: "xmark"
                            kind: "ghost"
                            small: true
                            enabled: !scroll.st.connectBusy
                            onClicked: app.remove_recent_device(recentRow.modelData.id)
                        }
                    }
                }
            }
        }

        // 主输入：IP 或主机名
        LabeledField {
            label: scroll.multiMode ? "机器人 IP / 主机名（空格或逗号分隔，最多 8 台）" : "IP 或主机名"
            InputField {
                objectName: "connectHostInput"
                Layout.fillWidth: true
                enabled: !scroll.st.connectBusy
                text: String(scroll.st.connectHost || "")
                placeholder: scroll.multiMode ? "例如 192.0.2.10, 192.0.2.11" : "输入机器人地址，例如 192.0.2.10"
                mono: true
                onEdited: function (t) { app.set_ui("connectHost", t) }
                onAccepted: app.connect_robot()
            }
        }

        // 按需展开的 SSH 密码区（默认收起）
        ColumnLayout {
            visible: scroll.showPwd
            Layout.fillWidth: true
            spacing: 8
            Text {
                visible: String(scroll.st.connectAuthHint || "").length > 0
                Layout.fillWidth: true
                text: String(scroll.st.connectAuthHint || "")
                color: pal.warn
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
            LabeledField {
                label: "SSH 密码"
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    InputField {
                        objectName: "connectPasswordInput"
                        Layout.fillWidth: true
                        enabled: !scroll.st.connectBusy
                        text: scroll.pwdText
                        placeholder: "输入密码后自动配置免密"
                        mono: true
                        password: !(scroll.host && scroll.host.showConnectPwd)
                        onEdited: function (t) { scroll.pwdText = t; app.set_connect_password(t) }
                        onAccepted: app.connect_robot()
                    }
                    Btn {
                        text: ""
                        iconName: scroll.host && scroll.host.showConnectPwd ? "eye.slash" : "eye"
                        kind: "ghost"
                        small: true
                        onClicked: if (scroll.host) scroll.host.showConnectPwd = !scroll.host.showConnectPwd
                    }
                }
            }
            CheckLine {
                checked: scroll.st.connectInstallKey !== false
                title: "以后免密连接"
                subtitle: "将本机公钥添加到这台机器人，下次无需再输入密码。"
                onToggled: function (value) { app.set_ui("connectInstallKey", value) }
            }
        }

        // 主机密钥变更确认卡片（仅异常时出现）
        Rectangle {
            visible: scroll.hkChallenge !== null
            Layout.fillWidth: true
            implicitHeight: hkCol.implicitHeight + 20
            radius: 8
            color: Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.10)
            border.width: 1
            border.color: pal.amber
            ColumnLayout {
                id: hkCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: 10
                spacing: 6
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Icon { name: "exclamationmark.triangle"; color: pal.amber; size: 13 }
                    Text {
                        Layout.fillWidth: true
                        text: scroll.hkChallenge && scroll.hkChallenge.code === "SSH_HOST_KEY_CHANGED"
                              ? "该地址的主机指纹已变化"
                              : "未能核实目标主机指纹"
                        color: pal.text
                        font.pixelSize: 13
                        font.weight: Font.Bold
                        wrapMode: Text.Wrap
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: scroll.hkChallenge ? String(scroll.hkChallenge.message || "") : ""
                    color: pal.muted
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                }
                Text {
                    visible: !!(scroll.hkChallenge && scroll.hkChallenge.oldFingerprint)
                    Layout.fillWidth: true
                    text: "原指纹：" + (scroll.hkChallenge ? String(scroll.hkChallenge.oldFingerprint || "") : "")
                    color: pal.muted
                    font.pixelSize: 12
                    font.family: "Consolas"
                    wrapMode: Text.Wrap
                }
                Text {
                    visible: !!(scroll.hkChallenge && (scroll.hkChallenge.newFingerprintsDisplay || scroll.hkChallenge.newFingerprint))
                    Layout.fillWidth: true
                    text: "当前指纹：" + (scroll.hkChallenge ? String(scroll.hkChallenge.newFingerprintsDisplay || scroll.hkChallenge.newFingerprint || "") : "")
                    color: pal.text
                    font.pixelSize: 12
                    font.family: "Consolas"
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        visible: !!(scroll.hkChallenge && scroll.hkChallenge.canReset)
                        text: "确认并更新重连"
                        kind: "amber"
                        small: true
                        enabled: !scroll.st.connectBusy
                        onClicked: app.confirm_reset_host_key()
                    }
                    Btn {
                        text: "暂不更新"
                        kind: "ghost"
                        small: true
                        enabled: !scroll.st.connectBusy
                        onClicked: app.dismiss_host_key_challenge()
                    }
                    Item { Layout.fillWidth: true }
                }
            }
        }

        // 更多选项 & 密码切换
        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Item {
                implicitWidth: advRow.implicitWidth
                implicitHeight: advRow.implicitHeight
                Row {
                    id: advRow
                    spacing: 5
                    Icon {
                        name: scroll.host && scroll.host.showAdvVal ? "chevron.down" : "chevron.right"
                        color: pal.muted
                        size: 10
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: "更多选项"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: if (scroll.host) scroll.host.showAdvVal = !scroll.host.showAdvVal
                }
            }
            Item { Layout.fillWidth: true }
            Item {
                implicitWidth: pwdToggleTxt.implicitWidth
                implicitHeight: pwdToggleTxt.implicitHeight
                Text {
                    id: pwdToggleTxt
                    text: scroll.showPwd ? "收起密码" : "使用密码登录"
                    color: pal.muted
                    font.pixelSize: 12
                    font.weight: Font.Medium
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: app.set_ui("connectShowPassword", !scroll.showPwd)
                }
            }
        }

        // 折叠区：编号、SSH 用户/端口、SOCKS5 代理、多机追加模式
        ColumnLayout {
            visible: scroll.host && scroll.host.showAdvVal
            enabled: !scroll.st.connectBusy
            Layout.fillWidth: true
            spacing: 10
            RowLayout {
                Layout.fillWidth: true
                spacing: 10
                LabeledField {
                    Layout.preferredWidth: 130
                    label: "机器人编号"
                    InputField {
                        Layout.fillWidth: true
                        text: String(scroll.st.connectRobotId || "")
                        placeholder: "可选，如 R01"
                        mono: true
                        onEdited: function (t) { app.set_ui("connectRobotId", t) }
                    }
                }
                LabeledField {
                    Layout.fillWidth: true
                    label: "SSH 用户"
                    InputField {
                        Layout.fillWidth: true
                        text: String(scroll.st.connectUser || "")
                        placeholder: "lemon"
                        mono: true
                        onEdited: function (t) { app.set_ui("connectUser", t) }
                    }
                }
                LabeledField {
                    Layout.preferredWidth: 82
                    Layout.maximumWidth: 82
                    label: "端口"
                    InputField {
                        Layout.fillWidth: true
                        text: String(scroll.st.connectPort || "")
                        placeholder: "22"
                        mono: true
                        onEdited: function (t) { app.set_ui("connectPort", t) }
                    }
                }
            }
            LabeledField {
                label: "SOCKS5 代理（host:port，可留空）"
                InputField {
                    Layout.fillWidth: true
                    text: String(scroll.st.connectProxy || "")
                    placeholder: "例如 127.0.0.1:7890"
                    mono: true
                    onEdited: function (t) { app.set_ui("connectProxy", t) }
                }
            }
            LabeledField {
                visible: scroll.robots.length > 0
                label: "连接方式"
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 5
                    SegmentChips {
                        options: [["append_primary", "连接并切换"], ["append", "仅添加"], ["replace", "仅连接此设备"]]
                        selection: scroll.connectMode
                        onSelected: function (key) { app.set_ui("connectMode", key) }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: scroll.connectMode === "append"
                              ? "追加到当前会话（最多 8 台），保持原主设备不变。"
                              : (scroll.connectMode === "replace"
                                 ? "断开其他已连接设备，仅保留本次连接的设备。"
                                 : "连接新设备并设为主设备，保留其余已连接设备。")
                        color: pal.muted
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
            }
        }
    }
}
