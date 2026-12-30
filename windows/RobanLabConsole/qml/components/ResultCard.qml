import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

PanelBox {
    id: root
    property string symbol: "waveform.path.ecg"
    property string tone: "accent"
    property string title: ""
    property string sub: ""
    property var pills: []
    property real bodySpacing: 12
    default property alias contentData: body.data
    padding: 16
    spacing: 12

    function toneColor(name) {
        switch (name) {
        case "ok": case "success": return pal.ok;
        case "warn": case "amber": return pal.warn;
        case "fail": case "red": return pal.red;
        case "unknown": case "blue": return pal.blue;
        case "violet": return pal.violet;
        case "orange": return pal.orange;
        case "accent": return pal.accentFg;
        default: return pal.muted;
        }
    }
    readonly property color tc: toneColor(tone)

    RowLayout {
        Layout.fillWidth: true
        spacing: 10
        Rectangle {
            Layout.alignment: Qt.AlignTop
            width: 32; height: 32; radius: 8
            color: Qt.rgba(root.tc.r, root.tc.g, root.tc.b, 0.12)
            Icon { anchors.centerIn: parent; name: root.symbol; color: root.tc; size: 15 }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 2
            Text {
                Layout.fillWidth: true
                text: root.title
                color: pal.text
                font.pixelSize: 16
                font.weight: Font.DemiBold
                wrapMode: Text.Wrap
            }
            Text {
                visible: root.sub.length > 0
                Layout.fillWidth: true
                text: root.sub
                color: pal.muted
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }
        }
        Flow {
            visible: L.list(root.pills).length > 0
            Layout.alignment: Qt.AlignTop
            Layout.maximumWidth: Math.min(340, Math.max(120, root.width * 0.42))
            layoutDirection: Qt.RightToLeft
            spacing: 6
            Repeater {
                model: L.list(root.pills)
                delegate: Pill {
                    required property var modelData
                    text: modelData.text || ""
                    tone: modelData.tone || "muted"
                    symbol: modelData.symbol || ""
                }
            }
        }
    }

    ColumnLayout {
        id: body
        Layout.fillWidth: true
        spacing: root.bodySpacing
    }
}
