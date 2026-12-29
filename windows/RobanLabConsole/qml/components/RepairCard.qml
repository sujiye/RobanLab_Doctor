import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

Item {
    id: root
    property var result: ({})
    property bool isParallel: !!(result.repairParallel && typeof result.repairParallel === "object")
    property bool hasSingle: !!(result.repair && typeof result.repair === "object")
    implicitHeight: isParallel ? parallelCard.implicitHeight : (hasSingle ? singleCard.implicitHeight : 0)
    visible: isParallel || hasSingle

    ResultCard {
        id: parallelCard
        visible: root.isParallel
        readonly property var parallel: L.obj(root.result.repairParallel)
        readonly property var summary: L.obj(parallel.summary)
        readonly property var outcomes: L.list(parallel.outcomes)
        width: parent.width
        symbol: "bolt"
        tone: "orange"
        title: "修复执行"
        sub: (parallel.mode === "apply" ? "本次为真实执行模式，已通过确认门禁。" : "本次为安全演练：只做前置检查与计划，没有接触机器人。")
             + " · 并发上限 " + (parallel.concurrency !== undefined && parallel.concurrency !== null ? parallel.concurrency : 1)
             + " · 耗时 " + fmt.duration(parallel.durationMs || 0)
        pills: {
            var arr = [];
            if ((summary.success || 0) > 0) arr.push({ text: "成功 " + summary.success, tone: "ok" });
            if ((summary.failed || 0) > 0) arr.push({ text: "失败 " + summary.failed, tone: "fail" });
            if ((summary.blocked || 0) > 0) arr.push({ text: "阻止 " + summary.blocked, tone: "warn" });
            if ((summary.manual_required || 0) > 0) arr.push({ text: "人工 " + summary.manual_required, tone: "blue" });
            if ((summary.dry_run || 0) > 0) arr.push({ text: "演练 " + summary.dry_run, tone: "violet" });
            return arr;
        }
        bodySpacing: 7

        Text {
            visible: parallelCard.outcomes.length === 0
            text: "没有进入执行队列的单元。"
            color: pal.faint
            font.pixelSize: 13
        }
        Repeater {
            model: parallelCard.outcomes
            delegate: RowLayout {
                id: outRow
                required property var modelData
                readonly property var meta: L.outcomeMeta(modelData.status)
                readonly property var attempts: L.list(modelData.attempts)
                Layout.fillWidth: true
                spacing: 7
                Icon {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: 1
                    name: outRow.meta.symbol
                    color: parallelCard.toneColor(outRow.meta.tone)
                    size: 10
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6
                        Text {
                            text: outRow.modelData.unitId || outRow.modelData.component || "未命名单元"
                            color: pal.text
                            font.pixelSize: 13
                            font.weight: Font.Medium
                        }
                        Pill { text: outRow.meta.label; tone: outRow.meta.tone }
                        Pill {
                            visible: outRow.modelData.caseId !== undefined && outRow.modelData.caseId !== null
                            text: outRow.modelData.caseId || ""
                            tone: "blue"
                        }
                    }
                    RowLayout {
                        spacing: 8
                        Text {
                            text: "来源 " + L.sourceText(outRow.modelData.executedSource || outRow.modelData.planSource)
                            color: pal.faint
                            font.pixelSize: 12
                        }
                        Text {
                            visible: (outRow.modelData.durationMs || 0) > 0
                            text: fmt.duration(outRow.modelData.durationMs || 0)
                            color: pal.faint
                            font.pixelSize: 12
                        }
                        Text {
                            visible: L.list(outRow.modelData.targets).length > 0
                            text: "目标 " + L.list(outRow.modelData.targets).length + " 项"
                            color: pal.faint
                            font.pixelSize: 12
                        }
                    }
                    Text {
                        visible: (outRow.modelData.failureNote || "").length > 0
                        Layout.fillWidth: true
                        text: outRow.modelData.failureNote || ""
                        color: pal.red
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                    Flow {
                        visible: outRow.attempts.length > 0
                        Layout.fillWidth: true
                        spacing: 4
                        Repeater {
                            model: outRow.attempts.slice(0, 6)
                            delegate: Pill {
                                required property var modelData
                                text: (modelData.action || "动作") + " #" + (modelData.attempt !== undefined && modelData.attempt !== null ? modelData.attempt : 1) + " " + L.outcomeMeta(modelData.status).label
                                tone: modelData.status === "success" ? "ok" : (modelData.status === "failed" ? "fail" : "muted")
                            }
                        }
                    }
                }
            }
        }
        Callout {
            visible: root.result.demo === true
            Layout.fillWidth: true
            tone: "info"
            text: "演示结果，不包含真实动作。"
            symbol: "sparkle"
        }
    }

    ResultCard {
        id: singleCard
        visible: root.hasSingle && !root.isParallel
        readonly property var single: L.obj(root.result.repair)
        width: parent.width
        symbol: "bolt"
        tone: "orange"
        title: "修复动作"
        sub: (single.action || "白名单动作") + " · " + (single.status || "未知状态")
        bodySpacing: 7
        Callout {
            Layout.fillWidth: true
            tone: singleCard.single.status === "success" ? "ok" : "info"
            text: singleCard.single.status === "dry_run"
                  ? "本次为安全演练，没有接触机器人。"
                  : (singleCard.single.status === "success" ? "动作成功，需复检确认整体效果。" : "动作未执行或失败；请查看报告。")
        }
    }
}
