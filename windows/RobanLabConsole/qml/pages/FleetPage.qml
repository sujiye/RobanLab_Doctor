import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Controls.Basic as Basic
import "../components"
import "../labels.js" as L

Item {
    id: root
    readonly property var st: app.stateStore.data
    readonly property var devices: st.fleetRobots || []
    readonly property var connectedRobots: {
        var a = st.activeSession;
        var list = a ? L.list(a.robots) : [];
        if (!list.length && a && a.robot) list = [a.robot];
        return list;
    }
    function isPrimaryConnected(rid, host) {
        if (!connectedRobots.length) return false;
        var p = connectedRobots[0];
        if (!p) return false;
        if (rid && (String(p.id || "") === rid || String(p.robotId || "") === rid)) return true;
        return !!(host && String(p.host || "") === host);
    }
    function isAlreadyConnected(rid, host) {
        for (var i = 0; i < connectedRobots.length; i++) {
            var r = connectedRobots[i];
            if (!r) continue;
            if (rid && (String(r.id || "") === rid || String(r.robotId || "") === rid)) return true;
            if (host && String(r.host || "") === host) return true;
        }
        return false;
    }
    readonly property bool busy: !!st.fleetBusy
    readonly property var summary: st.fleetSummary || ({})
    readonly property var result: st.fleetResult || ({})
    readonly property var proposal: result.candidate || null
    readonly property var batch: st.fleetBatch || null
    readonly property var failedBatchIds: {
        if (!root.batch || root.batch.status === "running") return [];
        var arr = [];
        var items = root.batch.items || [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i] || {};
            if (it.id && it.status && it.status !== "ok" && it.status !== "warn") arr.push(it.id);
        }
        return arr;
    }
    readonly property var summaryChips: {
        var s = root.summary || ({});
        var out = [];
        function add(label, val, tone) {
            if (val !== undefined && val !== null) out.push({ label: label, value: String(val), tone: tone });
        }
        add("总数", s.total, "muted");
        add("已检", s.checked, "blue");
        add("正常", s.healthy, "ok");
        if (s.limited !== undefined && s.limited !== null && Number(s.limited) > 0) add("局部受限", s.limited, "orange");
        add("注意", s.warn, "warn");
        add("异常", s.fail, "fail");
        add("不可达", s.unreachable, "fail");
        add("带隔离关节", s.withDisabledJoints, "orange");
        if (s.withManualFault !== undefined && s.withManualFault !== null && Number(s.withManualFault) > 0) add("待修故障", s.withManualFault, "fail");
        return out;
    }

    property var selected: []
    property bool changed: false
    property bool repairing: false
    property bool approvalChecked: false
    property string pendingDelete: ""
    property string secretText: ""

    property string newIdText: ""
    property string newHostText: ""
    property string newNameText: ""
    property string newModelText: ""
    property var newJoints: []

    readonly property var baseModelOptions: [
        { key: "", label: "未指定（自动识别）" },
        { key: "Roban 1.0", label: "Roban 1.0（一代机）" },
        { key: "Roban 2.0", label: "Roban 2.0（二代机）" }
    ]
    readonly property var editModelOptions: {
        var cur = root.cleanModel(root.editModel);
        var opts = root.baseModelOptions.slice();
        if (cur.length > 0 && cur !== "Roban 1.0" && cur !== "Roban 2.0") {
            opts.push({ key: cur, label: cur });
        }
        return opts;
    }

    function cleanModel(raw) {
        var s = String(raw || "").trim();
        if (!s || /^(unknown|none|null|n\/a|-|—)$/i.test(s)) return "";
        return s;
    }

    property string editingId: ""
    property string editHost: ""
    property string editName: ""
    property string editModel: ""
    property string editUser: ""
    property string editPort: ""
    property string editProxy: ""
    property string editNotes: ""
    property string editManualFaultNote: ""
    property var editJoints: []
    property var editSavedDisabledJoints: []
    property var editAbnormalJoints: []
    property var editRecheckJoints: []
    property var editManualPassedJoints: []
    property var editConfirmPickJoints: []

    property int seenRegisterToken: 0
    property int seenEditToken: 0
    property int seenManualPassToken: 0
    property string pendingFocusId: ""

    function overallLabel(r) {
        if (!r) return "未体检";
        var es = r.effectiveStatus;
        if (es && es.label) return String(es.label);
        var sc = r.lastSelfcheck || null;
        var lm = r.lastMotion || null;
        var disabled = L.list(r.disabledJointIds);
        var faultNote = String(r.manualFaultNote || "").trim();
        var scStale = !!(sc && sc.staleForCurrentHost === true);
        var scStatus = sc ? String(sc.status || "") : "";
        var lmVerdict = lm ? String(lm.verdict || "") : "";
        if (!scStale && scStatus === "unreachable") return "不可达";
        if ((!scStale && scStatus === "fail") || disabled.length >= 22 || lmVerdict === "abnormal" || L.list(lm && lm.abnormalJointIds).length > 0 || faultNote.length > 0) return "异常";
        if (scStale) return "已换址·待复检";
        if (lmVerdict === "recheck" || L.list(lm && lm.recheckJointIds).length > 0) return "需复检";
        if (sc && (scStatus === "warn" || scStatus === "unknown" || scStatus === "incomplete" || sc.criticalUnknown === true || L.list(sc.criticalUnknownIds).length > 0)) return scStatus === "warn" ? "注意" : "待复核";
        if (disabled.length > 0) return "局部受限";
        if (sc && !scStale && (scStatus === "ok" || scStatus === "pass")) return lmVerdict === "pass" ? "全部通过" : "自检通过";
        if (lmVerdict === "pass") return "运动通过·待自检";
        if (lm && Number(lm.testedCount || 0) > 0) return "验机中";
        return "未体检";
    }
    function overallTone(r) {
        if (!r) return "muted";
        var es = r.effectiveStatus;
        if (es && es.tone) return String(es.tone);
        var sc = r.lastSelfcheck || null;
        var lm = r.lastMotion || null;
        var disabled = L.list(r.disabledJointIds);
        var faultNote = String(r.manualFaultNote || "").trim();
        var scStale = !!(sc && sc.staleForCurrentHost === true);
        var scStatus = sc ? String(sc.status || "") : "";
        var lmVerdict = lm ? String(lm.verdict || "") : "";
        if (!scStale && (scStatus === "unreachable" || scStatus === "fail")) return "fail";
        if (disabled.length >= 22 || lmVerdict === "abnormal" || L.list(lm && lm.abnormalJointIds).length > 0 || faultNote.length > 0) return "fail";
        if (scStale || lmVerdict === "recheck" || L.list(lm && lm.recheckJointIds).length > 0) return "warn";
        if (sc && (scStatus === "warn" || scStatus === "unknown" || scStatus === "incomplete" || sc.criticalUnknown === true || L.list(sc.criticalUnknownIds).length > 0)) return "warn";
        if (disabled.length > 0) return "orange";
        if (sc && !scStale && (scStatus === "ok" || scStatus === "pass")) return "ok";
        if (lm && (lmVerdict === "pass" || Number(lm.testedCount || 0) > 0)) return "blue";
        return "muted";
    }
    function rowDetailText(r) {
        if (!r) return "";
        var parts = [];
        var sc = r.lastSelfcheck || null;
        var lm = r.lastMotion || null;
        if (sc && sc.staleForCurrentHost === true) parts.push("旧地址自检已过期");
        if (lm && lm.verdictLabel) {
            var mText = "运动 " + String(lm.verdictLabel);
            if (lm.testedCount !== undefined && lm.testedCount !== null) mText += " · 已测 " + String(lm.testedCount) + " 轴";
            parts.push(mText);
        } else if (sc && sc.staleForCurrentHost !== true && (sc.status === "ok" || sc.status === "pass")) {
            parts.push("待测运动");
        }
        return parts.join(" · ");
    }
    function jointText(ids) {
        var list = ids || [];
        if (!list.length) return "—";
        var out = [];
        for (var i = 0; i < list.length; i++) out.push("J" + list[i]);
        return out.join("、");
    }
    function hasJoint(list, jid) {
        var arr = list || [];
        for (var i = 0; i < arr.length; i++) if (Number(arr[i]) === Number(jid)) return true;
        return false;
    }
    function toggleJointIn(list, jid) {
        var out = [];
        var found = false;
        for (var i = 0; i < (list || []).length; i++) {
            var n = Number(list[i]);
            if (n === Number(jid)) { found = true; continue; }
            if (n >= 1 && n <= 22) out.push(n);
        }
        if (!found) out.push(Number(jid));
        out.sort(function(a, b) { return a - b; });
        return out;
    }
    function toggleSelected(id) {
        var next = [];
        var found = false;
        for (var i = 0; i < root.selected.length; i++) {
            if (String(root.selected[i]) === String(id)) { found = true; continue; }
            next.push(root.selected[i]);
        }
        if (!found) next.push(String(id));
        root.selected = next;
        root.changed = true;
        root.approvalChecked = false;
    }
    function allSelected() {
        return root.devices.length > 0 && root.selected.length === root.devices.length;
    }
    function toggleAll() {
        if (root.allSelected()) {
            root.selected = [];
        } else {
            var ids = [];
            for (var i = 0; i < root.devices.length; i++) ids.push(String(root.devices[i].id || ""));
            root.selected = ids;
        }
        root.changed = true;
        root.approvalChecked = false;
    }
    function selectedJson() {
        return JSON.stringify(root.selected);
    }
    function syncEditingMotionMeta() {
        if (!root.editingId) return;
        var list = L.list(root.devices);
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (r && String(r.id || "") === root.editingId) {
                root.editSavedDisabledJoints = L.list(r.disabledJointIds);
                var lm = r.lastMotion || null;
                root.editAbnormalJoints = L.list(lm && lm.abnormalJointIds);
                root.editRecheckJoints = L.list(lm && lm.recheckJointIds);
                root.editManualPassedJoints = L.list(lm && lm.manualPassedJointIds);
                return;
            }
        }
    }
    function startEdit(robot) {
        if (!robot) return;
        root.editingId = String(robot.id || "");
        root.editHost = String(robot.host || "");
        root.editName = String(robot.name || "");
        root.editModel = root.cleanModel(robot.model || (robot.lastSelfcheck && robot.lastSelfcheck.robotModel));
        root.editUser = String(robot.user || "lemon");
        root.editPort = String(robot.port || 22);
        root.editProxy = String(robot.proxy || "");
        root.editNotes = String(robot.notes || "");
        root.editManualFaultNote = String(robot.manualFaultNote || "");
        root.editJoints = L.list(robot.disabledJointIds).slice();
        root.editSavedDisabledJoints = L.list(robot.disabledJointIds);
        var lm = robot.lastMotion || null;
        root.editAbnormalJoints = L.list(lm && lm.abnormalJointIds);
        root.editRecheckJoints = L.list(lm && lm.recheckJointIds);
        root.editManualPassedJoints = L.list(lm && lm.manualPassedJointIds);
        root.editConfirmPickJoints = [];
    }
    function cancelEdit() {
        root.editingId = "";
        root.editManualFaultNote = "";
        root.editJoints = [];
        root.editSavedDisabledJoints = [];
        root.editAbnormalJoints = [];
        root.editRecheckJoints = [];
        root.editManualPassedJoints = [];
        root.editConfirmPickJoints = [];
    }
    function resetRegisterForm() {
        root.newIdText = "";
        root.newHostText = "";
        root.newNameText = "";
        root.newModelText = "";
        root.newJoints = [];
    }
    function submitRegister() {
        var payload = {
            id: String(root.newIdText || "").trim(),
            host: String(root.newHostText || "").trim(),
            name: String(root.newNameText || "").trim(),
            model: String(root.newModelText || "").trim(),
            disabledJointIds: L.list(root.newJoints).slice()
        };
        app.fleet_register(payload);
    }
    function submitEdit() {
        var payload = {
            id: root.editingId,
            host: String(root.editHost || "").trim(),
            name: String(root.editName || "").trim(),
            model: String(root.editModel || "").trim(),
            user: String(root.editUser || "").trim(),
            port: String(root.editPort || "").trim(),
            proxy: String(root.editProxy || "").trim(),
            notes: String(root.editNotes || "").trim(),
            manualFaultNote: String(root.editManualFaultNote || "").trim(),
            disabledJointIds: L.list(root.editJoints).slice()
        };
        app.fleet_save_robot(payload);
    }
    function submitManualPassJoints() {
        var picked = L.list(root.editConfirmPickJoints).filter(function(jid) { return !root.hasJoint(root.editSavedDisabledJoints, jid); });
        if (!root.editingId || !picked.length) return;
        app.fleet_manual_pass({ robotId: root.editingId, passJointIds: picked, revokeJointIds: [] });
    }
    function submitRevokeManualPassJoints() {
        var picked = L.list(root.editConfirmPickJoints).filter(function(jid) { return root.hasJoint(root.editManualPassedJoints, jid); });
        if (!root.editingId || !picked.length) return;
        app.fleet_manual_pass({ robotId: root.editingId, passJointIds: [], revokeJointIds: picked });
    }
    function reportRobot(rid) {
        root.cancelEdit();
        app.fleet_report(rid);
    }
    function goTestJoints() {
        var rid = String(root.editingId || "").trim();
        var host = String(root.editHost || "").trim();
        if (rid && !root.isPrimaryConnected(rid, host)) {
            if (root.isAlreadyConnected(rid, host)) {
                app.set_primary_robot(host || rid);
            } else if (!root.st.connectBusy && !root.st.hasRunningRun && root.connectedRobots.length < 8) {
                app.connect_saved_robot_mode(rid, "append_primary");
            }
        }
        app.navigate("motion");
    }
    function startCompare() {
        root.changed = false;
        root.repairing = false;
        root.approvalChecked = false;
        var ids = root.selectedJson();
        var pwd = root.secretText;
        root.secretText = "";
        app.fleet_action("compare", ids, "", pwd);
    }
    function startBatch(idsJson) {
        var pwd = root.secretText;
        root.secretText = "";
        app.fleet_batch(idsJson, pwd);
    }
    function startRepair() {
        if (!root.result.planId) return;
        root.repairing = true;
        root.approvalChecked = false;
        var pwd = root.secretText;
        root.secretText = "";
        app.fleet_action("repair", String(root.result.planId), "", pwd);
    }
    function applyPendingFocus() {
        if (!root.pendingFocusId) return;
        for (var i = 0; i < root.devices.length; i++) {
            if (String(root.devices[i].id || "") === root.pendingFocusId) {
                root.selected = [root.pendingFocusId];
                root.changed = false;
                root.pendingFocusId = "";
                return;
            }
        }
    }
    function handleTokens() {
        var rt = Number(root.st.fleetRegisterToken || 0);
        if (rt !== root.seenRegisterToken) {
            root.seenRegisterToken = rt;
            root.resetRegisterForm();
        }
        var et = Number(root.st.fleetEditToken || 0);
        if (et !== root.seenEditToken) {
            root.seenEditToken = et;
            root.cancelEdit();
        }
        var mt = Number(root.st.fleetManualPassToken || 0);
        if (mt !== root.seenManualPassToken) {
            root.seenManualPassToken = mt;
            root.editConfirmPickJoints = [];
        }
    }
    function batchStatusLabel(s) {
        if (s === "running") return "执行中";
        if (s === "completed") return "已完成";
        if (s === "failed") return "部分失败";
        if (s === "cancelled") return "已取消";
        return String(s || "—");
    }
    function itemStatusLabel(s) {
        if (s === "ok") return "正常";
        if (s === "warn") return "警告";
        if (s === "fail") return "故障";
        if (s === "error") return "出错";
        if (s === "unreachable") return "不可达";
        if (s === "running") return "检测中";
        if (s === "pending") return "排队中";
        if (s === "skipped_changed") return "已变更跳过";
        return String(s || "—");
    }
    readonly property var compareLabels: ({
        camera_chin: "下巴相机画面", chin_camera_node: "下巴相机节点", camera_color: "头部相机画面",
        expected_nodes: "预期节点", servo_temperature: "舵机温度", usb_cam_device: "相机 USB",
        battery_voltage: "电池电压", bodyhub_owner: "控制权", bodyhub_queues: "指令队列",
        dead_processes: "已退出进程", ros_master: "ROS 主节点", servo_scan: "舵机扫描", time_sync: "时钟同步"
    })

    Component.onCompleted: {
        root.seenRegisterToken = Number(root.st.fleetRegisterToken || 0);
        root.seenEditToken = Number(root.st.fleetEditToken || 0);
        root.seenManualPassToken = Number(root.st.fleetManualPassToken || 0);
        root.pendingFocusId = String(root.st.fleetFocusRobotId || "");
        if (Number(root.st.fleetOpenRequest || 0) > 0) app.chat_widget_consume_fleet_open();
        root.applyPendingFocus();
        app.fleet_load_list();
    }
    Connections {
        target: app
        function onStateChanged() {
            root.handleTokens();
            root.syncEditingMotionMeta();
            if (Number(root.st.fleetOpenRequest || 0) > 0) {
                root.pendingFocusId = String(root.st.fleetFocusRobotId || "");
                app.chat_widget_consume_fleet_open();
            }
            root.applyPendingFocus();
        }
    }

    ScrollView {
        id: scroll
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        contentHeight: contentCol.implicitHeight + 36
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
        Component.onCompleted: {
            if (contentItem && contentItem.boundsBehavior !== undefined) {
                contentItem.boundsBehavior = Flickable.StopAtBounds
                contentItem.boundsMovement = Flickable.StopAtBounds
            }
        }

        ColumnLayout {
            id: contentCol
            x: Math.max(18, (root.width - width) / 2)
            y: 18
            width: Math.min(1380, root.width - 36)
            spacing: 14

            PageHeader {
                Layout.fillWidth: true
                kicker: "LAB FLEET"
                title: "实验室台账"
                Row {
                    spacing: 8
                    Btn {
                        text: root.busy ? "刷新中…" : "刷新台账"
                        kind: "secondary"
                        enabled: !root.busy
                        onClicked: app.fleet_load_list()
                    }
                    Btn { text: "导出 Markdown"; kind: "ghost"; enabled: !root.busy; onClicked: app.fleet_export("md") }
                    Btn { text: "导出 CSV"; kind: "ghost"; enabled: !root.busy; onClicked: app.fleet_export("csv") }
                }
            }

            Flow {
                Layout.fillWidth: true
                spacing: 8
                visible: root.summaryChips.length > 0
                Repeater {
                    model: root.summaryChips
                    delegate: Rectangle {
                        required property var modelData
                        height: 28
                        width: sumLabel.implicitWidth + 18
                        radius: 14
                        color: pal.panelAlt
                        border.width: 0.8
                        border.color: pal.line
                        Text {
                            id: sumLabel
                            anchors.centerIn: parent
                            text: String(modelData.label || "") + " " + String(modelData.value || "")
                            color: pal.text
                            font.pixelSize: 13
                            font.family: "Consolas"
                        }
                    }
                }
            }

            // ---------------- 登记设备 ----------------
            PanelBox {
                Layout.fillWidth: true
                padding: 16
                spacing: 12
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Icon { name: "plus"; color: pal.muted; size: 14 }
                    Text { text: "登记设备"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: 10
                    ColumnLayout {
                        spacing: 4
                        Text { text: "编号 *"; color: pal.muted; font.pixelSize: 14 }
                        InputField {
                            Layout.preferredWidth: 136
                            Layout.minimumWidth: 136
                            text: root.newIdText
                            placeholder: "例如 R03"
                            mono: true
                            onEdited: function(t) { root.newIdText = t; }
                        }
                    }
                    ColumnLayout {
                        spacing: 4
                        Text { text: "地址（主机名 / IPv4）*"; color: pal.muted; font.pixelSize: 14 }
                        InputField {
                            Layout.preferredWidth: 200
                            Layout.minimumWidth: 200
                            text: root.newHostText
                            placeholder: "例如 192.0.2.13"
                            mono: true
                            onEdited: function(t) { root.newHostText = t; }
                        }
                    }
                    ColumnLayout {
                        spacing: 4
                        Text { text: "名称（可选）"; color: pal.muted; font.pixelSize: 14 }
                        InputField {
                            Layout.preferredWidth: 160
                            Layout.minimumWidth: 160
                            text: root.newNameText
                            placeholder: "例如 三号机"
                            onEdited: function(t) { root.newNameText = t; }
                        }
                    }
                    ColumnLayout {
                        spacing: 4
                        Text { text: "机型（可选）"; color: pal.muted; font.pixelSize: 14 }
                        SelectField {
                            Layout.preferredWidth: 190
                            Layout.minimumWidth: 190
                            options: root.baseModelOptions
                            currentKey: root.cleanModel(root.newModelText)
                            onPicked: function(k) { root.newModelText = k; }
                        }
                    }
                    ColumnLayout {
                        spacing: 4
                        Text { text: " "; color: "transparent"; font.pixelSize: 14 }
                        Btn {
                            text: root.busy ? "登记中…" : "登记设备"
                            kind: "primary"
                            enabled: !root.busy && String(root.newIdText || "").trim().length > 0 && String(root.newHostText || "").trim().length > 0
                            onClicked: root.submitRegister()
                        }
                    }
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: 5
                    Text {
                        text: "预设隔离关节"
                        color: pal.muted
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                        height: 26
                        verticalAlignment: Text.AlignVCenter
                    }
                    Repeater {
                        model: 22
                        delegate: Rectangle {
                            id: regChip
                            required property int index
                            readonly property int jid: index + 1
                            readonly property bool on: root.hasJoint(root.newJoints, regChip.jid)
                            width: 38
                            height: 26
                            radius: 5
                            color: regChip.on ? Qt.rgba(pal.orange.r, pal.orange.g, pal.orange.b, 0.14) : pal.panelAlt
                            border.width: regChip.on ? 1.2 : 0.8
                            border.color: regChip.on ? pal.orange : pal.line
                            Text {
                                anchors.centerIn: parent
                                text: "J" + regChip.jid
                                color: regChip.on ? pal.orange : pal.muted
                                font.pixelSize: 12
                                font.family: "Consolas"
                                font.weight: Font.DemiBold
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.newJoints = root.toggleJointIn(root.newJoints, regChip.jid)
                            }
                        }
                    }
                    Text {
                        height: 26
                        verticalAlignment: Text.AlignVCenter
                        text: L.list(root.newJoints).length > 0 ? ("已选：" + root.jointText(root.newJoints)) : "未预设隔离"
                        color: L.list(root.newJoints).length > 0 ? pal.orange : pal.muted
                        font.pixelSize: 13
                    }
                }
            }

            // ---------------- 设备台账 ----------------
            PanelBox {
                Layout.fillWidth: true
                padding: 16
                spacing: 12
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    Icon { name: "line.3.horizontal"; color: pal.muted; size: 14 }
                    Text { text: "设备台账"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                    Text {
                        text: root.selected.length > 0 ? ("已选 " + root.selected.length + " 台") : ("共 " + L.list(root.devices).length + " 台")
                        color: pal.muted
                        font.pixelSize: 13
                    }
                    Item { Layout.fillWidth: true }
                    Btn {
                        text: root.allSelected() ? "清空选择" : "全选"
                        kind: "ghost"
                        small: true
                        enabled: !root.busy && L.list(root.devices).length > 0
                        onClicked: root.toggleAll()
                    }
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: 10
                    InputField {
                        width: 230
                        text: root.secretText
                        placeholder: "临时 SSH 密码（对比/体检用）"
                        password: true
                        mono: true
                        onEdited: function(t) { root.secretText = t; }
                    }
                    Btn {
                        objectName: "fleetPageCompare"
                        text: "多机只读对比 (" + root.selected.length + ")"
                        kind: "secondary"
                        enabled: !root.busy && root.selected.length >= 2 && root.selected.length <= 20
                        onClicked: root.startCompare()
                    }
                    Btn {
                        text: root.selected.length > 0 ? ("批量体检所选 (" + root.selected.length + ")") : "批量体检全部"
                        kind: "primary"
                        enabled: !root.busy
                        onClicked: root.startBatch(root.selected.length > 0 ? root.selectedJson() : "")
                    }
                    Btn {
                        text: "安装公钥 (" + root.selected.length + ")"
                        kind: "secondary"
                        enabled: !root.busy && root.selected.length > 0
                        onClicked: {
                            var pwd = root.secretText;
                            root.secretText = "";
                            app.fleet_bootstrap_keys(root.selectedJson(), pwd);
                        }
                    }
                }
                Text {
                    visible: L.list(root.devices).length === 0
                    Layout.fillWidth: true
                    text: "暂无设备，请先在上方登记。"
                    color: pal.muted
                    font.pixelSize: 14
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 4
                    visible: root.devices.length > 0
                    Repeater {
                        model: root.devices
                        delegate: Rectangle {
                            id: deviceRow
                            required property var modelData
                            readonly property string rid: String(deviceRow.modelData.id || "")
                            readonly property bool checked: root.selected.indexOf(deviceRow.rid) >= 0
                            readonly property bool staleHost: !!(deviceRow.modelData.lastSelfcheck && deviceRow.modelData.lastSelfcheck.staleForCurrentHost === true)
                            Layout.fillWidth: true
                            implicitHeight: rowLayout.implicitHeight + 14
                            radius: 8
                            color: deviceRow.checked ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.08) : pal.panelAlt
                            border.width: 1
                            border.color: deviceRow.checked ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.45) : pal.line
                            RowLayout {
                                id: rowLayout
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 10
                                anchors.rightMargin: 10
                                spacing: 8
                                Rectangle {
                                    objectName: "fleetRowCheck-" + deviceRow.rid
                                    Layout.preferredWidth: 18
                                    Layout.minimumWidth: 18
                                    Layout.maximumWidth: 18
                                    Layout.preferredHeight: 18
                                    Layout.fillWidth: false
                                    radius: 4
                                    color: deviceRow.checked ? pal.accent : pal.panel
                                    border.width: 1
                                    border.color: deviceRow.checked ? pal.accent : pal.lineStrong
                                    Icon {
                                        visible: deviceRow.checked
                                        anchors.centerIn: parent
                                        name: "checkmark"
                                        color: pal.accentInk
                                        size: 10
                                    }
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: root.toggleSelected(deviceRow.rid)
                                    }
                                }
                                ColumnLayout {
                                    objectName: "fleetRowIdCol-" + deviceRow.rid
                                    Layout.preferredWidth: 142
                                    Layout.minimumWidth: 142
                                    Layout.maximumWidth: 142
                                    Layout.fillWidth: false
                                    spacing: 2
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 5
                                        Text {
                                            text: deviceRow.rid
                                            color: pal.text
                                            font.pixelSize: 15
                                            font.family: "Consolas"
                                            font.weight: Font.DemiBold
                                            Layout.maximumWidth: deviceRow.modelData.source === "connected" ? 68 : 142
                                            elide: Text.ElideRight
                                        }
                                        Pill {
                                            visible: deviceRow.modelData.source === "connected"
                                            text: "自动记住"
                                            tone: "muted"
                                            uppercase: false
                                        }
                                        Item { Layout.fillWidth: true }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: (deviceRow.modelData.name && deviceRow.modelData.name !== deviceRow.rid) ? String(deviceRow.modelData.name) : "—"
                                        color: pal.muted
                                        font.pixelSize: 13
                                        elide: Text.ElideRight
                                    }
                                }
                                ColumnLayout {
                                    objectName: "fleetRowHostCol-" + deviceRow.rid
                                    Layout.preferredWidth: 148
                                    Layout.minimumWidth: 148
                                    Layout.maximumWidth: 148
                                    Layout.fillWidth: false
                                    spacing: 2
                                    Text {
                                        Layout.fillWidth: true
                                        text: String(deviceRow.modelData.host || "—")
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.family: "Consolas"
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: String(deviceRow.modelData.user || "lemon") + " · 端口 " + String(deviceRow.modelData.port || 22)
                                              + (String(deviceRow.modelData.proxy || "").length > 0 ? (" · 代理 " + deviceRow.modelData.proxy) : "")
                                        color: pal.muted
                                        font.pixelSize: 12
                                        elide: Text.ElideRight
                                    }
                                }
                                ColumnLayout {
                                    objectName: "fleetRowModelCol-" + deviceRow.rid
                                    Layout.preferredWidth: 86
                                    Layout.minimumWidth: 86
                                    Layout.maximumWidth: 86
                                    Layout.fillWidth: false
                                    spacing: 2
                                    Text {
                                        Layout.fillWidth: true
                                        text: {
                                            var m = root.cleanModel(deviceRow.modelData.model || (deviceRow.modelData.lastSelfcheck && deviceRow.modelData.lastSelfcheck.robotModel));
                                            return m.length > 0 ? m : "—";
                                        }
                                        color: pal.text
                                        font.pixelSize: 13
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: L.list(deviceRow.modelData.disabledJointIds).length > 0 ? root.jointText(deviceRow.modelData.disabledJointIds) : "无隔离"
                                        color: L.list(deviceRow.modelData.disabledJointIds).length > 0 ? pal.orange : pal.muted
                                        font.pixelSize: 12
                                        font.family: "Consolas"
                                        elide: Text.ElideRight
                                    }
                                }
                                ColumnLayout {
                                    objectName: "fleetRowStatusCol-" + deviceRow.rid
                                    Layout.fillWidth: true
                                    Layout.minimumWidth: 160
                                    spacing: 3
                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: 8
                                        Item {
                                            Layout.preferredWidth: 114
                                            Layout.minimumWidth: 114
                                            Layout.maximumWidth: 114
                                            Layout.fillWidth: false
                                            implicitHeight: statusPill.implicitHeight
                                            Pill {
                                                id: statusPill
                                                anchors.left: parent.left
                                                anchors.verticalCenter: parent.verticalCenter
                                                maxTextWidth: 96
                                                text: root.overallLabel(deviceRow.modelData)
                                                tone: root.overallTone(deviceRow.modelData)
                                                uppercase: false
                                            }
                                        }
                                        Text {
                                            objectName: "fleetRowDetailText-" + deviceRow.rid
                                            Layout.fillWidth: true
                                            text: root.rowDetailText(deviceRow.modelData)
                                            color: deviceRow.staleHost ? pal.amber : pal.muted
                                            font.pixelSize: 13
                                            elide: Text.ElideRight
                                        }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        visible: String(deviceRow.modelData.manualFaultNote || "").trim().length > 0
                                        text: "故障说明：" + String(deviceRow.modelData.manualFaultNote || "").trim()
                                        color: pal.red
                                        font.pixelSize: 13
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        visible: String(deviceRow.modelData.notes || "").length > 0
                                        text: String(deviceRow.modelData.notes || "")
                                        color: pal.muted
                                        font.pixelSize: 12
                                        elide: Text.ElideRight
                                    }
                                }
                                Flow {
                                    objectName: "fleetRowActionCol-" + deviceRow.rid
                                    readonly property real colW: deviceRow.width < 910 ? 166 : 292
                                    Layout.preferredWidth: colW
                                    Layout.minimumWidth: colW
                                    Layout.maximumWidth: colW
                                    Layout.fillWidth: false
                                    spacing: 4
                                    Btn {
                                        readonly property bool isPrim: root.isPrimaryConnected(deviceRow.rid, String(deviceRow.modelData.host || ""))
                                        readonly property bool isConn: root.isAlreadyConnected(deviceRow.rid, String(deviceRow.modelData.host || ""))
                                        text: isPrim ? "当前主设备"
                                              : (isConn ? "设为主设备"
                                              : (root.connectedRobots.length > 0 ? "连接并切换" : "连接"))
                                        kind: isPrim ? "ghost" : (isConn ? "secondary" : "primary")
                                        small: true
                                        enabled: !isPrim && !root.busy && !root.st.connectBusy && !root.st.hasRunningRun && (isConn || root.connectedRobots.length < 8)
                                        onClicked: {
                                            if (isConn) app.set_primary_robot(deviceRow.rid);
                                            else app.connect_saved_robot_mode(deviceRow.rid, "append_primary");
                                        }
                                    }
                                    Btn {
                                        text: "查看报告"
                                        kind: "secondary"
                                        small: true
                                        enabled: !root.busy
                                        onClicked: root.reportRobot(deviceRow.rid)
                                    }
                                    Btn {
                                        text: "编辑"
                                        kind: "ghost"
                                        small: true
                                        enabled: !root.busy
                                        onClicked: root.startEdit(deviceRow.modelData)
                                    }
                                    Btn {
                                        text: "删除"
                                        kind: "ghost"
                                        small: true
                                        enabled: !root.busy
                                        onClicked: root.pendingDelete = deviceRow.rid
                                    }
                                }
                            }
                        }
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    visible: root.pendingDelete.length > 0
                    Text {
                        Layout.fillWidth: true
                        text: "确认从台账删除 " + root.pendingDelete + "？"
                        color: pal.red
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                    Btn {
                        text: "确认删除"
                        kind: "danger"
                        small: true
                        enabled: !root.busy
                        onClicked: {
                            var rid = root.pendingDelete;
                            root.pendingDelete = "";
                            root.selected = root.selected.filter(function(x) { return String(x) !== rid; });
                            app.fleet_delete(rid);
                        }
                    }
                    Btn { text: "取消"; kind: "ghost"; small: true; onClicked: root.pendingDelete = "" }
                }
            }

            // ---------------- 编辑设备 ----------------
            Rectangle {
                visible: root.editingId.length > 0
                Layout.fillWidth: true
                implicitHeight: editCol.implicitHeight + 32
                radius: 10
                color: pal.panelAlt
                border.width: 1
                border.color: pal.line
                ColumnLayout {
                    id: editCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 16
                    spacing: 12
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { name: "slider.horizontal.3"; color: pal.muted; size: 14 }
                        Text { text: "编辑设备 " + root.editingId; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                        Item { Layout.fillWidth: true }
                        Btn { text: "关闭"; kind: "ghost"; small: true; onClicked: root.cancelEdit() }
                    }
                    Flow {
                        Layout.fillWidth: true
                        spacing: 10
                        ColumnLayout {
                            spacing: 4
                            Text { text: "地址 *"; color: pal.muted; font.pixelSize: 14 }
                            InputField { Layout.preferredWidth: 190; Layout.minimumWidth: 190; text: root.editHost; mono: true; onEdited: function(t) { root.editHost = t; } }
                        }
                        ColumnLayout {
                            spacing: 4
                            Text { text: "名称"; color: pal.muted; font.pixelSize: 14 }
                            InputField { Layout.preferredWidth: 160; Layout.minimumWidth: 160; text: root.editName; onEdited: function(t) { root.editName = t; } }
                        }
                        ColumnLayout {
                            spacing: 4
                            Text { text: "机型"; color: pal.muted; font.pixelSize: 14 }
                            SelectField {
                                Layout.preferredWidth: 190
                                Layout.minimumWidth: 190
                                options: root.editModelOptions
                                currentKey: root.cleanModel(root.editModel)
                                onPicked: function(k) { root.editModel = k; }
                            }
                        }
                        ColumnLayout {
                            spacing: 4
                            Text { text: "SSH 用户"; color: pal.muted; font.pixelSize: 14 }
                            InputField { Layout.preferredWidth: 110; Layout.minimumWidth: 110; text: root.editUser; mono: true; onEdited: function(t) { root.editUser = t; } }
                        }
                        ColumnLayout {
                            spacing: 4
                            Text { text: "端口"; color: pal.muted; font.pixelSize: 14 }
                            InputField { Layout.preferredWidth: 84; Layout.minimumWidth: 84; text: root.editPort; mono: true; onEdited: function(t) { root.editPort = t; } }
                        }
                        ColumnLayout {
                            spacing: 4
                            Text { text: "代理（可留空）"; color: pal.muted; font.pixelSize: 14 }
                            InputField { Layout.preferredWidth: 160; Layout.minimumWidth: 160; text: root.editProxy; mono: true; onEdited: function(t) { root.editProxy = t; } }
                        }
                        ColumnLayout {
                            spacing: 4
                            Text { text: "备注"; color: pal.muted; font.pixelSize: 14 }
                            InputField { Layout.preferredWidth: 230; Layout.minimumWidth: 230; text: root.editNotes; onEdited: function(t) { root.editNotes = t; } }
                        }
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 4
                            Text { text: "整机故障说明（原话保留，非空即在总表标异常）"; color: pal.muted; font.pixelSize: 14 }
                            InputField {
                                Layout.fillWidth: true
                                text: root.editManualFaultNote
                                placeholder: "例如：下巴相机松动、线束接触不良、电池电压不稳（留空即无整机故障）"
                                onEdited: function(t) { root.editManualFaultNote = t; }
                            }
                        }
                        Btn {
                            Layout.alignment: Qt.AlignBottom
                            visible: String(root.editManualFaultNote || "").trim().length > 0
                            text: "已修复"
                            kind: "secondary"
                            enabled: !root.busy && String(root.editHost || "").trim().length > 0
                            onClicked: {
                                root.editManualFaultNote = "";
                                root.submitEdit();
                            }
                        }
                    }
                    Flow {
                        Layout.fillWidth: true
                        spacing: 5
                        Text {
                            text: "隔离关节（保存时整体替换）"
                            color: pal.muted
                            font.pixelSize: 13
                            font.weight: Font.DemiBold
                            height: 26
                            verticalAlignment: Text.AlignVCenter
                        }
                        Repeater {
                            model: 22
                            delegate: Rectangle {
                                id: editChip
                                required property int index
                                readonly property int jid: index + 1
                                readonly property bool on: root.editingId.length > 0 && root.hasJoint(root.editJoints, editChip.jid)
                                width: 38
                                height: 26
                                radius: 5
                                color: editChip.on ? Qt.rgba(pal.orange.r, pal.orange.g, pal.orange.b, 0.14) : pal.panel
                                border.width: editChip.on ? 1.2 : 0.8
                                border.color: editChip.on ? pal.orange : pal.line
                                Text {
                                    anchors.centerIn: parent
                                    text: "J" + editChip.jid
                                    color: editChip.on ? pal.orange : pal.muted
                                    font.pixelSize: 12
                                    font.family: "Consolas"
                                    font.weight: Font.DemiBold
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: root.editJoints = root.toggleJointIn(root.editJoints, editChip.jid)
                                }
                            }
                        }
                        Text {
                            height: 26
                            verticalAlignment: Text.AlignVCenter
                            text: L.list(root.editJoints).length > 0 ? root.jointText(root.editJoints) : "未隔离任何关节"
                            color: L.list(root.editJoints).length > 0 ? pal.orange : pal.muted
                            font.pixelSize: 13
                        }
                    }
                    Rectangle {
                        Layout.fillWidth: true
                        implicitHeight: manualPassCol.implicitHeight + 24
                        radius: 8
                        color: pal.panel
                        border.width: 0.8
                        border.color: pal.line
                        ColumnLayout {
                            id: manualPassCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 12
                            spacing: 8
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 3
                                    Text {
                                        text: "关节实测与人工确认正常"
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.weight: Font.DemiBold
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: "建议优先前往运动测试页做实机关节检测，测完自动回写台账；若现场已人工确认正常，也可在下方点选具体关节直接标记。"
                                        color: pal.muted
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                }
                                Btn {
                                    objectName: "fleetEditGoMotion"
                                    text: "去实测关节 →"
                                    kind: "primary"
                                    enabled: !root.busy && !root.st.connectBusy
                                    onClicked: root.goTestJoints()
                                }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 10
                                visible: L.list(root.editAbnormalJoints).length > 0 || L.list(root.editRecheckJoints).length > 0 || L.list(root.editManualPassedJoints).length > 0
                                Text {
                                    visible: L.list(root.editAbnormalJoints).length > 0
                                    text: "异常：" + root.jointText(root.editAbnormalJoints)
                                    color: pal.red
                                    font.pixelSize: 13
                                }
                                Text {
                                    visible: L.list(root.editRecheckJoints).length > 0
                                    text: "需复检：" + root.jointText(root.editRecheckJoints)
                                    color: pal.amber
                                    font.pixelSize: 13
                                }
                                Text {
                                    visible: L.list(root.editManualPassedJoints).length > 0
                                    text: "已人工确认：" + root.jointText(root.editManualPassedJoints)
                                    color: pal.ok
                                    font.pixelSize: 13
                                }
                            }
                            Flow {
                                Layout.fillWidth: true
                                spacing: 4
                                Repeater {
                                    model: 22
                                    delegate: Rectangle {
                                        id: mpChip
                                        required property int index
                                        readonly property int jid: index + 1
                                        readonly property bool isDisabled: root.hasJoint(root.editSavedDisabledJoints, mpChip.jid)
                                        readonly property bool isAbnormal: root.hasJoint(root.editAbnormalJoints, mpChip.jid)
                                        readonly property bool isRecheck: root.hasJoint(root.editRecheckJoints, mpChip.jid)
                                        readonly property bool isManualPass: root.hasJoint(root.editManualPassedJoints, mpChip.jid)
                                        readonly property bool picked: root.hasJoint(root.editConfirmPickJoints, mpChip.jid)
                                        width: 38
                                        height: 26
                                        radius: 5
                                        opacity: mpChip.isDisabled ? 0.45 : 1.0
                                        color: mpChip.picked
                                               ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.2)
                                               : (mpChip.isAbnormal
                                                  ? Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.14)
                                                  : (mpChip.isRecheck
                                                     ? Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.14)
                                                     : (mpChip.isManualPass
                                                        ? Qt.rgba(pal.ok.r, pal.ok.g, pal.ok.b, 0.14)
                                                        : pal.panelAlt)))
                                        border.width: mpChip.picked ? 1.5 : 0.8
                                        border.color: mpChip.picked
                                                      ? pal.accent
                                                      : (mpChip.isAbnormal ? pal.red : (mpChip.isRecheck ? pal.amber : (mpChip.isManualPass ? pal.ok : pal.line)))
                                        Text {
                                            anchors.centerIn: parent
                                            text: "J" + mpChip.jid
                                            color: mpChip.picked
                                                   ? pal.accent
                                                   : (mpChip.isAbnormal ? pal.red : (mpChip.isRecheck ? pal.amber : (mpChip.isManualPass ? pal.ok : pal.muted)))
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                            font.weight: Font.DemiBold
                                        }
                                        MouseArea {
                                            anchors.fill: parent
                                            enabled: !mpChip.isDisabled && !root.busy
                                            cursorShape: mpChip.isDisabled ? Qt.ArrowCursor : Qt.PointingHandCursor
                                            onClicked: root.editConfirmPickJoints = root.toggleJointIn(root.editConfirmPickJoints, mpChip.jid)
                                        }
                                    }
                                }
                            }
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 6
                                Btn {
                                    text: "确认所选关节正常 (" + L.list(root.editConfirmPickJoints).length + ")"
                                    kind: "secondary"
                                    small: true
                                    enabled: !root.busy && L.list(root.editConfirmPickJoints).length > 0
                                    onClicked: root.submitManualPassJoints()
                                }
                                Btn {
                                    readonly property int revokeCount: L.list(root.editConfirmPickJoints).filter(function(jid) { return root.hasJoint(root.editManualPassedJoints, jid); }).length
                                    visible: L.list(root.editManualPassedJoints).length > 0
                                    text: "撤销所选人工确认 (" + revokeCount + ")"
                                    kind: "ghost"
                                    small: true
                                    enabled: !root.busy && revokeCount > 0
                                    onClicked: root.submitRevokeManualPassJoints()
                                }
                                Item { Layout.fillWidth: true }
                            }
                        }
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10
                        Btn {
                            text: root.busy ? "保存中…" : "保存修改"
                            kind: "primary"
                            enabled: !root.busy && root.editHost.length > 0
                            onClicked: root.submitEdit()
                        }
                        Btn { text: "取消"; kind: "ghost"; onClicked: root.cancelEdit() }
                        Item { Layout.fillWidth: true }
                    }
                }
            }

            // ---------------- 批量体检 ----------------
            Rectangle {
                visible: root.batch !== null
                Layout.fillWidth: true
                implicitHeight: batchCol.implicitHeight + 32
                radius: 10
                color: pal.panel
                border.width: 1
                border.color: pal.line
                ColumnLayout {
                    id: batchCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 16
                    spacing: 8
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { name: "checkmark.circle"; color: pal.muted; size: 14 }
                        Text { text: "批量只读体检"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                        Item { Layout.fillWidth: true }
                        Btn {
                            visible: root.failedBatchIds.length > 0 && !root.busy
                            text: "重试失败项 (" + root.failedBatchIds.length + ")"
                            kind: "secondary"
                            onClicked: root.startBatch(JSON.stringify(root.failedBatchIds))
                        }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: root.batch ? ("批量体检 · " + root.batchStatusLabel(root.batch.status) + " · " + (root.batch.completed || 0) + "/" + (root.batch.total || 0)) : ""
                        color: pal.text
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                    }
                    Repeater {
                        model: root.batch ? L.list(root.batch.items) : []
                        delegate: Text {
                            required property var modelData
                            Layout.fillWidth: true
                            text: (modelData.id || "") + " · " + root.itemStatusLabel(modelData.status)
                                  + (modelData.error ? (" · " + modelData.error) : "")
                            color: modelData.status === "ok" ? pal.ok : (modelData.status === "warn" ? pal.amber : (modelData.status === "fail" || modelData.status === "error" || modelData.status === "unreachable" ? pal.red : pal.muted))
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }

            // ---------------- 多机只读对比结果 ----------------
            Rectangle {
                visible: root.changed || !!root.result.robots || root.repairing
                Layout.fillWidth: true
                implicitHeight: compareCol.implicitHeight + 32
                radius: 10
                color: pal.panel
                border.width: 1
                border.color: pal.line
                ColumnLayout {
                    id: compareCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 16
                    spacing: 8
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { name: "network"; color: pal.muted; size: 14 }
                        Text { text: "多机只读对比结果"; color: pal.text; font.pixelSize: 16; font.weight: Font.DemiBold }
                        Item { Layout.fillWidth: true }
                    }
                    Text {
                        Layout.fillWidth: true
                        wrapMode: Text.Wrap
                        color: pal.text
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        text: root.changed ? "选择已更改，请重新对比"
                            : (root.result.robots ? (L.list(root.result.robots).length + " 台设备 · " + L.list(root.result.matrix).length + " 项检查") : "对比结果")
                    }
                    Text {
                        Layout.fillWidth: true
                        visible: !root.changed && !!root.result.robots && String(root.result.reason || root.result.reportWarning || "").length > 0
                        text: String(root.result.reason || root.result.reportWarning || "")
                        color: pal.warn
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        visible: !root.changed && !!root.result.robots
                        Repeater {
                            model: !root.changed && root.result.robots ? L.list(root.result.matrix).filter(function(r) { return r.verdict !== "ok"; }) : []
                            delegate: Rectangle {
                                id: matrixRow
                                required property var modelData
                                Layout.fillWidth: true
                                implicitHeight: matrixCol.implicitHeight + 14
                                radius: 6
                                color: pal.panelAlt
                                ColumnLayout {
                                    id: matrixCol
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.top: parent.top
                                    anchors.margins: 8
                                    spacing: 3
                                    Text {
                                        Layout.fillWidth: true
                                        text: ({ isolated: "单机异常", common: "多机异常", unknown: "证据不足" }[matrixRow.modelData.verdict] || "差异")
                                              + " · " + (root.compareLabels[matrixRow.modelData.id] || matrixRow.modelData.id)
                                        color: pal.text
                                        font.pixelSize: 14
                                        font.weight: Font.DemiBold
                                        wrapMode: Text.Wrap
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: {
                                            var rm = matrixRow.modelData;
                                            var robots = L.list(root.result.robots);
                                            var vals = L.list(rm.values);
                                            var parts = [];
                                            for (var i = 0; i < vals.length && i < robots.length; i++) {
                                                var stVal = ({ ok: "正常", warn: "警告", fail: "失败", unknown: "未知", missing: "缺失" })[vals[i]] || String(vals[i]);
                                                parts.push(String(robots[i].id || "") + " " + stVal);
                                            }
                                            return parts.join("   ");
                                        }
                                        color: pal.muted
                                        font.pixelSize: 13
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }
                        }
                    }
                    Rectangle {
                        visible: !!root.proposal && !root.changed && !root.busy
                        Layout.fillWidth: true
                        implicitHeight: propCol.implicitHeight + 20
                        radius: 6
                        color: Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.08)
                        border.width: 1
                        border.color: Qt.rgba(pal.amber.r, pal.amber.g, pal.amber.b, 0.4)
                        ColumnLayout {
                            id: propCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 10
                            spacing: 8
                            Text {
                                Layout.fillWidth: true
                                text: root.proposal ? ("受控修复候选：" + String(root.proposal.robotId || "") + " · " + String(root.proposal.action || "")) : ""
                                color: pal.text
                                font.pixelSize: 14
                                font.weight: Font.DemiBold
                                wrapMode: Text.Wrap
                            }
                            Basic.CheckBox {
                                id: approvalCheck
                                text: root.proposal ? ("我已核对上述差异，批准在 " + String(root.proposal.robotId || "—") + " 上执行一次 " + String(root.proposal.action || "—")) : ""
                                checked: root.approvalChecked
                                onToggled: root.approvalChecked = checked
                                indicator: Rectangle {
                                    implicitWidth: 16
                                    implicitHeight: 16
                                    x: approvalCheck.leftPadding
                                    y: approvalCheck.height / 2 - height / 2
                                    radius: 4
                                    color: approvalCheck.checked ? pal.accent : pal.panel
                                    border.width: 1
                                    border.color: approvalCheck.checked ? pal.accent : pal.lineStrong
                                    Icon {
                                        visible: approvalCheck.checked
                                        anchors.centerIn: parent
                                        name: "checkmark"
                                        color: pal.accentInk
                                        size: 10
                                    }
                                }
                                contentItem: Text {
                                    leftPadding: parent.indicator.width + 8
                                    wrapMode: Text.Wrap
                                    color: pal.text
                                    font.pixelSize: 13
                                    text: approvalCheck.text
                                }
                            }
                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8
                                Btn {
                                    text: root.repairing ? "受控修复与复检中…" : "确认并复检"
                                    kind: "amber"
                                    enabled: root.approvalChecked && !!root.proposal && !root.changed && !root.busy
                                    onClicked: root.startRepair()
                                }
                                Item { Layout.fillWidth: true }
                            }
                        }
                    }
                }
            }

            Text {
                Layout.fillWidth: true
                visible: String(root.st.fleetMessage || "").length > 0
                text: String(root.st.fleetMessage || "")
                color: pal.muted
                font.pixelSize: 13
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
            }

            Item { Layout.preferredHeight: 8 }
        }
    }
}
