import QtQuick
import QtQuick.Layouts

// 降级决策树中的单条规则卡片（原生 QML，替代原网页 SVG 中的规则框）
Rectangle {
    id: root
    property string title: ""
    property string detail: ""
    property string tone: "info"
    readonly property color tc: tone === "ok" ? pal.ok
        : tone === "warn" ? pal.warn
        : tone === "fail" ? pal.red
        : pal.blue

    Layout.fillWidth: true
    implicitHeight: col.implicitHeight + 14
    radius: 6
    color: Qt.rgba(tc.r, tc.g, tc.b, 0.10)
    border.width: 1
    border.color: Qt.rgba(tc.r, tc.g, tc.b, 0.45)

    ColumnLayout {
        id: col
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 8
        spacing: 2
        Text {
            Layout.fillWidth: true
            text: root.title
            color: root.tc
            font.pixelSize: 13
            font.weight: Font.DemiBold
            wrapMode: Text.Wrap
        }
        Text {
            visible: root.detail.length > 0
            Layout.fillWidth: true
            text: root.detail
            color: pal.muted
            font.pixelSize: 12
            wrapMode: Text.Wrap
            lineHeight: 1.25
        }
    }
}
