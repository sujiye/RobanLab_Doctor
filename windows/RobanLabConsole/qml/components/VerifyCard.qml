import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var result: ({})
    readonly property var verify: L.obj(result.verify)
    readonly property bool ok: verify.verified === true
    readonly property var changes: L.list(verify.changes)
    visible: result.verify !== null && result.verify !== undefined

    symbol: ok ? "checkmark.shield" : "exclamationmark.triangle"
    tone: ok ? "accent" : "fail"
    title: "修复后复检"
    sub: (ok ? "目标检查项全部通过" : "目标检查项仍未全部通过") + " · 前后对比"
    pills: [{ text: ok ? "PASS" : "FAIL", tone: ok ? "ok" : "fail" }]
    bodySpacing: 6

    Rectangle {
        visible: root.changes.length > 0
        Layout.fillWidth: true
        implicitHeight: vCol.implicitHeight
        radius: 6
        color: pal.panel
        border.width: 1
        border.color: pal.line
        clip: true

        ColumnLayout {
            id: vCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            spacing: 0
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: 24
                color: pal.panelAlt
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 6
                    anchors.rightMargin: 6
                    spacing: 0
                    Text { Layout.fillWidth: true; text: "检查项"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                    Text { Layout.preferredWidth: 70; text: "修复前"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                    Text { Layout.preferredWidth: 70; text: "修复后"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold }
                }
            }
            Repeater {
                model: root.changes
                delegate: RowLayout {
                    id: changeRow
                    required property var modelData
                    Layout.fillWidth: true
                    Layout.leftMargin: 6
                    Layout.rightMargin: 6
                    Layout.topMargin: 4
                    Layout.bottomMargin: 4
                    spacing: 0
                    Text {
                        Layout.fillWidth: true
                        text: changeRow.modelData.id || ""
                        color: pal.text
                        font.pixelSize: 12
                        font.family: "Consolas"
                        elide: Text.ElideRight
                    }
                    Item {
                        Layout.preferredWidth: 70
                        Layout.preferredHeight: 20
                        Pill {
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            text: L.severityText(changeRow.modelData.before)
                            tone: L.severityTone(changeRow.modelData.before)
                        }
                    }
                    Item {
                        Layout.preferredWidth: 70
                        Layout.preferredHeight: 20
                        Pill {
                            anchors.left: parent.left
                            anchors.verticalCenter: parent.verticalCenter
                            text: L.severityText(changeRow.modelData.after)
                            tone: changeRow.modelData.after === "ok" ? "ok" : (changeRow.modelData.after === "fail" ? "fail" : "muted")
                        }
                    }
                }
            }
        }
    }

    Text {
        visible: !root.ok
        text: "复检未通过时，本次修复不会被记为“有效经验”。"
        color: pal.faint
        font.pixelSize: 12
    }
}
