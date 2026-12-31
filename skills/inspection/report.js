'use strict';

const path = require('node:path');
const fs = require('node:fs');
const fleetRegistry = require('../fleet-registry');
const motionDegrade = require('../motion-degrade');
const safety = require('../safety');
const crypto = require('node:crypto');
const { readHistory, safeId, writeHistory, isPureManualCancel } = require('./history.js');
const { summarizeRobotMotion } = require('./coverage.js');

function splitMdRow(line) {
  let t = String(line || '').trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const out = [];
  let cur = '';
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] === '\\' && i + 1 < t.length && t[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (t[i] === '|') {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += t[i];
    }
  }
  out.push(cur.trim());
  return out;
}

const SELFCHECK_STATUS_RANK = { FAIL: 0, WARN: 1, UNKNOWN: 2, OK: 3 };

function formatSelfcheckRow(item) {
  return `| ${escMd(item.id)} | ${item.status} | ${escMd(item.detail)} |`;
}

function readSelfcheckChecks(dataRoot, reportPath, inlineChecks) {
  const primaryAll = [];
  const fallbackAll = [];

  if (reportPath) {
    const abs = path.resolve(dataRoot, String(reportPath).replace(/\//g, path.sep));
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const text = fs.readFileSync(abs, 'utf8');
      const lines = text.split(/\r?\n/);
      let inChecksSection = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (/^##\s+检查项(?:\s|$)/.test(line)) {
          inChecksSection = true;
          continue;
        }
        if (inChecksSection && /^##\s+/.test(line)) {
          inChecksSection = false;
        }
        if (!line.startsWith('|')) continue;
        const cells = splitMdRow(line);
        if (cells.length !== 3) continue;
        const [c0, c1, c2] = cells;
        if (inChecksSection && /^(OK|WARN|FAIL|UNKNOWN)$/i.test(c0) && c1) {
          primaryAll.push({ id: c1, status: c0.toUpperCase(), detail: c2 });
        } else if (/^(OK|WARN|FAIL|UNKNOWN)$/i.test(c1) && c0) {
          fallbackAll.push({ id: c0, status: c1.toUpperCase(), detail: c2 });
        }
      }
    }
  }

  let items = primaryAll.length > 0 ? primaryAll : fallbackAll;
  if (items.length === 0 && Array.isArray(inlineChecks) && inlineChecks.length > 0) {
    items = inlineChecks
      .filter(c => c && c.id && /^(OK|WARN|FAIL|UNKNOWN)$/i.test(String(c.status || '')))
      .map(c => ({
        id: String(c.id),
        status: String(c.status).toUpperCase(),
        detail: c.detail != null ? String(c.detail) : ''
      }));
  }

  const ordered = items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ra = SELFCHECK_STATUS_RANK[a.item.status] ?? 9;
      const rb = SELFCHECK_STATUS_RANK[b.item.status] ?? 9;
      return ra !== rb ? ra - rb : a.idx - b.idx;
    })
    .map(entry => entry.item);

  const highlights = ordered
    .filter(item => item.status === 'FAIL' || item.status === 'WARN')
    .map(formatSelfcheckRow);
  const allChecks = ordered.map(formatSelfcheckRow);
  return { highlights, allChecks };
}

