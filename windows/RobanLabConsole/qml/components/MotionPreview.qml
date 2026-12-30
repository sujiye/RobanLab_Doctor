import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Window
import "../pages/motionOverviewData.js" as OverviewData
import "motionPreview3d.js" as Preview3D

// 内置 3D 运动预演：基于 schematicFrames 的原生 Canvas 分层渲染
// 支持拖动旋转、双向倍速、工具栏与 Ctrl+滚轮缩放、透视骨架、放大弹窗预览与时间轴拖动。
Rectangle {
    id: root
    property var preview: null
    property var disabledJoints: []
    property real stageHeight: 390

    property string _sceneKey: ""
    property var scene: null
    readonly property var frames: scene ? scene.frames : []
    readonly property var jointsMeta: scene ? scene.jointsMeta : []
    readonly property real durationSec: scene ? scene.durationSec : 0.1
    readonly property var testedIds: scene ? scene.testedIds : []
    readonly property var clearanceIds: scene ? scene.clearanceIds : []
    readonly property bool requiresSuspension: scene ? scene.requiresSuspension : false
    readonly property real maxSpeed: scene ? scene.maxSpeedDegPerSec : 0
    readonly property var angleIds: scene ? scene.jointIds : []

    readonly property var speedSteps: [0.25, 0.5, 1.0, 1.5, 2.0, 2.5]
    readonly property var zoomSteps: [0.60, 0.75, 0.90, 1.00, 1.25, 1.50, 1.80, 2.15, 2.50]

    property real simTime: 0
    property bool playing: true
    property real speed: 1.0
    property real camYaw: Preview3D.VIEW_PRESETS.iso.yaw
    property real camPitch: Preview3D.VIEW_PRESETS.iso.pitch
    property real camZoom: 1.0
    property string viewName: "iso"
    property bool xrayMode: false
    property real lastX: 0
    property real lastY: 0
    property bool dragging: false
    property int dragCancelCount: 0

    readonly property bool canSlowDown: root.speed > 0.251
    readonly property bool canSpeedUp: root.speed < 2.499
    readonly property bool canZoomOut: root.camZoom > 0.601
    readonly property bool canZoomIn: root.camZoom < 2.499
    readonly property bool expanded: expandPopup.opened

    readonly property var currentFrame: Preview3D.interpolateFrame(scene, simTime)
    readonly property string phaseText: Preview3D.phaseAt(scene, simTime)
    readonly property var stagePalette: Preview3D.getThemePalette(pal.mode)

    property var cachedCamera: null
    property var cachedModalCamera: null
    property var lastRenderStats: null
    property var modalLastRenderStats: null
    property int paintCount: 0
    property int modalPaintCount: 0

    readonly property var activeSummaryIds: {
        if (!scene) return [];
        var raw = scene.testedIds.concat(scene.clearanceIds);
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var id = Number(raw[i]);
            if (out.indexOf(id) >= 0) continue;
            if (Preview3D.hasJoint(root.disabledJoints, id)) continue;
            out.push(id);
        }
        return out;
    }

    Layout.fillWidth: true
    implicitHeight: mainCol.implicitHeight + 20
    radius: 10
    color: pal.panel
    border.width: 1
    border.color: pal.line

    function _syncPreview(force) {
        var nextKey = Preview3D.previewKey(root.preview);
        if (!force && nextKey === root._sceneKey) {
            return;
        }
        root._sceneKey = nextKey;
        var nextScene = Preview3D.buildScene(root.preview);
        root.scene = nextScene;
        if (nextScene) {
            root.simTime = nextScene.durationSec * 0.22;
            root.playing = true;
            root.camZoom = 1.0;
            root.setView("iso");
        } else {
            root.simTime = 0;
            if (expandPopup.opened) expandPopup.close();
            root.requestRedraw(true);
        }
        playTimer.lastTickMs = Date.now();
    }

    Component.onCompleted: root._syncPreview(true)
    Component.onDestruction: if (expandPopup.opened) expandPopup.close()
    onPreviewChanged: root._syncPreview(false)
    onVisibleChanged: {
        if (!visible && expandPopup.opened) expandPopup.close();
    }
    onDisabledJointsChanged: root.requestRedraw(false)
    onXrayModeChanged: root.requestRedraw(false)
    onSimTimeChanged: root.requestRedraw(false)

    function invalidateCamera() {
        root.cachedCamera = null;
        root.cachedModalCamera = null;
    }
    function requestRedraw(dropCamera) {
        if (dropCamera) {
            root.cachedCamera = null;
            root.cachedModalCamera = null;
        }
        if (expandPopup.opened) {
            modalCanvas.requestPaint();
        } else {
            canvas.requestPaint();
        }
    }

    Connections {
        target: pal
        function onChanged() {
            root.requestRedraw(false);
        }
    }

    function setView(name) {
        root.viewName = name;
        var p = Preview3D.VIEW_PRESETS[name] || Preview3D.VIEW_PRESETS.iso;
        root.camYaw = p.yaw;
        root.camPitch = p.pitch;
        root.requestRedraw(true);
    }
    function resetView() {
        root.camZoom = 1.0;
        root.setView("iso");
    }
    function toggleXray() {
        root.xrayMode = !root.xrayMode;
    }
    function openExpanded() {
        if (!root.scene) return;
        expandPopup.open();
    }
    function closeExpanded() {
        if (expandPopup.opened) expandPopup.close();
    }
    function zoomBy(factor) {
        var next = Math.max(0.60, Math.min(2.50, root.camZoom * factor));
        if (Math.abs(next - root.camZoom) > 0.001) {
            root.camZoom = next;
            root.requestRedraw(true);
        }
    }
    function stepZoom(delta) {
        var steps = root.zoomSteps;
        var cur = root.camZoom;
        var target = cur;
        if (delta > 0) {
            target = steps[steps.length - 1];
            for (var i = 0; i < steps.length; i++) {
                if (steps[i] > cur + 0.02) { target = steps[i]; break; }
            }
        } else if (delta < 0) {
            target = steps[0];
            for (var j = steps.length - 1; j >= 0; j--) {
                if (steps[j] < cur - 0.02) { target = steps[j]; break; }
            }
        }
        if (Math.abs(target - root.camZoom) > 0.001) {
            root.camZoom = target;
            root.requestRedraw(true);
        }
    }
    function resetZoom() {
        if (Math.abs(root.camZoom - 1.0) > 0.001) {
            root.camZoom = 1.0;
            root.requestRedraw(true);
        }
    }
    function formatSpeed(v) {
        var n = Number(v || 1.0);
        if (Math.abs(n - 0.25) < 0.01) return "0.25×";
        return n.toFixed(1) + "×";
    }
    function stepSpeed(delta) {
        var steps = root.speedSteps;
        var cur = root.speed;
        var idx = 0;
        var bestDiff = 1e9;
        for (var i = 0; i < steps.length; i++) {
            var d = Math.abs(steps[i] - cur);
            if (d < bestDiff) { bestDiff = d; idx = i; }
        }
        var nextIdx = Math.max(0, Math.min(steps.length - 1, idx + (delta > 0 ? 1 : -1)));
        root.speed = steps[nextIdx];
    }
    function resetSpeed() {
        root.speed = 1.0;
    }
    function cycleSpeed() {
        var steps = [0.5, 1.0, 1.5, 2.5];
        var i = steps.indexOf(root.speed);
        root.speed = steps[(i + 1) % steps.length];
    }
    function scrub(x, trackWidth) {
        var w = Math.max(1, trackWidth !== undefined ? trackWidth : track.width);
        root.simTime = Math.max(0, Math.min(1, x / w)) * root.durationSec;
    }
    function hasJoint(list, id) {
        return Preview3D.hasJoint(list, id);
    }
    function jointRole(id) {
        return Preview3D.jointRole(id, root.testedIds, root.clearanceIds, root.disabledJoints);
    }
    function jointColor(id) {
        return Preview3D.roleColor(root.jointRole(id), root.stagePalette);
    }
    function frameAt(t) {
        return Preview3D.interpolateFrame(root.scene, t);
    }
    function phaseAt(t) {
        return Preview3D.phaseAt(root.scene, t);
    }

    function draw3D(ctx, w, h, isModal) {
        var sc = root.scene;
        var fr = root.currentFrame;
        var cam = isModal ? root.cachedModalCamera : root.cachedCamera;
        if (sc && (!cam || cam.w !== w || cam.h !== h)) {
            cam = Preview3D.buildCamera(sc, w, h, root.camYaw, root.camPitch, root.camZoom);
            if (isModal) root.cachedModalCamera = cam;
            else root.cachedCamera = cam;
        }
        var stats = Preview3D.render(ctx, sc, fr, {
            width: w,
            height: h,
            yaw: root.camYaw,
            pitch: root.camPitch,
            zoom: root.camZoom,
            camera: sc ? cam : null,
            themeMode: pal.mode,
            xray: root.xrayMode,
            dragging: root.dragging,
            disabledJoints: root.disabledJoints
        });
        if (isModal) {
            root.modalLastRenderStats = stats;
            root.modalPaintCount = root.modalPaintCount + 1;
        } else {
            root.lastRenderStats = stats;
            root.paintCount = root.paintCount + 1;
        }
    }

    // 紧凑步进控件内联组件（用于双向倍速与显式缩放）
    component StepperGroup: Rectangle {
        id: sg
        property string minusObjName: ""
        property string valueObjName: ""
        property string plusObjName: ""
        property string valueText: ""
        property bool minusEnabled: true
        property bool valueEnabled: true
        property bool plusEnabled: true
        property real valueMinWidth: 44
        signal minusClicked()
        signal valueClicked()
        signal plusClicked()

        height: 27
        implicitWidth: sgRow.implicitWidth
        width: implicitWidth
        radius: 6
        color: pal.panel
        border.width: 1
        border.color: pal.lineStrong

        Row {
            id: sgRow
            anchors.verticalCenter: parent.verticalCenter
            height: parent.height
            spacing: 0

            Rectangle {
                objectName: sg.minusObjName
                width: 24
                height: parent.height
                radius: 5
                color: mArea.pressed ? pal.panelAlt : "transparent"
                opacity: sg.minusEnabled ? 1.0 : 0.36
                Text {
                    anchors.centerIn: parent
                    text: "−"
                    color: pal.text
                    font.pixelSize: 13
                    font.weight: Font.Bold
                }
                MouseArea {
                    id: mArea
                    anchors.fill: parent
                    enabled: sg.minusEnabled
                    cursorShape: Qt.PointingHandCursor
                    onClicked: sg.minusClicked()
                }
            }
            Rectangle { width: 1; height: parent.height - 8; anchors.verticalCenter: parent.verticalCenter; color: pal.line }
            Rectangle {
                objectName: sg.valueObjName
                width: Math.max(sg.valueMinWidth, vTxt.implicitWidth + 10)
                height: parent.height
                color: vArea.pressed ? pal.panelAlt : "transparent"
                opacity: sg.valueEnabled ? 1.0 : 0.42
                Text {
                    id: vTxt
                    anchors.centerIn: parent
                    text: sg.valueText
                    color: pal.text
                    font.pixelSize: 12
                    font.family: "Consolas"
                    font.weight: Font.DemiBold
                }
                MouseArea {
                    id: vArea
                    anchors.fill: parent
                    enabled: sg.valueEnabled
                    cursorShape: Qt.PointingHandCursor
                    onClicked: sg.valueClicked()
                }
            }
            Rectangle { width: 1; height: parent.height - 8; anchors.verticalCenter: parent.verticalCenter; color: pal.line }
            Rectangle {
                objectName: sg.plusObjName
                width: 24
                height: parent.height
                radius: 5
                color: pArea.pressed ? pal.panelAlt : "transparent"
                opacity: sg.plusEnabled ? 1.0 : 0.36
                Text {
                    anchors.centerIn: parent
                    text: "+"
                    color: pal.text
                    font.pixelSize: 13
                    font.weight: Font.Bold
                }
                MouseArea {
                    id: pArea
                    anchors.fill: parent
                    enabled: sg.plusEnabled
                    cursorShape: Qt.PointingHandCursor
                    onClicked: sg.plusClicked()
                }
            }
        }
    }

    Timer {
        id: playTimer
        property double lastTickMs: 0
        interval: 33
        repeat: true
        running: root.playing && root.scene !== null && root.frames.length > 1
        onRunningChanged: {
            if (running) lastTickMs = Date.now();
        }
        onTriggered: {
            var now = Date.now();
            var dt = lastTickMs > 0 ? Math.max(0.005, Math.min(0.10, (now - lastTickMs) / 1000.0)) : (interval / 1000.0);
            lastTickMs = now;
            var d = root.durationSec;
            var nextT = root.simTime + dt * root.speed;
            if (nextT > d) nextT = nextT % d;
            root.simTime = nextT;
        }
    }

    ColumnLayout {
        id: mainCol
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 10
        spacing: 7

        // 状态摘要行：仅展示不重复的关键运行状态
        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            visible: root.scene !== null
            Flow {
                Layout.fillWidth: true
                spacing: 5
                Pill {
                    visible: root.scene !== null && root.scene.prepared === true
                    text: "自定义参数"
                    tone: "violet"
                }
                Pill {
                    text: (root.requiresSuspension ? "悬空吊挂" : "平地站立")
                        + (root.maxSpeed > 0 ? " · 最高 " + root.maxSpeed + "°/秒" : "")
                    tone: root.requiresSuspension ? "warn" : "ok"
                }
            }
            Text {
                visible: (root.phaseText || "").length > 0
                text: root.phaseText
                color: pal.muted
                font.pixelSize: 12
                elide: Text.ElideRight
                Layout.maximumWidth: 136
            }
        }

        // 3D 展台画布
        Rectangle {
            id: stage
            objectName: "motionPreviewStage"
            Layout.fillWidth: true
            Layout.preferredHeight: root.stageHeight
            Layout.minimumHeight: Math.min(160, root.stageHeight)
            radius: 8
            color: root.stagePalette.stageBottom
            border.width: 1
            border.color: pal.line
            clip: true

            Canvas {
                id: canvas
                objectName: "motionPreviewCanvas"
                anchors.fill: parent
                antialiasing: true
                renderStrategy: Canvas.Immediate
                onPaint: {
                    if (!expandPopup.opened) root.draw3D(getContext("2d"), width, height, false);
                }
                onWidthChanged: root.requestRedraw(true)
                onHeightChanged: root.requestRedraw(true)
            }

            Text {
                visible: root.scene === null
                anchors.centerIn: parent
                width: parent.width - 28
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                text: "选择用例后在此显示 3D 运动预演"
                color: root.stagePalette.textMuted
                font.pixelSize: 13
            }

            // 缩放比例轻微浮标（字号 >= 11px）
            Rectangle {
                visible: root.scene !== null && Math.abs(root.camZoom - 1.0) > 0.02
                anchors.top: parent.top
                anchors.right: parent.right
                anchors.margins: 7
                height: 20
                width: zoomLabel.implicitWidth + 12
                radius: 5
                color: root.stagePalette.badgeBg
                border.width: 1
                border.color: root.stagePalette.badgeBorder
                Text {
                    id: zoomLabel
                    anchors.centerIn: parent
                    text: Math.round(root.camZoom * 100) + "%"
                    color: root.stagePalette.text
                    font.pixelSize: 11
                    font.family: "Consolas"
                }
            }

            MouseArea {
                id: stageMouse
                anchors.fill: parent
                acceptedButtons: Qt.LeftButton
                hoverEnabled: true
                preventStealing: true
                cursorShape: root.scene !== null ? (root.dragging ? Qt.ClosedHandCursor : Qt.OpenHandCursor) : Qt.ArrowCursor
                onPressed: function(mouse) {
                    if (!root.scene) return;
                    root.dragging = true;
                    root.lastX = mouse.x;
                    root.lastY = mouse.y;
                    mouse.accepted = true;
                }
                onPositionChanged: function(mouse) {
                    if (!root.dragging) return;
                    var dx = mouse.x - root.lastX;
                    var dy = mouse.y - root.lastY;
                    root.camYaw -= dx * 0.011;
                    root.camPitch = Math.max(-1.2, Math.min(1.25, root.camPitch + dy * 0.011));
                    root.lastX = mouse.x;
                    root.lastY = mouse.y;
                    root.viewName = "free";
                    root.requestRedraw(true);
                }
                onReleased: {
                    if (root.dragging) {
                        root.dragging = false;
                        root.requestRedraw(false);
                    }
                }
                onCanceled: {
                    root.dragCancelCount = root.dragCancelCount + 1;
                    if (root.dragging) {
                        root.dragging = false;
                        root.requestRedraw(false);
                    }
                }
                onDoubleClicked: {
                    if (root.scene) root.resetView();
                }
                onWheel: function(wheel) {
                    if (!root.scene) { wheel.accepted = false; return; }
                    if (wheel.modifiers & Qt.ControlModifier) {
                        var dy = wheel.angleDelta.y;
                        if (dy !== 0) root.zoomBy(dy > 0 ? 1.12 : (1.0 / 1.12));
                        wheel.accepted = true;
                    } else {
                        wheel.accepted = false;
                    }
                }
            }
        }

        // 控制栏第 1 行：播放/暂停 + 双向倍速（-/1.0×/+）+ 时间读数
        Flow {
            Layout.fillWidth: true
            spacing: 6
            Btn {
                objectName: "motionPlayBtn"
                text: root.playing ? "暂停" : "播放"
                iconName: root.playing ? "stop.fill" : "play"
                small: true
                kind: "primary"
                enabled: root.scene !== null && root.frames.length > 1
                onClicked: {
                    if (root.simTime >= root.durationSec - 0.01) root.simTime = 0;
                    root.playing = !root.playing;
                    root.requestRedraw(false);
                }
            }
            StepperGroup {
                minusObjName: "motionSpeedDownBtn"
                valueObjName: "motionSpeedResetBtn"
                plusObjName: "motionSpeedUpBtn"
                valueText: root.formatSpeed(root.speed)
                minusEnabled: root.scene !== null && root.canSlowDown
                valueEnabled: root.scene !== null
                plusEnabled: root.scene !== null && root.canSpeedUp
                valueMinWidth: 44
                onMinusClicked: root.stepSpeed(-1)
                onValueClicked: root.resetSpeed()
                onPlusClicked: root.stepSpeed(1)
            }
            Text {
                visible: root.scene !== null
                height: 27
                verticalAlignment: Text.AlignVCenter
                text: root.simTime.toFixed(1) + " / " + root.durationSec.toFixed(1) + " s"
                color: pal.faint
                font.pixelSize: 12
                font.family: "Consolas"
            }
        }

        // 控制栏第 2 行：显式镜头缩放（-/100%/+）+ 透视 + 大图放大 + 复位
        Flow {
            Layout.fillWidth: true
            spacing: 5
            StepperGroup {
                minusObjName: "motionZoomOutBtn"
                valueObjName: "motionZoomResetBtn"
                plusObjName: "motionZoomInBtn"
                valueText: Math.round(root.camZoom * 100) + "%"
                minusEnabled: root.scene !== null && root.canZoomOut
                valueEnabled: root.scene !== null
                plusEnabled: root.scene !== null && root.canZoomIn
                valueMinWidth: 44
                onMinusClicked: root.stepZoom(-1)
                onValueClicked: root.resetZoom()
                onPlusClicked: root.stepZoom(1)
            }
            Btn {
                objectName: "motionXrayBtn"
                text: "透视"
                iconName: root.xrayMode ? "eye" : "eye.slash"
                small: true
                kind: root.xrayMode ? "primary" : "secondary"
                enabled: root.scene !== null
                onClicked: root.toggleXray()
            }
            Btn {
                objectName: "motionExpandBtn"
                text: "放大"
                iconName: "magnifyingglass"
                small: true
                kind: "secondary"
                enabled: root.scene !== null
                onClicked: root.openExpanded()
            }
            Btn {
                objectName: "motionResetBtn"
                text: "复位"
                iconName: "arrow.counterclockwise"
                small: true
                kind: "ghost"
                enabled: root.scene !== null
                onClicked: root.resetView()
            }
        }

        // 控制栏第 3 行：等宽视角预设切换
        RowLayout {
            Layout.fillWidth: true
            spacing: 5
            Btn {
                objectName: "motionViewIsoBtn"
                Layout.fillWidth: true
                text: "等轴测"
                small: true
                kind: root.viewName === "iso" ? "primary" : "ghost"
                enabled: root.scene !== null
                onClicked: root.setView("iso")
            }
            Btn {
                objectName: "motionViewFrontBtn"
                Layout.fillWidth: true
                text: "正面"
                small: true
                kind: root.viewName === "front" ? "primary" : "ghost"
                enabled: root.scene !== null
                onClicked: root.setView("front")
            }
            Btn {
                objectName: "motionViewSideBtn"
                Layout.fillWidth: true
                text: "侧面"
                small: true
                kind: root.viewName === "side" ? "primary" : "ghost"
                enabled: root.scene !== null
                onClicked: root.setView("side")
            }
            Btn {
                objectName: "motionViewTopBtn"
                Layout.fillWidth: true
                text: "俯视"
                small: true
                kind: root.viewName === "top" ? "primary" : "ghost"
                enabled: root.scene !== null
                onClicked: root.setView("top")
            }
        }

        // 时间轴进度条（防滚动抢事件，可流畅拖动）
        Item {
            id: track
            objectName: "motionTimelineTrack"
            Layout.fillWidth: true
            height: 16
            readonly property real ratio: root.durationSec > 0 ? Math.max(0, Math.min(1, root.simTime / root.durationSec)) : 0

            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                height: 6
                radius: 3
                color: pal.line
                Rectangle {
                    width: parent.width * track.ratio
                    height: parent.height
                    radius: 3
                    color: pal.accent
                }
            }
            Rectangle {
                visible: root.scene !== null
                width: 12
                height: 12
                radius: 6
                x: Math.max(0, Math.min(track.width - width, track.width * track.ratio - width * 0.5))
                anchors.verticalCenter: parent.verticalCenter
                color: pal.accent
                border.width: 1.5
                border.color: pal.panel
            }
            MouseArea {
                anchors.fill: parent
                acceptedButtons: Qt.LeftButton
                preventStealing: true
                enabled: root.scene !== null
                cursorShape: Qt.PointingHandCursor
                onPressed: function(mouse) {
                    root.playing = false;
                    root.scrub(mouse.x, track.width);
                    mouse.accepted = true;
                }
                onPositionChanged: function(mouse) {
                    if (pressed) root.scrub(mouse.x, track.width);
                }
            }
        }

        // 图例（与 3D 画布双主题配色及形状一一对应）
        Flow {
            Layout.fillWidth: true
            spacing: 10
            visible: root.scene !== null
            Row {
                spacing: 4
                Rectangle {
                    width: 9; height: 9; radius: 4.5
                    color: root.stagePalette.tested
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text { text: "正式检测轴"; color: pal.muted; font.pixelSize: 12 }
            }
            Row {
                spacing: 4
                Rectangle {
                    width: 9; height: 9; radius: 4.5
                    color: "transparent"
                    border.width: 2
                    border.color: root.stagePalette.clearance
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text { text: "避碰辅助轴"; color: pal.muted; font.pixelSize: 12 }
            }
            Row {
                spacing: 4
                Rectangle {
                    width: 9; height: 9; radius: 4.5
                    color: root.stagePalette.disabled
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text { text: "已隔离损坏轴"; color: pal.muted; font.pixelSize: 12 }
            }
            Row {
                spacing: 4
                Rectangle {
                    width: 12; height: 3; radius: 1.5
                    color: root.stagePalette.trail
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text { text: "末端轨迹与方向"; color: pal.muted; font.pixelSize: 12 }
            }
        }

        Text {
            visible: root.scene !== null && root.angleIds.length > 0
            text: "当前实时关节角"
            color: pal.faint
            font.pixelSize: 12
            font.weight: Font.DemiBold
        }

        // 实时关节角度卡片（共享 currentFrame，统一走 jointRole 判定）
        Flow {
            Layout.fillWidth: true
            spacing: 5
            visible: root.scene !== null && root.angleIds.length > 0
            Repeater {
                model: root.angleIds
                delegate: Rectangle {
                    id: angleCell
                    required property var modelData
                    readonly property int jid: Number(modelData)
                    readonly property string role: root.jointRole(jid)
                    readonly property bool isolated: role === "disabled"
                    width: Math.max(132, Math.min(172, (root.width - 44) / 2))
                    height: 30
                    radius: 5
                    color: pal.panelAlt
                    border.width: 1
                    border.color: isolated ? pal.red : pal.line
                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 7
                        anchors.rightMargin: 7
                        spacing: 5
                        Text {
                            text: angleCell.isolated ? "×" : (angleCell.role === "clearance" ? "○" : "●")
                            color: Preview3D.roleColor(angleCell.role, root.stagePalette)
                            font.pixelSize: angleCell.isolated ? 13 : 11
                            font.weight: Font.Bold
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "J" + angleCell.jid + " " + OverviewData.jointShort(angleCell.jid)
                            color: pal.muted
                            font.pixelSize: 12
                            elide: Text.ElideRight
                        }
                        Text {
                            color: pal.text
                            font.pixelSize: 12
                            font.family: "Consolas"
                            font.weight: Font.DemiBold
                            text: {
                                var fr = root.currentFrame;
                                var a = (fr && fr.a) ? fr.a[String(angleCell.jid)] : undefined;
                                return (a === undefined || a === null) ? "—" : Number(a).toFixed(1) + "°";
                            }
                        }
                    }
                }
            }
        }

        // 关节角色标签（严格遵循隔离优先）
        Flow {
            Layout.fillWidth: true
            spacing: 6
            visible: root.scene !== null
            Repeater {
                model: root.activeSummaryIds
                delegate: Pill {
                    required property var modelData
                    text: "J" + modelData + (root.hasJoint(root.testedIds, modelData) ? " 测试" : " 净空")
                    tone: root.hasJoint(root.testedIds, modelData) ? "ok" : "blue"
                }
            }
            Pill {
                visible: root.disabledJoints.length > 0
                text: "已隔离 " + root.disabledJoints.map(function (x) { return "J" + x; }).join("、")
                tone: "fail"
            }
        }
    }

    // ================= 大画幅放大预览弹窗（z: 500 < 全局运动中止条 z: 9999，绝不截留急停栏点击） =================
    Popup {
        id: expandPopup
        objectName: "motionExpandPopup"
        parent: root.Overlay.overlay || root.Window.contentItem || root
        modal: false
        dim: false
        focus: true
        z: 500
        closePolicy: Popup.CloseOnEscape
        padding: 0

        readonly property real hostW: parent ? parent.width : 900
        readonly property real hostH: parent ? parent.height : 680
        readonly property real cardW: Math.max(300, Math.min(hostW - 24, Math.round(hostW * 0.86)))
        readonly property real cardH: Math.max(300, Math.min(hostH - 64, Math.round(hostH * 0.86)))
        x: 0
        y: 0
        width: hostW
        height: hostH

        background: Rectangle {
            color: Qt.rgba(0, 0, 0, 0.46)
            MouseArea {
                objectName: "motionExpandBackdrop"
                anchors.fill: parent
                onClicked: expandPopup.close()
            }
        }

        onOpened: {
            root.cachedModalCamera = null;
            modalCanvas.requestPaint();
        }
        onClosed: {
            root.dragging = false;
            root.cachedCamera = null;
            canvas.requestPaint();
        }

        contentItem: Item {
            anchors.fill: parent

            Rectangle {
                id: expandCard
                objectName: "motionExpandCard"
                width: expandPopup.cardW
                height: expandPopup.cardH
                x: Math.round((expandPopup.hostW - width) * 0.5)
                y: Math.max(8, Math.min(expandPopup.hostH - height - 8, Math.max(54, Math.round((expandPopup.hostH - height) * 0.5))))
                radius: 12
                color: pal.panel
                border.width: 1
                border.color: pal.lineStrong

                // 阻止卡片内空白处点击冒泡到外部遮罩关闭弹窗
                MouseArea {
                    anchors.fill: parent
                    acceptedButtons: Qt.LeftButton
                    onPressed: function(mouse) { mouse.accepted = true; }
                }

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 9

            // 弹窗顶栏：标题、状态徽标与右上角关闭按钮
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Icon { name: "activity"; color: pal.muted; size: 13 }
                Text {
                    text: root.scene && root.scene.caseId ? ("3D 运动预演 · " + OverviewData.caseShortTitle(root.scene.caseId)) : "3D 运动预演"
                    color: pal.text
                    font.pixelSize: 15
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                }
                Pill {
                    visible: root.scene !== null
                    text: (root.requiresSuspension ? "悬空吊挂" : "平地站立")
                        + (root.maxSpeed > 0 ? " · 最高 " + root.maxSpeed + "°/秒" : "")
                    tone: root.requiresSuspension ? "warn" : "ok"
                }
                Text {
                    visible: (root.phaseText || "").length > 0
                    text: root.phaseText
                    color: pal.muted
                    font.pixelSize: 12
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }
                Item { Layout.fillWidth: true; visible: (root.phaseText || "").length === 0 }
                Btn {
                    objectName: "motionExpandCloseBtn"
                    text: "关闭"
                    iconName: "xmark"
                    small: true
                    kind: "ghost"
                    onClicked: expandPopup.close()
                }
            }

            // 大画幅 3D 展台
            Rectangle {
                id: modalStage
                objectName: "motionModalStage"
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: 200
                radius: 8
                color: root.stagePalette.stageBottom
                border.width: 1
                border.color: pal.line
                clip: true

                Canvas {
                    id: modalCanvas
                    objectName: "motionModalCanvas"
                    anchors.fill: parent
                    antialiasing: true
                    renderStrategy: Canvas.Immediate
                    onPaint: {
                        if (expandPopup.opened) root.draw3D(getContext("2d"), width, height, true);
                    }
                    onWidthChanged: if (expandPopup.opened) root.requestRedraw(true)
                    onHeightChanged: if (expandPopup.opened) root.requestRedraw(true)
                }

                Rectangle {
                    visible: root.scene !== null && Math.abs(root.camZoom - 1.0) > 0.02
                    anchors.top: parent.top
                    anchors.right: parent.right
                    anchors.margins: 8
                    height: 20
                    width: modalZoomLabel.implicitWidth + 12
                    radius: 5
                    color: root.stagePalette.badgeBg
                    border.width: 1
                    border.color: root.stagePalette.badgeBorder
                    Text {
                        id: modalZoomLabel
                        anchors.centerIn: parent
                        text: Math.round(root.camZoom * 100) + "%"
                        color: root.stagePalette.text
                        font.pixelSize: 11
                        font.family: "Consolas"
                    }
                }

                MouseArea {
                    id: modalStageMouse
                    anchors.fill: parent
                    acceptedButtons: Qt.LeftButton
                    hoverEnabled: true
                    preventStealing: true
                    cursorShape: root.scene !== null ? (root.dragging ? Qt.ClosedHandCursor : Qt.OpenHandCursor) : Qt.ArrowCursor
                    onPressed: function(mouse) {
                        if (!root.scene) return;
                        root.dragging = true;
                        root.lastX = mouse.x;
                        root.lastY = mouse.y;
                        mouse.accepted = true;
                    }
                    onPositionChanged: function(mouse) {
                        if (!root.dragging) return;
                        var dx = mouse.x - root.lastX;
                        var dy = mouse.y - root.lastY;
                        root.camYaw -= dx * 0.011;
                        root.camPitch = Math.max(-1.2, Math.min(1.25, root.camPitch + dy * 0.011));
                        root.lastX = mouse.x;
                        root.lastY = mouse.y;
                        root.viewName = "free";
                        root.requestRedraw(true);
                    }
                    onReleased: {
                        if (root.dragging) {
                            root.dragging = false;
                            root.requestRedraw(false);
                        }
                    }
                    onCanceled: {
                        if (root.dragging) {
                            root.dragging = false;
                            root.requestRedraw(false);
                        }
                    }
                    onDoubleClicked: {
                        if (root.scene) root.resetView();
                    }
                    onWheel: function(wheel) {
                        if (!root.scene) { wheel.accepted = false; return; }
                        var dy = wheel.angleDelta.y;
                        if (dy !== 0) root.zoomBy(dy > 0 ? 1.12 : (1.0 / 1.12));
                        wheel.accepted = true;
                    }
                }
            }

            // 弹窗工具栏（与主卡片双向共享状态）
            Flow {
                Layout.fillWidth: true
                spacing: 6
                Btn {
                    text: root.playing ? "暂停" : "播放"
                    iconName: root.playing ? "stop.fill" : "play"
                    small: true
                    kind: "primary"
                    enabled: root.scene !== null && root.frames.length > 1
                    onClicked: {
                        if (root.simTime >= root.durationSec - 0.01) root.simTime = 0;
                        root.playing = !root.playing;
                        root.requestRedraw(false);
                    }
                }
                StepperGroup {
                    valueText: root.formatSpeed(root.speed)
                    minusEnabled: root.scene !== null && root.canSlowDown
                    valueEnabled: root.scene !== null
                    plusEnabled: root.scene !== null && root.canSpeedUp
                    valueMinWidth: 44
                    onMinusClicked: root.stepSpeed(-1)
                    onValueClicked: root.resetSpeed()
                    onPlusClicked: root.stepSpeed(1)
                }
                StepperGroup {
                    valueText: Math.round(root.camZoom * 100) + "%"
                    minusEnabled: root.scene !== null && root.canZoomOut
                    valueEnabled: root.scene !== null
                    plusEnabled: root.scene !== null && root.canZoomIn
                    valueMinWidth: 44
                    onMinusClicked: root.stepZoom(-1)
                    onValueClicked: root.resetZoom()
                    onPlusClicked: root.stepZoom(1)
                }
                Btn {
                    text: "透视"
                    iconName: root.xrayMode ? "eye" : "eye.slash"
                    small: true
                    kind: root.xrayMode ? "primary" : "secondary"
                    enabled: root.scene !== null
                    onClicked: root.toggleXray()
                }
                Btn {
                    text: "复位"
                    iconName: "arrow.counterclockwise"
                    small: true
                    kind: "ghost"
                    enabled: root.scene !== null
                    onClicked: root.resetView()
                }
                Btn {
                    text: "等轴测"
                    small: true
                    kind: root.viewName === "iso" ? "primary" : "ghost"
                    enabled: root.scene !== null
                    onClicked: root.setView("iso")
                }
                Btn {
                    text: "正面"
                    small: true
                    kind: root.viewName === "front" ? "primary" : "ghost"
                    enabled: root.scene !== null
                    onClicked: root.setView("front")
                }
                Btn {
                    text: "侧面"
                    small: true
                    kind: root.viewName === "side" ? "primary" : "ghost"
                    enabled: root.scene !== null
                    onClicked: root.setView("side")
                }
                Btn {
                    text: "俯视"
                    small: true
                    kind: root.viewName === "top" ? "primary" : "ghost"
                    enabled: root.scene !== null
                    onClicked: root.setView("top")
                }
                Text {
                    visible: root.scene !== null
                    height: 27
                    verticalAlignment: Text.AlignVCenter
                    text: root.simTime.toFixed(1) + " / " + root.durationSec.toFixed(1) + " s"
                    color: pal.faint
                    font.pixelSize: 12
                    font.family: "Consolas"
                }
            }

            // 弹窗时间轴
            Item {
                id: modalTrack
                objectName: "motionModalTimelineTrack"
                Layout.fillWidth: true
                height: 16
                readonly property real ratio: root.durationSec > 0 ? Math.max(0, Math.min(1, root.simTime / root.durationSec)) : 0

                Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    height: 6
                    radius: 3
                    color: pal.line
                    Rectangle {
                        width: parent.width * modalTrack.ratio
                        height: parent.height
                        radius: 3
                        color: pal.accent
                    }
                }
                Rectangle {
                    visible: root.scene !== null
                    width: 12
                    height: 12
                    radius: 6
                    x: Math.max(0, Math.min(modalTrack.width - width, modalTrack.width * modalTrack.ratio - width * 0.5))
                    anchors.verticalCenter: parent.verticalCenter
                    color: pal.accent
                    border.width: 1.5
                    border.color: pal.panel
                }
                MouseArea {
                    anchors.fill: parent
                    acceptedButtons: Qt.LeftButton
                    preventStealing: true
                    enabled: root.scene !== null
                    cursorShape: Qt.PointingHandCursor
                    onPressed: function(mouse) {
                        root.playing = false;
                        root.scrub(mouse.x, modalTrack.width);
                        mouse.accepted = true;
                    }
                    onPositionChanged: function(mouse) {
                        if (pressed) root.scrub(mouse.x, modalTrack.width);
                    }
                }
            }

            // 弹窗图例
            Flow {
                Layout.fillWidth: true
                spacing: 12
                visible: root.scene !== null
                Row {
                    spacing: 4
                    Rectangle { width: 9; height: 9; radius: 4.5; color: root.stagePalette.tested; anchors.verticalCenter: parent.verticalCenter }
                    Text { text: "正式检测轴"; color: pal.muted; font.pixelSize: 12 }
                }
                Row {
                    spacing: 4
                    Rectangle { width: 9; height: 9; radius: 4.5; color: "transparent"; border.width: 2; border.color: root.stagePalette.clearance; anchors.verticalCenter: parent.verticalCenter }
                    Text { text: "避碰辅助轴"; color: pal.muted; font.pixelSize: 12 }
                }
                Row {
                    spacing: 4
                    Rectangle { width: 9; height: 9; radius: 4.5; color: root.stagePalette.disabled; anchors.verticalCenter: parent.verticalCenter }
                    Text { text: "已隔离损坏轴"; color: pal.muted; font.pixelSize: 12 }
                }
                Row {
                    spacing: 4
                    Rectangle { width: 12; height: 3; radius: 1.5; color: root.stagePalette.trail; anchors.verticalCenter: parent.verticalCenter }
                    Text { text: "末端轨迹与方向"; color: pal.muted; font.pixelSize: 12 }
                }
            }
                }
            }
        }
    }
}
