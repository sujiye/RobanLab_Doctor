'use strict';

const fleetRegistry = require('./fleet-registry');
const fs = require('node:fs');
const path = require('node:path');
const { readHistory, summarizeRecord, writeHistory, historyDir, setActiveInspectionId } = require('./inspection/history.js');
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


function recordExecution(dataRoot, { robotId, host, model = null, inspectionId = null, record }) {
  if (!robotId || !record || record.mode !== 'remote') return null;
  const hist = readHistory(dataRoot, robotId);
  const effInspectionId = inspectionId || record.inspectionId || hist.activeInspectionId || `insp-${new Date().toISOString().slice(0, 10)}`;
  hist.activeInspectionId = effInspectionId;
  const entry = summarizeRecord(record, { robotId, host, model, inspectionId: effInspectionId, dataRoot });
  const idx = hist.executions.findIndex(e => e.executionId === entry.executionId);
  if (idx >= 0) hist.executions[idx] = entry;
  else hist.executions.push(entry);
  if (hist.executions.length > 200) hist.executions = hist.executions.slice(-200);
  writeHistory(dataRoot, robotId, hist);

  const robot = fleetRegistry.get(dataRoot, robotId);
  if (robot) {
    const summary = summarizeRobotMotion(dataRoot, robot, { inspectionId: effInspectionId });
    fleetRegistry.updateMotion(dataRoot, robotId, {
      inspectionId: effInspectionId,
      verdict: summary.verdict,
      verdictLabel: summary.verdictLabel,
      healthyCount: summary.healthyCount,
      testedCount: summary.testedCount,
      passedCount: summary.passedCount,
      abnormalJointIds: summary.abnormalJointIds,
      disabledJointIds: summary.disabledJointIds,
      pendingJointIds: summary.pendingJointIds,
      pendingObservationJointIds: summary.pendingObservationJointIds,
      reportPath: (robot.lastMotion && robot.lastMotion.reportPath) || null
    });
  }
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
    if (batchReport) {
      // 仅更新所属批次的报告；若属于历史批次则绝不覆盖当前活跃批次的台账结论
      generateAcceptanceReport(dataRoot, {
        robotId: located.robotId,
        inspectionId: entry.inspectionId,
        updateLedger: isActiveBatch
      });
    } else if (isActiveBatch) {
      const summary = summarizeRobotMotion(dataRoot, robot, { inspectionId: entry.inspectionId });
      fleetRegistry.updateMotion(dataRoot, located.robotId, {
        inspectionId: entry.inspectionId,
        verdict: summary.verdict,
        verdictLabel: summary.verdictLabel,
        healthyCount: summary.healthyCount,
        testedCount: summary.testedCount,
        passedCount: summary.passedCount,
        abnormalJointIds: summary.abnormalJointIds,
        disabledJointIds: summary.disabledJointIds,
        pendingJointIds: summary.pendingJointIds,
        pendingObservationJointIds: summary.pendingObservationJointIds,
        reportPath: null
      });
    }
  }
  return entry;
}


function getLatestAcceptanceReport(dataRoot, robotId) {
  const robot = fleetRegistry.get(dataRoot, robotId);
  if (!robot) {
    throw Object.assign(new Error(`台账中不存在机器人编号：${robotId}`), { statusCode: 404, code: 'ROBOT_NOT_FOUND' });
  }
  const relPath = robot.lastMotion && robot.lastMotion.reportPath;
  if (!relPath) {
    return null;
  }
  const absPath = path.resolve(dataRoot, String(relPath).replace(/\//g, path.sep));
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
  return {
    robotId: robot.id,
    reportPath: relPath,
    markdown: fs.readFileSync(absPath, 'utf8'),
    mtime: fs.statSync(absPath).mtimeMs
  };
}

module.exports = {
  readHistory,
  recordExecution,
  findPersistedExecution,
  updatePersistedObservation,
  setActiveInspectionId,
  summarizeRobotMotion,
  generateAcceptanceReport,
  getLatestAcceptanceReport
};
