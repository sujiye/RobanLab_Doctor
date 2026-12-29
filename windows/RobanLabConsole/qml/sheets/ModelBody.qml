import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var ms: st.modelStatus || null
    readonly property bool configured: !!(ms && ms.configured === true)
    readonly property var test: st.modelTest || null
    readonly property string srcText: L.modelSource[ms ? (ms.source || "none") : "none"] || "未配置"
    clip: true
    contentWidth: availableWidth
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

    ColumnLayout {
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            Text {
                Layout.fillWidth: true
                text: scroll.configured
                      ? ((scroll.ms.provider || "模型") + " · " + (scroll.ms.model || ""))
                      : "模型未配置"
                color: pal.text
                font.pixelSize: 14
                font.weight: Font.Medium
                elide: Text.ElideRight
            }
            Pill { text: scroll.configured ? "已配置" : "未配置"; tone: scroll.configured ? "ok" : "warn" }
            Pill { text: scroll.srcText; tone: "muted" }
        }

        Callout {
            Layout.fillWidth: true
            tone: "info"
            symbol: "shield"
            text: "API Key 仅驻留在本机客户端服务进程内存中，不写入磁盘、偏好、报告或知识库；关闭本地服务后需重新输入，环境变量密钥会自动读取。"
        }

        LabeledField {
            label: scroll.configured ? "API Key" : "API Key *"
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                InputField {
                    Layout.fillWidth: true
                    text: scroll.host ? scroll.host.apiKeyVal : ""
                    placeholder: scroll.configured ? "已配置；留空保持不变" : "粘贴 API Key"
                    mono: true
                    password: !(scroll.host && scroll.host.showKeyVal)
                    onEdited: function (t) { if (scroll.host) scroll.host.apiKeyVal = t }
                }
                Btn {
                    text: ""
                    iconName: scroll.host && scroll.host.showKeyVal ? "eye.slash" : "eye"
                    kind: "ghost"
                    small: true
                    onClicked: if (scroll.host) scroll.host.showKeyVal = !scroll.host.showKeyVal
                }
            }
        }

        Text {
            Layout.fillWidth: true
            text: "输入新 Key 会覆盖当前密钥；留空表示保持不变。只粘贴英文/数字密钥，中文或全角字符会被拒绝。"
                  + (scroll.ms && scroll.ms.envAvailable === true ? " 当前还有服务端环境变量密钥可用。" : "")
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }

        LabeledField {
            label: "接口地址 Base URL"
            InputField {
                Layout.fillWidth: true
                text: scroll.host ? scroll.host.baseUrlVal : ""
                placeholder: "https://api.deepseek.com/anthropic"
                mono: true
                onEdited: function (t) { if (scroll.host) scroll.host.baseUrlVal = t }
            }
        }
        Text {
            Layout.fillWidth: true
            text: "需使用 Anthropic Messages 兼容 HTTPS 端点；DeepSeek 请填写 https://api.deepseek.com/anthropic。"
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }

        LabeledField {
            label: "模型"
            InputField {
                Layout.fillWidth: true
                text: scroll.host ? scroll.host.modelVal : ""
                placeholder: "deepseek-flash[1m]"
                mono: true
                onEdited: function (t) { if (scroll.host) scroll.host.modelVal = t }
            }
        }

        Callout {
            visible: scroll.test !== null && scroll.test.ok === true
            Layout.fillWidth: true
            tone: "ok"
            symbol: "checkmark.circle"
            text: scroll.test && scroll.test.ok === true
                  ? ("连通成功 · " + (scroll.test.provider || "") + " " + (scroll.test.model || "") + " · " + Math.round(Number(scroll.test.latencyMs || 0)) + " ms" + (scroll.test.text ? "\n" + scroll.test.text : ""))
                  : ""
        }
        Callout {
            visible: scroll.test !== null && scroll.test.ok !== true
            Layout.fillWidth: true
            tone: "fail"
            symbol: "xmark.circle"
            text: scroll.test && scroll.test.ok !== true ? ("连通失败：" + (scroll.test.error || "未知错误")) : ""
        }

        Callout {
            Layout.fillWidth: true
            tone: "warn"
            symbol: "exclamationmark.triangle"
            text: "发送给模型的上下文不包含机器人 IP 与主机名，知识库与报告内容会自动做 IPv4 脱敏。"
        }

        Text {
            Layout.fillWidth: true
            text: "模型可自主调用只读工作流、靶向实测、代码诊断与 SSH 查询工具取证，高危命令与真实修复均需人工逐次确认。"
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }
}
