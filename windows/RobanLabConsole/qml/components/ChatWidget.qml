import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L
import "../pages/motionOverviewData.js" as OverviewData

// 会话内联活动窗口（render_widget）：快捷回复 / 运动测试规划 / 实验室台账只读总览 / 视觉分析卡片
Rectangle {
    id: root
    property var widget: ({})
    property string visualZoomUrl: ""
    property string visualZoomTitle: ""
    readonly property var st: app.stateStore.data
    readonly property string wid: String(root.widget.id || "")
    readonly property string kind: String(root.widget.kind || "")
    readonly property var rt: {
        var map = root.st.chatWidgetStates || ({});
        return map[root.wid] || ({});
    }
    readonly property var catalog: root.st.chatWidgetCatalog || ({})
    readonly property var reg: root.catalog.registry || null
    readonly property var allCases: root.reg ? L.list(root.reg.cases) : []
    readonly property bool supported: root.kind === "choices" || root.kind === "motion_panel" || root.kind === "fleet_panel" || root.kind === "visual_evidence"
    readonly property string displayTitle: {
        var t = String(root.widget.title || "").trim();
        if (t.length > 0) return t;
        if (root.kind === "choices") return "需要你选择";
        if (root.kind === "motion_panel") return "运动测试规划";
        if (root.kind === "fleet_panel") return "实验室台账";
        if (root.kind === "visual_evidence") return "视觉分析";
        return "活动窗口";
    }
    readonly property string badgeText: root.kind === "choices" ? "快捷回复" : (root.kind === "motion_panel" ? "运动规划" : (root.kind === "fleet_panel" ? "实验室台账" : (root.kind === "visual_evidence" ? "多模态视觉" : "")))
    readonly property string symbolName: root.kind === "choices" ? "message" : (root.kind === "motion_panel" ? "activity" : (root.kind === "visual_evidence" ? "camera" : "network"))
    readonly property var visualImages: root.kind === "visual_evidence" ? L.list(root.widget.images) : []
    readonly property var visualObs: root.kind === "visual_evidence" ? L.list(root.widget.observations) : []
    readonly property var visualHyp: root.kind === "visual_evidence" ? L.list(root.widget.hypotheses) : []
    readonly property var visualChecks: root.kind === "visual_evidence" ? L.list(root.widget.nextChecks) : []
    readonly property string visualTestId: root.kind === "visual_evidence" ? String(root.widget.testId || "") : ""
    readonly property string activeTestId: String(root.rt.testId !== undefined && root.rt.testId !== null && root.rt.testId !== "" ? root.rt.testId : (root.widget.testId || ""))
    readonly property string activeSupportMode: String(root.rt.supportMode || root.widget.supportMode || "ground_then_suspended")
    readonly property var activeJoints: {
        if (root.rt.joints !== undefined && root.rt.joints !== null) return root.rt.joints;
        return root.widget.disabledJointIds || [];
    }
    readonly property string activeFaultText: String(root.rt.faultText !== undefined && root.rt.faultText !== null ? root.rt.faultText : (root.widget.faultText || ""))
    readonly property var plan: root.rt.plan || null
    readonly property var planSteps: {
        var p = root.rt.plan;
        if (!p || !p.steps) return [];
        return p.steps;
    }
    readonly property var shownSteps: root.showAllSteps ? root.planSteps : root.planSteps.slice(0, 4)
    readonly property var currentCase: {
        var cp = root.rt.casePreview;
        if (cp && cp.testCase) return cp.testCase;
        var tid = root.activeTestId;
        for (var i = 0; i < root.allCases.length; i++) {
            if (String(root.allCases[i].testId || "") === tid) return root.allCases[i];
        }
        return null;
    }
    readonly property var fleetDevices: root.st.fleetRobots || []
    readonly property var fleetSummary: root.st.fleetSummary || ({})
    readonly property string fleetSelectedId: String(root.rt.fleetSelectedId !== undefined && root.rt.fleetSelectedId !== null ? root.rt.fleetSelectedId : (root.widget.robotId || ""))
    readonly property var selectedRobot: {
        var id = root.fleetSelectedId;
        for (var i = 0; i < root.fleetDevices.length; i++) {
            if (String(root.fleetDevices[i].id || "") === id) return root.fleetDevices[i];
        }
        return null;
    }
    readonly property var shownRobots: root.showAllRobots ? root.fleetDevices : root.fleetDevices.slice(0, 6)
    readonly property var choiceOptions: {
        var raw = root.widget.options || [];
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var it = raw[i];
            var label = "";
            var value = "";
            if (typeof it === "string") {
                label = it;
                value = it;
            } else if (it && typeof it === "object") {
                label = String(it.label !== undefined ? it.label : (it.value || ""));
                value = String(it.value !== undefined ? it.value : label);
            }
            if (label.length > 0) out.push({ label: label, value: value.length > 0 ? value : label });
        }
        return out;
    }
    readonly property var summaryChips: {
        var s = root.fleetSummary || ({});
        var out = [];
        function add(label, val, tone) {
            if (val !== undefined && val !== null) out.push({ label: label, value: String(val), tone: tone });
        }
        add("总数", s.total, "muted");
        add("正常", s.healthy, "ok");
        add("注意", s.warn, "warn");
        add("异常", s.fail, "fail");
        add("不可达", s.unreachable, "fail");
        add("带隔离", s.withDisabledJoints, "orange");
        return out;
    }
    readonly property var supportModes: [
        { key: "ground_then_suspended", label: "先平地后悬空" },
        { key: "standing", label: "仅平地" },
        { key: "suspended", label: "全程悬空" }
    ]

    property bool showAllSteps: false
    property bool showAllRobots: false
    property bool expandedReport: false

    visible: root.supported
    Layout.fillWidth: true
    implicitHeight: body.implicitHeight + 28
    radius: 10
    color: pal.panel
    border.width: 1
    border.color: pal.lineStrong

    function jointOn(jid) {
        var list = root.activeJoints || [];
        for (var i = 0; i < list.length; i++) if (Number(list[i]) === Number(jid)) return true;
        return false;
    }
    function jointText(ids) {
        var list = ids || [];
        if (!list.length) return "未隔离";
        var out = [];
        for (var i = 0; i < list.length; i++) out.push("J" + list[i]);
        return out.join("、");
    }
    function caseJointText(ids) {
        var list = ids || [];
        if (!list.length) return "—";
        var out = [];
        for (var i = 0; i < list.length; i++) out.push("J" + list[i]);
        return out.join("、");
    }
    function caseOptions() {
        var out = [];
        for (var i = 0; i < root.allCases.length; i++) {
            var id = String(root.allCases[i].testId || "");
            if (!id) continue;
            out.push({ key: id, label: id + " · " + OverviewData.caseShortTitle(id) });
        }
        return out;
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
    function supportLabel(key) {
        for (var i = 0; i < root.supportModes.length; i++) if (root.supportModes[i].key === key) return root.supportModes[i].label;
        return key;
    }
    function manualText() {
        var p = root.plan || ({});
        var arr = p.manualOrRepair || [];
        var out = [];
        for (var i = 0; i < arr.length && i < 3; i++) {
            var it = arr[i] || ({});
            var id = (it.jointId !== undefined && it.jointId !== null) ? ("J" + it.jointId + " ") : "";
            var txt = String(it.title || it.reason || "");
            if (id.length > 0 || txt.length > 0) out.push((id + txt).trim());
        }
        var text = out.join("；");
        if (arr.length > 3) text += " 等 " + arr.length + " 项";
        return text;
    }
    function overallLabel(r) {
        var sc = r ? r.lastSelfcheck : null;
        if (sc) {
            if (sc.staleForCurrentHost === true) return "主机已变更";
            var s = String(sc.status || "");
            if (s === "ok" || s === "pass") return "通过";
            if (s === "warn") return "注意";
            if (s === "fail") return "异常";
            if (s === "unreachable") return "不可达";
            if (s === "unknown") return "未知";
            if (s.length > 0) return s;
        }
        var lm = r ? r.lastMotion : null;
        if (lm) return String(lm.verdictLabel || lm.verdict || "已测");
        return "未体检";
    }
    function overallTone(r) {
        var sc = r ? r.lastSelfcheck : null;
        if (sc) {
            if (sc.staleForCurrentHost === true) return "warn";
            var s = String(sc.status || "");
            if (s === "ok" || s === "pass") return "ok";
            if (s === "warn") return "warn";
            if (s === "fail" || s === "unreachable" || s === "error") return "fail";
            return "muted";
        }
        var lm = r ? r.lastMotion : null;
        if (lm) {
            var v = String(lm.verdict || "");
            if (v === "pass") return "ok";
            if (v === "fail" || v === "abnormal") return "fail";
            if (v === "warn" || v === "inconclusive") return "warn";
        }
        return "muted";
    }
    function reportTone(status) {
        var s = String(status || "");
        if (s.indexOf("通过") >= 0 || s.indexOf("正常") >= 0 || s === "ok" || s === "healthy") return "ok";
        if (s.indexOf("注意") >= 0 || s.indexOf("进行中") >= 0 || s.indexOf("待") >= 0 || s === "warn") return "warn";
        if (s.indexOf("异常") >= 0 || s.indexOf("失败") >= 0 || s.indexOf("不可达") >= 0 || s.indexOf("报修") >= 0 || s === "fail") return "fail";
        return "blue";
    }
    function motionSummaryText(r) {
        var m = r ? r.motionSummary : null;
        if (!m) return "";
        if (typeof m === "string") return m;
        if (typeof m === "object") {
            var parts = [];
            if (m.testedCount !== undefined && m.testedCount !== null) parts.push("已测 " + m.testedCount + " 轴");
            if (m.healthyCount !== undefined && m.healthyCount !== null) parts.push("健康 " + m.healthyCount);
            if (m.passedCount !== undefined && m.passedCount !== null) parts.push("通过 " + m.passedCount);
            if (m.verdictLabel) parts.unshift(String(m.verdictLabel));
            return parts.join(" · ");
        }
        return "";
    }
    function sendChoice(text) {
        var t = String(text || "").trim();
        if (t.length > 0) app.chat_widget_send_choice(t);
    }

    ColumnLayout {
        id: body
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.leftMargin: 16
        anchors.rightMargin: 16
        anchors.topMargin: 14
        spacing: 10

        Popup {
            id: visualZoomPopup
            parent: Overlay.overlay
            anchors.centerIn: parent
            width: Math.min(860, parent ? parent.width - 48 : 780)
            height: Math.min(640, parent ? parent.height - 48 : 580)
            modal: true
            focus: true
            padding: 16
            background: Rectangle { color: pal.panel; radius: 12; border.width: 1; border.color: pal.lineStrong }
            contentItem: ColumnLayout {
                spacing: 10
                RowLayout {
                    Layout.fillWidth: true
                    Text {
                        Layout.fillWidth: true
                        text: root.visualZoomTitle || "现场照片原图"
                        color: pal.text
                        font.pixelSize: 15
                        font.weight: Font.DemiBold
                        elide: Text.ElideMiddle
                    }
                    Btn { iconName: "xmark"; kind: "ghost"; small: true; onClicked: visualZoomPopup.close() }
                }
                Rectangle {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    radius: 8
                    color: pal.panelAlt
                    clip: true
                    Image {
                        anchors.fill: parent
                        anchors.margins: 8
                        source: root.visualZoomUrl
                        fillMode: Image.PreserveAspectFit
                        asynchronous: true
                    }
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Icon { name: root.symbolName; color: root.kind === "visual_evidence" ? pal.blue : pal.accentFg; size: 15 }
            Text {
                Layout.fillWidth: true
                text: root.displayTitle
                color: pal.text
                font.pixelSize: 15
                font.weight: Font.DemiBold
                elide: Text.ElideRight
            }
            Pill {
                visible: root.badgeText.length > 0
                text: root.badgeText
                tone: root.kind === "visual_evidence" ? "blue" : "violet"
                uppercase: false
            }
        }

        // ---------------- 视觉分析卡片（多模态） ----------------
        ColumnLayout {
            visible: root.kind === "visual_evidence"
            Layout.fillWidth: true
            spacing: 12

            Flow {
                visible: root.visualImages.length > 0
                Layout.fillWidth: true
                spacing: 8
                Repeater {
                    model: root.visualImages.slice(0, 6)
                    delegate: Rectangle {
                        id: vThumb
                        required property var modelData
                        readonly property string srcUrl: (modelData && modelData.path) ? app.image_url(String(modelData.path)) : ""
                        width: 112
                        height: 84
                        radius: 8
                        color: pal.panelAlt
                        border.width: 1
                        border.color: pal.line
                        clip: true
                        Image {
                            id: vImg
                            anchors.fill: parent
                            visible: status === Image.Ready
                            source: vThumb.srcUrl
                            fillMode: Image.PreserveAspectCrop
                            asynchronous: true
                        }
                        Icon {
                            visible: vImg.status !== Image.Ready
                            anchors.centerIn: parent
                            name: "photo"
                            color: pal.muted
                            size: 18
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            enabled: vThumb.srcUrl.length > 0
                            onClicked: {
                                root.visualZoomUrl = vThumb.srcUrl;
                                root.visualZoomTitle = (vThumb.modelData && vThumb.modelData.name) || "现场照片";
                                visualZoomPopup.open();
                            }
                        }
                    }
                }
            }

            ColumnLayout {
                visible: root.visualObs.length > 0
                Layout.fillWidth: true
                spacing: 6
                Text { text: "画面观察"; color: pal.muted; font.pixelSize: 13; font.weight: Font.DemiBold }
                Repeater {
                    model: root.visualObs
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 3; name: "eye"; color: pal.blue; size: 13 }
                        Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 14; wrapMode: Text.Wrap }
                    }
                }
            }

            ColumnLayout {
                visible: root.visualHyp.length > 0
                Layout.fillWidth: true
                spacing: 6
                Text { text: "待验证原因"; color: pal.muted; font.pixelSize: 13; font.weight: Font.DemiBold }
                Repeater {
                    model: root.visualHyp
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 3; name: "sparkles"; color: pal.violet; size: 13 }
                        Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 14; wrapMode: Text.Wrap }
                    }
                }
            }

            ColumnLayout {
                visible: root.visualChecks.length > 0
                Layout.fillWidth: true
                spacing: 6
                Text { text: "建议实测"; color: pal.muted; font.pixelSize: 13; font.weight: Font.DemiBold }
                Repeater {
                    model: root.visualChecks
                    delegate: RowLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 8
                        Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 3; name: "arrow.right"; color: pal.accentFg; size: 13 }
                        Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 14; wrapMode: Text.Wrap }
                    }
                }
            }

            Flow {
                Layout.fillWidth: true
                spacing: 8
                Btn {
                    text: "查看理想轨迹"
                    iconName: "activity"
                    kind: "secondary"
                    onClicked: app.chat_widget_visual_motion(root.visualTestId)
                }
                Btn {
                    text: "开始只读排查"
                    iconName: "stethoscope"
                    kind: "primary"
                    enabled: !root.st.hasRunningRun
                    onClicked: app.chat_widget_visual_selfcheck()
                }
            }
        }

        // ---------------- 快捷回复 ----------------
        Text {
            visible: root.kind === "choices" && String(root.widget.question || "").length > 0
                && String(root.widget.question || "") !== root.displayTitle
            Layout.fillWidth: true
            text: String(root.widget.question || "")
            color: pal.muted
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
        Text {
            visible: root.kind === "choices" && root.choiceOptions.length === 0
            Layout.fillWidth: true
            text: "没有可用的回复选项"
            color: pal.faint
            font.pixelSize: 12
        }
        Repeater {
            model: root.kind === "choices" ? root.choiceOptions : []
            delegate: Rectangle {
                id: choiceBtn
                required property var modelData
                Layout.fillWidth: true
                implicitHeight: choiceLabel.implicitHeight + 14
                radius: 6
                color: choiceMouse.containsMouse ? pal.panelAlt : pal.panel
                border.width: 1
                border.color: choiceMouse.containsMouse ? pal.lineStrong : pal.line
                opacity: (root.st.modelBusy || root.st.hasRunningRun) ? 0.6 : 1.0
                Text {
                    id: choiceLabel
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 9
                    anchors.rightMargin: 9
                    text: "↗  " + String(choiceBtn.modelData.label || "")
                    color: pal.text
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
                MouseArea {
                    id: choiceMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.sendChoice(choiceBtn.modelData.value || choiceBtn.modelData.label)
                }
            }
        }

        // ---------------- 运动测试规划 ----------------
        Rectangle {
            visible: root.kind === "motion_panel" && root.activeFaultText.length > 0
            Layout.fillWidth: true
            implicitHeight: faultTxt.implicitHeight + 12
            radius: 6
            color: pal.panelAlt
            Text {
                id: faultTxt
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: 6
                text: root.activeFaultText
                color: pal.muted
                font.pixelSize: 12
                wrapMode: Text.Wrap
                maximumLineCount: 3
                elide: Text.ElideRight
            }
        }
        RowLayout {
            visible: root.kind === "motion_panel"
            Layout.fillWidth: true
            spacing: 6
            Text { text: "隔离关节"; color: pal.muted; font.pixelSize: 12; font.weight: Font.DemiBold }
            Text {
                Layout.fillWidth: true
                text: root.jointText(root.activeJoints)
                color: (root.activeJoints || []).length > 0 ? pal.orange : pal.faint
                font.pixelSize: 12
                font.family: "Consolas"
                elide: Text.ElideRight
            }
            Btn {
                visible: (root.activeJoints || []).length > 0
                text: "清空"
                kind: "ghost"
                small: true
                onClicked: app.chat_widget_clear_joints(root.wid)
            }
        }
        Flow {
            visible: root.kind === "motion_panel"
            Layout.fillWidth: true
            spacing: 4
            Repeater {
                model: 22
                delegate: Rectangle {
                    id: jointChip
                    required property int index
                    readonly property int jid: index + 1
                    readonly property bool on: root.jointOn(jointChip.jid)
                    width: 40
                    height: 26
                    radius: 5
                    color: jointChip.on ? Qt.rgba(pal.orange.r, pal.orange.g, pal.orange.b, 0.14) : pal.panelAlt
                    border.width: jointChip.on ? 1.2 : 0.8
                    border.color: jointChip.on ? pal.orange : pal.line
                    Text {
                        anchors.centerIn: parent
                        text: "J" + jointChip.jid
                        color: jointChip.on ? pal.orange : pal.muted
                        font.pixelSize: 12
                        font.family: "Consolas"
                        font.weight: Font.DemiBold
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: app.chat_widget_toggle_joint(root.wid, jointChip.jid)
                    }
                }
            }
        }
        Flow {
            visible: root.kind === "motion_panel"
            Layout.fillWidth: true
            spacing: 6
            Text {
                text: "支撑工况"
                color: pal.muted
                font.pixelSize: 12
                font.weight: Font.DemiBold
                height: 26
                verticalAlignment: Text.AlignVCenter
            }
            Repeater {
                model: root.supportModes
                delegate: Btn {
                    required property var modelData
                    text: modelData.label
                    small: true
                    kind: root.activeSupportMode === modelData.key ? "primary" : "secondary"
                    onClicked: app.chat_widget_set_support(root.wid, modelData.key)
                }
            }
        }
        RowLayout {
            visible: root.kind === "motion_panel"
            Layout.fillWidth: true
            spacing: 8
            Text { text: "用例"; color: pal.muted; font.pixelSize: 12; font.weight: Font.DemiBold }
            Spinner {
                visible: root.catalog.loading === true && root.allCases.length === 0
                size: 10
                color: pal.accent
            }
            SelectField {
                visible: root.allCases.length > 0
                Layout.preferredWidth: 330
                options: root.caseOptions()
                currentKey: root.activeTestId
                onPicked: function(key) { app.chat_widget_set_case(root.wid, key) }
            }
            Text {
                visible: root.allCases.length === 0 && root.catalog.loading !== true && String(root.catalog.error || "").length > 0
                Layout.fillWidth: true
                text: "用例目录读取失败：" + String(root.catalog.error || "")
                color: pal.red
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
            Item { Layout.fillWidth: true }
            Spinner { visible: root.rt.caseLoading === true; size: 10; color: pal.accent }
        }
        Flow {
            visible: root.kind === "motion_panel" && root.currentCase !== null
            Layout.fillWidth: true
            spacing: 5
            Pill {
                visible: !!(root.rt.casePreview && root.rt.casePreview.testCase)
                text: root.lifecycleLabel(root.currentCase ? root.currentCase.lifecycle : "")
                tone: root.lifecycleTone(root.currentCase ? root.currentCase.lifecycle : "")
            }
            Pill {
                visible: !!(root.currentCase && root.currentCase.requiresSuspension === true)
                text: "需悬吊"
                tone: "warn"
            }
            Text {
                height: 24
                verticalAlignment: Text.AlignVCenter
                text: "关节 " + root.caseJointText(root.currentCase ? (root.currentCase.jointIds || root.currentCase.testedJointIds) : [])
                color: pal.faint
                font.pixelSize: 12
                font.family: "Consolas"
            }
        }
        Text {
            visible: root.kind === "motion_panel" && String(root.rt.caseError || "").length > 0
            Layout.fillWidth: true
            text: "用例信息读取失败：" + String(root.rt.caseError || "")
            color: pal.red
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
        RowLayout {
            visible: root.kind === "motion_panel"
            Layout.fillWidth: true
            spacing: 6
            Text { text: "降级验机队列"; color: pal.muted; font.pixelSize: 12; font.weight: Font.DemiBold }
            Spinner { visible: root.rt.planning === true; size: 10; color: pal.accent }
            Pill {
                visible: root.plan !== null && root.rt.planning !== true
                text: root.planSteps.length + " 步"
                tone: "accent"
            }
            Pill {
                visible: root.plan !== null && root.plan.needsSuspension === true
                text: "需悬吊"
                tone: "warn"
            }
            Item { Layout.fillWidth: true }
            Btn {
                text: "刷新"
                iconName: "arrow.clockwise"
                kind: "ghost"
                small: true
                enabled: root.rt.planning !== true
                onClicked: app.chat_widget_refresh_plan(root.wid)
            }
        }
        Text {
            visible: root.kind === "motion_panel" && String(root.rt.planError || "").length > 0
            Layout.fillWidth: true
            text: String(root.rt.planError || "")
            color: pal.red
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
        Text {
            visible: root.kind === "motion_panel" && root.rt.planning !== true && root.plan !== null && root.planSteps.length === 0
            Layout.fillWidth: true
            text: "当前工况下没有可执行的验机步骤"
            color: pal.faint
            font.pixelSize: 12
        }
        Repeater {
            model: root.kind === "motion_panel" ? root.shownSteps : []
            delegate: Rectangle {
                id: stepCard
                required property var modelData
                Layout.fillWidth: true
                implicitHeight: stepCol.implicitHeight + 12
                radius: 6
                color: pal.panelAlt
                border.width: 0.8
                border.color: pal.line
                ColumnLayout {
                    id: stepCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.leftMargin: 7
                    anchors.rightMargin: 7
                    anchors.topMargin: 6
                    spacing: 3
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 5
                        Text {
                            text: String(stepCard.modelData.stepNo !== undefined && stepCard.modelData.stepNo !== null ? stepCard.modelData.stepNo : "")
                            color: pal.muted
                            font.pixelSize: 12
                            font.family: "Consolas"
                            font.weight: Font.DemiBold
                        }
                        Text {
                            text: String(stepCard.modelData.testId || "—")
                            color: pal.text
                            font.pixelSize: 12
                            font.family: "Consolas"
                            font.weight: Font.DemiBold
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(stepCard.modelData.title || "")
                            color: pal.muted
                            font.pixelSize: 12
                            elide: Text.ElideRight
                        }
                    }
                    Flow {
                        Layout.fillWidth: true
                        spacing: 5
                        Text {
                            height: 22
                            verticalAlignment: Text.AlignVCenter
                            text: "J" + (stepCard.modelData.testedJointIds || stepCard.modelData.jointIds || []).join(",J")
                            color: pal.faint
                            font.pixelSize: 12
                            font.family: "Consolas"
                            visible: (stepCard.modelData.testedJointIds || stepCard.modelData.jointIds || []).length > 0
                        }
                        Pill { visible: stepCard.modelData.degraded === true; text: "降级"; tone: "warn"; uppercase: false }
                        Pill { visible: stepCard.modelData.requiresSuspension === true; text: "需悬吊"; tone: "orange"; uppercase: false }
                    }
                }
            }
        }
        Btn {
            visible: root.kind === "motion_panel" && root.planSteps.length > 4
            text: root.showAllSteps ? "收起步骤" : ("展开全部 " + root.planSteps.length + " 步")
            kind: "ghost"
            small: true
            onClicked: root.showAllSteps = !root.showAllSteps
        }
        Text {
            visible: root.kind === "motion_panel" && root.plan !== null && root.manualText().length > 0
            Layout.fillWidth: true
            text: "人工处理：" + root.manualText()
            color: pal.orange
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
        Flow {
            visible: root.kind === "motion_panel"
            Layout.fillWidth: true
            spacing: 6
            Btn {
                text: root.rt.applying === true ? "正在填入…" : "填入运动测试页"
                kind: "primary"
                small: true
                enabled: root.rt.applying !== true && root.rt.planning !== true
                onClicked: app.chat_widget_apply_motion(root.wid)
            }
            Btn {
                text: "打开运动测试页"
                kind: "secondary"
                small: true
                onClicked: app.chat_widget_open_motion(root.wid)
            }
        }

        // ---------------- 实验室台账 ----------------
        Flow {
            visible: root.kind === "fleet_panel" && root.summaryChips.length > 0
            Layout.fillWidth: true
            spacing: 5
            Repeater {
                model: root.kind === "fleet_panel" ? root.summaryChips : []
                delegate: Rectangle {
                    required property var modelData
                    height: 22
                    width: sumTxt.implicitWidth + 14
                    radius: 11
                    color: pal.panelAlt
                    border.width: 0.8
                    border.color: pal.line
                    Text {
                        id: sumTxt
                        anchors.centerIn: parent
                        text: String(modelData.label || "") + " " + String(modelData.value || "")
                        color: pal.muted
                        font.pixelSize: 12
                        font.family: "Consolas"
                    }
                }
            }
        }
        RowLayout {
            visible: root.kind === "fleet_panel"
            Layout.fillWidth: true
            spacing: 6
            Spinner { visible: root.rt.fleetLoading === true; size: 10; color: pal.accent }
            Text {
                visible: String(root.rt.fleetError || "").length > 0
                Layout.fillWidth: true
                text: "台账读取失败：" + String(root.rt.fleetError || "")
                color: pal.red
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
            Text {
                visible: root.rt.fleetLoading !== true && String(root.rt.fleetError || "").length === 0 && root.fleetDevices.length === 0
                Layout.fillWidth: true
                text: "台账中还没有登记机器人"
                color: pal.faint
                font.pixelSize: 12
            }
            Item { Layout.fillWidth: true }
            Btn {
                visible: String(root.rt.fleetError || "").length > 0 || root.fleetDevices.length === 0
                text: String(root.rt.fleetError || "").length > 0 ? "重试" : "打开台账页"
                kind: "secondary"
                small: true
                onClicked: {
                    if (String(root.rt.fleetError || "").length > 0) app.chat_widget_fleet_refresh(root.wid);
                    else app.chat_widget_open_fleet("");
                }
            }
            Btn {
                visible: root.fleetDevices.length > 0
                text: "刷新"
                iconName: "arrow.clockwise"
                kind: "ghost"
                small: true
                enabled: root.rt.fleetLoading !== true
                onClicked: app.chat_widget_fleet_refresh(root.wid)
            }
        }
        Repeater {
            model: root.kind === "fleet_panel" ? root.shownRobots : []
            delegate: Rectangle {
                id: fleetRow
                required property var modelData
                readonly property string rid: String(fleetRow.modelData.id || "")
                readonly property bool active: root.fleetSelectedId === fleetRow.rid
                Layout.fillWidth: true
                implicitHeight: fleetRowLayout.implicitHeight + 14
                radius: 6
                color: fleetRow.active ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.10) : pal.panelAlt
                border.width: 1
                border.color: fleetRow.active ? Qt.rgba(pal.violet.r, pal.violet.g, pal.violet.b, 0.55) : pal.line
                RowLayout {
                    id: fleetRowLayout
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 8
                    anchors.rightMargin: 8
                    spacing: 7
                    Rectangle {
                        width: 7
                        height: 7
                        radius: 3.5
                        color: {
                            var t = root.overallTone(fleetRow.modelData);
                            if (t === "ok") return pal.ok;
                            if (t === "warn") return pal.warn;
                            if (t === "fail") return pal.red;
                            return pal.faint;
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 1
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 5
                            Text { text: fleetRow.rid; color: pal.text; font.pixelSize: 12; font.weight: Font.DemiBold }
                            Text {
                                visible: String(fleetRow.modelData.name || "").length > 0 && String(fleetRow.modelData.name || "") !== fleetRow.rid
                                Layout.fillWidth: true
                                text: String(fleetRow.modelData.name || "")
                                color: pal.muted
                                font.pixelSize: 12
                                elide: Text.ElideRight
                            }
                            Text {
                                visible: String(fleetRow.modelData.model || "").length > 0
                                text: String(fleetRow.modelData.model || "")
                                color: pal.faint
                                font.pixelSize: 12
                                elide: Text.ElideRight
                            }
                        }
                        Text {
                            Layout.fillWidth: true
                            text: String(fleetRow.modelData.host || "")
                            color: pal.faint
                            font.pixelSize: 12
                            font.family: "Consolas"
                            elide: Text.ElideRight
                        }
                    }
                    Pill {
                        visible: (fleetRow.modelData.disabledJointIds || []).length > 0
                        text: "隔离 " + (fleetRow.modelData.disabledJointIds || []).length + " 轴"
                        tone: "warn"
                        uppercase: false
                    }
                    Pill {
                        text: root.overallLabel(fleetRow.modelData)
                        tone: root.overallTone(fleetRow.modelData)
                        uppercase: false
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        root.expandedReport = false;
                        app.chat_widget_fleet_select(root.wid, fleetRow.rid);
                    }
                }
            }
        }
        Btn {
            visible: root.kind === "fleet_panel" && root.fleetDevices.length > 6
            text: root.showAllRobots ? "收起列表" : ("显示全部 " + root.fleetDevices.length + " 台")
            kind: "ghost"
            small: true
            onClicked: root.showAllRobots = !root.showAllRobots
        }
        Rectangle {
            visible: root.kind === "fleet_panel" && root.selectedRobot !== null
            Layout.fillWidth: true
            implicitHeight: fleetDetail.implicitHeight + 16
            radius: 6
            color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.45)
            border.width: 1
            border.color: pal.line
            ColumnLayout {
                id: fleetDetail
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: 8
                spacing: 6
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Text {
                        Layout.fillWidth: true
                        text: {
                            var r = root.selectedRobot;
                            if (!r) return "";
                            var rid = String(r.id || "");
                            var nm = String(r.name || "");
                            return (nm.length > 0 && nm !== rid) ? (rid + " · " + nm) : rid;
                        }
                        color: pal.text
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                        elide: Text.ElideRight
                    }
                    Text {
                        visible: !!(root.selectedRobot && String(root.selectedRobot.lastVerifiedAt || "").length > 0)
                        text: "SSH 已验证"
                        color: pal.faint
                        font.pixelSize: 12
                        font.family: "Consolas"
                    }
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: 5
                    Pill {
                        visible: !!(root.selectedRobot && root.selectedRobot.lastMotion)
                        text: "运动 " + (root.selectedRobot && root.selectedRobot.lastMotion ? String(root.selectedRobot.lastMotion.verdictLabel || root.selectedRobot.lastMotion.verdict || "已测") : "")
                        tone: {
                            if (!root.selectedRobot || !root.selectedRobot.lastMotion) return "muted";
                            var v = String(root.selectedRobot.lastMotion.verdict || "");
                            if (v === "pass") return "ok";
                            if (v === "fail" || v === "abnormal") return "fail";
                            if (v === "warn" || v === "inconclusive") return "warn";
                            return "muted";
                        }
                        uppercase: false
                    }
                    Text {
                        visible: !!(root.selectedRobot && root.selectedRobot.lastMotion && root.selectedRobot.lastMotion.testedCount !== undefined && root.selectedRobot.lastMotion.testedCount !== null)
                        height: 24
                        verticalAlignment: Text.AlignVCenter
                        text: root.selectedRobot && root.selectedRobot.lastMotion ? ("已测 " + root.selectedRobot.lastMotion.testedCount + " 轴" + (root.selectedRobot.lastMotion.healthyCount !== undefined && root.selectedRobot.lastMotion.healthyCount !== null ? (" · 健康 " + root.selectedRobot.lastMotion.healthyCount) : "")) : ""
                        color: pal.muted
                        font.pixelSize: 12
                    }
                    Pill {
                        visible: !!(root.selectedRobot && !root.selectedRobot.lastMotion && root.selectedRobot.lastSelfcheck)
                        text: "自检 " + (root.selectedRobot && root.selectedRobot.lastSelfcheck ? root.overallLabel(root.selectedRobot) : "")
                        tone: root.selectedRobot ? root.overallTone(root.selectedRobot) : "muted"
                        uppercase: false
                    }
                    Pill {
                        visible: !!(root.selectedRobot && !root.selectedRobot.lastMotion && !root.selectedRobot.lastSelfcheck)
                        text: "尚未体检"
                        tone: "muted"
                        uppercase: false
                    }
                }
                Text {
                    visible: !!(root.selectedRobot && (root.selectedRobot.disabledJointIds || []).length > 0)
                    Layout.fillWidth: true
                    text: root.selectedRobot ? ("台账故障关节：" + root.jointText(root.selectedRobot.disabledJointIds || [])) : ""
                    color: pal.orange
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                }
                Text {
                    visible: !!(root.selectedRobot && String(root.selectedRobot.notes || "").length > 0)
                    Layout.fillWidth: true
                    text: root.selectedRobot ? String(root.selectedRobot.notes || "") : ""
                    color: pal.muted
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                    maximumLineCount: 2
                    elide: Text.ElideRight
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: 6
                    Btn {
                        text: root.rt.reportGenerating === true ? "正在生成…" : "生成验收报告"
                        kind: "primary"
                        small: true
                        enabled: root.rt.reportGenerating !== true && root.selectedRobot !== null
                        onClicked: {
                            if (root.selectedRobot) {
                                root.expandedReport = false;
                                app.chat_widget_fleet_report(root.wid, String(root.selectedRobot.id || ""));
                            }
                        }
                    }
                    Btn {
                        text: "在台账页管理"
                        kind: "secondary"
                        small: true
                        onClicked: {
                            if (root.selectedRobot) app.chat_widget_open_fleet(String(root.selectedRobot.id || ""));
                        }
                    }
                }
                Text {
                    visible: String(root.rt.reportError || "").length > 0
                    Layout.fillWidth: true
                    text: String(root.rt.reportError || "")
                    color: pal.red
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                }
                Rectangle {
                    visible: root.rt.report !== null && root.rt.report !== undefined && root.rt.reportRobotId === root.fleetSelectedId && root.selectedRobot !== null
                    Layout.fillWidth: true
                    implicitHeight: reportCol.implicitHeight + 14
                    radius: 6
                    color: pal.panel
                    border.width: 1
                    border.color: pal.line
                    ColumnLayout {
                        id: reportCol
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.top: parent.top
                        anchors.margins: 7
                        spacing: 4
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 5
                            Pill {
                                visible: String(root.rt.report && root.rt.report.overallStatus ? root.rt.report.overallStatus : "").length > 0
                                text: "综合状态 " + String(root.rt.report && root.rt.report.overallStatus ? root.rt.report.overallStatus : "")
                                tone: root.reportTone(root.rt.report ? root.rt.report.overallStatus : "")
                                uppercase: false
                            }
                            Text {
                                Layout.fillWidth: true
                                text: String(root.rt.report && root.rt.report.reportPath ? root.rt.report.reportPath : "")
                                color: pal.faint
                                font.pixelSize: 12
                                font.family: "Consolas"
                                horizontalAlignment: Text.AlignRight
                                elide: Text.ElideLeft
                            }
                        }
                        Text {
                            visible: String(root.rt.report && root.rt.report.recommendation ? root.rt.report.recommendation : "").length > 0
                            Layout.fillWidth: true
                            text: String(root.rt.report && root.rt.report.recommendation ? root.rt.report.recommendation : "")
                            color: pal.text
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        Text {
                            visible: root.motionSummaryText(root.rt.report || ({})).length > 0
                            Layout.fillWidth: true
                            text: "运动汇总：" + root.motionSummaryText(root.rt.report || ({}))
                            color: pal.muted
                            font.pixelSize: 12
                            wrapMode: Text.Wrap
                        }
                        Btn {
                            visible: String(root.rt.report && root.rt.report.markdown ? root.rt.report.markdown : "").length > 0
                            text: root.expandedReport ? "收起报告全文" : "查看报告全文"
                            kind: "ghost"
                            small: true
                            onClicked: root.expandedReport = !root.expandedReport
                        }
                        Rectangle {
                            visible: root.expandedReport && String(root.rt.report && root.rt.report.markdown ? root.rt.report.markdown : "").length > 0
                            Layout.fillWidth: true
                            implicitHeight: 180
                            radius: 5
                            color: pal.panelAlt
                            border.width: 0.8
                            border.color: pal.line
                            ScrollView {
                                id: reportScroll
                                anchors.fill: parent
                                anchors.margins: 6
                                clip: true
                                contentWidth: availableWidth
                                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                                Component.onCompleted: {
                                    if (contentItem && contentItem.boundsBehavior !== undefined) {
                                        contentItem.boundsBehavior = Flickable.StopAtBounds
                                        contentItem.boundsMovement = Flickable.StopAtBounds
                                    }
                                }
                                Text {
                                    width: reportScroll.availableWidth
                                    text: String(root.rt.report && root.rt.report.markdown ? root.rt.report.markdown : "")
                                    color: pal.text
                                    font.pixelSize: 12
                                    font.family: "Consolas"
                                    wrapMode: Text.Wrap
                                    textFormat: Text.PlainText
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
