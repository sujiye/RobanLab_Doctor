import QtQuick
import QtQuick.Layouts

PanelBox {
    id: root
    property string symbol: "waveform.path.ecg"
    property string tone: "accent"
    property string title: ""
    property string sub: ""
    property var pills: []
    property real bodySpacing: 8
    default property alias contentData: body.data
    padding: 12
    spacing: 10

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
        spacing: 8
        Rectangle {
            width: 26; height: 26; radius: 7
            color: Qt.rgba(root.tc.r, root.tc.g, root.tc.b, 0.12)
            Icon { anchors.centerIn: parent; name: root.symbol; color: root.tc; size: 12 }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 1
            Text {
                Layout.fillWidth: true
                text: root.title
                color: pal.text
                font.pixelSize: 14
                font.weight: Font.Bold
                wrapMode: Text.Wrap
            }
            Text {
                visible: root.sub.length > 0
                Layout.fillWidth: true
                text: root.sub
                color: pal.muted
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
        }
        Row {
            Layout.alignment: Qt.AlignTop
            spacing: 4
            Repeater {
                model: root.pills || []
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
