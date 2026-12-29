'use strict';

const fs = require('fs');
const sshRun = require('../../../skills/ssh-run.js');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const {
  getSession, publicSession, createSession, validateRobot, verifyRobotConnectionWithDefaults
} = require('../sessions.js');
const { sendJson, readJson } = require('../http/json.js');
const { activity, activeRunForSession, activeRunsByKey } = require('../runtime.js');
const { CONNECT_CHECK, DATA_ROOT, MAX_SESSION_ROBOTS } = require('../config.js');
const { clearRemoteCodePlans } = require('../code/plans.js');
const {
  syncSessionRobots, assignRobotAlias, clearSessionSecrets, listSessionRobots
} = require('../robots.js');
const { reservedRunForHosts } = require('../locks.js');

async function handleConnections(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/session') {
    const session = getSession(url.searchParams.get('id'));
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sessions') {
    const body = await readJson(req);
    const session = createSession(body.title);
    sendJson(res, 201, { ok: true, session: publicSession(session) });
    return true;
  }

  // 仅用于客户端校验内存会话是否仍有效（服务端重启/空闲过期后返回 404）。
  if (req.method === 'GET' && pathname.startsWith('/api/sessions/')) {
    const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
    const session = getSession(id);
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/connect') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    // 只有严格 append === true 才是多机追加模式；单机器人客户端不传该字段，保持替换语义。
    const append = body.append === true;
    if (reservedRunForHosts(session.robots.map((r) => r && r.host))) {
      throw Object.assign(new Error('有机器人对比任务正在运行，不能切换连接地址'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (activity.motionBusy || activeRunForSession(session)) {
      throw Object.assign(new Error('有机器人任务或运动测试正在运行，不能切换连接地址'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (session.connecting) {
      throw Object.assign(new Error('正在验证 SSH 连接，请稍候'), {
        statusCode: 409,
        code: 'CONNECT_IN_PROGRESS'
      });
    }
    const robot = validateRobot(body);
    if (append && !session.robots.some((r) => r && r.host === robot.host) &&
        session.robots.length >= MAX_SESSION_ROBOTS) {
      robot._password = null;
      throw Object.assign(new Error('当前会话最多连接 8 台机器人'), {
        statusCode: 400,
        code: 'TOO_MANY_ROBOTS'
      });
    }
    if (activeRunsByKey.has(`host:${robot.host}`)) {
      robot._password = null;
      throw Object.assign(new Error('目标机器人正在执行任务，请等待结束后再连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    session.connecting = true;
    let committed = false;
    try {
      if (CONNECT_CHECK) {
        if (body.installKey === true && robot._password) {
          const bootCtx = {
            fs,
            log: () => {},
            remote: { host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy }
          };
          await sshRun.bootstrapKey(bootCtx, { password: robot._password, resetHostKey: body.resetHostKey === true });
          // 公钥安装并验证成功后，立刻丢弃内存中的临时密码
          robot._password = null;
        }
        const checked = await verifyRobotConnectionWithDefaults(robot);
        robot.sshOk = true;
        robot.sshCheckedAt = checked.checkedAt;
        robot.sshLatencyMs = checked.sshLatencyMs;
      } else {
        // 仅供集成测试/离线演示：地址登记但未验证，界面会显示“SSH 待验证”。
        robot.sshOk = null;
        robot.sshCheckedAt = null;
        robot.sshLatencyMs = null;
      }
      if (activity.motionBusy || reservedRunForHosts((session.robots || []).map((r) => r && r.host)) ||
          activeRunForSession(session) || activeRunsByKey.has(`host:${robot.host}`)) {
        throw Object.assign(new Error('连接验证期间有机器人任务启动，请稍后重试'), {
          statusCode: 409,
          code: 'RUN_IN_PROGRESS'
        });
      }
      if (!robot.id) {
        const known = fleetRegistry.findByHost(DATA_ROOT, robot.host);
        if (known) robot.id = known.id;
      }
      if (append) {
        const existingIdx = session.robots.findIndex((r) => r && r.host === robot.host);
        if (existingIdx >= 0) {
          const old = session.robots[existingIdx];
          robot.alias = old.alias || 'robot-1';
          robot.id = robot.id || old.id || null;
          old._password = null;
          session.robots[existingIdx] = robot;
          // 只清理该 host 的修复计划与代码计划，不影响其它机器人。
          session.lastPlans.delete(robot.host);
          clearRemoteCodePlans(session, robot.host);
        } else {
          robot.alias = assignRobotAlias(session, robot);
          session.robots.push(robot);
        }
      } else {
        for (const old of session.robots) {
          if (old) old._password = null;
        }
        if (session.robot && !session.robots.includes(session.robot)) session.robot._password = null;
        robot.alias = 'robot-1';
        session.robots = [robot];
        session.lastPlans.clear();
        clearRemoteCodePlans(session);
      }
      session.connectSeq = (session.connectSeq || 0) + 1;
      robot.connectSeq = session.connectSeq;
      committed = true;
      syncSessionRobots(session);
      // 任何连接变更都保守作废进行中的运动计划（旧行为）。
      for (const id of session.motionPlans.keys()) {
        session.invalidMotionPlans.add(id);
        if (session.invalidMotionPlans.size > 100) {
          session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
        }
      }
      session.motionPlans.clear();
      if (!append) {
        session.faultDrafts.clear();
        session.activeFaultConfirmation = null;
      } else {
        // 追加/替换某台机器人时，只清理该机器人对应的故障草稿与活动确认。
        for (const [draftId, draft] of session.faultDrafts) {
          if (draft && draft.host === robot.host) session.faultDrafts.delete(draftId);
        }
        const conf = session.activeFaultConfirmation;
        if (conf && conf.host === robot.host) session.activeFaultConfirmation = null;
      }
      sendJson(res, 200, { ok: true, session: publicSession(session) });
    } finally {
      if (!committed) robot._password = null;
      session.connecting = false;
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/disconnect') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    const selector = (typeof body.host === 'string' && body.host.trim())
      || (typeof body.alias === 'string' && body.alias.trim())
      || '';
    const reservedHosts = selector
      ? session.robots.filter((r) => r && (r.host === String(selector).trim() || r.alias === String(selector).trim())).map((r) => r.host)
      : session.robots.map((r) => r && r.host);
    if (reservedRunForHosts(reservedHosts)) {
      throw Object.assign(new Error('有机器人对比任务正在运行，请等待结束后再断开连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (activity.motionBusy || activeRunForSession(session)) {
      throw Object.assign(new Error('有机器人任务或运动测试正在运行，请先取消或等待结束后再断开连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    session.connectSeq = (session.connectSeq || 0) + 1;
    if (selector) {
      const key = String(selector).trim();
      const idx = session.robots.findIndex((r) => r && (r.host === key || r.alias === key));
      if (idx < 0) {
        throw Object.assign(new Error('未找到要断开的机器人：' + key), {
          statusCode: 404,
          code: 'ROBOT_NOT_FOUND'
        });
      }
      const removed = session.robots[idx];
      removed._password = null;
      session.robots.splice(idx, 1);
      session.lastPlans.delete(removed.host);
      clearRemoteCodePlans(session, removed.host);
      syncSessionRobots(session);
    } else {
      clearSessionSecrets(session);
      session.robots = [];
      session.lastPlans.clear();
      session.lastPlan = null;
      clearRemoteCodePlans(session);
      syncSessionRobots(session);
    }
    for (const id of session.motionPlans.keys()) {
      session.invalidMotionPlans.add(id);
      if (session.invalidMotionPlans.size > 100) {
        session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
      }
    }
    session.motionPlans.clear();
    if (selector) {
      const remainingHosts = new Set(session.robots.map((r) => r && r.host).filter(Boolean));
      for (const [draftId, draft] of session.faultDrafts) {
        if (!draft || !draft.host || !remainingHosts.has(draft.host)) session.faultDrafts.delete(draftId);
      }
      const conf = session.activeFaultConfirmation;
      if (conf && !remainingHosts.has(conf.host)) session.activeFaultConfirmation = null;
    } else {
      session.faultDrafts.clear();
      session.activeFaultConfirmation = null;
    }
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }
}

module.exports = { handleConnections };
