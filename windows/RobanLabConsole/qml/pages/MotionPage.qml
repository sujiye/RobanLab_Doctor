import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "motionOverviewData.js" as OverviewData

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var m: st.motion || ({})
    readonly property var reg: m.registry || null
    readonly property var cases: reg ? (reg.cases || []) : []
    readonly property var joints: reg ? (reg.joints || []) : []
    readonly property var selectedJoints: m.selectedJoints || []
    readonly property var faultDraft: m.faultDraft || null
    readonly property var plan: m.plan || null
    readonly property var prepared: m.prepared || null
    readonly property var casePreview: m.casePreview || null
    readonly property var confirmation: m.confirmation || null
    readonly property var prepareAlternatives: m.prepareAlternatives || []

    readonly property string modeKey: m.mode || "simulate"
    readonly property bool isRemoteMode: modeKey === "remote"
    readonly property bool isSimMode: modeKey === "simulate"
    readonly property bool isResetting: m.resetting === true
    readonly property bool isBusy: m.executing === true || m.preparing === true || m.resetting === true
    readonly property bool isFaultBusy: m.faultParsing === true || m.confirming === true || m.planning === true
    readonly property bool canStopNow: (m.executing === true || m.resetting === true) && m.canceling !== true
    readonly property bool showResetPanel: root.isRemoteMode && !root.isBusy && m.resetPanelOpen === true
    readonly property int planJumpSeq: Number(m.planJumpSeq || 0)
    readonly property var displayRecord: m.record || null
    readonly property var displayObs: m.observation || ({})
    readonly property string selectedJointsKey: (selectedJoints || []).join(",")
    readonly property string displayRecordId: (displayRecord && displayRecord.executionId) ? String(displayRecord.executionId) : ""

    onSelectedJointsKeyChanged: {
        if ((root.selectedJoints || []).length > 0) {
            faultSection.expanded = true;
        }
    }
    onDisplayRecordIdChanged: {
        if (root.displayRecordId.length > 0) {
            resultSection.expanded = true;
        }
    }

    onPlanJumpSeqChanged: {
        if (planJumpSeq > 0) {
            caseSection.expanded = true;
            Qt.callLater(root.scrollToCaseSection);
        }
    }

    function scrollToCaseSection() {
        if (!rightScroll || !rightScroll.contentItem || !caseSection) return;
        var flick = rightScroll.contentItem;
        if (flick.contentY === undefined) return;
        var maxY = Math.max(0, (flick.contentHeight || 0) - (flick.height || 0));
        var targetY = Math.max(0, Math.min(maxY, (caseSection.y || 0) - 8));
        flick.contentY = targetY;
    }

    property bool showAdvancedParams: false
    property bool showHistory: false
    property string caseCategory: "primary"

    readonly property var supportOptions: [
        { key: "ground_then_suspended", label: "平地＋悬空（推荐）", desc: "优先平地完成头部、双臂与站立腿部，需要时再做悬空动作，覆盖最全。" },
        { key: "standing", label: "仅平地（无吊架）", desc: "现场没有吊架时选择，系统会自动跳过所有需要悬空的腿部动作。" },
        { key: "suspended", label: "全程悬空", desc: "机器人已稳固吊挂时选择，可一次测完所有腿部与上肢动作。" }
    ]
    readonly property var faultExamples: [
        "左膝盖弯不了",
        "右肩不能正常侧举",
        "右腿分不开"
    ]

    onRegChanged: {
        if (root.isLegacyRegistry()) {
            root.caseCategory = "all";
        } else {
            var groups = root.catalogGroups();
            var matched = false;
            for (var i = 0; i < groups.length; i++) {
                if (groups[i].key === root.caseCategory) { matched = true; break; }
            }
            if (!matched && groups.length > 0) root.caseCategory = groups[0].key;
        }
    }

    readonly property var sessionRobots: {
        var a = root.st.activeSession;
        var list = (a && a.robots && a.robots.length) ? a.robots : [];
        if (!list.length && a && a.robot) list = [a.robot];
        return list;
    }
    readonly property var primaryRobot: root.sessionRobots.length ? root.sessionRobots[0] : null
    readonly property bool robotConnected: root.sessionRobots.length > 0
    readonly property var historyRecords: {
        var seen = {};
        var out = [];
        var sessList = root.m.executions || [];
        var persList = root.m.persistedExecutions || [];
        var i, item, id;
        for (i = 0; i < sessList.length; i++) {
            item = sessList[i];
            id = item && item.executionId ? String(item.executionId) : "";
            if (id && !seen[id]) { seen[id] = true; out.push(item); }
        }
        for (i = 0; i < persList.length; i++) {
            item = persList[i];
            id = item && item.executionId ? String(item.executionId) : "";
            if (id && !seen[id]) { seen[id] = true; out.push(item); }
        }
        return out;
    }
    readonly property int historyTotal: root.historyRecords.length

    function jointList(ids, limit) {
        var list = (ids || []).slice(0, limit || 22);
        if (!list.length) return "无";
        return list.map(function(x) { return "J" + x + " " + OverviewData.jointShort(x); }).join("、");
    }
    function jointCodeList(ids, limit) {
        var list = (ids || []).slice(0, limit || 22);
        if (!list.length) return "无";
        return list.map(function(x) { return "J" + x; }).join("、");
    }
    function hasJoint(id) {
        return root.selectedJoints.indexOf(id) >= 0;
    }
    function supportModeLabel(sm) {
        if (sm === "standing") return "仅平地";
        if (sm === "suspended") return "全程悬空";
        return "平地＋悬空";
    }
    function supportModeDesc(sm) {
        for (var i = 0; i < root.supportOptions.length; i++) {
            if (root.supportOptions[i].key === sm) return root.supportOptions[i].desc;
        }
        return root.supportOptions[0].desc;
    }
    function obsValue(key) {
        var o = root.displayObs || ({});
        var v = o[key];
        if (v === true) return "true";
        if (v === false) return "false";
        return "unknown";
    }
    function currentTestCase() {
        if (root.prepared && root.prepared.testCase) return root.prepared.testCase;
        if (root.casePreview && root.casePreview.testCase) return root.casePreview.testCase;
        var c = root.caseById(root.m.selectedCaseId);
        return c || ({});
    }
    function currentNeedsSuspension() {
        if (root.prepared && root.prepared.requiredApprovals && root.prepared.requiredApprovals.suspensionRequired === true) {
            return true;
        }
        var tc = root.currentTestCase();
        return tc.requiresSuspension === true;
    }
    function verdictLabel(v) {
        if (v === "pass") return "通过";
        if (v === "fail" || v === "abnormal") return "异常";
        if (v === "warn") return "注意";
        if (v === "inconclusive") return "待现场观察确认";
        if (v === "cancelled") return "已手动停止";
        if (v === "aborted") return "已中止";
        return String(v || "待确认");
    }
    function triageLabel(t) {
        if (t === "normal") return "软硬件正常";
        if (t === "student_software") return "轨迹正常（可排查软件逻辑）";
        if (t === "software_fault") return "软件或参数问题";
        if (t === "suspected_device") return "疑似设备或舵机故障";
        if (t === "hardware_fault") return "疑似硬件故障";
        if (t === "zero_offset_or_mapping") return "零位偏移或关节映射异常";
        if (t === "mixed_or_calibration") return "零位偏移或软硬混合";
        if (t === "insufficient_evidence") return "等待现场观察补全";
        return String(t || "待归因");
    }
    function hasControlWarning(rec) {
        if (!rec || !rec.result) return false;
        var res = rec.result;
        if (res.cancelled || res.cancelState) return true;
        if (rec.mode === "remote" && res.controlReleased !== true) {
            if (res.isPersistedSummary === true && res.stoppedSafely !== false) return false;
            return true;
        }
        return false;
    }
    function cancelStateLabel(res) {
        if (!res) return "";
        var cs = res.cancelState || "";
        var rel = res.controlReleased;
        if (cs === "control_released" && rel === true) {
            return res.cancelled === true ? "已手动停止，控制权已释放" : "已中止，控制权已释放";
        }
        if (cs === "executor_stopped" && rel === true) return "仿真执行已安全中止";
        if (rel === false) return "执行器已停止，控制权尚未释放，请立即现场检查并按急停预案处置";
        if (cs === "cancel_requested") return "正在取消，等待停止…";
        if (cs === "stop_unconfirmed_check_on_site" || rel === null || rel === undefined) return "停止状态未知，请立即现场核对机器人状态";
        return "本次运动已中止，请核对现场状态";
    }
    function cancelTone(res) {
        if (!res) return "warn";
        if (res.controlReleased === true && (res.cancelState === "control_released" || res.cancelState === "executor_stopped")) return "warn";
        return "fail";
    }
    function candidateIds() {
        var d = root.faultDraft;
        if (!d) return [];
        var out = [];
        var groups = (d.ambiguous || []).concat(d.disagreements || []);
        for (var i = 0; i < groups.length; i++) {
            var cs = groups[i].candidates || [];
            for (var j = 0; j < cs.length; j++) {
                var id = Number(cs[j].id);
                if (id >= 1 && id <= 22 && out.indexOf(id) < 0) out.push(id);
            }
        }
        return out;
    }
    function caseById(testId) {
        var cs = root.cases || [];
        for (var i = 0; i < cs.length; i++) {
            if (cs[i].testId === testId) return cs[i];
        }
        return null;
    }
    function metaFor(testId) {
        var c = caseById(testId);
        return c || ({});
    }
    function isLegacyRegistry() {
        var cs = root.cases || [];
        return root.reg !== null && cs.length > 0
            && !(root.reg.catalogGroups && root.reg.catalogGroups.length > 0);
    }
    function catalogGroups() {
        var cs = root.cases || [];
        if (root.reg && root.reg.catalogGroups && root.reg.catalogGroups.length) return root.reg.catalogGroups;
        if (cs.length > 0) return [{ key: "all", label: "全部动作", count: cs.length }];
        return OverviewData.DEFAULT_CATEGORIES;
    }
    function categoryOf(c) {
        if (c && c.catalogGroup) return c.catalogGroup;
        return "primary";
    }
    function filteredCases() {
        var cs = root.cases || [];
        if (root.isLegacyRegistry() || root.caseCategory === "all") return cs;
        return cs.filter(function(c) { return root.categoryOf(c) === root.caseCategory; });
    }
    function selectCase(testId, recParams) {
        if (!testId) return;
        var c = caseById(testId);
        if (c && c.catalogGroup && c.catalogGroup !== "planner_only") {
            root.caseCategory = c.catalogGroup;
        }
        var hasRec = false;
        if (recParams && typeof recParams === "object") {
            var keys = Object.keys(recParams);
            for (var i = 0; i < keys.length; i++) {
                var v = recParams[keys[i]];
                if (v !== undefined && v !== null && String(v).trim() !== "") { hasRec = true; break; }
            }
        }
        if (hasRec) {
            app.motion_select_case_with_params(testId, recParams);
        } else {
            app.motion_select_case(testId);
        }
    }
    function planTotalSec() {
        var steps = (root.plan && root.plan.steps) || [];
        var total = 0;
        for (var i = 0; i < steps.length; i++) {
            var dur = steps[i].durationSec;
            if (dur === undefined || dur === null) dur = metaFor(steps[i].testId).durationSec;
            total += Number(dur || 0);
        }
        return total;
    }
    function blockedPlanText() {
        var arr = (root.plan && root.plan.blockedInCurrentMode) || [];
        var seen = {};
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var reason = String((arr[i] && arr[i].reason) || "").trim();
            if (reason && !seen[reason]) { seen[reason] = true; out.push(reason); }
        }
        return out.join("\n");
    }
    function unclarifiedResetSkipIds() {
        var d = root.faultDraft;
        if (!d || d.needsClarification !== true) return [];
        var base = root.candidateIds().concat(d.resolvedJointIds || []);
        var out = [];
        for (var i = 0; i < base.length; i++) {
            var id = Number(base[i]);
            if (id >= 1 && id <= 22 && !root.hasJoint(id) && out.indexOf(id) < 0) {
                out.push(id);
            }
        }
        out.sort(function(a, b) { return a - b; });
        return out;
    }
    function robotDisplay(r, idx) {
        var rid = r ? String(r.id || r.robotId || "").trim() : "";
        if (rid.length > 0) return rid;
        return (r && r.alias) ? r.alias : ((r && r.name) ? r.name : ("robot-" + (idx + 1)));
    }
    function previewDisabledJoints() {
        var base = (root.prepared && root.prepared.disabledJointIds) ? root.prepared.disabledJointIds : root.selectedJoints;
        var out = [];
        var i, id;
        for (i = 0; i < (base || []).length; i++) {
            id = Number(base[i]);
            if (id >= 1 && id <= 22 && out.indexOf(id) < 0) out.push(id);
        }
        var cur = caseById(root.m.selectedCaseId);
        var avoids = (cur && cur.avoidsJointIds) ? cur.avoidsJointIds : [];
        if (!avoids.length && root.casePreview && root.casePreview.testCase && root.casePreview.testCase.avoidsJointIds) {
            avoids = root.casePreview.testCase.avoidsJointIds;
        }
        for (i = 0; i < avoids.length; i++) {
            id = Number(avoids[i]);
            if (id >= 1 && id <= 22 && out.indexOf(id) < 0) out.push(id);
        }
        return out;
    }
    function selectedTitle() {
        var c = caseById(root.m.selectedCaseId || "");
        if (c && c.title) return c.title;
        return OverviewData.caseShortTitle(root.m.selectedCaseId || "");
    }
    function caseSpec() {
        var p = root.casePreview;
        if (!p || !p.testCase) return ({});
        return p.testCase.trajectorySpec || ({});
    }
    function paramUsesScale() {
        var s = caseSpec();
        return !!(s && s.targetWaypoints && s.targetWaypoints.length > 0);
    }
    function paramMaxSpeed() {
        var v = Number(caseSpec().maxSpeedDegPerSec);
        return (isFinite(v) && v > 0) ? v : null;
    }
    function paramDefaultAmp() {
        var v = caseSpec().amplitudeDeg;
        return (v === undefined || v === null || !isFinite(Number(v))) ? null : Number(v);
    }
    function paramIsRemoteTrial() {
        var p = root.casePreview;
        var tc = (p && p.testCase) ? p.testCase : ({});
        var lc = tc.lifecycle || "";
        return root.isRemoteMode && lc !== "approved" && lc !== "hardware_approved"
            && lc !== "enabled" && tc.allowCommissioning === true;
    }
    function paramSummaryText() {
        var params = root.m.params || ({});
        var mx = root.paramMaxSpeed();
        var spd = (params.speedDegPerSec && String(params.speedDegPerSec).trim()) ? (String(params.speedDegPerSec).trim() + "°/s") : (mx !== null ? (mx + "°/s") : "默认速度");
        var firstPart = "";
        if (root.paramUsesScale()) {
            var sc = (params.scale && String(params.scale).trim()) ? String(params.scale).trim() : "1";
            firstPart = "幅度倍率 " + sc + "×";
        } else {
            var amp = (params.amplitudeDeg && String(params.amplitudeDeg).trim()) ? (String(params.amplitudeDeg).trim() + "°") : (root.paramDefaultAmp() !== null ? (root.paramDefaultAmp() + "°") : "默认幅度");
            firstPart = "幅度 " + amp;
        }
        var prefix = root.m.paramAutoClamped === true ? "已按试运行上限调整：" : "当前参数：";
        return prefix + firstPart + " · 速度 " + spd;
    }
    function paramHelpText() {
        if (!root.casePreview) return "";
        var mx = root.paramMaxSpeed();
        var mxText = mx !== null ? (mx + "°/s") : "默认";
        if (root.paramUsesScale()) {
            var t = "允许范围：缩放 0.25–1（默认 1）· 速度 2–" + mxText;
            if (root.paramIsRemoteTrial()) t += " · 首次实机建议缩放 0.5";
            return t;
        }
        var amp = root.paramDefaultAmp();
        var t2 = "允许范围：幅度 ≥2°（默认 " + (amp !== null ? amp + "°" : "默认值") + "）· 速度 2–" + mxText;
        if (root.paramIsRemoteTrial()) t2 += " · 实机试运行上限：幅度 ≤20°、速度 ≤20°/s";
        return t2;
    }
    function motionErrorHint(code) {
        var c = String(code || "");
        if (c.indexOf("OVER_TEMP") === 0) return "舵机温度超过 70°C，请冷却后再测";
        if (c.indexOf("START_POSE") === 0) return "起始姿态偏离初始姿态超过 3°，请先恢复标准初始姿态";
        if (c.indexOf("SUPPORT_POSE") === 0) return "承重/支撑关节偏离初始姿态，请恢复标准初始姿态";
        if (c.indexOf("PUBLISHER_DISCONNECTED") === 0) return "BodyHub 指令订阅端未连接，执行器已安全停止";
        if (c.indexOf("STREAM_LATE") === 0) return "控制指令流延迟超过阈值，执行器已安全停止";
        if (c.indexOf("FEEDBACK_TIMEOUT") === 0) return "关节反馈超时，执行器已安全停止";
        if (c.indexOf("CONTROL_LOST") === 0) return "控制权丢失，已停止发送指令";
        if (c.indexOf("ACQUIRE_FAILED") === 0) return "申请控制权失败（可能被其他主控占用）";
        if (c.indexOf("BUSY") === 0) return "BodyHub 忙或未处于空闲状态";
        if (c.indexOf("DISABLED_JOINT_OFFSET") === 0) return "隔离关节偏转超出容差";
        if (c.indexOf("LIMIT_EXCEEDED") === 0) return "超出限位或速度限制";
        if (c.indexOf("CANCELLED") === 0) return "已手动停止";
        if (c.indexOf("CONTROL_NOT_RELEASED") === 0) return "执行器已停止，但控制权尚未释放，请现场检查";
        if (c.indexOf("RELEASE_FAILED") === 0) return "状态机释放未确认，请现场核对机器人状态";
        if (c.indexOf("RESET_START_OUT_OF_RANGE") === 0) return "当前关节偏转超出安全复位机械限位，请人工辅助复位";
        if (c.indexOf("RESET_LEG_DISABLED_CONFLICT") === 0) return "存在已隔离腿部关节且腿部偏离初姿，禁止自动分轴复位";
        if (c.indexOf("RESET_LEG_CHAIN_VIOLATION") === 0) return "腿部姿态不符合闭链约束，请现场人工确认后处置";
        if (c.indexOf("RESET_INCOMPLETE_OFFSET") === 0) return "复位后仍有大于 3° 偏差，请检查阻滞后重试";
        if (c.indexOf("CLEARANCE_VIOLATION") === 0) return "运动路径未通过避碰净空校验，已阻止下发，请核对机器人姿态与周围净空";
        if (c.indexOf("REMOTE_STOP_REQUIRES_SITE_CHECK") === 0) return "未能确认远端停止状态，请立即现场核对";
        if (c.indexOf("REMOTE_RESULT_UNKNOWN") === 0) return "远端结果未知，请现场核对停止状态";
        return c;
    }
    function hasValidCasePreview() {
        var tid = String(root.m.selectedCaseId || "");
        if (!tid.length) return false;
        if (root.m.preview && String(root.m.preview.caseId || "") === tid) return true;
        if (root.casePreview && root.casePreview.testCase && String(root.casePreview.testCase.testId || "") === tid) return true;
        return false;
    }
    function canRunNow() {
        if (root.isBusy || root.isFaultBusy) return false;
        if (root.m.caseLoading === true || root.m.paramsLoading === true || root.m.previewStale === true) return false;
        if (!root.m.selectedCaseId) return false;
        if (root.isSimMode) return true;
        if (root.isRemoteMode) {
            if (!root.robotConnected || root.st.connectBusy === true) return false;
            if (!root.hasValidCasePreview()) return false;
            return root.m.runConfirmed === true;
        }
        return false;
    }
    function canResetNow() {
        return root.isRemoteMode && root.robotConnected && root.st.connectBusy !== true && !root.isBusy && !root.isFaultBusy && root.m.resetConfirmed === true;
    }
    function runButtonText() {
        if (root.m.preparing === true) return "正在准备轨迹…";
        if (root.m.executing === true) return "运行中…";
        if (root.isResetting) return "复位进行中…";
        if (root.m.caseLoading === true || root.m.paramsLoading === true) return "正在更新预演…";
        if (root.isSimMode) return "运行仿真";
        return root.currentNeedsSuspension() ? "运行悬空测试" : "运行实机测试";
    }
    function runButtonKind() {
        return root.isSimMode ? "blue" : "amber";
    }
    function previewStageHeight() {
        return Math.max(200, Math.min(400, root.height - 460));
    }
    function faultSectionSubtitle() {
        if (root.selectedJoints.length > 0) {
            return "已标记 " + root.selectedJoints.length + " 个故障关节：" + root.jointList(root.selectedJoints, 4)
                + (root.selectedJoints.length > 4 ? " 等" : "") + " · 测试条件：" + root.supportModeLabel(root.m.supportMode);
        }
        return "22 个关节 · 当前无已标记故障（如有损坏或异常关节，可展开标记）";
    }
    function modeBadgeText() {
        if (root.isRemoteMode) return root.robotConnected ? "实机运行 · 已连接" : "实机运行 · 未连接";
        return "仿真演练";
    }
    function modeBadgeTone() {
        if (root.isRemoteMode) return root.robotConnected ? "ok" : "amber";
        return "blue";
    }

    ColumnLayout {
        id: pageCol
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        width: Math.max(0, Math.min(1380, root.width - 40))
        anchors.topMargin: 18
        anchors.bottomMargin: 16
        spacing: 14

        InspectSubNav { Layout.fillWidth: true }

        PageHeader {
            Layout.fillWidth: true
            kicker: "MOTION TEST"
            title: "运动测试"
            Row {
                spacing: 8
                Btn { text: "刷新目录"; kind: "secondary"; small: true; onClicked: app.load_motion() }
            }
        }

        PanelBox {
            visible: root.reg === null
            Layout.fillWidth: true
            padding: 18
            spacing: 10
            RowLayout {
                visible: root.m.loading === true
                spacing: 8
                Spinner { size: 12; color: pal.accent }
                Text { text: "正在加载运动测试目录…"; color: pal.muted; font.pixelSize: 14 }
            }
            Text {
                visible: root.m.loading !== true
                Layout.fillWidth: true
                text: root.m.error || "请确认本地服务已启动，然后点击刷新。"
                color: pal.muted
                font.pixelSize: 14
                wrapMode: Text.Wrap
            }
        }

        RowLayout {
            id: split
            visible: root.reg !== null
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 16

            // ================= 左侧：常驻 3D 预演 =================
            PanelBox {
                id: leftPanel
                Layout.preferredWidth: Math.max(360, Math.min(580, pageCol.width * 0.42))
                Layout.maximumWidth: 580
                Layout.fillHeight: true
                padding: 16
                spacing: 0
                ScrollView {
                    id: leftScroll
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    contentWidth: availableWidth
                    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                    Component.onCompleted: {
                        if (contentItem && contentItem.boundsBehavior !== undefined) {
                            contentItem.boundsBehavior = Flickable.StopAtBounds
                            contentItem.boundsMovement = Flickable.StopAtBounds
                        }
                    }
                    ColumnLayout {
                        id: leftCol
                        width: leftScroll.availableWidth
                        spacing: 10
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8
                            SectionTitle { symbol: "activity"; text: "3D 运动预演" }
                            Item { Layout.fillWidth: true }
                            Pill {
                                text: root.modeBadgeText()
                                tone: root.modeBadgeTone()
                            }
                        }
                        Flow {
                            Layout.fillWidth: true
                            spacing: 6
                            visible: !!(root.m.selectedCaseId || "").length
                            Pill { text: root.selectedTitle(); tone: "accent" }
                            Pill {
                                visible: root.m.paramsLoading === true
                                text: "正在更新预演…"
                                tone: "blue"
                            }
                            Pill {
                                visible: root.previewDisabledJoints().length > 0
                                text: "故障关节：" + root.jointList(root.previewDisabledJoints(), 6)
                                tone: "fail"
                            }
                        }
                        MotionPreview {
                            Layout.fillWidth: true
                            preview: root.m.preview || null
                            disabledJoints: root.previewDisabledJoints()
                            stageHeight: root.previewStageHeight()
                        }
                    }
                }
            }

            // ================= 右侧：主线工作流（模式 → ① 关节状态 → ② 选择动作 → ③ 运行测试 → ④ 测试结果） =================
            ScrollView {
                id: rightScroll
                objectName: "motionRightScroll"
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                contentWidth: availableWidth
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                Component.onCompleted: {
                    if (contentItem && contentItem.boundsBehavior !== undefined) {
                        contentItem.boundsBehavior = Flickable.StopAtBounds
                        contentItem.boundsMovement = Flickable.StopAtBounds
                    }
                }

                ColumnLayout {
                    id: rightCol
                    width: rightScroll.availableWidth
                    spacing: 14

                    // ---------- 顶部模式切换与运行状态卡 ----------
                    Rectangle {
                        id: modeCard
                        Layout.fillWidth: true
                        implicitHeight: modeCol.implicitHeight + 32
                        radius: 10
                        color: pal.panel
                        border.width: 1
                        border.color: root.isRemoteMode ? (root.robotConnected ? pal.ok : pal.amber) : pal.line

                        ColumnLayout {
                            id: modeCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 16
                            spacing: 12

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10
                                Text {
                                    text: "运行模式"
                                    color: pal.text
                                    font.pixelSize: 15
                                    font.weight: Font.DemiBold
                                }
                                Item { Layout.fillWidth: true }
                                Pill {
                                    visible: root.isBusy
                                    text: "运行中已锁定切换"
                                    tone: "warn"
                                }
                            }

                            // 两段模式切换
                            Flow {
                                Layout.fillWidth: true
                                spacing: 8
                                Btn {
                                    objectName: "motionModeSimulate"
                                    text: "仿真演练"
                                    kind: root.isSimMode ? "blue" : "secondary"
                                    enabled: !root.isBusy
                                    onClicked: app.set_motion_ui("mode", "simulate")
                                }
                                Btn {
                                    objectName: "motionModeRemote"
                                    text: "实机运行"
                                    kind: root.isRemoteMode ? "amber" : "secondary"
                                    enabled: !root.isBusy
                                    onClicked: app.set_motion_ui("mode", "remote")
                                }
                            }

                            // 实机模式连接状态条（未连接时温和提示，不强制弹窗）
                            Rectangle {
                                visible: root.isRemoteMode
                                Layout.fillWidth: true
                                implicitHeight: remoteRow.implicitHeight + 18
                                radius: 8
                                color: pal.panelAlt
                                border.width: 1
                                border.color: root.robotConnected ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, 0.45) : Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.55)
                                RowLayout {
                                    id: remoteRow
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 9
                                    spacing: 10
                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        spacing: 4
                                        Flow {
                                            Layout.fillWidth: true
                                            spacing: 6
                                            Pill {
                                                text: root.robotConnected
                                                    ? ("已连接 " + root.sessionRobots.length + " 台 · " + root.robotDisplay(root.primaryRobot, 0))
                                                    : "尚未连接机器人"
                                                tone: root.robotConnected ? "ok" : "warn"
                                            }
                                            Repeater {
                                                model: root.sessionRobots
                                                delegate: Pill {
                                                    required property var modelData
                                                    required property int index
                                                    text: root.robotDisplay(modelData, index) + (modelData.host ? (" · " + modelData.host) : "")
                                                    tone: index === 0 ? "ok" : "blue"
                                                }
                                            }
                                        }
                                        Text {
                                            visible: !root.robotConnected
                                            Layout.fillWidth: true
                                            text: "连接机器人后可下发实机测试；现在仍可浏览动作与 3D 预演。"
                                            color: pal.muted
                                            font.pixelSize: 13
                                            wrapMode: Text.Wrap
                                        }
                                    }
                                    Btn {
                                        objectName: "motionConnectBtn"
                                        text: root.robotConnected ? "管理连接" : "连接机器人"
                                        kind: root.robotConnected ? "secondary" : "primary"
                                        iconName: "wifi"
                                        enabled: !root.isBusy && root.st.connectBusy !== true
                                        onClicked: app.open_connect()
                                    }
                                }
                            }
                        }
                    }

                    // ---------- ① 关节状态（可选，默认无故障时收起） ----------
                    MotionSection {
                        id: faultSection
                        title: "① 关节状态"
                        subtitle: root.faultSectionSubtitle()
                        symbol: "slider.horizontal.3"
                        expanded: root.selectedJoints.length > 0
                        badge: root.selectedJoints.length > 0 ? ("已隔离 " + root.selectedJoints.length + " 轴") : "可选"
                        badgeTone: root.selectedJoints.length > 0 ? "warn" : "muted"

                        Text {
                            Layout.fillWidth: true
                            text: "哪里动不了？（用日常话描述，或直接在下方点选损坏关节）"
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: Font.DemiBold
                            wrapMode: Text.Wrap
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 8
                            Repeater {
                                model: root.faultExamples
                                delegate: Btn {
                                    required property var modelData
                                    small: true
                                    kind: "secondary"
                                    text: modelData
                                    enabled: !root.isBusy && !root.isFaultBusy
                                    onClicked: {
                                        app.set_motion_ui("faultText", modelData);
                                        app.motion_parse_faults();
                                    }
                                }
                            }
                        }

                        TextAreaField {
                            Layout.fillWidth: true
                            minHeight: 68
                            fontSize: 14
                            enabled: !root.isBusy && !root.isFaultBusy
                            text: root.m.faultText || ""
                            placeholder: "例如：左膝盖弯不了，右肩不能正常侧举"
                            onEdited: function(t) { app.set_motion_ui("faultText", t); }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 10
                            Btn {
                                text: root.m.faultParsing === true ? "正在识别…" : "帮我找关节"
                                kind: "primary"
                                enabled: !root.isBusy && root.m.faultParsing !== true && root.m.confirming !== true
                                onClicked: app.motion_parse_faults()
                            }
                            Text {
                                Layout.fillWidth: true
                                text: "识别结果会自动高亮下方对应关节，可随时手动增减。"
                                color: pal.muted
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                        }

                        Text {
                            visible: (root.m.faultError || "").length > 0
                            Layout.fillWidth: true
                            text: root.m.faultError || ""
                            color: pal.red
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }

                        Callout {
                            visible: root.faultDraft !== null
                            Layout.fillWidth: true
                            tone: root.faultDraft && root.faultDraft.needsClarification === true ? "warn" : "info"
                            text: {
                                var d = root.faultDraft;
                                if (!d) return "";
                                var parts = [];
                                if (d.needsClarification) {
                                    if ((d.ambiguous || []).length) {
                                        parts.push("请进一步确认：" + d.ambiguous.map(function(a) { return a.question || ""; }).join("；"));
                                    } else {
                                        parts.push("描述还不够具体，请在下方直接点选对应的左右侧关节。");
                                    }
                                }
                                var resolved = d.mergedDisabledJointIds || d.resolvedJointIds || [];
                                if (resolved.length) {
                                    parts.push("已识别故障关节：" + root.jointList(resolved));
                                } else if (!d.needsClarification) {
                                    parts.push("未识别出故障关节，按 22 轴正常处理。");
                                }
                                if ((d.excluded || []).length) parts.push("已排除正常部位：" + d.excluded.join("；"));
                                if ((d.unmatched || []).length) parts.push("未识别词句：" + d.unmatched.join("、"));
                                return parts.join("\n");
                            }
                        }

                        Flow {
                            Layout.fillWidth: true
                            visible: root.candidateIds().length > 0
                            spacing: 8
                            Repeater {
                                model: root.candidateIds()
                                delegate: Btn {
                                    required property var modelData
                                    small: true
                                    kind: "secondary"
                                    enabled: !root.isBusy && !root.isFaultBusy
                                    text: "+ J" + modelData + " " + OverviewData.jointShort(modelData)
                                    onClicked: app.motion_add_joint(modelData)
                                }
                            }
                        }

                        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

                        Text {
                            Layout.fillWidth: true
                            text: "直接点选故障关节（点亮为已隔离）"
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: Font.DemiBold
                        }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 10
                            Repeater {
                                model: OverviewData.GROUPS
                                delegate: ColumnLayout {
                                    required property var modelData
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Text {
                                        Layout.fillWidth: true
                                        text: modelData.title
                                        color: pal.muted
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Flow {
                                        Layout.fillWidth: true
                                        spacing: 6
                                        Repeater {
                                            model: modelData.ids
                                            delegate: Rectangle {
                                                id: jointChip
                                                required property var modelData
                                                readonly property int jid: Number(modelData)
                                                readonly property bool active: root.hasJoint(jid)
                                                width: chipRow.implicitWidth + 20
                                                height: 32
                                                radius: 6
                                                color: active ? Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.14) : pal.panelAlt
                                                border.width: 1
                                                border.color: active ? pal.red : pal.line
                                                opacity: root.isBusy ? 0.55 : 1.0
                                                Row {
                                                    id: chipRow
                                                    anchors.centerIn: parent
                                                    spacing: 5
                                                    Rectangle {
                                                        width: 7; height: 7; radius: 4
                                                        color: jointChip.active ? pal.red : pal.blue
                                                        anchors.verticalCenter: parent.verticalCenter
                                                    }
                                                    Text {
                                                        text: "J" + jointChip.jid
                                                        color: jointChip.active ? pal.red : pal.text
                                                        font.pixelSize: 13
                                                        font.family: "Consolas"
                                                        font.weight: Font.DemiBold
                                                        anchors.verticalCenter: parent.verticalCenter
                                                    }
                                                    Text {
                                                        text: OverviewData.jointShort(jointChip.jid)
                                                        color: jointChip.active ? pal.text : pal.muted
                                                        font.pixelSize: 12
                                                        anchors.verticalCenter: parent.verticalCenter
                                                    }
                                                }
                                                MouseArea {
                                                    anchors.fill: parent
                                                    enabled: !root.isBusy && !root.isFaultBusy
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: app.motion_toggle_joint(jointChip.jid)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Text {
                                text: "测试条件"
                                color: pal.text
                                font.pixelSize: 14
                                font.weight: Font.DemiBold
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 8
                                Repeater {
                                    model: root.supportOptions
                                    delegate: Btn {
                                        required property var modelData
                                        small: true
                                        enabled: !root.isBusy && !root.isFaultBusy
                                        kind: (root.m.supportMode || "ground_then_suspended") === modelData.key ? "primary" : "secondary"
                                        text: modelData.label
                                        onClicked: app.motion_apply_support_mode(modelData.key)
                                    }
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                text: root.supportModeDesc(root.m.supportMode || "ground_then_suspended")
                                color: pal.muted
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 14
                            CheckLine {
                                Layout.preferredWidth: 140
                                width: 140
                                enabled: !root.isBusy && !root.isFaultBusy
                                title: "包含头部"
                                checked: root.m.includeHead !== false
                                onToggled: function(v) { app.set_motion_ui("includeHead", v); }
                            }
                            CheckLine {
                                Layout.preferredWidth: 140
                                width: 140
                                enabled: !root.isBusy && !root.isFaultBusy
                                title: "包含双臂"
                                checked: root.m.includeArms !== false
                                onToggled: function(v) { app.set_motion_ui("includeArms", v); }
                            }
                            CheckLine {
                                Layout.preferredWidth: 140
                                width: 140
                                enabled: !root.isBusy && !root.isFaultBusy
                                title: "包含腿部"
                                checked: root.m.includeLegs !== false
                                onToggled: function(v) { app.set_motion_ui("includeLegs", v); }
                            }
                            CheckLine {
                                visible: root.robotConnected
                                Layout.preferredWidth: 185
                                width: 185
                                enabled: !root.isBusy && !root.isFaultBusy
                                title: "同时记入设备台账"
                                checked: root.m.saveToFleet === true
                                onToggled: function(v) { app.set_motion_ui("saveToFleet", v); }
                            }
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 10
                            Btn {
                                text: root.m.confirming === true ? "正在生成…" : (root.selectedJoints.length > 0 ? "应用隔离并推荐动作" : "推荐测试动作")
                                kind: "primary"
                                enabled: !root.isBusy && !root.isFaultBusy
                                onClicked: app.motion_confirm_faults()
                            }
                            Btn {
                                visible: root.selectedJoints.length > 0 || root.plan !== null || root.confirmation !== null || root.faultDraft !== null
                                text: "清除本次隔离"
                                kind: "ghost"
                                enabled: !root.isBusy && !root.isFaultBusy
                                onClicked: app.motion_clear_confirmation()
                            }
                        }

                        Text {
                            visible: (root.m.planError || "").length > 0
                            Layout.fillWidth: true
                            text: root.m.planError || ""
                            color: pal.red
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                    }

                    // ---------- ② 选择动作 ----------
                    MotionSection {
                        id: caseSection
                        objectName: "motionCaseSection"
                        title: "② 选择动作"
                        subtitle: "点击任一动作立即在左侧 3D 预演"
                        symbol: "list.bullet"
                        expanded: true
                        badge: root.filteredCases().length + " 项"
                        badgeTone: "muted"

                        Rectangle {
                            visible: root.isLegacyRegistry()
                            Layout.fillWidth: true
                            implicitHeight: legacyRow.implicitHeight + 16
                            radius: 8
                            color: Qt.rgba(pal.warn.r, pal.warn.g, pal.warn.b, 0.12)
                            border.width: 1
                            border.color: pal.warn
                            RowLayout {
                                id: legacyRow
                                anchors.fill: parent
                                anchors.margins: 8
                                spacing: 10
                                Text {
                                    Layout.fillWidth: true
                                    text: "当前本地服务仍是旧版目录，请重启本地服务加载最新分组。"
                                    color: pal.text
                                    font.pixelSize: 13
                                    wrapMode: Text.Wrap
                                }
                                Btn {
                                    text: root.st.serverLaunching === true ? "重启中…" : "重启本地服务"
                                    kind: "primary"
                                    small: true
                                    enabled: root.st.serverLaunching !== true
                                    onClicked: app.restart_local_server()
                                }
                            }
                        }

                        // 已生成推荐测试队列时，置顶优先展示
                        Rectangle {
                            visible: root.plan !== null && ((root.plan.steps || []).length > 0 || root.blockedPlanText().length > 0)
                            Layout.fillWidth: true
                            implicitHeight: planBoxCol.implicitHeight + 24
                            radius: 8
                            color: pal.panelAlt
                            border.width: 1
                            border.color: pal.lineStrong
                            ColumnLayout {
                                id: planBoxCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 12
                                spacing: 8
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8
                                    Text {
                                        Layout.fillWidth: true
                                        text: root.plan
                                            ? ("推荐测试顺序（共 " + (root.plan.steps || []).length + " 步 · 约 " + root.planTotalSec().toFixed(0) + " 秒 · " + root.supportModeLabel(root.plan.supportMode || root.m.supportMode) + "）")
                                            : ""
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Pill {
                                        visible: root.plan && (root.plan.disabledJointIds || []).length > 0
                                        text: "已避开 " + root.jointCodeList(root.plan ? root.plan.disabledJointIds : [])
                                        tone: "warn"
                                    }
                                }
                                Callout {
                                    visible: root.blockedPlanText().length > 0
                                    Layout.fillWidth: true
                                    tone: "warn"
                                    text: root.blockedPlanText()
                                }
                                Repeater {
                                    model: root.plan ? (root.plan.steps || []) : []
                                    delegate: Rectangle {
                                        id: planStepCard
                                        required property var modelData
                                        readonly property bool active: root.m.selectedCaseId === modelData.testId
                                        Layout.fillWidth: true
                                        implicitHeight: stepRow.implicitHeight + 16
                                        radius: 7
                                        color: active ? pal.panel : Qt.rgba(pal.panel.r, pal.panel.g, pal.panel.b, 0.55)
                                        border.width: 1
                                        border.color: active ? pal.accent : pal.line
                                        RowLayout {
                                            id: stepRow
                                            anchors.left: parent.left
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: 8
                                            spacing: 10
                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                spacing: 4
                                                Flow {
                                                    Layout.fillWidth: true
                                                    spacing: 6
                                                    Text {
                                                        text: (modelData.stepNo || "") + ". " + (modelData.title || OverviewData.caseShortTitle(modelData.testId))
                                                        color: pal.text
                                                        font.pixelSize: 14
                                                        font.weight: Font.DemiBold
                                                    }
                                                    Pill { visible: modelData.degraded === true; text: "降级替代"; tone: "blue" }
                                                    Pill { text: modelData.requiresSuspension === true ? "需悬空" : "平地"; tone: modelData.requiresSuspension === true ? "warn" : "ok" }
                                                }
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: {
                                                        var meta = root.metaFor(modelData.testId);
                                                        var dur = (modelData.durationSec !== undefined && modelData.durationSec !== null) ? modelData.durationSec : meta.durationSec;
                                                        var tested = modelData.testedJointIds || modelData.jointIds || [];
                                                        return "测试关节：" + root.jointCodeList(tested)
                                                            + (dur ? " · 约 " + dur + " 秒" : "")
                                                            + (modelData.decisionReason || modelData.reason ? " · " + (modelData.decisionReason || modelData.reason) : "");
                                                    }
                                                    color: pal.muted
                                                    font.pixelSize: 13
                                                    wrapMode: Text.Wrap
                                                }
                                            }
                                            Btn {
                                                text: planStepCard.active ? "已选" : "选择"
                                                kind: planStepCard.active ? "primary" : "secondary"
                                                small: true
                                                enabled: !root.isBusy
                                                onClicked: root.selectCase(modelData.testId, modelData.recommendedParams)
                                            }
                                        }
                                        MouseArea {
                                            anchors.fill: parent
                                            enabled: !root.isBusy
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.selectCase(modelData.testId, modelData.recommendedParams)
                                        }
                                    }
                                }
                                Text {
                                    visible: root.plan !== null && (root.plan.manualOrRepair || []).length > 0
                                    Layout.fillWidth: true
                                    text: root.plan ? "检修提示：" + (root.plan.manualOrRepair || []).slice(0, 4).map(function(x) { return (x.jointId ? "J" + x.jointId + " " : "") + (x.reason || x.title || ""); }).join("；") : ""
                                    color: pal.muted
                                    font.pixelSize: 13
                                    wrapMode: Text.Wrap
                                }
                            }
                        }

                        // 分类浏览标签
                        Flow {
                            Layout.fillWidth: true
                            spacing: 6
                            Repeater {
                                model: root.catalogGroups()
                                delegate: Btn {
                                    required property var modelData
                                    small: true
                                    kind: root.caseCategory === modelData.key ? "primary" : "ghost"
                                    text: modelData.label + " (" + modelData.count + ")"
                                    onClicked: root.caseCategory = modelData.key
                                }
                            }
                        }

                        Text {
                            visible: !root.isLegacyRegistry() && root.caseCategory === "primary"
                            Layout.fillWidth: true
                            text: "日常整机检查跑前 4 项即可；第 5 项与平地双腿二选一。"
                            color: pal.muted
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }

                        ScrollView {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 310
                            clip: true
                            contentWidth: availableWidth
                            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                            Component.onCompleted: {
                                if (contentItem && contentItem.boundsBehavior !== undefined) {
                                    contentItem.boundsBehavior = Flickable.StopAtBounds
                                    contentItem.boundsMovement = Flickable.StopAtBounds
                                }
                            }
                            Column {
                                width: parent.width
                                spacing: 6
                                Repeater {
                                    model: root.filteredCases()
                                    delegate: Rectangle {
                                        id: caseRow
                                        required property var modelData
                                        readonly property bool active: root.m.selectedCaseId === modelData.testId
                                        width: parent.width
                                        implicitHeight: caseInner.implicitHeight + 16
                                        radius: 8
                                        color: active ? pal.panelAlt : (caseHover.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.55) : "transparent")
                                        border.width: 1
                                        border.color: active ? pal.accent : pal.line
                                        opacity: root.isBusy ? 0.65 : 1.0
                                        RowLayout {
                                            id: caseInner
                                            anchors.left: parent.left
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: 8
                                            spacing: 12
                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                spacing: 4
                                                Flow {
                                                    Layout.fillWidth: true
                                                    spacing: 6
                                                    Text {
                                                        text: modelData.title || OverviewData.caseShortTitle(modelData.testId)
                                                        color: pal.text
                                                        font.pixelSize: 14
                                                        font.weight: Font.DemiBold
                                                    }
                                                    Pill {
                                                        text: modelData.requiresSuspension === true ? "需悬空" : "平地"
                                                        tone: modelData.requiresSuspension === true ? "warn" : "ok"
                                                    }
                                                    Pill {
                                                        visible: modelData.isSuspendedSpecial === true
                                                        text: "二选一"
                                                        tone: "muted"
                                                    }
                                                    Text {
                                                        text: modelData.testId || ""
                                                        color: pal.faint
                                                        font.pixelSize: 12
                                                        font.family: "Consolas"
                                                        height: 22
                                                        verticalAlignment: Text.AlignVCenter
                                                    }
                                                }
                                                Text {
                                                    visible: !!(modelData.note && String(modelData.note).length > 0)
                                                    Layout.fillWidth: true
                                                    text: modelData.note || ""
                                                    color: pal.muted
                                                    font.pixelSize: 13
                                                    wrapMode: Text.Wrap
                                                }
                                                Text {
                                                    visible: !!(modelData.usageHint && String(modelData.usageHint).length > 0)
                                                    Layout.fillWidth: true
                                                    text: modelData.usageHint || ""
                                                    color: pal.warn
                                                    font.pixelSize: 12
                                                    wrapMode: Text.Wrap
                                                }
                                            }
                                            Btn {
                                                text: caseRow.active ? "已选" : "选择"
                                                kind: caseRow.active ? "primary" : "secondary"
                                                small: true
                                                enabled: !root.isBusy
                                                onClicked: root.selectCase(modelData.testId)
                                            }
                                        }
                                        MouseArea {
                                            id: caseHover
                                            anchors.fill: parent
                                            enabled: !root.isBusy
                                            hoverEnabled: true
                                            acceptedButtons: Qt.LeftButton
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.selectCase(modelData.testId)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // ---------- ③ 运行测试（常驻展开） ----------
                    Rectangle {
                        id: runCard
                        Layout.fillWidth: true
                        implicitHeight: runCol.implicitHeight + 32
                        radius: 10
                        color: pal.panel
                        border.width: 1
                        border.color: root.isRemoteMode ? pal.lineStrong : pal.line

                        ColumnLayout {
                            id: runCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 16
                            spacing: 12

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                Icon { name: "play.circle"; color: pal.muted; size: 15 }
                                Text {
                                    Layout.fillWidth: true
                                    text: "③ 运行测试"
                                    color: pal.text
                                    font.pixelSize: 16
                                    font.weight: Font.DemiBold
                                }
                                Pill {
                                    text: root.currentNeedsSuspension() ? "需全程悬空" : "平地动作"
                                    tone: root.currentNeedsSuspension() ? "warn" : "ok"
                                }
                            }

                            // 当前动作摘要
                            Rectangle {
                                Layout.fillWidth: true
                                implicitHeight: summaryCol.implicitHeight + 18
                                radius: 8
                                color: pal.panelAlt
                                border.width: 1
                                border.color: pal.line
                                ColumnLayout {
                                    id: summaryCol
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 10
                                    spacing: 6
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 8
                                        Text {
                                            Layout.fillWidth: true
                                            text: root.selectedTitle() + (root.m.selectedCaseId ? ("（" + root.m.selectedCaseId + "）") : "")
                                            color: pal.text
                                            font.pixelSize: 14
                                            font.weight: Font.DemiBold
                                            wrapMode: Text.Wrap
                                        }
                                        Text {
                                            readonly property var curMeta: root.metaFor(root.m.selectedCaseId)
                                            readonly property real previewDur: (root.m.preview && root.m.preview.durationSec) ? Number(root.m.preview.durationSec) : 0
                                            readonly property real displayDur: previewDur > 0 ? previewDur : Number((curMeta && curMeta.durationSec) || 0)
                                            visible: displayDur > 0
                                            text: displayDur > 0 ? ("约 " + (displayDur >= 10 ? Math.round(displayDur) : displayDur.toFixed(1)) + " 秒") : ""
                                            color: pal.muted
                                            font.pixelSize: 13
                                            font.family: "Consolas"
                                        }
                                    }
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 8
                                        Text {
                                            Layout.fillWidth: true
                                            text: root.paramSummaryText()
                                            color: root.m.paramAutoClamped === true ? pal.warn : pal.muted
                                            font.pixelSize: 13
                                            wrapMode: Text.Wrap
                                        }
                                        Btn {
                                            objectName: "motionToggleParamsBtn"
                                            text: root.showAdvancedParams ? "收起参数" : "调整幅度与速度"
                                            iconName: root.showAdvancedParams ? "chevron.down" : "chevron.right"
                                            kind: "ghost"
                                            small: true
                                            onClicked: root.showAdvancedParams = !root.showAdvancedParams
                                        }
                                    }
                                }
                            }

                            // 折叠的高级参数区（默认收起）
                            Rectangle {
                                visible: root.showAdvancedParams && root.casePreview !== null
                                Layout.fillWidth: true
                                implicitHeight: advParamCol.implicitHeight + 20
                                radius: 8
                                color: pal.panelAlt
                                border.width: 1
                                border.color: pal.line
                                ColumnLayout {
                                    id: advParamCol
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 10
                                    spacing: 10
                                    Flow {
                                        Layout.fillWidth: true
                                        spacing: 14
                                        ColumnLayout {
                                            visible: root.paramUsesScale()
                                            spacing: 4
                                            Text {
                                                text: "幅度倍率（0.25 – 1）"
                                                color: pal.text
                                                font.pixelSize: 13
                                                font.weight: Font.DemiBold
                                            }
                                            InputField {
                                                Layout.preferredWidth: 210
                                                width: 210
                                                fontSize: 14
                                                enabled: !root.isBusy
                                                placeholder: "留空默认 1，如 0.5"
                                                mono: true
                                                text: (root.m.params && root.m.params.scale) || ""
                                                onEdited: function(t) { app.set_motion_ui("paramScale", t); }
                                            }
                                        }
                                        ColumnLayout {
                                            visible: !root.paramUsesScale()
                                            spacing: 4
                                            Text {
                                                text: "运动幅度（°）"
                                                color: pal.text
                                                font.pixelSize: 13
                                                font.weight: Font.DemiBold
                                            }
                                            InputField {
                                                Layout.preferredWidth: 210
                                                width: 210
                                                fontSize: 14
                                                enabled: !root.isBusy
                                                placeholder: "例如 10"
                                                mono: true
                                                text: (root.m.params && root.m.params.amplitudeDeg) || ""
                                                onEdited: function(t) { app.set_motion_ui("paramAmplitude", t); }
                                            }
                                        }
                                        ColumnLayout {
                                            spacing: 4
                                            Text {
                                                text: "运动速度（°/s）"
                                                color: pal.text
                                                font.pixelSize: 13
                                                font.weight: Font.DemiBold
                                            }
                                            InputField {
                                                Layout.preferredWidth: 210
                                                width: 210
                                                fontSize: 14
                                                enabled: !root.isBusy
                                                placeholder: "例如 15"
                                                mono: true
                                                text: (root.m.params && root.m.params.speedDegPerSec) || ""
                                                onEdited: function(t) { app.set_motion_ui("paramSpeed", t); }
                                            }
                                        }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: root.paramHelpText() + " · 修改后自动刷新左侧 3D 预演"
                                        color: pal.muted
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                    Flow {
                                        Layout.fillWidth: true
                                        spacing: 8
                                        Btn {
                                            text: "调整至允许范围"
                                            kind: "secondary"
                                            small: true
                                            enabled: !root.isBusy
                                            onClicked: app.motion_fill_safe_params()
                                        }
                                        Btn {
                                            text: "恢复默认参数"
                                            kind: "ghost"
                                            small: true
                                            enabled: !root.isBusy
                                            onClicked: app.motion_clear_params()
                                        }
                                    }
                                }
                            }

                            // 409 关节冲突替代动作推荐卡片
                            ColumnLayout {
                                visible: root.prepareAlternatives.length > 0
                                Layout.fillWidth: true
                                spacing: 8
                                Text {
                                    Layout.fillWidth: true
                                    text: "当前动作与已隔离关节冲突，可直接切换为以下安全替代动作："
                                    color: pal.warn
                                    font.pixelSize: 14
                                    font.weight: Font.DemiBold
                                    wrapMode: Text.Wrap
                                }
                                Repeater {
                                    model: root.prepareAlternatives
                                    delegate: Rectangle {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        implicitHeight: altRow.implicitHeight + 16
                                        radius: 8
                                        color: pal.panelAlt
                                        border.width: 1
                                        border.color: pal.lineStrong
                                        RowLayout {
                                            id: altRow
                                            anchors.left: parent.left
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: 8
                                            spacing: 10
                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                spacing: 3
                                                Flow {
                                                    Layout.fillWidth: true
                                                    spacing: 6
                                                    Text {
                                                        text: modelData.title || modelData.testId || ""
                                                        color: pal.text
                                                        font.pixelSize: 14
                                                        font.weight: Font.DemiBold
                                                    }
                                                    Pill {
                                                        text: modelData.requiresSuspension === true ? "需悬空" : "平地"
                                                        tone: modelData.requiresSuspension === true ? "warn" : "ok"
                                                    }
                                                }
                                                Text {
                                                    visible: (modelData.reason || "").length > 0
                                                    Layout.fillWidth: true
                                                    text: modelData.reason || ""
                                                    color: pal.muted
                                                    font.pixelSize: 13
                                                    wrapMode: Text.Wrap
                                                }
                                            }
                                            Btn {
                                                text: "使用这个动作"
                                                kind: "primary"
                                                small: true
                                                enabled: !root.isBusy
                                                onClicked: {
                                                    var altMeta = root.caseById(modelData.testId);
                                                    if (altMeta && altMeta.catalogGroup && altMeta.catalogGroup !== "planner_only") {
                                                        root.caseCategory = altMeta.catalogGroup;
                                                    }
                                                    app.motion_switch_alternative(modelData.testId, modelData.recommendedParams || ({}));
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            // 实机确认：仅 1 处清晰勾选确认，无手输停机框
                            Rectangle {
                                visible: root.isRemoteMode
                                Layout.fillWidth: true
                                implicitHeight: confirmCol.implicitHeight + 22
                                radius: 8
                                color: Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.08)
                                border.width: 1
                                border.color: Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.45)
                                ColumnLayout {
                                    id: confirmCol
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 11
                                    spacing: 8
                                    CheckLine {
                                        objectName: "motionRunConfirmCheck"
                                        Layout.fillWidth: true
                                        enabled: !root.isBusy
                                        title: root.currentNeedsSuspension()
                                            ? "已核对左侧预演，确认吊挂承重可靠、腿部与线缆净空、现场有人监护且急停就绪"
                                            : "已核对左侧预演，确认现场净空、有人监护且急停就绪"
                                        checked: root.m.runConfirmed === true
                                        onToggled: function(v) { app.set_motion_ui("runConfirmed", v); }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: "紧急停止方式：按下硬件急停、断开机器人电源，或点击下方「停止运动」。"
                                        color: pal.muted
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }

                            Text {
                                visible: (root.m.prepareError || "").length > 0
                                Layout.fillWidth: true
                                text: root.m.prepareError || ""
                                color: pal.red
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                            Text {
                                visible: (root.m.executeError || "").length > 0
                                Layout.fillWidth: true
                                text: root.m.executeError || ""
                                color: pal.red
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }

                            // 主操作按钮行：运行、停止、安全复位紧邻排布
                            Flow {
                                Layout.fillWidth: true
                                spacing: 10
                                Btn {
                                    objectName: "motionRunBtn"
                                    text: root.runButtonText()
                                    kind: root.runButtonKind()
                                    iconName: "play"
                                    enabled: root.canRunNow()
                                    onClicked: app.motion_run()
                                }
                                Btn {
                                    objectName: "motionCancelBtn"
                                    text: root.m.canceling === true ? "正在停止…" : "停止运动"
                                    kind: "danger"
                                    iconName: "stop.circle"
                                    enabled: root.canStopNow
                                    onClicked: app.motion_cancel()
                                }
                                Btn {
                                    objectName: "motionSafeResetBtn"
                                    visible: root.isRemoteMode
                                    text: root.isResetting ? "正在安全复位…" : (root.showResetPanel ? "收起安全复位" : (root.m.needsReset === true ? "安全复位（待复位）" : "安全复位"))
                                    kind: (root.m.needsReset === true && !root.isBusy) ? "blue" : "secondary"
                                    iconName: "arrow.counterclockwise"
                                    enabled: root.robotConnected && !root.isBusy && !root.isFaultBusy
                                    onClicked: {
                                        if (root.showResetPanel) {
                                            app.set_motion_ui("resetPanelOpen", false);
                                        } else {
                                            app.motion_open_reset_panel();
                                        }
                                    }
                                }
                            }

                            // 运行或复位中的实时状态提示（紧邻运行/停止按钮）
                            Rectangle {
                                visible: root.m.executing === true || root.isResetting
                                Layout.fillWidth: true
                                implicitHeight: activeRunRow.implicitHeight + 18
                                radius: 8
                                color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.08)
                                border.width: 1
                                border.color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.45)
                                RowLayout {
                                    id: activeRunRow
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 9
                                    spacing: 10
                                    Spinner { size: 13; color: pal.red }
                                    Text {
                                        Layout.fillWidth: true
                                        text: {
                                            var tail = root.m.cancelState === "cancel_requested"
                                                ? " · 已发送停止指令，正在原地停稳…"
                                                : " · 点击上方「停止运动」可立即原地停稳";
                                            if (root.isResetting) {
                                                return "正在限速安全复位至初始姿态" + tail;
                                            }
                                            var title = root.m.executingTestId
                                                ? (OverviewData.caseShortTitle(root.m.executingTestId) + "（" + root.m.executingTestId + "）")
                                                : "当前动作";
                                            return "正在执行：" + title + tail;
                                        }
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }

                            Text {
                                visible: !root.isBusy && !root.canRunNow()
                                Layout.fillWidth: true
                                text: {
                                    if (root.isFaultBusy) return "正在更新故障隔离状态，请稍候…";
                                    if (!root.m.selectedCaseId) return "请先在上方选择一个动作";
                                    if (root.m.caseLoading === true || root.m.paramsLoading === true) return "正在更新左侧 3D 预演，请稍候…";
                                    if (root.m.previewStale === true) return "参数有误或预演更新失败，请修正或恢复默认参数";
                                    if (root.isRemoteMode && root.st.connectBusy === true) return "正在连接或切换机器人，请稍候…";
                                    if (root.isRemoteMode && !root.robotConnected) return "请先连接机器人后再运行实机测试";
                                    if (root.isRemoteMode && !root.hasValidCasePreview()) return "正在加载左侧 3D 预演，请稍候…";
                                    if (root.isRemoteMode && root.m.runConfirmed !== true) return "请先勾选上方安全确认";
                                    return "";
                                }
                                color: pal.muted
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }

                            // 停后安全复位确认卡片（仅 1 次清晰勾选，停稳确认安全后再限速平滑回位）
                            Rectangle {
                                objectName: "motionResetPanel"
                                visible: root.showResetPanel
                                Layout.fillWidth: true
                                implicitHeight: resetCol.implicitHeight + 22
                                radius: 8
                                color: Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.08)
                                border.width: 1
                                border.color: Qt.rgba(pal.blue.r, pal.blue.g, pal.blue.b, 0.45)
                                ColumnLayout {
                                    id: resetCol
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 11
                                    spacing: 8
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 8
                                        Text {
                                            text: root.m.needsReset === true ? "停后安全复位" : "安全复位至初始姿态"
                                            color: pal.text
                                            font.pixelSize: 14
                                            font.weight: Font.DemiBold
                                        }
                                        Pill {
                                            visible: root.m.needsReset === true
                                            text: "待确认安全"
                                            tone: "warn"
                                        }
                                        Item { Layout.fillWidth: true }
                                        Btn {
                                            objectName: "motionResetCollapseBtn"
                                            text: "收起"
                                            kind: "ghost"
                                            small: true
                                            onClicked: app.set_motion_ui("resetPanelOpen", false)
                                        }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        readonly property var lastRemoteRes: (root.displayRecord && root.displayRecord.mode === "remote")
                                            ? (root.displayRecord.result || null) : null
                                        readonly property var latestSafetyRes: (root.m.resetResult !== null && root.m.resetResult !== undefined)
                                            ? root.m.resetResult : lastRemoteRes
                                        readonly property bool hasResetResidual: !!(root.m.resetResult && root.m.resetResult.stoppedSafely === true
                                            && root.m.resetResult.cancelled !== true && root.m.resetResult.resetReached === false)
                                        readonly property bool stopUnconfirmed: root.m.cancelState === "stop_unconfirmed_check_on_site"
                                            || (latestSafetyRes !== null && latestSafetyRes.cancelState === "stop_unconfirmed_check_on_site")
                                            || (latestSafetyRes !== null && latestSafetyRes.controlReleased === null && latestSafetyRes.isPersistedSummary !== true)
                                        readonly property bool controlNotReleased: latestSafetyRes !== null && latestSafetyRes.controlReleased === false
                                        text: {
                                            var off = root.m.lastPostOffsetDeg;
                                            var offTxt = (off !== null && off !== undefined)
                                                ? ("（当前最大偏离初始姿态约 " + Number(off).toFixed(1) + "°）")
                                                : "";
                                            if (hasResetResidual) {
                                                return "上次复位已结束，但关节仍有残余偏差" + offTxt + "。请现场核对是否有机械阻滞，确认安全后再勾选执行再次复位（已隔离关节不动作）。";
                                            }
                                            if (root.m.needsReset === true) {
                                                if (stopUnconfirmed) {
                                                    return "停止状态未确认" + offTxt + "。请立即在现场核对机器人已完全停稳且安全，再勾选下方确认按标准速度 0.75 倍平滑复位（已隔离关节不动作）。";
                                                }
                                                if (controlNotReleased) {
                                                    return "执行器已停止，但控制权尚未释放" + offTxt + "。请先在现场核对并按急停预案处置，确认安全后再勾选下方按标准速度 0.75 倍平滑复位（已隔离关节不动作）。";
                                                }
                                                return "运动已停止，机器人保持当前姿态" + offTxt + "。请先在现场检查确认安全，再勾选下方确认按标准速度 0.75 倍平滑复位（已隔离关节不动作）。";
                                            }
                                            return "从当前实测角度按标准速度 0.75 倍平滑回到标准初始姿态（已隔离关节与已在初姿的关节不动作）；复位过程中可随时点击「停止运动」。";
                                        }
                                        color: hasResetResidual ? pal.warn : ((root.m.needsReset === true && (stopUnconfirmed || controlNotReleased)) ? pal.red : pal.muted)
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                    Text {
                                        visible: root.unclarifiedResetSkipIds().length > 0
                                        Layout.fillWidth: true
                                        text: "未确认故障草稿涉及的候选关节（" + root.jointCodeList(root.unclarifiedResetSkipIds()) + "）本次复位将自动跳过。"
                                        color: pal.warn
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                    CheckLine {
                                        objectName: "motionResetConfirmCheck"
                                        Layout.fillWidth: true
                                        enabled: root.robotConnected && !root.isBusy
                                        title: "确认机器人已停稳、周围净空且支撑/吊挂稳固，允许限速安全复位至初始姿态"
                                        checked: root.m.resetConfirmed === true
                                        onToggled: function(v) { app.set_motion_ui("resetConfirmed", v); }
                                    }
                                    Text {
                                        visible: (root.m.resetError || "").length > 0
                                        Layout.fillWidth: true
                                        text: root.m.resetError || ""
                                        color: pal.red
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 10
                                        Btn {
                                            objectName: "motionResetConfirmBtn"
                                            text: "确认安全并复位"
                                            kind: "blue"
                                            iconName: "arrow.counterclockwise"
                                            enabled: root.canResetNow()
                                            onClicked: app.motion_reset()
                                        }
                                        Text {
                                            visible: !root.canResetNow()
                                            Layout.fillWidth: true
                                            text: root.st.connectBusy === true ? "正在连接或切换机器人" : (!root.robotConnected ? "请先连接机器人" : "请先勾选上方现场安全确认")
                                            color: pal.muted
                                            font.pixelSize: 13
                                            wrapMode: Text.Wrap
                                        }
                                    }
                                }
                            }

                            Text {
                                visible: root.isRemoteMode && !root.isResetting && root.m.needsReset !== true
                                    && root.m.resetResult !== null && root.m.resetResult !== undefined
                                    && root.m.resetResult.stoppedSafely === true
                                    && root.m.resetResult.cancelled !== true
                                    && root.m.resetResult.resetReached !== false
                                Layout.fillWidth: true
                                text: {
                                    var rr = root.m.resetResult;
                                    if (!rr) return "";
                                    var skipIds = rr.skippedCandidateJointIds || [];
                                    var skipTxt = skipIds.length > 0 ? ("；已自动跳过未确认草稿候选轴 " + root.jointCodeList(skipIds)) : "";
                                    if (rr.alreadyAtInit === true) return "✓ 机器人已在标准初始姿态，无需回位" + skipTxt + "。";
                                    var cnt = (rr.movedJointIds || []).length;
                                    var off = rr.maxInitOffsetDeg;
                                    var tail = (off !== null && off !== undefined) ? ("，最大残留偏差 " + Number(off).toFixed(1) + "°") : "";
                                    return "✓ 已安全复位至初始姿态（回位 " + cnt + " 个关节" + tail + skipTxt + "）。";
                                }
                                color: pal.ok
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                        }
                    }

                    // ---------- ④ 测试结果与现场观察 ----------
                    MotionSection {
                        id: resultSection
                        visible: root.displayRecord !== null || root.historyTotal > 0
                        title: "④ 测试结果"
                        symbol: "eye"
                        expanded: root.displayRecord !== null
                        badge: root.displayRecord !== null
                            ? root.verdictLabel(root.displayRecord.evaluation && root.displayRecord.evaluation.verdict)
                            : (root.historyTotal + " 条历史")
                        badgeTone: "blue"

                        ColumnLayout {
                            visible: root.displayRecord !== null
                            Layout.fillWidth: true
                            spacing: 10

                            Callout {
                                visible: {
                                    if (root.displayRecord === null || !root.displayRecord.result) return false;
                                    var errs = root.displayRecord.result.errors || [];
                                    if (!errs.length) return false;
                                    var verdict = (root.displayRecord.evaluation && root.displayRecord.evaluation.verdict) || root.displayRecord.verdict || "";
                                    if (verdict === "cancelled") {
                                        for (var ei = 0; ei < errs.length; ei++) {
                                            if (String(errs[ei] || "") !== "CANCELLED") return true;
                                        }
                                        return false;
                                    }
                                    return true;
                                }
                                Layout.fillWidth: true
                                tone: "fail"
                                symbol: "exclamationmark.triangle"
                                text: root.displayRecord && root.displayRecord.result
                                    ? ("执行异常：" + (root.displayRecord.result.errors || []).map(function(e) { return root.motionErrorHint(e); }).join("；"))
                                    : ""
                            }

                            Callout {
                                visible: root.hasControlWarning(root.displayRecord)
                                Layout.fillWidth: true
                                tone: root.displayRecord ? root.cancelTone(root.displayRecord.result) : "warn"
                                symbol: "exclamationmark.triangle"
                                text: root.displayRecord && root.displayRecord.result
                                    ? root.cancelStateLabel(root.displayRecord.result)
                                    : ""
                            }

                            Text {
                                Layout.fillWidth: true
                                text: {
                                    var r = root.displayRecord;
                                    if (!r) return "";
                                    var ev = r.evaluation || ({});
                                    var modeLabel = r.mode === "remote" ? "实机运行" : "仿真演练";
                                    var parts = [OverviewData.caseShortTitle(r.testId || "") + "（" + (r.testId || "") + "） · " + modeLabel];
                                    parts.push("判定：" + root.verdictLabel(ev.verdict || r.verdict) + " · 归因：" + root.triageLabel(ev.triage || r.triage));
                                    if ((ev.reasons || []).length) parts.push(ev.reasons.join("；"));
                                    return parts.join("\n");
                                }
                                color: pal.text
                                font.pixelSize: 14
                                lineHeight: 1.35
                                wrapMode: Text.Wrap
                            }

                            ColumnLayout {
                                visible: root.displayRecord !== null && ((root.displayRecord.evaluation && root.displayRecord.evaluation.joints) || []).length > 0
                                Layout.fillWidth: true
                                spacing: 4
                                Repeater {
                                    model: root.displayRecord ? ((root.displayRecord.evaluation && root.displayRecord.evaluation.joints) || []) : []
                                    delegate: Text {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        text: "J" + (modelData.id || "?") + " " + OverviewData.jointShort(modelData.id)
                                            + " · 最大误差 " + (modelData.maxAbsErrorDeg !== null && modelData.maxAbsErrorDeg !== undefined ? Number(modelData.maxAbsErrorDeg).toFixed(2) + "°" : "—")
                                            + " · 端点/保持/回位 " + [modelData.endpointErrorDeg, modelData.holdDriftDeg, modelData.returnErrorDeg].map(function(v) { return v !== null && v !== undefined ? Number(v).toFixed(2) + "°" : "—"; }).join(" / ")
                                            + " · " + (modelData.withinThresholds === true ? "正常" : (modelData.withinThresholds === false ? "超限" : "待确认"))
                                        color: pal.muted
                                        font.pixelSize: 13
                                        font.family: "Consolas"
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }

                            Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

                            Text {
                                Layout.fillWidth: true
                                text: "现场肉眼观察回填"
                                color: pal.text
                                font.pixelSize: 14
                                font.weight: Font.DemiBold
                            }

                            Flow {
                                Layout.fillWidth: true
                                spacing: 10
                                SelectField {
                                    Layout.preferredWidth: 265
                                    width: 265
                                    options: [{ key: "unknown", label: "实际运动符合预演：未确认" }, { key: "true", label: "实际运动符合预演：是" }, { key: "false", label: "实际运动符合预演：否" }]
                                    currentKey: root.obsValue("physicalMotionMatchesPreview")
                                    onPicked: function(key) { app.set_motion_ui("obs.physicalMotionMatchesPreview", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 245
                                    width: 245
                                    options: [{ key: "unknown", label: "运动方向正确：未确认" }, { key: "true", label: "运动方向正确：是" }, { key: "false", label: "运动方向正确：否" }]
                                    currentKey: root.obsValue("directionCorrect")
                                    onPicked: function(key) { app.set_motion_ui("obs.directionCorrect", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 265
                                    width: 265
                                    options: [{ key: "unknown", label: "可见姿态偏移：未确认" }, { key: "true", label: "可见姿态偏移：是" }, { key: "false", label: "可见姿态偏移：否" }]
                                    currentKey: root.obsValue("visiblePoseOffset")
                                    onPicked: function(key) { app.set_motion_ui("obs.visiblePoseOffset", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 265
                                    width: 265
                                    options: [{ key: "unknown", label: "异响、打滑或抖动：未确认" }, { key: "true", label: "异响、打滑或抖动：是" }, { key: "false", label: "异响、打滑或抖动：否" }]
                                    currentKey: root.obsValue("unusualNoiseOrSlip")
                                    onPicked: function(key) { app.set_motion_ui("obs.unusualNoiseOrSlip", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 265
                                    width: 265
                                    options: [{ key: "unknown", label: "无法保持姿态/下垂：未确认" }, { key: "true", label: "无法保持姿态/下垂：是" }, { key: "false", label: "无法保持姿态/下垂：否" }]
                                    currentKey: root.obsValue("inabilityToHold")
                                    onPicked: function(key) { app.set_motion_ui("obs.inabilityToHold", key === "unknown" ? "" : key); }
                                }
                            }

                            TextAreaField {
                                Layout.fillWidth: true
                                minHeight: 54
                                fontSize: 14
                                text: (root.displayObs && root.displayObs.notes) || ""
                                placeholder: "补充说明（可选）"
                                onEdited: function(t) { app.set_motion_ui("obs.notes", t); }
                            }

                            Flow {
                                Layout.fillWidth: true
                                spacing: 10
                                Btn {
                                    objectName: "motionQuickNormalObsBtn"
                                    text: (root.m.observing === true && root.m.observingAction === "quick") ? "提交中…" : "一键确认正常"
                                    kind: "primary"
                                    enabled: root.m.observing !== true
                                    onClicked: app.motion_confirm_observation_normal()
                                }
                                Btn {
                                    objectName: "motionSubmitObsBtn"
                                    text: (root.m.observing === true && root.m.observingAction !== "quick") ? "提交中…" : "提交观察并更新评估"
                                    kind: "secondary"
                                    enabled: root.m.observing !== true
                                    onClicked: app.motion_submit_observation()
                                }
                            }

                            Text {
                                visible: (root.m.observeError || "").length > 0
                                Layout.fillWidth: true
                                text: root.m.observeError || ""
                                color: pal.red
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                        }

                        // 正式会话历史记录（默认折叠）
                        Rectangle {
                            visible: root.displayRecord !== null && root.historyTotal > 0
                            Layout.fillWidth: true
                            implicitHeight: 1
                            color: pal.line
                        }
                        ColumnLayout {
                            visible: root.historyTotal > 0
                            Layout.fillWidth: true
                            spacing: 8
                            RowLayout {
                                Layout.fillWidth: true
                                Btn {
                                    text: root.showHistory
                                        ? "收起历史记录（" + root.historyTotal + " 条）"
                                        : "查看历史记录（" + root.historyTotal + " 条）"
                                    iconName: root.showHistory ? "chevron.down" : "chevron.right"
                                    kind: "ghost"
                                    small: true
                                    onClicked: root.showHistory = !root.showHistory
                                }
                                Item { Layout.fillWidth: true }
                            }
                            ColumnLayout {
                                visible: root.showHistory
                                Layout.fillWidth: true
                                spacing: 6
                                Repeater {
                                    model: root.historyRecords
                                    delegate: RowLayout {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        spacing: 10
                                        Text {
                                            text: String(modelData.executionId || "").slice(0, 8)
                                            color: pal.faint
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                        }
                                        Text {
                                            Layout.fillWidth: true
                                            Layout.minimumWidth: 100
                                            elide: Text.ElideRight
                                            text: OverviewData.caseShortTitle(modelData.testId || "") + " · " + (modelData.testId || "")
                                            color: pal.text
                                            font.pixelSize: 13
                                        }
                                        Text {
                                            text: modelData.mode === "remote" ? "实机" : "仿真"
                                            color: pal.muted
                                            font.pixelSize: 13
                                        }
                                        Pill {
                                            text: root.verdictLabel(modelData.evaluation && modelData.evaluation.verdict)
                                            tone: modelData.evaluation && modelData.evaluation.verdict === "pass" ? "ok" : "warn"
                                        }
                                        Btn {
                                            text: "载入"
                                            kind: "ghost"
                                            small: true
                                            onClicked: app.motion_load_execution(modelData.executionId)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Item { Layout.preferredHeight: 10 }
                }
            }
        }
    }
}
