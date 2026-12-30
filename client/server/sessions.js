'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sshRun = require('../../skills/ssh-run.js');
const { SESSION_TTL_MS, DATA_ROOT, REPO } = require('./config.js');
const { sessions, activeRunForSession } = require('./runtime.js');
const { nowIso } = require('./paths.js');
const { publicRobot, clearSessionSecrets } = require('./robots.js');

function readDotenvValue(keys) {
  if (process.env.ROBAN_SKIP_DOTENV === '1') return '';
  const dirs = [DATA_ROOT, REPO];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir) continue;
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    for (const name of ['.env.local', '.env']) {
      const file = path.join(resolved, name);
      if (!fs.existsSync(file)) continue;
      let raw = '';
      try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
      const map = new Map();
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const idx = trimmed.indexOf('=');
        if (idx <= 0) continue;
        const k = trimmed.slice(0, idx).trim().replace(/^export\s+/, '');
        let v = trimmed.slice(idx + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        map.set(k, v);
      }
      for (const key of keys) {
        if (map.has(key)) return String(map.get(key) || '');
      }
    }
  }
  return '';
}

function parsePasswordCandidates(raw) {
  const text = String(raw || '').trim();
  if (!text || /^(off|none|false|0)$/i.test(text)) return [];
  const out = [];
  const seen = new Set();
  for (const part of text.split(/[\r\n,]+/)) {
    const p = part.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p.slice(0, 256));
  }
  return out;
}

/**
 * 读取实验室本机配置的临时默认口令（仅存内存，源码不内嵌明文密码）：
 * 优先 ROBAN_DEFAULT_SSH_PASSWORDS（支持逗号分隔；设为 off/none/0 可显式关闭），
 * 其次 ROBAN_SSH_PASSWORD，再次从 gitignored 的本地 .env / .env.local 读取。
 */
function getDefaultSshPasswords() {
  if (Object.prototype.hasOwnProperty.call(process.env, 'ROBAN_DEFAULT_SSH_PASSWORDS')) {
    return parsePasswordCandidates(process.env.ROBAN_DEFAULT_SSH_PASSWORDS);
  }
  if (Object.prototype.hasOwnProperty.call(process.env, 'ROBAN_SSH_PASSWORD')) {
    return parsePasswordCandidates(process.env.ROBAN_SSH_PASSWORD);
  }
  const fromFile = readDotenvValue(['ROBAN_DEFAULT_SSH_PASSWORDS', 'ROBAN_SSH_PASSWORD']);
  return parsePasswordCandidates(fromFile);
}

const DEFAULT_SSH_PASSWORDS = Object.freeze([]);

function pruneSessions() {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, session] of sessions) {
    if (session.lastActiveAt < cutoff) {
      clearSessionSecrets(session);
      sessions.delete(id);
    }
  }
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) throw Object.assign(new Error('会话不存在或已过期'), { statusCode: 404 });
  if (Date.now() - session.lastActiveAt > SESSION_TTL_MS) {
    clearSessionSecrets(session);
    sessions.delete(id);
    throw Object.assign(new Error('会话不存在或已过期'), { statusCode: 404 });
  }
  session.lastActiveAt = Date.now();
  return session;
}

function createSession(title) {
  pruneSessions();
  const id = crypto.randomUUID();
  const session = {
    id,
    title: String(title || '新的诊断会话').slice(0, 80),
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    connectSeq: 0,
    robot: null,
    robots: [],
    lastPlan: null,
    lastPlans: new Map(),
    motionPlans: new Map(),
    invalidMotionPlans: new Set(),
    motionExecutions: new Map(),
    faultDrafts: new Map(),
    activeFaultConfirmation: null,
    codePlans: new Map(),
    expiredCodePlans: new Set(),
    robotChangedCodePlans: new Set(),
    codeBackups: [],
    runIds: []
  };
  sessions.set(id, session);
  return session;
}

function publicSession(session) {
  const active = activeRunForSession(session);
  const robots = Array.isArray(session.robots) ? session.robots : [];
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    robot: publicRobot(robots[0]) || null,
    robots: robots.map(publicRobot),
    lastPlanAt: session.lastPlan ? session.lastPlan.at : null,
    activeRunId: active && active.sessionId === session.id ? active.id : null
  };
}

/**
 * 连接确认即做一次只读 SSH 检查（hostname）。它不改变机器人状态，
 * 也不使用历史地址；失败时不会把地址登记为已连接。
 */
