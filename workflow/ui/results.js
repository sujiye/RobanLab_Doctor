'use strict';

const { summarizeState } = require('../harness-adapter.example.js');

function summarizeProbe(probe) {
  if (!probe) return null;
  return {
    // 客户端需要据此判断 SSH 是否真的可达（连接验证）。
    time: probe.time || null,
    // 机器人主机名（用于实验室 20 台台账发现“镜像同名”撞车）。
    hostname: probe.host || '',
    sshOk: probe.sshOk === true ? true : probe.sshOk === false ? false : null,
    sshExitCode: probe.sshExitCode ?? null,
    stderrTail: probe.stderrTail || [],
    uptime: probe.uptime || null,
    uptimeSeconds: probe.uptimeSeconds ?? null,
    ntpSynced: probe.ntpSynced || null,
    diskUsedPct: probe.diskUsedPct ?? null,
    memAvailMb: probe.memAvailMb ?? null,
    memTotalMb: probe.memTotalMb ?? null,
    usbServo: probe.usbServo || null,
    usbCam: probe.usbCam || null,
    videoNodeCount: probe.videoNodeCount ?? null,
    rosMaster: probe.rosMaster || null,
    nodeCount: probe.nodeCount ?? null,
    nodes: probe.nodes || [],
    robotModel: probe.robotModel || null,
    osRelease: probe.osRelease || null,
    rosDistro: probe.rosDistro || null,
    repo: probe.repo || null,
    boot: probe.boot || null,
    zeroPoint: probe.zeroPoint || null,
    officialCheck: probe.officialCheck || null,
    chinLaunch: probe.chinLaunch || null,
    bodyhubNode: probe.bodyhubNode || null,
    bodyhubState: probe.bodyhubState || null,
    poseQueue: probe.poseQueue ?? null,
    jointQueue: probe.jointQueue ?? null,
    masterId: probe.masterId ?? null,
    jointCount: probe.jointCount ?? null,
    jointAngles: probe.jointAngles || [],
    temperatures: probe.temperatures || [],
    tempZeroIds: probe.tempZeroIds || [],
    servoScanIds: probe.servoScanIds || [],
    rates: probe.rates || null,
    battery: probe.battery || null,
    chinCameraNode: probe.chinCameraNode || null,
    realsenseNode: probe.realsenseNode || null,
    logs: probe.logs || null,
    usb: probe.usb || null,
    topics: probe.topics || null,
    bodyhubServices: probe.bodyhubServices ?? null
  };
}

function compactPlans(plans) {
  return (plans || []).map((plan) => {
    const matched = plan.match || null;
    return {
    unitId: plan.unitId,
    title: plan.title,
    component: plan.component,
    severity: plan.severity,
    status: plan.status,
    source: plan.source,
    caseId: plan.caseId || (matched && matched.caseId) || null,
    caseTitle: plan.caseTitle || (matched && matched.caseTitle) || null,
    score: plan.score == null ? (matched && matched.score != null ? matched.score : null) : plan.score,
    playbook: plan.playbook || [],
    reason: plan.reason || '',
    recurrence: plan.recurrence || null,
    unit: plan.unit
      ? {
          id: plan.unit.id,
          component: plan.unit.component,
          title: plan.unit.title,
          severity: plan.unit.severity,
          checks: plan.unit.checks,
          targets: plan.unit.targets,
          locks: plan.unit.locks,
          autoRepairable: plan.unit.autoRepairable,
          manualReason: plan.unit.manualReason || ''
        }
      : null
    };
  });
}

/** 只把当前阶段产生的新鲜字段推给 UI，避免每个事件都携带整份 state。 */
function extractPatch(phaseId, state, out) {
  const data = {};
  if (state.probe) data.probe = summarizeProbe(state.probe);
  if (state.checks) data.checks = state.checks;
  if (state.summary) data.summary = state.summary;
  if (state.findings) data.findings = state.findings;
  if (state.hypotheses) data.hypotheses = state.hypotheses;
  if (state.repairCandidates) data.repairCandidates = state.repairCandidates;
  if (state.needsUserInput) data.needsUserInput = state.needsUserInput;
  if (state.units) data.units = state.units;
  if (state.plans) data.plans = compactPlans(state.plans);
  if (state.kbLookups) data.kbLookups = state.kbLookups;
  if (state.planSummary) data.planSummary = state.planSummary;
  if (state.recurrences) data.recurrences = state.recurrences;
  if (state.safety) data.safety = state.safety;
  if (state.repairParallel) data.repairParallel = state.repairParallel;
  if (state.repair) data.repair = state.repair;
  if (state.verify) data.verify = state.verify;
  if (state.kbWrite) data.kbWrite = state.kbWrite;
  if (state.baseline) data.baseline = state.baseline;
  if (state.symptom) data.symptom = state.symptom;
  if (state.visualEvidence) data.visualEvidence = state.visualEvidence;
  if (state.generalDiagnosis) data.generalDiagnosis = state.generalDiagnosis;
  if (state.activeTests && Array.isArray(state.activeTests.steps) && state.activeTests.steps.length) {
    data.activeTests = state.activeTests;
  }
  if (state.calibrationPlan) data.calibrationPlan = state.calibrationPlan;
  if (state.calibrationMeasurement) data.calibrationMeasurement = state.calibrationMeasurement;
  if (state.calibrationOffset) data.calibrationOffset = state.calibrationOffset;
  if (state.calibrationVerify) data.calibrationVerify = state.calibrationVerify;
  if (state.jointIdentify) data.jointIdentify = state.jointIdentify;
  if (state.report && state.report.path) data.reportPath = state.report.path;
  if (state.calibrationReport) {
    data.calibrationReport = {
      path: state.calibrationReport.path || null,
      markdown: state.calibrationReport.markdown || null
    };
  }
  if (state.generalReport) {
    data.generalReport = {
      path: state.generalReport.path || null,
      markdown: state.generalReport.markdown || null
    };
  }
  if (data.calibrationReport && data.calibrationReport.markdown && data.calibrationReport.markdown.length > 200000) {
    data.calibrationReport.markdown = null;
  }
  if (data.generalReport && data.generalReport.markdown && data.generalReport.markdown.length > 200000) {
    data.generalReport.markdown = null;
  }
  if (out && out.status) data.status = out.status;
  return data;
}

function finalResult(state, extra = {}) {
  const base = summarizeState(state);
  return {
    ...base,
    probe: summarizeProbe(state.probe),
    calibration: {
      plan: state.calibrationPlan || null,
      measurement: state.calibrationMeasurement || null,
      offset: state.calibrationOffset || null,
      verify: state.calibrationVerify || null,
      reportPath: state.calibrationReport && state.calibrationReport.path
        ? state.calibrationReport.path
        : null,
      reportMarkdown: state.calibrationReport && state.calibrationReport.markdown
        ? state.calibrationReport.markdown
        : null
    },
    general: {
      symptom: state.symptom || null,
      visualEvidence: state.visualEvidence || null,
      generalDiagnosis: state.generalDiagnosis || null,
      activeTests: state.activeTests || null,
      reportPath: state.generalReport && state.generalReport.path
        ? state.generalReport.path
        : null,
      reportMarkdown: state.generalReport && state.generalReport.markdown
        ? state.generalReport.markdown
        : null
    },
    jointIdentify: state.jointIdentify || null,
    ...extra
  };
}

module.exports = { extractPatch, finalResult };
