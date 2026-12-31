import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property string text: String(st.artifactText || "")
    readonly property string err: st.artifactError ? String(st.artifactError) : ""
    clip: true
    contentWidth: availableWidth
    contentHeight: contentCol.implicitHeight + 32
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
    Component.onCompleted: {
        if (contentItem && contentItem.boundsBehavior !== undefined) {
            contentItem.boundsBehavior = Flickable.StopAtBounds
            contentItem.boundsMovement = Flickable.StopAtBounds
        }
    }

    ColumnLayout {
        id: contentCol
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 8

        Callout {
            visible: scroll.err.length > 0
            Layout.fillWidth: true
            tone: "fail"
            symbol: "xmark.circle"
            text: scroll.err
        }

        RowLayout {
            visible: scroll.err.length === 0 && scroll.text.length === 0
            spacing: 6
            Spinner { size: 12; color: pal.accent }
            Text { text: "读取中…"; color: pal.muted; font.pixelSize: 13 }
        }

        Rectangle {
            visible: scroll.err.length === 0 && scroll.text.length > 0
            Layout.fillWidth: true
            implicitHeight: codeEdit.contentHeight + 24
            radius: 8
            color: pal.terminalBg
            TextEdit {
                id: codeEdit
                x: 12
                y: 12
                width: parent.width - 24
                height: contentHeight
                readOnly: true
                selectByMouse: true
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                text: scroll.text
                color: pal.terminalText
                selectionColor: pal.accent
                selectedTextColor: pal.accentInk
                font.pixelSize: 12
                font.family: "Consolas"
            }
        }
    }
}
