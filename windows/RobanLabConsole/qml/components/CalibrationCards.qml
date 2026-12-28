import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ColumnLayout {
    id: root
    property var result: ({})
    readonly property var cal: L.obj(result.calibration)
    readonly property var plan: (cal.plan && typeof cal.plan === "object") ? cal.plan : null
    readonly property var measurement: (cal.measurement && typeof cal.measurement === "object") ? cal.measurement : null
    readonly property var offset: (cal.offset && typeof cal.offset === "object") ? cal.offset : null
    readonly property var verify: (cal.verify && typeof cal.verify === "object") ? cal.verify : null
    readonly property var joint: root.pick(plan ? plan.jointId : undefined, measurement ? measurement.jointId : undefined)
    readonly property var delta: root.pick(plan ? plan.delta : undefined, measurement ? measurement.delta : undefined)
    readonly property var warnings: L.list(plan ? plan.warnings : null)
    readonly property bool planBlocked: !!(plan && plan.status === "blocked")
    property bool showMd: false
    visible: result.calibration !== null && result.calibration !== undefined
    spacing: 10

    Layout.fillWidth: true

    function pick(a, b) { return (a !== undefined && a !== null) ? a : b; }
    function degree(v) { return (v === undefined || v === null) ? "—" : (fmt.number(v, 2) + "°"); }

    // 零位标定计划
    ResultCard {
        visible: root.plan !== null || root.measurement !== null
        Layout.fillWidth: true
        symbol: "slider.horizontal.3"
        tone: root.planBlocked ? "fail" : "orange"
        title: "零位标定 · ID" + (root.joint !== undefined && root.joint !== null ? String(root.joint) : "—")
        sub: (root.pick(root.plan ? root.plan.layer : null, root.measurement ? root.measurement.layer : null) || "pose")
             + " 层 · 人工在环 · " + (root.measurement && root.measurement.source === "phone" ? "手机测量" : "人工测量")
        pills: [{ text: root.planBlocked ? "BLOCKED" : "OFFSET ONLY", tone: root.planBlocked ? "fail" : "orange" }]
        bodySpacing: 6

        KVRow {
            Layout.fillWidth: true; key: "期望角度"; mono: true
            value: root.degree(root.pick(root.plan ? root.plan.expectedAngle : null, root.measurement ? root.measurement.expectedAngle : null))
        }
        KVRow {
            Layout.fillWidth: true; key: "实测角度"; mono: true
            value: root.degree(root.pick(root.plan ? root.plan.actualAngle : null, root.measurement ? root.measurement.actualAngle : null))
        }
        KVRow { Layout.fillWidth: true; key: "偏差 delta"; value: root.degree(root.delta); mono: true }
        KVRow { Layout.fillWidth: true; key: "offset 文件"; value: (root.plan && root.plan.layerPath) || "—"; mono: true }
        KVRow {
            Layout.fillWidth: true; key: "修正方向 sign"; mono: true
            value: (root.plan && root.plan.sign !== undefined && root.plan.sign !== null) ? String(root.plan.sign) : "—"
        }
        Repeater {
            model: root.warnings
            delegate: Callout {
                required property var modelData
                Layout.fillWidth: true
                tone: "warn"
                text: String(modelData)
                symbol: "exclamationmark.triangle"
            }
        }
        Callout {
            visible: root.planBlocked
            Layout.fillWidth: true
            tone: "fail"
            text: "偏差过大，流程已阻止。优先检查舵机臂齿位、连杆和装配，不要只靠软件 offset 补偿。"
            symbol: "xmark.circle"
        }
    }

    // 候选 offset
    ResultCard {
        visible: root.offset !== null
        Layout.fillWidth: true
        symbol: "bolt"
        tone: "amber"
        title: "候选 offset 已生成"
        sub: (root.offset ? (root.offset.layer || "pose") : "pose") + " 层 · ID"
             + (root.offset && root.offset.jointId !== undefined && root.offset.jointId !== null ? String(root.offset.jointId) : "—")
             + " · 只生成补丁，不写机器人"
        pills: [{ text: "HUMAN APPLY", tone: "orange" }]
        bodySpacing: 10

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 66
            radius: 8
            color: pal.panelAlt
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 10
                ColumnLayout {
                    Layout.alignment: Qt.AlignVCenter
                    spacing: 2
                    Text { text: "当前 offset"; color: pal.muted; font.pixelSize: 11 }
                    Text {
                        text: root.offset ? (fmt.number(root.offset.currentOffset, 2) + "°") : "—"
                        color: pal.text
                        font.pixelSize: 20
                        font.weight: Font.Bold
                        font.family: "Consolas"
                    }
                }
                Icon { name: "arrow.right"; color: pal.faint; size: 12 }
                ColumnLayout {
                    Layout.alignment: Qt.AlignVCenter
                    spacing: 2
                    Text { text: "候选 offset"; color: pal.muted; font.pixelSize: 11 }
                    Text {
                        text: root.offset ? (fmt.number(root.offset.candidateOffset, 2) + "°") : "—"
                        color: pal.orange
                        font.pixelSize: 20
                        font.weight: Font.Bold
                        font.family: "Consolas"
                    }
                }
                Item { Layout.fillWidth: true }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            Repeater {
                model: [
                    "由你审阅 " + fmt.fileName(root.offset ? (root.offset.applyScriptPath || "") : "") + "，在机器人上手动运行。",
                    "手动重启 BodyHub（或在厂家流程下重新加载 offset）。agent 不会重启。",
                    "把关节放回同一参考姿态，再运行 offset 复检并人工目视确认。"
                ]
                delegate: RowLayout {
                    id: stepRow
                    required property var modelData
                    required property int index
                    Layout.fillWidth: true
                    spacing: 6
                    Text {
                        Layout.alignment: Qt.AlignTop
                        Layout.preferredWidth: 12
                        text: String(stepRow.index + 1)
                        color: pal.orange
                        font.pixelSize: 11
                        font.weight: Font.Bold
                        font.family: "Consolas"
                    }
                    Text {
                        Layout.fillWidth: true
                        text: stepRow.modelData
                        color: pal.muted
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            SectionTitle { symbol: "doc.text"; text: "生成的文件" }
            ArtifactButton { path: root.offset ? (root.offset.backupPath || "") : ""; label: "原始 offset 备份" }
            ArtifactButton { path: root.offset ? (root.offset.patchPath || "") : ""; label: "候选 offset 补丁" }
            ArtifactButton {
                path: root.offset ? (root.offset.applyScriptPath || "") : ""
                label: "人工 apply 脚本（agent 不执行）"
                symbol: "terminal"
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            Btn {
                text: "复检 offset"
                kind: "secondary"
                small: true
                onClicked: {
                    app.set_ui("calVerifyJoint", String(root.offset && root.offset.jointId !== undefined && root.offset.jointId !== null ? root.offset.jointId : 7));
                    app.set_ui("calVerifyOffset", root.offset ? fmt.number(root.offset.candidateOffset, 2) : "");
                    app.go_calibration("calibrate");
                }
            }
            Item { Layout.fillWidth: true }
            Text { text: "apply 必须由人工完成"; color: pal.faint; font.pixelSize: 11 }
        }
    }

    // offset 复检
    ResultCard {
        id: verifyCard
        visible: root.verify !== null
        readonly property bool ok: root.verify && root.verify.matches === true
        Layout.fillWidth: true
        symbol: ok ? "checkmark.shield" : "exclamationmark.triangle"
        tone: ok ? "accent" : "fail"
        title: "offset 复检"
        sub: "只读比对 " + (root.verify ? (root.verify.layer || "pose") : "pose") + " 层 · ID"
             + (root.verify && root.verify.jointId !== undefined && root.verify.jointId !== null ? String(root.verify.jointId) : "—")
        pills: [{ text: ok ? "MATCH" : "CHECK", tone: ok ? "ok" : "fail" }]
        bodySpacing: 6

        KVRow { Layout.fillWidth: true; key: "当前 offset"; value: root.verify ? root.degree(root.verify.currentOffset) : "—"; mono: true }
        KVRow { Layout.fillWidth: true; key: "期望 offset"; value: root.verify ? root.degree(root.verify.expectedOffset) : "—"; mono: true }
        KVRow { Layout.fillWidth: true; key: "容差"; value: root.verify ? root.degree(root.verify.tolerance) : "—"; mono: true }
        Callout {
            Layout.fillWidth: true
            tone: "info"
            text: "offset 数值匹配不等于机械零点正确：仍需人工在参考姿态复测实际角度。"
            symbol: "eye"
        }
    }

    // 标定记录
    ResultCard {
        visible: (root.cal.reportPath || "").length > 0 || (root.cal.reportMarkdown || "").length > 0
        Layout.fillWidth: true
        symbol: "doc.text"
        tone: "blue"
        title: "标定记录"
        sub: root.cal.reportPath || "本次标定记录"
        bodySpacing: 8

        ColumnLayout {
            visible: (root.cal.reportMarkdown || "").length > 0
            Layout.fillWidth: true
            spacing: 6
            Btn {
                text: root.showMd ? "收起 Markdown 记录" : "展开 Markdown 记录"
                kind: "ghost"
                small: true
                onClicked: root.showMd = !root.showMd
            }
            MarkdownView {
                visible: root.showMd
                Layout.fillWidth: true
                source: root.cal.reportMarkdown || ""
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            Btn {
                visible: (root.cal.reportPath || "").length > 0
                text: "打开报告"
                kind: "secondary"
                small: true
                onClicked: {
                    app.navigate("reports");
                    app.load_reports();
                    app.load_report(root.cal.reportPath);
                }
            }
            Btn {
                visible: (root.cal.reportPath || "").length > 0
                text: "复制路径"
                kind: "ghost"
                small: true
                onClicked: app.copy_to_pasteboard(root.cal.reportPath)
            }
            Item { Layout.fillWidth: true }
            Btn { text: "打开标定页"; kind: "ghost"; small: true; onClicked: app.go_calibration("calibrate") }
        }
    }
}
