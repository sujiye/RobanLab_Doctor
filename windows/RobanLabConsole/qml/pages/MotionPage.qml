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
    readonly property var approval: m.approval || ({})
    readonly property var record: m.record || null
    readonly property var casePreview: m.casePreview || null
    readonly property var confirmation: m.confirmation || null
    readonly property var prepareAlternatives: m.prepareAlternatives || []
    property bool showSuspension: false
    property bool showParseAdvanced: false
    property string caseCategory: "primary"
    readonly property var suspensionLabels: ({
        "dynamicLoadApproved": "动态载荷已评估批准",
        "anchorInspected": "吊点与吊带已检查可靠",
        "legClearance": "腿部全行程净空确认",
        "cablesClear": "线缆无缠绕拉扯",
        "stableSuspension": "悬吊稳定无晃动",
        "supervisorAndEmergencyStop": "现场监护人与急停就绪",
        "suspendedOnly": "确认全程悬空不触地"
    })
    onPreparedChanged: {
        if (root.prepared && root.needsSuspension()) root.showSuspension = true;
    }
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

    readonly property var supportOptions: [
        { key: "ground_then_suspended", label: "先平地后悬空" },
        { key: "standing", label: "仅平地" },
        { key: "suspended", label: "全程悬空" }
    ]
    readonly property var llmOptions: [
        { key: "auto", label: "自动判断" },
        { key: "always", label: "总是复核" },
        { key: "off", label: "仅本机解析" }
    ]
    readonly property var modeOptions: [
        { key: "simulate", label: "仿真演练" },
        { key: "remote", label: "远端真机（需已连接）" }
    ]
    readonly property var obsOptions: [
        { key: "unknown", label: "未确认" },
        { key: "true", label: "是 / 符合" },
        { key: "false", label: "否 / 不符合" }
    ]

    function jointList(ids, limit) {
        var list = (ids || []).slice(0, limit || 22);
        if (!list.length) return "无";
        return list.map(function(x) { return "J" + x; }).join("、");
    }
    function hasJoint(id) {
        return root.selectedJoints.indexOf(id) >= 0;
    }
    function lifecycleLabel(lc) {
        if (lc === "hardware_approved") return "实机已批准";
        if (lc === "enabled") return "已启用";
        if (lc === "simulation_checked") return "仿真已验证";
        return "草案";
    }
    function lifecycleTone(lc) {
        if (lc === "hardware_approved" || lc === "enabled") return "ok";
        if (lc === "simulation_checked") return "accent";
        return "warn";
    }
    function sourceLabel(src) {
        if (src === "llm") return "DeepSeek 语义复核";
        if (src === "hybrid") return "联合语义复核";
        if (src === "rules") return "本机解析";
        return src || "本机解析";
    }
    function supportModeLabel(sm) {
        if (sm === "standing") return "仅平地";
        if (sm === "suspended") return "全程悬空";
        if (sm === "ground_then_suspended") return "先平地后悬空";
        return sm || "先平地后悬空";
    }
    function faultStatusText() {
        var d = root.faultDraft;
        if (!d) return "";
        var txt = d.needsClarification ? "需人工确认" : "待确认";
        txt += " · 来源：" + root.sourceLabel(d.source);
        if (d.llmUsed) txt += "（已语义复核）";
        return txt;
    }
    function obsValue(key) {
        var o = root.m.observation || {};
        var v = o[key];
        if (v === true) return "true";
        if (v === false) return "false";
        return "unknown";
    }
    function requiredApprovalsObj() {
        var req = root.prepared ? root.prepared.requiredApprovals : null;
        return (req && typeof req === "object" && !Array.isArray(req)) ? req : ({});
    }
    function requiresCommissioning() {
        if (!root.prepared) return false;
        var req = root.requiredApprovalsObj();
        if (req.commissioningRequired === true) return true;
        if (req.commissioningRequired === false) return false;
        var tc = root.prepared.testCase || ({});
        return root.prepared.mode === "remote" && tc.lifecycle !== "approved"
            && tc.lifecycle !== "hardware_approved" && tc.lifecycle !== "enabled"
            && tc.allowCommissioning === true;
    }
    function needsSuspension() {
        if (!root.prepared) return false;
        var req = root.requiredApprovalsObj();
        if (req.suspensionRequired === true) return true;
        if (req.suspensionRequired === false) return false;
        var tc = root.prepared.testCase || ({});
        return tc.requiresSuspension === true;
    }
    function requiredSuspensionKeys() {
        var req = root.requiredApprovalsObj();
        if (req.suspensionKeys && req.suspensionKeys.length > 0) return req.suspensionKeys;
        return (root.prepared && root.prepared.suspensionKeys) ? root.prepared.suspensionKeys : [];
    }
    function readyToExecute() {
        if (!root.prepared) return false;
        var a = root.approval || {};
        var baseFlags = ["confirm", "motionApproved", "previewConfirmed", "operatorPresent", "workspaceClear", "supportConfirmed"];
        for (var i = 0; i < baseFlags.length; i++) {
            if (a[baseFlags[i]] !== true) return false;
        }
        if (root.requiresCommissioning() && a.commissioningApproved !== true) return false;
        if (root.needsSuspension()) {
            var suspKeys = root.requiredSuspensionKeys();
            var suspMap = a.suspension || {};
            if (!suspKeys.length) return false;
            for (var s = 0; s < suspKeys.length; s++) {
                if (suspMap[suspKeys[s]] !== true) return false;
            }
        }
        return String(a.stopPlan || "").trim().length > 0;
    }
    function verdictLabel(v) {
        if (v === "pass") return "通过";
        if (v === "fail") return "异常";
        if (v === "warn") return "注意";
        if (v === "inconclusive") return "待现场观察确认";
        if (v === "aborted") return "已中止";
        return String(v || "待确认");
    }
    function triageLabel(t) {
        if (t === "normal") return "软硬件正常";
        if (t === "software_fault") return "软件或参数问题";
        if (t === "hardware_fault") return "疑似硬件故障";
        if (t === "mixed_or_calibration") return "零位偏移或软硬混合";
        if (t === "insufficient_evidence") return "等待现场观察补全";
        return String(t || "待归因");
    }
    function hasControlWarning(rec) {
        if (!rec || !rec.result) return false;
        var res = rec.result;
        if (res.cancelled || res.cancelState) return true;
        if (rec.mode === "remote" && res.controlReleased !== true) return true;
        return false;
    }
    function cancelStateLabel(res) {
        if (!res) return "";
        var cs = res.cancelState || "";
        var rel = res.controlReleased;
        if (cs === "control_released" && rel === true) return "已安全中止，机器人控制权已释放";
        if (cs === "executor_stopped" && rel === true) return "仿真执行器已安全中止";
        if (rel === false) return "执行器已停止，但机器人控制权尚未释放，请立即现场检查并按停止预案处置";
        if (cs === "cancel_requested") return "已发出取消请求，等待执行器停止并回传控制权状态";
        if (cs === "stop_unconfirmed_check_on_site" || rel === null || rel === undefined) return "运动停止状态未知，请立即现场核对并按停止预案处置";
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
        for (var i = 0; i < root.cases.length; i++) {
            if (root.cases[i].testId === testId) return root.cases[i];
        }
        return null;
    }
    function metaFor(testId) {
        var c = caseById(testId);
        if (c) return c;
        return ({});
    }
    function isLegacyRegistry() {
        return root.reg !== null && root.cases.length > 0
            && !(root.reg.catalogGroups && root.reg.catalogGroups.length > 0);
    }
    function catalogGroups() {
        if (root.reg && root.reg.catalogGroups && root.reg.catalogGroups.length) return root.reg.catalogGroups;
        if (root.cases.length > 0) return [{ key: "all", label: "全部用例", count: root.cases.length }];
        return OverviewData.DEFAULT_CATEGORIES;
    }
    function categoryOf(c) {
        if (c && c.catalogGroup) return c.catalogGroup;
        return "primary";
    }
    function filteredCases() {
        if (root.isLegacyRegistry() || root.caseCategory === "all") return root.cases;
        return root.cases.filter(function(c) { return root.categoryOf(c) === root.caseCategory; });
    }
    function selectCase(testId) {
        if (!testId) return;
        var c = caseById(testId);
        if (c && c.catalogGroup && c.catalogGroup !== "planner_only") {
            root.caseCategory = c.catalogGroup;
        }
        app.motion_select_case(testId);
    }
    function planTotalSec() {
        var steps = (root.plan && root.plan.steps) || [];
        var total = 0;
        for (var i = 0; i < steps.length; i++) {
            var dur = steps[i].durationSec;
            if (dur === undefined || dur === null) {
                var meta = metaFor(steps[i].testId);
                dur = meta.durationSec;
            }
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
    function previewNote() {
        var meta = metaFor(root.m.selectedCaseId);
        return meta.note || "";
    }
    function barsMaxDur() {
        var mx = 45;
        for (var i = 0; i < OverviewData.BARS.length; i++) {
            var meta = metaFor(OverviewData.BARS[i]);
            if (meta.durationSec && Number(meta.durationSec) > mx) mx = Number(meta.durationSec);
        }
        return mx;
    }
    function caseSusp(testId) {
        for (var i = 0; i < root.cases.length; i++) {
            if (root.cases[i].testId === testId) return root.cases[i].requiresSuspension === true;
        }
        return false;
    }

    readonly property var sessionRobots: {
        var a = root.st.activeSession;
        var list = (a && a.robots && a.robots.length) ? a.robots : [];
        if (!list.length && a && a.robot) list = [a.robot];
        return list;
    }
    readonly property var primaryRobot: root.sessionRobots.length ? root.sessionRobots[0] : null
    readonly property bool robotConnected: root.sessionRobots.length > 0
    readonly property string modeKey: root.m.mode || "simulate"
    readonly property int historyTotal: ((root.m.executions || []).length + ((root.m.persistedExecutions || []).length))

    function robotDisplay(r, idx) {
        return (r && r.alias) ? r.alias : ("robot-" + (idx + 1));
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
        return root.modeKey === "remote" && lc !== "approved" && lc !== "hardware_approved"
            && lc !== "enabled" && tc.allowCommissioning === true;
    }
    function paramHelpText() {
        if (!root.casePreview) return "";
        var mx = root.paramMaxSpeed();
        var mxText = mx !== null ? (mx + "°/s") : "—";
        if (root.paramUsesScale()) {
            var t = "范围：缩放 0.25–1（默认 1）· 速度 2–" + mxText + "（默认 " + mxText + "）";
            if (root.paramIsRemoteTrial()) t += " · 实机试运行建议缩放 0.5";
            return t;
        }
        var amp = root.paramDefaultAmp();
        var t2 = "范围：幅度 ≥2°（默认 " + (amp !== null ? amp + "°" : "用例默认值") + "）· 速度 2–" + mxText + "（默认 " + mxText + "）";
        if (root.paramIsRemoteTrial()) {
            t2 += " · 实机试运行上限：幅度 ≤20°、速度 ≤20°/s";
            if (amp !== null && amp > 20) t2 += "（默认幅度 " + amp + "° 超限，请填写或点「填入安全参数」）";
            if (mx !== null && mx > 20) t2 += "（默认速度 " + mx + "°/s 超限，请填写或点「填入安全参数」）";
        }
        return t2;
    }
    function paramScalePlaceholder() {
        return root.paramIsRemoteTrial() ? "实机建议 0.5；留空默认 1" : "0.25 – 1；留空默认 1";
    }
    function paramAmpPlaceholder() {
        var amp = root.paramDefaultAmp();
        if (root.paramIsRemoteTrial() && amp !== null && amp > 20) return "实机需填写 ≤20，如 10";
        return "例如 10；留空默认 " + (amp !== null ? amp + "°" : "用例默认值");
    }
    function paramSpeedPlaceholder() {
        var mx = root.paramMaxSpeed();
        return mx !== null ? ("例如 " + Math.min(10, mx) + "；留空默认 " + mx + "°/s") : "例如 10";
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
        if (c.indexOf("BUSY") === 0) return "BodyHub 忙或未处于 preReady/主控空闲状态";
        if (c.indexOf("DISABLED_JOINT_OFFSET") === 0) return "隔离关节偏转超出容差";
        if (c.indexOf("LIMIT_EXCEEDED") === 0) return "超出限位或速度限制";
        if (c.indexOf("REMOTE_RESULT_UNKNOWN") === 0) return "远端结果未知，请现场核对停止状态";
        return c;
    }
    function chooseMode(key) {
        app.set_motion_ui("mode", key);
        if (key === "remote" && !root.robotConnected) {
            app.open_connect();
        }
    }
    function previewStageHeight() {
        return Math.max(160, Math.min(360, root.height - 520));
    }
    function realSteps() {
        var connected = root.robotConnected;
        var preparedDone = root.prepared !== null || root.m.executing === true || root.record !== null;
        var approvedDone = root.prepared !== null && root.readyToExecute();
        var recordDone = root.record !== null;
        return [
            { no: "1", title: "连接机器人", sub: connected ? ("已连接 " + root.sessionRobots.length + " 台") : "填写当前 IP 并验证 SSH", done: connected, active: !connected },
            { no: "2", title: "选择用例并生成预演", sub: root.prepared !== null ? "预演计划已就绪" : "在下方 ① 选择用例，② 生成预演", done: preparedDone, active: connected && !preparedDone },
            { no: "3", title: "逐项审批并填停机方式", sub: approvedDone ? "审批已齐全" : "勾选全部审批项 + 立即停止方式", done: approvedDone, active: connected && preparedDone && !approvedDone && !recordDone },
            { no: "4", title: "执行并回填观察", sub: recordDone ? "已生成评估记录" : "现场监护下执行", done: recordDone, active: root.m.executing === true }
        ];
    }
    function stepColor(st) {
        if (st && st.done) return pal.ok;
        if (st && st.active) return pal.accent;
        return pal.muted;
    }

    ColumnLayout {
        id: pageCol
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        width: Math.max(0, Math.min(1180, root.width - 36))
        anchors.topMargin: 18
        anchors.bottomMargin: 12
        spacing: 10

        InspectSubNav { Layout.fillWidth: true }

        PageHeader {
            Layout.fillWidth: true
            kicker: "MOTION TEST"
            title: "运动测试"
            Row {
                spacing: 6
                Btn { text: "刷新目录"; kind: "secondary"; small: true; onClicked: app.load_motion() }
            }
        }

        PanelBox {
            visible: root.reg === null
            Layout.fillWidth: true
            spacing: 8
            RowLayout {
                visible: root.m.loading === true
                spacing: 6
                Spinner { size: 10; color: pal.accent }
                Text { text: "正在加载运动测试目录…"; color: pal.muted; font.pixelSize: 14 }
            }
            Text {
                visible: root.m.loading !== true
                Layout.fillWidth: true
                text: root.m.error || "请确认本地服务已启动，然后刷新。"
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
            spacing: 12

            // ================= 左侧：常驻 3D 预演 =================
            PanelBox {
                id: leftPanel
                Layout.preferredWidth: Math.max(340, Math.min(520, pageCol.width * 0.42))
                Layout.maximumWidth: 520
                Layout.fillHeight: true
                padding: 12
                spacing: 0
                ScrollView {
                    id: leftScroll
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    contentWidth: availableWidth
                    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                    ColumnLayout {
                        id: leftCol
                        width: leftScroll.availableWidth
                        spacing: 8
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            SectionTitle { symbol: "activity"; text: "3D 运动预演" }
                            Item { Layout.fillWidth: true }
                            Pill {
                                text: root.modeKey === "remote" ? "实机模式" : "仿真模式"
                                tone: root.modeKey === "remote" ? (root.robotConnected ? "ok" : "warn") : "muted"
                            }
                        }
                        Flow {
                            Layout.fillWidth: true
                            spacing: 5
                            visible: !!(root.m.selectedCaseId || "").length
                            Pill { text: root.selectedTitle(); tone: "accent" }
                        }
                        MotionPreview {
                            Layout.fillWidth: true
                            preview: root.m.preview || null
                            disabledJoints: (root.prepared && root.prepared.disabledJointIds) ? root.prepared.disabledJointIds : root.selectedJoints
                            stageHeight: root.previewStageHeight()
                        }
                    }
                }
            }

            // ================= 右侧：滑动展开的工作流与参考内容 =================
            ScrollView {
                id: rightScroll
                objectName: "motionRightScroll"
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                contentWidth: availableWidth
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

                ColumnLayout {
                    id: rightCol
                    width: rightScroll.availableWidth
                    spacing: 10

                    // ---------- 实机运行（始终可见的入口与步骤指引）----------
                    Rectangle {
                        id: realRobotCard
                        Layout.fillWidth: true
                        implicitHeight: rrCol.implicitHeight + 24
                        radius: 10
                        color: pal.panel
                        border.width: 1
                        border.color: root.modeKey === "remote"
                            ? (root.robotConnected ? pal.ok : pal.amber)
                            : pal.line

                        ColumnLayout {
                            id: rrCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 12
                            spacing: 8

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                SectionTitle { symbol: "wifi"; text: "实机运行" }
                                Item { Layout.fillWidth: true }
                                Btn {
                                    objectName: "motionConnectBtn"
                                    text: root.robotConnected ? "管理连接" : "连接机器人"
                                    kind: root.robotConnected ? "secondary" : "primary"
                                    small: true
                                    iconName: "wifi"
                                    onClicked: app.open_connect()
                                }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 6
                                Pill {
                                    text: root.robotConnected
                                        ? ("已连接 " + root.sessionRobots.length + " 台 · 主 " + root.robotDisplay(root.primaryRobot, 0))
                                        : "未连接机器人"
                                    tone: root.robotConnected ? "ok" : "warn"
                                }
                                Repeater {
                                    model: root.sessionRobots
                                    delegate: Pill {
                                        required property var modelData
                                        required property int index
                                        text: root.robotDisplay(modelData, index) + (modelData.host ? (" · " + modelData.host) : "")
                                            + (index === 0 ? "（主）" : "")
                                        tone: index === 0 ? "ok" : "blue"
                                    }
                                }
                            }

                            Flow {
                                Layout.fillWidth: true
                                spacing: 6
                                Text {
                                    text: "执行模式"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                    height: 26
                                    verticalAlignment: Text.AlignVCenter
                                }
                                Btn {
                                    objectName: "motionModeSimulate"
                                    text: "仿真演练"
                                    small: true
                                    kind: root.modeKey === "simulate" ? "primary" : "secondary"
                                    onClicked: root.chooseMode("simulate")
                                }
                                Btn {
                                    objectName: "motionModeRemote"
                                    text: "实机运行"
                                    small: true
                                    kind: root.modeKey === "remote" ? "amber" : "secondary"
                                    onClicked: root.chooseMode("remote")
                                }
                            }

                            // 四步流程进度
                            GridLayout {
                                Layout.fillWidth: true
                                columns: 2
                                columnSpacing: 6
                                rowSpacing: 6
                                Repeater {
                                    model: root.realSteps()
                                    delegate: Rectangle {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        implicitHeight: stepItem.implicitHeight + 12
                                        radius: 6
                                        color: Qt.rgba(root.stepColor(modelData).r, root.stepColor(modelData).g, root.stepColor(modelData).b, 0.10)
                                        border.width: 1
                                        border.color: Qt.rgba(root.stepColor(modelData).r, root.stepColor(modelData).g, root.stepColor(modelData).b, 0.45)
                                        RowLayout {
                                            id: stepItem
                                            anchors.left: parent.left
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: 6
                                            spacing: 5
                                            Text {
                                                text: (modelData.done ? "✓" : modelData.no)
                                                color: root.stepColor(modelData)
                                                font.pixelSize: 13
                                                font.weight: Font.Bold
                                                Layout.alignment: Qt.AlignTop
                                            }
                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                spacing: 1
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.title
                                                    color: pal.text
                                                    font.pixelSize: 12
                                                    font.weight: Font.DemiBold
                                                    wrapMode: Text.Wrap
                                                }
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.sub
                                                    color: pal.faint
                                                    font.pixelSize: 11
                                                    wrapMode: Text.Wrap
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            // 执行中的取消条（任何时刻都可见，切换浏览其他用例也不会隐藏）
                            Rectangle {
                                visible: root.m.executing === true
                                Layout.fillWidth: true
                                implicitHeight: execBanner.implicitHeight + 18
                                radius: 8
                                color: Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.10)
                                border.width: 1
                                border.color: pal.red
                                RowLayout {
                                    id: execBanner
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 9
                                    spacing: 10
                                    Spinner { size: 12; color: pal.red }
                                    Text {
                                        Layout.fillWidth: true
                                        text: "正在执行运动测试：" + (root.m.executingTestId ? OverviewData.caseShortTitle(root.m.executingTestId) + "（" + root.m.executingTestId + "）" : "当前计划")
                                            + (root.m.cancelState === "cancel_requested" ? " · 已发出取消请求，等待停止…" : "")
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Btn {
                                        objectName: "motionCancelBtn"
                                        text: root.m.canceling === true ? "正在中止…" : "立即取消运动"
                                        kind: "danger"
                                        small: true
                                        iconName: "xmark.circle"
                                        enabled: root.m.executing === true && root.m.canceling !== true
                                        onClicked: app.motion_cancel()
                                    }
                                }
                            }
                        }
                    }

                    // ---------- ① 选择用例 ----------
                    MotionSection {
                        title: "① 选择用例"
                        symbol: "list.bullet"
                        expanded: true
                        badge: root.filteredCases().length + " 项"
                        badgeTone: "muted"
                        Rectangle {
                            visible: root.isLegacyRegistry()
                            Layout.fillWidth: true
                            implicitHeight: legacyRow.implicitHeight + 14
                            radius: 6
                            color: Qt.rgba(pal.warn.r, pal.warn.g, pal.warn.b, 0.12)
                            border.width: 1
                            border.color: pal.warn
                            RowLayout {
                                id: legacyRow
                                anchors.fill: parent
                                anchors.margins: 7
                                spacing: 8
                                Text {
                                    Layout.fillWidth: true
                                    text: "当前连接的本地后端仍是旧版目录（未分组），请重启本地服务加载最新 37 项分组目录。"
                                    color: pal.text
                                    font.pixelSize: 12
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
                        Flow {
                            Layout.fillWidth: true
                            spacing: 5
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
                            text: "日常全检仅需前 4 项（约 115 s，覆盖 22/22 轴）；第 5 项悬空大行程屈伸为专项用例，平时一般不用跑。"
                            color: pal.muted
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        ScrollView {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 280
                            clip: true
                            contentWidth: availableWidth
                            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                            Column {
                                width: parent.width
                                spacing: 4
                                Repeater {
                                    model: root.filteredCases()
                                    delegate: Rectangle {
                                        id: caseCompactRow
                                        required property var modelData
                                        readonly property bool active: root.m.selectedCaseId === modelData.testId
                                        width: parent.width
                                        implicitHeight: compactRow.implicitHeight + 12
                                        radius: 6
                                        color: active ? pal.panelAlt : (compactHover.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.55) : "transparent")
                                        border.width: 1
                                        border.color: active ? pal.accent : "transparent"
                                        RowLayout {
                                            id: compactRow
                                            anchors.left: parent.left
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: 6
                                            spacing: 8
                                            ColumnLayout {
                                                Layout.preferredWidth: 158
                                                spacing: 3
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.testId || ""
                                                    color: pal.text
                                                    font.pixelSize: 12
                                                    font.family: "Consolas"
                                                    font.weight: Font.DemiBold
                                                    elide: Text.ElideRight
                                                }
                                                RowLayout {
                                                    spacing: 3
                                                    Pill {
                                                        text: modelData.requiresSuspension === true ? "悬空" : "平地"
                                                        tone: modelData.requiresSuspension === true ? "warn" : "ok"
                                                    }
                                                    Pill {
                                                        visible: modelData.isSuspendedSpecial === true
                                                        text: "悬空专项"
                                                        tone: "muted"
                                                    }
                                                    Pill {
                                                        text: OverviewData.hwLabel(modelData.hwStatus)
                                                        tone: OverviewData.hwTone(modelData.hwStatus)
                                                    }
                                                }
                                            }
                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                spacing: 2
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.note || modelData.title || ""
                                                    color: pal.text
                                                    font.pixelSize: 12
                                                    wrapMode: Text.Wrap
                                                }
                                                Text {
                                                    visible: !!(modelData.usageHint && String(modelData.usageHint).length > 0)
                                                    Layout.fillWidth: true
                                                    text: modelData.usageHint || ""
                                                    color: pal.warn
                                                    font.pixelSize: 11
                                                    wrapMode: Text.Wrap
                                                }
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: "检测轴 " + (modelData.testedJointIds || modelData.jointIds || []).map(function(j) { return "J" + j; }).join(",")
                                                        + (((modelData.clearanceJointIds || []).length) ? " · 辅助轴 " + modelData.clearanceJointIds.map(function(j) { return "J" + j; }).join(",") : "")
                                                        + " · " + (modelData.speedSummary || "—°/s")
                                                        + " · " + (modelData.durationSec !== undefined && modelData.durationSec !== null ? modelData.durationSec + "s" : "—s")
                                                    color: pal.faint
                                                    font.pixelSize: 11
                                                    font.family: "Consolas"
                                                    wrapMode: Text.Wrap
                                                }
                                            }
                                            Btn {
                                                text: caseCompactRow.active ? "已选" : "选择"
                                                kind: caseCompactRow.active ? "primary" : "secondary"
                                                small: true
                                                onClicked: root.selectCase(modelData.testId)
                                            }
                                        }
                                        MouseArea {
                                            id: compactHover
                                            anchors.fill: parent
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

                    // ---------- ② 预演与执行 ----------
                    MotionSection {
                        title: "② 预演与执行"
                        symbol: "play.circle"
                        expanded: true
                        badge: root.m.executing === true ? "执行中" : (root.prepared !== null ? "计划就绪" : (root.m.preparing === true ? "生成中" : ""))
                        badgeTone: root.m.executing === true ? "warn" : (root.prepared !== null ? "ok" : "muted")

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Flow {
                                Layout.fillWidth: true
                                spacing: 6
                                Text {
                                    text: "参数设置（留空用默认值）"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                    height: 26
                                    verticalAlignment: Text.AlignVCenter
                                }
                                Btn {
                                    text: "填入安全参数"
                                    kind: "ghost"
                                    small: true
                                    onClicked: app.motion_fill_safe_params()
                                }
                                Btn {
                                    text: "清空参数"
                                    kind: "ghost"
                                    small: true
                                    onClicked: app.motion_clear_params()
                                }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 10
                                visible: root.casePreview !== null
                                ColumnLayout {
                                    visible: root.paramUsesScale()
                                    spacing: 3
                                    Text {
                                        text: "缩放倍率 scale（0.25 – 1）"
                                        color: pal.text
                                        font.pixelSize: 12
                                    }
                                    InputField {
                                        Layout.preferredWidth: 200
                                        width: 200
                                        placeholder: root.paramScalePlaceholder()
                                        mono: true
                                        text: (root.m.params && root.m.params.scale) || ""
                                        onEdited: function(t) { app.set_motion_ui("paramScale", t); }
                                    }
                                }
                                ColumnLayout {
                                    visible: !root.paramUsesScale()
                                    spacing: 3
                                    Text {
                                        text: "幅度 amplitudeDeg（°）"
                                        color: pal.text
                                        font.pixelSize: 12
                                    }
                                    InputField {
                                        Layout.preferredWidth: 200
                                        width: 200
                                        placeholder: root.paramAmpPlaceholder()
                                        mono: true
                                        text: (root.m.params && root.m.params.amplitudeDeg) || ""
                                        onEdited: function(t) { app.set_motion_ui("paramAmplitude", t); }
                                    }
                                }
                                ColumnLayout {
                                    spacing: 3
                                    Text {
                                        text: "速度 speedDegPerSec（2 – " + (root.paramMaxSpeed() !== null ? root.paramMaxSpeed() : "上限") + " °/s）"
                                        color: pal.text
                                        font.pixelSize: 12
                                    }
                                    InputField {
                                        Layout.preferredWidth: 200
                                        width: 200
                                        placeholder: root.paramSpeedPlaceholder()
                                        mono: true
                                        text: (root.m.params && root.m.params.speedDegPerSec) || ""
                                        onEdited: function(t) { app.set_motion_ui("paramSpeed", t); }
                                    }
                                }
                            }
                            Text {
                                Layout.fillWidth: true
                                text: root.paramHelpText()
                                color: pal.faint
                                font.pixelSize: 12
                                wrapMode: Text.Wrap
                                lineHeight: 1.25
                            }
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                CheckLine {
                                    Layout.preferredWidth: 170
                                    width: 170
                                    title: "保存调试轨迹产物"
                                    checked: root.m.debug === true
                                    onToggled: function(v) { app.set_motion_ui("debug", v); }
                                }
                                Item { Layout.fillWidth: true }
                                Btn {
                                    text: root.m.preparing === true ? "生成中…" : (root.modeKey === "remote" ? "生成实机预演计划" : "生成仿真预演计划")
                                    kind: "primary"
                                    small: true
                                    iconName: "play"
                                    enabled: root.m.preparing !== true && root.m.executing !== true && !!root.m.selectedCaseId
                                    onClicked: app.motion_prepare()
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

                        // 409 故障冲突推荐替代用例卡片（一键切换并清空旧审批）
                        ColumnLayout {
                            visible: root.prepareAlternatives.length > 0
                            Layout.fillWidth: true
                            spacing: 6
                            Text {
                                text: "推荐的降级替代用例（点击一键切换并重新预演）"
                                color: pal.text
                                font.pixelSize: 12
                                font.weight: Font.DemiBold
                            }
                            Repeater {
                                model: root.prepareAlternatives
                                delegate: Rectangle {
                                    required property var modelData
                                    Layout.fillWidth: true
                                    implicitHeight: altRow.implicitHeight + 14
                                    radius: 6
                                    color: pal.panelAlt
                                    border.width: 1
                                    border.color: pal.line
                                    RowLayout {
                                        id: altRow
                                        anchors.left: parent.left
                                        anchors.right: parent.right
                                        anchors.top: parent.top
                                        anchors.margins: 7
                                        spacing: 8
                                        ColumnLayout {
                                            Layout.fillWidth: true
                                            spacing: 2
                                            RowLayout {
                                                Layout.fillWidth: true
                                                spacing: 6
                                                Text {
                                                    Layout.fillWidth: true
                                                    Layout.minimumWidth: 80
                                                    text: modelData.title || modelData.testId || ""
                                                    color: pal.text
                                                    font.pixelSize: 13
                                                    font.weight: Font.DemiBold
                                                    elide: Text.ElideRight
                                                }
                                                Text {
                                                    text: modelData.testId || ""
                                                    color: pal.faint
                                                    font.pixelSize: 11
                                                    font.family: "Consolas"
                                                }
                                                Pill {
                                                    text: modelData.requiresSuspension === true ? "悬空" : "平地"
                                                    tone: modelData.requiresSuspension === true ? "warn" : "ok"
                                                }
                                            }
                                            Text {
                                                visible: (modelData.reason || "").length > 0
                                                Layout.fillWidth: true
                                                text: modelData.reason || ""
                                                color: pal.muted
                                                font.pixelSize: 12
                                                wrapMode: Text.Wrap
                                            }
                                        }
                                        Btn {
                                            text: "切换此用例"
                                            kind: "primary"
                                            small: true
                                            onClicked: app.motion_switch_alternative(modelData.testId)
                                        }
                                    }
                                }
                            }
                        }

                        // prepared plan + approval
                        Rectangle {
                            visible: root.prepared !== null
                            Layout.fillWidth: true
                            implicitHeight: prepCol.implicitHeight + 24
                            radius: 8
                            color: pal.panelAlt
                            border.width: 1
                            border.color: pal.line
                            ColumnLayout {
                                id: prepCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                anchors.margins: 12
                                spacing: 7
                                Text {
                                    Layout.fillWidth: true
                                    text: root.prepared ? ("预演计划已就绪 · " + OverviewData.caseShortTitle(root.prepared.testCase.testId) + "（" + root.prepared.testCase.testId + "） · " + (root.prepared.mode === "remote" ? "实机运行" : "仿真演练") + "（20 分钟内有效）") : ""
                                    color: pal.text
                                    font.pixelSize: 14
                                    font.weight: Font.DemiBold
                                    wrapMode: Text.Wrap
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: {
                                        if (!root.prepared) return "";
                                        var tc = root.prepared.testCase || ({});
                                        var meta = root.metaFor(tc.testId);
                                        var parts = [];
                                        parts.push("隔离关节：" + root.jointList(root.prepared.disabledJointIds || []));
                                        parts.push("支撑要求：" + (tc.requiresSuspension === true ? "需全程悬空" : "平地支撑"));
                                        if (meta && meta.durationSec) parts.push("预计时长：约 " + meta.durationSec + " 秒");
                                        return parts.join(" · ");
                                    }
                                    color: pal.muted
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                                Callout {
                                    visible: root.prepared !== null && (root.prepared.stopInstructions || []).length > 0
                                    Layout.fillWidth: true
                                    tone: "info"
                                    text: root.prepared ? ("立即停止方式：\n" + (root.prepared.stopInstructions || []).join("\n")) : ""
                                }
                                Flow {
                                    Layout.fillWidth: true
                                    spacing: 10
                                    CheckLine {
                                        Layout.preferredWidth: 230
                                        width: 230
                                        title: "确认执行本用例"
                                        checked: root.approval.confirm === true
                                        onToggled: function(v) { app.set_motion_ui("approval.confirm", v); }
                                    }
                                    CheckLine {
                                        Layout.preferredWidth: 260
                                        width: 260
                                        title: "批准本次运动（逐次审批）"
                                        checked: root.approval.motionApproved === true
                                        onToggled: function(v) { app.set_motion_ui("approval.motionApproved", v); }
                                    }
                                    CheckLine {
                                        Layout.preferredWidth: 280
                                        width: 280
                                        title: "已核对预演轨迹与现场净空"
                                        checked: root.approval.previewConfirmed === true
                                        onToggled: function(v) { app.set_motion_ui("approval.previewConfirmed", v); }
                                    }
                                    CheckLine {
                                        Layout.preferredWidth: 220
                                        width: 220
                                        title: "现场操作员在场监护"
                                        checked: root.approval.operatorPresent === true
                                        onToggled: function(v) { app.set_motion_ui("approval.operatorPresent", v); }
                                    }
                                    CheckLine {
                                        Layout.preferredWidth: 250
                                        width: 250
                                        title: "工作区清空、人员远离"
                                        checked: root.approval.workspaceClear === true
                                        onToggled: function(v) { app.set_motion_ui("approval.workspaceClear", v); }
                                    }
                                    CheckLine {
                                        Layout.preferredWidth: 240
                                        width: 240
                                        title: "支撑/防跌/吊挂已确认"
                                        checked: root.approval.supportConfirmed === true
                                        onToggled: function(v) { app.set_motion_ui("approval.supportConfirmed", v); }
                                    }
                                    CheckLine {
                                        visible: root.requiresCommissioning()
                                        Layout.preferredWidth: 320
                                        width: 320
                                        title: "调试试运行批准"
                                        subtitle: "该用例为首次实机试运行阶段，需明确勾选批准"
                                        checked: root.approval.commissioningApproved === true
                                        onToggled: function(v) { app.set_motion_ui("approval.commissioningApproved", v); }
                                    }
                                }
                                Text {
                                    text: "立即停止方式（必填）"
                                    color: pal.faint
                                    font.pixelSize: 12
                                }
                                TextAreaField {
                                    Layout.fillWidth: true
                                    minHeight: 50
                                    text: root.approval.stopPlan || ""
                                    placeholder: "写出本现场可立即执行的停止方式，例如：现场人员扶稳并断开电源 / 停止控制脚本"
                                    onEdited: function(t) { app.set_motion_ui("approval.stopPlan", t); }
                                }
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8
                                    Btn {
                                        visible: root.needsSuspension()
                                        text: root.showSuspension ? "收起吊挂安全清单" : "展开吊挂/悬空安全清单（" + (root.prepared ? (root.prepared.suspensionKeys || []).length : 0) + " 项）"
                                        kind: "ghost"
                                        small: true
                                        onClicked: root.showSuspension = !root.showSuspension
                                    }
                                    Item { Layout.fillWidth: true }
                                }
                                Flow {
                                    visible: root.showSuspension && root.needsSuspension()
                                    Layout.fillWidth: true
                                    spacing: 8
                                    Repeater {
                                        model: root.requiredSuspensionKeys()
                                        delegate: CheckLine {
                                            required property var modelData
                                            Layout.preferredWidth: 320
                                            width: 320
                                            title: root.suspensionLabels[modelData] || modelData
                                            checked: !!(root.approval.suspension && root.approval.suspension[modelData] === true)
                                            onToggled: function(v) { app.set_motion_ui("suspension." + modelData, v); }
                                        }
                                    }
                                }
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8
                                    Btn {
                                        text: root.m.executing === true ? "执行中…" : (root.modeKey === "remote" ? "执行实机运动测试" : "执行仿真预演")
                                        kind: root.modeKey === "remote" ? "amber" : "primary"
                                        small: true
                                        iconName: "play"
                                        enabled: root.readyToExecute() && root.m.executing !== true && root.m.preparing !== true
                                        onClicked: app.motion_execute()
                                    }
                                    Btn {
                                        visible: root.m.executing === true
                                        text: root.m.canceling === true ? "正在中止…" : "立即取消运动"
                                        kind: "danger"
                                        small: true
                                        iconName: "xmark.circle"
                                        enabled: root.m.executing === true && root.m.canceling !== true
                                        onClicked: app.motion_cancel()
                                    }
                                }
                                Text {
                                    visible: (root.m.executeError || "").length > 0
                                    Layout.fillWidth: true
                                    text: root.m.executeError || ""
                                    color: pal.red
                                    font.pixelSize: 13
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                    }

                    // ---------- ③ 故障申报与隔离 ----------
                    MotionSection {
                        title: "③ 故障申报、关节隔离与降级验机队列"
                        symbol: "slider.horizontal.3"
                        expanded: false
                        badge: root.selectedJoints.length > 0 ? ("隔离 " + root.selectedJoints.length + " 关节") : (root.plan !== null ? ((root.plan.steps || []).length + " 步队列") : "")
                        badgeTone: root.selectedJoints.length > 0 ? "warn" : "muted"
                        SectionTitle { symbol: "message"; text: "自然语言故障申报" }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 6
                            visible: root.reg !== null && (root.reg.symptomCatalog || []).length > 0
                            Repeater {
                                model: root.reg ? (root.reg.symptomCatalog || []) : []
                                delegate: Btn {
                                    required property var modelData
                                    small: true
                                    kind: "secondary"
                                    text: modelData.label || modelData.text || ""
                                    onClicked: app.set_motion_ui("faultText", modelData.text || modelData.label || "")
                                }
                            }
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 6
                            Repeater {
                                model: OverviewData.EXAMPLES
                                delegate: Btn {
                                    required property var modelData
                                    small: true
                                    kind: "secondary"
                                    text: modelData
                                    onClicked: {
                                        app.set_motion_ui("faultText", modelData);
                                        app.motion_parse_faults();
                                    }
                                }
                            }
                        }

                        TextAreaField {
                            Layout.fillWidth: true
                            minHeight: 64
                            text: root.m.faultText || ""
                            placeholder: "学生/用户描述，例如：右胳膊平举抬不起来，左膝盖弯不了"
                            onEdited: function(t) { app.set_motion_ui("faultText", t); }
                        }
                        Flow {
                            Layout.fillWidth: true
                            spacing: 8
                            Row {
                                spacing: 5
                                height: 28
                                Text {
                                    text: "工况"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    anchors.verticalCenter: parent.verticalCenter
                                }
                                Repeater {
                                    model: root.supportOptions
                                    delegate: Btn {
                                        required property var modelData
                                        small: true
                                        kind: (root.m.supportMode || "ground_then_suspended") === modelData.key ? "primary" : "secondary"
                                        text: modelData.label
                                        onClicked: app.motion_apply_support_mode(modelData.key)
                                    }
                                }
                            }
                        }
                        Flow {
                            Layout.fillWidth: true
                            spacing: 8
                            Btn {
                                text: root.m.faultParsing === true ? "解析中…" : "解析故障关节"
                                kind: "primary"
                                small: true
                                enabled: root.m.faultParsing !== true && root.m.confirming !== true
                                onClicked: app.motion_parse_faults()
                            }
                            Btn {
                                text: root.m.confirming === true ? "确认中…" : "确认隔离并生成方案"
                                kind: "secondary"
                                small: true
                                enabled: root.m.confirming !== true
                                onClicked: app.motion_confirm_faults()
                            }
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8
                            Btn {
                                text: root.showParseAdvanced ? "收起解析选项" : "高级解析选项"
                                iconName: root.showParseAdvanced ? "chevron.down" : "chevron.right"
                                kind: "ghost"
                                small: true
                                onClicked: root.showParseAdvanced = !root.showParseAdvanced
                            }
                            Item { Layout.fillWidth: true }
                        }
                        ColumnLayout {
                            visible: root.showParseAdvanced
                            Layout.fillWidth: true
                            spacing: 4
                            SelectField {
                                Layout.preferredWidth: 220
                                width: 220
                                options: root.llmOptions
                                currentKey: root.m.faultLlmMode || "auto"
                                onPicked: function(key) { app.set_motion_ui("faultLlmMode", key); }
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
                                var parts = [root.faultStatusText()];
                                if (d.llmSummary) parts.push("语义复核：" + d.llmSummary);
                                parts.push("已识别故障关节：" + root.jointList(d.resolvedJointIds || []) + " · 合并隔离：" + root.jointList(d.mergedDisabledJointIds || d.resolvedJointIds || []));
                                if ((d.matches || []).length) parts.push("识别依据：" + d.matches.slice(0, 8).map(function(m){ return "J" + m.id + " " + (m.plainName || m.reason || ""); }).join(" · "));
                                if ((d.excluded || []).length) parts.push("正常/排除片段：" + d.excluded.join("；"));
                                if ((d.ambiguous || []).length) parts.push("歧义：" + d.ambiguous.map(function(a){ return a.question || ""; }).join("；"));
                                if ((d.disagreements || []).length) parts.push("规则/模型分歧：" + d.disagreements.map(function(x){ return (x.clause || "") + "（" + (x.candidates || []).map(function(c){ return "J" + c.id; }).join("/") + "）"; }).join("；"));
                                if ((d.unmatched || []).length) parts.push("未识别片段：" + d.unmatched.join("、"));
                                if (d.poseCheckRequired === true) parts.push("动作/姿态现象：建议同时核对相关关节零位或姿态。");
                                if (!(d.resolvedJointIds || []).length && !(d.ambiguous || []).length && !(d.unmatched || []).length) parts.push("全健康：未申报故障关节，可执行标准全量检测。");
                                return parts.join("\n");
                            }
                        }
                        Flow {
                            Layout.fillWidth: true
                            visible: root.candidateIds().length > 0
                            spacing: 5
                            Repeater {
                                model: root.candidateIds()
                                delegate: Btn {
                                    required property var modelData
                                    small: true
                                    kind: "secondary"
                                    text: "+ J" + modelData + "（" + OverviewData.jointShort(modelData) + "）"
                                    onClicked: app.motion_add_joint(modelData)
                                }
                            }
                        }
                        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }
                        SectionTitle { symbol: "slider.horizontal.3"; text: "故障关节隔离与验机方案" }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Repeater {
                                model: OverviewData.GROUPS
                                delegate: ColumnLayout {
                                    required property var modelData
                                    Layout.fillWidth: true
                                    spacing: 4
                                    Text {
                                        Layout.fillWidth: true
                                        text: modelData.title
                                        color: pal.muted
                                        font.pixelSize: 12
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Flow {
                                        Layout.fillWidth: true
                                        spacing: 5
                                        Repeater {
                                            model: modelData.ids
                                            delegate: Rectangle {
                                                id: jointChip
                                                required property var modelData
                                                readonly property int jid: Number(modelData)
                                                readonly property bool active: root.hasJoint(jid)
                                                width: chipRow.implicitWidth + 18
                                                height: 28
                                                radius: 5
                                                color: active ? Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.14) : pal.panelAlt
                                                border.width: 1
                                                border.color: active ? pal.red : pal.line
                                                Row {
                                                    id: chipRow
                                                    anchors.centerIn: parent
                                                    spacing: 4
                                                    Rectangle {
                                                        width: 6; height: 6; radius: 3
                                                        color: jointChip.active ? pal.red : pal.blue
                                                        anchors.verticalCenter: parent.verticalCenter
                                                    }
                                                    Text {
                                                        text: "J" + jointChip.jid
                                                        color: jointChip.active ? pal.red : pal.text
                                                        font.pixelSize: 12
                                                        font.family: "Consolas"
                                                        font.weight: Font.DemiBold
                                                        anchors.verticalCenter: parent.verticalCenter
                                                    }
                                                    Text {
                                                        text: OverviewData.jointShort(jointChip.jid)
                                                        color: pal.faint
                                                        font.pixelSize: 11
                                                        anchors.verticalCenter: parent.verticalCenter
                                                    }
                                                }
                                                MouseArea {
                                                    anchors.fill: parent
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: app.motion_toggle_joint(jointChip.jid)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 4
                            Text {
                                Layout.fillWidth: true
                                text: "快捷预设"
                                color: pal.muted
                                font.pixelSize: 12
                                font.weight: Font.DemiBold
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 6
                                Repeater {
                                    model: OverviewData.PRESETS
                                    delegate: Btn {
                                        required property var modelData
                                        small: true
                                        kind: "secondary"
                                        text: modelData.label
                                        onClicked: {
                                            app.motion_apply_preset(modelData.csv || "");
                                            if (modelData.caseId) root.selectCase(modelData.caseId);
                                        }
                                    }
                                }
                            }
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 12
                            CheckLine {
                                Layout.preferredWidth: 130
                                width: 130
                                title: "包含头部用例"
                                checked: root.m.includeHead !== false
                                onToggled: function(v) { app.set_motion_ui("includeHead", v); }
                            }
                            CheckLine {
                                Layout.preferredWidth: 130
                                width: 130
                                title: "包含双臂用例"
                                checked: root.m.includeArms !== false
                                onToggled: function(v) { app.set_motion_ui("includeArms", v); }
                            }
                            CheckLine {
                                Layout.preferredWidth: 130
                                width: 130
                                title: "包含腿部用例"
                                checked: root.m.includeLegs !== false
                                onToggled: function(v) { app.set_motion_ui("includeLegs", v); }
                            }
                            CheckLine {
                                Layout.preferredWidth: 170
                                width: 170
                                title: "确认时写入台账"
                                subtitle: "需已登记机器人编号"
                                checked: root.m.saveToFleet === true
                                onToggled: function(v) { app.set_motion_ui("saveToFleet", v); }
                            }
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 8
                            Btn {
                                text: root.m.planning === true ? "生成中…" : "生成标准/降级验机队列"
                                kind: "secondary"
                                small: true
                                enabled: root.m.planning !== true
                                onClicked: app.motion_plan_suite()
                            }
                            Btn {
                                text: "清除临时隔离"
                                kind: "ghost"
                                small: true
                                enabled: root.m.confirming !== true
                                onClicked: app.motion_clear_confirmation()
                            }
                            Pill {
                                visible: root.confirmation !== null
                                text: root.confirmation ? ("临时确认 " + root.jointList(root.confirmation.effectiveDisabledJointIds || [])) : ""
                                tone: "ok"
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

                        ColumnLayout {
                            visible: root.plan !== null
                            Layout.fillWidth: true
                            spacing: 5
                            Text {
                                Layout.fillWidth: true
                                text: root.plan ? ("已隔离：" + root.jointList(root.plan.disabledJointIds || []) + " · 共 " + (root.plan.steps || []).length + " 步 · 总轨迹约 " + root.planTotalSec().toFixed(1) + " s · 工况 " + root.supportModeLabel(root.plan.supportMode || root.m.supportMode)) : ""
                                color: pal.muted
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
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
                                    required property var modelData
                                    Layout.fillWidth: true
                                    implicitHeight: stepCol.implicitHeight + 14
                                    radius: 6
                                    color: pal.panelAlt
                                    ColumnLayout {
                                        id: stepCol
                                        anchors.left: parent.left
                                        anchors.right: parent.right
                                        anchors.top: parent.top
                                        anchors.margins: 8
                                        spacing: 3
                                        RowLayout {
                                            Layout.fillWidth: true
                                            spacing: 6
                                            Text {
                                                text: (modelData.stepNo || "") + ". " + (modelData.testId || "")
                                                color: pal.text
                                                font.pixelSize: 14
                                                font.family: "Consolas"
                                                font.weight: Font.DemiBold
                                            }
                                            Text {
                                                Layout.fillWidth: true
                                                Layout.minimumWidth: 80
                                                text: modelData.title || ""
                                                color: pal.muted
                                                font.pixelSize: 12
                                                elide: Text.ElideRight
                                            }
                                        }
                                        Flow {
                                            Layout.fillWidth: true
                                            spacing: 5
                                            Pill { visible: modelData.degraded === true; text: "降级"; tone: "blue" }
                                            Pill { visible: modelData.degraded !== true; text: "标准"; tone: "muted" }
                                            Pill { text: modelData.requiresSuspension === true ? "悬空" : "平地"; tone: modelData.requiresSuspension === true ? "warn" : "ok" }
                                            Pill { visible: !!(modelData.clearanceNotice && modelData.clearanceNotice.length); text: "注意净空"; tone: "warn" }
                                            Btn {
                                                text: "预演"
                                                kind: "secondary"
                                                small: true
                                                onClicked: root.selectCase(modelData.testId)
                                            }
                                        }
                                        Text {
                                            Layout.fillWidth: true
                                            text: {
                                                var meta = root.metaFor(modelData.testId);
                                                var dur = (modelData.durationSec !== undefined && modelData.durationSec !== null) ? modelData.durationSec : meta.durationSec;
                                                var tested = modelData.testedJointIds || modelData.jointIds || [];
                                                return "检测轴 " + root.jointList(tested)
                                                    + (dur ? " · 约 " + dur + "s" : "")
                                                    + (modelData.decisionReason || modelData.reason ? " · " + (modelData.decisionReason || modelData.reason) : "")
                                                    + (modelData.clearanceNotice ? " · " + modelData.clearanceNotice : "");
                                            }
                                            color: pal.muted
                                            font.pixelSize: 12
                                            wrapMode: Text.Wrap
                                        }
                                    }
                                }
                            }
                            ColumnLayout {
                                visible: root.plan !== null && (root.plan.decisionTree || []).length > 0
                                Layout.fillWidth: true
                                spacing: 2
                                Text {
                                    text: "降级决策分支（" + (root.plan ? (root.plan.decisionTree || []).length : 0) + " 组）"
                                    color: pal.muted
                                    font.pixelSize: 12
                                    font.weight: Font.DemiBold
                                }
                                Repeater {
                                    model: root.plan ? (root.plan.decisionTree || []) : []
                                    delegate: Text {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        text: "· [" + (modelData.group || "") + " / " + (modelData.branch || "") + "] "
                                            + ((modelData.disabled || []).length ? "隔离 " + root.jointList(modelData.disabled) + " · " : "")
                                            + (modelData.reason || "")
                                            + ((modelData.steps || []).length ? " → " + modelData.steps.join(" → ") : "")
                                        color: pal.faint
                                        font.pixelSize: 12
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }
                            Text {
                                visible: root.plan !== null && (root.plan.manualOrRepair || []).length > 0
                                Layout.fillWidth: true
                                text: root.plan ? "人工/报修建议：" + (root.plan.manualOrRepair || []).slice(0, 6).map(function(x){ return (x.jointId ? "J" + x.jointId + " " : "") + (x.reason || x.title || ""); }).join("；") : ""
                                color: pal.faint
                                font.pixelSize: 12
                                wrapMode: Text.Wrap
                            }
                        }
                    }

                    // ---------- ④ 结果、观察与历史 ----------
                    MotionSection {
                        visible: root.record !== null || root.historyTotal > 0
                        title: "④ 结果、现场观察与历史"
                        symbol: "eye"
                        expanded: root.record !== null
                        badge: root.record !== null ? root.verdictLabel(root.record.evaluation && root.record.evaluation.verdict) : (root.historyTotal + " 条记录")
                        badgeTone: "blue"
                        ColumnLayout {
                            visible: root.record !== null
                            Layout.fillWidth: true
                            spacing: 8
                            SectionTitle { symbol: "activity"; text: "运动测试结果与人工观察" }
                            Callout {
                                visible: root.record !== null && root.record.result && (root.record.result.errors || []).length > 0
                                Layout.fillWidth: true
                                tone: "fail"
                                symbol: "exclamationmark.triangle"
                                text: root.record && root.record.result ? ("执行错误：" + (root.record.result.errors || []).map(function(e) { return e + "（" + root.motionErrorHint(e) + "）"; }).join("；")) : ""
                            }
                            Callout {
                                visible: root.hasControlWarning(root.record)
                                Layout.fillWidth: true
                                tone: root.record ? root.cancelTone(root.record.result) : "warn"
                                symbol: "exclamationmark.triangle"
                                text: root.record && root.record.result
                                    ? root.cancelStateLabel(root.record.result)
                                    : ""
                            }
                            Text {
                                Layout.fillWidth: true
                                text: {
                                    var r = root.record;
                                    if (!r) return "";
                                    var ev = r.evaluation || ({});
                                    var modeLabel = r.mode === "remote" ? "实机运行" : "仿真演练";
                                    var parts = ["用例 " + (r.testId || "") + " · " + modeLabel];
                                    parts.push("判定：" + root.verdictLabel(ev.verdict || r.verdict) + " · 归因：" + root.triageLabel(ev.triage || r.triage));
                                    if ((ev.reasons || []).length) parts.push(ev.reasons.join("；"));
                                    return parts.join("\n");
                                }
                                color: pal.text
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                            }
                            ColumnLayout {
                                visible: root.record !== null && ((root.record.evaluation && root.record.evaluation.joints) || []).length > 0
                                Layout.fillWidth: true
                                spacing: 3
                                Repeater {
                                    model: root.record ? ((root.record.evaluation && root.record.evaluation.joints) || []) : []
                                    delegate: Text {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        text: "J" + (modelData.id || "?") + " · 质量 " + (modelData.dataQuality || "—")
                                            + " · 最大误差 " + (modelData.maxAbsErrorDeg !== null && modelData.maxAbsErrorDeg !== undefined ? Number(modelData.maxAbsErrorDeg).toFixed(2) + "°" : "—")
                                            + " · 端点/保持/回位 " + [modelData.endpointErrorDeg, modelData.holdDriftDeg, modelData.returnErrorDeg].map(function(v){ return v !== null && v !== undefined ? Number(v).toFixed(2) + "°" : "—"; }).join(" / ")
                                            + " · 判定 " + (modelData.withinThresholds === true ? "正常" : (modelData.withinThresholds === false ? "超限" : "不足"))
                                        color: pal.muted
                                        font.pixelSize: 12
                                        font.family: "Consolas"
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }
                            Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }
                            Text {
                                Layout.fillWidth: true
                                text: "现场肉眼观察回填"
                                color: pal.muted
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                                wrapMode: Text.Wrap
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 8
                                SelectField {
                                    Layout.preferredWidth: 250
                                    width: 250
                                    options: [{ key: "unknown", label: "实际运动符合预演：未确认" }, { key: "true", label: "实际运动符合预演：是" }, { key: "false", label: "实际运动符合预演：否" }]
                                    currentKey: root.obsValue("physicalMotionMatchesPreview")
                                    onPicked: function(key) { app.set_motion_ui("obs.physicalMotionMatchesPreview", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 230
                                    width: 230
                                    options: [{ key: "unknown", label: "运动方向正确：未确认" }, { key: "true", label: "运动方向正确：是" }, { key: "false", label: "运动方向正确：否" }]
                                    currentKey: root.obsValue("directionCorrect")
                                    onPicked: function(key) { app.set_motion_ui("obs.directionCorrect", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 250
                                    width: 250
                                    options: [{ key: "unknown", label: "可见姿态偏移：未确认" }, { key: "true", label: "可见姿态偏移：是" }, { key: "false", label: "可见姿态偏移：否" }]
                                    currentKey: root.obsValue("visiblePoseOffset")
                                    onPicked: function(key) { app.set_motion_ui("obs.visiblePoseOffset", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 250
                                    width: 250
                                    options: [{ key: "unknown", label: "异响、打滑或抖动：未确认" }, { key: "true", label: "异响、打滑或抖动：是" }, { key: "false", label: "异响、打滑或抖动：否" }]
                                    currentKey: root.obsValue("unusualNoiseOrSlip")
                                    onPicked: function(key) { app.set_motion_ui("obs.unusualNoiseOrSlip", key === "unknown" ? "" : key); }
                                }
                                SelectField {
                                    Layout.preferredWidth: 250
                                    width: 250
                                    options: [{ key: "unknown", label: "无法保持姿态/下垂：未确认" }, { key: "true", label: "无法保持姿态/下垂：是" }, { key: "false", label: "无法保持姿态/下垂：否" }]
                                    currentKey: root.obsValue("inabilityToHold")
                                    onPicked: function(key) { app.set_motion_ui("obs.inabilityToHold", key === "unknown" ? "" : key); }
                                }
                            }
                            TextAreaField {
                                Layout.fillWidth: true
                                minHeight: 48
                                text: (root.m.observation && root.m.observation.notes) || ""
                                placeholder: "现场观察补充说明（最多 2000 字）"
                                onEdited: function(t) { app.set_motion_ui("obs.notes", t); }
                            }
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                Btn {
                                    text: root.m.observing === true ? "提交中…" : "提交人工观察并评估"
                                    kind: "primary"
                                    small: true
                                    enabled: root.m.observing !== true
                                    onClicked: app.motion_submit_observation()
                                }
                                Text {
                                    visible: (root.m.observeError || "").length > 0
                                    Layout.fillWidth: true
                                    text: root.m.observeError || ""
                                    color: pal.red
                                    font.pixelSize: 12
                                    wrapMode: Text.Wrap
                                }
                            }
                        }
                        Rectangle {
                            visible: root.record !== null && root.historyTotal > 0
                            Layout.fillWidth: true
                            implicitHeight: 1
                            color: pal.line
                        }
                        ColumnLayout {
                            visible: root.historyTotal > 0
                            Layout.fillWidth: true
                            spacing: 6
                            SectionTitle {
                                symbol: "clock"
                                text: "本会话运动记录（" + ((root.m.executions || []).length) + " 条会话 · " + ((root.m.persistedExecutions || []).length) + " 条持久化历史）"
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 3
                                Repeater {
                                    model: root.m.executions || []
                                    delegate: RowLayout {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        spacing: 8
                                        Text {
                                            text: String(modelData.executionId || "").slice(0, 8)
                                            color: pal.faint
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                        }
                                        Text {
                                            Layout.fillWidth: true
                                            Layout.minimumWidth: 90
                                            elide: Text.ElideRight
                                            text: modelData.testId || ""
                                            color: pal.text
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                        }
                                        Text {
                                            text: modelData.mode === "remote" ? "实机" : "仿真"
                                            color: pal.faint
                                            font.pixelSize: 12
                                        }
                                        Pill {
                                            text: root.verdictLabel(modelData.evaluation && modelData.evaluation.verdict) + " · " + root.triageLabel(modelData.evaluation && modelData.evaluation.triage)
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

                    // ---------- ⑤ 参考总览 ----------
                    MotionSection {
                        title: "⑤ 参考：降级决策树、时长对比与总览指标"
                        symbol: "book"
                        expanded: false
                        badge: "参考"
                        // 实时状态概览（2×2 网格避免窄栏溢出）
                        GridLayout {
                            visible: root.reg !== null
                            Layout.fillWidth: true
                            columns: 2
                            columnSpacing: 8
                            rowSpacing: 8
                            StatTile {
                                label: "当前隔离关节"
                                value: String(root.selectedJoints.length)
                                sub: root.jointList(root.selectedJoints, 8)
                            }
                            StatTile {
                                label: "当前支撑工况"
                                value: root.m.supportMode === "standing" ? "仅平地" : (root.m.supportMode === "suspended" ? "全程悬空" : "先平地后悬空")
                                sub: "验机队列按工况自动降级"
                            }
                            StatTile {
                                label: "公开目录用例"
                                value: String(root.cases.length)
                                sub: "5 项标准验机 · 其余按故障降级自动调用"
                            }
                            StatTile {
                                label: "全健康默认验机"
                                value: "4 步 · 115 s"
                                sub: "平地 3 步 + 悬空 1 步（20.7 s）覆盖 22/22 轴"
                            }
                        }
                        Text {
                            visible: root.reg !== null
                            Layout.fillWidth: true
                            text: "22 关节映射（J1–J22） · 支持口语故障申报、歧义追问与 22 单轴故障自动降级避碰"
                            color: pal.faint
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        SectionTitle { symbol: "slider.horizontal.3"; text: "中间关节损坏降级决策树（物理避碰与闭链约束）" }
                        Text {
                            Layout.fillWidth: true
                            text: "先左右解耦 → 开道轴坏换相邻轴开道 → 平地闭链任一坏转悬空 → 同组多轴坏报修换机"
                            color: pal.muted
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                        MotionDecisionTree { Layout.fillWidth: true }
                        SectionTitle { symbol: "activity"; text: "核心与降级用例时长对比" }
                        Text {
                            Layout.fillWidth: true
                            text: "悬空组合动作单次手提均控制在 21 秒内，覆及大屈膝、分腿偏航与踝滚转 · 点击任一行即可在上方 3D 预演"
                            color: pal.muted
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                        Callout {
                            Layout.fillWidth: true
                            tone: "ok"
                            text: "全健康悬空腿部由 2 组 35.6 s 完整覆盖 12 轴（俯仰屈伸 14.9 s + 分腿偏航与踝滚转 20.7 s）；单侧髋滚转故障时通过单次让路 19.8 s 连测偏航 ±16° 与踝滚转 ±14°，全程保持 ≥12 cm 联合净空。"
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 3
                            Repeater {
                                model: OverviewData.BARS
                                delegate: Rectangle {
                                    id: barRow
                                    required property var modelData
                                    readonly property var meta: root.metaFor(modelData)
                                    Layout.fillWidth: true
                                    implicitHeight: 26
                                    radius: 4
                                    color: barMouse.containsMouse ? pal.panelAlt : "transparent"
                                    RowLayout {
                                        anchors.fill: parent
                                        anchors.leftMargin: 6
                                        anchors.rightMargin: 6
                                        spacing: 8
                                        Text {
                                            Layout.preferredWidth: 220
                                            text: OverviewData.caseShortTitle(modelData) + " · " + modelData
                                            color: pal.text
                                            font.pixelSize: 12
                                            elide: Text.ElideRight
                                        }
                                        Rectangle {
                                            Layout.fillWidth: true
                                            height: 10
                                            radius: 5
                                            color: pal.line
                                            Rectangle {
                                                width: parent.width * Math.max(0.02, Math.min(1, Number(barRow.meta.durationSec || 0) / root.barsMaxDur()))
                                                height: parent.height
                                                radius: 5
                                                color: (barRow.meta.hwStatus === "both" || barRow.meta.hwStatus === "r2") ? pal.ok
                                                    : (root.caseSusp(modelData) ? pal.warn : pal.blue)
                                            }
                                        }
                                        Text {
                                            Layout.preferredWidth: 130
                                            horizontalAlignment: Text.AlignRight
                                            text: (barRow.meta.durationSec !== undefined ? barRow.meta.durationSec + "s" : "—s") + " · " + OverviewData.barBadge(barRow.meta.hwStatus)
                                            color: pal.muted
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                        }
                                    }
                                    MouseArea {
                                        id: barMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: root.selectCase(modelData)
                                    }
                                }
                            }
                        }
                    }

                    Item { Layout.preferredHeight: 6 }
                }
            }
        }
    }
}
