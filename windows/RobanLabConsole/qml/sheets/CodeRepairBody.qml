import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L
import "../pages/motionOverviewData.js" as OverviewData

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var cr: st.codeRepair || ({})
    readonly property var preview: (cr && cr.preview) ? cr.preview : null
    readonly property var applyData: (cr && cr.apply) ? cr.apply : null
    readonly property var rollback: (cr && cr.rollback) ? cr.rollback : null
    readonly property var pending: (cr && cr.pendingRollback) ? cr.pendingRollback : null
    readonly property var backups: L.list(cr ? cr.backups : null)
    readonly property var edits: L.list(cr ? cr.edits : null)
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
                              ? ("目标设备：" + scroll.targetRobotDisplay + (scroll.robotAlias.length > 0 ? "（仅本次代码检查）" : ""))
                              : "支持本地脚本与已连接机器人远端脚本"
                        color: pal.faint
                        font.pixelSize: 12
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
                    visible: scroll.edits.length > 0
                    text: "替换 " + scroll.edits.length + " 处"
                    tone: "violet"
                }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                InputField {
                    Layout.fillWidth: true
                    text: scroll.targetPath
                    placeholder: "输入 Python 脚本路径（如 /home/lemon/.../head.py 或本地路径）"
                    mono: true
                    onEdited: function (t) { app.set_code_repair_field("targetPath", t) }
                }
                SegmentChips {
                    options: [["auto", "自动"], ["local", "本地"], ["remote", "远端"]]
                    selection: scroll.requestedMode
                    onSelected: function (key) { app.set_code_repair_field("requestedMode", key) }
                }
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
                    text: "只读检查"
                    kind: "secondary"
                    small: true
                    enabled: !scroll.busy && scroll.targetPath.trim().length > 0
                    onClicked: app.inspect_code_target()
                }
                Btn {
                    text: (scroll.cr && scroll.cr.generating === true) ? "生成中…" : (scroll.taskMode === "modify" ? "AI 按需求生成补丁" : "AI 生成修复补丁")
                    kind: "primary"
                    small: true
                    enabled: !scroll.busy && scroll.targetPath.trim().length > 0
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
                    visible: !scroll.hasApply && scroll.edits.length > 0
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
            Layout.fillWidth: true
            spacing: 8
            Spinner { size: 11; color: pal.accent }
            Text { text: "正在只读检查并生成 Diff 预览…"; color: pal.muted; font.pixelSize: 13 }
            Item { Layout.fillWidth: true }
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
}
