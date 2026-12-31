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
        ? "再次读取 22 个关节角度，比较变化量以识别刚转动的关节。"
        : (phase === "zero"
           ? "读取指定关节当前的零位角度，作为偏移补丁的实际角度。"
           : "刷新并读取 22 个关节当前角度，保存为后续对比基线。")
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
            text: "本次读取将短暂刷新 22 个关节角度并自动释放状态机，请确认机器人已支撑稳固。"
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            KVRow { Layout.fillWidth: true; key: "本次阶段"; value: scroll.phaseDesc }
            KVRow { Layout.fillWidth: true; key: "目标关节"; value: scroll.joint; mono: true }
            KVRow { Layout.fillWidth: true; key: "前置条件"; value: "机器人已支撑稳固，处于就绪待机状态" }
            KVRow { Layout.fillWidth: true; key: "自动恢复"; value: "读取完成后自动释放状态机并回到待机状态" }
            KVRow { Layout.fillWidth: true; key: "立即停止"; value: "物理停止请使用硬件急停或断电开关。" }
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
            subtitle: "执行后自动释放状态机并返回最新关节角。"
            onToggled: function (value) { app.set_ui("controlChecked", value) }
        }
    }
}
