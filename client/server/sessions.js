'use strict';

const crypto = require('crypto');
const fs = require('fs');
const sshRun = require('../../skills/ssh-run.js');
const { SESSION_TTL_MS } = require('./config.js');
const { sessions, activeRunForSession } = require('./runtime.js');
const { nowIso } = require('./paths.js');
const { publicRobot, clearSessionSecrets } = require('./robots.js');

// 实验室新机器人通常尚未部署免密公钥：连接时默认以 lemon 账户自动尝试这些口令（先 softdev，再 123456）。
// 口令只保存在本次会话服务进程内存，不写入磁盘、日志、报告，响应中只返回 authMode。
const DEFAULT_SSH_PASSWORDS = Object.freeze(['softdev', '123456']);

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
      password: robot._password || undefined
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
    const hint = sshRun.failureHint(stderr);
    throw Object.assign(
      new Error(`SSH 连接失败${hint ? `：${hint}` : ''}`),
      {
        statusCode: 502,
        code: 'SSH_CONNECT_FAILED',
        expected: true,
        extra: {
          sshExitCode: result.code,
          stderrTail: stderr.split(/\r?\n/).filter(Boolean).slice(-5)
        }
      }
    );
  }
  return { sshLatencyMs: Date.now() - startedAt, checkedAt: nowIso() };
}


function isSshAuthFailure(error) {
  if (!error) return false;
  const extra = error.extra || {};
  const tail = Array.isArray(extra.stderrTail) ? extra.stderrTail.join('\n') : '';
  const text = `${error.message || ''}\n${tail}`;
  return /permission denied|认证失败|no supported authentication|authentication fail|too many authentication failures|publickey/i.test(text);
}

/**
 * 连接验证的默认口令策略：显式提供 password 时只用该密码；未提供时按 DEFAULT_SSH_PASSWORDS
 * 顺序自动尝试（ssh 仍优先公钥，公钥不可用时才走密码）。网络/端口/主机密钥类错误不换密码重试。
 */
async function verifyRobotConnectionWithDefaults(robot) {
  if (robot._password) {
    return verifyRobotConnection(robot);
  }
  const candidates = DEFAULT_SSH_PASSWORDS.length ? DEFAULT_SSH_PASSWORDS : [null];
  let lastError = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const password = candidates[i];
    try {
      const checked = await verifyRobotConnection({ ...robot, _password: password });
      robot._password = password;
      return checked;
    } catch (error) {
      lastError = error;
      if (i === candidates.length - 1 || !isSshAuthFailure(error)) break;
    }
  }
  if (lastError && candidates.length > 1 && candidates[candidates.length - 1] !== null && isSshAuthFailure(lastError)) {
    lastError.message = `${lastError.message}（已自动尝试默认密码）`;
  }
  throw lastError;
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
  verifyRobotConnectionWithDefaults, isSshAuthFailure, DEFAULT_SSH_PASSWORDS
};
