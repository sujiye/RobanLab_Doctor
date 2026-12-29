import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    readonly property var findings: L.list(result.findings)
    readonly property var hypotheses: L.list(result.hypotheses)
    readonly property var needs: L.list(result.needsUserInput)

    symbol: "sparkles"
    tone: "violet"
    title: "归因与建议"
    sub: findings.length + " 条发现 · " + hypotheses.length + " 个候选原因 · " + needs.length + " 个待确认"
    bodySpacing: 10

    // 发现
    ColumnLayout {
        visible: root.findings.length > 0
        Layout.fillWidth: true
        spacing: 6
        SectionTitle { symbol: "activity"; text: "发现" }
        Repeater {
            model: root.findings.slice(0, 12)
            delegate: Rectangle {
                id: fCard
                required property var modelData
                Layout.fillWidth: true
                implicitHeight: fCol.implicitHeight + 16
                radius: 8
                color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.6)
                ColumnLayout {
                    id: fCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 8
                    spacing: 2
                    RowLayout {
                        spacing: 6
                        Pill {
                            text: L.severityText(fCard.modelData.severity)
                            tone: L.severityTone(fCard.modelData.severity)
                        }
                        Text {
                            text: fCard.modelData.id || ""
                            color: pal.muted
                            font.pixelSize: 13
                            font.family: "Consolas"
                        }
                        Text {
                            text: (fCard.modelData.category || "常规") + " · 置信度 " + L.confidenceText(fCard.modelData.confidence || "low")
                            color: pal.faint
                            font.pixelSize: 12
                        }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: fCard.modelData.statement || ""
                        color: pal.text
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                }
            }
        }
    }

    // 候选原因
    ColumnLayout {
        visible: root.hypotheses.length > 0
        Layout.fillWidth: true
        spacing: 6
        SectionTitle { symbol: "sparkles"; text: "候选原因" }
        Repeater {
            model: root.hypotheses.slice(0, 10)
            delegate: Rectangle {
                id: hCard
                required property var modelData
                Layout.fillWidth: true
                implicitHeight: hCol.implicitHeight + 16
                radius: 8
                color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.6)
                ColumnLayout {
                    id: hCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 8
                    spacing: 3
                    RowLayout {
                        spacing: 6
                        Text {
                            text: hCard.modelData.id || "候选假设"
                            color: pal.muted
                            font.pixelSize: 13
                            font.family: "Consolas"
                        }
                        Pill { text: "置信度 " + L.confidenceText(hCard.modelData.confidence || "low"); tone: "muted" }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: hCard.modelData.statement || ""
                        color: pal.text
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                    Flow {
                        visible: L.list(hCard.modelData.evidence).length > 0
                        Layout.fillWidth: true
                        spacing: 4
                        Repeater {
                            model: L.list(hCard.modelData.evidence).slice(0, 6)
                            delegate: Pill {
                                required property var modelData
                                text: String(modelData)
                                tone: "muted"
                            }
                        }
                    }
                }
            }
        }
    }

    // 待确认
    ColumnLayout {
        visible: root.needs.length > 0
        Layout.fillWidth: true
        spacing: 4
        SectionTitle { symbol: "questionmark.circle"; text: "还需要你确认" }
        Repeater {
            model: root.needs
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 6
                Icon {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: 2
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
