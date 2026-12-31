import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property string k: host ? host.k : ""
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

    function bodyText() {
        switch (k) {
        case "confirmStop": return "立即中断当前任务。如需物理停止机器人运动，请优先使用硬件急停或断电开关。";
        case "confirmDisconnect": {
            var n = scroll.host ? scroll.host.robotCount : 0;
            return n > 1
                ? "断开后将清除当前会话全部 " + n + " 台机器人的连接与待执行计划，机器人端运行状态保持不变。"
                : "断开后将清除当前会话的机器人连接与待执行计划，机器人端运行状态保持不变。";
        }
        case "confirmClearKey": return "清除本地保存的模型 API Key，后续若需使用模型对话可重新配置。";
        case "confirmResetSettings": return "将外观主题、默认 SSH 参数、并发上限和服务地址恢复为默认值。";
        default: return "";
        }
    }

    ColumnLayout {
        id: contentCol
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 10

        Callout {
            Layout.fillWidth: true
            tone: scroll.host ? scroll.host.confirmTone() : "warn"
            symbol: scroll.host ? scroll.host.headSymbol() : "info.circle"
            text: scroll.bodyText()
        }
    }
}
