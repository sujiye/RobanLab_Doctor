'use strict';

const path = require('node:path');
const fs = require('node:fs');

function safeId(value) {
  return String(value || 'unknown').trim().replace(/[^A-Za-z0-9._\u4e00-\u9fa5-]/g, '_').slice(0, 60) || 'unknown';
}

function historyDir(dataRoot) {
  return path.join(path.resolve(dataRoot), 'fleet', 'motion-history');
}

function historyFile(dataRoot, robotId) {
  return path.join(historyDir(dataRoot), `${safeId(robotId)}.json`);
}

function readHistory(dataRoot, robotId) {
  const file = historyFile(dataRoot, robotId);
  if (!fs.existsSync(file)) {
    return { version: 1, robotId, activeInspectionId: null, reportsByInspection: {}, executions: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && Array.isArray(parsed.executions)) {
      if (!parsed.reportsByInspection || typeof parsed.reportsByInspection !== 'object') {
        parsed.reportsByInspection = {};
      }
      return parsed;
    }
  } catch (_) { /* ignore corrupted file and start clean */ }
  return { version: 1, robotId, activeInspectionId: null, reportsByInspection: {}, executions: [] };
}

function writeHistory(dataRoot, robotId, data) {
  const dir = historyDir(dataRoot);
  fs.mkdirSync(dir, { recursive: true });
  const file = historyFile(dataRoot, robotId);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({
    version: 1,
    robotId,
    activeInspectionId: data.activeInspectionId || null,
    reportsByInspection: data.reportsByInspection || {},
    updatedAt: new Date().toISOString(),
    executions: data.executions || []
  }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function extractJointMetrics(rawJoints) {
  const jointMetrics = {};
  if (Array.isArray(rawJoints)) {
    for (const m of rawJoints) {
      if (!m || m.id == null) continue;
      jointMetrics[String(m.id)] = {
        maxAbsErrorDeg: m.maxAbsErrorDeg ?? null,
        rmseDeg: m.rmseDeg ?? null,
        returnErrorDeg: m.returnErrorDeg ?? null,
        sampleRateHz: m.sampleRateHz ?? null,
        dataQuality: m.dataQuality || null,
        withinThresholds: m.withinThresholds ?? null
      };
    }
  } else if (rawJoints && typeof rawJoints === 'object') {
    for (const [jid, m] of Object.entries(rawJoints)) {
      if (!m || typeof m !== 'object') continue;
      const key = m.id != null ? String(m.id) : String(jid);
      jointMetrics[key] = {
        maxAbsErrorDeg: m.maxAbsErrorDeg ?? null,
        rmseDeg: m.rmseDeg ?? null,
        returnErrorDeg: m.returnErrorDeg ?? null,
        sampleRateHz: m.sampleRateHz ?? null,
        dataQuality: m.dataQuality || null,
        withinThresholds: m.withinThresholds ?? null
      };
    }
  }
  return jointMetrics;
}

function deriveSoftwareStatus(ev, res) {
  if (ev && ev.softwareStatus) return ev.softwareStatus;
  if (!res || !res.stoppedSafely || (Array.isArray(res.errors) && res.errors.length > 0)) return 'aborted';
  if (ev && ev.verdict === 'abnormal' && ev.triage === 'suspected_device') return 'abnormal';
  const jointsList = Array.isArray(ev && ev.joints) ? ev.joints : Object.values((ev && ev.joints) || {});
  if (jointsList.length > 0) {
    if (jointsList.some(j => j && j.dataQuality && j.dataQuality !== 'valid')) return 'insufficient_evidence';
    if (jointsList.some(j => j && j.withinThresholds === false)) return 'abnormal';
  }
  return 'ok';
}

function summarizeRecord(record, { robotId, host, model, inspectionId, dataRoot } = {}) {
  const prepared = record.prepared || {};
  const tc = prepared.testCase || {};
  const res = record.result || {};
  const ev = record.evaluation || {};
  const jointMetrics = extractJointMetrics(ev.joints);
  const softwareStatus = deriveSoftwareStatus(ev, res);
  const relArtifact = p => (p && dataRoot ? path.relative(path.resolve(dataRoot), p).split(path.sep).join('/') : p || null);
  return {
    executionId: record.executionId,
    inspectionId: inspectionId || record.inspectionId || null,
    robotId: robotId || null,
    host: host || null,
    model: model || null,
    startedAt: record.startedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode: record.mode,
    testId: record.testId,
    version: tc.version || null,
    trajectoryHash: record.trajectoryHash || null,
    supportProfile: tc.supportProfile || null,
    requiresSuspension: Boolean(tc.requiresSuspension),
    params: prepared.params || null,
    jointIds: prepared.plan?.jointIds || tc.jointIds || [],
    testedJointIds: prepared.testedJointIds || tc.testedJointIds || prepared.plan?.jointIds || [],
    clearanceJointIds: prepared.clearanceJointIds || tc.clearanceJointIds || [],
    disabledJointIds: prepared.disabledJointIds || record.approval?.disabledJointIds || [],
    previewConfirmed: record.approval?.previewConfirmed ?? null,
    stoppedSafely: Boolean(res.stoppedSafely),
    errors: Array.isArray(res.errors) ? [...res.errors] : [],
    durationMs: res.durationMs ?? null,
    maxTemperature: res.preflight?.maxTemperature ?? null,
    postState: res.postState ? { status: res.postState.status, masterId: res.postState.masterId } : null,
    feedbackSource: res.feedbackSource || null,
    imuSummary: res.imuSummary || null,
    softwareStatus,
    verdict: ev.verdict || record.verdict || 'inconclusive',
    triage: ev.triage || record.triage || 'insufficient_evidence',
    reasons: Array.isArray(ev.reasons) ? [...ev.reasons] : [],
    jointMetrics,
    observation: record.observation || {},
    debugDir: record.debugArtifacts ? relArtifact(record.debugArtifacts.dir) : null
  };
}

function setActiveInspectionId(dataRoot, robotId, inspectionId) {
  if (!robotId || !inspectionId) return;
  const hist = readHistory(dataRoot, robotId);
  hist.activeInspectionId = inspectionId;
  writeHistory(dataRoot, robotId, hist);
}

module.exports = { readHistory, safeId, writeHistory, summarizeRecord, historyDir, setActiveInspectionId };
