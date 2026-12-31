'use strict';
/**
 * fleet-registry —— 实验室多机设备台账（支持约 20 台机器人编号 ↔ IP ↔ 故障关节管理与总览导出）。
 *
 * 存储位置：<DATA_ROOT>/fleet/robots.json（默认被 .gitignore 忽略，不提交到公共代码仓库）。
 * 严格不保存任何 SSH 密码或 API 密钥。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function fleetFile(dataRoot) {
  return path.join(path.resolve(dataRoot), 'fleet', 'robots.json');
}

function readRaw(dataRoot) {
  const file = fleetFile(dataRoot);
  if (!fs.existsSync(file)) return { version: 1, robots: [] };
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) {
    throw Object.assign(new Error('台账文件 robots.json 为空或被截断，已拒绝覆盖'), {
      statusCode: 500,
      code: 'FLEET_REGISTRY_CORRUPTED'
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw Object.assign(new Error(`台账文件 robots.json 已损坏，无法解析：${err.message}`), {
      statusCode: 500,
      code: 'FLEET_REGISTRY_CORRUPTED'
    });
  }
  if (!parsed || !Array.isArray(parsed.robots)) {
    throw Object.assign(new Error('台账文件 robots.json 结构不合法（缺少 robots 数组）'), {
      statusCode: 500,
      code: 'FLEET_REGISTRY_CORRUPTED'
    });
  }
  return parsed;
}

function writeRaw(dataRoot, data) {
  const file = fleetFile(dataRoot);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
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

function normalizeModel(value) {
  const s = String(value || '').trim().slice(0, 40);
  if (!s || /^(unknown|none|null|n\/a|-|—)$/i.test(s)) return '';
  return s;
}

function validateRobotEntry(input = {}, { existing = null } = {}) {
  const id = String(input.id || '').trim();
  if (!id || id.length > 40 || !/^[A-Za-z0-9._\u4e00-\u9fa5-]+$/.test(id)) {
    throw Object.assign(new Error('机器人编号（id）不合法，支持字母/数字/中文/-/_/.，长度 1–40'), { statusCode: 400, code: 'INVALID_ROBOT_ID' });
  }
  const host = String(input.host || '').trim();
  if (!host || host.length > 253 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) {
    throw Object.assign(new Error('机器人 IP/主机名格式不合法'), { statusCode: 400, code: 'INVALID_HOST' });
  }
  const user = String(input.user !== undefined ? input.user : (existing?.user || 'lemon')).trim();
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(user)) {
    throw Object.assign(new Error('SSH 用户名不合法'), { statusCode: 400, code: 'INVALID_USER' });
  }
  const portProvided = input.port !== undefined && input.port !== null && input.port !== '';
  const port = portProvided ? Number(input.port) : (existing?.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('SSH 端口不合法'), { statusCode: 400, code: 'INVALID_PORT' });
  }
  const proxyRaw = input.proxy !== undefined ? input.proxy : existing?.proxy;
  const proxy = proxyRaw ? String(proxyRaw).trim() : null;
  if (proxy) {
    const m = /^([A-Za-z0-9][A-Za-z0-9.-]{0,252}):(\d{1,5})$/.exec(proxy);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) {
      throw Object.assign(new Error('代理格式必须是 host:port'), { statusCode: 400, code: 'INVALID_PROXY' });
    }
  }
  const disabledJointIds = input.disabledJointIds === undefined
    ? (existing && Array.isArray(existing.disabledJointIds) ? normalizeDisabledJoints(existing.disabledJointIds) : [])
    : normalizeDisabledJoints(input.disabledJointIds);
  const name = input.name !== undefined ? String(input.name || id).trim().slice(0, 80) : (existing?.name || id);
  const model = input.model !== undefined ? normalizeModel(input.model) : normalizeModel(existing?.model);
  const notes = input.notes !== undefined ? String(input.notes || '').trim().slice(0, 500) : (existing?.notes || '');
  const manualFaultNote = input.manualFaultNote !== undefined
    ? String(input.manualFaultNote || '').trim().slice(0, 500)
    : (existing && typeof existing.manualFaultNote === 'string' ? existing.manualFaultNote.trim().slice(0, 500) : '');
  const rawSource = input.source !== undefined ? String(input.source || '').trim() : (existing?.source || 'ledger');
  const source = rawSource === 'connected' ? 'connected' : 'ledger';
  return {
    id,
    name,
    host,
    user,
    port,
    proxy,
    model,
    disabledJointIds,
    notes,
    manualFaultNote,
    source
  };
}

function computeRobotStatus(r) {
  const sc = r && r.lastSelfcheck ? r.lastSelfcheck : null;
  const lm = r && r.lastMotion ? r.lastMotion : null;
  const disabled = Array.isArray(r && r.disabledJointIds) ? r.disabledJointIds : [];
  const faultNote = String((r && r.manualFaultNote) || '').trim();
  const scStale = Boolean(sc && sc.staleForCurrentHost === true);
  const scStatus = sc ? String(sc.status || '') : '';
  const scHasCriticalUnknown = Boolean(
    sc && !scStale && (
      scStatus === 'unknown' ||
      scStatus === 'incomplete' ||
      sc.criticalUnknown === true ||
      (Array.isArray(sc.criticalUnknownIds) && sc.criticalUnknownIds.length > 0)
    )
  );
  const lmVerdict = lm ? String(lm.verdict || '') : '';
  const hasMotionAbnormal = Boolean(
    lm && (lmVerdict === 'abnormal' || (Array.isArray(lm.abnormalJointIds) && lm.abnormalJointIds.length > 0))
  );
  const hasMotionRecheck = Boolean(
    lm && (lmVerdict === 'recheck' || (Array.isArray(lm.recheckJointIds) && lm.recheckJointIds.length > 0))
  );
  const scOk = Boolean(sc && !scStale && (scStatus === 'ok' || scStatus === 'pass') && !scHasCriticalUnknown);

  if (!scStale && scStatus === 'unreachable') {
    return { code: 'unreachable', label: '不可达', tone: 'fail', reason: 'SSH 或设备不可达' };
  }
  if ((!scStale && scStatus === 'fail') || disabled.length >= 22 || hasMotionAbnormal || faultNote.length > 0) {
    const reasons = [];
    if (!scStale && scStatus === 'fail') reasons.push('静态自检异常');
    if (disabled.length >= 22) reasons.push('全部 22 轴已隔离');
    if (hasMotionAbnormal) reasons.push('运动检测发现异常关节');
    if (faultNote.length > 0) reasons.push(faultNote);
    return { code: 'fail', label: '异常', tone: 'fail', reason: reasons.join('；') };
  }
  if (scStale) {
    return { code: 'warn', label: '已换址·待复检', tone: 'warn', reason: '设备地址已变更，需重新自检' };
  }
  if (hasMotionRecheck) {
    return { code: 'warn', label: '需复检', tone: 'warn', reason: '运动检测存在需复检关节' };
  }
  if (sc && (scStatus === 'warn' || scHasCriticalUnknown)) {
    return {
      code: 'warn',
      label: scStatus === 'warn' ? '注意' : '待复核',
      tone: 'warn',
      reason: scStatus === 'warn' ? '静态自检存在告警项' : '静态自检存在关键未知项'
    };
  }
  if (disabled.length > 0) {
    const healthyAllPassed = Boolean(
      scOk && lm && Number.isFinite(lm.healthyCount) && lm.healthyCount > 0 && lm.passedCount === lm.healthyCount
    );
    return {
      code: 'limited',
      label: healthyAllPassed ? '局部受限可用' : '局部受限',
      tone: 'orange',
      reason: `已隔离 ${disabled.map((j) => `J${j}`).join('、')}`
    };
  }
  if (scOk) {
    const allMotionPassed = Boolean(lm && lmVerdict === 'pass');
    return {
      code: 'ok',
      label: allMotionPassed ? '全部通过' : '自检通过',
      tone: 'ok',
      reason: allMotionPassed ? '静态自检与 22 轴运动均通过' : '静态自检通过，待完成运动检测'
    };
  }
  if (lm && lmVerdict === 'pass') {
    return { code: 'unchecked', label: '运动通过·待自检', tone: 'blue', reason: '运动已通过，待补静态自检' };
  }
  if (lm && (lm.testedCount || 0) > 0) {
    return { code: 'unchecked', label: '验机中', tone: 'blue', reason: lm.verdictLabel || '运动验机进行中' };
  }
  return { code: 'unchecked', label: '未体检', tone: 'muted', reason: '尚未执行体检' };
}

function summarizeFleet(robots) {
  const summary = {
    total: robots.length,
    checked: 0,
    healthy: 0,
    limited: 0,
    warn: 0,
    fail: 0,
    unreachable: 0,
    staleSelfcheck: 0,
    withDisabledJoints: 0,
    withManualFault: 0
  };
  for (const r of robots) {
    if (Array.isArray(r.disabledJointIds) && r.disabledJointIds.length > 0) {
      summary.withDisabledJoints += 1;
    }
    if (String(r.manualFaultNote || '').trim()) {
      summary.withManualFault += 1;
    }
    const sc = r.lastSelfcheck;
    const lm = r.lastMotion;
    const scStale = Boolean(sc && sc.staleForCurrentHost === true);
    const hasFreshCheck = Boolean((sc && !scStale) || (lm && ((lm.testedCount || 0) > 0 || (lm.passedCount || 0) > 0 || (lm.abnormalJointIds && lm.abnormalJointIds.length > 0) || (lm.recheckJointIds && lm.recheckJointIds.length > 0))));
    if (scStale) {
      summary.staleSelfcheck += 1;
    }
    const st = computeRobotStatus(r);
    if (st.code === 'unreachable') {
      if (hasFreshCheck) summary.checked += 1;
      summary.unreachable += 1;
    } else if (st.code === 'fail') {
      if (hasFreshCheck) summary.checked += 1;
      summary.fail += 1;
    } else if (st.code === 'warn') {
      if (hasFreshCheck) summary.checked += 1;
      summary.warn += 1;
    } else if (st.code === 'limited') {
      if (hasFreshCheck) summary.checked += 1;
      summary.limited += 1;
    } else if (st.code === 'ok') {
      summary.checked += 1;
      summary.healthy += 1;
    }
  }
  return summary;
}

function list(dataRoot) {
  const data = readRaw(dataRoot);
  const robots = data.robots
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id), 'zh-CN', { numeric: true }))
    .map((r) => ({
      ...r,
      model: normalizeModel(r.model) || normalizeModel(r.lastSelfcheck && r.lastSelfcheck.robotModel),
      manualFaultNote: typeof r.manualFaultNote === 'string' ? r.manualFaultNote : '',
      effectiveStatus: computeRobotStatus(r)
    }));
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

function upsert(dataRoot, input, options = {}) {
  const data = readRaw(dataRoot);
  const targetId = String((input && input.id) || '').trim();
  const idx = data.robots.findIndex((r) => r.id === targetId);
  const existing = idx >= 0 ? data.robots[idx] : null;
  const entry = validateRobotEntry(input, { existing });
  const conflict = data.robots.find((r) => r.id !== entry.id && r.host === entry.host);
  if (conflict) {
    throw Object.assign(
      new Error(`地址 ${entry.host} 已被机器人编号 ${conflict.id} 占用，不能重复登记同一地址`),
      { statusCode: 409, code: 'DUPLICATE_HOST' }
    );
  }
  const hostChanged = Boolean(existing && existing.host && existing.host !== entry.host);
  let lastSelfcheck = (existing && existing.lastSelfcheck) || null;
  if (hostChanged && lastSelfcheck) {
    lastSelfcheck = {
      ...lastSelfcheck,
      checkedHost: lastSelfcheck.checkedHost || existing.host,
      staleForCurrentHost: true
    };
  }
  const prevHistory = Array.isArray(existing && existing.hostHistory) ? existing.hostHistory.slice(-9) : [];
  const hostHistory = hostChanged
    ? [...prevHistory, { previousHost: existing.host, host: entry.host, changedAt: new Date().toISOString() }]
    : prevHistory;
  const allowIdentityWrite = options && options.allowIdentityWrite === true;
  const hostKeyFingerprint = allowIdentityWrite && input.hostKeyFingerprint !== undefined
    ? (input.hostKeyFingerprint ? String(input.hostKeyFingerprint).trim().slice(0, 128) : null)
    : (existing && existing.hostKeyFingerprint ? existing.hostKeyFingerprint : null);
  const lastVerifiedAt = allowIdentityWrite && input.lastVerifiedAt !== undefined
    ? (input.lastVerifiedAt || null)
    : (existing && existing.lastVerifiedAt ? existing.lastVerifiedAt : null);
  const merged = {
    ...(existing || {}),
    ...entry,
    hostKeyFingerprint,
    lastVerifiedAt,
    hostHistory,
    lastSelfcheck,
    lastMotion: (existing && existing.lastMotion) || null,
    updatedAt: new Date().toISOString()
  };
  if (idx >= 0) data.robots[idx] = merged;
  else data.robots.push(merged);
  writeRaw(dataRoot, data);
  return merged;
}

function recordVerification(dataRoot, id, info = {}) {
  const key = String(id || '').trim();
  if (!key) return null;
  const data = readRaw(dataRoot);
  const idx = data.robots.findIndex((r) => r.id === key);
  if (idx < 0) return null;
  const existing = data.robots[idx];
  const nextHost = info.host ? String(info.host).trim() : existing.host;
  const conflict = data.robots.find((r) => r.id !== key && r.host === nextHost);
  if (conflict) {
    throw Object.assign(
      new Error(`地址 ${nextHost} 已被机器人编号 ${conflict.id} 占用，不能自动变更台账地址`),
      { statusCode: 409, code: 'DUPLICATE_HOST', extra: { conflictRobotId: conflict.id, host: nextHost } }
    );
  }
  const hostChanged = Boolean(existing.host && existing.host !== nextHost);
  const now = info.verifiedAt || new Date().toISOString();
  let lastSelfcheck = existing.lastSelfcheck || null;
  if (hostChanged && lastSelfcheck) {
    lastSelfcheck = {
      ...lastSelfcheck,
      checkedHost: lastSelfcheck.checkedHost || existing.host,
      staleForCurrentHost: true
    };
  }
  const prevHistory = Array.isArray(existing.hostHistory) ? existing.hostHistory.slice(-9) : [];
  const hostHistory = hostChanged
    ? [...prevHistory, { previousHost: existing.host, host: nextHost, changedAt: now }]
    : prevHistory;
  const nextFp = info.hostKeyFingerprint
    ? String(info.hostKeyFingerprint).trim().slice(0, 128)
    : (existing.hostKeyFingerprint || null);
  const merged = {
    ...existing,
    host: nextHost,
    user: info.user ? String(info.user).trim() : existing.user,
    port: Number.isInteger(info.port) ? info.port : existing.port,
    proxy: info.proxy !== undefined ? (info.proxy || null) : existing.proxy,
    hostname: info.hostname || existing.hostname || null,
    hostKeyFingerprint: nextFp,
    lastVerifiedAt: now,
    hostHistory,
    lastSelfcheck,
    updatedAt: now
  };
  data.robots[idx] = merged;
  writeRaw(dataRoot, data);
  return { robot: merged, hostChanged, previousHost: hostChanged ? existing.host : null };
}

function nextAutoRobotId(robots) {
  const used = new Set((robots || []).map((r) => String((r && r.id) || '').toUpperCase()));
  for (let n = 1; n <= 999; n += 1) {
    const candidate = n < 10 ? `R0${n}` : `R${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `R${Date.now().toString().slice(-6)}`;
}

function rememberConnected(dataRoot, info = {}, options = {}) {
  const host = String(info.host || '').trim();
  if (!host) return null;
  const requestedId = String(info.id || '').trim();
  const createOnly = Boolean(options && options.createOnly === true);
  const nextFp = info.hostKeyFingerprint ? String(info.hostKeyFingerprint).trim().slice(0, 128) : null;
  const data = readRaw(dataRoot);
  if (requestedId) {
    const byId = data.robots.find((r) => r.id === requestedId);
    if (byId) {
      if (createOnly && byId.host !== host) {
        throw Object.assign(
          new Error(`编号 ${requestedId} 已被地址 ${byId.host} 占用，请刷新台账或核对设备身份后重试`),
          { statusCode: 409, code: 'DUPLICATE_ROBOT_ID', extra: { robotId: requestedId, host: byId.host } }
        );
      }
      if (createOnly && byId.hostKeyFingerprint && (!nextFp || byId.hostKeyFingerprint !== nextFp)) {
        throw Object.assign(
          new Error(`目标主机指纹与台账 ${requestedId} 记录不一致，请重新核对指纹`),
          { statusCode: 409, code: 'SSH_HOST_KEY_CHANGED', extra: { robotId: requestedId, host } }
        );
      }
      return recordVerification(dataRoot, byId.id, info);
    }
  }
  const byHost = data.robots.find((r) => r.host === host);
  if (byHost) {
    if (createOnly && byHost.hostKeyFingerprint && (!nextFp || byHost.hostKeyFingerprint !== nextFp)) {
      throw Object.assign(
        new Error(`目标主机指纹与台账 ${byHost.id} 记录不一致，请重新核对指纹`),
        { statusCode: 409, code: 'SSH_HOST_KEY_CHANGED', extra: { robotId: byHost.id, host } }
      );
    }
    return recordVerification(dataRoot, byHost.id, info);
  }
  const newId = requestedId || nextAutoRobotId(data.robots);
  const now = info.verifiedAt || new Date().toISOString();
  const entry = validateRobotEntry({
    id: newId,
    name: info.name || info.hostname || newId,
    host,
    user: info.user || 'lemon',
    port: info.port || 22,
    proxy: info.proxy || null,
    source: 'connected'
  });
  const created = {
    ...entry,
    hostname: info.hostname || null,
    hostKeyFingerprint: nextFp,
    lastVerifiedAt: now,
    hostHistory: [],
    lastSelfcheck: null,
    lastMotion: null,
    updatedAt: now
  };
  data.robots.push(created);
  writeRaw(dataRoot, data);
  return { robot: created, hostChanged: false, previousHost: null, created: true };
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
    checkedHost: robot.host,
    staleForCurrentHost: false,
    status: result.status || 'unknown',
    hostname: result.hostname || null,
    robotModel: result.robotModel || null,
    summary: result.summary || null,
    criticalUnknown: result.criticalUnknown === true,
    criticalUnknownIds: Array.isArray(result.criticalUnknownIds) ? [...result.criticalUnknownIds] : [],
    reportPath: result.reportPath || null,
    error: result.error || null
  };
  const detectedModel = normalizeModel(result.robotModel);
  if (detectedModel && !normalizeModel(robot.model)) {
    robot.model = detectedModel;
  } else if (robot.model && !normalizeModel(robot.model)) {
    robot.model = '';
  }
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
    `- 登记总台数：${summary.total}（已检 ${summary.checked} / 正常 ${summary.healthy} / 局部受限 ${summary.limited} / 注意 ${summary.warn} / 异常 ${summary.fail} / 不可达 ${summary.unreachable} / 含隔离关节 ${summary.withDisabledJoints} / 含报修故障 ${summary.withManualFault}）`,
    '',
    '| 编号 | 名称 | IP | 主机名 | 机型 | 综合状态 | 自检结论 | OK/WARN/FAIL/UNK | 已知坏损/屏蔽关节 | 运动覆盖 | 运动结论 | 整机故障说明 | 综合验收报告 | 备注 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'
  ];
  for (const r of robots) {
    const sc = r.lastSelfcheck;
    const lm = r.lastMotion;
    const st = r.effectiveStatus || computeRobotStatus(r);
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
    const scStatusLabel = !sc
      ? '未检'
      : (sc.staleForCurrentHost === true
        ? `待复检（原 ${sc.status || 'unknown'} @ ${sc.checkedHost || '旧地址'}）`
        : sc.status);
    lines.push(
      `| ${escMd(r.id)} | ${escMd(r.name)} | ${escMd(r.host)} | ${escMd(sc && sc.hostname || '—')} | ` +
      `${escMd(normalizeModel(r.model) || normalizeModel(sc && sc.robotModel) || '—')} | ${escMd(st.label)} | ${escMd(scStatusLabel)} | ${sumStr} | ` +
      `${escMd(disabledStr)} | ${escMd(coverageStr)} | ${escMd(motionStr)} | ${escMd(r.manualFaultNote || '无')} | ${escMd(reportRef)} | ${escMd(r.notes || '')} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function exportLedgerCsv(dataRoot) {
  const { robots } = list(dataRoot);
  const header = [
    'id', 'name', 'host', 'hostname', 'model', 'effective_status', 'selfcheck_status',
    'ok', 'warn', 'fail', 'unknown', 'disabled_joints',
    'motion_verdict', 'motion_healthy_count', 'motion_tested_count', 'motion_passed_count', 'motion_abnormal_joints',
    'manual_fault_note', 'report_path', 'acceptance_report_path', 'notes', 'checked_at'
  ];
  const rows = [header.join(',')];
  for (const r of robots) {
    const sc = r.lastSelfcheck || {};
    const lm = r.lastMotion || {};
    const s = sc.summary || {};
    const st = r.effectiveStatus || computeRobotStatus(r);
    rows.push([
      r.id,
      r.name,
      r.host,
      sc.hostname || '',
      normalizeModel(r.model) || normalizeModel(sc.robotModel) || '',
      st.code,
      sc.staleForCurrentHost === true ? 'stale_recheck_required' : (sc.status || 'unchecked'),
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
      r.manualFaultNote || '',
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
  recordVerification,
  rememberConnected,
  remove,
  updateSelfcheck,
  updateMotion,
  normalizeModel,
  computeRobotStatus,
  validateRobotEntry,
  exportLedgerMarkdown,
  exportLedgerCsv
};
