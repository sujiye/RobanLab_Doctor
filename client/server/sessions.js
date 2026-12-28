'use strict';

const crypto = require('crypto');
const fs = require('fs');
const sshRun = require('../../skills/ssh-run.js');
const { SESSION_TTL_MS } = require('./config.js');
const { sessions, activeRunForSession } = require('./runtime.js');
const { nowIso } = require('./paths.js');

function pruneSessions() {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, session] of sessions) {
    if (session.lastActiveAt < cutoff) {
      if (session.robot) session.robot._password = null;
      sessions.delete(id);
    }
  }
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) throw Object.assign(new Error('会话不存在或已过期'), { statusCode: 404 });
  if (Date.now() - session.lastActiveAt > SESSION_TTL_MS) {
    if (session.robot) session.robot._password = null;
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
    robot: null,
    lastPlan: null,
    motionPlans: new Map(),
    invalidMotionPlans: new Set(),
    motionExecutions: new Map(),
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
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    robot: session.robot
      ? {
          id: session.robot.id || null,
          host: session.robot.host,
          user: session.robot.user,
          port: session.robot.port,
          proxy: session.robot.proxy || null,
          connectedAt: session.robot.connectedAt,
          authMode: session.robot._password ? 'password_memory' : 'key',
          sshOk: session.robot.sshOk === true ? true : session.robot.sshOk === false ? false : null,
          sshCheckedAt: session.robot.sshCheckedAt || null,
          sshLatencyMs: session.robot.sshLatencyMs ?? null
        }
      : null,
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

module.exports = { getSession, validateRobot, publicSession, createSession, verifyRobotConnection };