async function verifyRobotConnection(robot) {
  const startedAt = Date.now();
  const ctx = {
    fs,
    log: () => {},
    remote: {
      host: robot.host,
      user: robot.user,
      port: robot.port,
      proxy: robot.proxy,
      password: robot._password || undefined,
      forcePassword: robot._forcePassword === true,
      keyOnly: robot._keyOnly === true,
      strictHostKey: robot._strictHostKey === true,
      ...(robot._knownHostsFile ? { knownHostsFile: robot._knownHostsFile } : {})
    }
  };
  let result;
  try {
    result = await sshRun.run(ctx, { command: 'hostname', timeoutMs: 15000 });
  } catch (error) {
    throw Object.assign(new Error(`SSH 连接失败：${error.message}`), {
      statusCode: 502,
      code: 'SSH_CONNECT_FAILED',
      expected: true,
      extra: { sshExitCode: null, stderrTail: [] }
    });
  }
  const stderr = String(result.stderr || '').trim();
  if (result.code !== 0) {
    if (sshRun.isHostKeyChangedError(stderr)) {
      const port = robot.port || 22;
      const oldFingerprints = sshRun.getKnownHostFingerprints(robot.host, port);
      const newFingerprints = robot.proxy ? [] : sshRun.scanRemoteHostFingerprints(robot.host, port);
      throw Object.assign(
        new Error('主机密钥已变化（可能是动态 IP 更换或系统重装），请核对指纹确认后再刷新主机密钥'),
        {
          statusCode: 409,
          code: 'SSH_HOST_KEY_CHANGED',
          expected: true,
          extra: {
            robotId: robot.id || null,
            host: robot.host,
            port,
            oldFingerprints: stripPublicKeyLine(oldFingerprints),
            newFingerprints: stripPublicKeyLine(newFingerprints),
            sshExitCode: result.code,
            stderrTail: stderr.split(/\r?\n/).filter(Boolean).slice(-5)
          }
        }
      );
    }
    const hint = sshRun.failureHint(stderr);
    const authFailed = /permission denied|认证失败|no supported authentication|authentication fail|too many authentication failures|publickey/i.test(stderr);
    throw Object.assign(
      new Error(`SSH 连接失败${hint ? `：${hint}` : ''}`),
      {
        statusCode: 502,
        code: 'SSH_CONNECT_FAILED',
        expected: true,
        extra: {
          authFailed,
          sshExitCode: result.code,
          stderrTail: stderr.split(/\r?\n/).filter(Boolean).slice(-5)
        }
      }
    );
  }
  const hostname = String(result.stdout || '').trim().split(/\r?\n/)[0] || null;
  let hostKeyFingerprint = robot._pinnedFingerprint || null;
  if (!hostKeyFingerprint) {
    const knownFps = sshRun.getKnownHostFingerprints(robot.host, robot.port || 22);
    hostKeyFingerprint = knownFps[0] ? knownFps[0].fingerprint : null;
  }
  return {
    sshLatencyMs: Date.now() - startedAt,
    checkedAt: nowIso(),
    hostname,
    hostKeyFingerprint,
    authMode: robot._password ? 'password_memory' : 'key'
  };
}


function stripPublicKeyLine(items) {
  return (items || []).map((item) => {
    if (!item || typeof item !== 'object') return item;
    const { publicKeyLine: _p, ...rest } = item;
    return rest;
  });
}

/**
 * 共享的台账主机身份前置校验（/api/connect 与 /api/ssh/bootstrap 共用）：
 * 若台账已登记该设备的主机密钥指纹且本次未显式确认刷新（resetHostKey !== true），
 * 在发起任何密码认证或公钥写入前必须核实远端指纹与台账一致；无法获取指纹或指纹不符均阻断。
 */
