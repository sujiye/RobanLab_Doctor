'use strict';

const crypto = require('node:crypto');
const fleetRegistry = require('./fleet-registry');
const motionDegrade = require('./motion-degrade');
const fs = require('node:fs');
const path = require('node:path');
const { readHistory, safeId, summarizeRecord, writeHistory, historyDir, setActiveInspectionId } = require('./inspection/history.js');
const { summarizeRobotMotion } = require('./inspection/coverage.js');
const { generateAcceptanceReport } = require('./inspection/report.js');

/**
 * acceptance-report —— 机器人运动历史持久化与单机综合验收报告生成器。
 *
 * 存储位置：
 *   - 运动历史：<DATA_ROOT>/fleet/motion-history/<safeRobotId>.json
 *   - 单机综合报告：<DATA_ROOT>/reports/fleet/acceptance-<safeRobotId>-<timestamp>.md
 *
 * 两处目录均在 .gitignore 范围内；面向教师复查的实验室单机综合报告明文保留机器人编号与实验室固定 IP，
 * 共享经验库（kb/）与公共代码仓库仍严格脱敏。
 */


function trimExecutions(hist, maxRegular = 200) {
  const list = Array.isArray(hist.executions) ? hist.executions : [];
  if (list.length <= maxRegular) return list;
  const activeId = hist.activeInspectionId || null;
  const keepStart = list.length - maxRegular;
  const overflow = list.slice(0, keepStart);
  const pinnedManual = overflow.filter(
    e => e && e.kind === 'manual_pass' && (!activeId || e.inspectionId === activeId)
  );
  return [...pinnedManual, ...list.slice(keepStart)];
}

function syncRobotMotionSummary(dataRoot, robotId, { inspectionId = null, force = false, refreshReport = false } = {}) {
  const robot = fleetRegistry.get(dataRoot, robotId);
  if (!robot) return null;
  const hist = readHistory(dataRoot, robot.id);
  const effInspectionId = inspectionId || hist.activeInspectionId || (robot.lastMotion && robot.lastMotion.inspectionId) || null;
  const isActiveBatch = !hist.activeInspectionId || !effInspectionId || effInspectionId === hist.activeInspectionId;
  if (!isActiveBatch) return robot;
  const summary = summarizeRobotMotion(dataRoot, robot, { inspectionId: effInspectionId });
  const hasAnyMotion = summary.executions.length > 0 || Boolean(robot.lastMotion);
  if (!hasAnyMotion && !force) {
    if (refreshReport && robot.lastSelfcheck) {
      generateAcceptanceReport(dataRoot, { robotId: robot.id, inspectionId: effInspectionId });
      return fleetRegistry.get(dataRoot, robot.id);
    }
    return robot;
  }
  const existingReportPath = (robot.lastMotion && robot.lastMotion.reportPath) || null;
  const updated = fleetRegistry.updateMotion(dataRoot, robot.id, {
    inspectionId: summary.inspectionId,
    verdict: summary.verdict,
    verdictLabel: summary.verdictLabel,
    healthyCount: summary.healthyCount,
    testedCount: summary.testedCount,
    passedCount: summary.passedCount,
    abnormalJointIds: summary.abnormalJointIds,
    recheckJointIds: summary.recheckJointIds,
    manualPassedJointIds: summary.manualPassedJointIds,
    disabledJointIds: summary.disabledJointIds,
    pendingJointIds: summary.pendingJointIds,
    pendingObservationJointIds: summary.pendingObservationJointIds,
    reportPath: existingReportPath
  });
  if (refreshReport && (existingReportPath || robot.lastSelfcheck)) {
    generateAcceptanceReport(dataRoot, { robotId: robot.id, inspectionId: summary.inspectionId });
    return fleetRegistry.get(dataRoot, robot.id);
  }
  return updated;
}

