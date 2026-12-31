import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    clip: true
    contentWidth: availableWidth
    contentHeight: contentCol.implicitHeight + 32
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
    Component.onCompleted: {
        if (contentItem && contentItem.boundsBehavior !== undefined) {
            contentItem.boundsBehavior = Flickable.StopAtBounds
            contentItem.boundsMovement = Flickable.StopAtBounds
        }
    }

    ColumnLayout {
        id: contentCol
        x: 16
        y: 16
        width: Math.max(0, scroll.availableWidth - 32)
        spacing: 16

        // 1. 连接默认值
        PanelBox {
            Layout.fillWidth: true
            padding: 16
            spacing: 12
            SectionTitle { symbol: "wifi"; text: "连接默认值" }
            RowLayout {
                Layout.fillWidth: true
                spacing: 12
                LabeledField {
                    label: "默认 SSH 用户"
                    Layout.fillWidth: true
                    InputField {
                        Layout.fillWidth: true
                        text: scroll.host ? scroll.host.sshUserVal : ""
                        placeholder: "lemon"
                        mono: true
                        onEdited: function (t) { if (scroll.host) scroll.host.sshUserVal = t }
                    }
                }
                LabeledField {
                    label: "默认 SSH 端口"
                    Layout.preferredWidth: 132
                    Layout.maximumWidth: 132
                    InputField {
                        Layout.fillWidth: true
                        text: scroll.host ? scroll.host.sshPortVal : ""
                        placeholder: "22"
                        mono: true
                        onEdited: function (t) { if (scroll.host) scroll.host.sshPortVal = t }
                    }
                }
            }
            Text {
                Layout.fillWidth: true
                text: "连接弹窗会自动填入这里的默认用户名与端口，实际连接时可随时按设备覆盖。"
                color: pal.muted
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }
        }

        // 2. 任务执行
        PanelBox {
            Layout.fillWidth: true
            padding: 16
            spacing: 12
            SectionTitle { symbol: "slider.horizontal.3"; text: "任务执行" }
            RowLayout {
                Layout.fillWidth: true
                spacing: 12
                LabeledField {
                    label: "修复并发上限"
                    Layout.preferredWidth: 140
                    Layout.maximumWidth: 140
                    SelectField {
                        Layout.fillWidth: true
                        options: [
                            { key: "1", label: "1 路" },
                            { key: "2", label: "2 路" },
                            { key: "3", label: "3 路（推荐）" },
                            { key: "4", label: "4 路" },
                            { key: "5", label: "5 路" }
                        ]
                        currentKey: scroll.host ? String(scroll.host.concVal) : "3"
                        onPicked: function (key) { if (scroll.host) scroll.host.concVal = Number(key) }
                    }
                }
                Text {
                    Layout.fillWidth: true
                    Layout.alignment: Qt.AlignBottom
                    Layout.bottomMargin: 6
                    text: "多单元自动修复时的最大并行数，同资源操作仍会自动串行加锁。"
                    color: pal.muted
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
            }
        }

        // 3. 本地服务
        PanelBox {
            Layout.fillWidth: true
            padding: 16
            spacing: 12
            SectionTitle { symbol: "network"; text: "本地服务" }
            LabeledField {
                label: "服务地址"
                InputField {
                    Layout.fillWidth: true
                    text: scroll.host ? scroll.host.serverURLVal : ""
                    placeholder: "http://127.0.0.1:8790"
                    mono: true
                    onEdited: function (t) { if (scroll.host) scroll.host.serverURLVal = t }
                }
            }
            LabeledField {
                label: "仓库根目录"
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    InputField {
                        Layout.fillWidth: true
                        text: scroll.host ? scroll.host.repoPathVal : ""
                        placeholder: "E:\\path\\to\\RobanLab_Doctor"
                        mono: true
                        onEdited: function (t) { if (scroll.host) scroll.host.repoPathVal = t }
                    }
                    Btn {
                        text: scroll.st.serverLaunching ? "启动中…" : "启动本地服务"
                        kind: "secondary"
                        enabled: !scroll.st.serverLaunching
                        onClicked: {
                            if (!scroll.host) return;
                            app.save_settings_from_ui(scroll.host.themeVal, scroll.host.sshUserVal, scroll.host.sshPortVal, scroll.host.concVal, scroll.host.serverURLVal, scroll.host.repoPathVal);
                            app.launch_local_server();
                        }
                    }
                }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Rectangle {
                    width: 8; height: 8; radius: 4
                    Layout.alignment: Qt.AlignVCenter
                    color: scroll.st.connectedToServer ? pal.ok : pal.red
                }
                Text {
                    Layout.fillWidth: true
                    text: scroll.st.connectedToServer ? ("服务已连接 · " + (scroll.st.serverBase || "")) : (scroll.st.serverError || "服务未连接")
                    color: scroll.st.connectedToServer ? pal.muted : pal.red
                    font.pixelSize: 13
                    elide: Text.ElideRight
                }
            }
        }

        Text {
            Layout.fillWidth: true
            text: "深浅色外观可在左下角一键切换，模型与 API Key 可在顶栏直接配置。"
            color: pal.muted
            font.pixelSize: 13
            wrapMode: Text.Wrap
        }
    }
}
