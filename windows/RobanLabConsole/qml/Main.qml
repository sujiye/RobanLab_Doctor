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
    readonly property bool sidebarCollapsed: root.st.sidebarCollapsed === true
    readonly property real sidebarWidth: root.sidebarCollapsed ? 0 : (root.width < 1120 ? 252 : 280)
    readonly property bool showInspector: root.st.route === "chat" && root.st.inspectorVisible === true
    readonly property bool inspectorOverlay: root.showInspector && (root.width - root.sidebarWidth) < 1220
    readonly property bool motionResetting: !!(root.st.motion && root.st.motion.resetting === true)
    readonly property bool motionExecuting: !!(root.st.motion && (root.st.motion.executing === true || root.st.motion.resetting === true))
    readonly property var activeInspectionMotion: (root.st.activeInspectionMotion && typeof root.st.activeInspectionMotion === "object") ? root.st.activeInspectionMotion : null
    readonly property bool inspectionMotionExecuting: !!(root.activeInspectionMotion && root.activeInspectionMotion.executing === true)
    readonly property bool inspectionIsReal: root.inspectionMotionExecuting && (root.activeInspectionMotion && root.activeInspectionMotion.mode === "remote")
    readonly property bool motionIsReal: root.motionExecuting && !!(root.st.motion && (root.st.motion.executionKind === "remote" || root.st.motion.resetting === true))
    // 若存在实机综合体检，全局紧急取消条始终优先绑定实机任务
    readonly property bool bannerShowsInspection: root.inspectionMotionExecuting && (!root.motionExecuting || (root.inspectionIsReal && !root.motionIsReal))
    readonly property bool anyMotionExecuting: root.motionExecuting || root.inspectionMotionExecuting
    readonly property real motionBannerHeight: root.anyMotionExecuting ? Math.max(48, globalMotionRow.implicitHeight + 16) : 0

    BlueprintBackground { anchors.fill: parent; z: 0 }

    // 跨页面常驻运动执行与紧急取消条（挂载在 Overlay.overlay 且 z: 9999，高于任意模态 Popup/Sheet，确保一键急停）
    Popup {
        id: globalMotionBanner
        objectName: "globalMotionBanner"
        parent: Overlay.overlay || root
        visible: root.anyMotionExecuting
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
            color: pal.mode === "dark" ? "#3A1816" : "#FCEAE8"
            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                height: 1
                color: pal.red
            }
        }
        contentItem: Item {
            implicitHeight: globalMotionRow.implicitHeight + 16
            RowLayout {
                id: globalMotionRow
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: 16
                anchors.rightMargin: 16
                spacing: 10
                Spinner { size: 13; color: pal.red }
                Text {
                    Layout.fillWidth: true
                    text: {
                        if (root.bannerShowsInspection) {
                            var am = root.activeInspectionMotion || ({});
                            var prefix = am.mode === "simulate" ? "综合体检仿真运动中：" : "综合体检标准运动中：";
                            var label = am.stepTitle || am.testId || "当前动作";
                            var cancelTail = am.cancelState === "cancel_requested"
                                ? " · 已发送取消请求，等待停止…"
                                : (am.cancelState === "cancel_failed" ? " · 取消未确认，请再次点击重试" : "");
                            return prefix + label + cancelTail;
                        }
                        if (root.motionResetting) {
                            return "安全复位进行中：正在限速回位至初始姿态"
                                + ((root.st.motion && root.st.motion.cancelState === "cancel_requested") ? " · 正在停止，等待原地停稳…" : "");
                        }
                        return "运动测试运行中："
                              + ((root.st.motion && root.st.motion.executingTestId) ? String(root.st.motion.executingTestId) : "当前动作")
                              + ((root.st.motion && root.st.motion.cancelState === "cancel_requested") ? " · 正在停止，等待原地停稳…" : "");
                    }
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                }
                Btn {
                    visible: !root.bannerShowsInspection && root.motionExecuting && root.st.route !== "motion"
                    text: "查看运动页"
                    kind: "secondary"
                    onClicked: {
                        if (root.st.sheet) app.close_sheet();
                        app.navigate("motion");
                    }
                }
                Btn {
                    visible: root.bannerShowsInspection && (root.st.route !== "chat" || (root.activeInspectionMotion && root.activeInspectionMotion.localSessionId !== root.st.activeSessionID))
                    text: "回到体检会话"
                    kind: "secondary"
                    onClicked: {
                        if (root.st.sheet) app.close_sheet();
                        if (root.activeInspectionMotion && root.activeInspectionMotion.localSessionId) {
                            app.select_session(root.activeInspectionMotion.localSessionId);
                        } else {
                            app.navigate("chat");
                        }
                    }
                }
                Btn {
                    objectName: "globalMotionCancelBtn"
                    text: {
                        if (root.bannerShowsInspection) {
                            if (root.activeInspectionMotion && root.activeInspectionMotion.canceling === true) return "正在中止…";
                            if (root.activeInspectionMotion && root.activeInspectionMotion.cancelState === "cancel_failed") return "重试取消运动";
                            return "立即取消运动";
                        }
                        return (root.st.motion && root.st.motion.canceling === true) ? "正在停止…" : "停止运动";
                    }
                    kind: "danger"
                    iconName: "stop.circle"
                    enabled: {
                        if (root.bannerShowsInspection) {
                            return !!(root.activeInspectionMotion && root.activeInspectionMotion.executing === true && root.activeInspectionMotion.canceling !== true);
                        }
                        return !!(root.st.motion && (root.st.motion.executing === true || root.st.motion.resetting === true) && root.st.motion.canceling !== true);
                    }
                    onClicked: {
                        if (root.bannerShowsInspection) {
                            if (typeof app.inspection_cancel_active === "function") app.inspection_cancel_active();
                        } else {
                            app.motion_cancel();
                        }
                    }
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
            visible: !root.sidebarCollapsed
            Layout.preferredWidth: root.sidebarWidth
            Layout.fillHeight: true
        }
        Rectangle {
            visible: !root.sidebarCollapsed
            Layout.preferredWidth: 1
            Layout.fillHeight: true
            color: pal.line
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            Topbar { id: topbar; Layout.fillWidth: true }

            Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

            // server banner
            Rectangle {
                visible: !root.st.connectedToServer
                Layout.fillWidth: true
                implicitHeight: bannerRow.implicitHeight + 16
                color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.08)
                RowLayout {
                    id: bannerRow
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 16
                    anchors.rightMargin: 16
                    spacing: 10
                    Icon { name: "exclamationmark.triangle.fill"; color: pal.red; size: 15 }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 2
                        Text { Layout.fillWidth: true; text: "无法连接本地客户端服务"; color: pal.text; font.pixelSize: 14; font.weight: Font.DemiBold }
                        Text {
                            Layout.fillWidth: true
                            text: root.st.serverError || "请确认 node client/server.js 仍在运行（默认 127.0.0.1:8790）。"
                            color: pal.muted
                            font.pixelSize: 13
                            elide: Text.ElideRight
                        }
                    }
                    Btn { text: "重试"; kind: "secondary"; onClicked: app.refresh_all() }
                    Btn {
                        visible: (root.st.settings.repoPath || "").length > 0
                        text: root.st.serverLaunching ? "启动中…" : "启动本地服务"
                        kind: "primary"
                        enabled: !root.st.serverLaunching
                        onClicked: app.launch_local_server()
                    }
                    Btn { text: "设置"; kind: "ghost"; onClicked: app.open_sheet("settings") }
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
            visible: root.showInspector && !root.inspectorOverlay
            Layout.preferredWidth: 1
            Layout.fillHeight: true
            color: pal.line
        }
        Inspector {
            visible: root.showInspector && !root.inspectorOverlay
            Layout.preferredWidth: 336
            Layout.fillHeight: true
        }
    }

    // 窄屏下 Inspector 作为覆盖式右侧抽屉，不挤压主会话阅读区
    Item {
        visible: root.showInspector && root.inspectorOverlay
        anchors.top: parent.top
        anchors.topMargin: root.motionBannerHeight + 60
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        z: 30
        Rectangle {
            anchors.fill: parent
            color: Qt.rgba(0, 0, 0, 0.22)
            MouseArea {
                anchors.fill: parent
                onClicked: app.set_inspector_visible(false)
            }
        }
        Row {
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            anchors.right: parent.right
            Rectangle { width: 1; height: parent.height; color: pal.line }
            Inspector {
                width: Math.min(336, Math.max(280, root.width - 64))
                height: parent.height
            }
        }
    }

    // sheet overlay
    Rectangle {
        id: sheetOverlay
        visible: root.st.sheet !== null && root.st.sheet !== undefined
        anchors.fill: parent
        color: Qt.rgba(0, 0, 0, 0.28)
        z: 50
        // 弹窗打开时独占焦点并拦截全部鼠标/滚轮事件，底层页面不可交互
        focus: visible
        MouseArea {
            anchors.fill: parent
            acceptedButtons: Qt.AllButtons
            hoverEnabled: true
            preventStealing: true
            onPressed: function(mouse) { mouse.accepted = true }
            onClicked: function(mouse) { mouse.accepted = true }
            onWheel: function(wheel) { wheel.accepted = true }
        }
        Loader {
            id: sheetLoader
            readonly property real sheetItemW: item ? item.width : 0
            readonly property real sheetItemH: item ? item.height : 0
            readonly property real dragX: (item && item.dragOffsetX !== undefined) ? item.dragOffsetX : 0
            readonly property real dragY: (item && item.dragOffsetY !== undefined) ? item.dragOffsetY : 0
            x: Math.round(Math.max(8, Math.min(sheetOverlay.width - sheetItemW - 8, (sheetOverlay.width - sheetItemW) / 2 + dragX)))
            y: Math.round(Math.max(8, Math.min(sheetOverlay.height - sheetItemH - 8, (sheetOverlay.height - sheetItemH + root.motionBannerHeight) / 2 + dragY)))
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
                height: toastInner.implicitHeight + 22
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
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    anchors.topMargin: 11
                    spacing: 10
                    Icon {
                        Layout.alignment: Qt.AlignTop
                        Layout.topMargin: 2
                        name: toastRect.modelData.tone === "ok" ? "checkmark.circle" : (toastRect.modelData.tone === "error" || toastRect.modelData.tone === "fail") ? "xmark.circle" : toastRect.modelData.tone === "warn" ? "exclamationmark.triangle" : "info.circle"
                        color: toastRect.toneColor
                        size: 14
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 3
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
                            font.pixelSize: 13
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
        onActivated: {
            if (topbar.deviceMenuOpen) topbar.closeDeviceMenu();
            else if (root.st.sheet) app.close_sheet();
        }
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
