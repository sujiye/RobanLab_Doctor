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
            text: "API Key 仅保存在本机运行中的服务端内存中，关闭服务后清除；环境变量中配置的密钥会自动加载。"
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

        Text {
            Layout.fillWidth: true
            text: "接入模型后可辅助调用只读探测、代码诊断与知识检索工具，高风险命令与写入操作均需确认后执行。"
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }
}
