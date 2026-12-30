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
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

    function bodyText() {
        switch (k) {
        case "confirmStop": return "停止本地进程不等于停止机器人。机器人端已排队的指令可能继续执行。请用硬件急停/断电优先，前台终端 Ctrl-C 次之；关闭窗口或断开 SSH 不算停止。";
        case "confirmDisconnect": {
            var n = scroll.host ? scroll.host.robotCount : 0;
            return n > 1
                ? "断开只会清除本次会话全部 " + n + " 台机器人的地址与计划，不会改变机器人状态，也不会停止机器人上正在执行的指令。"
                : "断开只会清除本次会话的机器人地址与计划，不会改变机器人状态，也不会停止机器人上正在执行的指令。";
        }
        case "confirmClearKey": return "清除后如无服务端环境变量密钥，模型对话将不可用。机器人任务与安全门禁不受影响。";
        case "confirmResetSettings": return "主题、SSH 默认用户/端口、并发与服务地址会恢复默认；机器人 IP 本来就不在偏好中，无需清除。";
        default: return "";
        }
    }

    ColumnLayout {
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
