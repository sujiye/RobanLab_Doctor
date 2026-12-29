import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var robot: st.activeSession ? (st.activeSession.robot || null) : null
    clip: true
    contentWidth: availableWidth
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

    ColumnLayout {
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        Rectangle {
            visible: scroll.robot !== null
            Layout.fillWidth: true
            implicitHeight: robotRow.implicitHeight + 18
            radius: 8
            color: pal.panelAlt
            RowLayout {
                id: robotRow
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.leftMargin: 9
                anchors.rightMargin: 9
                anchors.topMargin: 9
                spacing: 7
                Icon { name: "wifi"; color: pal.accent; size: 12 }
                Text {
                    Layout.fillWidth: true
                    text: scroll.robot ? (scroll.robot.host || "") : ""
                    color: pal.text
                    font.pixelSize: 14
                    font.family: "Consolas"
                    elide: Text.ElideRight
                }
                Pill {
                    text: scroll.robot && scroll.robot.sshOk === true ? "SSH 已验证" : "已连接本次会话"
                    tone: scroll.robot && scroll.robot.sshOk === true ? "ok" : "accent"
                }
                Pill {
                    visible: !!(scroll.robot && scroll.robot.authMode === "password_memory")
                    text: "临时密码（内存）"
                    tone: "warn"
                }
            }
        }

        Callout {
            Layout.fillWidth: true
            tone: "info"
            symbol: "shield"
            text: "地址只用于本次会话。不会写入知识库、报告、日志或本地偏好；关闭客户端后即失效。IP 必须来自你当前知道且确认的机器人。"
        }

        LabeledField {
            label: "机器人 IP / 主机名"
            InputField {
                Layout.fillWidth: true
                text: String(scroll.st.connectHost || "")
                placeholder: "例如 192.0.2.10"
                mono: true
                onEdited: function (t) { app.set_ui("connectHost", t) }
            }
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
            label: "SSH 密码（可选；留空自动尝试免密公钥与实验室默认密码）"
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                InputField {
                    Layout.fillWidth: true
                    text: String(scroll.st.connectPassword || "")
                    placeholder: "输入机器人 SSH 登录密码（仅本次会话内存）"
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
        Text {
            Layout.fillWidth: true
            text: "机器人尚未配置免密公钥时填写。密码只保存在本地服务进程 / 客户端内存中，不写入磁盘、偏好、日志、报告或知识库；断开连接或关闭客户端即清除。"
            color: pal.faint
            font.pixelSize: 11
            wrapMode: Text.Wrap
        }

        CheckLine {
            visible: String(scroll.st.connectPassword || "").length > 0
            checked: scroll.st.connectInstallKey === true
            title: "同时把本机公钥安装到机器人（推荐）"
            subtitle: "验证通过后写入机器人 ~/.ssh/authorized_keys（不覆盖已有内容），以后可免密直接连接。"
            onToggled: function (value) { app.set_ui("connectInstallKey", value) }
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
                text: "仅支持 SOCKS5 host:port（如 127.0.0.1:7890）；不接受任意 ProxyCommand。"
                color: pal.faint
                font.pixelSize: 11
                wrapMode: Text.Wrap
            }
        }

        CheckLine {
            checked: scroll.st.connectAck === true
            title: "我确认这是机器人当前地址"
            subtitle: "确认后先做只读 SSH 验证（hostname），成功才登记地址；不会自动执行修复。"
            onToggled: function (value) { app.set_ui("connectAck", value) }
        }

        Callout {
            Layout.fillWidth: true
            tone: "warn"
            symbol: "exclamationmark.triangle"
            text: "SSH 默认账户 lemon：先尝试免密公钥；未配置公钥时自动依次尝试实验室默认密码（softdev → 123456），也可在上方输入临时密码。密码只保存在本地服务进程 / 客户端内存中，不写入磁盘、偏好、日志、报告或知识库；断开连接或关闭客户端即清除。"
        }
    }
}
