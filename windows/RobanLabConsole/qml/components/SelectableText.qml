import QtQuick
import QtQuick.Controls

// 只读可选文本：替代普通 Text，用于聊天气泡/模型回复/提示等“对话框文字”。
// 支持鼠标拖选、Ctrl+C、右键菜单（复制 / 全选 / 复制全部）；markdown=true 时按 Markdown 渲染。
TextEdit {
    id: root
    property bool markdown: false

    readOnly: true
    selectByMouse: true
    persistentSelection: true
    activeFocusOnPress: true
    wrapMode: TextEdit.Wrap
    textFormat: root.markdown ? TextEdit.MarkdownText : TextEdit.PlainText
    color: pal.text
    selectionColor: pal.accent
    selectedTextColor: pal.accentInk
    cursorVisible: false
    onLinkActivated: function(link) { Qt.openUrlExternally(link) }

    Menu {
        id: contextMenu
        MenuItem {
            text: "复制"
            font.pixelSize: 13
            enabled: root.selectedText.length > 0
            onTriggered: {
                root.copy();
                if (typeof app !== "undefined" && app) app.toast("已复制", "", "ok");
            }
        }
        MenuItem {
            text: "全选"
            font.pixelSize: 13
            onTriggered: {
                root.forceActiveFocus();
                root.selectAll();
            }
        }
        MenuItem {
            text: "复制全部"
            font.pixelSize: 13
            onTriggered: {
                if (typeof app !== "undefined" && app) app.copy_to_pasteboard(root.text);
            }
        }
        background: Rectangle {
            implicitWidth: 150
            color: pal.panel
            border.width: 1
            border.color: pal.line
            radius: 6
        }
    }

    TapHandler {
        acceptedButtons: Qt.RightButton
        onTapped: function(eventPoint) {
            root.forceActiveFocus();
            contextMenu.popup();
        }
    }
}
