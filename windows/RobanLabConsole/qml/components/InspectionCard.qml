import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

// 会话内一体化综合体检卡：台账同步状态 + 标准运动队列 + 仅活跃步骤挂载 3D 预演 + 单次清晰确认 + 快速观察 + 验收报告
PanelBox {
    id: root
    property var msg: ({})
    readonly property var st: app.stateStore.data
    readonly property string sid: String((msg && msg.inspectionSessionId) || st.activeSessionID || "")
    readonly property var insp: {
        var map = st.inspections || ({});
        var item = map[root.sid];
        if (!item || typeof item !== "object") return null;
        if (msg && msg.inspectionLocalId && item.id && item.id !== msg.inspectionLocalId) return null;
        return item;
    }
    readonly property bool isLatestCard: root.insp !== null
    readonly property var steps: root.insp ? L.list(root.insp.steps) : []
    readonly property int curIdx: root.insp ? Number(root.insp.currentIndex || 0) : 0
    readonly property var curStep: (root.curIdx >= 0 && root.curIdx < root.steps.length) ? root.steps[root.curIdx] : null
    readonly property var stepResults: (root.insp && root.insp.stepResults && typeof root.insp.stepResults === "object") ? root.insp.stepResults : ({})
    readonly property var prepared: (root.insp && root.insp.prepared && typeof root.insp.prepared === "object") ? root.insp.prepared : null
    readonly property var previewData: (root.insp && root.insp.preview && typeof root.insp.preview === "object") ? root.insp.preview : null
    readonly property bool previewOpen: root.insp ? (root.insp.previewOpen !== false) : false
    readonly property var pendingObs: (root.insp && root.insp.pendingObserveStep && typeof root.insp.pendingObserveStep === "object") ? root.insp.pendingObserveStep : null
    readonly property var fleetRobot: (root.insp && root.insp.fleetRobot && typeof root.insp.fleetRobot === "object") ? root.insp.fleetRobot : null
    readonly property string fleetState: root.insp ? String(root.insp.fleetSyncState || "checking") : "checking"
    readonly property string mode: root.insp ? String(root.insp.mode || "remote") : "remote"
    readonly property string supportMode: root.insp ? String(root.insp.supportMode || "standing") : "standing"
    readonly property bool busy: root.insp ? (root.insp.planning === true || root.insp.preparing === true || root.insp.executing === true || root.insp.observing === true) : false
    readonly property var reportData: (root.insp && root.insp.report && typeof root.insp.report === "object") ? root.insp.report : null

    readonly property int completedCount: {
        var n = 0;
        for (var i = 0; i < root.steps.length; i++) {
            var tid = String(root.steps[i].testId || "");
            if (root.stepResults[tid]) n++;
        }
        return n;
    }
    readonly property int passedCount: {
        var n = 0;
        for (var i = 0; i < root.steps.length; i++) {
            var tid = String(root.steps[i].testId || "");
            var r = root.stepResults[tid];
            if (r && r.verdict === "pass") n++;
        }
        return n;
    }
    readonly property int abnormalCount: {
        var n = 0;
        for (var i = 0; i < root.steps.length; i++) {
            var tid = String(root.steps[i].testId || "");
            var r = root.stepResults[tid];
            if (r && (r.verdict === "fail" || r.verdict === "abnormal")) n++;
        }
        return n;
    }
    readonly property bool allStepsDone: root.steps.length > 0 && root.completedCount >= root.steps.length && root.pendingObs === null
    readonly property bool showActiveStep: root.curStep !== null && root.pendingObs === null && (!root.allStepsDone || (root.insp && root.insp.retesting === true))

    property bool showAbnormalForm: false
    property bool flagWrongDir: false
    property bool flagPoseOffset: false
    property bool flagNoiseSlip: false
    property bool flagCannotHold: false

    visible: root.insp !== null
    width: parent ? parent.width : 0
    padding: 16
    spacing: 14

    function resetAbnormalForm() {
        root.showAbnormalForm = false;
        root.flagWrongDir = false;
        root.flagPoseOffset = false;
        root.flagNoiseSlip = false;
        root.flagCannotHold = false;
    }

    function stepBadgeText(step) {
        var tid = String((step && step.testId) || "");
        var r = root.stepResults[tid];
        if (!r) return "待测";
        if (r.verdict === "pass") return "通过";
        if (r.verdict === "fail" || r.verdict === "abnormal") return "异常";
        if (r.cancelled) return "已取消";
        return "待确认";
    }
    function stepBadgeTone(step) {
        var tid = String((step && step.testId) || "");
        var r = root.stepResults[tid];
        if (!r) return "muted";
        if (r.verdict === "pass") return "ok";
        if (r.verdict === "fail" || r.verdict === "abnormal") return "fail";
        return "warn";
    }
    function fleetLabel() {
        if (root.fleetState === "synced" && root.fleetRobot) return "已同步实验室台账 · " + String(root.fleetRobot.id || "");
        if (root.fleetState === "registered_unsynced" && root.fleetRobot) return "已登记台账 · " + String(root.fleetRobot.id || "");
        if (root.fleetState === "unregistered") return "未登记台账（本次仅会话记录）";
        if (root.fleetState === "checking") return "正在核验台账状态…";
        return "台账状态待刷新";
    }
    function fleetTone() {
        if (root.fleetState === "synced") return "ok";
        if (root.fleetState === "registered_unsynced") return "blue";
        if (root.fleetState === "unregistered") return "warn";
        return "muted";
    }
    function jointSummary(ids) {
        var arr = L.list(ids);
        if (!arr.length) return "—";
        return arr.map(function (x) { return "J" + x; }).join("、");
    }

    // 1. 头部：标题 + 台账同步状态 + 跳转
    RowLayout {
        Layout.fillWidth: true
        spacing: 10
        Rectangle {
            width: 36; height: 36; radius: 9
            color: Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.20)
            Icon { anchors.centerIn: parent; name: "activity"; color: pal.accentFg; size: 18 }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 2
            Text {
                Layout.fillWidth: true
                text: "标准运动联检与台账汇总"
                color: pal.text
                font.pixelSize: 16
                font.weight: Font.DemiBold
            }
            Text {
                Layout.fillWidth: true
                text: root.steps.length > 0
                    ? ("已规划 " + root.steps.length + " 项标准动作 · 已完成 " + root.completedCount + "/" + root.steps.length + " 项")
                    : (root.insp && root.insp.planning ? "正在规划标准运动检测队列…" : "衔接静态自检，继续验证关键关节动作")
                color: pal.muted
                font.pixelSize: 13
            }
        }
        Pill {
            text: root.fleetLabel()
            tone: root.fleetTone()
            symbol: "network"
        }
        Btn {
            text: root.fleetRobot ? "查看台账" : "实验室台账"
            iconName: "network"
            kind: "secondary"
            onClicked: app.chat_widget_open_fleet(root.fleetRobot ? String(root.fleetRobot.id || "") : "")
        }
    }

    // 2. 支撑工况与运行模式选择
    RowLayout {
        Layout.fillWidth: true
        spacing: 10
        visible: root.insp && root.insp.staticSshOk !== false
        Text { text: "支撑工况"; color: pal.muted; font.pixelSize: 13; font.weight: Font.Medium }
        SegmentChips {
            options: [
                ["standing", "仅平地"],
                ["ground_then_suspended", "平地＋悬空"],
                ["suspended", "全程悬空"]
            ]
            selection: root.supportMode
            onSelected: function (k) { app.inspection_set_support_mode(root.sid, k); }
        }
        Item { Layout.fillWidth: true }
        SegmentChips {
            options: [
                ["remote", "实机执行"],
                ["simulate", "仿真预演"]
            ]
            selection: root.mode
            onSelected: function (k) { app.inspection_set_mode(root.sid, k); }
        }
    }

    // 隔离关节提示
    Callout {
        visible: root.insp && L.list(root.insp.disabledJointIds).length > 0
        Layout.fillWidth: true
        tone: "warn"
        symbol: "exclamationmark.triangle"
        text: "已按台账隔离故障关节：" + root.jointSummary(root.insp ? root.insp.disabledJointIds : []) + "，系统已自动避开受影响动作。"
    }

    // 3. 规划步骤队列条
    Flow {
        visible: root.steps.length > 0
        Layout.fillWidth: true
        spacing: 8
        Repeater {
            model: root.steps.length
            delegate: Rectangle {
                id: stepChip
                required property int index
                readonly property var item: root.steps[index] || ({})
                readonly property bool isCur: index === root.curIdx
                implicitWidth: chipRow.implicitWidth + 22
                implicitHeight: 36
                radius: 8
                color: isCur ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.16) : pal.panelAlt
                border.width: isCur ? 1.5 : 1
                border.color: isCur ? pal.accent : pal.line
                Row {
                    id: chipRow
                    anchors.centerIn: parent
                    spacing: 7
                    Text {
                        text: (stepChip.index + 1) + ". " + String(stepChip.item.title || stepChip.item.testId || "")
                        color: pal.text
                        font.pixelSize: 13
                        font.weight: stepChip.isCur ? Font.DemiBold : Font.Medium
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Pill {
                        text: root.stepBadgeText(stepChip.item)
                        tone: root.stepBadgeTone(stepChip.item)
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    enabled: !root.busy
                    onClicked: {
                        root.resetAbnormalForm();
                        app.inspection_select_step(root.sid, stepChip.index);
                    }
                }
            }
        }
    }

    // 加载中提示
    RowLayout {
        visible: root.insp && (root.insp.planning === true || root.insp.preparing === true)
        Layout.fillWidth: true
        spacing: 8
        Spinner { size: 13; color: pal.accent }
        Text {
            text: root.insp && root.insp.planning ? "正在生成标准运动检测计划…" : "正在生成当前动作 3D 理想轨迹预演…"
            color: pal.muted
            font.pixelSize: 14
        }
    }

    // 4. 当前活跃步骤：理想轨迹 3D 预演（Loader 按需挂载，非活跃态卸载）+ 单按钮安全确认
    Rectangle {
        visible: root.showActiveStep
        Layout.fillWidth: true
        implicitHeight: activeCol.implicitHeight + 28
        radius: 10
        color: pal.panelAlt
        border.width: 1
        border.color: pal.line

        ColumnLayout {
            id: activeCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 14
            spacing: 12

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Text {
                    Layout.fillWidth: true
                    text: root.curStep ? ("第 " + (root.curIdx + 1) + "/" + root.steps.length + " 步：" + String(root.curStep.title || root.curStep.testId || "")) : ""
                    color: pal.text
                    font.pixelSize: 15
                    font.weight: Font.DemiBold
                    wrapMode: Text.Wrap
                }
                Pill {
                    visible: !!(root.curStep && root.curStep.requiresSuspension === true)
                    text: "需稳固吊挂"
                    tone: "orange"
                }
                Btn {
                    visible: root.previewData !== null
                    text: root.previewOpen ? "收起 3D 预演" : "展开 3D 预演"
                    iconName: "eye"
                    kind: "ghost"
                    small: true
                    onClicked: app.inspection_toggle_preview(root.sid)
                }
            }

            Flow {
                Layout.fillWidth: true
                spacing: 10
                Text {
                    text: "涉及关节：" + root.jointSummary(root.curStep ? (root.curStep.testedJointIds || root.curStep.jointIds) : [])
                    color: pal.muted
                    font.pixelSize: 13
                }
                Text {
                    visible: !!(root.prepared && root.prepared.testCase && root.prepared.testCase.durationSec)
                    text: "预计耗时：" + String((root.prepared && root.prepared.testCase && root.prepared.testCase.durationSec) || "") + "s"
                    color: pal.muted
                    font.pixelSize: 13
                }
                Text {
                    text: "紧急停止：顶部红色「立即取消运动」按钮随时可停"
                    color: pal.muted
                    font.pixelSize: 13
                }
            }

            // 仅在活跃步骤且展开时通过 Loader 挂载 MotionPreview.qml，避免长会话掉帧
            Loader {
                id: previewLoader
                Layout.fillWidth: true
                active: root.isLatestCard && root.previewOpen && root.previewData !== null && root.showActiveStep
                visible: active
                source: "MotionPreview.qml"
                onLoaded: {
                    if (!item) return;
                    item.preview = Qt.binding(function () { return root.previewData; });
                    item.disabledJoints = Qt.binding(function () { return root.insp ? L.list(root.insp.disabledJointIds) : []; });
                    item.stageHeight = 320;
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: 10
                Btn {
                    visible: root.mode === "remote"
                    text: root.insp && root.insp.executing ? "动作执行中…" : ("已确认环境安全，执行" + String((root.curStep && root.curStep.title) || "当前动作"))
                    iconName: "checkmark.shield"
                    kind: "primary"
                    enabled: !root.busy && root.prepared !== null && !root.st.hasRunningRun
                    onClicked: app.inspection_execute_current(root.sid)
                }
                Btn {
                    visible: root.mode === "simulate"
                    text: root.insp && root.insp.executing ? "仿真运行中…" : "执行当前仿真步骤"
                    iconName: "play"
                    kind: "primary"
                    enabled: !root.busy && root.prepared !== null && !root.st.hasRunningRun
                    onClicked: app.inspection_execute_current(root.sid)
                }
                Btn {
                    visible: root.mode === "simulate"
                    text: "整套仿真自动演练"
                    iconName: "sparkles"
                    kind: "secondary"
                    enabled: !root.busy && root.steps.length > 0 && !root.st.hasRunningRun
                    onClicked: app.inspection_run_all_sim(root.sid)
                }
                Item { Layout.fillWidth: true }
            }
        }
    }

    // 5. 快速现场观察区（单步执行完成后立即弹出）
    Rectangle {
        visible: root.pendingObs !== null
        Layout.fillWidth: true
        implicitHeight: obsCol.implicitHeight + 28
        radius: 10
        color: Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.06)
        border.width: 1
        border.color: Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.30)

        ColumnLayout {
            id: obsCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 14
            spacing: 10

            Text {
                Layout.fillWidth: true
                text: "请确认「" + String((root.pendingObs && root.pendingObs.title) || "当前动作") + "」的现场实际表现"
                color: pal.text
                font.pixelSize: 15
                font.weight: Font.DemiBold
                wrapMode: Text.Wrap
            }

            Flow {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    text: "轨迹及方向正常"
                    iconName: "checkmark.circle"
                    kind: "primary"
                    enabled: !(root.insp && root.insp.observing)
                    onClicked: {
                        root.resetAbnormalForm();
                        app.inspection_submit_observation(root.sid, "normal", {});
                    }
                }
                Btn {
                    text: "发现异常"
                    iconName: "exclamationmark.triangle"
                    kind: "danger"
                    enabled: !(root.insp && root.insp.observing)
                    onClicked: root.showAbnormalForm = !root.showAbnormalForm
                }
                Btn {
                    text: "无法判断"
                    iconName: "questionmark.circle"
                    kind: "secondary"
                    enabled: !(root.insp && root.insp.observing)
                    onClicked: {
                        root.resetAbnormalForm();
                        app.inspection_submit_observation(root.sid, "unknown", {});
                    }
                }
            }

            ColumnLayout {
                visible: root.showAbnormalForm
                Layout.fillWidth: true
                spacing: 8
                Text { text: "选择观察到的异常表现（可多选）："; color: pal.muted; font.pixelSize: 13 }
                Flow {
                    Layout.fillWidth: true
                    spacing: 8
                    Repeater {
                        model: [
                            { key: "dir", label: "运动方向错误" },
                            { key: "offset", label: "姿态明显偏移" },
                            { key: "noise", label: "异响或打滑" },
                            { key: "hold", label: "无法保持姿态" }
                        ]
                        delegate: Rectangle {
                            id: abChip
                            required property var modelData
                            readonly property bool checked: (modelData.key === "dir" && root.flagWrongDir)
                                || (modelData.key === "offset" && root.flagPoseOffset)
                                || (modelData.key === "noise" && root.flagNoiseSlip)
                                || (modelData.key === "hold" && root.flagCannotHold)
                            implicitWidth: abTxt.implicitWidth + 24
                            implicitHeight: 34
                            radius: 8
                            color: checked ? Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.14) : pal.panel
                            border.width: 1
                            border.color: checked ? pal.red : pal.lineStrong
                            Text {
                                id: abTxt
                                anchors.centerIn: parent
                                text: abChip.modelData.label
                                color: abChip.checked ? pal.red : pal.text
                                font.pixelSize: 13
                                font.weight: Font.Medium
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    if (abChip.modelData.key === "dir") root.flagWrongDir = !root.flagWrongDir;
                                    else if (abChip.modelData.key === "offset") root.flagPoseOffset = !root.flagPoseOffset;
                                    else if (abChip.modelData.key === "noise") root.flagNoiseSlip = !root.flagNoiseSlip;
                                    else if (abChip.modelData.key === "hold") root.flagCannotHold = !root.flagCannotHold;
                                }
                            }
                        }
                    }
                }
                Btn {
                    text: "提交异常观察"
                    kind: "danger"
                    enabled: !(root.insp && root.insp.observing)
                    onClicked: {
                        app.inspection_submit_observation(root.sid, "abnormal", {
                            wrongDirection: root.flagWrongDir,
                            poseOffset: root.flagPoseOffset,
                            noiseOrSlip: root.flagNoiseSlip,
                            cannotHold: root.flagCannotHold
                        });
                        root.resetAbnormalForm();
                    }
                }
            }
        }
    }

    // 暂停/异常提醒 + 手动继续下一步
    Callout {
        visible: root.insp && root.insp.halted === true && String(root.insp.haltReason || "").length > 0
        Layout.fillWidth: true
        tone: "warn"
        symbol: "exclamationmark.triangle"
        text: root.insp ? String(root.insp.haltReason || "") : ""
    }

    Callout {
        visible: root.insp && String(root.insp.error || "").length > 0 && !(root.insp.halted === true)
        Layout.fillWidth: true
        tone: "fail"
        symbol: "xmark.circle"
        text: root.insp ? String(root.insp.error || "") : ""
    }

    // 6. 底部汇总与分阶段正式验收报告操作区
    RowLayout {
        id: reportActionRow
        readonly property bool hasMotionBatch: String((root.insp && root.insp.inspectionId) || "").length > 0
        visible: root.completedCount > 0 || (root.insp && root.insp.halted === true) || (root.mode === "remote" && root.fleetRobot !== null)
        Layout.fillWidth: true
        spacing: 10
        Text {
            Layout.fillWidth: true
            text: root.steps.length > 0
                ? ("运动进度：通过 " + root.passedCount + " 项 · 异常 " + root.abnormalCount + " 项 · 共 " + root.steps.length + " 项")
                : (root.insp && root.insp.planning
                    ? "正在规划标准运动队列…"
                    : (root.insp && root.insp.staticSshOk === false
                        ? "静态自检未连通，未规划运动"
                        : "软件静态自检已完成"))
            color: pal.text
            font.pixelSize: 14
            font.weight: Font.Medium
        }
        Btn {
            visible: root.insp && root.insp.halted === true && (root.curIdx + 1) < root.steps.length && root.pendingObs === null
            text: "跳过并准备下一步"
            kind: "secondary"
            enabled: !root.busy
            onClicked: app.inspection_next_step(root.sid)
        }
        Btn {
            visible: root.mode === "remote" && root.fleetRobot !== null
            text: root.insp && root.insp.reportLoading
                ? "正在保存报告…"
                : (reportActionRow.hasMotionBatch
                    ? "更新综合验收报告"
                    : (root.reportData !== null ? "刷新软件阶段报告" : "保存软件自检报告"))
            iconName: "doc.text"
            kind: (reportActionRow.hasMotionBatch && root.allStepsDone) ? "primary" : "secondary"
            enabled: !(root.insp && root.insp.reportLoading)
            onClicked: app.inspection_generate_report(root.sid)
        }
    }

    // 生成后的本次验收报告摘要
    Rectangle {
        visible: root.reportData !== null
        Layout.fillWidth: true
        implicitHeight: repCol.implicitHeight + 24
        radius: 8
        color: pal.panelAlt
        border.width: 1
        border.color: pal.line
        ColumnLayout {
            id: repCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 12
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Pill {
                    text: (root.insp && root.insp.reportStage === "motion") ? "阶段二 · 含运动验收" : "阶段一 · 软件自检已落盘"
                    tone: (root.insp && root.insp.reportStage === "motion") ? "accent" : "blue"
                }
                Pill {
                    text: "综合结论 · " + String((root.reportData && root.reportData.overallStatus) || "已生成")
                    tone: {
                        var s = String((root.reportData && root.reportData.overallStatus) || "");
                        if (s.indexOf("通过") >= 0 || s.indexOf("正常") >= 0 || s === "ok" || s === "healthy") return "ok";
                        if (s.indexOf("注意") >= 0 || s.indexOf("进行中") >= 0 || s.indexOf("待") >= 0 || s === "warn") return "warn";
                        if (s.indexOf("异常") >= 0 || s.indexOf("失败") >= 0 || s.indexOf("不可达") >= 0 || s.indexOf("报修") >= 0 || s === "fail") return "fail";
                        return "blue";
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: String((root.reportData && root.reportData.reportPath) || "")
                    color: pal.muted
                    font.pixelSize: 12
                    font.family: "Consolas"
                    elide: Text.ElideMiddle
                }
                Btn {
                    visible: !!(root.reportData && root.reportData.reportPath)
                    text: "打开全文"
                    kind: "secondary"
                    small: true
                    onClicked: app.open_report(
                        String(root.reportData.reportPath || ""),
                        String(root.reportData.markdown || "")
                    )
                }
            }
            Text {
                visible: !!(root.reportData && root.reportData.recommendation)
                Layout.fillWidth: true
                text: String((root.reportData && root.reportData.recommendation) || "")
                color: pal.text
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }
        }
    }

    Callout {
        visible: root.insp && String(root.insp.reportError || "").length > 0
        Layout.fillWidth: true
        tone: "fail"
        text: root.insp ? String(root.insp.reportError || "") : ""
    }
}
