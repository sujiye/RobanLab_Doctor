import QtQuick
import QtQuick.Layouts

ColumnLayout {
    id: root
    property var msg: ({})
    readonly property string runId: msg.runId || ""
    readonly property var run: app.stateStore.data.runs[runId] || null
    property int tick: 0
    width: parent ? parent.width : 0
    spacing: 10
    visible: run !== null

    Timer {
        interval: 1000
        repeat: true
        running: root.run !== null && root.run.status === "running"
        onTriggered: root.tick += 1
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: 8
        Icon {
            name: root.run && root.run.status === "running" ? "hourglass" : "waveform.path.ecg"
            color: root.run && root.run.status === "running" ? pal.accent : pal.muted
            size: 11
        }
        Text {
            text: root.run ? (root.run.label || "") : ""
            color: pal.text
            font.pixelSize: 14
            font.weight: Font.DemiBold
        }
        Pill { visible: root.run && root.run.demo === true; text: "演示"; tone: "violet"; symbol: "sparkle" }
        Pill {
            text: root.run && root.run.status === "running" ? "运行中" : ((root.run && root.run.status === "completed") ? "完成" : "失败")
            tone: root.run && root.run.status === "running" ? "accent" : ((root.run && root.run.status === "completed") ? "ok" : "fail")
        }
        Text {
            visible: !!(root.run && root.run.rules && root.run.rules.sha256)
            text: root.run && root.run.rules && root.run.rules.sha256 ? ("rules " + String(root.run.rules.sha256).slice(0, 8)) : ""
            color: pal.faint
            font.pixelSize: 11
            font.family: "Consolas"
        }
        Item { Layout.fillWidth: true }
        Text {
            visible: root.run && root.run.status === "running"
            text: root.run ? fmt.elapsedSince(root.run.startedAt + 0 * root.tick) : ""
            color: pal.faint
            font.pixelSize: 12
            font.family: "Consolas"
        }
        Btn {
            visible: !!(root.run && root.run.status === "running")
            text: "停止…"
            kind: "ghost"
            small: true
            onClicked: app.request_cancel_run()
        }
        Text {
            visible: !!(root.run && root.run.status !== "running" && root.run.endedAt)
            text: root.run && root.run.endedAt ? fmt.duration((root.run.endedAt || 0) - (root.run.startedAt || 0)) : ""
            color: pal.faint
            font.pixelSize: 12
            font.family: "Consolas"
        }
    }

    Loader {
        Layout.fillWidth: true
        visible: root.run !== null
        sourceComponent: (root.run && (root.run.status === "running" || root.run.result === null)) ? runCardComp : resultComp
        onLoaded: {
            if (!item) return;
            if (root.run && (root.run.status === "running" || root.run.result === null)) {
                item.run = Qt.binding(function() { return root.run; });
            } else {
                item.result = Qt.binding(function() { return root.run ? root.run.result : null; });
                item.run = Qt.binding(function() { return root.run; });
            }
        }
        Connections {
            target: root
            function onRunChanged() { /* loader binding re-evaluates */ }
        }
    }

    Component {
        id: runCardComp
        RunCard { width: root.width }
    }
    Component {
        id: resultComp
        ResultCards { width: root.width }
    }

    Callout {
        visible: root.run !== null && (root.run.error || "").length > 0 && root.run.status !== "running"
        Layout.fillWidth: true
        tone: "fail"
        text: root.run ? (root.run.error || "") : ""
    }
}
