'use strict';
/**
 * 会话内多机只读横向对比（纯函数，无 I/O）。
 *
 * samples 每项：{ id: 别名, probe, checks: [{ id, status, detail }], plans: [...] }。
 * 输出只包含别名与派生字段，不含 host / IP / 原始 SSH 输出。
 */

const MAX_MATRIX_ROWS = 60;
const MAX_UNKNOWN_IDS = 30;
const MAX_DETAIL_CHARS = 300;
const VALID_STATUSES = new Set(['ok', 'warn', 'fail']);
const ABNORMAL_STATUSES = new Set(['warn', 'fail']);

function normalizeChecks(checks) {
  if (!Array.isArray(checks)) return [];
  return checks.filter((check) => check && typeof check === 'object' && check.id != null && String(check.id) !== '');
}

function checkStatus(check) {
  if (!check || check.status == null) return 'missing';
  return String(check.status);
}

function compareChecks(samples) {
  const list = Array.isArray(samples) ? samples : [];
  const ids = [];
  const seen = new Set();
  for (const sample of list) {
    for (const check of normalizeChecks(sample && sample.checks)) {
      const id = String(check.id);
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  const statusMaps = list.map((sample) => {
    const map = new Map();
    for (const check of normalizeChecks(sample && sample.checks)) {
      map.set(String(check.id), checkStatus(check));
    }
    return map;
  });
  const anyOffline = list.some((sample) => !sample || !sample.probe || sample.probe.sshOk !== true);
  return ids.map((id) => {
    const values = statusMaps.map((map) => (map.has(id) ? map.get(id) : 'missing'));
    const affected = list
      .filter((sample, i) => sample && ABNORMAL_STATUSES.has(values[i]))
      .map((sample) => sample.id);
    let verdict;
    if (anyOffline || values.some((value) => !VALID_STATUSES.has(value))) verdict = 'unknown';
    else if (affected.length === 0) verdict = 'ok';
    else if (affected.length === list.length) verdict = 'common';
    else verdict = 'isolated';
    return { id, values, affected, verdict };
  });
}

function normalizeSamples(samples) {
  return (Array.isArray(samples) ? samples : []).map((sample, index) => {
    const s = sample && typeof sample === 'object' ? sample : {};
    return {
      id: s.id == null ? 'robot-' + (index + 1) : String(s.id),
      probe: s.probe && typeof s.probe === 'object' ? s.probe : {},
      checks: normalizeChecks(s.checks),
      plans: Array.isArray(s.plans) ? s.plans.filter((plan) => plan && typeof plan === 'object') : []
    };
  });
}

function summarizeChecks(checks) {
  const summary = { ok: 0, warn: 0, fail: 0, unknown: 0, total: 0 };
  for (const check of checks) {
    summary.total += 1;
    const status = checkStatus(check);
    if (status === 'ok') summary.ok += 1;
    else if (status === 'warn') summary.warn += 1;
    else if (status === 'fail') summary.fail += 1;
    else summary.unknown += 1;
  }
  return summary;
}

function buildComparison({ samples, focus } = {}) {
  const list = normalizeSamples(samples);
  const rows = compareChecks(list);
  const detailMaps = list.map((sample) => {
    const map = new Map();
    for (const check of sample.checks) {
      map.set(String(check.id), {
        status: checkStatus(check),
        detail: String(check.detail == null ? '' : check.detail)
      });
    }
    return map;
  });

  const focusText = typeof focus === 'string' ? focus.trim().toLowerCase() : '';
  const focusHit = (row) => {
    if (!focusText) return false;
    if (row.id.toLowerCase().includes(focusText)) return true;
    return detailMaps.some((map) => {
      const entry = map.get(row.id);
      return Boolean(entry && entry.detail.toLowerCase().includes(focusText));
    });
  };
  const rank = (row) => {
    if (focusHit(row)) return 0;
    return row.verdict === 'ok' ? 2 : 1;
  };
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map(({ row }) => row);
  const visible = ordered.slice(0, MAX_MATRIX_ROWS);
  const omitted = Math.max(0, ordered.length - MAX_MATRIX_ROWS);
  const matrix = visible.map(({ id, values, affected, verdict }) => ({ id, values, affected, verdict }));

  const isolated = rows.filter((row) => row.verdict === 'isolated').map((row) => ({
    id: row.id,
    values: row.values,
    affected: row.affected,
    details: row.affected.map((alias) => {
      const index = list.findIndex((sample) => sample.id === alias);
      const entry = index >= 0 ? detailMaps[index].get(row.id) : null;
      return {
        alias,
        status: entry ? entry.status : 'missing',
        detail: entry ? entry.detail.slice(0, MAX_DETAIL_CHARS) : ''
      };
    })
  }));
  const common = rows.filter((row) => row.verdict === 'common').map(({ id, values }) => ({ id, values }));
  const unknownIds = rows.filter((row) => row.verdict === 'unknown').map((row) => row.id).slice(0, MAX_UNKNOWN_IDS);
  const okCount = rows.filter((row) => row.verdict === 'ok').length;

  const robots = list.map((sample) => ({
    alias: sample.id,
    online: sample.probe.sshOk === true,
    robotModel: sample.probe.robotModel || 'UNKNOWN',
    bodyhubState: sample.probe.bodyhubState || null,
    masterId: sample.probe.masterId == null ? null : sample.probe.masterId,
    summary: summarizeChecks(sample.checks)
  }));

  const differences = {};
  for (const field of ['robotModel', 'bodyhubState', 'masterId']) {
    const values = robots.map((robot) => robot[field]);
    const distinct = new Set(values.map((value) => JSON.stringify(value === undefined ? null : value)));
    if (distinct.size > 1) {
      differences[field] = robots.map((robot) => ({ alias: robot.alias, value: robot[field] }));
    }
  }

  const robotPlans = list.map((sample) => ({
    alias: sample.id,
    planSummary: {
      units: sample.plans.length,
      ready: sample.plans.filter((plan) => plan.status === 'ready').length,
      titles: sample.plans.slice(0, 5).map((plan) => ({
        title: String(plan.title || '').slice(0, 60),
        status: plan.status || null
      }))
    }
  }));

  return {
    robots,
    focus: focus || null,
    matrix,
    truncated: omitted > 0,
    truncatedRows: omitted,
    isolated,
    common,
    unknownIds,
    okCount,
    differences,
    robotPlans,
    note: 'isolated=仅部分机器人异常（提示该机器人局部故障，以正常机器人为对照）；common=全部样本同项异常（提示共性原因/操作/环境问题）；unknown=证据不足（离线、缺数据或未完成），不能当作正常；ok=全部正常。'
  };
}

module.exports = { compareChecks, buildComparison };
