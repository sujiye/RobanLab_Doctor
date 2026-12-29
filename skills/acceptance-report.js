'use strict';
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

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { joints } = require('../motion/joint-map.json');
const fleetRegistry = require('./fleet-registry');
const motionDegrade = require('./motion-degrade');

const JOINT_LABEL = new Map(joints.map(j => [j.id, j.label]));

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

function setActiveInspectionId(dataRoot, robotId, inspectionId) {
  if (!robotId || !inspectionId) return;
  const hist = readHistory(dataRoot, robotId);
  hist.activeInspectionId = inspectionId;
  writeHistory(dataRoot, robotId, hist);
}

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

  // 按时间正序覆盖，保留每个被测关节的最新一次实机记录（仅统计 testedJointIds，不把辅助避碰轴算作已验收）
  const latestByJoint = new Map();
  for (const exec of matching) {
    const tested = Array.isArray(exec.testedJointIds) && exec.testedJointIds.length
      ? exec.testedJointIds
      : (exec.jointIds || []);
    for (const jid of tested) {
      latestByJoint.set(jid, exec);
    }
  }

  const jointRows = [];
  const passedJointIds = [];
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
      status = '通过';
      conclusion = '关节运动正常';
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
      testId: exec.testId,
      maxAbsErrorDeg: jm.maxAbsErrorDeg ?? null,
      returnErrorDeg: jm.returnErrorDeg ?? null,
      observation: obsText,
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
    abnormalJointIds,
    pendingObservationJointIds,
    pendingJointIds,
    recheckJointIds,
    disabledJointIds,
    verdict,
    verdictLabel
  };
}

