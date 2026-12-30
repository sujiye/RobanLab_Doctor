import QtQuick
import QtQuick.Layouts

// 运动测试页右侧可滑动/展开的分组卡片（点击标题展开或收起）
Rectangle {
    id: root
    property string title: ""
    property string subtitle: ""
    property string symbol: ""
    property string badge: ""
    property string badgeTone: "muted"
    property bool expanded: false
    default property alias contentData: body.data

    Layout.fillWidth: true
    implicitHeight: mainCol.implicitHeight
    radius: 10
    color: pal.panel
    border.width: 1
    border.color: expanded ? pal.lineStrong : pal.line

    ColumnLayout {
        id: mainCol
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        spacing: 0

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: headRow.implicitHeight + 20
            radius: 10
            color: "transparent"
            RowLayout {
                id: headRow
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: 12
                anchors.rightMargin: 12
                spacing: 8
                Icon { visible: root.symbol.length > 0; name: root.symbol; color: pal.muted; size: 12 }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 1
                    Text {
                        Layout.fillWidth: true
                        text: root.title
                        color: pal.text
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        wrapMode: Text.Wrap
                    }
                    Text {
                        visible: root.subtitle.length > 0
                        Layout.fillWidth: true
                        text: root.subtitle
                        color: pal.faint
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
                Pill { visible: root.badge.length > 0; text: root.badge; tone: root.badgeTone }
                Icon {
                    name: root.expanded ? "chevron.down" : "chevron.right"
                    color: pal.muted
                    size: 10
                }
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.expanded = !root.expanded
            }
        }

        ColumnLayout {
            id: body
            visible: root.expanded
            opacity: root.expanded ? 1 : 0
            Behavior on opacity { NumberAnimation { duration: 120 } }
            Layout.fillWidth: true
            Layout.leftMargin: 12
            Layout.rightMargin: 12
            Layout.topMargin: 2
            Layout.bottomMargin: 12
            spacing: 8
        }
    }
}
