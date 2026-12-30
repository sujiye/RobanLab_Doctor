import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Effects
import "../labels.js" as L

Item {
    id: root
    property var msg: ({})
    readonly property var attachments: L.list(msg ? msg.attachments : null)
    property string zoomUrl: ""
    property string zoomTitle: ""
    width: parent ? parent.width : 0
    implicitHeight: bubble.implicitHeight
    height: implicitHeight

    Popup {
        id: imgPopup
        parent: Overlay.overlay
        anchors.centerIn: parent
        width: Math.min(860, parent ? parent.width - 48 : 780)
        height: Math.min(640, parent ? parent.height - 48 : 580)
        modal: true
        focus: true
        padding: 16
        background: Rectangle { color: pal.panel; radius: 12; border.width: 1; border.color: pal.lineStrong }
        contentItem: ColumnLayout {
            spacing: 10
            RowLayout {
                Layout.fillWidth: true
                Text {
                    Layout.fillWidth: true
                    text: root.zoomTitle || "现场照片原图"
                    color: pal.text
                    font.pixelSize: 15
                    font.weight: Font.DemiBold
                    elide: Text.ElideMiddle
                }
                Btn { iconName: "xmark"; kind: "ghost"; small: true; onClicked: imgPopup.close() }
            }
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                radius: 8
                color: pal.panelAlt
                clip: true
                Image {
                    anchors.fill: parent
                    anchors.margins: 8
                    source: root.zoomUrl
                    fillMode: Image.PreserveAspectFit
                    asynchronous: true
                }
            }
        }
    }

    Rectangle {
        id: bubble
        anchors.right: parent.right
        anchors.top: parent.top
        readonly property real maxW: Math.max(180, root.width - 100)
        readonly property real imgStripW: root.attachments.length > 0 ? Math.min(maxW, root.attachments.length * 124 + 28) : 0
        readonly property real naturalW: Math.max(headerText.implicitWidth, bodyMetrics.advanceWidth, imgStripW) + 28
        implicitWidth: Math.min(maxW, naturalW)
        implicitHeight: col.implicitHeight + 22
        width: implicitWidth
        height: implicitHeight
        radius: 12
        color: pal.accent
        border.width: 1
        border.color: pal.accent
        layer.enabled: true
        layer.effect: MultiEffect {
            shadowEnabled: true
            shadowColor: Qt.rgba(pal.text.r, pal.text.g, pal.text.b, 0.10)
            shadowBlur: 0.45
            shadowVerticalOffset: 2
        }
        TextMetrics {
            id: bodyMetrics
            font: bodyText.font
            text: bodyText.text
        }
        Column {
            id: col
            x: 14; y: 11
            width: bubble.width - 28
            spacing: 8
            Text {
                id: headerText
                text: "你 · " + fmt.clock(root.msg.at || 0) + (root.attachments.length > 0 ? (" · 附 " + root.attachments.length + " 张现场图") : "")
                color: Qt.rgba(pal.accentInk.r, pal.accentInk.g, pal.accentInk.b, 0.65)
                font.pixelSize: 12
                font.weight: Font.DemiBold
            }
            Flow {
                visible: root.attachments.length > 0
                width: parent.width
                spacing: 8
                Repeater {
                    model: root.attachments
                    delegate: Rectangle {
                        id: attBox
                        required property var modelData
                        readonly property string imgSrc: {
                            if (modelData && modelData.dataUrl) return String(modelData.dataUrl);
                            if (modelData && modelData.path) return app.image_url(String(modelData.path));
                            return "";
                        }
                        width: 112
                        height: 86
                        radius: 8
                        color: pal.panel
                        border.width: 1
                        border.color: Qt.rgba(pal.accentInk.r, pal.accentInk.g, pal.accentInk.b, 0.22)
                        clip: true
                        Image {
                            anchors.fill: parent
                            source: attBox.imgSrc
                            fillMode: Image.PreserveAspectCrop
                            asynchronous: true
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            enabled: attBox.imgSrc.length > 0
                            onClicked: {
                                root.zoomUrl = attBox.imgSrc;
                                root.zoomTitle = (attBox.modelData && attBox.modelData.name) || "现场照片";
                                imgPopup.open();
                            }
                        }
                    }
                }
            }
            SelectableText {
                id: bodyText
                width: parent.width
                text: root.msg.text || ""
                color: pal.accentInk
                font.pixelSize: 14
                selectionColor: pal.accentInk
                selectedTextColor: pal.accent
            }
        }
    }
}
