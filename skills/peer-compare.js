'use strict';
/**
 * peer-compare —— 双机对照（互相对照）。
 *
 * 输入两台机器人各自的 probe / checks，输出：
 *   - 检查项状态矩阵与差异判定；
 *   - 仅 A 异常 / 仅 B 异常（可作为自动修复依据）；
 *   - 两台同时异常（疑似共因/环境问题，转人工）；
 *   - 关键数值对侧差异（电压、帧率、温度、磁盘、节点数等）。
 *
 * 纯函数，不访问机器人、不读写知识库。
 *
 * 判定原则：
 *   - fail/warn 视为「异常」；unknown 只表示没有数据，不算异常证据；
 *   - 一边 fail/warn、另一边 ok → confirmed（差异确认）；
 *   - 一边 unknown、另一边 ok → 证据不足，不自动修复；
 *   - 两边都非 ok → common（共因），不自动修复。
 */

const id = 'peer-compare';
const title = '双机对照（互相对照）';
const description = '比较两台机器人的自检状态与关键数值，输出差异矩阵、共因项与修复门禁';
const inputs = {
  a: '{ label, probe, checks }',
  b: '{ label, probe, checks }'
};

const ABNORMAL = new Set(['warn', 'fail']);
const NON_OK = new Set(['warn', 'fail', 'unknown']);
const STATUS_RANK = { ok: 0, unknown: 1, warn: 2, fail: 3, missing: 4 };

const METRIC_RULES = [
  { key: 'battery.voltage', label: '电池电压 (V)', kind: 'number', delta: 0.8, min: 11.5, precision: 2 },
  { key: 'rates.cameraColor', label: 'RealSense 彩色帧率 (Hz)', kind: 'number', deltaRatio: 0.5, precision: 1 },
  { key: 'rates.chinCamera', label: '下巴相机帧率 (Hz)', kind: 'number', deltaRatio: 0.5, precision: 1 },
  { key: 'diskUsedPct', label: '磁盘占用 (%)', kind: 'number', delta: 20, precision: 0 },
  { key: 'memAvailMb', label: '可用内存 (MB)', kind: 'number', deltaRatio: 0.5, precision: 0 },
  { key: 'nodeCount', label: 'ROS 节点数', kind: 'number', delta: 3, precision: 0 },
  { key: 'jointCount', label: '关节数', kind: 'number', delta: 0, precision: 0 },
  { key: 'servoScanCount', label: '舵机扫描在线数', kind: 'number', delta: 0, precision: 0 },
  { key: 'temperaturePeak', label: '舵机峰值温度 (°C)', kind: 'number', delta: 10, max: 70, precision: 1 },
  { key: 'bodyhubState', label: 'BodyHub 状态', kind: 'string' },
  { key: 'masterId', label: '控制者 masterID', kind: 'number', delta: 0, precision: 0 },
  { key: 'usbServo', label: '舵机 USB', kind: 'string' },
  { key: 'usbCam', label: '摄像头设备', kind: 'string' },
  { key: 'rosMaster', label: 'ROS Master', kind: 'string' }
];

