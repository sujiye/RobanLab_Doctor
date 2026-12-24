import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ColumnLayout {
    id: root
    property var result: ({})
    property var run: null
    readonly property bool hasResult: result !== null && result !== undefined && typeof result === "object"
    readonly property bool isVisual: hasResult && result.general !== undefined && result.general !== null
    readonly property bool isDemo: hasResult && result.demo === true
    readonly property bool hasSummary: hasResult && result.summary !== undefined && result.summary !== null
    readonly property bool hasChecks: hasResult && L.list(result.checks).length > 0
    readonly property bool hasDiagnosis: hasResult && (
        (result.findings !== undefined && result.findings !== null) ||
        (result.hypotheses !== undefined && result.hypotheses !== null) ||
        (result.needsUserInput !== undefined && result.needsUserInput !== null))
    readonly property bool hasPlan: hasResult && (
        (result.plans !== undefined && result.plans !== null) ||
        (result.planSummary !== undefined && result.planSummary !== null))
    readonly property bool hasRepair: hasResult && (
        (result.repairParallel !== undefined && result.repairParallel !== null) ||
        (result.repair !== undefined && result.repair !== null))
    readonly property bool hasVerify: hasResult && result.verify !== undefined && result.verify !== null
    readonly property bool hasSafety: hasResult && result.safety !== undefined && result.safety !== null
    readonly property bool hasKbWrite: hasResult && result.kbWrite !== undefined && result.kbWrite !== null
    readonly property bool hasCalibration: hasResult && result.calibration !== undefined && result.calibration !== null
    readonly property bool hasGeneral: hasResult && result.general !== undefined && result.general !== null
    readonly property bool hasJoint: hasResult && result.jointIdentify !== undefined && result.jointIdentify !== null
    readonly property bool hasReport: hasResult && typeof result.reportPath === "string" && result.reportPath.length > 0
    visible: hasResult
    spacing: 10

    Callout {
        visible: root.isDemo
        Layout.fillWidth: true
        tone: "warn"
        text: "演示运行。证据是合成的，规则与知识库是真实的；没有连接机器人，也不会写报告或知识库。"
        symbol: "sparkle"
    }

    VerdictCard {
        visible: root.hasSummary
        Layout.fillWidth: true
        result: root.result || ({})
    }

    ChecksCard {
        visible: root.hasChecks
        Layout.fillWidth: true
        result: root.result || ({})
    }

    DiagnosisCard {
        visible: root.hasDiagnosis
        Layout.fillWidth: true
        result: root.result || ({})
    }

    PlanCard {
        visible: root.hasPlan
        Layout.fillWidth: true
        planData: root.result || ({})
        run: root.run
    }

    RepairCard {
        visible: root.hasRepair
        Layout.fillWidth: true
        result: root.result || ({})
    }

    VerifyCard {
        visible: root.hasVerify
        Layout.fillWidth: true
        result: root.result || ({})
    }

    SafetyCard {
        visible: !root.isVisual && root.hasSafety
        Layout.fillWidth: true
        result: root.result || ({})
    }

    KBWriteCard {
        visible: root.hasKbWrite
        Layout.fillWidth: true
        result: root.result || ({})
    }

    CalibrationCards {
        visible: root.hasCalibration
        Layout.fillWidth: true
        result: root.result || ({})
    }

    VisualCards {
        visible: root.hasGeneral
        Layout.fillWidth: true
        result: root.result || ({})
    }

    JointIdentifyCard {
        visible: root.hasJoint
        Layout.fillWidth: true
        result: root.result || ({})
    }

    SafetyCard {
        visible: root.isVisual && root.hasSafety
        Layout.fillWidth: true
        result: root.result || ({})
    }

    ReportCard {
        visible: root.hasReport
        Layout.fillWidth: true
        path: root.hasReport ? root.result.reportPath : ""
    }
}
