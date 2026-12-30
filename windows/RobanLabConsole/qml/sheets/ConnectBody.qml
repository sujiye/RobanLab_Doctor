import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var robot: st.activeSession ? (st.activeSession.robot || null) : null
    readonly property var robots: {
        var a = st.activeSession;
        var list = (a && Array.isArray(a.robots)) ? a.robots : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property var fleetRobots: st.fleetRobots || []
    readonly property var hkChallenge: st.connectHostKeyChallenge || null
    clip: true
    contentWidth: availableWidth
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

    function fleetOptions() {
        var opts = [{ key: "", label: "手动输入地址（不绑定台账）" }];
        for (var i = 0; i < scroll.fleetRobots.length; i++) {
            var r = scroll.fleetRobots[i] || {};
            if (!r.id) continue;
            var tag = r.id + " · " + (r.host || "未登记 IP") + ((r.name && r.name !== r.id) ? " · " + r.name : "");
            opts.push({ key: String(r.id), label: tag });
        }
        return opts;
    }

    ColumnLayout {
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        ColumnLayout {
            visible: scroll.robots.length > 0
            Layout.fillWidth: true
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                Text {
                    text: "本次会话已连接 " + scroll.robots.length + " / 8 台机器人（robot-1 为主机器人）"
                    color: pal.muted
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                }
                Item { Layout.fillWidth: true }
            }
            Repeater {
                model: scroll.robots
                delegate: Rectangle {
                    id: robotRowBox
                    required property var modelData
                    required property int index
                    Layout.fillWidth: true
                    implicitHeight: rrRow.implicitHeight + 16
                    radius: 8
                    color: pal.panelAlt
                    border.width: 1
                    border.color: index === 0 ? pal.lineStrong : pal.line
                    RowLayout {
                        id: rrRow
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.top: parent.top
                        anchors.leftMargin: 9
                        anchors.rightMargin: 9
                        anchors.topMargin: 8
                        spacing: 6
                        Icon { name: "wifi"; color: robotRowBox.index === 0 ? pal.accentFg : pal.muted; size: 12 }
                        Pill {
                            text: modelData.alias || ("robot-" + (robotRowBox.index + 1))
                            tone: robotRowBox.index === 0 ? "accent" : "violet"
                        }
                        Text {
                            Layout.fillWidth: true
                            text: (modelData.robotId ? modelData.robotId + " · " : "") + (modelData.host || "")
                            color: pal.text
                            font.pixelSize: 13
                            font.family: "Consolas"
                            elide: Text.ElideRight
                        }
                        Pill {
                            text: modelData.sshOk === true ? "SSH 已验证" : "本次会话"
                            tone: modelData.sshOk === true ? "ok" : "accent"
                        }
                        Pill {
                            visible: modelData.authMode === "password_memory"
                            text: "内存密码"
                            tone: "warn"
                        }
                        Pill {
                            visible: modelData.authMode === "key"
                            text: "免密"
                            tone: "ok"
                        }
                        Btn {
                            text: "断开"
                            kind: "ghost"
                            small: true
                            enabled: !scroll.st.connectBusy
                            onClicked: app.disconnect_robot_host(modelData.host)
                        }
                    }
                }
            }
        }

        Callout {
            Layout.fillWidth: true
            tone: "info"
            symbol: "shield"
            text: "地址与凭据仅驻留在当前会话内存，不写入知识库、报告或本地偏好；断开连接或退出客户端即清除。支持同时连接最多 8 台机器人：保留已连接设备，继续填写新 IP 即可追加；同一 IP / 编号会原地更新。"
        }

        // 台账快捷选择与机器人编号（支持动态 IP 换址同步）
        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            LabeledField {
                visible: scroll.fleetRobots.length > 0
                Layout.fillWidth: true
                label: "从实验室台账选择"
                SelectField {
                    Layout.fillWidth: true
                    options: scroll.fleetOptions()
                    currentKey: String(scroll.st.connectRobotId || "")
                    onPicked: function (key) { app.select_connect_fleet_robot(key) }
                }
            }
            LabeledField {
                Layout.preferredWidth: scroll.fleetRobots.length > 0 ? 150 : 200
                label: "机器人编号"
                InputField {
                    Layout.fillWidth: true
                    text: String(scroll.st.connectRobotId || "")
                    placeholder: "可选，例如 R01"
                    mono: true
                    onEdited: function (t) { app.set_ui("connectRobotId", t) }
                }
            }
        }

        LabeledField {
            label: "机器人 IP / 主机名（可填多个，空格 / 逗号 / 换行分隔）"
            InputField {
                Layout.fillWidth: true
                text: String(scroll.st.connectHost || "")
                placeholder: "例如 192.0.2.10, 192.0.2.11（最多 8 台）"
                mono: true
                onEdited: function (t) { app.set_ui("connectHost", t) }
            }
        }
        Text {
            visible: String(scroll.st.connectRobotId || "").length > 0
            Layout.fillWidth: true
            text: "台账编号仅在单台地址时绑定；多台请逐台连接/更新，或分别选择台账设备。"
            color: pal.faint
            font.pixelSize: 11
            wrapMode: Text.Wrap
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            LabeledField {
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
                label: "SSH 端口"
                Layout.preferredWidth: 110
                Layout.maximumWidth: 110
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
            label: "SSH 密码"
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                InputField {
                    Layout.fillWidth: true
                    text: String(scroll.st.connectPassword || "")
                    placeholder: "可选，留空优先免密公钥，仅驻留内存"
                    mono: true
                    password: !(scroll.host && scroll.host.showConnectPwd)
                    onEdited: function (t) { app.set_ui("connectPassword", t) }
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
            checked: scroll.st.connectInstallKey === true
            title: "连接成功时自动安装本机公钥到机器人"
            subtitle: "追加写入机器人 ~/.ssh/authorized_keys，后续即使动态换 IP 也可直接免密认证。"
            onToggled: function (value) { app.set_ui("connectInstallKey", value) }
        }

        // 主机密钥变更确认卡片（动态 IP 换机时展示指纹变化，一键确认刷新重连）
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
                              ? "该 IP 的主机 SSH 指纹已变化（可能是动态 IP 分配给了另一台机器人）"
                              : "尚未核实目标主机的 SSH 指纹"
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
                    text: "原记录指纹：" + (scroll.hkChallenge ? String(scroll.hkChallenge.oldFingerprint || "") : "")
                    color: pal.muted
                    font.pixelSize: 11
                    font.family: "Consolas"
                    wrapMode: Text.Wrap
                }
                Text {
                    visible: !!(scroll.hkChallenge && (scroll.hkChallenge.newFingerprintsDisplay || scroll.hkChallenge.newFingerprint))
                    Layout.fillWidth: true
                    text: "当前扫描指纹：" + (scroll.hkChallenge ? String(scroll.hkChallenge.newFingerprintsDisplay || scroll.hkChallenge.newFingerprint || "") : "")
                    color: pal.text
                    font.pixelSize: 11
                    font.family: "Consolas"
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        visible: !!(scroll.hkChallenge && scroll.hkChallenge.canReset)
                        text: "确认指纹并更新重连"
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

        // 高级
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 6
            Item {
                Layout.fillWidth: true
                implicitHeight: advRow.implicitHeight
                Row {
                    id: advRow
                    spacing: 5
                    Icon {
                        name: scroll.host && scroll.host.showAdvVal ? "chevron.down" : "chevron.right"
                        color: pal.muted
                        size: 9
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: "高级：代理 / 跳板配置"
                        color: pal.muted
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: if (scroll.host) scroll.host.showAdvVal = !scroll.host.showAdvVal
                }
            }
            LabeledField {
                visible: scroll.host && scroll.host.showAdvVal
                label: "SOCKS5 代理（host:port，可留空）"
                InputField {
                    Layout.fillWidth: true
                    text: String(scroll.st.connectProxy || "")
                    placeholder: "可留空，例如 127.0.0.1:7890"
                    mono: true
                    fontSize: 14
                    onEdited: function (t) { app.set_ui("connectProxy", t) }
                }
            }
            Text {
                visible: scroll.host && scroll.host.showAdvVal
                Layout.fillWidth: true
                text: "仅支持 SOCKS5 host:port（如 127.0.0.1:7890），不接受自定义 ProxyCommand。"
                color: pal.faint
                font.pixelSize: 11
                wrapMode: Text.Wrap
            }
        }

        CheckLine {
            checked: scroll.st.connectAck === true
            title: "我确认这是目标机器人当前地址"
            subtitle: "确认后先做只读 SSH 连通验证（hostname），成功才登记到当前会话。"
            onToggled: function (value) { app.set_ui("connectAck", value) }
        }

        Callout {
            Layout.fillWidth: true
            tone: "info"
            symbol: "lock"
            text: "认证顺序：优先尝试本机 SSH 免密公钥；若尚未安装公钥，则按需使用上方临时密码或本地 .env / 环境变量中配置的实验室口令，建议勾选安装公钥以彻底免密。"
        }
    }
}
