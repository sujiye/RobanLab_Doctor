import QtQuick
import QtQuick.Layouts
import "../labels.js" as L

ColumnLayout {
    id: root
    property var result: ({})
    property var run: null
    readonly property bool hasResult: result !== null && result !== undefined && typeof result === "object"
    readonly property bool isDemo: hasResult && (result.demo === true || (run !== null && run.demo === true))
    readonly property bool hasSummary: hasResult && result.summary !== undefined && result.summary !== null
    readonly property bool hasChecks: hasResult && L.list(result.checks).length > 0
    readonly property bool hasDiagnosis: hasResult && (
        L.list(result.findings).length > 0 ||
        L.list(result.hypotheses).length > 0 ||
        L.list(result.needsUserInput).length > 0)
    readonly property bool hasPlan: hasResult && (
        L.list(result.plans).length > 0 ||
        (result.planSummary !== undefined && result.planSummary !== null))
    readonly property bool hasRepair: hasResult && (
        (result.repairParallel !== undefined && result.repairParallel !== null) ||
        (result.repair !== undefined && result.repair !== null))
    readonly property bool hasVerify: hasResult && result.verify !== undefined && result.verify !== null
    readonly property bool hasSafety: hasResult && result.safety !== undefined && result.safety !== null
    readonly property bool hasKbWrite: hasResult && result.kbWrite !== undefined && result.kbWrite !== null
    readonly property bool hasCalibration: {
        if (!hasResult || !result.calibration || typeof result.calibration !== "object") return false;
        var c = result.calibration;
        return !!(c.plan || c.measurement || c.offset || c.verify || c.reportPath);
    }
    readonly property bool hasGeneral: {
        if (!hasResult || !result.general || typeof result.general !== "object") return false;
        var g = result.general;
        return !!(g.symptom || g.visualEvidence || g.generalDiagnosis || g.activeTests || g.reportPath);
    }
    readonly property bool isVisual: hasGeneral || (run !== null && run.action === "visual")
    readonly property bool hasJoint: hasResult && result.jointIdentify !== undefined && result.jointIdentify !== null
    readonly property bool hasReport: hasResult && typeof result.reportPath === "string" && result.reportPath.length > 0
    visible: hasResult
    spacing: 12

    Callout {
        visible: root.isDemo
        Layout.fillWidth: true
        tone: "info"
        text: "当前展示为本地合成演示数据，用于预览自检、归因与修复计划流程。"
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
