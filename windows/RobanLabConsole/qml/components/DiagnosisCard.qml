import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    property bool findingsExpanded: false
    property bool hypothesesExpanded: false
    readonly property var findings: L.list(result.findings)
    readonly property var hypotheses: L.list(result.hypotheses)
    readonly property var needs: L.list(result.needsUserInput)
    readonly property var visibleFindings: findingsExpanded ? findings : findings.slice(0, 3)
    readonly property var visibleHypotheses: hypothesesExpanded ? hypotheses : hypotheses.slice(0, 3)

    symbol: "sparkles"
    tone: "violet"
    title: "归因与建议"
    sub: findings.length + " 条发现 · " + hypotheses.length + " 个候选原因 · " + needs.length + " 个待确认"
    bodySpacing: 12

    // 发现
    ColumnLayout {
        visible: root.findings.length > 0
        Layout.fillWidth: true
        spacing: 8
        SectionTitle { symbol: "activity"; text: "关键发现" }
        Repeater {
            model: root.visibleFindings
            delegate: Rectangle {
                id: fCard
                required property var modelData
                Layout.fillWidth: true
                implicitHeight: fCol.implicitHeight + 24
                radius: 8
                color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.65)
                border.width: 1
                border.color: pal.line
                ColumnLayout {
                    id: fCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 12
                    spacing: 5
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Pill {
                            text: L.severityText(fCard.modelData.severity)
                            tone: L.severityTone(fCard.modelData.severity)
                        }
                        Text {
                            Layout.fillWidth: true
                            text: fCard.modelData.id || ""
                            color: pal.muted
                            font.pixelSize: 13
                            font.family: "Consolas"
                            elide: Text.ElideRight
                        }
                        Text {
                            text: (fCard.modelData.category || "常规") + " · 置信度 " + L.confidenceText(fCard.modelData.confidence || "low")
                            color: pal.muted
                            font.pixelSize: 12
                        }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: fCard.modelData.statement || ""
                        color: pal.text
                        font.pixelSize: 14
                        lineHeight: 1.25
                        wrapMode: Text.Wrap
                    }
                }
            }
        }
        Btn {
            visible: root.findings.length > 3
            text: root.findingsExpanded ? "收起发现" : ("展开其余 " + (root.findings.length - 3) + " 条发现")
            kind: "ghost"
            onClicked: root.findingsExpanded = !root.findingsExpanded
        }
    }

    // 候选原因
    ColumnLayout {
        visible: root.hypotheses.length > 0
        Layout.fillWidth: true
        spacing: 8
        SectionTitle { symbol: "sparkles"; text: "候选原因" }
        Repeater {
            model: root.visibleHypotheses
            delegate: Rectangle {
                id: hCard
                required property var modelData
                Layout.fillWidth: true
                implicitHeight: hCol.implicitHeight + 24
                radius: 8
                color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.65)
                border.width: 1
                border.color: pal.line
                ColumnLayout {
                    id: hCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 12
                    spacing: 6
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Text {
                            Layout.fillWidth: true
                            text: hCard.modelData.id || "候选原因"
                            color: pal.muted
                            font.pixelSize: 13
                            font.family: "Consolas"
                            elide: Text.ElideRight
                        }
                        Pill { text: "置信度 " + L.confidenceText(hCard.modelData.confidence || "low"); tone: "muted" }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: hCard.modelData.statement || ""
                        color: pal.text
                        font.pixelSize: 14
                        lineHeight: 1.25
                        wrapMode: Text.Wrap
                    }
                    Flow {
                        visible: L.list(hCard.modelData.evidence).length > 0
                        Layout.fillWidth: true
                        spacing: 6
                        Repeater {
                            model: L.list(hCard.modelData.evidence).slice(0, 6)
                            delegate: Pill {
                                required property var modelData
                                maxTextWidth: 220
                                text: String(modelData)
                                tone: "muted"
                            }
                        }
                    }
                }
            }
        }
        Btn {
            visible: root.hypotheses.length > 3
            text: root.hypothesesExpanded ? "收起候选原因" : ("展开其余 " + (root.hypotheses.length - 3) + " 个候选原因")
            kind: "ghost"
            onClicked: root.hypothesesExpanded = !root.hypothesesExpanded
        }
    }

    // 待确认
    ColumnLayout {
        visible: root.needs.length > 0
        Layout.fillWidth: true
        spacing: 6
        SectionTitle { symbol: "questionmark.circle"; text: "还需要现场核对" }
        Repeater {
            model: root.needs
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 8
                Icon {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: 3
                    name: "exclamationmark.triangle"
                    color: pal.warn
                    size: 13
                }
                Text {
                    Layout.fillWidth: true
                    text: String(modelData)
                    color: pal.text
                    font.pixelSize: 14
                    wrapMode: Text.Wrap
                }
            }
        }
    }
}
