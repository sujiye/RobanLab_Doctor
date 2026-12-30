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
    readonly property bool demo: planData.demo === true || (run !== null && run.demo === true)
    readonly property bool safetyBlocked: !!(planData.safety && planData.safety.approved === false)
    readonly property var activeSession: app.stateStore.data.activeSession
    readonly property bool planFresh: !!(activeSession && activeSession.lastPlan && fmt.planFresh(activeSession.lastPlan.at))
    readonly property bool hasRobot: !!(activeSession && activeSession.robot)
    readonly property bool hasRunning: app.stateStore.data.hasRunningRun === true
    readonly property bool canExecute: ready.length > 0 && !demo && hasRobot && !safetyBlocked && planFresh
    readonly property int kbHits: lookups.filter(function (x) { return x.matched === true; }).length
    readonly property int kbSummaryHits: (summary && summary.kbHits) || 0

    // 共享列宽模型：表头与数据行严格共用，彻底杜绝列错位与来源/状态胶囊重叠
    readonly property bool wideTable: tableBox.width >= 760
    readonly property real colSev: 76
    readonly property real colSource: 124
    readonly property real colStatus: 86
    readonly property real colKb: Math.max(200, Math.min(340, Math.floor((tableBox.width - 32) * 0.30)))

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
    pills: kbSummaryHits > 0 ? [{ text: "知识库命中 " + kbSummaryHits, tone: "blue", symbol: "book" }] : []
    bodySpacing: 12

    function lookupOf(plan) {
        for (var i = 0; i < lookups.length; i++) if (lookups[i].unitId === plan.unitId) return lookups[i];
        return null;
    }
    function checksText(plan) {
        var arr = (plan.unit && L.list(plan.unit.checks).length > 0) ? L.list(plan.unit.checks) : L.list(plan.checks);
        return arr.join(", ");
    }

    // 计划列表（宽屏 5 列对齐表 / 窄屏自动切换两行摘要）
    Rectangle {
        id: tableBox
        visible: root.plans.length > 0
        Layout.fillWidth: true
        implicitHeight: tableCol.implicitHeight
        radius: 10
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

            // 宽屏表头
            Rectangle {
                visible: root.wideTable
                Layout.fillWidth: true
                implicitHeight: 36
                color: pal.panelAlt
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    spacing: 10
                    Text {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 160
                        text: "组件 / 检查项"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Text {
                        Layout.minimumWidth: root.colSev
                        Layout.preferredWidth: root.colSev
                        Layout.maximumWidth: root.colSev
                        text: "严重度"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Text {
                        Layout.minimumWidth: root.colKb
                        Layout.preferredWidth: root.colKb
                        Layout.maximumWidth: root.colKb
                        text: "知识库匹配"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Text {
                        Layout.minimumWidth: root.colSource
                        Layout.preferredWidth: root.colSource
                        Layout.maximumWidth: root.colSource
                        text: "来源"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Text {
                        Layout.minimumWidth: root.colStatus
                        Layout.preferredWidth: root.colStatus
                        Layout.maximumWidth: root.colStatus
                        text: "状态"
                        color: pal.muted
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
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

                    // 宽屏 5 列行
                    RowLayout {
                        visible: root.wideTable
                        Layout.fillWidth: true
                        Layout.leftMargin: 12
                        Layout.rightMargin: 12
                        Layout.topMargin: 10
                        Layout.bottomMargin: 10
                        spacing: 10

                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 160
                            spacing: 2
                            Text {
                                Layout.fillWidth: true
                                text: planRow.modelData.title || planRow.modelData.unitId || ""
                                color: pal.text
                                font.pixelSize: 14
                                font.weight: Font.Medium
                                wrapMode: Text.Wrap
                                maximumLineCount: 2
                                elide: Text.ElideRight
                            }
                            Text {
                                Layout.fillWidth: true
                                text: planRow.checks.length > 0 ? planRow.checks : (planRow.modelData.unitId || "")
                                color: pal.muted
                                font.pixelSize: 12
                                font.family: "Consolas"
                                elide: Text.ElideRight
                            }
                        }

                        Item {
                            Layout.minimumWidth: root.colSev
                            Layout.preferredWidth: root.colSev
                            Layout.maximumWidth: root.colSev
                            Layout.preferredHeight: sevPill.implicitHeight
                            Pill {
                                id: sevPill
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                text: L.severityText(planRow.modelData.severity)
                                tone: L.severityTone(planRow.modelData.severity)
                            }
                        }

                        ColumnLayout {
                            Layout.minimumWidth: root.colKb
                            Layout.preferredWidth: root.colKb
                            Layout.maximumWidth: root.colKb
                            spacing: 2
                            Text {
                                visible: planRow.caseId !== null && planRow.caseId !== undefined
                                Layout.fillWidth: true
                                text: planRow.caseTitle || planRow.caseId || ""
                                color: pal.blue
                                font.pixelSize: 13
                                wrapMode: Text.Wrap
                                maximumLineCount: 2
                                elide: Text.ElideRight
                            }
                            Text {
                                visible: planRow.caseId !== null && planRow.caseId !== undefined
                                Layout.fillWidth: true
                                text: "相关度 " + fmt.number(planRow.score, 2) + (planRow.modelData.recurrence === true ? " · 复发" : "")
                                color: pal.muted
                                font.pixelSize: 12
                                font.family: "Consolas"
                                elide: Text.ElideRight
                            }
                            Text {
                                visible: planRow.caseId === null || planRow.caseId === undefined
                                Layout.fillWidth: true
                                text: "未命中"
                                color: pal.muted
                                font.pixelSize: 13
                            }
                        }

                        Item {
                            Layout.minimumWidth: root.colSource
                            Layout.preferredWidth: root.colSource
                            Layout.maximumWidth: root.colSource
                            Layout.preferredHeight: srcPill.implicitHeight
                            clip: true
                            Pill {
                                id: srcPill
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                maxTextWidth: root.colSource - 18
                                text: L.sourceText(planRow.modelData.source)
                                tone: "muted"
                            }
                        }

                        Item {
                            Layout.minimumWidth: root.colStatus
                            Layout.preferredWidth: root.colStatus
                            Layout.maximumWidth: root.colStatus
                            Layout.preferredHeight: stPill.implicitHeight
                            clip: true
                            Pill {
                                id: stPill
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                maxTextWidth: root.colStatus - 16
                                text: L.planStatusText(planRow.modelData.status)
                                tone: planRow.modelData.status === "ready" ? "accent" : (planRow.modelData.status === "blocked" ? "fail" : "blue")
                            }
                        }
                    }

                    // 窄屏两行紧凑摘要
                    ColumnLayout {
                        visible: !root.wideTable
                        Layout.fillWidth: true
                        Layout.margins: 12
                        spacing: 6
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8
                            Text {
                                Layout.fillWidth: true
                                text: planRow.modelData.title || planRow.modelData.unitId || ""
                                color: pal.text
                                font.pixelSize: 14
                                font.weight: Font.Medium
                                wrapMode: Text.Wrap
                            }
                            Pill {
                                text: L.severityText(planRow.modelData.severity)
                                tone: L.severityTone(planRow.modelData.severity)
                            }
                        }
                        Text {
                            visible: planRow.caseId !== null && planRow.caseId !== undefined
                            Layout.fillWidth: true
                            text: (planRow.caseTitle || planRow.caseId || "") + "（相关度 " + fmt.number(planRow.score, 2) + "）"
                            color: pal.blue
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                        }
                        Flow {
                            Layout.fillWidth: true
                            spacing: 6
                            Pill { text: L.sourceText(planRow.modelData.source); tone: "muted" }
                            Pill {
                                text: L.planStatusText(planRow.modelData.status)
                                tone: planRow.modelData.status === "ready" ? "accent" : (planRow.modelData.status === "blocked" ? "fail" : "blue")
                            }
                            Text {
                                text: planRow.checks.length > 0 ? planRow.checks : (planRow.modelData.unitId || "")
                                color: pal.muted
                                font.pixelSize: 12
                                font.family: "Consolas"
                            }
                        }
                    }

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 1
                        color: Qt.rgba(pal.line.r, pal.line.g, pal.line.b, 0.7)
                    }
                }
            }
        }
    }

    // 操作区（Demo 模式下隐藏真实工作流执行按钮，避免误触发真实任务）
    ColumnLayout {
        Layout.fillWidth: true
        spacing: 10

        RowLayout {
            visible: root.ready.length > 0 && !root.demo
            Layout.fillWidth: true
            spacing: 10
            Pill { text: "执行需确认"; tone: "orange"; symbol: "bolt" }
            Text {
                Layout.fillWidth: true
                text: root.ready.length + " 个单元可自动执行，可先演练或直接确认修复。"
                color: pal.muted
                font.pixelSize: 13
                wrapMode: Text.Wrap
            }
            Btn {
                text: "运行安全演练"
                kind: "secondary"
                enabled: !root.hasRunning
                onClicked: app.start_action_run("workflow", "auto")
            }
            Btn {
                text: "确认执行修复…"
                kind: "amber"
                enabled: root.canExecute
                onClicked: app.request_approval()
            }
        }

        // 人工单元
        ColumnLayout {
            visible: root.manual.length > 0
            Layout.fillWidth: true
            spacing: 6
            Pill { text: root.manual.length + " 个单元建议人工处理"; tone: "blue" }
            Repeater {
                model: root.manual.slice(0, 3)
                delegate: Text {
                    required property var modelData
                    Layout.fillWidth: true
                    text: (modelData.title || modelData.unitId || "") + "：" + (modelData.reason || "需要人工检查。")
                    color: pal.muted
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
            }
            Text {
                visible: root.manual.length > 3
                text: "其余 " + (root.manual.length - 3) + " 个单元详见上方计划表或完整报告。"
                color: pal.muted
                font.pixelSize: 13
            }
        }

        // 阻止单元
        ColumnLayout {
            visible: root.blocked.length > 0
            Layout.fillWidth: true
            spacing: 6
            Pill { text: root.blocked.length + " 个单元已阻止"; tone: "fail" }
            Repeater {
                model: root.blocked.slice(0, 3)
                delegate: Text {
                    required property var modelData
                    Layout.fillWidth: true
                    text: modelData.reason || "安全条件未满足或处于冷却期。"
                    color: pal.muted
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                }
            }
        }

        Callout {
            visible: root.recurrences.length > 0
            Layout.fillWidth: true
            tone: "fail"
            text: "该故障在修复后短时间内再次出现，请先检查线缆、供电或硬件接口。"
            symbol: "exclamationmark.triangle"
        }
        Callout {
            visible: root.demo
            Layout.fillWidth: true
            tone: "info"
            text: "演示模式下仅展示知识库匹配与修复规划，连接真实机器人后可直接执行并复检。"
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
}
