'use strict';
/**
 * fleet-registry —— 实验室多机设备台账（支持约 20 台机器人编号 ↔ IP ↔ 故障关节管理与总览导出）。
 *
 * 存储位置：<DATA_ROOT>/fleet/robots.json（默认被 .gitignore 忽略，不提交到公共代码仓库）。
 * 严格不保存任何 SSH 密码或 API 密钥。
 */

const fs = require('fs');
const path = require('path');

function fleetFile(dataRoot) {
  return path.join(path.resolve(dataRoot), 'fleet', 'robots.json');
}

function readRaw(dataRoot) {
  const file = fleetFile(dataRoot);
  if (!fs.existsSync(file)) return { version: 1, robots: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && Array.isArray(parsed.robots)) return parsed;
  } catch (_) { /* fall through */ }
  return { version: 1, robots: [] };
}

function writeRaw(dataRoot, data) {
  const file = fleetFile(dataRoot);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), robots: data.robots }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeDisabledJoints(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) {
    throw Object.assign(new Error('disabledJointIds 必须是 1–22 整数数组'), { statusCode: 400, code: 'INVALID_DISABLED_JOINTS' });
  }
  const set = new Set();
  for (const item of list) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 1 || n > 22) {
      throw Object.assign(new Error(`非法关节编号：${item}（必须是 1–22 整数）`), { statusCode: 400, code: 'INVALID_DISABLED_JOINTS' });
    }
    set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

function validateRobotEntry(input = {}) {
  const id = String(input.id || '').trim();
  if (!id || id.length > 40 || !/^[A-Za-z0-9._\u4e00-\u9fa5-]+$/.test(id)) {
    throw Object.assign(new Error('机器人编号（id）不合法，支持字母/数字/中文/-/_/.，长度 1–40'), { statusCode: 400, code: 'INVALID_ROBOT_ID' });
  }
  const host = String(input.host || '').trim();
  if (!host || host.length > 253 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) {
    throw Object.assign(new Error('机器人 IP/主机名格式不合法'), { statusCode: 400, code: 'INVALID_HOST' });
  }
  const user = String(input.user || 'lemon').trim();
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(user)) {
    throw Object.assign(new Error('SSH 用户名不合法'), { statusCode: 400, code: 'INVALID_USER' });
  }
  const portProvided = input.port !== undefined && input.port !== null && input.port !== '';
  const port = portProvided ? Number(input.port) : 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('SSH 端口不合法'), { statusCode: 400, code: 'INVALID_PORT' });
  }
  const proxy = input.proxy ? String(input.proxy).trim() : null;
  if (proxy) {
    const m = /^([A-Za-z0-9][A-Za-z0-9.-]{0,252}):(\d{1,5})$/.exec(proxy);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) {
      throw Object.assign(new Error('代理格式必须是 host:port'), { statusCode: 400, code: 'INVALID_PROXY' });
    }
  }
  return {
    id,
    name: String(input.name || id).trim().slice(0, 80),
    host,
    user,
    port,
    proxy,
    model: String(input.model || '').trim().slice(0, 40),
    disabledJointIds: normalizeDisabledJoints(input.disabledJointIds),
    notes: String(input.notes || '').trim().slice(0, 500)
  };
}

function summarizeFleet(robots) {
  const summary = {
    total: robots.length,
    checked: 0,
    healthy: 0,
    warn: 0,
    fail: 0,
    unreachable: 0,
    withDisabledJoints: 0
  };
  for (const r of robots) {
    if (Array.isArray(r.disabledJointIds) && r.disabledJointIds.length > 0) {
      summary.withDisabledJoints += 1;
    }
    const sc = r.lastSelfcheck;
    if (!sc) continue;
    summary.checked += 1;
    if (sc.status === 'unreachable') summary.unreachable += 1;
    else if (sc.status === 'fail') summary.fail += 1;
    else if (sc.status === 'warn') summary.warn += 1;
    else if (sc.status === 'ok') summary.healthy += 1;
  }
  return summary;
}

function list(dataRoot) {
  const data = readRaw(dataRoot);
  const robots = data.robots.slice().sort((a, b) => String(a.id).localeCompare(String(b.id), 'zh-CN', { numeric: true }));
  return { robots, summary: summarizeFleet(robots) };
}

function get(dataRoot, id) {
  const data = readRaw(dataRoot);
  return data.robots.find((r) => r.id === id) || null;
}

function findByHost(dataRoot, host) {
  const data = readRaw(dataRoot);
  return data.robots.find((r) => r.host === host) || null;
}

function upsert(dataRoot, input) {
  const entry = validateRobotEntry(input);
  const data = readRaw(dataRoot);
  const idx = data.robots.findIndex((r) => r.id === entry.id);
  const existing = idx >= 0 ? data.robots[idx] : {};
  const merged = {
    ...existing,
    ...entry,
    lastSelfcheck: existing.lastSelfcheck || null,
    lastMotion: existing.lastMotion || null,
    updatedAt: new Date().toISOString()
  };
  if (idx >= 0) data.robots[idx] = merged;
  else data.robots.push(merged);
  writeRaw(dataRoot, data);
  return merged;
}