function escMd(v) {
  return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatLocalTime(value) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatJointRange(ids) {
  const sorted = [...new Set((ids || []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 22))].sort((a, b) => a - b);
  if (!sorted.length) return '—';
  if (sorted.length <= 6) return sorted.map(j => `J${j}`).join('、');
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `J${start}` : `J${start}–J${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `J${start}` : `J${start}–J${prev}`);
  return `${ranges.join('、')}（共 ${sorted.length} 轴）`;
}

function cleanupLegacyRobotReports(outDir, robotId, keepName) {
  const sid = safeId(robotId);
  const accPrefix = `acceptance-${sid}-`;
  const scIdPart = `${String(robotId).replace(/[^\w\u4e00-\u9fa5-]+/g, '-')}-`;
  const scPrefix = `roban-selfcheck-${scIdPart}`;
  const expectedAccHeading = `# Roban 单机综合验收报告 · ${robotId}`;
  const expectedScMarker = `- 机器人编号：${robotId}`;
  let names = [];
  try {
    names = fs.readdirSync(outDir);
  } catch (_) {
    return;
  }
  for (const name of names) {
    if (name === keepName || !name.endsWith('.md')) continue;
    const isLegacyAcc = name.startsWith(accPrefix);
    const isLegacySc = name.startsWith(scPrefix);
    if (!isLegacyAcc && !isLegacySc) continue;
    const full = path.join(outDir, name);
    try {
      const fd = fs.openSync(full, 'r');
      let head = '';
      try {
        const buf = Buffer.alloc(384);
        const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
        head = buf.slice(0, bytes).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
      const headLines = head.split(/\r?\n/).map(l => l.trim());
      if (isLegacyAcc && headLines[0] === expectedAccHeading) {
        fs.unlinkSync(full);
      } else if (isLegacySc && headLines.includes(expectedScMarker)) {
        fs.unlinkSync(full);
      }
    } catch (_) { /* ignore cleanup race */ }
  }
}

function formatExecutionVerdict(ex) {
  if (isPureManualCancel(ex)) return '已手动停止（未计入异常）';
  if (ex.kind === 'manual_pass') return '台账人工确认正常';
  if (ex.verdict === 'pass') return '通过';
  if (ex.verdict === 'abnormal') return '异常';
  if (ex.verdict === 'aborted') return '异常中断';
  if (ex.verdict === 'inconclusive') return '待观察确认';
  return ex.verdict || '—';
}

function generateAcceptanceReport(dataRoot, { robotId, inspectionId = null, supportMode = 'ground_then_suspended', updateLedger = null, preserveRobotIdentity = true } = {}) {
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
  const { highlights: scHighlights, allChecks: scAllChecks } = readSelfcheckChecks(
    dataRoot,
    sc && sc.reportPath,
    sc && sc.checks
  );
  const now = new Date();
  const outDir = path.join(path.resolve(dataRoot), 'reports', 'fleet');
  fs.mkdirSync(outDir, { recursive: true });
  const manualFaultNote = String(robot.manualFaultNote || '').trim();

  // 综合定性与课程使用建议（严格白名单校验静态自检状态，先判故障与未完成项再判可用等级）
  let overallStatus = '验机进行中';
  let recommendation = '';
  const scStatus = sc ? sc.status : null;
  const scStale = Boolean(sc && sc.staleForCurrentHost === true);
  const scFailed = !scStale && (scStatus === 'fail' || scStatus === 'unreachable');
  const scHasCriticalUnknown = Boolean(
    sc && !scStale && (
      scStatus === 'unknown' ||
      scStatus === 'incomplete' ||
      sc.criticalUnknown === true ||
      (Array.isArray(sc.criticalUnknownIds) && sc.criticalUnknownIds.length > 0)
    )
  );
  const scKnownGood = !scStale && (scStatus === 'ok' || scStatus === 'warn') && !scHasCriticalUnknown;
  if (scFailed || motionSum.healthyCount === 0 || motionSum.abnormalJointIds.length > 0 || manualFaultNote.length > 0) {
    overallStatus = '建议报修换机';
    const reasons = [];
    if (scFailed) reasons.push(`静态体检状态为 ${scStatus}`);
    if (motionSum.healthyCount === 0) reasons.push('全部 22 个关节均已隔离，无可用健康关节');
    if (motionSum.abnormalJointIds.length > 0) reasons.push(`运动检测发现异常关节 ${motionSum.abnormalJointIds.map(j => 'J' + j).join('、')}`);
    if (manualFaultNote.length > 0) reasons.push(`现场报修说明：${manualFaultNote}`);
    recommendation = `${reasons.join('；')}。建议登记报修并更换健康机器人开展实验。`;
  } else if (motionSum.recheckJointIds.length > 0) {
    overallStatus = '需复检';
    recommendation = `关节 ${motionSum.recheckJointIds.map(j => 'J' + j).join('、')} 存在执行中断或跟踪证据不足，建议重新检测确认后再定型。`;
  } else if (!scKnownGood || motionSum.pendingJointIds.length > 0 || motionSum.pendingObservationJointIds.length > 0) {
    overallStatus = '验机进行中';
    const gaps = [];
    if (!sc) gaps.push('尚未完成静态自检');
    else if (scStale) {
      gaps.push(`设备地址已变更（上次自检于 ${sc.checkedHost || '旧地址'}），需按当前地址重新复检`);
    } else if (scHasCriticalUnknown) {
      const ids = Array.isArray(sc.criticalUnknownIds) && sc.criticalUnknownIds.length ? `（${sc.criticalUnknownIds.join('、')}）` : '';
      gaps.push(`静态自检存在关键未知项${ids}，需重新核查`);
    } else if (!scKnownGood) gaps.push(`静态自检状态为 ${scStatus}，需重新执行静态自检`);
    if (motionSum.pendingJointIds.length > 0) gaps.push(`待测关节 ${motionSum.pendingJointIds.length} 个`);
    if (motionSum.pendingObservationJointIds.length > 0) gaps.push(`待录入现场观察 ${motionSum.pendingObservationJointIds.length} 个`);
    recommendation = `当前健康关节已通过 ${motionSum.passedCount}/${motionSum.healthyCount}（${gaps.join('，')}），补齐后即可定型。`;
  } else if (motionSum.disabledJointIds.length > 0) {
    overallStatus = '局部受限可用';
    const warnNote = scStatus === 'warn' ? '（静态自检存在告警项）' : '';
    recommendation = `静态自检状态为 ${scStatus}${warnNote}，已隔离损坏关节 ${motionSum.disabledJointIds.map(j => 'J' + j).join('、')}，其余健康关节已全部通过（${motionSum.passedCount}/${motionSum.healthyCount}）。不涉及损坏关节的实验可降级使用。`;
  } else if (scStatus === 'warn') {
    overallStatus = '带告警可用';
    recommendation = '全部 22 个关节运动检测均已通过，静态自检存在告警项，按需核查告警项后可安排实验。';
  } else {
    overallStatus = '可用';
    recommendation = '该机器人静态体检（ok）与全部 22 个关节运动检测均已通过，可直接用于课程实验。';
  }

  const resolvedModel = (typeof fleetRegistry.normalizeModel === 'function'
    ? (fleetRegistry.normalizeModel(robot.model) || fleetRegistry.normalizeModel(sc && sc.robotModel))
    : (robot.model || (sc && sc.robotModel))) || '—';

  const lines = [
    `# Roban 单机综合验收报告 · ${robot.id}`,
    '',
    '## 一、设备基本信息',
    '',
    `- **机器人编号**：${robot.id}（${robot.name || robot.id}）`,
    `- **实验室固定 IP**：${robot.host}`,
    `- **主机名**：${(sc && sc.hostname) || '—'}`,
    `- **机型**：${resolvedModel}`,
    `- **验机批次**：${motionSum.inspectionId || '默认批次'}`,
    `- **报告生成时间**：${formatLocalTime(now)}`,
    `- **综合验收结论**：**${overallStatus}**`,
    `- **整机故障说明（原话）**：${manualFaultNote || '无'}`,
    ''
  ];
  if (robot.notes) {
    lines.push(`- **设备备注**：${robot.notes}`, '');
  }
  lines.push('## 二、静态自检摘要', '');

  if (!sc) {
    lines.push('- 尚未执行静态自检，建议先通过单机自检或批量体检补齐静态基线。');
  } else {
    const s = sc.summary || {};
    lines.push(`- **静态自检状态**：${sc.status}（检于 ${formatLocalTime(sc.at)}）`);
    lines.push(`- **检查项汇总**：OK ${s.ok ?? 0} / WARN ${s.warn ?? 0} / FAIL ${s.fail ?? 0} / UNKNOWN ${s.unknown ?? 0}`);
    if (sc.reportPath) lines.push(`- **静态自检原报告**：\`${sc.reportPath}\``);
    if (sc.error) lines.push(`- **连接/执行说明**：${sc.error}`);
    if (scHighlights.length > 0) {
      lines.push('', '### 静态自检告警与异常项', '', '| 检查项 | 状态 | 详情 |', '|---|---|---|');
      for (const row of scHighlights) lines.push(row);
    }
    if (scAllChecks.length > 0) {
      lines.push('', `### 静态自检完整检查项（共 ${scAllChecks.length} 项）`, '', '| 检查项 | 状态 | 详情 |', '|---|---|---|');
      for (const row of scAllChecks) lines.push(row);
    } else if (sc.status !== 'unreachable') {
      const missingMsg = sc.reportPath
        ? '关联的静态自检明细文件暂不可读或无有效检查项，可在台账执行「批量体检」重新生成。'
        : '当前静态自检记录未附带明细文件，可在台账执行「批量体检」同步完整检查项。';
      lines.push(`- **检查项明细**：${missingMsg}`);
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
      const hasStatus = ex.postState && ex.postState.status !== undefined && ex.postState.status !== null && ex.postState.status !== '';
      const hasMaster = ex.postState && ex.postState.masterId !== undefined && ex.postState.masterId !== null;
      const postStr = (hasStatus || hasMaster)
        ? `${hasStatus ? ex.postState.status : '—'} / masterID=${hasMaster ? ex.postState.masterId : '—'}`
        : '—';
      const durStr = ex.durationMs != null ? (ex.durationMs / 1000).toFixed(1) : '—';
      const caseLabel = ex.kind === 'manual_pass' ? '人工确认' : ex.testId;
      const axisText = formatJointRange(ex.testedJointIds || ex.jointIds || []);
      lines.push(
        `| ${escMd(formatLocalTime(ex.startedAt))} | ${escMd(caseLabel)} | ${escMd(axisText)} | ` +
        `${durStr} | ${ex.maxTemperature ?? '—'} | ${escMd(postStr)} | ${escMd(formatExecutionVerdict(ex))} |`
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

  const rawMarkdown = lines.join('\n');
  const markdown = preserveRobotIdentity === false ? safety.redactIps(rawMarkdown) : rawMarkdown;
  const isActiveBatch = !hist.activeInspectionId || !motionSum.inspectionId || motionSum.inspectionId === hist.activeInspectionId;
  const shouldUpdateLedger = updateLedger !== null ? Boolean(updateLedger && isActiveBatch) : isActiveBatch;

  let relPath = null;
  let absPath = null;

  if (isActiveBatch) {
    const filename = `acceptance-${safeId(robot.id)}.md`;
    absPath = path.join(outDir, filename);
    const tmp = `${absPath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, markdown, 'utf8');
    fs.renameSync(tmp, absPath);
    cleanupLegacyRobotReports(outDir, robot.id, filename);
    relPath = path.relative(path.resolve(dataRoot), absPath).split(path.sep).join('/');

    if (motionSum.inspectionId) {
      hist.reportsByInspection[motionSum.inspectionId] = relPath;
      writeHistory(dataRoot, robot.id, hist);
    }
  }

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
      recheckJointIds: motionSum.recheckJointIds,
      manualPassedJointIds: motionSum.manualPassedJointIds,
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
      recheckJointIds: motionSum.recheckJointIds,
      manualPassedJointIds: motionSum.manualPassedJointIds,
      disabledJointIds: motionSum.disabledJointIds,
      pendingJointIds: motionSum.pendingJointIds,
      pendingObservationJointIds: motionSum.pendingObservationJointIds
    },
    markdown
  };
}

module.exports = { generateAcceptanceReport };