function assertFleetHostIdentity(robot, targetFleet, { resetHostKey = false } = {}) {
  if (!targetFleet || !targetFleet.hostKeyFingerprint || resetHostKey === true) return { strictHostKey: false };
  const port = robot.port || 22;
  // 代理模式下 ssh-keyscan 无法直穿 SOCKS5，优先使用本地 known_hosts 记录；直连模式优先扫描远端。
  const preKnown = sshRun.getKnownHostFingerprints(robot.host, port);
  const preScanned = robot.proxy ? [] : sshRun.scanRemoteHostFingerprints(robot.host, port);
  const observed = preScanned.length ? preScanned : preKnown;
  if (!observed.length) {
    throw Object.assign(
      new Error(`无法核实目标主机（${robot.host}）的 SSH 指纹，台账 ${targetFleet.id} 已记录主机指纹，已中止口令认证与写入`),
      {
        statusCode: 409,
        code: 'SSH_HOST_KEY_UNVERIFIED',
        expected: true,
        extra: {
          robotId: targetFleet.id,
          host: robot.host,
          port,
          oldFingerprints: [{ fingerprint: targetFleet.hostKeyFingerprint, keyType: 'recorded' }],
          newFingerprints: []
        }
      }
    );
  }
  const matched = observed.find((item) => item.fingerprint === targetFleet.hostKeyFingerprint);
  if (!matched) {
    throw Object.assign(
      new Error(`目标主机当前指纹与台账 ${targetFleet.id} 记录不一致，已中止认证与写入，请核对指纹后再确认刷新`),
      {
        statusCode: 409,
        code: 'SSH_HOST_KEY_CHANGED',
        expected: true,
        extra: {
          robotId: targetFleet.id,
          host: robot.host,
          port,
          oldFingerprints: [{ fingerprint: targetFleet.hostKeyFingerprint, keyType: 'recorded' }],
          newFingerprints: stripPublicKeyLine(observed)
        }
      }
    );
  }
  // 将核对一致的唯一公钥写入临时独立信任文件，实际 SSH 认证强制 StrictHostKeyChecking=yes 且仅信任该密钥。
  const exactLine = matched.publicKeyLine ||
    sshRun.findKnownHostLineByFingerprint(robot.host, port, targetFleet.hostKeyFingerprint);
  if (!exactLine) {
    throw Object.assign(
      new Error(`无法提取目标主机（${robot.host}）与台账 ${targetFleet.id} 指纹匹配的唯一公钥行，已中止认证`),
      {
        statusCode: 409,
        code: 'SSH_HOST_KEY_UNVERIFIED',
        expected: true,
        extra: {
          robotId: targetFleet.id,
          host: robot.host,
          port,
          oldFingerprints: [{ fingerprint: targetFleet.hostKeyFingerprint, keyType: 'recorded' }],
          newFingerprints: stripPublicKeyLine(observed)
        }
      }
    );
  }
  if (matched.publicKeyLine && !preKnown.some((k) => k.fingerprint === targetFleet.hostKeyFingerprint)) {
    sshRun.pinKnownHostLine(robot.host, port, matched.publicKeyLine);
  }
  const pinnedFile = sshRun.createPinnedKnownHostsFile(robot.host, port, exactLine);
  robot._knownHostsFile = pinnedFile.file;
  robot._strictHostKey = true;
  robot._pinnedFingerprint = matched.fingerprint;
  return { strictHostKey: true, verifiedFingerprint: matched.fingerprint, pinnedFile };
}

function invalidateStaleRobotAcrossSessions(excludeSessionId, robotId, staleHost, clearRemoteCodePlansFn) {
  if (!staleHost) return;
  for (const [sid, other] of sessions) {
    if (!other || sid === excludeSessionId) continue;
    const list = Array.isArray(other.robots) ? other.robots : [];
    const matched = list.filter((r) => r && r.host === staleHost && (!robotId || !r.id || r.id === robotId));
    if (!matched.length) continue;
    for (const old of matched) old._password = null;
    other.robots = list.filter((r) => !matched.includes(r));
    if (other.lastPlans instanceof Map) other.lastPlans.delete(staleHost);
    if (typeof clearRemoteCodePlansFn === 'function') clearRemoteCodePlansFn(other, staleHost);
    other.connectSeq = (other.connectSeq || 0) + 1;
    const { syncSessionRobots } = require('./robots.js');
    syncSessionRobots(other);
    for (const planId of other.motionPlans.keys()) {
      other.invalidMotionPlans.add(planId);
      if (other.invalidMotionPlans.size > 100) {
        other.invalidMotionPlans.delete(other.invalidMotionPlans.values().next().value);
      }
    }
    other.motionPlans.clear();
    for (const [draftId, draft] of other.faultDrafts) {
      if (draft && (draft.host === staleHost || (robotId && draft.robotId === robotId))) {
        other.faultDrafts.delete(draftId);
      }
    }
    const conf = other.activeFaultConfirmation;
    if (conf && (conf.host === staleHost || (robotId && conf.robotId === robotId))) {
      other.activeFaultConfirmation = null;
    }
  }
}

