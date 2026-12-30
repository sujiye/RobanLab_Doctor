import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Effects
import "components"
import "pages"
import "sheets"

Rectangle {
    id: root
    color: pal.bg
    readonly property var st: app.stateStore.data
    readonly property bool motionExecuting: !!(root.st.motion && root.st.motion.executing === true)
    readonly property bool motionIsDebugRun: !!(root.st.motion && root.st.motion.executionKind === "debug_remote")
    readonly property real motionBannerHeight: root.motionExecuting ? Math.max(46, globalMotionRow.implicitHeight + 16) : 0

    BlueprintBackground { anchors.fill: parent; z: 0 }

    // 跨页面常驻运动执行与紧急取消条（挂载在 Overlay.overlay 且 z: 9999，高于任意模态 Popup/Sheet，确保一键急停）
    Popup {
        id: globalMotionBanner
        objectName: "globalMotionBanner"
        parent: Overlay.overlay || root
        visible: root.motionExecuting
        modal: false
        focus: false
        dim: false
        closePolicy: Popup.NoAutoClose
        x: 0
        y: 0
        width: parent ? parent.width : root.width
        height: root.motionBannerHeight
        padding: 0
        z: 9999
        background: Rectangle {
            color: root.motionIsDebugRun
                ? (pal.mode === "dark" ? "#261E38" : "#EFEAF8")
                : (pal.mode === "dark" ? "#3A1816" : "#FCEAE8")
            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                height: 1
                color: root.motionIsDebugRun ? pal.violet : pal.red
            }
        }
        contentItem: Item {
            implicitHeight: globalMotionRow.implicitHeight + 14
            RowLayout {
                id: globalMotionRow
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: 16
                anchors.rightMargin: 16
                spacing: 10
                Spinner { size: 12; color: root.motionIsDebugRun ? pal.violet : pal.red }
                Text {
                    Layout.fillWidth: true
                    text: (root.motionIsDebugRun ? "【Debug 模拟实机】" : "运动测试运行中：")
                          + ((root.st.motion && root.st.motion.executingTestId) ? String(root.st.motion.executingTestId) : "当前动作")
                          + (root.motionIsDebugRun && root.st.motion.debugPhaseLabel ? (" · " + root.st.motion.debugPhaseLabel) : "")
                          + ((root.st.motion && root.st.motion.cancelState === "cancel_requested") ? " · 正在取消，等待停止…" : "")
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                }
                Btn {
                    visible: root.st.route !== "motion"
                    text: "查看运动页"
                    kind: "secondary"
                    small: true
                    onClicked: {
                        if (root.st.sheet) app.close_sheet();
                        app.navigate("motion");
                    }
                }
                Btn {
                    objectName: "globalMotionCancelBtn"
                    text: (root.st.motion && root.st.motion.canceling === true) ? "正在中止…" : "立即取消运动"
                    kind: "danger"
                    small: true
                    iconName: "xmark.circle"
                    enabled: !!(root.st.motion && root.st.motion.executing === true && root.st.motion.canceling !== true)
                    onClicked: app.motion_cancel()
                }
            }
        }
    }

    RowLayout {
        anchors.top: parent.top
        anchors.topMargin: root.motionBannerHeight
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        spacing: 0
        z: 1

        Sidebar {
            Layout.preferredWidth: 246
            Layout.fillHeight: true
        }
        Rectangle { Layout.preferredWidth: 1; Layout.fillHeight: true; color: pal.line }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            Topbar { Layout.fillWidth: true }

            Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

            // server banner
            Rectangle {
                visible: !root.st.connectedToServer
                Layout.fillWidth: true
                implicitHeight: bannerRow.implicitHeight + 14
                color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.08)
                RowLayout {
                    id: bannerRow
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    spacing: 10
                    Icon { name: "exclamationmark.triangle.fill"; color: pal.red; size: 12 }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 1
                        Text { Layout.fillWidth: true; text: "无法连接本地客户端服务"; color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold  }
                        Text {
                            Layout.fillWidth: true
                            text: root.st.serverError || "请确认 node client/server.js 仍在运行（默认 127.0.0.1:8790）。"
                            color: pal.muted
                            font.pixelSize: 12
                            elide: Text.ElideRight
                        }
                    }
                    Btn { text: "重试"; kind: "secondary"; small: true; onClicked: app.refresh_all() }
                    Btn {
                        visible: (root.st.settings.repoPath || "").length > 0
                        text: root.st.serverLaunching ? "启动中…" : "启动本地服务"
                        kind: "primary"
                        small: true
                        enabled: !root.st.serverLaunching
                        onClicked: app.launch_local_server()
                    }
                    Btn { text: "设置"; kind: "ghost"; small: true; onClicked: app.open_sheet("settings") }
                }
            }
            Rectangle {
                visible: !root.st.connectedToServer
                Layout.fillWidth: true
                implicitHeight: 1
                color: pal.line
            }

            // main content
            Loader {
                Layout.fillWidth: true
                Layout.fillHeight: true
                sourceComponent: root.st.route === "chat" ? chatComp
                    : root.st.route === "kb" ? kbComp
                    : root.st.route === "reports" ? reportsComp
                    : root.st.route === "fleet" ? fleetComp
                    : root.st.route === "calibration" ? calibrationComp
                    : root.st.route === "motion" ? motionComp
                    : root.st.route === "diagnosis" ? diagnosisComp
                    : root.st.route === "safety" ? safetyComp : chatComp
            }
        }

        Rectangle {
            visible: root.st.route === "chat" && root.st.inspectorVisible
            Layout.preferredWidth: 1
            Layout.fillHeight: true
            color: pal.line
        }
        Inspector {
            visible: root.st.route === "chat" && root.st.inspectorVisible
            Layout.preferredWidth: 296
            Layout.fillHeight: true
        }
    }

    // sheet overlay
    Rectangle {
        visible: root.st.sheet !== null && root.st.sheet !== undefined
        anchors.fill: parent
        color: Qt.rgba(0, 0, 0, 0.28)
        z: 50
        MouseArea { anchors.fill: parent; acceptedButtons: Qt.NoButton }
        Loader {
            id: sheetLoader
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.verticalCenter: parent.verticalCenter
            anchors.verticalCenterOffset: root.motionBannerHeight / 2
            active: root.st.sheet !== null && root.st.sheet !== undefined
            sourceComponent: sheetComp
            onLoaded: {
                if (item) {
                    item.kind = root.st.sheet;
                    item.bannerH = Qt.binding(function() { return root.motionBannerHeight; });
                }
            }
        }
        Connections {
            target: app
            function onStateChanged() {
                if (sheetLoader.item) sheetLoader.item.kind = app.stateStore.data.sheet;
            }
        }
    }

    // toasts
    Column {
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.rightMargin: 16
        anchors.bottomMargin: 16
        spacing: 8
        z: 80
        Repeater {
            model: root.st.toasts || []
            delegate: Rectangle {
                id: toastRect
                required property var modelData
                readonly property color toneColor: modelData.tone === "ok" ? pal.ok
                    : (modelData.tone === "error" || modelData.tone === "fail") ? pal.red
                    : modelData.tone === "warn" ? pal.warn : pal.muted
                width: 380
                height: toastInner.implicitHeight + 20
                radius: 10
                color: pal.panel
                border.width: 1
                border.color: pal.line
                layer.enabled: true
                layer.effect: MultiEffect {
                    shadowEnabled: true
                    shadowColor: Qt.rgba(pal.text.r, pal.text.g, pal.text.b, 0.12)
                    shadowBlur: 0.7
                    shadowVerticalOffset: 4
                }
                RowLayout {
                    id: toastInner
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    anchors.topMargin: 10
                    spacing: 8
                    Icon {
                        Layout.alignment: Qt.AlignTop
                        Layout.topMargin: 1
                        name: toastRect.modelData.tone === "ok" ? "checkmark.circle" : (toastRect.modelData.tone === "error" || toastRect.modelData.tone === "fail") ? "xmark.circle" : toastRect.modelData.tone === "warn" ? "exclamationmark.triangle" : "info.circle"
                        color: toastRect.toneColor
                        size: 12
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 2
                        Text {
                            Layout.fillWidth: true
                            text: toastRect.modelData.title || ""
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: Font.DemiBold
                            wrapMode: Text.Wrap
                        }
                        Text {
                            visible: (toastRect.modelData.message || "").length > 0
                            Layout.fillWidth: true
                            text: toastRect.modelData.message || ""
                            color: pal.muted
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                            maximumLineCount: 5
                            elide: Text.ElideRight
                        }
                    }
                }
            }
        }
    }

    Shortcut {
        sequence: "Escape"
        onActivated: if (root.st.sheet) app.close_sheet()
    }


    Component { id: chatComp; ChatView {} }
    Component { id: kbComp; KBPage {} }
    Component { id: reportsComp; ReportsPage {} }
    Component { id: fleetComp; FleetPage {} }
    Component { id: calibrationComp; CalibrationPage {} }
    Component { id: motionComp; MotionPage {} }
    Component { id: diagnosisComp; DiagnosisPage {} }
    Component { id: safetyComp; SafetyPage {} }
    Component { id: sheetComp; SheetHost {} }
}
