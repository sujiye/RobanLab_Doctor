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
            text: "API Key 只保存在本机客户端服务进程内存。不写入磁盘、偏好、报告或知识库；浏览器/界面之后不会再次携带它。关闭客户端服务后需要重新输入（环境变量密钥除外）。"
        }

        LabeledField {
            label: "API Key " + (scroll.configured ? "" : "（必填）")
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
            label: "Base URL（Anthropic Messages 兼容端点）"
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
            text: "必须 HTTPS；仅 localhost 允许 HTTP。DeepSeek 请填 https://api.deepseek.com/anthropic（只填域名会 404）。"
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
            text: "模型会看到对话上下文、工具结果和最近一次运行摘要（不含机器人 IP/主机名）。知识库与报告内容在送入模型前会做 IPv4 脱敏；请仍不要在聊天里粘贴不必要的敏感信息。"
        }

        Text {
            Layout.fillWidth: true
            text: "模型会自主调用工具（robot_exec SSH：普通命令直接执行、高危需你在弹窗确认；靶向实测；只读工作流；学生代码诊断）收集证据并提交动作卡；ATTENTION 禁止项（重启/卸力/写零位等）不会执行。真实修复仍走“计划 → 二次确认 → 服务端复核”。"
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }
}
