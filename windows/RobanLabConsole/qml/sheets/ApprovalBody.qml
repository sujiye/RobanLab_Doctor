import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../components"
import "../labels.js" as L

ScrollView {
    id: scroll
    property var host: null
    readonly property var st: app.stateStore.data
    readonly property var plan: host ? host.plan : null
    readonly property var activeSession: st.activeSession || null
    readonly property var robot: activeSession ? (activeSession.robot || null) : null
    readonly property var form: host ? host.approvalForm : ({})
    readonly property var actions: host ? host.planActions : []
    readonly property var motion: host ? host.motionActions : []
    readonly property var violations: host ? host.violations : []
    readonly property bool blocked: host ? host.planBlocked : true
    readonly property var readyPlans: plan ? L.list(plan.plans).filter(function (p) { return p.status === "ready"; }) : []
    clip: true
    contentWidth: availableWidth
    contentHeight: contentCol.implicitHeight + 32
    ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
    Component.onCompleted: {
        if (contentItem && contentItem.boundsBehavior !== undefined) {
            contentItem.boundsBehavior = Flickable.StopAtBounds
            contentItem.boundsMovement = Flickable.StopAtBounds
        }
    }

    function kbBasis() {
        var arr = [];
        for (var i = 0; i < readyPlans.length; i++) {
            var p = readyPlans[i];
            var v = p.caseId || p.caseTitle;
            if (v) arr.push(String(v));
        }
        return arr.length > 0 ? arr.join("、") : "未命中知识库，将由安全阶梯自行尝试。";
    }
    function agingText() {
        if (!plan || !plan.at) return "—";
        var minutes = Math.max(0, Math.floor((Date.now() - Number(plan.at)) / 60000));
        return minutes + " 分钟（20 分钟内有效）";
    }

    ColumnLayout {
        id: contentCol
        x: 16
        y: 16
        width: scroll.availableWidth - 32
        spacing: 12

        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            Icon { name: "wifi"; color: pal.muted; size: 12 }
            Text {
                text: scroll.robot ? (scroll.robot.host || "") : "未连接"
                color: pal.text
                font.pixelSize: 14
                font.family: "Consolas"
            }
            Text {
                text: "· BodyHub 前置条件由服务端再次检查"
                color: pal.faint
                font.pixelSize: 12
            }
            Item { Layout.fillWidth: true }
            Pill {
                visible: scroll.plan !== null && !!scroll.plan.at
                text: scroll.plan && scroll.plan.at ? ("计划 " + fmt.relative(scroll.plan.at)) : ""
                tone: "muted"
            }
        }

        Callout {
            Layout.fillWidth: true
            tone: scroll.motion.length > 0 ? "fail" : "warn"
            symbol: "exclamationmark.triangle"
            text: scroll.motion.length > 0
                  ? "本计划包含关节运动操作。请确认机器人已支撑、周边净空且现场人员就位，并填写立即停止方式。"
                  : "本计划将对机器人执行恢复操作并随后复检，请确认现场状态后继续。"
        }

        SectionTitle { symbol: "bolt"; text: "将执行的动作" }

        Callout {
            visible: scroll.actions.length === 0
            Layout.fillWidth: true
            tone: "warn"
            symbol: "exclamationmark.triangle"
            text: "计划中没有可执行动作。"
        }

        Rectangle {
            visible: scroll.actions.length > 0
            Layout.fillWidth: true
            implicitHeight: actCol.implicitHeight + 16
            radius: 8
            color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.6)
            border.width: 1
            border.color: pal.line
            ColumnLayout {
                id: actCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.leftMargin: 8
                anchors.rightMargin: 8
                anchors.topMargin: 8
                spacing: 5
                Repeater {
                    model: scroll.actions
                    delegate: RowLayout {
                        id: actRow
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: 7
                        Icon {
                            Layout.alignment: Qt.AlignTop
                            Layout.topMargin: 1
                            name: "bolt"
                            color: pal.orange
                            size: 9
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1
                            Text {
                                Layout.fillWidth: true
                                text: actRow.modelData.action
                                color: pal.text
                                font.pixelSize: 13
                                font.family: "Consolas"
                                wrapMode: Text.Wrap
                            }
                            Text {
                                Layout.fillWidth: true
                                text: actRow.modelData.component + (actRow.modelData.note ? (" · " + actRow.modelData.note) : "")
                                color: pal.muted
                                font.pixelSize: 12
                                wrapMode: Text.Wrap
                            }
                        }
                    }
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            KVRow { Layout.fillWidth: true; key: "知识库依据"; value: scroll.kbBasis() }
            KVRow { Layout.fillWidth: true; key: "安全审查"; value: scroll.plan && scroll.plan.safety && scroll.plan.safety.approved === true ? "通过" : "未通过" }
            KVRow { Layout.fillWidth: true; key: "计划年龄"; value: scroll.agingText() }
            KVRow { Layout.fillWidth: true; key: "复检"; value: "执行后会重新采集证据；复检通过才记为有效经验" }
        }

        Callout {
            visible: scroll.blocked
            Layout.fillWidth: true
            tone: "fail"
            symbol: "xmark.circle"
            text: {
                if (!scroll.blocked) return "";
                var reasons = scroll.violations.map(function (v) { return (v.action || "动作") + "：" + (v.reason || ""); }).join("；");
                return "安全审查未通过，不能执行。" + (reasons.length > 0 ? reasons : "存在未授权动作。");
            }
        }

        CheckLine {
            checked: scroll.form.checked === true
            enabled: !scroll.blocked
            title: "我已阅读并理解上述动作与影响"
            subtitle: "该批准仅对本次计划有效；参数或机器人状态变化后需要重新确认。"
            onToggled: function (value) { app.set_approval_field("checked", value) }
        }

        Callout {
            visible: scroll.motion.length > 0
            Layout.fillWidth: true
            tone: "fail"
            symbol: "exclamationmark.triangle"
            text: "该计划包含 " + scroll.motion.length + " 个运动动作。必须在现场确认支撑、风险与停止方式，并单独勾选。"
        }

        CheckLine {
            visible: scroll.motion.length > 0
            checked: scroll.form.motionAck === true
            enabled: !scroll.blocked
            title: "我已确认机器人已支撑，现场有人能执行急停"
            subtitle: "运动批准是逐次有效的，上次批准不算本次批准。"
            onToggled: function (value) { app.set_approval_field("motionAck", value) }
        }

        LabeledField {
            visible: scroll.motion.length > 0
            label: "立即停止方式（必填）"
            TextAreaField {
                Layout.fillWidth: true
                text: String(scroll.form.stopPlan || "")
                placeholder: "例如：操作员站在机器人右侧，手按硬件急停；终端前台保持打开可 Ctrl-C。"
                minHeight: 56
                fontSize: 13
                onEdited: function (t) { app.set_approval_field("stopPlan", t) }
            }
        }

        Callout {
            Layout.fillWidth: true
            tone: "info"
            symbol: "checkmark.shield"
            text: "确认后将核对计划有效期与目标机器人状态，按列表顺序执行并自动复检。"
        }
    }
}
