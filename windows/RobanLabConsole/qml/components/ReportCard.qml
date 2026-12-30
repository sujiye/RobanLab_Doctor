import QtQuick
import QtQuick.Layouts

ResultCard {
    id: root
    property string path: ""
    symbol: "doc.text"
    tone: "blue"
    title: "诊断报告"
    sub: "报告已保存至本地报告目录"
    bodySpacing: 10

    Rectangle {
        Layout.fillWidth: true
        implicitHeight: fileRow.implicitHeight + 22
        radius: 8
        color: pal.panelAlt
        border.width: 1
        border.color: pal.line
        RowLayout {
            id: fileRow
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 12
            anchors.rightMargin: 12
            anchors.topMargin: 11
            spacing: 10
            Icon { name: "doc.text"; color: pal.blue; size: 16 }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2
                Text {
                    Layout.fillWidth: true
                    text: fmt.fileName(root.path)
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    elide: Text.ElideMiddle
                }
                Text {
                    Layout.fillWidth: true
                    text: root.path
                    color: pal.muted
                    font.pixelSize: 12
                    font.family: "Consolas"
                    elide: Text.ElideMiddle
                }
            }
            Icon { name: "chevron.right"; color: pal.muted; size: 12 }
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: app.open_artifact(root.path)
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: 8
        Btn {
            text: "查看完整报告"
            iconName: "doc.text"
            kind: "primary"
            onClicked: {
                app.navigate("reports");
                app.load_reports();
                app.load_report(root.path);
            }
        }
        Btn {
            text: "复制路径"
            iconName: "doc.on.doc"
            kind: "secondary"
            onClicked: app.copy_to_pasteboard(root.path)
        }
        Item { Layout.fillWidth: true }
    }
}
