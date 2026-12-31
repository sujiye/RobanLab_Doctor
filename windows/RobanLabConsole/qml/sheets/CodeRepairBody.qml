import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Dialogs
import "../components"
import "../labels.js" as L
import "../pages/motionOverviewData.js" as OverviewData

ScrollView {
    id: scroll
    objectName: "codeRepairScroll"
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var cr: st.codeRepair || ({})
    readonly property var preview: (cr && cr.preview) ? cr.preview : null
    readonly property var applyData: (cr && cr.apply) ? cr.apply : null
    readonly property var rollback: (cr && cr.rollback) ? cr.rollback : null
    readonly property var pending: (cr && cr.pendingRollback) ? cr.pendingRollback : null
    readonly property var backups: L.list(cr ? cr.backups : null)
    readonly property var edits: L.list(cr ? cr.edits : null)
    readonly property var targets: L.list(cr ? cr.targets : null)
    readonly property var inspectBatch: L.list(cr ? cr.inspectBatch : null)
    readonly property var batchPreviews: L.list(cr ? cr.batchPreviews : null)
    readonly property var batchApplies: L.list(cr ? cr.batchApplies : null)
    readonly property bool generating: cr ? cr.generating === true : false
    property string manualPaths: ""
    readonly property bool robotConnected: {
        var a = st.activeSession;
        if (!a) return false;
        var list = (a.robots && a.robots.length) ? a.robots : [];
        if (!list.length && a.robot) list = [a.robot];
        return list.length > 0;
    }
    readonly property bool localPathWarning: {
        var tp = scroll.targetPath;
        var looksLocal = /^[A-Za-z]:[\\/]/.test(tp) || tp.indexOf("\\\\") === 0;
        if (!looksLocal) return false;
        if (scroll.requestedMode === "remote") return true;
        return scroll.requestedMode === "auto" && scroll.robotConnected;
    }
    readonly property bool hasPreview: preview !== null
    readonly property bool hasApply: applyData !== null
    readonly property bool hasRollback: rollback !== null
    readonly property bool hasPending: pending !== null
    readonly property bool busy: cr ? cr.busy === true : false
    readonly property string targetPath: cr ? String(cr.targetPath || "") : ""
    readonly property string resolvedMode: cr ? String(cr.resolvedMode || "") : ""
    readonly property string requestedMode: cr ? String(cr.requestedMode || "auto") : "auto"
    readonly property string taskMode: cr ? String(cr.taskMode || "repair") : "repair"
    readonly property string instruction: cr ? String(cr.instruction || "") : ""
    readonly property string robotAlias: cr ? String(cr.robot || "") : ""
    readonly property var connectedRobots: {
        var a = st.activeSession;
        var list = a ? L.list(a.robots) : [];
        if (!list.length && a && a.robot) list = [a.robot];
        return list;
    }
    readonly property bool showTargetRobotPicker: connectedRobots.length >= 2 && requestedMode !== "local"
    readonly property string selectedRobotKey: {
        var list = scroll.connectedRobots || [];
        if (!list.length) return "";
        var cur = scroll.robotAlias;
        if (!cur) return scroll.robotSelectorOf(list[0]);
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (!r) continue;
            if (cur === String(r.id || "") || cur === String(r.robotId || "") || cur === String(r.alias || "") || cur === String(r.host || "")) {
                return scroll.robotSelectorOf(r);
            }
        }
        return cur;
    }
    readonly property var robotChipOptions: {
        var list = scroll.connectedRobots || [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (!r) continue;
            var key = scroll.robotSelectorOf(r);
            var base = (r.id || r.robotId) ? String(r.id || r.robotId) : String(r.host || r.alias || "");
            out.push([key, i === 0 ? (base + " · 主设备") : base]);
        }
        return out;
    }
    readonly property var robotSelectOptions: {
        var list = scroll.connectedRobots || [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (!r) continue;
            var key = scroll.robotSelectorOf(r);
            var idText = (r.id || r.robotId) ? String(r.id || r.robotId) : "";
            var hostText = String(r.host || "");
            var label = idText ? (idText + " · " + hostText) : hostText;
            if (i === 0) label += "（主设备）";
            out.push({ key: key, label: label });
        }
        return out;
    }
    readonly property string targetRobotDisplay: {
        var list = scroll.connectedRobots || [];
        if (!list.length || scroll.requestedMode === "local") return "";
        var key = scroll.selectedRobotKey;
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (!r) continue;
            if (scroll.robotSelectorOf(r) === key) {
                var idText = (r.id || r.robotId) ? String(r.id || r.robotId) : "";
                var hostText = String(r.host || "");
                return idText ? (idText + " · " + hostText) : hostText;
            }
        }
        return scroll.robotAlias;
    }
    function robotSelectorOf(r) {
        if (!r) return "";
        return String(r.id || r.robotId || r.host || r.alias || "");
    }
    function pickTargetRobot(key) {
        var list = scroll.connectedRobots || [];
        var primaryKey = list.length > 0 ? scroll.robotSelectorOf(list[0]) : "";
        app.set_code_repair_field("robot", key === primaryKey ? "" : key);
    }
    readonly property var inspectResult: (cr && cr.inspectResult) ? cr.inspectResult : null
    readonly property var actionAnalysis: (cr && cr.actionAnalysis) ? cr.actionAnalysis : ((preview && preview.actionAnalysis) ? preview.actionAnalysis : ((inspectResult && inspectResult.actionAnalysis) ? inspectResult.actionAnalysis : null))
    readonly property var actionFindings: L.list(actionAnalysis ? actionAnalysis.findings : null)
    readonly property string errorText: cr ? String(cr.error || "") : ""
    readonly property string reason: cr ? String(cr.reason || "") : ""
    readonly property bool canApply: !!(preview && preview.canApply === true)
    readonly property var diffUnified: {
        if (!preview) return null;
        var d = preview.diff;
        if (!d || typeof d !== "object") return null;
        return d.unified ? String(d.unified) : null;
    }
    readonly property var diffLines: diffUnified ? diffUnified.split("\n") : []
    readonly property var delta: (applyData && applyData.delta && typeof applyData.delta === "object") ? applyData.delta : null
    readonly property var warningsList: L.list(preview ? preview.warnings : null)
    readonly property var applyWarnings: L.list(applyData ? applyData.warnings : null)
    clip: true
    contentWidth: availableWidth
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
    Component.onCompleted: {
        if (contentItem && contentItem.boundsBehavior !== undefined) {
            contentItem.boundsBehavior = Flickable.StopAtBounds
            contentItem.boundsMovement = Flickable.StopAtBounds
        }
    }

    function previewStatusLabel(s) {
        if (s === "ready") return "预检通过";
        if (s === "blocked_syntax") return "语法未通过";
        if (s === "blocked_forbidden") return "包含禁止调用";
        if (s === "blocked_motion_limit") return "动作安全拦截";
        return String(s || "预览");
    }
    function previewStatusTone(s) {
        if (s === "ready") return "ok";
        if (s === "blocked_syntax" || s === "blocked_forbidden" || s === "blocked_motion_limit") return "fail";
        return "muted";
    }
    function verificationLabel(s) {
        if (s === "static_verified") return "静态复测通过";
        if (s === "partial_motion_unverified") return "涉及运动待现场验证";
        if (s === "static_failed") return "复测未通过";
        return String(s || "已写入");
    }
    function verificationTone(s) {
        if (s === "static_verified") return "ok";
        if (s === "partial_motion_unverified") return "warn";
        if (s === "static_failed") return "fail";
        return "muted";
    }
    function syntaxLabel(syntax) {
        if (!syntax) return "";
        if (syntax.ok === true) return "通过";
        if (syntax.ok === false) {
            var line = (syntax.line !== undefined && syntax.line !== null) ? ("第 " + syntax.line + " 行：") : "";
            return "未通过 — " + line + (syntax.message || syntax.errorType || "");
        }
        return "未验证 — " + (syntax.message || syntax.errorType || "无法完成语法检查");
    }
    function diffColor(line) {
        if (!line) return pal.text;
        if (line.indexOf("+++") === 0 || line.indexOf("---") === 0) return pal.muted;
        if (line.charAt(0) === "+") return pal.ok;
        if (line.charAt(0) === "-") return pal.red;
        if (line.indexOf("@@") === 0) return pal.blue;
        return pal.text;
    }
    function baseName(path) {
        var text = String(path || "");
        var parts = text.split(/[\\/]/);
        return parts.length ? parts[parts.length - 1] : "";
    }
    function findingsOf(key) {
        if (!delta) return [];
        return L.list(delta[key]);
    }
    // ---------------------------------------------- 多文件检查/补丁展示辅助
    function inspectStatusLabel(it) {
        if (!it) return "";
        if (it.state === "pending") return "检查中…";
        if (it.state === "error") return "检查失败";
        if (it.status === "PASS") return "通过";
        if (it.status === "WARN") return "需关注";
        if (it.status === "FAIL") return "未通过";
        return String(it.status || "已完成");
    }
    function inspectStatusTone(it) {
        if (!it) return "muted";
        if (it.state === "pending") return "muted";
        if (it.state === "error") return "fail";
        if (it.status === "PASS") return "ok";
        if (it.status === "WARN") return "warn";
        if (it.status === "FAIL") return "fail";
        return "muted";
    }
    function inspectItemActive(it) {
        if (!it) return false;
        var tp = scroll.targetPath;
        return it.requestedPath === tp || it.targetPath === tp;
    }
    function inspectDoneCount() {
        var n = 0;
        for (var i = 0; i < scroll.inspectBatch.length; i++) {
            if (scroll.inspectBatch[i] && scroll.inspectBatch[i].state !== "pending") n += 1;
        }
        return n;
    }
    function inspectTally() {
        var pass = 0, warn = 0, fail = 0, err = 0;
        for (var i = 0; i < scroll.inspectBatch.length; i++) {
            var it = scroll.inspectBatch[i];
            if (!it || it.state === "pending") continue;
            if (it.state === "error") err += 1;
            else if (it.status === "FAIL") fail += 1;
            else if (it.status === "WARN") warn += 1;
            else if (it.status === "PASS") pass += 1;
        }
        return "通过 " + pass + " · 需关注 " + warn + " · 未通过 " + fail + (err > 0 ? (" · 失败 " + err) : "");
    }
    function inspectModeLabel(m) {
        if (m === "remote") return "远端";
        if (m === "local") return "本地";
        return "";
    }
    function batchItemDiffLines(it) {
        var p = it && it.preview ? it.preview : null;
        if (!p || !p.diff || typeof p.diff !== "object" || !p.diff.unified) return [];
        return String(p.diff.unified).split("\n");
    }
    function batchItemWarnings(it) {
        var p = it && it.preview ? it.preview : null;
        if (!p) return [];
        return L.list(p.warnings);
    }
    function batchItemStatusLabel(it) {
        if (!it) return "";
        if (it.state === "pending") return "生成中…";
        if (it.state === "error") return "生成失败";
        if (it.preview) return scroll.previewStatusLabel(it.preview.status);
        return "已生成";
    }
    function batchItemStatusTone(it) {
        if (!it) return "muted";
        if (it.state === "pending") return "muted";
        if (it.state === "error") return "fail";
        if (it.preview) return scroll.previewStatusTone(it.preview.status);
        return "muted";
    }
    function batchGeneratedCount() {
        var n = 0;
        for (var i = 0; i < scroll.batchPreviews.length; i++) {
            var it = scroll.batchPreviews[i];
            if (it && it.state !== "pending") n += 1;
        }
        return n;
    }
    function batchApplicableCount() {
        var n = 0;
        for (var i = 0; i < scroll.batchPreviews.length; i++) {
            var it = scroll.batchPreviews[i];
            if (it && it.state === "done" && it.planId && it.preview && it.preview.canApply === true) n += 1;
        }
        return n;
    }
    function batchTotals() {
        var ready = 0, blocked = 0, failed = 0, pending = 0;
        for (var i = 0; i < scroll.batchPreviews.length; i++) {
            var it = scroll.batchPreviews[i];
            if (!it) continue;
            if (it.state === "pending") pending += 1;
            else if (it.state === "error") failed += 1;
            else if (it.preview && it.preview.canApply === true && it.planId) ready += 1;
            else blocked += 1;
        }
        var parts = [];
        if (pending > 0) parts.push("生成中 " + pending);
        if (ready > 0) parts.push("可写入 " + ready);
        if (blocked > 0) parts.push("未通过预检 " + blocked);
        if (failed > 0) parts.push("失败 " + failed);
        return parts.join(" · ");
    }
    function batchApplyLabel() {
        if (scroll.busy && scroll.generating) return "正在逐文件生成补丁（" + scroll.batchGeneratedCount() + "/" + scroll.batchPreviews.length + "）…";
        if (scroll.busy && scroll.batchPreviews.length > 0) return "正在写入…";
        return "确认写入全部并静态复测（" + scroll.batchApplicableCount() + " 个）";
    }
    function applyStateLabel(a) {
        if (!a) return "";
        if (a.state === "pending") return "写入中…";
        if (a.state === "skipped") return "已跳过";
        if (a.state === "error") return "写入失败";
        if (a.apply) return scroll.verificationLabel(a.apply.verificationStatus);
        return "已写入";
    }
    function applyStateTone(a) {
        if (!a) return "muted";
        if (a.state === "pending" || a.state === "skipped") return "muted";
        if (a.state === "error") return "fail";
        if (a.apply) return scroll.verificationTone(a.apply.verificationStatus);
        return "ok";
    }
    function applyTally() {
        var ok = 0, err = 0, skip = 0, running = 0;
        for (var i = 0; i < scroll.batchApplies.length; i++) {
            var it = scroll.batchApplies[i];
            if (!it) continue;
            if (it.state === "done") ok += 1;
            else if (it.state === "error") err += 1;
            else if (it.state === "skipped") skip += 1;
            else running += 1;
        }
        return "成功 " + ok + " · 失败 " + err + " · 跳过 " + skip + (running > 0 ? (" · 写入中 " + running) : "");
    }

    ColumnLayout {
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        // ---------------------------------------------- 目标脚本与模式选择
        PanelBox {
            Layout.fillWidth: true
            padding: 12
            spacing: 8
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Icon {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: 2
                    name: "terminal"
                    color: pal.violet
                    size: 13
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2
                    Text { Layout.fillWidth: true; text: "目标脚本与任务模式"; color: pal.text; font.pixelSize: 13; font.weight: Font.Bold }
                    Text {
                        Layout.fillWidth: true
                        text: scroll.targetRobotDisplay.length > 0
                              ? ("目标设备：" + scroll.targetRobotDisplay + (scroll.robotAlias.length > 0 ? "（仅本次代码检查）" : "") + " · 本机脚本可浏览/拖入")
                              : "支持多文件：浏览选择、拖入文件或文件夹，也可手动输入/粘贴多行路径（远端脚本请输入机器人上的路径）"
                        color: pal.faint
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
                Pill {
                    Layout.alignment: Qt.AlignTop
                    visible: scroll.resolvedMode.length > 0
                    text: scroll.resolvedMode === "remote" ? "远端脚本" : "本地脚本"
                    tone: scroll.resolvedMode === "remote" ? "blue" : "muted"
                }
                Pill {
                    Layout.alignment: Qt.AlignTop
                    visible: scroll.edits.length > 0 && scroll.batchPreviews.length === 0
                    text: "替换 " + scroll.edits.length + " 处"
                    tone: "violet"
                }
            }

            // 目标脚本列表：支持拖入文件/文件夹、多文件、切换当前脚本
            Rectangle {
                id: targetZone
                objectName: "codeRepairTargetZone"
                Layout.fillWidth: true
                implicitHeight: targetZoneCol.implicitHeight + 20
                radius: 8
                color: targetDrop.containsDrag ? Qt.rgba(pal.accent.r, pal.accent.g, pal.accent.b, 0.10) : pal.panelAlt
                border.width: targetDrop.containsDrag ? 2 : 1
                border.color: targetDrop.containsDrag ? pal.accent : pal.line

                DropArea {
                    id: targetDrop
                    objectName: "codeRepairDropArea"
                    anchors.fill: parent
                    onEntered: function(drag) {
                        if (drag.hasUrls && !scroll.busy) drag.accept(Qt.CopyAction);
                        else drag.accepted = false;
                    }
                    onDropped: function(drop) {
                        if (!drop.hasUrls) return;
                        var urls = [];
                        for (var i = 0; i < drop.urls.length; i++) urls.push(String(drop.urls[i]));
                        app.add_code_repair_targets(urls);
                    }
                }

                ColumnLayout {
                    id: targetZoneCol
                    x: 10
                    y: 10
                    width: parent.width - 20
                    spacing: 6

                    Text {
                        visible: scroll.targets.length === 0
                        Layout.fillWidth: true
                        text: scroll.busy
                            ? "当前有代码任务进行中…"
                            : "尚未添加脚本：点击下方「浏览文件…」可一次多选，或把脚本文件 / 文件夹直接拖到这里。"
                        color: pal.muted
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                    Repeater {
                        model: scroll.targets
                        delegate: Rectangle {
                            id: targetRow
                            required property var modelData
                            required property int index
                            readonly property bool active: String(modelData) === scroll.targetPath
                            Layout.fillWidth: true
                            implicitHeight: targetRowCol.implicitHeight + 12
                            radius: 7
                            color: targetRow.active ? pal.panel : "transparent"
                            border.width: 1
                            border.color: targetRow.active ? pal.accent : pal.line

                            MouseArea {
                                anchors.fill: parent
                                enabled: !scroll.busy && !targetRow.active
                                cursorShape: Qt.PointingHandCursor
                                onClicked: app.select_code_repair_target(targetRow.modelData)
                            }
                            ColumnLayout {
                                id: targetRowCol
                                x: 8
                                y: 6
                                width: parent.width - 16
                                spacing: 2
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Icon {
                                        name: "doc.text"
                                        color: targetRow.active ? pal.accentFg : pal.muted
                                        size: 12
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: scroll.baseName(targetRow.modelData) || String(targetRow.modelData)
                                        color: pal.text
                                        font.pixelSize: 13
                                        font.weight: targetRow.active ? Font.DemiBold : Font.Normal
                                        elide: Text.ElideRight
                                    }
                                    Pill { visible: targetRow.active; text: "当前"; tone: "accent" }
                                    Btn {
                                        visible: !targetRow.active
                                        text: "设为当前"
                                        kind: "ghost"
                                        small: true
                                        enabled: !scroll.busy
                                        onClicked: app.select_code_repair_target(targetRow.modelData)
                                    }
                                    Btn {
                                        objectName: "codeRepairTargetRemove_" + targetRow.index
                                        text: "移除"
                                        kind: "ghost"
                                        small: true
                                        enabled: !scroll.busy
                                        onClicked: app.remove_code_repair_target(targetRow.modelData)
                                    }
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: String(targetRow.modelData)
                                    color: pal.faint
                                    font.pixelSize: 11
                                    font.family: "Consolas"
                                    elide: Text.ElideMiddle
                                }
                            }
                        }
                    }
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    objectName: "codeRepairBrowseBtn"
                    text: "浏览文件…"
                    iconName: "doc.on.doc"
                    kind: "secondary"
                    small: true
                    enabled: !scroll.busy
                    onClicked: codeFileDialog.open()
                }
                Btn {
                    objectName: "codeRepairBrowseDirBtn"
                    text: "浏览文件夹…"
                    kind: "secondary"
                    small: true
                    enabled: !scroll.busy
                    onClicked: codeFolderDialog.open()
                }
                Btn {
                    visible: scroll.targets.length > 0
                    text: "清空"
                    kind: "ghost"
                    small: true
                    enabled: !scroll.busy
                    onClicked: app.clear_code_repair_targets()
                }
                Item { Layout.fillWidth: true }
                Text {
                    visible: scroll.targets.length > 0
                    text: "已选 " + scroll.targets.length + " 个文件"
                    color: pal.faint
                    font.pixelSize: 12
                }
                SegmentChips {
                    options: [["auto", "自动"], ["local", "本地"], ["remote", "远端"]]
                    selection: scroll.requestedMode
                    onSelected: function (key) { app.set_code_repair_field("requestedMode", key) }
                }
            }

            // 手动输入/粘贴多行路径
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                TextAreaField {
                    id: manualPathField
                    objectName: "codeRepairManualPaths"
                    Layout.fillWidth: true
                    minHeight: 48
                    fontSize: 13
                    mono: true
                    enabled: !scroll.busy
                    text: scroll.manualPaths
                    placeholder: "手动输入或粘贴脚本路径（每行一个，可一次粘贴多个，也可用分号分隔），再点击「添加路径」"
                    onEdited: function (t) { scroll.manualPaths = t }
                }
                Btn {
                    objectName: "codeRepairAddPathsBtn"
                    text: "添加路径"
                    kind: "secondary"
                    small: true
                    enabled: !scroll.busy && scroll.manualPaths.trim().length > 0
                    onClicked: {
                        var text = scroll.manualPaths;
                        scroll.manualPaths = "";
                        app.add_code_repair_paths_text(text);
                    }
                }
            }

            Callout {
                visible: scroll.localPathWarning
                Layout.fillWidth: true
                tone: "warn"
                symbol: "exclamationmark.triangle"
                text: "当前模式会把目标当作机器人上的远端路径；检测到本机路径（盘符/网络共享），请把模式切换为「本地」后再检查或生成补丁。"
            }

            RowLayout {
                visible: scroll.showTargetRobotPicker
                objectName: "codeRepairRobotPickerRow"
                Layout.fillWidth: true
                spacing: 8
                Text {
                    text: "目标设备"
                    color: pal.muted
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                }
                SegmentChips {
                    visible: scroll.connectedRobots.length <= 4
                    enabled: !scroll.busy
                    opacity: scroll.busy ? 0.55 : 1.0
                    options: scroll.robotChipOptions
                    selection: scroll.selectedRobotKey
                    onSelected: function (key) { scroll.pickTargetRobot(key) }
                }
                SelectField {
                    visible: scroll.connectedRobots.length > 4
                    Layout.preferredWidth: 260
                    enabled: !scroll.busy
                    options: scroll.robotSelectOptions
                    currentKey: scroll.selectedRobotKey
                    onPicked: function (key) { scroll.pickTargetRobot(key) }
                }
                Item { Layout.fillWidth: true }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                SegmentChips {
                    options: [["repair", "故障修复"], ["modify", "按需求修改"]]
                    selection: scroll.taskMode
                    onSelected: function (key) { app.set_code_repair_field("taskMode", key) }
                }
                Item { Layout.fillWidth: true }
                Btn {
                    objectName: "codeRepairInspectBtn"
                    text: (scroll.busy && !scroll.generating && scroll.inspectBatch.length > 1 && scroll.inspectDoneCount() < scroll.inspectBatch.length)
                          ? "正在检查…"
                          : (scroll.targets.length > 1 ? ("只读检查（" + scroll.targets.length + " 个文件）") : "只读检查")
                    kind: "secondary"
                    small: true
                    enabled: !scroll.busy && scroll.targets.length > 0
                    onClicked: app.inspect_code_target()
                }
                Btn {
                    objectName: "codeRepairGenerateBtn"
                    text: scroll.generating === true
                          ? (scroll.targets.length > 1 ? ("逐文件生成中（" + scroll.batchGeneratedCount() + "/" + scroll.batchPreviews.length + "）…") : "生成中…")
                          : (scroll.targets.length > 1
                             ? (scroll.taskMode === "modify" ? ("AI 按需求生成补丁（" + scroll.targets.length + " 个文件）") : ("AI 生成修复补丁（" + scroll.targets.length + " 个文件）"))
                             : (scroll.taskMode === "modify" ? "AI 按需求生成补丁" : "AI 生成修复补丁"))
                    kind: "primary"
                    small: true
                    enabled: !scroll.busy && scroll.targets.length > 0
                    onClicked: app.generate_code_fix()
                }
            }
            TextAreaField {
                Layout.fillWidth: true
                minHeight: 52
                text: scroll.instruction
                placeholder: scroll.taskMode === "modify"
                    ? "描述具体修改需求，例如：把摇头幅度降到 ±20°、动作重复两次并在结束时打印完成日志"
                    : "可选：补充现场现象或报错信息，辅助定位软件参数或动作帧超限"
                onEdited: function (t) { app.set_code_repair_field("instruction", t) }
            }
            Text {
                visible: scroll.reason.length > 0
                Layout.fillWidth: true
                text: "补丁说明：" + scroll.reason
                color: pal.muted
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    visible: !scroll.hasApply && scroll.edits.length > 0 && scroll.batchPreviews.length === 0
                    text: "重新预览"
                    kind: "secondary"
                    small: true
                    enabled: !scroll.busy
                    onClicked: app.run_code_preview()
                }
                Item { Layout.fillWidth: true }
                Text {
                    Layout.fillWidth: true
                    horizontalAlignment: Text.AlignRight
                    text: "先预览代码差异与动作安全检查，确认写入前自动备份并执行静态复测。"
                    color: pal.faint
                    font.pixelSize: 11
                    wrapMode: Text.Wrap
                }
            }
        }

        // ---------------------------------------------- 多文件只读检查结果
        PanelBox {
            visible: scroll.inspectBatch.length > 0
            Layout.fillWidth: true
            padding: 12
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                SectionTitle { symbol: "magnifyingglass"; text: "只读检查结果" }
                Item { Layout.fillWidth: true }
                Pill {
                    visible: scroll.inspectDoneCount() > 0
                    text: scroll.inspectTally()
                    tone: "muted"
                }
                Pill {
                    visible: scroll.inspectBatch.length > 1
                    text: "共 " + scroll.inspectBatch.length + " 个文件"
                    tone: "muted"
                }
            }
            Repeater {
                model: scroll.inspectBatch
                delegate: Rectangle {
                    id: inspectRow
                    required property var modelData
                    required property int index
                    readonly property bool pending: modelData.state === "pending"
                    readonly property bool failed: modelData.state === "error"
                    readonly property bool active: scroll.inspectItemActive(modelData)
                    Layout.fillWidth: true
                    implicitHeight: inspectRowCol.implicitHeight + 14
                    radius: 7
                    color: inspectRow.active ? pal.panelAlt : "transparent"
                    border.width: 1
                    border.color: inspectRow.active ? pal.accent : pal.line

                    MouseArea {
                        anchors.fill: parent
                        enabled: !scroll.busy && !inspectRow.active
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.select_code_repair_target(inspectRow.modelData.requestedPath || inspectRow.modelData.targetPath)
                    }
                    ColumnLayout {
                        id: inspectRowCol
                        x: 8
                        y: 7
                        width: parent.width - 16
                        spacing: 2
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Spinner { visible: inspectRow.pending; size: 10; color: pal.accent }
                            Icon {
                                visible: !inspectRow.pending
                                name: inspectRow.failed ? "xmark.circle" : (inspectRow.modelData.status === "PASS" ? "checkmark.circle" : "exclamationmark.triangle")
                                color: inspectRow.failed ? pal.red : (inspectRow.modelData.status === "PASS" ? pal.ok : (inspectRow.modelData.status === "WARN" ? pal.warn : pal.red))
                                size: 11
                            }
                            Text {
                                Layout.fillWidth: true
                                text: scroll.baseName(inspectRow.modelData.targetPath || inspectRow.modelData.requestedPath) || String(inspectRow.modelData.requestedPath || "")
                                color: pal.text
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                                elide: Text.ElideRight
                            }
                            Pill {
                                visible: !inspectRow.pending && String(inspectRow.modelData.mode || "").length > 0
                                text: scroll.inspectModeLabel(inspectRow.modelData.mode)
                                tone: inspectRow.modelData.mode === "remote" ? "blue" : "muted"
                            }
                            Pill {
                                text: scroll.inspectStatusLabel(inspectRow.modelData)
                                tone: scroll.inspectStatusTone(inspectRow.modelData)
                            }
                            Pill {
                                visible: !inspectRow.pending && !inspectRow.failed && Number(inspectRow.modelData.blockingCount || 0) > 0
                                text: "阻塞 " + Number(inspectRow.modelData.blockingCount || 0)
                                tone: "fail"
                            }
                            Pill {
                                visible: !inspectRow.pending && !inspectRow.failed && Number(inspectRow.modelData.warningCount || 0) > 0
                                text: "提示 " + Number(inspectRow.modelData.warningCount || 0)
                                tone: "warn"
                            }
                            Pill {
                                visible: !inspectRow.pending && !inspectRow.failed && inspectRow.modelData.involvesMotion === true
                                text: "含运动调用"
                                tone: "blue"
                            }
                            Pill {
                                visible: inspectRow.active
                                text: "当前"
                                tone: "accent"
                            }
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(inspectRow.modelData.targetPath || inspectRow.modelData.requestedPath || "")
                            color: pal.faint
                            font.pixelSize: 11
                            font.family: "Consolas"
                            elide: Text.ElideMiddle
                        }
                        Text {
                            visible: inspectRow.failed
                            Layout.fillWidth: true
                            text: inspectRow.failed ? String(inspectRow.modelData.error || "检查失败") : ""
                            color: pal.red
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        Text {
                            visible: !inspectRow.pending && !inspectRow.failed && !!(inspectRow.modelData.syntax && inspectRow.modelData.syntax.ok === false)
                            Layout.fillWidth: true
                            text: {
                                var syn = inspectRow.modelData.syntax;
                                if (!syn) return "";
                                var line = (syn.line !== undefined && syn.line !== null) ? ("第 " + syn.line + " 行：") : "";
                                return "语法未通过 — " + line + (syn.message || syn.errorType || "");
                            }
                            color: pal.red
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }
            Text {
                visible: scroll.inspectBatch.length > 1
                Layout.fillWidth: true
                text: "点击任一文件行可切换「当前脚本」并查看其动作帧静态安全分析；多文件只读检查不会写入或运行任何脚本。"
                color: pal.faint
                font.pixelSize: 11
                wrapMode: Text.Wrap
            }
        }

        // ---------------------------------------------- 课程动作帧静态安全检查结果
        PanelBox {
            visible: scroll.actionAnalysis !== null && (scroll.actionFindings.length > 0 || Number((scroll.actionAnalysis && scroll.actionAnalysis.totalCalls) || 0) > 0)
            Layout.fillWidth: true
            padding: 12
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                SectionTitle { symbol: "shield"; text: "动作帧静态安全分析" }
                Item { Layout.fillWidth: true }
                Pill {
                    text: "调用 " + Number((scroll.actionAnalysis && scroll.actionAnalysis.totalCalls) || 0) + " 处 · " + Number((scroll.actionAnalysis && scroll.actionAnalysis.totalFrames) || 0) + " 帧"
                    tone: "muted"
                }
                Pill {
                    visible: Number((scroll.actionAnalysis && scroll.actionAnalysis.blockingCount) || 0) > 0
                    text: "阻断 " + Number((scroll.actionAnalysis && scroll.actionAnalysis.blockingCount) || 0) + " 项"
                    tone: "fail"
                }
                Pill {
                    visible: Number((scroll.actionAnalysis && scroll.actionAnalysis.blockingCount) || 0) === 0
                    text: "限位合规"
                    tone: "ok"
                }
            }
            Repeater {
                model: scroll.actionFindings.slice(0, 10)
                delegate: RowLayout {
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: 6
                    Pill {
                        text: (modelData.severity === "blocking" || modelData.severity === "error" || modelData.blocking === true) ? "阻断" : "提示"
                        tone: (modelData.severity === "blocking" || modelData.severity === "error" || modelData.blocking === true) ? "fail" : "warn"
                    }
                    Text {
                        Layout.preferredWidth: 44
                        text: (modelData.line !== undefined && modelData.line !== null) ? ("L" + modelData.line) : "—"
                        color: pal.muted
                        font.pixelSize: 11
                        font.family: "Consolas"
                    }
                    Text {
                        Layout.fillWidth: true
                        text: (modelData.jointId ? "J" + modelData.jointId + " " + OverviewData.jointShort(modelData.jointId) + " · " : "") + String(modelData.message || modelData.ruleId || "")
                        color: pal.text
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
            }
        }

        Callout {
            visible: scroll.errorText.length > 0
            Layout.fillWidth: true
            tone: "fail"
            symbol: "xmark.circle"
            text: scroll.errorText
        }

        RowLayout {
            visible: scroll.busy && !scroll.hasPreview && !scroll.hasApply
                     && scroll.batchPreviews.length === 0 && scroll.batchApplies.length === 0
                     && scroll.inspectBatch.length === 0
            Layout.fillWidth: true
            spacing: 8
            Spinner { size: 11; color: pal.accent }
            Text {
                text: scroll.generating ? "正在生成补丁预览…" : "正在只读检查并生成 Diff 预览…"
                color: pal.muted
                font.pixelSize: 13
            }
            Item { Layout.fillWidth: true }
        }

        // ---------------------------------------------- 多文件补丁预览
        ColumnLayout {
            visible: scroll.batchPreviews.length > 0
            Layout.fillWidth: true
            spacing: 10

            PanelBox {
                Layout.fillWidth: true
                padding: 12
                spacing: 8
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    SectionTitle { symbol: "sparkles"; text: "多文件补丁预览" }
                    Item { Layout.fillWidth: true }
                    Pill {
                        visible: scroll.batchTotals().length > 0
                        text: scroll.batchTotals()
                        tone: scroll.batchApplicableCount() > 0 ? "ok" : "muted"
                    }
                }
                Text {
                    Layout.fillWidth: true
                    text: "按目标列表顺序逐文件生成补丁；确认写入后将依次处理通过预检的文件，每个文件写入前自动备份并执行静态复测。"
                    color: pal.faint
                    font.pixelSize: 11
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        objectName: "codeRepairApplyAllBtn"
                        text: scroll.batchApplyLabel()
                        iconName: "checkmark.shield"
                        kind: "amber"
                        small: true
                        enabled: !scroll.busy && scroll.batchApplicableCount() > 0
                        onClicked: app.apply_code_repair()
                    }
                    Item { Layout.fillWidth: true }
                    Text {
                        visible: scroll.batchApplicableCount() === 0 && !scroll.busy
                        text: "没有可写入的补丁：请检查失败原因或重新生成。"
                        color: pal.faint
                        font.pixelSize: 11
                    }
                }
            }

            Repeater {
                model: scroll.batchPreviews
                delegate: PanelBox {
                    id: batchCard
                    required property var modelData
                    required property int index
                    readonly property var bp: (batchCard.modelData && batchCard.modelData.preview) ? batchCard.modelData.preview : null
                    readonly property bool pending: batchCard.modelData && batchCard.modelData.state === "pending"
                    readonly property bool failed: batchCard.modelData && batchCard.modelData.state === "error"
                    Layout.fillWidth: true
                    padding: 12
                    spacing: 6

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        Spinner { visible: batchCard.pending; size: 10; color: pal.accent }
                        Icon {
                            visible: !batchCard.pending
                            name: batchCard.failed ? "xmark.circle" : "doc.text"
                            color: batchCard.failed ? pal.red : pal.muted
                            size: 11
                        }
                        Text {
                            Layout.fillWidth: true
                            text: scroll.baseName((batchCard.modelData && (batchCard.modelData.targetPath || batchCard.modelData.requestedPath)) || "") || "脚本"
                            color: pal.text
                            font.pixelSize: 13
                            font.weight: Font.DemiBold
                            elide: Text.ElideRight
                        }
                        Pill {
                            visible: !batchCard.pending && batchCard.bp && String(batchCard.bp.mode || "").length > 0
                            text: scroll.inspectModeLabel(batchCard.bp ? batchCard.bp.mode : "")
                            tone: batchCard.bp && batchCard.bp.mode === "remote" ? "blue" : "muted"
                        }
                        Pill {
                            text: scroll.batchItemStatusLabel(batchCard.modelData)
                            tone: scroll.batchItemStatusTone(batchCard.modelData)
                        }
                    }
                    Text {
                        visible: !batchCard.pending
                        Layout.fillWidth: true
                        text: batchCard.pending ? "" : String((batchCard.modelData && (batchCard.modelData.requestedPath || batchCard.modelData.targetPath)) || "")
                        color: pal.faint
                        font.pixelSize: 11
                        font.family: "Consolas"
                        elide: Text.ElideMiddle
                    }
                    Text {
                        visible: batchCard.pending
                        Layout.fillWidth: true
                        text: "等待生成补丁预览…"
                        color: pal.muted
                        font.pixelSize: 12
                    }
                    Text {
                        visible: batchCard.failed
                        Layout.fillWidth: true
                        text: batchCard.failed ? String(batchCard.modelData.error || "生成失败") : ""
                        color: pal.red
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                    Text {
                        visible: !batchCard.pending && !batchCard.failed && String((batchCard.modelData && batchCard.modelData.reason) || "").length > 0
                        Layout.fillWidth: true
                        text: "补丁说明：" + String((batchCard.modelData && batchCard.modelData.reason) || "")
                        color: pal.muted
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                    RowLayout {
                        visible: batchCard.bp !== null
                        Layout.fillWidth: true
                        spacing: 14
                        Text {
                            text: {
                                var d = (batchCard.bp && batchCard.bp.diff) ? batchCard.bp.diff : {};
                                return "改动 +" + Number(d.added || 0) + " / -" + Number(d.removed || 0) + " 行（" + Number(d.hunks || 0) + " 处变更块）";
                            }
                            color: pal.muted
                            font.pixelSize: 12
                        }
                        Text {
                            visible: !!(batchCard.bp && batchCard.bp.preflightSyntax)
                            Layout.fillWidth: true
                            text: batchCard.bp ? ("语法预检：" + scroll.syntaxLabel(batchCard.bp.preflightSyntax)) : ""
                            color: (batchCard.bp && batchCard.bp.preflightSyntax && batchCard.bp.preflightSyntax.ok === false) ? pal.red : pal.muted
                            font.pixelSize: 12
                            elide: Text.ElideRight
                        }
                    }
                    Callout {
                        visible: batchCard.bp !== null && batchCard.bp.canApply !== true
                        Layout.fillWidth: true
                        tone: "fail"
                        symbol: "xmark.circle"
                        text: "当前补丁未通过预检，写入时会自动跳过。请让模型修正补丁后重新生成。"
                    }
                    Rectangle {
                        visible: scroll.batchItemDiffLines(batchCard.modelData).length > 0
                        Layout.fillWidth: true
                        implicitHeight: 27 + batchDiffFlick.height
                        radius: 7
                        color: pal.panelAlt
                        border.width: 1
                        border.color: pal.line
                        clip: true
                        Rectangle {
                            x: 10
                            y: 6
                            width: parent.width - 20
                            height: 15
                            color: "transparent"
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: "代码差异预览"
                                color: pal.muted
                                font.pixelSize: 11
                                font.weight: Font.DemiBold
                            }
                        }
                        Rectangle { x: 0; y: 26; width: parent.width; height: 1; color: pal.line }
                        Flickable {
                            id: batchDiffFlick
                            x: 0
                            y: 27
                            width: parent.width
                            height: Math.max(42, Math.min(scroll.batchItemDiffLines(batchCard.modelData).length * 16 + 10, 160))
                            contentWidth: Math.max(width, batchDiffCol.implicitWidth + 20)
                            contentHeight: batchDiffCol.implicitHeight + 10
                            clip: true
                            boundsBehavior: Flickable.StopAtBounds
                            boundsMovement: Flickable.StopAtBounds
                            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                            ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }
                            Column {
                                id: batchDiffCol
                                x: 10
                                y: 5
                                spacing: 0
                                Repeater {
                                    model: scroll.batchItemDiffLines(batchCard.modelData)
                                    delegate: Text {
                                        required property var modelData
                                        text: modelData && String(modelData).length > 0 ? String(modelData) : " "
                                        color: scroll.diffColor(String(modelData || ""))
                                        font.pixelSize: 12
                                        font.family: "Consolas"
                                    }
                                }
                            }
                        }
                    }
                    Repeater {
                        model: scroll.batchItemWarnings(batchCard.modelData)
                        delegate: Callout {
                            required property var modelData
                            Layout.fillWidth: true
                            tone: "warn"
                            symbol: "exclamationmark.triangle"
                            text: String(modelData)
                        }
                    }
                }
            }
        }

        // ---------------------------------------------- 补丁预览
        ColumnLayout {
            visible: scroll.hasPreview && !scroll.hasApply
            Layout.fillWidth: true
            spacing: 10

            PanelBox {
                Layout.fillWidth: true
                padding: 12
                spacing: 8
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    SectionTitle { symbol: "eye"; text: "补丁预览" }
                    Item { Layout.fillWidth: true }
                    Pill {
                        text: scroll.preview ? scroll.previewStatusLabel(scroll.preview.status) : ""
                        tone: scroll.preview ? scroll.previewStatusTone(scroll.preview.status) : "muted"
                    }
                }
                KVRow {
                    Layout.fillWidth: true; key: "文件"; mono: true
                    value: scroll.preview ? String(scroll.preview.targetPath || scroll.targetPath) : scroll.targetPath
                }
                KVRow {
                    Layout.fillWidth: true; key: "改动"
                    value: {
                        if (!scroll.preview) return "";
                        var d = scroll.preview.diff || {};
                        return "+" + Number(d.added || 0) + " / -" + Number(d.removed || 0)
                            + " 行（" + Number(d.hunks || 0) + " 处变更块）";
                    }
                }
                KVRow {
                    Layout.fillWidth: true; key: "语法预检"
                    visible: !!(scroll.preview && scroll.preview.preflightSyntax)
                    value: scroll.preview ? scroll.syntaxLabel(scroll.preview.preflightSyntax) : ""
                }
                Repeater {
                    model: scroll.warningsList
                    delegate: Callout {
                        required property var modelData
                        Layout.fillWidth: true
                        tone: "warn"
                        symbol: "exclamationmark.triangle"
                        text: String(modelData)
                    }
                }
                Callout {
                    visible: !scroll.canApply
                    Layout.fillWidth: true
                    tone: "fail"
                    symbol: "xmark.circle"
                    text: "当前补丁未通过预检，服务端会拒绝写入。请重新检查文件或让模型修正补丁。"
                }
            }

            // Unified Diff
            Rectangle {
                visible: scroll.diffLines.length > 0
                Layout.fillWidth: true
                implicitHeight: 31 + diffFlick.height
                radius: 8
                color: pal.panelAlt
                border.width: 1
                border.color: pal.line
                clip: true

                RowLayout {
                    x: 10
                    y: 7
                    width: parent.width - 20
                    height: 16
                    spacing: 6
                    Icon { name: "doc.text"; color: pal.muted; size: 10 }
                    Text {
                        text: "代码差异预览"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Item { Layout.fillWidth: true }
                    Text { text: "+ 新增 / - 删除"; color: pal.muted; font.pixelSize: 11 }
                }
                Rectangle {
                    x: 0; y: 30
                    width: parent.width
                    height: 1
                    color: pal.line
                }
                Flickable {
                    id: diffFlick
                    x: 0
                    y: 31
                    width: parent.width
                    height: Math.max(52, Math.min(diffCol.implicitHeight + 10, 280))
                    contentWidth: Math.max(width, diffCol.implicitWidth + 20)
                    contentHeight: diffCol.implicitHeight + 10
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    boundsMovement: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                    ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }
                    Column {
                        id: diffCol
                        x: 10
                        y: 5
                        spacing: 0
                        Repeater {
                            model: scroll.diffLines
                            delegate: Text {
                                required property var modelData
                                text: modelData && String(modelData).length > 0 ? String(modelData) : " "
                                color: scroll.diffColor(String(modelData || ""))
                                font.pixelSize: 12
                                font.family: "Consolas"
                            }
                        }
                    }
                }
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    text: "确认写入并静态复测"
                    iconName: "checkmark.shield"
                    kind: "amber"
                    small: true
                    enabled: !scroll.busy && scroll.canApply
                    onClicked: app.apply_code_repair()
                }
                Item { Layout.fillWidth: true }
            }
        }

        // ---------------------------------------------- 多文件写入结果
        PanelBox {
            visible: scroll.batchApplies.length > 0
            Layout.fillWidth: true
            padding: 12
            spacing: 8
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                SectionTitle { symbol: "checkmark.shield"; text: "多文件写入结果" }
                Item { Layout.fillWidth: true }
                Pill {
                    text: scroll.applyTally()
                    tone: scroll.batchApplies.length > 0 ? scroll.applyStateTone(scroll.batchApplies[scroll.batchApplies.length - 1]) : "muted"
                }
            }
            Text {
                Layout.fillWidth: true
                text: "写入后只做静态复测，不会自动运行脚本或让机器人运动；请现场人工验证后再运行。"
                color: pal.faint
                font.pixelSize: 11
                wrapMode: Text.Wrap
            }
            Repeater {
                model: scroll.batchApplies
                delegate: Rectangle {
                    id: applyRow
                    required property var modelData
                    required property int index
                    readonly property var ad: (applyRow.modelData && applyRow.modelData.apply) ? applyRow.modelData.apply : null
                    readonly property bool pending: applyRow.modelData && applyRow.modelData.state === "pending"
                    Layout.fillWidth: true
                    implicitHeight: applyRowCol.implicitHeight + 14
                    radius: 7
                    color: "transparent"
                    border.width: 1
                    border.color: pal.line

                    ColumnLayout {
                        id: applyRowCol
                        x: 8
                        y: 7
                        width: parent.width - 16
                        spacing: 2
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Spinner { visible: applyRow.pending; size: 10; color: pal.accent }
                            Icon {
                                visible: !applyRow.pending
                                name: ((applyRow.ad && applyRow.ad.autoRolledBack === true) || (applyRow.modelData && applyRow.modelData.state !== "done")) ? "xmark.circle" : "checkmark.circle"
                                color: (applyRow.modelData && applyRow.modelData.state === "done" && !(applyRow.ad && applyRow.ad.autoRolledBack === true)) ? pal.ok
                                     : ((applyRow.modelData && applyRow.modelData.state === "skipped") ? pal.muted : pal.red)
                                size: 11
                            }
                            Text {
                                Layout.fillWidth: true
                                text: scroll.baseName((applyRow.modelData && (applyRow.modelData.targetPath || applyRow.modelData.requestedPath)) || "") || "脚本"
                                color: pal.text
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                                elide: Text.ElideRight
                            }
                            Pill {
                                visible: applyRow.ad && String(applyRow.ad.mode || "").length > 0
                                text: scroll.inspectModeLabel(applyRow.ad ? applyRow.ad.mode : "")
                                tone: applyRow.ad && applyRow.ad.mode === "remote" ? "blue" : "muted"
                            }
                            Pill {
                                text: scroll.applyStateLabel(applyRow.modelData)
                                tone: scroll.applyStateTone(applyRow.modelData)
                            }
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String((applyRow.modelData && (applyRow.modelData.targetPath || applyRow.modelData.requestedPath)) || "")
                            color: pal.faint
                            font.pixelSize: 11
                            font.family: "Consolas"
                            elide: Text.ElideMiddle
                        }
                        Text {
                            visible: applyRow.ad !== null && applyRow.ad.autoRolledBack === true
                            Layout.fillWidth: true
                            text: applyRow.ad && applyRow.ad.autoRolledBack === true ? "静态复测未通过，已自动回滚到备份。" : ""
                            color: pal.warn
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        Text {
                            visible: applyRow.ad !== null && String(applyRow.ad.backupPath || "").length > 0
                            Layout.fillWidth: true
                            text: applyRow.ad ? ("备份：" + String(applyRow.ad.backupPath || "")) : ""
                            color: pal.faint
                            font.pixelSize: 11
                            font.family: "Consolas"
                            elide: Text.ElideMiddle
                        }
                        Text {
                            visible: applyRow.modelData && applyRow.modelData.state !== "done" && applyRow.modelData.state !== "pending" && String(applyRow.modelData.error || "").length > 0
                            Layout.fillWidth: true
                            text: applyRow.modelData ? String(applyRow.modelData.error || "") : ""
                            color: (applyRow.modelData && applyRow.modelData.state === "skipped") ? pal.muted : pal.red
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }
        }

        // ---------------------------------------------- 写入结果
        PanelBox {
            visible: scroll.hasApply
            Layout.fillWidth: true
            padding: 12
            spacing: 8

            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                SectionTitle { symbol: "checkmark.shield"; text: "写入结果" }
                Item { Layout.fillWidth: true }
                Pill {
                    text: scroll.applyData ? scroll.verificationLabel(scroll.applyData.verificationStatus) : ""
                    tone: scroll.applyData ? scroll.verificationTone(scroll.applyData.verificationStatus) : "muted"
                }
            }
            Callout {
                visible: scroll.applyData !== null && (scroll.applyData.autoRolledBack === true || scroll.applyData.status === "rolled_back_after_verify_fail")
                Layout.fillWidth: true
                tone: "warn"
                symbol: "arrow.counterclockwise"
                text: "静态复测未通过，已自动回滚到备份。"
            }
            KVRow {
                Layout.fillWidth: true; key: "文件"; mono: true
                value: scroll.applyData ? String(scroll.applyData.targetPath || scroll.targetPath) : scroll.targetPath
            }
            KVRow {
                Layout.fillWidth: true; key: "备份"; mono: true
                value: scroll.applyData ? String(scroll.applyData.backupPath || "—") : "—"
            }
            KVRow {
                Layout.fillWidth: true; key: "阻塞项"
                visible: scroll.delta !== null
                value: scroll.delta ? (String(scroll.delta.beforeBlockingCount || 0) + " → " + String(scroll.delta.afterBlockingCount || 0)) : ""
            }

            // 已消除 / 仍存在阻塞项 / 新增发现
            ColumnLayout {
                visible: scroll.findingsOf("fixedFindings").length > 0
                Layout.fillWidth: true
                spacing: 3
                Text { text: "已消除"; color: pal.ok; font.pixelSize: 12; font.weight: Font.DemiBold }
                Repeater {
                    model: scroll.findingsOf("fixedFindings")
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 5
                        Text {
                            Layout.preferredWidth: 36
                            text: (modelData.line !== undefined && modelData.line !== null) ? ("L" + modelData.line) : "—"
                            color: pal.muted
                            font.pixelSize: 12
                            font.family: "Consolas"
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(modelData.message || modelData.id || "")
                            color: pal.text
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }
            ColumnLayout {
                visible: scroll.findingsOf("remainingBlocking").length > 0
                Layout.fillWidth: true
                spacing: 3
                Text { text: "仍存在阻塞项"; color: pal.red; font.pixelSize: 12; font.weight: Font.DemiBold }
                Repeater {
                    model: scroll.findingsOf("remainingBlocking")
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 5
                        Text {
                            Layout.preferredWidth: 36
                            text: (modelData.line !== undefined && modelData.line !== null) ? ("L" + modelData.line) : "—"
                            color: pal.muted
                            font.pixelSize: 12
                            font.family: "Consolas"
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(modelData.message || modelData.id || "")
                            color: pal.text
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }
            ColumnLayout {
                visible: scroll.findingsOf("newFindings").length > 0
                Layout.fillWidth: true
                spacing: 3
                Text { text: "新增发现"; color: pal.warn; font.pixelSize: 12; font.weight: Font.DemiBold }
                Repeater {
                    model: scroll.findingsOf("newFindings")
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 5
                        Text {
                            Layout.preferredWidth: 36
                            text: (modelData.line !== undefined && modelData.line !== null) ? ("L" + modelData.line) : "—"
                            color: pal.muted
                            font.pixelSize: 12
                            font.family: "Consolas"
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(modelData.message || modelData.id || "")
                            color: pal.text
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                    }
                }
            }

            Repeater {
                model: scroll.applyWarnings
                delegate: Callout {
                    required property var modelData
                    Layout.fillWidth: true
                    tone: "warn"
                    symbol: "exclamationmark.triangle"
                    text: String(modelData)
                }
            }
        }

        // ---------------------------------------------- 回滚结果
        PanelBox {
            visible: scroll.hasRollback
            Layout.fillWidth: true
            padding: 12
            spacing: 8
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                SectionTitle { symbol: "arrow.counterclockwise"; text: "回滚结果" }
                Item { Layout.fillWidth: true }
                Pill { text: "已回滚"; tone: "ok" }
            }
            KVRow {
                Layout.fillWidth: true; key: "文件"; mono: true
                value: scroll.rollback ? String(scroll.rollback.targetPath || scroll.targetPath) : scroll.targetPath
            }
            KVRow {
                Layout.fillWidth: true; key: "来源备份"; mono: true
                value: scroll.rollback ? String(scroll.rollback.backupPath || "—") : "—"
            }
            KVRow {
                Layout.fillWidth: true; key: "语法预检"
                visible: !!(scroll.rollback && scroll.rollback.verifyAfter && scroll.rollback.verifyAfter.syntax)
                value: (scroll.rollback && scroll.rollback.verifyAfter && scroll.rollback.verifyAfter.syntax) ? scroll.syntaxLabel(scroll.rollback.verifyAfter.syntax) : ""
            }
            KVRow {
                Layout.fillWidth: true; key: "复检状态"
                visible: !!(scroll.rollback && scroll.rollback.verifyAfter && scroll.rollback.verifyAfter.summary)
                value: (scroll.rollback && scroll.rollback.verifyAfter && scroll.rollback.verifyAfter.summary) ? L.severityText(scroll.rollback.verifyAfter.summary.status || "—") : ""
            }
        }

        // ---------------------------------------------- 本会话备份
        PanelBox {
            Layout.fillWidth: true
            padding: 12
            spacing: 8
            SectionTitle { symbol: "clock"; text: "本会话备份" }

            Text {
                visible: scroll.backups.length === 0
                Layout.fillWidth: true
                text: "还没有该文件的备份。写入成功后会在目标目录 .roban-doctor-backups/ 生成。"
                color: pal.faint
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }

            Repeater {
                model: scroll.backups
                delegate: RowLayout {
                    id: backupRow
                    required property var modelData
                    required property int index
                    Layout.fillWidth: true
                    spacing: 8
                    Icon { name: "doc.text"; color: pal.muted; size: 11 }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 1
                        Text {
                            Layout.fillWidth: true
                            text: scroll.baseName(backupRow.modelData.backupPath) || "备份"
                            color: pal.text
                            font.pixelSize: 13
                            font.family: "Consolas"
                            elide: Text.ElideMiddle
                        }
                        Text {
                            Layout.fillWidth: true
                            text: fmt.dateTimeIso(backupRow.modelData.appliedAt || "") + " · "
                                  + (backupRow.modelData.mode === "remote" ? "远端脚本" : "本地脚本") + " · "
                                  + scroll.verificationLabel(backupRow.modelData.verificationStatus || "")
                            color: pal.faint
                            font.pixelSize: 11
                            elide: Text.ElideRight
                        }
                    }
                    Pill {
                        visible: backupRow.modelData.rolledBackAt !== undefined && backupRow.modelData.rolledBackAt !== null
                        text: "已回滚"
                        tone: "muted"
                    }
                    Btn {
                        visible: backupRow.modelData.rolledBackAt === undefined || backupRow.modelData.rolledBackAt === null
                        text: "回滚…"
                        kind: "secondary"
                        small: true
                        enabled: !scroll.busy
                        onClicked: app.request_code_rollback(backupRow.modelData)
                    }
                }
            }

            ColumnLayout {
                visible: scroll.hasPending
                Layout.fillWidth: true
                spacing: 8
                Callout {
                    Layout.fillWidth: true
                    tone: "warn"
                    symbol: "exclamationmark.triangle"
                    text: "确认回滚？将用备份 " + (scroll.pending ? scroll.baseName(scroll.pending.backupPath) : "")
                          + " 恢复目标文件并执行静态复检。"
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Btn {
                        text: "取消"
                        kind: "secondary"
                        small: true
                        enabled: !scroll.busy
                        onClicked: app.cancel_code_rollback()
                    }
                    Btn {
                        text: "确认回滚"
                        kind: "danger"
                        small: true
                        enabled: !scroll.busy
                        onClicked: app.confirm_code_rollback()
                    }
                    Item { Layout.fillWidth: true }
                }
            }
        }
    }

    FileDialog {
        id: codeFileDialog
        title: "选择要检查的脚本（可多选）"
        fileMode: FileDialog.OpenFiles
        nameFilters: ["脚本文件 (*.py *.json *.launch *.yaml *.yml *.sh *.txt *.cfg *.ini)", "Python 脚本 (*.py)", "所有文件 (*)"]
        onAccepted: {
            var urls = [];
            for (var i = 0; i < selectedFiles.length; i++) urls.push(String(selectedFiles[i]));
            app.add_code_repair_targets(urls);
        }
    }
    FolderDialog {
        id: codeFolderDialog
        title: "选择脚本文件夹（自动收集其中的脚本文件）"
        onAccepted: { app.add_code_repair_targets([String(selectedFolder)]); }
    }
}
