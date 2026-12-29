import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ResultCard {
    id: root
    property var planData: ({})
    property var run: null
    readonly property var plans: L.list(planData.plans)
    readonly property var summary: (planData.planSummary && typeof planData.planSummary === "object") ? planData.planSummary : null
    readonly property var ready: plans.filter(function (p) { return p.status === "ready"; })
    readonly property var manual: plans.filter(function (p) { return p.status === "manual"; })
    readonly property var blocked: plans.filter(function (p) { return p.status === "blocked"; })
    readonly property var lookups: L.list(planData.kbLookups)
    readonly property var recurrences: L.list(planData.recurrences)
    readonly property bool demo: planData.demo === true || (run && run.demo === true)
    readonly property bool safetyBlocked: !!(planData.safety && planData.safety.approved === false)
    readonly property var activeSession: app.stateStore.data.activeSession
    readonly property bool planFresh: !!(activeSession && activeSession.lastPlan && fmt.planFresh(activeSession.lastPlan.at))
    readonly property bool hasRobot: !!(activeSession && activeSession.robot)
    readonly property bool hasRunning: app.stateStore.data.hasRunningRun === true
    readonly property bool canExecute: ready.length > 0 && !demo && hasRobot && !safetyBlocked && planFresh
    readonly property int kbHits: lookups.filter(function (x) { return x.matched === true; }).length
    readonly property int kbSummaryHits: (summary && summary.kbHits) || 0

    symbol: "book"
    tone: "violet"
    title: "修复计划"
    sub: summary
         ? ((summary.units !== undefined && summary.units !== null ? summary.units : plans.length) + " 个单元 · "
            + (summary.ready !== undefined && summary.ready !== null ? summary.ready : ready.length) + " 可执行 · "
            + (summary.manual !== undefined && summary.manual !== null ? summary.manual : manual.length) + " 人工 · "
            + (summary.blocked !== undefined && summary.blocked !== null ? summary.blocked : blocked.length) + " 阻止 · "
            + kbHits + " 条知识库命中")
         : (plans.length + " 个单元")
    pills: kbSummaryHits > 0 ? [{ text: "KB " + kbSummaryHits, tone: "blue", symbol: "book" }] : []
    bodySpacing: 9

    function disabledReason() {
        if (canExecute) return "";
        if (demo) return "演示模式不会执行真实修复";
        if (safetyBlocked) return "安全审查未通过";
        if (!hasRobot) return "先连接机器人并在 20 分钟内运行一次只读计划";
        if (!planFresh) return "计划已消费或超过 20 分钟，需要重新运行只读计划";
        return "当前计划没有可自动执行的单元";
    }
    function lookupOf(plan) {
        for (var i = 0; i < lookups.length; i++) if (lookups[i].unitId === plan.unitId) return lookups[i];
        return null;
    }
    function checksText(plan) {
        var arr = (plan.unit && L.list(plan.unit.checks).length > 0) ? L.list(plan.unit.checks) : L.list(plan.checks);
        return arr.join(", ");
    }

    // 表格
    Rectangle {
        visible: root.plans.length > 0
        Layout.fillWidth: true
        implicitHeight: tableCol.implicitHeight
        radius: 8
        color: pal.panel
        border.width: 1
        border.color: pal.line
        clip: true

        ColumnLayout {
            id: tableCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            spacing: 0

            // header
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: 26
                color: pal.panelAlt
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 8
                    anchors.rightMargin: 8
                    spacing: 8
                    Text { Layout.fillWidth: true; text: "组件 / 检查项"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold; font.letterSpacing: 0.4 }
                    Text { Layout.preferredWidth: 52; text: "严重度"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold; font.letterSpacing: 0.4 }
                    Text { Layout.preferredWidth: 132; text: "知识库匹配"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold; font.letterSpacing: 0.4 }
                    Text { Layout.preferredWidth: 62; text: "来源"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold; font.letterSpacing: 0.4 }
                    Text { Layout.preferredWidth: 56; text: "状态"; color: pal.faint; font.pixelSize: 11; font.weight: Font.DemiBold; font.letterSpacing: 0.4 }
                }
            }

            Repeater {
                model: root.plans
                delegate: ColumnLayout {
                    id: planRow
                    required property var modelData
                    readonly property var lookup: root.lookupOf(modelData)
                    readonly property var caseId: (modelData.caseId !== undefined && modelData.caseId !== null) ? modelData.caseId : (lookup ? lookup.matchedCaseId : null)
                    readonly property var caseTitle: (modelData.caseTitle !== undefined && modelData.caseTitle !== null) ? modelData.caseTitle : (lookup ? lookup.matchedTitle : null)
                    readonly property var score: (modelData.score !== undefined && modelData.score !== null) ? modelData.score : (lookup ? lookup.score : null)
                    readonly property string checks: root.checksText(modelData)
                    Layout.fillWidth: true
                    spacing: 0
                    RowLayout {
                        Layout.fillWidth: true
                        Layout.leftMargin: 8
                        Layout.rightMargin: 8
                        Layout.topMargin: 6
                        Layout.bottomMargin: 6
                        spacing: 8
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1
                            Text {
                                Layout.fillWidth: true
                                text: planRow.modelData.title || planRow.modelData.unitId || ""
                                color: pal.text
                                font.pixelSize: 13
                                font.weight: Font.Medium
                                wrapMode: Text.Wrap
                                maximumLineCount: 2
                                elide: Text.ElideRight
                            }
                            Text {
                                Layout.fillWidth: true
                                text: planRow.checks.length > 0 ? planRow.checks : (planRow.modelData.unitId || "")
                                color: pal.faint
                                font.pixelSize: 11
                                elide: Text.ElideRight
                            }
                        }
                        Item {
                            Layout.preferredWidth: 52
                            Layout.preferredHeight: 20
                            Pill {
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                text: L.severityText(planRow.modelData.severity)
                                tone: L.severityTone(planRow.modelData.severity)
                            }
                        }
                        ColumnLayout {
                            Layout.preferredWidth: 132
                            spacing: 1
                            Text {
                                visible: planRow.caseId !== null && planRow.caseId !== undefined
                                Layout.fillWidth: true
                                text: planRow.caseTitle || planRow.caseId || ""
                                color: pal.blue
                                font.pixelSize: 12
                                elide: Text.ElideRight
                            }
                            Text {
                                visible: planRow.caseId !== null && planRow.caseId !== undefined
                                Layout.fillWidth: true
                                text: "score " + fmt.number(planRow.score, 2) + (planRow.modelData.recurrence === true ? " · 复发" : "")
                                color: pal.faint
                                font.pixelSize: 11
                                font.family: "Consolas"
                                elide: Text.ElideRight
                            }
                            Text {
                                visible: planRow.caseId === null || planRow.caseId === undefined
                                text: "未命中"
                                color: pal.faint
                                font.pixelSize: 12
                            }
                        }
                        Item {
                            Layout.preferredWidth: 62
                            Layout.preferredHeight: 20
                            Pill {
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                text: L.sourceText(planRow.modelData.source)
                                tone: "muted"
                            }
                        }
                        Item {
                            Layout.preferredWidth: 56
                            Layout.preferredHeight: 20
                            Pill {
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                text: L.planStatusText(planRow.modelData.status)
                                tone: planRow.modelData.status === "ready" ? "accent" : (planRow.modelData.status === "blocked" ? "fail" : "blue")
                            }
                        }
                    }
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 0.5
                        color: Qt.rgba(pal.line.r, pal.line.g, pal.line.b, 0.6)
                    }
                }
            }
        }
    }

    // 操作区
    ColumnLayout {
        Layout.fillWidth: true
        spacing: 6

        RowLayout {
            visible: root.ready.length > 0
            Layout.fillWidth: true
            spacing: 6
            Pill { text: "真实执行需二次确认"; tone: "orange"; symbol: "bolt" }
            Text {
                Layout.fillWidth: true
                text: root.ready.length + " 个单元可自动执行；先 dry-run，确认后再动机器人。"
                color: pal.muted
                font.pixelSize: 12
                wrapMode: Text.Wrap
            }
            Btn {
                text: "运行完整 dry-run"
                kind: "secondary"
                small: true
                enabled: !root.hasRunning
                onClicked: app.start_action_run("workflow", "auto")
            }
            Btn {
                text: "确认执行修复…"
                kind: "amber"
                small: true
                enabled: root.canExecute
                onClicked: app.request_approval()
            }
        }

        // 人工单元
        ColumnLayout {
            visible: root.manual.length > 0
            Layout.fillWidth: true
            spacing: 4
            Pill { text: root.manual.length + " 个单元只能人工处理"; tone: "blue" }
            Repeater {
                model: root.manual.slice(0, 3)
                delegate: Text {
                    required property var modelData
                    Layout.fillWidth: true
                    text: (modelData.title || modelData.unitId || "") + "：" + (modelData.reason || "需要人工检查。")
                    color: pal.muted
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                }
            }
            Text {
                visible: root.manual.length > 3
                text: "还有 " + (root.manual.length - 3) + " 个单元，详见计划或报告。"
                color: pal.faint
                font.pixelSize: 12
            }
        }

        // 阻止单元
        ColumnLayout {
            visible: root.blocked.length > 0
            Layout.fillWidth: true
            spacing: 4
            Pill { text: root.blocked.length + " 个单元被阻止"; tone: "fail" }
            Repeater {
                model: root.blocked.slice(0, 3)
                delegate: Text {
                    required property var modelData
                    Layout.fillWidth: true
                    text: modelData.reason || "安全前置条件不满足或处于冷却期。"
                    color: pal.muted
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                }
            }
        }

        Callout {
            visible: root.recurrences.length > 0
            Layout.fillWidth: true
            tone: "fail"
            text: "检测到冷却期复发。相同故障在修复后短时间复发，本次不会自动重启，请先检查线缆/供电/接口。"
            symbol: "exclamationmark.triangle"
        }
        Callout {
            visible: root.demo
            Layout.fillWidth: true
            tone: "info"
            text: "演示模式。以上是真实规则与知识库对合成证据的结果；不会执行修复，也不能点“确认执行”。"
            symbol: "sparkle"
        }
        Callout {
            visible: root.safetyBlocked
            Layout.fillWidth: true
            tone: "fail"
            symbol: "shield"
            text: {
                if (!root.planData.safety) return "安全审查未通过。";
                var viols = L.list(root.planData.safety.violations);
                var reasons = viols.map(function (v) { return (v.action || "动作") + "：" + (v.reason || ""); }).join("；");
                return "安全审查未通过。" + (reasons.length > 0 ? reasons : "存在未授权或禁止动作。");
            }
        }
    }

    Text {
        Layout.fillWidth: true
        text: "知识库只提供“故障签名 → 修复剧本”，动作必须命中白名单；任何真实执行都会先在服务端复核计划与安全审查。"
        color: pal.faint
        font.pixelSize: 12
        wrapMode: Text.Wrap
    }
}
