import QtQuick
import QtQuick.Layouts

ResultCard {
    id: root
    property string path: ""
    symbol: "doc.text"
    tone: "blue"
    title: "诊断报告"
    sub: "Markdown 已写入本地报告目录"
    bodySpacing: 8

    Rectangle {
        Layout.fillWidth: true
        implicitHeight: fileRow.implicitHeight + 16
        radius: 8
        color: pal.panelAlt
        border.width: 1
        border.color: pal.line
        RowLayout {
            id: fileRow
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 8
            anchors.rightMargin: 8
            anchors.topMargin: 8
            spacing: 7
            Icon { name: "doc.text"; color: pal.blue; size: 14 }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 1
                Text {
                    Layout.fillWidth: true
                    text: fmt.fileName(root.path)
                    color: pal.text
                    font.pixelSize: 13
                    font.weight: Font.Medium
                    elide: Text.ElideMiddle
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
            Icon { name: "chevron.right"; color: pal.faint; size: 9 }
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: app.open_artifact(root.path)
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: 6
        Btn {
            text: "在报告中查看"
            kind: "secondary"
            small: true
            onClicked: {
                app.navigate("reports");
                app.load_reports();
                app.load_report(root.path);
            }
        }
        Btn {
            text: "复制路径"
            kind: "ghost"
            small: true
            onClicked: app.copy_to_pasteboard(root.path)
        }
        Item { Layout.fillWidth: true }
        Text {
            Layout.maximumWidth: 220
            text: root.path
            color: pal.faint
            font.pixelSize: 11
            font.family: "Consolas"
            elide: Text.ElideMiddle
        }
    }
}
