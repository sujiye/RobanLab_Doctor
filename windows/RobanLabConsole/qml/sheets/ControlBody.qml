import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var activeSession: st.activeSession || null
    readonly property var robot: activeSession ? (activeSession.robot || null) : null
    readonly property var req: st.controlRequest || ({})
    readonly property string phase: req.phase || "baseline"
    readonly property string joint: (req.jointId !== undefined && req.jointId !== null) ? ("ID" + req.jointId) : "指定关节"
    readonly property string phaseDesc: phase === "diff"
        ? "再次刷新并读取 22 个关节，比较变化量识别你刚转动的关节。"
        : (phase === "zero"
           ? "刷新并读取指定关节的软件角度，作为候选 offset 的实际角度。"
           : "刷新并读取 22 个关节实测角（StateJump setStatus → reset 触发 ReadJointValue 刷新缓存），同时保存为后续比较基线。")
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
            Icon { name: "wifi"; color: pal.muted; size: 12 }
            Text {
                Layout.fillWidth: true
                text: scroll.robot ? (scroll.robot.host || "") : "未连接"
                color: pal.text
                font.pixelSize: 14
                font.family: "Consolas"
            }
            Pill { text: scroll.phase === "diff" ? "识别对比" : (scroll.phase === "zero" ? "零点读取" : "读取基线"); tone: "orange" }
        }

        Callout {
            Layout.fillWidth: true
            tone: "warn"
            symbol: "exclamationmark.triangle"
            text: "控制读会短暂占用 BodyHub 状态机。只执行 StateJump setStatus → reset 触发 ReadJointValue 刷新，不发布运动、不改扭矩、不写 offset、不重启节点。"
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            KVRow { Layout.fillWidth: true; key: "本次阶段"; value: scroll.phaseDesc }
            KVRow { Layout.fillWidth: true; key: "目标关节"; value: scroll.joint; mono: true }
            KVRow { Layout.fillWidth: true; key: "前置条件"; value: "机器人已支撑 · BodyHub preReady · masterID=0" }
            KVRow { Layout.fillWidth: true; key: "退出保护"; value: "脚本 trap 确保 reset；结束后检查状态回到 preReady、masterID=0" }
            KVRow { Layout.fillWidth: true; key: "立即停止"; value: "硬件急停/断电优先；前台终端 Ctrl-C。关闭客户端或断开 SSH 不算停止。" }
        }

        Callout {
            Layout.fillWidth: true
            tone: "fail"
            symbol: "xmark.circle"
            text: "如果读取失败、状态机未释放，或机器人不在 preReady，立即停止，不要继续标定。本次批准只对这一个阶段有效。"
        }

        CheckLine {
            checked: scroll.st.controlChecked === true
            title: "我确认机器人已支撑、现场安全，并批准这一次控制读"
            subtitle: "不运动、不改扭矩；只是刷新并读取关节角。"
            onToggled: function (value) { app.set_ui("controlChecked", value) }
        }
    }
}
