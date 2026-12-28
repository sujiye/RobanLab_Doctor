import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    property string path: ""
    property string label: ""
    property string symbol: "doc.text"
    visible: path.length > 0
    Layout.fillWidth: true
    implicitHeight: row.implicitHeight + 12
    radius: 6
    color: pal.panelAlt
    border.width: 1
    border.color: pal.line

    RowLayout {
        id: row
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 6
        anchors.rightMargin: 6
        anchors.topMargin: 6
        spacing: 7
        Icon { name: root.symbol; color: pal.blue; size: 12 }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 1
            Text {
                Layout.fillWidth: true
                text: root.label
                color: pal.text
                font.pixelSize: 13
                font.weight: Font.Medium
                elide: Text.ElideRight
            }
            Text {
                Layout.fillWidth: true
                text: root.path
                color: pal.faint
                font.pixelSize: 11
                font.family: "Consolas"
                elide: Text.ElideMiddle
            }
        }
        Icon { name: "chevron.right"; color: pal.faint; size: 8 }
    }
    MouseArea {
        anchors.fill: parent
        cursorShape: Qt.PointingHandCursor
        onClicked: app.open_artifact(root.path)
    }
}
