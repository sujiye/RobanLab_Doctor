import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var ms: st.modelStatus || null
    readonly property bool msConfigured: !!(ms && ms.configured === true)
    clip: true
    contentWidth: availableWidth
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

    ColumnLayout {
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 14

        SectionTitle { symbol: "paintbrush"; text: "外观" }
        SegmentChips {
            options: [["dark", "深色战术"], ["light", "浅色档案"]]
            selection: scroll.host ? scroll.host.themeVal : "light"
            onSelected: function (key) { if (scroll.host) scroll.host.themeVal = key }
        }

        SectionTitle { symbol: "slider.horizontal.3"; text: "运行" }
        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            LabeledField {
                label: "修复并发上限"
                Layout.preferredWidth: 80
                Layout.maximumWidth: 80
                SelectField {
                    Layout.fillWidth: true
                    options: [
                        { key: "1", label: "1" }, { key: "2", label: "2" }, { key: "3", label: "3" },
                        { key: "4", label: "4" }, { key: "5", label: "5" }
                    ]
                    currentKey: scroll.host ? String(scroll.host.concVal) : "3"
                    onPicked: function (key) { if (scroll.host) scroll.host.concVal = Number(key) }
                }
            }
            LabeledField {
                label: "SSH 用户（默认）"
                InputField {
                    Layout.fillWidth: true
                    text: scroll.host ? scroll.host.sshUserVal : ""
                    placeholder: "lemon"
                    mono: true
                    onEdited: function (t) { if (scroll.host) scroll.host.sshUserVal = t }
                }
            }
            LabeledField {
                label: "SSH 端口（默认）"
                Layout.preferredWidth: 110
                Layout.maximumWidth: 110
                InputField {
                    Layout.fillWidth: true
                    text: scroll.host ? scroll.host.sshPortVal : ""
                    placeholder: "22"
                    mono: true
                    onEdited: function (t) { if (scroll.host) scroll.host.sshPortVal = t }
                }
            }
        }

        SectionTitle { symbol: "network"; text: "本地客户端服务" }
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
            label: "仓库路径（用于启动本地服务）"
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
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
                    small: true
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
            spacing: 6
            Rectangle {
                width: 6; height: 6; radius: 3
                Layout.alignment: Qt.AlignVCenter
                color: scroll.st.connectedToServer ? pal.ok : pal.red
            }
            Text {
                Layout.fillWidth: true
                text: scroll.st.connectedToServer ? ("服务已连接 · " + (scroll.st.serverBase || "")) : (scroll.st.serverError || "服务未连接")
                color: pal.muted
                font.pixelSize: 12
                elide: Text.ElideRight
            }
        }

        SectionTitle { symbol: "sparkles"; text: "模型对话" }
        RowLayout {
            Layout.fillWidth: true
            spacing: 7
            Text {
                Layout.fillWidth: true
                text: scroll.msConfigured
                      ? ((scroll.ms && scroll.ms.provider ? scroll.ms.provider : "模型") + " · " + (scroll.ms && scroll.ms.model ? scroll.ms.model : ""))
                      : "未配置（自由文本使用本地规则）"
                color: pal.text
                font.pixelSize: 13
                elide: Text.ElideRight
            }
            Btn { text: "模型与 API Key"; kind: "secondary"; small: true; onClicked: app.open_sheet("model") }
        }

        Callout {
            Layout.fillWidth: true
            tone: "info"
            symbol: "shield"
            text: "这里不会保存机器人 IP。地址只保存在当前会话内存；SSH 用户与端口只作为输入默认值。"
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 3
            KVRow { Layout.fillWidth: true; key: "知识库"; value: "kb/"; mono: true }
            KVRow { Layout.fillWidth: true; key: "报告"; value: "reports/ · diagnosis/reports/ · calibration/reports/"; mono: true }
            KVRow { Layout.fillWidth: true; key: "存储"; value: "会话不落盘；偏好只存主题、SSH 用户/端口、并发、服务地址" }
        }
    }
}