function getPath(obj, keyPath) {
  return keyPath.split('.').reduce((cur, key) => (cur == null ? undefined : cur[key]), obj);
}

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function round(value, precision) {
  if (value == null) return null;
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

function metricValues(probe = {}) {
  const temps = (probe.temperatures || [])
    .map(toNumberOrNull)
    .filter((value) => value !== null && value > 0);
  return {
    'battery.voltage': getPath(probe, 'battery.voltage'),
    'rates.cameraColor': getPath(probe, 'rates.cameraColor'),
    'rates.chinCamera': getPath(probe, 'rates.chinCamera'),
    diskUsedPct: probe.diskUsedPct,
    memAvailMb: probe.memAvailMb,
    nodeCount: probe.nodeCount,
    jointCount: probe.jointCount,
    servoScanCount: Array.isArray(probe.servoScanIds) ? probe.servoScanIds.length : null,
    temperaturePeak: temps.length ? Math.max(...temps) : null,
    bodyhubState: probe.bodyhubState,
    masterId: probe.masterId,
    usbServo: probe.usbServo,
    usbCam: probe.usbCam,
    rosMaster: probe.rosMaster
  };
}

function compareNumber(rule, rawA, rawB) {
  const a = toNumberOrNull(rawA);
  const b = toNumberOrNull(rawB);
  const base = {
    key: rule.key,
    label: rule.label,
    rawA: rawA == null ? null : rawA,
    rawB: rawB == null ? null : rawB,
    a: a == null ? null : round(a, rule.precision),
    b: b == null ? null : round(b, rule.precision),
    delta: null,
    outlier: false,
    note: ''
  };
  if (a === null && b === null) {
    return { ...base, note: '两侧均无数据' };
  }
  if (a === null || b === null) {
    return { ...base, outlier: true, note: '一侧无数据（对照不完整）' };
  }
  const delta = Math.abs(a - b);
  const notes = [];
  let outlier = false;
  if (rule.delta != null && delta > rule.delta) {
    outlier = true;
    notes.push(`差值 ${round(delta, rule.precision)} 超过 ${rule.delta}`);
  }
  if (rule.deltaRatio != null && delta > 0) {
    const denominator = Math.max(Math.abs(a), Math.abs(b), 1e-9);
    const ratio = delta / denominator;
    if (ratio > rule.deltaRatio) {
      outlier = true;
      notes.push(`相对差 ${Math.round(ratio * 100)}% 超过 ${Math.round(rule.deltaRatio * 100)}%`);
    }
  }
  if (rule.min != null && (a < rule.min || b < rule.min)) {
    outlier = true;
    notes.push(`低于下限 ${rule.min}`);
  }
  if (rule.max != null && (a > rule.max || b > rule.max)) {
    outlier = true;
    notes.push(`高于上限 ${rule.max}`);
  }
  return {
    ...base,
    delta: round(delta, rule.precision),
    outlier,
    note: notes.join('；')
  };
}

function compareString(rule, a, b) {
  const av = a == null ? null : String(a);
  const bv = b == null ? null : String(b);
  const outlier = av !== bv;
  return {
    key: rule.key,
    label: rule.label,
    rawA: av,
    rawB: bv,
    a: av,
    b: bv,
    delta: null,
    outlier,
    note: outlier ? '两侧状态不同' : '一致'
  };
}

function compareMetrics(probeA = {}, probeB = {}) {
  const valuesA = metricValues(probeA);
  const valuesB = metricValues(probeB);
  return METRIC_RULES.map((rule) => {
    if (rule.kind === 'string') {
      return compareString(rule, valuesA[rule.key], valuesB[rule.key]);
    }
    return compareNumber(rule, valuesA[rule.key], valuesB[rule.key]);
  });
}

function buildCheckMatrix(checksA = [], checksB = []) {
  const mapA = new Map(checksA.map((check) => [check.id, check]));
  const mapB = new Map(checksB.map((check) => [check.id, check]));
  const ids = [...mapA.keys()];
  for (const checkId of mapB.keys()) {
    if (!mapA.has(checkId)) ids.push(checkId);
  }
  return ids.map((checkId) => {
    const itemA = mapA.get(checkId);
    const itemB = mapB.get(checkId);
    const statusA = itemA ? itemA.status : 'missing';
    const statusB = itemB ? itemB.status : 'missing';
    let verdict;
    if (statusA === 'missing' || statusB === 'missing') {
      verdict = 'incomparable';
    } else if (statusA === 'ok' && statusB === 'ok') {
      verdict = 'both_ok';
    } else if (ABNORMAL.has(statusA) && statusB === 'ok') {
      verdict = 'a_only';
    } else if (ABNORMAL.has(statusB) && statusA === 'ok') {
      verdict = 'b_only';
    } else if (statusA === 'unknown' && statusB === 'ok') {
      verdict = 'a_unknown';
    } else if (statusB === 'unknown' && statusA === 'ok') {
      verdict = 'b_unknown';
    } else {
      verdict = 'both_abnormal';
    }
    return {
      id: checkId,
      a: statusA,
      b: statusB,
      verdict,
      severityRank: Math.max(STATUS_RANK[statusA] || 0, STATUS_RANK[statusB] || 0),
      detailA: itemA ? itemA.detail : '对侧无此检查项（版本可能不同）',
      detailB: itemB ? itemB.detail : '对侧无此检查项（版本可能不同）'
    };
  });
}

function build(robotA = {}, robotB = {}) {
  const labelA = robotA.label || 'A';
  const labelB = robotB.label || 'B';
  const matrix = buildCheckMatrix(robotA.checks || [], robotB.checks || []);
  const asymmetry = [];
  const weakAsymmetry = [];
  const common = [];
  const incomparable = [];
  const checkStatus = {};

  for (const item of matrix) {
    checkStatus[item.id] = { a: item.a, b: item.b, verdict: item.verdict };
    if (item.verdict === 'a_only' || item.verdict === 'b_only') {
      asymmetry.push({
        checkId: item.id,
        side: item.verdict === 'a_only' ? 'a' : 'b',
        status: item.verdict === 'a_only' ? item.a : item.b,
        peerStatus: item.verdict === 'a_only' ? item.b : item.a,
        severityRank: item.severityRank,
        detail: item.verdict === 'a_only' ? item.detailA : item.detailB
      });
    } else if (item.verdict === 'a_unknown' || item.verdict === 'b_unknown') {
      weakAsymmetry.push({
        checkId: item.id,
        side: item.verdict === 'a_unknown' ? 'a' : 'b',
        status: 'unknown',
        peerStatus: 'ok'
      });
    } else if (item.verdict === 'both_abnormal') {
      common.push({ checkId: item.id, a: item.a, b: item.b, severityRank: item.severityRank });
    } else if (item.verdict === 'incomparable') {
      incomparable.push({ checkId: item.id, a: item.a, b: item.b });
    }
  }

  const count = (verdict) => matrix.filter((item) => item.verdict === verdict).length;
  const metrics = compareMetrics(robotA.probe || {}, robotB.probe || {});
  const summary = {
    checks: matrix.length,
    bothOk: count('both_ok'),
    aOnly: count('a_only'),
    bOnly: count('b_only'),
    bothAbnormal: count('both_abnormal'),
    aUnknown: count('a_unknown'),
    bUnknown: count('b_unknown'),
    incomparable: count('incomparable'),
    metricsOutliers: metrics.filter((metric) => metric.outlier).length
  };

  return {
    labels: { a: labelA, b: labelB },
    checks: matrix,
    checkStatus,
    asymmetry,
    weakAsymmetry,
    common,
    incomparable,
    metrics,
    summary
  };
}

/**
 * 按对侧结果给修复计划加门禁（common 优先于 confirmed）：
 *   - common：单元内只要有两台同时非 ok 的检查项 → 转 manual，不自动修复；
 *   - confirmed：单元内全部异常项都是本机 fail/warn、对侧 ok → 保留 ready，可自动修复；
 *   - unconfirmed：仅 unknown 或无可比检查项 → 转 manual，先人工复测；
 *   - not_ready：原本就是 manual/blocked 的计划保持不动。
 */
function gatePlans(plans = [], peerCompare = {}, side = 'a') {
  const peerSide = side === 'a' ? 'b' : 'a';
  const statusOf = (checkId, which) => {
    const item = peerCompare.checkStatus && peerCompare.checkStatus[checkId];
    return item && item[which] ? item[which] : 'missing';
  };

  const summary = {
    side,
    total: plans.length,
    confirmed: 0,
    common: 0,
    unconfirmed: 0,
    notReady: 0
  };
  const gatedPlans = plans.map((plan) => {
    const unitChecks = plan.unit && Array.isArray(plan.unit.checks) ? plan.unit.checks : [];
    const confirmedChecks = [];
    const commonChecks = [];
    const unknownOnlyChecks = [];

    for (const checkId of unitChecks) {
      const selfStatus = statusOf(checkId, side);
      const peerStatus = statusOf(checkId, peerSide);
      if (ABNORMAL.has(selfStatus) && peerStatus === 'ok') {
        confirmedChecks.push(checkId);
      } else if (NON_OK.has(selfStatus) && NON_OK.has(peerStatus)) {
        commonChecks.push(checkId);
      } else if (selfStatus === 'unknown' && peerStatus === 'ok') {
        unknownOnlyChecks.push(checkId);
      }
    }

    const peerEvidence = { confirmedChecks, commonChecks, unknownOnlyChecks };
    const next = { ...plan, peerVerdict: 'not_ready', peerEvidence };

    if (plan.status !== 'ready') {
      summary.notReady += 1;
      return next;
    }
    // 共因优先：同一单元里只要存在「两台同时异常」的检查项，就按共因转人工，
    // 即使还有别的检查项是单侧差异，也先不要自动重启（可能是共享的启动/版本问题）。
    if (commonChecks.length) {
      summary.common += 1;
      next.peerVerdict = 'common';
      next.status = 'manual';
      next.reason = '两台机器人同时异常，疑似共因/环境问题；已转人工排查，不自动修复';
      next.advice = '两台机器人同时异常，疑似共因/环境问题；请人工核对供电、网络、场地与软件版本，不要按单机故障自动重启';
      return next;
    }
    if (confirmedChecks.length) {
      summary.confirmed += 1;
      next.peerVerdict = 'confirmed';
      return next;
    }
    summary.unconfirmed += 1;
    next.peerVerdict = 'unconfirmed';
    next.status = 'manual';
    next.reason = '单侧证据不足（对侧正常而本机仅 unknown 或无可比检查项）；转人工复测后再决定';
    next.advice = '对侧正常，但本机只有 unknown/不可比证据；请人工复测后再决定是否修复';
    return next;
  });

  return { plans: gatedPlans, summary };
}

async function run(ctx, { a, b } = {}) {
  if (!a || !b) throw new Error('peer-compare 需要 a 和 b 两台机器人的 probe/checks');
  const peerCompare = build(a, b);
  ctx.log(
    `[peer] checks=${peerCompare.summary.checks} ` +
    `a_only=${peerCompare.summary.aOnly} b_only=${peerCompare.summary.bOnly} ` +
    `both_abnormal=${peerCompare.summary.bothAbnormal} ` +
    `metrics_outliers=${peerCompare.summary.metricsOutliers}`
  );
  return { state: { peerCompare }, peerCompare };
}

module.exports = {
  id,
  title,
  description,
  inputs,
  run,
  build,
  gatePlans,
  compareMetrics,
  METRIC_RULES
};
