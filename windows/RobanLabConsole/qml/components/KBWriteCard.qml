import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    readonly property var write: L.obj(result.kbWrite)
    readonly property bool skipped: write.skipped === true
    visible: result.kbWrite !== null && result.kbWrite !== undefined

    symbol: "book"
    tone: "violet"
    title: "知识库经验"
    sub: skipped ? "本次未写入" : "成功/失败经验已记录（写入前自动 IP 脱敏）"
    bodySpacing: 8

    RowLayout {
        Layout.fillWidth: true
        spacing: 0
        Item { Layout.fillWidth: true }
        Btn { text: "查看"; kind: "ghost"; small: true; onClicked: app.navigate("kb") }
    }

    Callout {
        visible: root.skipped
        Layout.fillWidth: true
        tone: "info"
        text: root.write.reason || "本次没有写入知识库。"
        symbol: "info.circle"
    }
    ColumnLayout {
        visible: !root.skipped
        Layout.fillWidth: true
        spacing: 4
        KVRow { Layout.fillWidth: true; key: "新增事件"; value: String(root.write.eventsWritten || 0); mono: true }
        KVRow { Layout.fillWidth: true; key: "新案例"; value: String(root.write.casesWritten || 0); mono: true }
        KVRow { Layout.fillWidth: true; key: "更新案例"; value: String(root.write.casesUpdated || 0); mono: true }
    }
}
