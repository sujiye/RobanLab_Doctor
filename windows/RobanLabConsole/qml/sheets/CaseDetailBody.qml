import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var item: st.selectedCase || null
    readonly property var playbook: item ? L.list(item.playbook) : []
    readonly property var checkIds: item ? L.list(item.checkIds) : []
    readonly property var caveats: item ? L.list(item.caveats) : []
    readonly property int attempts: (item && item.stats && item.stats.attempts) ? item.stats.attempts : 0
    readonly property int successes: (item && item.stats && item.stats.successes) ? item.stats.successes : 0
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
            visible: scroll.item !== null
            Layout.fillWidth: true
            spacing: 6
            Pill { text: scroll.item ? (scroll.item.component || "通用") : "通用"; tone: "muted" }
            Pill { visible: scroll.item && scroll.item.degraded === true; text: "暂停自动采用"; tone: "fail" }
            Pill {
                visible: !(scroll.item && scroll.item.degraded === true)
                text: scroll.item && scroll.item.autoRepairable === true ? "可自动" : "人工处理"
                tone: scroll.item && scroll.item.autoRepairable === true ? "accent" : "blue"
            }
            Pill { text: scroll.item && scroll.item.source === "seed" ? "预置案例" : "现场习得"; tone: "muted" }
            Item { Layout.fillWidth: true }
        }

        Text {
            Layout.fillWidth: true
            visible: scroll.item !== null
            text: scroll.item ? (scroll.item.title || "") : ""
            color: pal.text
            font.pixelSize: 17
            font.weight: Font.Bold
            wrapMode: Text.Wrap
        }

        RowLayout {
            visible: scroll.item !== null
            Layout.fillWidth: true
            spacing: 8
            Text {
                text: scroll.attempts > 0 ? (scroll.successes + "/" + scroll.attempts + " 成功") : "未运行"
                color: pal.muted
                font.pixelSize: 12
            }
            Text {
                visible: !!(scroll.item && scroll.item.updatedAt)
                text: scroll.item && scroll.item.updatedAt ? ("· 更新于 " + fmt.relativeIso(String(scroll.item.updatedAt))) : ""
                color: pal.muted
                font.pixelSize: 12
            }
            Text {
                visible: !!(scroll.item && scroll.item.cooldownMs)
                text: scroll.item && scroll.item.cooldownMs ? ("· 再次自动尝试前需等待 " + Math.floor(Number(scroll.item.cooldownMs) / 60000) + " 分钟") : ""
                color: pal.muted
                font.pixelSize: 12
            }
            Text {
                visible: !!(scroll.item && scroll.item.recurrences > 0)
                text: scroll.item && scroll.item.recurrences > 0 ? ("· 复发 " + scroll.item.recurrences + " 次") : ""
                color: pal.muted
                font.pixelSize: 12
            }
            Item { Layout.fillWidth: true }
        }

        Callout {
            visible: !!(scroll.item && scroll.item.containsIp === true)
            Layout.fillWidth: true
            tone: "warn"
            symbol: "info.circle"
            text: "该案例记录中的历史地址已脱敏处理。"
        }

        SectionTitle { visible: scroll.item !== null; symbol: "bolt"; text: "修复剧本" }

        Text {
            visible: scroll.item !== null && scroll.playbook.length === 0
            text: "没有可执行剧本，仅人工建议。"
            color: pal.faint
            font.pixelSize: 13
        }

        Repeater {
            model: scroll.playbook
            delegate: RowLayout {
                id: stepRow
                required property var modelData
                required property int index
                Layout.fillWidth: true
                spacing: 6
                Text {
                    Layout.alignment: Qt.AlignTop
                    text: String(stepRow.index + 1)
                    color: pal.orange
                    font.pixelSize: 11
                    font.weight: Font.Bold
                    font.family: "Consolas"
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 1
                    Text {
                        Layout.fillWidth: true
                        text: (stepRow.modelData && stepRow.modelData.action) || ""
                        color: pal.text
                        font.pixelSize: 13
                        font.family: "Consolas"
                        wrapMode: Text.Wrap
                    }
                    Text {
                        visible: !!(stepRow.modelData && stepRow.modelData.note)
                        Layout.fillWidth: true
                        text: stepRow.modelData ? (stepRow.modelData.note || "") : ""
                        color: pal.muted
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
            }
        }

        SectionTitle { visible: scroll.item !== null && scroll.item.preconditions !== undefined && scroll.item.preconditions !== null; symbol: "lock"; text: "前置条件" }
        Text {
            visible: scroll.item !== null && scroll.item.preconditions !== undefined && scroll.item.preconditions !== null
            Layout.fillWidth: true
            text: scroll.item && scroll.item.preconditions !== undefined && scroll.item.preconditions !== null ? L.compact(scroll.item.preconditions) : ""
            color: pal.muted
            font.pixelSize: 12
            lineHeight: 1.3
            wrapMode: Text.Wrap
        }

        SectionTitle { visible: scroll.item !== null && scroll.item.verification !== undefined && scroll.item.verification !== null; symbol: "checkmark.circle"; text: "验证" }
        Text {
            visible: scroll.item !== null && scroll.item.verification !== undefined && scroll.item.verification !== null
            Layout.fillWidth: true
            text: scroll.item && scroll.item.verification !== undefined && scroll.item.verification !== null ? L.compact(scroll.item.verification) : ""
            color: pal.muted
            font.pixelSize: 12
            lineHeight: 1.3
            wrapMode: Text.Wrap
        }

        SectionTitle { visible: scroll.item !== null; symbol: "activity"; text: "故障签名" }
        Flow {
            visible: scroll.item !== null
            Layout.fillWidth: true
            spacing: 4
            height: childrenRect.height
            Repeater {
                model: scroll.checkIds
                delegate: Pill { required property var modelData; text: String(modelData); tone: "muted" }
            }
        }

        SectionTitle { visible: !!(scroll.item && scroll.item.notes && scroll.item.notes.length > 0); symbol: "doc.text"; text: "现场备注" }
        Text {
            visible: !!(scroll.item && scroll.item.notes && scroll.item.notes.length > 0)
            Layout.fillWidth: true
            text: scroll.item ? (scroll.item.notes || "") : ""
            color: pal.text
            font.pixelSize: 13
            wrapMode: Text.Wrap
        }

        SectionTitle { visible: scroll.caveats.length > 0; symbol: "exclamationmark.triangle"; text: "注意事项" }
        Repeater {
            model: scroll.caveats
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 5
                Icon {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: 1
                    name: "exclamationmark.triangle"
                    color: pal.warn
                    size: 9
                }
                Text {
                    Layout.fillWidth: true
                    text: String(modelData)
                    color: pal.text
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
            }
        }
    }
}
