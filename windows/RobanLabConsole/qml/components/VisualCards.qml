import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "../labels.js" as L

ColumnLayout {
    id: root
    property var result: ({})
    property string zoomUrl: ""
    property string zoomTitle: ""
    readonly property var general: (result.general && typeof result.general === "object") ? result.general : null
    readonly property var symptom: (general && general.symptom && typeof general.symptom === "object") ? general.symptom : null
    readonly property var evidence: (general && general.visualEvidence && typeof general.visualEvidence === "object") ? general.visualEvidence : null
    readonly property var obs: (evidence && evidence.visionObservations && typeof evidence.visionObservations === "object") ? evidence.visionObservations : null
    readonly property var diagnosis: (general && general.generalDiagnosis && typeof general.generalDiagnosis === "object") ? general.generalDiagnosis : null
    visible: general !== null
    Layout.fillWidth: true
    spacing: 10

    function confidenceLabel(v) {
        return L.confidenceText(v);
    }

    Popup {
        id: evidenceZoomPopup
        parent: Overlay.overlay
        anchors.centerIn: parent
        width: Math.min(820, parent ? parent.width - 48 : 760)
        height: Math.min(620, parent ? parent.height - 48 : 560)
        modal: true
        focus: true
        padding: 14
        background: Rectangle { color: pal.panel; radius: 12; border.width: 1; border.color: pal.lineStrong }
        contentItem: ColumnLayout {
            spacing: 8
            RowLayout {
                Layout.fillWidth: true
                Text {
                    Layout.fillWidth: true
                    text: root.zoomTitle || "视觉证据原图"
                    color: pal.text
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    elide: Text.ElideMiddle
                }
                Btn { text: ""; iconName: "xmark"; kind: "ghost"; small: true; onClicked: evidenceZoomPopup.close() }
            }
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                radius: 8
                color: pal.panelAlt
                clip: true
                Image {
                    anchors.fill: parent
                    anchors.margins: 6
                    source: root.zoomUrl
                    fillMode: Image.PreserveAspectFit
                    asynchronous: true
                    cache: false
                }
            }
        }
    }

    Callout {
        visible: root.symptom !== null && root.symptom.redFlags === true
        Layout.fillWidth: true
        tone: "fail"
        text: "检测到高风险描述（冒烟/焦味/过热/跌落）。请先停止机器人并人工断电检查，不要继续运行或执行动作。"
        symbol: "exclamationmark.triangle"
    }

    // 症状理解
    ResultCard {
        visible: root.symptom !== null
        Layout.fillWidth: true
        symbol: "message"
        tone: "blue"
        title: "症状理解"
        sub: "结合现场主诉、画面观察与只读探测数据综合归因"
        pills: [{
            text: L.severityText((root.symptom && root.symptom.severity) || "low"),
            tone: root.symptom && root.symptom.severity === "critical" ? "fail" : (root.symptom && root.symptom.severity === "medium" ? "warn" : "muted")
        }]
        bodySpacing: 6
        Text {
            Layout.fillWidth: true
            text: (root.symptom && root.symptom.description) || "（未填写描述）"
            color: pal.text
            font.pixelSize: 14
            wrapMode: Text.Wrap
        }
        Flow {
            visible: root.symptom && L.list(root.symptom.tags).length > 0
            Layout.fillWidth: true
            spacing: 4
            Repeater {
                model: root.symptom ? L.list(root.symptom.tags) : []
                delegate: Pill { required property var modelData; text: String(modelData); tone: "violet" }
            }
        }
        SectionTitle {
            visible: root.symptom && L.list(root.symptom.questions).length > 0
            symbol: "questionmark.circle"
            text: "建议补充"
        }
        Repeater {
            model: root.symptom ? L.list(root.symptom.questions) : []
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 6
                Icon {
                    Layout.alignment: Qt.AlignTop
                    Layout.topMargin: 1
                    name: "questionmark.circle"
                    color: pal.blue
                    size: 9
                }
                Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap }
            }
        }
    }

    // 现场实测（按描述自动发出的只读指令）
    ActiveTestsCard {
        visible: root.general !== null && root.general.activeTests !== undefined && root.general.activeTests !== null
        Layout.fillWidth: true
        activeTests: root.general ? (root.general.activeTests || null) : null
    }

    // 视觉证据
    ResultCard {
        id: evidenceCard
        visible: root.evidence !== null
        readonly property var images: root.evidence ? L.list(root.evidence.images) : []
        readonly property var obs: root.obs
        Layout.fillWidth: true
        symbol: "camera"
        tone: "blue"
        title: "视觉证据"
        sub: images.length + " 张图片 · " + (root.evidence && root.evidence.hasObservations === true ? "已填写结构化观察" : "尚未填写观察")
        pills: [{
            text: root.evidence && root.evidence.ready === true ? "证据齐全" : "待补充",
            tone: root.evidence && root.evidence.ready === true ? "ok" : "warn"
        }]
        bodySpacing: 8

        Flow {
            visible: evidenceCard.images.length > 0
            Layout.fillWidth: true
            spacing: 6
            height: childrenRect.height
            Repeater {
                model: evidenceCard.images.slice(0, 6)
                delegate: Rectangle {
                    id: imgBox
                    required property var modelData
                    readonly property string resolvedUrl: imgBox.modelData && imgBox.modelData.path ? app.image_url(imgBox.modelData.path) : ""
                    width: 112
                    height: 92
                    radius: 6
                    color: pal.panelAlt
                    border.width: 1
                    border.color: pal.line
                    clip: true
                    Image {
                        id: thumbImg
                        anchors.fill: parent
                        anchors.margins: 1
                        visible: status === Image.Ready
                        source: imgBox.resolvedUrl
                        fillMode: Image.PreserveAspectCrop
                        asynchronous: true
                        cache: false
                    }
                    Icon {
                        visible: thumbImg.status !== Image.Ready
                        anchors.centerIn: parent
                        name: "photo"
                        color: pal.faint
                        size: 18
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        enabled: imgBox.resolvedUrl.length > 0
                        onClicked: {
                            root.zoomUrl = imgBox.resolvedUrl;
                            root.zoomTitle = (imgBox.modelData && imgBox.modelData.name) || fmt.fileName(imgBox.modelData && imgBox.modelData.path) || "视觉证据原图";
                            evidenceZoomPopup.open();
                        }
                    }
                }
            }
        }

        ColumnLayout {
            visible: evidenceCard.obs !== null
            Layout.fillWidth: true
            spacing: 4
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.scene || "").length > 0; key: "场景"; value: evidenceCard.obs ? (evidenceCard.obs.scene || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.robotPose || "").length > 0; key: "机器人姿态"; value: evidenceCard.obs ? (evidenceCard.obs.robotPose || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.affectedPart || "").length > 0; key: "受影响部位"; value: evidenceCard.obs ? (evidenceCard.obs.affectedPart || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.cables || "").length > 0; key: "线缆"; value: evidenceCard.obs ? (evidenceCard.obs.cables || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.connectors || "").length > 0; key: "接头"; value: evidenceCard.obs ? (evidenceCard.obs.connectors || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.leds || "").length > 0; key: "指示灯"; value: evidenceCard.obs ? (evidenceCard.obs.leds || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.screenText || "").length > 0; key: "屏幕文字"; value: evidenceCard.obs ? (evidenceCard.obs.screenText || "") : "" }
            KVRow { Layout.fillWidth: true; visible: (evidenceCard.obs && evidenceCard.obs.damage || "").length > 0; key: "损伤"; value: evidenceCard.obs ? (evidenceCard.obs.damage || "") : "" }
        }

        SectionTitle {
            visible: evidenceCard.obs !== null && L.list(evidenceCard.obs.visibleFacts).length > 0
            symbol: "eye"
            text: "画面中可见"
        }
        Repeater {
            model: evidenceCard.obs ? L.list(evidenceCard.obs.visibleFacts) : []
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 6
                Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 1; name: "eye"; color: pal.blue; size: 9 }
                Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap }
            }
        }

        SectionTitle {
            visible: evidenceCard.obs !== null && L.list(evidenceCard.obs.uncertainties).length > 0
            symbol: "questionmark.circle"
            text: "无法确认"
        }
        Repeater {
            model: evidenceCard.obs ? L.list(evidenceCard.obs.uncertainties) : []
            delegate: RowLayout {
                required property var modelData
                Layout.fillWidth: true
                spacing: 6
                Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 1; name: "questionmark.circle"; color: pal.warn; size: 9 }
                Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 13; wrapMode: Text.Wrap }
            }
        }

        Callout {
            visible: root.evidence !== null && L.list(root.evidence.missing).length > 0
            Layout.fillWidth: true
            tone: "warn"
            text: root.evidence ? L.list(root.evidence.missing).join("；") : ""
            symbol: "exclamationmark.triangle"
        }
    }

    // 候选原因（视觉诊断）
    ResultCard {
        id: diagCard
        visible: root.diagnosis !== null
        readonly property var hypotheses: root.diagnosis ? L.list(root.diagnosis.hypotheses) : []
        Layout.fillWidth: true
        symbol: "sparkles"
        tone: "violet"
        title: "候选原因"
        sub: "描述 + 视觉 + 软件证据交叉校验 · " + hypotheses.length + " 个候选"
        bodySpacing: 8

        Text {
            visible: diagCard.hypotheses.length === 0
            text: "没有可用候选原因。"
            color: pal.faint
            font.pixelSize: 13
        }
        Repeater {
            model: diagCard.hypotheses
            delegate: Rectangle {
                id: ghCard
                required property var modelData
                readonly property var evidenceList: L.list(modelData.evidence)
                readonly property var nextChecks: L.list(modelData.nextChecks)
                readonly property var manualActions: L.list(modelData.manualActions)
                Layout.fillWidth: true
                implicitHeight: ghCol.implicitHeight + 16
                radius: 8
                color: Qt.rgba(pal.panelAlt.r, pal.panelAlt.g, pal.panelAlt.b, 0.6)
                ColumnLayout {
                    id: ghCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 8
                    spacing: 3
                    RowLayout {
                        spacing: 6
                        Text {
                            text: ghCard.modelData.id || ghCard.modelData.category || "候选原因"
                            color: pal.muted
                            font.pixelSize: 13
                            font.family: "Consolas"
                        }
                        Pill { text: "置信度 " + root.confidenceLabel(ghCard.modelData.confidence); tone: "muted" }
                    }
                    Text {
                        Layout.fillWidth: true
                        text: ghCard.modelData.cause || ghCard.modelData.statement || ""
                        color: pal.text
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                    }
                    Flow {
                        visible: ghCard.evidenceList.length > 0
                        Layout.fillWidth: true
                        spacing: 4
                        Repeater {
                            model: ghCard.evidenceList.slice(0, 6)
                            delegate: Pill { required property var modelData; text: String(modelData); tone: "muted" }
                        }
                    }
                    Repeater {
                        model: ghCard.nextChecks
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            spacing: 5
                            Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 1; name: "arrow.right"; color: pal.blue; size: 8 }
                            Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 12; wrapMode: Text.Wrap }
                        }
                    }
                    Repeater {
                        model: ghCard.manualActions
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            spacing: 5
                            Icon { Layout.alignment: Qt.AlignTop; Layout.topMargin: 1; name: "lock"; color: pal.orange; size: 8 }
                            Text { Layout.fillWidth: true; text: String(modelData); color: pal.text; font.pixelSize: 12; wrapMode: Text.Wrap }
                        }
                    }
                }
            }
        }
        Callout {
            visible: root.diagnosis !== null && (root.diagnosis.recommendedWorkflow || "").length > 0
            Layout.fillWidth: true
            tone: "info"
            text: "推荐下一步：" + (root.diagnosis ? (root.diagnosis.recommendedWorkflow || "") : "")
            symbol: "arrow.right"
        }
        Text {
            Layout.fillWidth: true
            text: "结合照片、现场描述与运行数据交叉定位可能原因；遇冒烟、焦味或过热请先断电。"
            color: pal.faint
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }

    ReportCard {
        visible: root.general !== null && (root.general.reportPath || "").length > 0
        Layout.fillWidth: true
        path: root.general ? (root.general.reportPath || "") : ""
    }
}
