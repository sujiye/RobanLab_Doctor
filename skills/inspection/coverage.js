'use strict';

const { joints } = require('../../motion/joint-map.json');
const motionDegrade = require('../motion-degrade');
const { readHistory, isPureManualCancel } = require('./history.js');

const JOINT_LABEL = new Map(joints.map(j => [j.id, j.label]));

function formatObservationSummary(obs) {
  if (!obs || typeof obs !== 'object') return '未录入';
  const parts = [];
  if (obs.physicalMotionMatchesPreview === true) parts.push('动作与预演一致');
  else if (obs.physicalMotionMatchesPreview === false) parts.push('动作与预演不符');
  if (obs.directionCorrect === true) parts.push('方向正确');
  else if (obs.directionCorrect === false) parts.push('方向反向/异常');
  if (obs.visiblePoseOffset === true) parts.push('可见回位偏移');
  if (obs.unusualNoiseOrSlip === true) parts.push('存在异响或打滑');
  if (obs.inabilityToHold === true) parts.push('保持无力/下垂');
  if (obs.notes) parts.push(obs.notes);
  return parts.length ? parts.join('；') : '未录入';
}

function summarizeRobotMotion(dataRoot, robot, { inspectionId = null } = {}) {
  const disabledJointIds = motionDegrade.normalizeDisabledJoints(robot.disabledJointIds || []);
  const disabledSet = new Set(disabledJointIds);
  const hist = readHistory(dataRoot, robot.id);
  const effInspectionId = inspectionId || hist.activeInspectionId || null;
  const matching = hist.executions.filter(e =>
    e.mode === 'remote' &&
    (!robot.host || !e.host || e.host === robot.host) &&
    (!effInspectionId || e.inspectionId === effInspectionId)
  );

  // 按时间正序覆盖，保留每个被测关节的最新一次有效记录；纯手动安全停止只留痕不覆盖旧记录
  const latestByJoint = new Map();
  for (const exec of matching) {
    if (isPureManualCancel(exec)) continue;
    const tested = Array.isArray(exec.testedJointIds) && exec.testedJointIds.length
      ? exec.testedJointIds
      : (exec.jointIds || []);
    for (const jid of tested) {
      latestByJoint.set(jid, exec);
    }
  }

  const jointRows = [];
  const passedJointIds = [];
  const manualPassedJointIds = [];
  const abnormalJointIds = [];
  const pendingObservationJointIds = [];
  const pendingJointIds = [];
  const recheckJointIds = [];

  for (let id = 1; id <= 22; id++) {
    const label = JOINT_LABEL.get(id) || `J${id}`;
    if (disabledSet.has(id)) {
      jointRows.push({
        id,
        label,
        status: '已隔离',
        testId: '—',
        maxAbsErrorDeg: null,
        returnErrorDeg: null,
        observation: '台账已登记为损坏/隔离关节',
        conclusion: '已隔离'
      });
      continue;
    }
    const exec = latestByJoint.get(id);
    if (!exec) {
      pendingJointIds.push(id);
      jointRows.push({
        id,
        label,
        status: '待检测',
        testId: '—',
        maxAbsErrorDeg: null,
        returnErrorDeg: null,
        observation: '尚未执行',
        conclusion: '待检测'
      });
      continue;
    }
    const jm = (exec.jointMetrics && exec.jointMetrics[String(id)]) || {};
    const obsText = formatObservationSummary(exec.observation);
    const hasHumanConfirm = exec.observation &&
      exec.observation.physicalMotionMatchesPreview === true &&
      exec.observation.directionCorrect === true;

    let status = '需复检';
    let conclusion = '需复检';
    if (exec.verdict === 'pass') {
      if (exec.kind === 'manual_pass') {
        status = '通过（人工确认）';
        conclusion = '台账人工确认正常';
        manualPassedJointIds.push(id);
      } else {
        status = '通过';
        conclusion = '关节运动正常';
      }
      passedJointIds.push(id);
    } else if (exec.verdict === 'abnormal') {
      status = '异常';
      conclusion = exec.triage === 'zero_offset_or_mapping' ? '疑似零位偏移或方向映射异常' : '疑似关节硬件异常';
      abnormalJointIds.push(id);
    } else if (exec.verdict === 'aborted' || !exec.stoppedSafely || (exec.errors && exec.errors.length)) {
      status = '需复检';
      conclusion = `执行中断（${(exec.errors || []).join(', ') || '控制状态异常'}）`;
      recheckJointIds.push(id);
    } else if (exec.softwareStatus && exec.softwareStatus !== 'ok') {
      status = '需复检';
      conclusion = '软件跟踪证据不足，需复检';
      recheckJointIds.push(id);
    } else if (!hasHumanConfirm && (exec.reasons || []).length === 0) {
      status = '待观察';
      conclusion = '软件跟踪正常，待录入现场肉眼观察';
      pendingObservationJointIds.push(id);
    } else {
      status = '需复检';
      conclusion = (exec.reasons || []).join('；') || '证据不足，需复检';
      recheckJointIds.push(id);
    }

    jointRows.push({
      id,
      label,
      status,
      testId: exec.kind === 'manual_pass' ? '人工确认' : exec.testId,
      maxAbsErrorDeg: jm.maxAbsErrorDeg ?? null,
      returnErrorDeg: jm.returnErrorDeg ?? null,
      observation: exec.kind === 'manual_pass' ? ((exec.observation && exec.observation.notes) || '台账人工确认正常') : obsText,
      conclusion
    });
  }

  const healthyCount = 22 - disabledJointIds.length;
  const testedCount = healthyCount - pendingJointIds.length;
  const confirmedCount = disabledJointIds.length + passedJointIds.length + abnormalJointIds.length;

  let verdict = 'pending';
  let verdictLabel = '待完成运动检测';
  if (healthyCount === 0) {
    verdict = 'abnormal';
    verdictLabel = '全部 22 个关节均已隔离，无可用健康关节，建议报修换机';
  } else if (abnormalJointIds.length > 0) {
    verdict = 'abnormal';
    verdictLabel = `发现 ${abnormalJointIds.length} 个异常关节，建议报修换机`;
  } else if (recheckJointIds.length > 0) {
    verdict = 'recheck';
    verdictLabel = `${recheckJointIds.length} 个关节执行异常或需复检`;
  } else if (healthyCount > 0 && passedJointIds.length === healthyCount) {
    verdict = disabledJointIds.length > 0 ? 'partial' : 'pass';
    verdictLabel = disabledJointIds.length > 0
      ? `健康关节全通过（${passedJointIds.length}/${healthyCount}），已隔离 ${disabledJointIds.map(j => 'J' + j).join('、')}`
      : `全部 22 轴通过`;
  } else if (testedCount > 0) {
    verdict = 'partial';
    verdictLabel = `已测 ${testedCount}/${healthyCount}（通过 ${passedJointIds.length}，待观察 ${pendingObservationJointIds.length}）`;
  }

  return {
    inspectionId: effInspectionId,
    executions: matching,
    jointRows,
    healthyCount,
    testedCount,
    passedCount: passedJointIds.length,
    confirmedCount,
    passedJointIds,
    manualPassedJointIds,
    abnormalJointIds,
    pendingObservationJointIds,
    pendingJointIds,
    recheckJointIds,
    disabledJointIds,
    verdict,
    verdictLabel
  };
}

module.exports = { summarizeRobotMotion };