function recordManualJointPass(dataRoot, { robotId, passJointIds = [], revokeJointIds = [], note = '' } = {}) {
  const robot = fleetRegistry.get(dataRoot, robotId);
  if (!robot) {
    throw Object.assign(new Error(`台账中不存在机器人编号：${robotId}`), { statusCode: 404, code: 'ROBOT_NOT_FOUND' });
  }
  const passNorm = motionDegrade.normalizeDisabledJoints(passJointIds || []);
  const revokeNorm = motionDegrade.normalizeDisabledJoints(revokeJointIds || []);
  const disabledSet = new Set(motionDegrade.normalizeDisabledJoints(robot.disabledJointIds || []));
  const revokeSet = new Set(revokeNorm);
  const hist = readHistory(dataRoot, robot.id);
  const effInspectionId = hist.activeInspectionId || `insp-${new Date().toISOString().slice(0, 10)}`;
  hist.activeInspectionId = effInspectionId;

  if (revokeSet.size > 0) {
    const nextExecs = [];
    for (const e of hist.executions) {
      const sameBatch = !e.inspectionId || e.inspectionId === effInspectionId;
      const sameHost = !robot.host || !e.host || e.host === robot.host;
      if (e && e.kind === 'manual_pass' && sameBatch && sameHost) {
        const remain = (Array.isArray(e.testedJointIds) ? e.testedJointIds : (e.jointIds || []))
          .filter(jid => !revokeSet.has(Number(jid)));
        if (remain.length > 0) {
          nextExecs.push({
            ...e,
            jointIds: remain,
            testedJointIds: remain,
            updatedAt: new Date().toISOString()
          });
        }
        continue;
      }
      nextExecs.push(e);
    }
    hist.executions = nextExecs;
  }

  const effectivePass = passNorm.filter(jid => !disabledSet.has(jid));
  let createdEntry = null;
  if (effectivePass.length > 0) {
    const nowIso = new Date().toISOString();
    createdEntry = {
      executionId: `manual-pass-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      kind: 'manual_pass',
      inspectionId: effInspectionId,
      robotId: robot.id,
      host: robot.host,
      model: robot.model || null,
      startedAt: nowIso,
      updatedAt: nowIso,
      mode: 'remote',
      testId: 'MANUAL-CONFIRM',
      version: 1,
      trajectoryHash: null,
      supportProfile: null,
      requiresSuspension: false,
      params: null,
      jointIds: effectivePass,
      testedJointIds: effectivePass,
      clearanceJointIds: [],
      disabledJointIds: [...disabledSet].sort((a, b) => a - b),
      previewConfirmed: true,
      stoppedSafely: true,
      cancelled: false,
      cancelState: null,
      controlReleased: true,
      errors: [],
      durationMs: 0,
      maxTemperature: null,
      postState: null,
      feedbackSource: 'manual_confirm',
      imuSummary: null,
      softwareStatus: 'ok',
      verdict: 'pass',
      triage: 'manual_confirm',
      reasons: [],
      jointMetrics: {},
      observation: {
        physicalMotionMatchesPreview: true,
        directionCorrect: true,
        notes: String(note || '').trim().slice(0, 200) || '台账人工确认正常'
      },
      debugDir: null
    };
    hist.executions.push(createdEntry);
  }

  hist.executions = trimExecutions(hist);
  writeHistory(dataRoot, robot.id, hist);
  const updatedRobot = syncRobotMotionSummary(dataRoot, robot.id, {
    inspectionId: effInspectionId,
    force: effectivePass.length > 0,
    refreshReport: Boolean(robot.lastMotion && robot.lastMotion.reportPath)
  });
  return {
    robot: updatedRobot,
    entry: createdEntry,
    passedJointIds: effectivePass,
    revokedJointIds: revokeNorm
  };
}

function recordExecution(dataRoot, { robotId, host, model = null, inspectionId = null, record }) {
  if (!robotId || !record || record.mode !== 'remote') return null;
  const hist = readHistory(dataRoot, robotId);
  const effInspectionId = inspectionId || record.inspectionId || hist.activeInspectionId || `insp-${new Date().toISOString().slice(0, 10)}`;
  hist.activeInspectionId = effInspectionId;
  const entry = summarizeRecord(record, { robotId, host, model, inspectionId: effInspectionId, dataRoot });
  const idx = hist.executions.findIndex(e => e.executionId === entry.executionId);
  if (idx >= 0) hist.executions[idx] = entry;
  else hist.executions.push(entry);
  hist.executions = trimExecutions(hist);
  writeHistory(dataRoot, robotId, hist);

  syncRobotMotionSummary(dataRoot, robotId, { inspectionId: effInspectionId, force: true });
  return entry;
}

function findPersistedExecution(dataRoot, executionId) {
  if (!executionId) return null;
  const dir = historyDir(dataRoot);
  if (!fs.existsSync(dir)) return null;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const found = (parsed.executions || []).find(e => e.executionId === executionId);
      if (found) return { robotId: parsed.robotId, entry: found };
    } catch (_) { /* ignore */ }
  }
  return null;
}

function updatePersistedObservation(dataRoot, { executionId, observation, evaluation }) {
  const located = findPersistedExecution(dataRoot, executionId);
  if (!located) return null;
  const hist = readHistory(dataRoot, located.robotId);
  const idx = hist.executions.findIndex(e => e.executionId === executionId);
  if (idx < 0) return null;
  const entry = hist.executions[idx];
  if (entry.kind === 'manual_pass') {
    throw Object.assign(new Error('人工确认记录不支持补录运动观察，请在实验室台账调整'), {
      statusCode: 409,
      code: 'MANUAL_PASS_IMMUTABLE'
    });
  }
  entry.observation = observation || {};
  entry.verdict = evaluation.verdict;
  entry.triage = evaluation.triage;
  entry.reasons = Array.isArray(evaluation.reasons) ? [...evaluation.reasons] : [];
  entry.updatedAt = new Date().toISOString();
  writeHistory(dataRoot, located.robotId, hist);

  const robot = fleetRegistry.get(dataRoot, located.robotId);
  if (robot) {
    const isActiveBatch = !hist.activeInspectionId || entry.inspectionId === hist.activeInspectionId;
    const batchReport = (entry.inspectionId && hist.reportsByInspection && hist.reportsByInspection[entry.inspectionId]) ||
      (isActiveBatch && robot.lastMotion && robot.lastMotion.reportPath) || null;
    if (isActiveBatch && batchReport) {
      // 仅更新当前活跃批次的最新版报告；历史批次只留存历史记录，绝不覆写活跃批次报告与台账
      generateAcceptanceReport(dataRoot, {
        robotId: located.robotId,
        inspectionId: entry.inspectionId,
        updateLedger: true
      });
    } else if (isActiveBatch) {
      syncRobotMotionSummary(dataRoot, located.robotId, { inspectionId: entry.inspectionId, force: true });
    }
  }
  return entry;
}


function getLatestAcceptanceReport(dataRoot, robotId) {
  const robot = fleetRegistry.get(dataRoot, robotId);
  if (!robot) {
    throw Object.assign(new Error(`台账中不存在机器人编号：${robotId}`), { statusCode: 404, code: 'ROBOT_NOT_FOUND' });
  }
  const candidates = [
    robot.lastMotion && robot.lastMotion.reportPath,
    `reports/fleet/acceptance-${safeId(robot.id)}.md`,
    robot.lastSelfcheck && robot.lastSelfcheck.reportPath
  ].filter(Boolean);
  for (const relPath of candidates) {
    const absPath = path.resolve(dataRoot, String(relPath).replace(/\//g, path.sep));
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      return {
        robotId: robot.id,
        reportPath: String(relPath).split(path.sep).join('/'),
        markdown: fs.readFileSync(absPath, 'utf8'),
        mtime: fs.statSync(absPath).mtimeMs
      };
    }
  }
  return null;
}

module.exports = {
  readHistory,
  recordExecution,
  recordManualJointPass,
  syncRobotMotionSummary,
  findPersistedExecution,
  updatePersistedObservation,
  setActiveInspectionId,
  summarizeRobotMotion,
  generateAcceptanceReport,
  getLatestAcceptanceReport
};
