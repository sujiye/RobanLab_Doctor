import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root
    readonly property var st: app.stateStore.data
    readonly property string route: st.route || "motion"
    readonly property var tabs: [
        { id: "motion", label: "运动测试", symbol: "activity" },
        { id: "diagnosis", label: "视觉诊断", symbol: "camera" },
        { id: "calibration", label: "零位标定", symbol: "slider.horizontal.3" }
    ]

    implicitHeight: tabRow.implicitHeight + 8
    radius: 9
    color: pal.panelAlt
    border.width: 1
    border.color: pal.line

    RowLayout {
        id: tabRow
        anchors.fill: parent
        anchors.margins: 4
        spacing: 4

        Repeater {
            model: root.tabs
            delegate: Rectangle {
                id: tabBtn
                required property var modelData
                readonly property bool active: root.route === modelData.id
                Layout.preferredHeight: 30
                Layout.preferredWidth: innerRow.implicitWidth + 24
                radius: 6
                color: active ? pal.panel : (tabMouse.containsMouse ? Qt.rgba(pal.panel.r, pal.panel.g, pal.panel.b, 0.55) : "transparent")
                border.width: active ? 1 : 0
                border.color: pal.line

                Row {
                    id: innerRow
                    anchors.centerIn: parent
                    spacing: 6
                    Icon {
                        name: tabBtn.modelData.symbol
                        color: tabBtn.active ? pal.accentFg : pal.muted
                        size: 12
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: tabBtn.modelData.label
                        color: tabBtn.active ? pal.text : pal.muted
                        font.pixelSize: 13
                        font.weight: tabBtn.active ? Font.DemiBold : Font.Normal
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                MouseArea {
                    id: tabMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: app.navigate(tabBtn.modelData.id)
                }
            }
        }
        Item { Layout.fillWidth: true }
    }
}
