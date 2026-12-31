import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

Item {
    id: host
    property string kind: ""
    property real bannerH: 0
    readonly property var st: app.stateStore.data
    readonly property bool motionExecuting: !!(st.motion && st.motion.executing === true)
    readonly property string k: kind || (st.sheet || "")
    readonly property var robot: (st.activeSession && st.activeSession.robot) ? st.activeSession.robot : null
    readonly property var robots: {
        var a = st.activeSession;
        var list = (a && a.robots) ? L.list(a.robots) : [];
        if (!list.length && robot) list = [robot];
        return list;
    }
    readonly property int robotCount: robots.length
    readonly property var ms: st.modelStatus || null
    readonly property bool msConfigured: !!(ms && ms.configured === true)
    readonly property var plan: st.approvalPlan || (st.activeSession ? (st.activeSession.lastPlan || null) : null)
    readonly property var approvalForm: st.approvalForm || ({})
    readonly property var readyPlans: plan ? L.list(plan.plans).filter(function (p) { return p.status === "ready"; }) : []
    readonly property var motionActions: (plan && plan.safety) ? L.list(plan.safety.motionActions) : []
    readonly property var violations: (plan && plan.safety) ? L.list(plan.safety.violations) : []
    readonly property bool planBlocked: !!(plan && plan.safety && (plan.safety.approved === false || violations.length > 0))
    readonly property bool planFresh: !!(plan && plan.at && fmt.planFresh(plan.at))
    readonly property var planActions: host.buildActions()
    readonly property bool canConfirm: host.computeCanConfirm()
    readonly property bool sheetBusy: !!(
        (k === "connect" && st.connectBusy === true)
        || (k === "model" && st.modelSaving === true)
        || (k === "codeRepair" && st.codeRepair && st.codeRepair.busy === true)
        || (k === "execConfirm" && st.execConfirm && st.execConfirm.busy === true)
    )

    // 表单本地状态
    property string themeVal: "light"
    property string sshUserVal: "lemon"
    property string sshPortVal: "22"
    property int concVal: 3
    property string serverURLVal: "http://127.0.0.1:8790"
    property string repoPathVal: ""
    property string apiKeyVal: ""
    property bool showKeyVal: false
    property string baseUrlVal: "https://api.deepseek.com/anthropic"
    property string modelVal: "deepseek-flash[1m]"
    property bool showAdvVal: false
    property bool showConnectPwd: false

    readonly property real sheetW: k === "connect" ? 468
        : k === "settings" ? 600
        : k === "model" ? 640
        : k === "approval" ? 660
        : k === "control" ? 580
        : k === "artifact" ? 720
        : k === "codeRepair" ? 780
        : k === "execConfirm" ? 680
        : k === "caseDetail" ? 640 : 500
    readonly property real sheetH: k === "connect"
        ? Math.min(560, Math.max(250, ((bodyLoader.item && bodyLoader.item.preferredBodyHeight) ? bodyLoader.item.preferredBodyHeight : 300) + 114))
        : k === "settings" ? 600
        : k === "model" ? 600
        : k === "approval" ? 640
        : k === "control" ? 520
        : k === "artifact" ? 560
        : k === "codeRepair" ? 700
        : k === "execConfirm" ? 580
        : k === "caseDetail" ? 600 : 320
    width: parent && parent.parent ? Math.min(sheetW, Math.max(320, parent.parent.width - 24)) : sheetW
    height: parent && parent.parent ? Math.min(sheetH, Math.max(260, parent.parent.height - (bannerH + 24))) : sheetH

    onKChanged: host.initForKind()
    Component.onCompleted: host.initForKind()

    function initForKind() {
        var s = host.st.settings || {};
        host.themeVal = s.theme || "light";
        host.sshUserVal = s.sshUser || "lemon";
        host.sshPortVal = String(s.sshPort || 22);
        host.concVal = Number(s.concurrency || 3);
        host.serverURLVal = s.serverURL || "http://127.0.0.1:8790";
        host.repoPathVal = s.repoPath || "";
        var m = host.st.modelStatus || null;
        host.apiKeyVal = "";
        host.showKeyVal = false;
        host.baseUrlVal = (m && m.baseUrl) ? m.baseUrl : "https://api.deepseek.com/anthropic";
        host.modelVal = (m && m.model) ? m.model : "deepseek-flash[1m]";
        host.showAdvVal = false;
        host.showConnectPwd = false;
    }

    function buildActions() {
        var out = [];
        var rp = host.readyPlans || [];
        for (var i = 0; i < rp.length; i++) {
            var item = rp[i];
            var pb = L.list(item.playbook);
            for (var j = 0; j < pb.length; j++) {
                var step = pb[j];
                var action = step && step.action;
                if (!action) continue;
                var found = false;
                for (var q = 0; q < out.length; q++) if (out[q].action === action) { found = true; break; }
                if (!found) out.push({ action: action, note: step.note || "", component: item.title || item.unitId || "" });
            }
        }
        return out;
    }

    function computeCanConfirm() {
        if (!host.plan || host.planBlocked || !host.planFresh) return false;
        var f = host.approvalForm || {};
        if (!f.checked) return false;
        if (host.motionActions.length > 0) {
            var stop = String(f.stopPlan || "").replace(/^\s+|\s+$/g, "");
            return f.motionAck === true && stop.length >= 6;
        }
        return true;
    }

    function toneColor(name) {
        switch (name) {
        case "ok": case "success": return pal.ok;
        case "warn": case "amber": return pal.warn;
        case "fail": case "red": return pal.red;
        case "unknown": case "blue": return pal.blue;
        case "violet": return pal.violet;
        case "orange": return pal.orange;
        case "accent": return pal.accentFg;
        default: return pal.muted;
        }
    }

    function controlPhase() {
        var req = host.st.controlRequest || {};
        return req.phase || "baseline";
    }
    function controlTitle() {
        var p = host.controlPhase();
        if (p === "diff") return "批准这次控制读（识别）";
        if (p === "zero") return "批准这次控制读（零点）";
        return "批准这次控制读（基线）";
    }
    function confirmTone() {
        switch (host.k) {
        case "confirmStop": return "fail";
        default: return "warn";
        }
    }
    function confirmSymbol() {
        switch (host.k) {
        case "confirmStop": return "exclamationmark.triangle";
        case "confirmDisconnect": return "wifi.slash";
        case "confirmClearKey": return "trash";
        case "confirmResetSettings": return "arrow.counterclockwise";
        default: return "info.circle";
        }
    }
    function confirmLabel() {
        switch (host.k) {
        case "confirmStop": return host.motionExecuting ? "停止当前任务" : "停止本地进程";
        case "confirmDisconnect": return "断开";
        case "confirmClearKey": return "清除";
        case "confirmResetSettings": return "恢复默认";
        default: return "确认";
        }
    }
    function headTitle() {
        switch (host.k) {
        case "connect": return host.robotCount > 1 ? ("已连接 " + host.robotCount + " 台机器人") : "连接机器人";
        case "settings": return "设置";
        case "model": return "模型与 API Key";
        case "approval": return "确认执行修复？";
        case "control": return host.controlTitle();
        case "confirmStop": return host.motionExecuting ? "停止当前任务？" : "停止运行？";
        case "confirmDisconnect": return host.robotCount > 1 ? ("断开全部 " + host.robotCount + " 台机器人？") : "断开机器人？";
        case "confirmClearKey": return "清除内存密钥？";
        case "confirmResetSettings": return "恢复默认设置？";
        case "artifact": return fmt.fileName(host.st.artifactPath || "");
        case "caseDetail": return "知识库案例";
        case "codeRepair": return "学生代码修复与修改";
        case "execConfirm": return "高危命令 · 人工确认";
        default: return "";
        }
    }
    function headSub() {
        switch (host.k) {
        case "connect": return "";
        case "settings": return "偏好与本地服务信息";
        case "model": return "本地代理 · 流式对话 · 自主只读工具 + 动作提案";
        case "approval": return "真实执行 · 非安全演练";
        case "control": return "逐次批准 · 仅本次有效";
        case "confirmStop": return host.motionExecuting ? "将中止运动并停止本地任务" : "只停止本地进程";
        case "confirmDisconnect": return host.robotCount > 1 ? ("清除本次会话全部 " + host.robotCount + " 台机器人的地址") : "清除本次会话的机器人地址";
        case "confirmClearKey": return "API Key 只保存在进程内存";
        case "confirmResetSettings": return "主题、SSH 默认与并发";
        case "artifact": return String(host.st.artifactPath || "");
        case "caseDetail": return host.st.selectedCase ? String(host.st.selectedCase.id || "") : "";
        case "codeRepair": return "静态检查与动作帧分析 · 故障修复 / 按需求修改 · 备份写入";
        case "execConfirm": return "高风险命令 · 需现场确认后执行";
        default: return "";
        }
    }
    function headSymbol() {
        switch (host.k) {
        case "connect": return "wifi";
        case "settings": return "gearshape";
        case "model": return "sparkles";
        case "approval": return "bolt";
        case "control": return "lock";
        case "confirmStop": case "confirmDisconnect": case "confirmClearKey": case "confirmResetSettings": return host.confirmSymbol();
        case "artifact": return "doc.text";
        case "caseDetail": return "book";
        case "codeRepair": return "terminal";
        case "execConfirm": return "exclamationmark.triangle";
        default: return "info.circle";
        }
    }
    function headTone() {
        switch (host.k) {
        case "model": return "violet";
        case "codeRepair": return "violet";
        case "execConfirm": return "orange";
        case "approval": return "orange";
        case "control": return "orange";
        case "confirmStop": case "confirmDisconnect": case "confirmClearKey": case "confirmResetSettings": return host.confirmTone();
        default: return "accent";
        }
    }
    function bodyComponent() {
        switch (host.k) {
        case "connect": return connectBody;
        case "settings": return settingsBody;
        case "model": return modelBody;
        case "approval": return approvalBody;
        case "control": return controlBody;
        case "confirmStop": case "confirmDisconnect": case "confirmClearKey": case "confirmResetSettings": return confirmBody;
        case "artifact": return artifactBody;
        case "caseDetail": return caseDetailBody;
        case "codeRepair": return codeRepairBody;
        case "execConfirm": return execConfirmBody;
        default: return null;
        }
    }
    function confirmSheetOpen() {
        return host.k === "confirmStop" || host.k === "confirmDisconnect" || host.k === "confirmClearKey" || host.k === "confirmResetSettings";
    }
    function saveSettings() {
        app.save_settings_from_ui(host.themeVal, host.sshUserVal, host.sshPortVal, host.concVal, host.serverURLVal, host.repoPathVal);
        app.close_sheet();
    }
    function saveModel() {
        app.save_model_config(host.apiKeyVal, host.baseUrlVal, host.modelVal);
        host.apiKeyVal = "";
    }

    // 吞掉背景点击
    MouseArea { anchors.fill: parent }

    ShadowCard {
        anchors.fill: parent
        radius: 12
        fillColor: pal.bg
        strokeColor: pal.line
        strokeWidth: 1
        shadowOpacity: 0.18

        ColumnLayout {
            anchors.fill: parent
            spacing: 0

            // header
            Item {
                Layout.fillWidth: true
                Layout.preferredHeight: 63
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    spacing: 9
                    Rectangle {
                        width: 34; height: 34; radius: 8
                        Layout.alignment: Qt.AlignVCenter
                        color: Qt.rgba(host.toneColor(host.headTone()).r, host.toneColor(host.headTone()).g, host.toneColor(host.headTone()).b, 0.14)
                        Icon {
                            anchors.centerIn: parent
                            name: host.headSymbol()
                            color: host.toneColor(host.headTone())
                            size: 15
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 1
                        Text {
                            Layout.fillWidth: true
                            text: host.headTitle()
                            color: pal.text
                            font.pixelSize: 17
                            font.weight: Font.Bold
                            elide: Text.ElideRight
                        }
                        Text {
                            visible: text.length > 0
                            Layout.fillWidth: true
                            text: host.headSub()
                            color: pal.muted
                            font.pixelSize: 12
                            elide: Text.ElideMiddle
                        }
                    }
                    Btn {
                        text: ""
                        iconName: "xmark"
                        kind: "ghost"
                        small: true
                        enabled: !host.sheetBusy
                        onClicked: app.close_sheet()
                    }
                }
                Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    height: 1
                    color: pal.line
                }
            }

            // body
            Loader {
                id: bodyLoader
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                sourceComponent: host.bodyComponent()
                onLoaded: {
                    if (item) item.host = host;
                }
                Connections {
                    target: host
                    function onKChanged() {
                        if (bodyLoader.item) bodyLoader.item.host = host;
                    }
                }
            }

            // footer
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: footerCol.implicitHeight
                color: pal.panel
                ColumnLayout {
                    id: footerCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    spacing: 0
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 1
                        color: pal.line
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        Layout.leftMargin: 14
                        Layout.rightMargin: 14
                        Layout.topMargin: 10
                        Layout.bottomMargin: 10
                        spacing: 8

                        // connect
                        Btn {
                            visible: host.k === "connect" && host.robotCount > 0
                            text: host.robotCount > 1 ? "断开全部…" : "断开…"
                            kind: "danger"
                            small: true
                            onClicked: app.open_sheet("confirmDisconnect")
                        }
                        // settings
                        Btn {
                            visible: host.k === "settings"
                            text: "恢复默认"
                            kind: "danger"
                            small: true
                            onClicked: app.open_sheet("confirmResetSettings")
                        }
                        // model
                        Btn {
                            visible: host.k === "model" && host.ms && host.ms.memoryKeyActive === true
                            text: "清除内存密钥…"
                            kind: "danger"
                            small: true
                            onClicked: app.open_sheet("confirmClearKey")
                        }
                        Text {
                            visible: host.k === "model" && !(host.ms && host.ms.memoryKeyActive === true) && host.ms && host.ms.envAvailable === true
                            text: "环境变量密钥可用"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                        // approval
                        Text {
                            visible: host.k === "approval"
                            text: host.planActions.length + " 个动作 · " + host.readyPlans.length + " 个单元"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                        // control
                        Text {
                            visible: host.k === "control"
                            text: "只读刷新，不是运动"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                        // codeRepair：刷新本会话备份
                        Btn {
                            visible: host.k === "codeRepair"
                            text: "刷新备份"
                            kind: "ghost"
                            small: true
                            enabled: !(host.st.codeRepair && host.st.codeRepair.busy === true)
                                     && String((host.st.codeRepair && host.st.codeRepair.targetPath) || "").length > 0
                            onClicked: app.load_code_backups()
                        }
                        // artifact / caseDetail
                        Btn {
                            visible: host.k === "artifact"
                            text: "复制内容"
                            kind: "secondary"
                            small: true
                            onClicked: app.copy_to_pasteboard(host.st.artifactText || "")
                        }
                        Btn {
                            visible: host.k === "caseDetail"
                            text: "复制文件路径"
                            kind: "secondary"
                            small: true
                            onClicked: {
                                var item = host.st.selectedCase;
                                if (item) app.copy_to_pasteboard(item.file || item.id || "");
                            }
                        }

                        Item { Layout.fillWidth: true }

                        // 取消 / 关闭
                        Btn {
                            visible: host.k !== "artifact" && host.k !== "caseDetail" && host.k !== "codeRepair"
                            text: (host.k === "execConfirm" && host.st.execConfirm && (host.st.execConfirm.done === true || host.st.execConfirm.busy === true)) ? "关闭" : "取消"
                            kind: "secondary"
                            onClicked: app.close_sheet()
                        }
                        Btn {
                            visible: host.k === "artifact" || host.k === "caseDetail" || host.k === "codeRepair"
                            text: "关闭"
                            kind: host.k === "codeRepair" ? "secondary" : "ghost"
                            small: host.k === "codeRepair"
                            onClicked: app.close_sheet()
                        }

                        // primary actions
                        Btn {
                            visible: host.k === "connect"
                            text: {
                                if (host.st.connectBusy) return "连接中…";
                                if (host.robotCount === 0) return "连接";
                                var m = String(host.st.connectMode || (host.st.connectMultiMode === true ? "append" : "append_primary"));
                                if (m === "append") return "添加设备";
                                if (m === "replace") return "仅连接此设备";
                                return "连接并切换";
                            }
                            kind: "primary"
                            enabled: !host.st.connectBusy && !host.st.hasRunningRun
                            onClicked: app.connect_robot()
                        }
                        Btn {
                            visible: host.k === "settings"
                            text: "保存"
                            kind: "primary"
                            onClicked: host.saveSettings()
                        }
                        Btn {
                            visible: host.k === "model"
                            text: host.st.modelSaving ? "保存中…" : "保存并测试"
                            kind: "primary"
                            enabled: !host.st.modelSaving
                            onClicked: host.saveModel()
                        }
                        Btn {
                            visible: host.k === "execConfirm"
                            text: host.st.execConfirm && host.st.execConfirm.busy === true ? "执行中…"
                                  : (host.st.execConfirm && host.st.execConfirm.done === true ? "已执行" : "批准并执行")
                            kind: "amber"
                            enabled: !!(host.st.execConfirm
                                        && host.st.execConfirm.ack === true
                                        && host.st.execConfirm.busy !== true
                                        && host.st.execConfirm.done !== true)
                            onClicked: app.confirm_exec_command()
                        }
                        Btn {
                            visible: host.k === "approval"
                            text: "确认执行"
                            kind: "amber"
                            enabled: host.canConfirm
                            onClicked: app.confirm_approval()
                        }
                        Btn {
                            visible: host.k === "control"
                            text: "批准并读取"
                            kind: "amber"
                            enabled: host.st.controlChecked === true
                            onClicked: app.confirm_control()
                        }
                        Btn {
                            visible: host.confirmSheetOpen()
                            text: host.confirmLabel()
                            kind: host.confirmTone() === "fail" ? "danger" : "amber"
                            onClicked: app.perform_pending_confirmation()
                        }
                    }
                }
            }
        }
    }

    Component { id: connectBody; ConnectBody {} }
    Component { id: settingsBody; SettingsBody {} }
    Component { id: modelBody; ModelBody {} }
    Component { id: approvalBody; ApprovalBody {} }
    Component { id: controlBody; ControlBody {} }
    Component { id: confirmBody; ConfirmBody {} }
    Component { id: artifactBody; ArtifactBody {} }
    Component { id: caseDetailBody; CaseDetailBody {} }
    Component { id: codeRepairBody; CodeRepairBody {} }
    Component { id: execConfirmBody; ExecConfirmBody {} }
}
