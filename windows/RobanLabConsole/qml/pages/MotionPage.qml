import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"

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
    property bool showSuspension: false

    readonly property var supportOptions: [
        { key: "ground_then_suspended", label: "先平地后吊挂（默认）" },
        { key: "suspended", label: "全程吊挂悬空" },
        { key: "standing", label: "平地站立（双足防跌）" }
    ]
    readonly property var llmOptions: [
        { key: "auto", label: "自动（规则优先，必要时 DeepSeek）" },
        { key: "always", label: "总是使用 DeepSeek 复核" },
        { key: "off", label: "仅本地规则" }
    ]
    readonly property var modeOptions: [
        { key: "simulate", label: "仿真（不动机器人）" },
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
    function faultStatusText() {
        var d = root.faultDraft;
        if (!d) return "";
        var txt = d.needsClarification ? "需人工确认" : "待确认";
        txt += " · 来源 " + (d.source || "rules");
        if (d.llmUsed) txt += "（DeepSeek 语义复核）";
        return txt;
    }
    function obsValue(key) {
        var o = root.m.observation || {};
        var v = o[key];
        if (v === true) return "true";
        if (v === false) return "false";
        return "unknown";
    }
    function readyToExecute() {
        var a = root.approval || {};
        return a.confirm === true && a.motionApproved === true && a.previewConfirmed === true
            && a.operatorPresent === true && a.workspaceClear === true && a.supportConfirmed === true
            && String(a.stopPlan || "").trim().length > 0;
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
    function needsSuspension() {
        if (!root.prepared) return false;
        var tc = root.prepared.testCase || ({});
        return tc.requiresSuspension === true || (tc.jointIds || []).some(function(x) { return x <= 12; });
    }

    ScrollView {
        id: scroll
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

        ColumnLayout {
            id: content
            x: Math.max(18, (scroll.availableWidth - width) / 2)
            y: 18
            width: Math.min(1120, scroll.availableWidth - 36)
            spacing: 14

            PageHeader {
                Layout.fillWidth: true
                kicker: "MOTION TEST"
                title: "运动测试"
                desc: "22 关节标准运动用例、自然语言故障关节申报、降级验机队列、预演与逐次审批执行。仿真和软件缓存不能独立证明机械状态。"
                Row {
                    spacing: 6
                    Btn { text: "刷新目录"; kind: "secondary"; small: true; onClicked: app.load_motion() }
                    Btn { text: "3D 运动总览 / 降级决策树"; kind: "primary"; small: true; iconName: "activity"; onClicked: app.open_motion_overview() }
                }
            }

            // loading / empty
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

            // stats
            RowLayout {
                visible: root.reg !== null
                Layout.fillWidth: true
                spacing: 8
                StatTile {
                    label: "关节"
                    value: String(root.joints.length || 22)
                    sub: "J1–J22 映射"
                }
                StatTile {
                    label: "标准/降级用例"
                    value: String(root.cases.length)
                    sub: "仿真验证 " + root.cases.filter(function(c){ return c.lifecycle === "simulation_checked"; }).length
                         + " · 实机批准 " + root.cases.filter(function(c){ return c.lifecycle === "hardware_approved" || c.lifecycle === "enabled"; }).length
                }
                StatTile {
                    label: "隔离关节"
                    value: String(root.selectedJoints.length)
                    sub: root.jointList(root.selectedJoints, 8)
                }
                StatTile {
                    label: "支撑模式"
                    value: root.m.supportMode === "standing" ? "站立" : (root.m.supportMode === "suspended" ? "吊挂" : "先平地后吊挂")
                    sub: "方案按支撑模式降级"
                }
            }

            // 内置 3D 运动预演
            PanelBox {
                visible: root.reg !== null
                Layout.fillWidth: true
                spacing: 6
                MotionPreview {
                    Layout.fillWidth: true
                    preview: root.m.preview || null
                    disabledJoints: root.selectedJoints
                }
            }

            // fault parsing
            PanelBox {
                visible: root.reg !== null
                Layout.fillWidth: true
                spacing: 8

                SectionTitle { symbol: "message"; text: "自然语言故障申报（本地规则 + DeepSeek 按需复核）" }

                Flow {
                    Layout.fillWidth: true
                    spacing: 5
                    visible: root.reg !== null && (root.reg.symptomCatalog || []).length > 0
                    Repeater {
                        model: root.reg ? (root.reg.symptomCatalog || []).slice(0, 10) : []
                        delegate: Btn {
                            required property var modelData
                            small: true
                            kind: "ghost"
                            text: modelData.label || modelData.text || ""
                            onClicked: app.set_motion_ui("faultText", modelData.text || modelData.label || "")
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
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    SelectField {
                        Layout.preferredWidth: 260
                        width: 260
                        options: root.llmOptions
                        currentKey: root.m.faultLlmMode || "auto"
                        onPicked: function(key) { app.set_motion_ui("faultLlmMode", key); }
                    }
                    SelectField {
                        Layout.preferredWidth: 230
                        width: 230
                        options: root.supportOptions
                        currentKey: root.m.supportMode || "ground_then_suspended"
                        onPicked: function(key) { app.set_motion_ui("supportMode", key); }
                    }
                    Item { Layout.fillWidth: true }
                    Btn {
                        text: root.m.faultParsing === true ? "解析中…" : "解析故障关节"
                        kind: "primary"
                        small: true
                        enabled: root.m.faultParsing !== true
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
                        if ((d.excluded || []).length) parts.push("正常/排除片段：" + d.excluded.join("；"));
                        if ((d.ambiguous || []).length) parts.push("歧义：" + d.ambiguous.map(function(a){ return a.question || ""; }).join("；"));
                        if ((d.disagreements || []).length) parts.push("规则/模型分歧：" + d.disagreements.map(function(x){ return (x.clause || "") + "（" + (x.candidates || []).map(function(c){ return "J" + c.id; }).join("/") + "）"; }).join("；"));
                        if ((d.unmatched || []).length) parts.push("未识别片段：" + d.unmatched.join("、"));
                        if (d.poseCheckRequired === true) parts.push("动作/姿态现象：建议同时核对相关关节零位或姿态。");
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
                            text: "+ J" + modelData
                            onClicked: app.motion_add_joint(modelData)
                        }
                    }
                }
            }

            // joints + plan
            PanelBox {
                visible: root.reg !== null
                Layout.fillWidth: true
                spacing: 8
                SectionTitle { symbol: "slider.horizontal.3"; text: "故障关节隔离与验机方案" }

                Grid {
                    Layout.fillWidth: true
                    columns: 11
                    spacing: 5
                    Repeater {
                        model: root.joints.length ? root.joints : Array.from({length: 22}, function(_, i){ return { id: i + 1 }; })
                        delegate: Rectangle {
                            required property var modelData
                            readonly property int jid: Number(modelData.id)
                            readonly property bool active: root.hasJoint(jid)
                            width: Math.max(30, (content.width - 10 * 5) / 11)
                            height: 28
                            radius: 5
                            color: active ? Qt.rgba(pal.red.r, pal.red.g, pal.red.b, 0.14) : pal.panelAlt
                            border.width: 1
                            border.color: active ? pal.red : pal.line
                            Text {
                                anchors.centerIn: parent
                                text: "J" + parent.jid
                                color: parent.active ? pal.red : pal.text
                                font.pixelSize: 12
                                font.family: "Consolas"
                                font.weight: Font.DemiBold
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: app.motion_toggle_joint(parent.jid)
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

                RowLayout {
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
                        onClicked: app.motion_clear_confirmation()
                    }
                    Item { Layout.fillWidth: true }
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
                        text: root.plan ? ("队列 " + (root.plan.steps || []).length + " 步 · 隔离 " + root.jointList(root.plan.disabledJointIds || []) + " · 模式 " + (root.plan.supportMode || root.m.supportMode)) : ""
                        color: pal.muted
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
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
                                    Pill { visible: modelData.requiresSuspension === true; text: "需吊挂"; tone: "warn" }
                                    Pill { visible: !!(modelData.clearanceNotice && modelData.clearanceNotice.length); text: "注意净空"; tone: "warn" }
                                    Item { Layout.fillWidth: true }
                                    Btn {
                                        text: "预演"
                                        kind: "secondary"
                                        small: true
                                        onClicked: app.motion_select_case(modelData.testId)
                                    }
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: "关节 " + root.jointList(modelData.jointIds || modelData.testedJointIds || [])
                                        + (modelData.reason ? " · " + modelData.reason : "")
                                        + (modelData.clearanceNotice ? " · " + modelData.clearanceNotice : "")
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

            // case preview + prepare/execute
            PanelBox {
                visible: root.reg !== null
                Layout.fillWidth: true
                spacing: 8
                SectionTitle { symbol: "activity"; text: "用例预演与执行" }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 10
                    // case list
                    ScrollView {
                        Layout.preferredWidth: 360
                        Layout.maximumWidth: 380
                        Layout.fillHeight: true
                        Layout.preferredHeight: 220
                        clip: true
                        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                        Column {
                            width: parent.width
                            spacing: 2
                            Repeater {
                                model: root.cases
                                delegate: Rectangle {
                                    required property var modelData
                                    readonly property bool active: root.m.selectedCaseId === modelData.testId
                                    width: parent.width
                                    height: 34
                                    radius: 4
                                    color: active ? pal.panelAlt : (caseMouse.containsMouse ? Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.45) : "transparent")
                                    RowLayout {
                                        anchors.fill: parent
                                        anchors.leftMargin: 6
                                        anchors.rightMargin: 6
                                        spacing: 6
                                        Text {
                                            text: modelData.testId || ""
                                            color: pal.text
                                            font.pixelSize: 12
                                            font.family: "Consolas"
                                            font.weight: active ? Font.DemiBold : Font.Normal
                                            Layout.preferredWidth: 150
                                            elide: Text.ElideRight
                                        }
                                        Text {
                                            Layout.fillWidth: true
                                            text: root.jointList(modelData.jointIds || [], 6) + (modelData.requiresSuspension ? " · 吊挂" : "")
                                            color: pal.faint
                                            font.pixelSize: 11
                                            elide: Text.ElideRight
                                        }
                                        Pill {
                                            text: root.lifecycleLabel(modelData.lifecycle)
                                            tone: root.lifecycleTone(modelData.lifecycle)
                                        }
                                    }
                                    MouseArea {
                                        id: caseMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: app.motion_select_case(modelData.testId)
                                    }
                                }
                            }
                        }
                    }

                    // case preview
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 5
                        RowLayout {
                            spacing: 6
                            Text {
                                text: root.casePreview ? (root.casePreview.testCase.testId || "") : (root.m.selectedCaseId || "")
                                color: pal.text
                                font.pixelSize: 16
                                font.family: "Consolas"
                                font.weight: Font.Bold
                            }
                            Pill {
                                visible: root.casePreview !== null
                                text: root.casePreview ? root.lifecycleLabel(root.casePreview.testCase.lifecycle) : ""
                                tone: root.casePreview ? root.lifecycleTone(root.casePreview.testCase.lifecycle) : "muted"
                            }
                            Pill {
                                visible: root.casePreview !== null && root.casePreview.testCase.requiresSuspension === true
                                text: "需要悬吊/吊挂"
                                tone: "warn"
                            }
                        }
                        Text {
                            Layout.fillWidth: true
                            text: {
                                var p = root.casePreview;
                                if (!p) return root.m.caseLoading === true ? "正在加载用例预演轨迹…" : "选择左侧用例查看预演参数、轨迹帧与观察清单。";
                                var tc = p.testCase || ({});
                                var parts = [];
                                parts.push("目标关节：" + root.jointList(tc.jointIds || p.testedJointIds || []) + (p.supportJointIds && p.supportJointIds.length ? " · 支撑/关联 " + root.jointList(p.supportJointIds) : ""));
                                parts.push("支撑条件：" + (tc.supportProfile || "—") + " · 轨迹帧 " + (p.schematicFrameCount || 0) + " · 采样 " + (p.sampleCount || 0) + " · 超时 " + (p.timeoutSec || "—") + "s");
                                if (tc.trajectorySpec) parts.push("默认幅度 " + (tc.trajectorySpec.amplitudeDeg !== undefined ? tc.trajectorySpec.amplitudeDeg + "°" : "—") + " · 最高速度 " + (tc.trajectorySpec.maxSpeedDegPerSec !== undefined ? tc.trajectorySpec.maxSpeedDegPerSec + "°/s" : "—"));
                                if ((p.stopInstructions || []).length) parts.push("立即停止方式：" + p.stopInstructions.join("；"));
                                return parts.join("\n");
                            }
                            color: pal.muted
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                            lineHeight: 1.35
                        }
                        Text {
                            visible: root.casePreview !== null && !!(root.casePreview.warning || "")
                            Layout.fillWidth: true
                            text: root.casePreview ? (root.casePreview.warning || "") : ""
                            color: pal.amber
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        Text {
                            visible: root.casePreview !== null && (root.casePreview.testCase.observationChecklist || []).length > 0
                            Layout.fillWidth: true
                            text: root.casePreview ? "现场观察清单：" + (root.casePreview.testCase.observationChecklist || []).join("；") : ""
                            color: pal.faint
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                    }
                }

                Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: pal.line }

                Flow {
                    Layout.fillWidth: true
                    spacing: 8
                    SelectField {
                        Layout.preferredWidth: 220
                        width: 220
                        options: root.modeOptions
                        currentKey: root.m.mode || "simulate"
                        onPicked: function(key) { app.set_motion_ui("mode", key); }
                    }
                    InputField {
                        Layout.preferredWidth: 110
                        width: 110
                        placeholder: "amplitudeDeg"
                        mono: true
                        text: (root.m.params && root.m.params.amplitudeDeg) || ""
                        onEdited: function(t) { app.set_motion_ui("paramAmplitude", t); }
                    }
                    InputField {
                        Layout.preferredWidth: 110
                        width: 110
                        placeholder: "speedDegPerSec"
                        mono: true
                        text: (root.m.params && root.m.params.speedDegPerSec) || ""
                        onEdited: function(t) { app.set_motion_ui("paramSpeed", t); }
                    }
                    InputField {
                        Layout.preferredWidth: 82
                        width: 82
                        placeholder: "scale"
                        mono: true
                        text: (root.m.params && root.m.params.scale) || ""
                        onEdited: function(t) { app.set_motion_ui("paramScale", t); }
                    }
                    CheckLine {
                        Layout.preferredWidth: 150
                        width: 150
                        title: "记录 Debug 产物"
                        checked: root.m.debug === true
                        onToggled: function(v) { app.set_motion_ui("debug", v); }
                    }
                    Btn {
                        text: root.m.preparing === true ? "生成中…" : "生成预演计划 (prepare)"
                        kind: "primary"
                        small: true
                        iconName: "play"
                        enabled: root.m.preparing !== true && !!root.m.selectedCaseId
                        onClicked: app.motion_prepare()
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
                            text: root.prepared ? ("预演计划已就绪 · " + root.prepared.testCase.testId + " · 模式 " + root.prepared.mode + "（20 分钟内有效）") : ""
                            color: pal.text
                            font.pixelSize: 14
                            font.weight: Font.DemiBold
                            wrapMode: Text.Wrap
                        }
                        Text {
                            Layout.fillWidth: true
                            text: root.prepared ? ("计划 ID " + root.prepared.motionPlanId + "\n轨迹哈希 " + root.prepared.trajectoryHash + "\n隔离 " + root.jointList(root.selectedJoints) + " · 轨迹帧 " + (root.prepared.schematicFrameCount || 0) + " · 采样 " + (root.prepared.sampleCount || 0)) : ""
                            color: pal.muted
                            font.pixelSize: 12
                            font.family: "Consolas"
                            wrapMode: Text.Wrap
                        }
                        Callout {
                            visible: root.prepared !== null && (root.prepared.stopInstructions || []).length > 0
                            Layout.fillWidth: true
                            tone: "info"
                            text: root.prepared ? ("立即停止方式：" + (root.prepared.stopInstructions || []).join("；")) : ""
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
                                visible: root.prepared !== null && root.prepared.mode === "remote"
                                    && root.prepared.testCase.lifecycle !== "hardware_approved"
                                    && root.prepared.testCase.lifecycle !== "enabled"
                                Layout.preferredWidth: 320
                                title: "调试/验证批准（commissioningApproved）"
                                subtitle: "仅 simulation_checked 且允许调试的用例需要"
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
                                model: root.prepared ? (root.prepared.suspensionKeys || []) : []
                                delegate: CheckLine {
                                    required property var modelData
                                    Layout.preferredWidth: 320
                                    title: modelData
                                    checked: !!(root.approval.suspension && root.approval.suspension[modelData] === true)
                                    onToggled: function(v) { app.set_motion_ui("suspension." + modelData, v); }
                                }
                            }
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8
                            Btn {
                                text: root.m.executing === true ? "执行中…" : "执行运动测试"
                                kind: "primary"
                                small: true
                                iconName: "play"
                                enabled: root.readyToExecute() && root.m.executing !== true
                                onClicked: app.motion_execute()
                            }
                            Text {
                                Layout.fillWidth: true
                                text: root.readyToExecute() ? "审批信息完整。" : "请先勾选全部审批项并填写立即停止方式。"
                                color: pal.faint
                                font.pixelSize: 12
                                wrapMode: Text.Wrap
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

            // record + observation
            PanelBox {
                visible: root.record !== null
                Layout.fillWidth: true
                spacing: 8
                SectionTitle { symbol: "activity"; text: "运动测试结果与人工观察" }
                Text {
                    Layout.fillWidth: true
                    text: {
                        var r = root.record;
                        if (!r) return "";
                        var ev = r.evaluation || ({});
                        var parts = ["用例 " + (r.testId || "") + " · 模式 " + (r.mode || "") + " · " + (r.executionId || "")];
                        parts.push("verdict=" + (ev.verdict || r.verdict || "inconclusive") + " / triage=" + (ev.triage || r.triage || "insufficient_evidence")
                            + (ev.softwareStatus ? " · software=" + ev.softwareStatus : ""));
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
                    text: "现场肉眼观察回填（仿真/软件缓存不能独立证明机械状态；提交后重新评估）"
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
                        text: root.m.observeError || ""
                        color: pal.red
                        font.pixelSize: 12
                    }
                }
            }

            // history
            PanelBox {
                visible: ((root.m.executions || []).length + (root.m.persistedExecutions || []).length) > 0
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
                                text: modelData.testId || ""
                                color: pal.text
                                font.pixelSize: 12
                                font.family: "Consolas"
                                Layout.preferredWidth: 170
                            }
                            Text {
                                text: modelData.mode || ""
                                color: pal.faint
                                font.pixelSize: 12
                            }
                            Item { Layout.fillWidth: true }
                            Pill {
                                text: ((modelData.evaluation && modelData.evaluation.verdict) || "—") + " / " + ((modelData.evaluation && modelData.evaluation.triage) || "—")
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

            PanelBox {
                visible: root.reg !== null
                Layout.fillWidth: true
                spacing: 6
                SectionTitle { symbol: "book"; text: "3D 运动示意与降级决策树总览" }
                Text {
                    Layout.fillWidth: true
                    text: "运动预演已内置在页面上方：使用原生 3D Canvas 实时绘制 22 关节骨架、测试/净空/隔离关节高亮、阶段时间轴与双脚距，支持拖动旋转、播放/暂停/倍速与视角切换；生成预演计划后会自动切换到对应参数的轨迹。完整版「运动用例与降级决策树总览」HTML 仍随包附带（assets/motion-overview.html），可用下方按钮在系统浏览器查看全部 78 项用例、通俗动作速查与决策树全览。"
                    color: pal.muted
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    spacing: 8
                    Btn { text: "打开 3D 运动总览 / 降级决策树"; kind: "primary"; small: true; iconName: "activity"; onClicked: app.open_motion_overview() }
                }
            }

            Item { Layout.preferredHeight: 12 }
        }
    }
}