function isSshAuthFailure(error) {
  if (!error) return false;
  if (['SSH_HOST_KEY_CHANGED', 'SSH_HOST_KEY_MISMATCH', 'SSH_HOST_KEY_UNVERIFIED', 'EXPECTED_FINGERPRINT_REQUIRED'].includes(error.code)) {
    return false;
  }
  const extra = error.extra || {};
  const tail = Array.isArray(extra.stderrTail) ? extra.stderrTail.join('\n') : '';
  const text = `${error.message || ''}\n${tail}`;
  return /permission denied|认证失败|no supported authentication|authentication fail|too many authentication failures|publickey/i.test(text);
}

/**
 * 连接验证策略：
 * 1) 显式提供 password 时直接使用该密码；
 * 2) 未提供 password 时，先执行独立纯公钥验证（BatchMode=yes），成功直接返回 authMode='key'，绝不写入 _password；
 * 3) 纯公钥因认证失败被拒时，才按本机环境配置的候选口令顺序尝试（PubkeyAuthentication=no），网络/主机密钥冲突不重试。
 */
async function verifyRobotConnectionWithDefaults(robot) {
  if (robot._password) {
    return verifyRobotConnection(robot);
  }
  try {
    const keyChecked = await verifyRobotConnection({ ...robot, _password: null, _forcePassword: false });
    robot._password = null;
    return { ...keyChecked, authMode: 'key' };
  } catch (keyError) {
    if (!isSshAuthFailure(keyError)) throw keyError;
    const candidates = getDefaultSshPasswords();
    if (!candidates.length) throw keyError;
    let lastError = keyError;
    for (let i = 0; i < candidates.length; i += 1) {
      const password = candidates[i];
      try {
        const checked = await verifyRobotConnection({ ...robot, _password: password, _forcePassword: true });
        robot._password = password;
        return { ...checked, authMode: 'password_memory' };
      } catch (error) {
        lastError = error;
        if (!isSshAuthFailure(error)) break;
      }
    }
    if (lastError && isSshAuthFailure(lastError)) {
      lastError.message = `${lastError.message}（已自动尝试本机配置的默认密码）`;
    }
    throw lastError;
  }
}

function validateRobot(body) {
  const host = String(body.host || '').trim();
  if (!host) throw Object.assign(new Error('请填写机器人 IP'), { statusCode: 400 });
  if (host.length > 253) throw Object.assign(new Error('IP/主机名过长'), { statusCode: 400 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) {
    throw Object.assign(new Error('IP/主机名格式不合法'), { statusCode: 400 });
  }
  const user = String(body.user || process.env.ROBAN_USER || 'lemon').trim();
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(user)) {
    throw Object.assign(new Error('SSH 用户名不合法'), { statusCode: 400 });
  }
  const portProvided = body.port !== undefined && body.port !== null && body.port !== '';
  const port = portProvided ? Number(body.port) : 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('SSH 端口不合法'), { statusCode: 400 });
  }
  const proxy = body.proxy ? String(body.proxy).trim() : '';
  if (proxy) {
    // 只接受 SOCKS5 host:port，避免把任意 ProxyCommand 注入 ssh 参数。
    const match = /^([A-Za-z0-9][A-Za-z0-9.-]{0,252}):(\d{1,5})$/.exec(proxy);
    const proxyPort = match ? Number(match[2]) : 0;
    if (!match || proxyPort < 1 || proxyPort > 65535) {
      throw Object.assign(new Error('代理格式必须是 host:port（例如 127.0.0.1:1080）'), { statusCode: 400 });
    }
  }
  const password = body.password !== undefined && body.password !== null && String(body.password) !== ''
    ? String(body.password).slice(0, 256)
    : null;
  const robotId = body.robotId ? String(body.robotId).trim().slice(0, 40) : null;
  return { id: robotId, host, user, port, proxy: proxy || null, _password: password, connectedAt: Date.now() };
}

module.exports = {
  getSession, validateRobot, publicSession, createSession, verifyRobotConnection,
  verifyRobotConnectionWithDefaults, assertFleetHostIdentity, invalidateStaleRobotAcrossSessions,
  isSshAuthFailure, getDefaultSshPasswords, DEFAULT_SSH_PASSWORDS
};