function remove(dataRoot, id) {
  const key = String(id || '').trim();
  const data = readRaw(dataRoot);
  const before = data.robots.length;
  data.robots = data.robots.filter((r) => r.id !== key);
  if (data.robots.length === before) return false;
  writeRaw(dataRoot, data);
  return true;
}

function updateSelfcheck(dataRoot, id, result) {
  const data = readRaw(dataRoot);
  const robot = data.robots.find((r) => r.id === id);
  if (!robot) return null;
  robot.lastSelfcheck = {
    at: new Date().toISOString(),
    status: result.status || 'unknown',
    hostname: result.hostname || null,
    robotModel: result.robotModel || null,
    summary: result.summary || null,
    reportPath: result.reportPath || null,
    error: result.error || null
  };
  if (result.robotModel && !robot.model) robot.model = result.robotModel;
  robot.updatedAt = new Date().toISOString();
  writeRaw(dataRoot, data);
  return robot;
}

function updateMotion(dataRoot, id, motionSummary) {
  const data = readRaw(dataRoot);
  const robot = data.robots.find((r) => r.id === id);
  if (!robot) return null;
  robot.lastMotion = {
    at: new Date().toISOString(),
    ...motionSummary
  };
  robot.updatedAt = new Date().toISOString();
  writeRaw(dataRoot, data);
  return robot;
}

function escMd(v) {
  return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function escCsv(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportLedgerMarkdown(dataRoot) {
  const { robots, summary } = list(dataRoot);
  const lines = [
    '# Roban 实验室机器人验收总览台账',
    '',
    `- 导出时间：${new Date().toISOString()}`,
    `- 登记总台数：${summary.total}（已检 ${summary.checked} / 正常 ${summary.healthy} / 警告 ${summary.warn} / 异常 ${summary.fail} / 不可达 ${summary.unreachable} / 含坏损关节 ${summary.withDisabledJoints}）`,
    '',
    '| 编号 | 名称 | IP | 主机名 | 机型 | 自检结论 | OK/WARN/FAIL/UNK | 已知坏损/屏蔽关节 | 运动覆盖 | 运动结论 | 综合验收报告 | 备注 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|'
  ];
  for (const r of robots) {
    const sc = r.lastSelfcheck;
    const lm = r.lastMotion;
    const sumStr = sc && sc.summary
      ? `${sc.summary.ok || 0}/${sc.summary.warn || 0}/${sc.summary.fail || 0}/${sc.summary.unknown || 0}`
      : '—';
    const disabledStr = (r.disabledJointIds && r.disabledJointIds.length)
      ? r.disabledJointIds.map((j) => `J${j}`).join(',')
      : '无';
    const coverageStr = lm && Number.isFinite(lm.healthyCount)
      ? `${lm.passedCount ?? 0}/${lm.healthyCount}（已测 ${lm.testedCount ?? 0}）`
      : '—';
    const motionStr = lm ? (lm.verdictLabel || lm.verdict || '已测') : '待测';
    const reportRef = (lm && lm.reportPath) || (sc && sc.reportPath) || '—';
    lines.push(
      `| ${escMd(r.id)} | ${escMd(r.name)} | ${escMd(r.host)} | ${escMd(sc && sc.hostname || '—')} | ` +
      `${escMd(r.model || (sc && sc.robotModel) || '—')} | ${escMd(sc ? sc.status : '未检')} | ${sumStr} | ` +
      `${escMd(disabledStr)} | ${escMd(coverageStr)} | ${escMd(motionStr)} | ${escMd(reportRef)} | ${escMd(r.notes || '')} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function exportLedgerCsv(dataRoot) {
  const { robots } = list(dataRoot);
  const header = [
    'id', 'name', 'host', 'hostname', 'model', 'selfcheck_status',
    'ok', 'warn', 'fail', 'unknown', 'disabled_joints',
    'motion_verdict', 'motion_healthy_count', 'motion_tested_count', 'motion_passed_count', 'motion_abnormal_joints',
    'report_path', 'acceptance_report_path', 'notes', 'checked_at'
  ];
  const rows = [header.join(',')];
  for (const r of robots) {
    const sc = r.lastSelfcheck || {};
    const lm = r.lastMotion || {};
    const s = sc.summary || {};
    rows.push([
      r.id,
      r.name,
      r.host,
      sc.hostname || '',
      r.model || sc.robotModel || '',
      sc.status || 'unchecked',
      s.ok ?? '',
      s.warn ?? '',
      s.fail ?? '',
      s.unknown ?? '',
      (r.disabledJointIds || []).join(';'),
      lm.verdict || '',
      lm.healthyCount ?? '',
      lm.testedCount ?? '',
      lm.passedCount ?? '',
      (lm.abnormalJointIds || []).join(';'),
      sc.reportPath || '',
      lm.reportPath || '',
      r.notes || '',
      sc.at || ''
    ].map(escCsv).join(','));
  }
  return '\uFEFF' + rows.join('\n') + '\n';
}

module.exports = {
  list,
  get,
  findByHost,
  upsert,
  remove,
  updateSelfcheck,
  updateMotion,
  validateRobotEntry,
  exportLedgerMarkdown,
  exportLedgerCsv
};