function readSelfcheckHighlights(dataRoot, reportPath) {
  if (!reportPath) return [];
  const abs = path.resolve(dataRoot, String(reportPath).replace(/\//g, path.sep));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return [];
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split(/\r?\n/);
  const highlights = [];
  for (const line of lines) {
    if (/^\|\s*[^|]+\|\s*(FAIL|WARN)\s*\|/i.test(line)) {
      highlights.push(line.trim());
    }
  }
  return highlights.slice(0, 12);
}

function escMd(v) {
  return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function generateAcceptanceReport(dataRoot, { robotId, inspectionId = null, supportMode = 'ground_then_suspended', updateLedger = null } = {}) {
  const robot = fleetRegistry.get(dataRoot, robotId);
  if (!robot) {
    throw Object.assign(new Error(`台账中不存在机器人编号：${robotId}`), { statusCode: 404, code: 'ROBOT_NOT_FOUND' });
  }

  const hist = readHistory(dataRoot, robot.id);
  const motionSum = summarizeRobotMotion(dataRoot, robot, { inspectionId });
  const plan = motionDegrade.planInspectionSuite({
    disabledJointIds: robot.disabledJointIds || [],
    supportMode
  });
  const sc = robot.lastSelfcheck;
  const scHighlights = readSelfcheckHighlights(dataRoot, sc && sc.reportPath);
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.join(path.resolve(dataRoot), 'reports', 'fleet');
  fs.mkdirSync(outDir, { recursive: true });
  const batchTag = safeId(motionSum.inspectionId || 'default').slice(0, 24);

  // 综合定性与课程使用建议（严格白名单校验静态自检状态，先判故障与未完成项再判可用等级）
  let overallStatus = '验机进行中';
  let recommendation = '';
  const scStatus = sc ? sc.status : null;
  const scFailed = scStatus === 'fail' || scStatus === 'unreachable';
  const scHasCriticalUnknown = Boolean(
    sc && (
      scStatus === 'unknown' ||
      scStatus === 'incomplete' ||
      sc.criticalUnknown === true ||
      (Array.isArray(sc.criticalUnknownIds) && sc.criticalUnknownIds.length > 0)
    )
  );
  const scKnownGood = (scStatus === 'ok' || scStatus === 'warn') && !scHasCriticalUnknown;
  if (scFailed || motionSum.healthyCount === 0 || motionSum.abnormalJointIds.length > 0) {
    overallStatus = '建议报修换机';
    const reasons = [];
    if (scFailed) reasons.push(`静态体检状态为 ${scStatus}`);
    if (motionSum.healthyCount === 0) reasons.push('全部 22 个关节均已隔离，无可用健康关节');
    if (motionSum.abnormalJointIds.length > 0) reasons.push(`运动检测发现异常关节 ${motionSum.abnormalJointIds.map(j => 'J' + j).join('、')}`);
    recommendation = `${reasons.join('；')}。建议登记报修并更换健康机器人开展实验。`;
  } else if (motionSum.recheckJointIds.length > 0) {
    overallStatus = '需复检';
    recommendation = `关节 ${motionSum.recheckJointIds.map(j => 'J' + j).join('、')} 存在执行中断或跟踪证据不足，建议重新检测确认后再定型。`;
  } else if (!scKnownGood || motionSum.pendingJointIds.length > 0 || motionSum.pendingObservationJointIds.length > 0) {
    overallStatus = '验机进行中';
    const gaps = [];
    if (!sc) gaps.push('尚未完成静态自检');
    else if (scHasCriticalUnknown) {
      const ids = Array.isArray(sc.criticalUnknownIds) && sc.criticalUnknownIds.length ? `（${sc.criticalUnknownIds.join('、')}）` : '';
      gaps.push(`静态自检存在关键未知项${ids}，需重新核查`);
    } else if (!scKnownGood) gaps.push(`静态自检状态为 ${scStatus}，需重新执行静态自检`);
    if (motionSum.pendingJointIds.length > 0) gaps.push(`待测关节 ${motionSum.pendingJointIds.length} 个`);
    if (motionSum.pendingObservationJointIds.length > 0) gaps.push(`待录入现场观察 ${motionSum.pendingObservationJointIds.length} 个`);
    recommendation = `当前健康关节已通过 ${motionSum.passedCount}/${motionSum.healthyCount}（${gaps.join('，')}），补齐后即可定型。`;
  } else if (motionSum.disabledJointIds.length > 0) {
    overallStatus = '局部受限可用';
    const warnNote = scStatus === 'warn' ? '（静态自检存在告警项，使用前请复核告警详情）' : '';
    recommendation = `静态自检状态为 ${scStatus}${warnNote}，已隔离损坏关节 ${motionSum.disabledJointIds.map(j => 'J' + j).join('、')}，其余健康关节已按降级方案全部通过（${motionSum.passedCount}/${motionSum.healthyCount}）。不涉及损坏关节的实验可降级使用；涉及损坏部位的课程任务建议更换设备。`;
  } else if (scStatus === 'warn') {
    overallStatus = '带告警可用';
    recommendation = '全部 22 个关节运动检测均已通过，静态自检存在告警项，建议复核告警详情后再安排对应实验。';
  } else {
    overallStatus = '可用';
    recommendation = '该机器人静态体检（ok）与全部 22 个关节运动检测均已通过，可直接用于课程实验。';
  }

  const lines = [
    `# Roban 单机综合验收报告 · ${robot.id}`,
    '',
    '## 一、设备基本信息',
    '',
    `- **机器人编号**：${robot.id}（${robot.name || robot.id}）`,
    `- **实验室固定 IP**：${robot.host}`,
    `- **主机名**：${(sc && sc.hostname) || '—'}`,
    `- **机型**：${robot.model || (sc && sc.robotModel) || '—'}`,
    `- **验机批次**：${motionSum.inspectionId || '默认批次'}`,
    `- **报告生成时间**：${now.toISOString()}`,
    `- **综合验收结论**：**${overallStatus}**`,
    '',
    '## 二、静态自检摘要',
    ''
  ];

  if (!sc) {
    lines.push('- 尚未执行静态自检，建议先通过单机自检或批量体检补齐静态基线。');
  } else {
    const s = sc.summary || {};
    lines.push(`- **静态自检状态**：${sc.status}（检于 ${sc.at || '—'}）`);
    lines.push(`- **检查项汇总**：OK ${s.ok ?? 0} / WARN ${s.warn ?? 0} / FAIL ${s.fail ?? 0} / UNKNOWN ${s.unknown ?? 0}`);
    if (sc.reportPath) lines.push(`- **静态自检原报告**：\`${sc.reportPath}\``);
    if (sc.error) lines.push(`- **连接/执行说明**：${sc.error}`);
    if (scHighlights.length > 0) {
      lines.push('', '### 静态自检告警与异常项', '', '| 检查项 | 状态 | 详情 |', '|---|---|---|');
      for (const row of scHighlights) lines.push(row);
    }
  }

  lines.push(
    '',
    '## 三、22 关节运动检测汇总',
    '',
    `- **健康关节检测完成度**：${motionSum.testedCount} / ${motionSum.healthyCount}（现场观察通过 ${motionSum.passedCount} / ${motionSum.healthyCount}）`,
    `- **全部关节状态确认度**：${motionSum.confirmedCount} / 22`,
    `- **已隔离损坏关节**：${motionSum.disabledJointIds.length ? motionSum.disabledJointIds.map(j => `J${j}`).join('、') : '无'}`,
    `- **检出异常关节**：${motionSum.abnormalJointIds.length ? motionSum.abnormalJointIds.map(j => `J${j}`).join('、') : '无'}`,
    '',
    '| 关节 | 名称 | 状态 | 测试用例 | 最大跟踪误差 (°) | 回位误差 (°) | 现场肉眼观察 | 结论 |',
    '|---|---|---|---|---|---|---|---|'
  );

  for (const row of motionSum.jointRows) {
    lines.push(
      `| J${row.id} | ${escMd(row.label)} | ${row.status} | ${escMd(row.testId)} | ` +
      `${row.maxAbsErrorDeg != null ? Number(row.maxAbsErrorDeg).toFixed(3) : '—'} | ` +
      `${row.returnErrorDeg != null ? Number(row.returnErrorDeg).toFixed(3) : '—'} | ` +
      `${escMd(row.observation)} | ${escMd(row.conclusion)} |`
    );
  }

  lines.push('', '## 四、降级决策路径与替代方案', '');
  for (const node of plan.decisionTree) {
    const stepText = node.steps.length ? node.steps.join(', ') : '无';
    lines.push(`- **${node.group}**（分支 \`${node.branch}\`）：${node.reason}（规划用例：${stepText}）`);
  }

  if (motionSum.executions.length > 0) {
    lines.push(
      '',
      '## 五、本次实机运动执行记录与控制权释放核验',
      '',
      '| 时间 | 用例 | 覆盖测试轴 | 耗时 (s) | 最高温 (°C) | 释放后状态 | 结论 |',
      '|---|---|---|---|---|---|---|'
    );
    for (const ex of motionSum.executions) {
      const postStr = ex.postState ? `${ex.postState.status} / masterID=${ex.postState.masterId}` : '—';
      const durStr = ex.durationMs != null ? (ex.durationMs / 1000).toFixed(1) : '—';
      lines.push(
        `| ${escMd(ex.startedAt)} | ${escMd(ex.testId)} | ${(ex.testedJointIds || ex.jointIds || []).map(j => `J${j}`).join(',')} | ` +
        `${durStr} | ${ex.maxTemperature ?? '—'} | ${escMd(postStr)} | ${escMd(ex.verdict)} |`
      );
    }
  }

  lines.push(
    '',
    '## 六、综合结论与使用建议',
    '',
    `- **结论**：${overallStatus}`,
    `- **建议**：${recommendation}`,
    ''
  );

  const markdown = lines.join('\n');
  let absPath = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const uniq = crypto.randomBytes(4).toString('hex');
    const filename = `acceptance-${safeId(robot.id)}-${batchTag}-${stamp}-${uniq}.md`;
    const candidate = path.join(outDir, filename);
    try {
      fs.writeFileSync(candidate, markdown, { encoding: 'utf8', flag: 'wx' });
      absPath = candidate;
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      throw err;
    }
  }
  if (!absPath) throw new Error('无法分配唯一的单机综合验收报告文件名');
  const relPath = path.relative(path.resolve(dataRoot), absPath).split(path.sep).join('/');

  if (motionSum.inspectionId) {
    hist.reportsByInspection[motionSum.inspectionId] = relPath;
    writeHistory(dataRoot, robot.id, hist);
  }
  const shouldUpdateLedger = updateLedger !== null
    ? updateLedger
    : (!hist.activeInspectionId || !motionSum.inspectionId || motionSum.inspectionId === hist.activeInspectionId);
  if (shouldUpdateLedger) {
    fleetRegistry.updateMotion(dataRoot, robot.id, {
      inspectionId: motionSum.inspectionId,
      verdict: motionSum.verdict,
      verdictLabel: motionSum.verdictLabel,
      overallStatus,
      healthyCount: motionSum.healthyCount,
      testedCount: motionSum.testedCount,
      passedCount: motionSum.passedCount,
      abnormalJointIds: motionSum.abnormalJointIds,
      disabledJointIds: motionSum.disabledJointIds,
      pendingJointIds: motionSum.pendingJointIds,
      pendingObservationJointIds: motionSum.pendingObservationJointIds,
      reportPath: relPath
    });
  }

  return {
    robotId: robot.id,
    host: robot.host,
    overallStatus,
    recommendation,
    reportPath: relPath,
    absPath,
    motionSummary: {
      inspectionId: motionSum.inspectionId,
      verdict: motionSum.verdict,
      verdictLabel: motionSum.verdictLabel,
      healthyCount: motionSum.healthyCount,
      testedCount: motionSum.testedCount,
      passedCount: motionSum.passedCount,
      confirmedCount: motionSum.confirmedCount,
      abnormalJointIds: motionSum.abnormalJointIds,
      disabledJointIds: motionSum.disabledJointIds,
      pendingJointIds: motionSum.pendingJointIds,
      pendingObservationJointIds: motionSum.pendingObservationJointIds
    },
    markdown
  };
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
