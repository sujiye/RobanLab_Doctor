'use strict';

const fs = require('fs');
const sshRun = require('../../../skills/ssh-run.js');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const { getSession, publicSession, createSession, validateRobot, verifyRobotConnection } = require('../sessions.js');
const { sendJson, readJson } = require('../http/json.js');
const { activity, activeRunForSession, activeRunsByKey } = require('../runtime.js');
const { CONNECT_CHECK, DATA_ROOT } = require('../config.js');
const { clearRemoteCodePlans } = require('../code/plans.js');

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
        const checked = await verifyRobotConnection(robot);
        robot.sshOk = true;
        robot.sshCheckedAt = checked.checkedAt;
        robot.sshLatencyMs = checked.sshLatencyMs;
      } else {
        // 仅供集成测试/离线演示：地址登记但未验证，界面会显示“SSH 待验证”。
        robot.sshOk = null;
        robot.sshCheckedAt = null;
        robot.sshLatencyMs = null;
      }
      if (activity.motionBusy || activeRunForSession(session) || activeRunsByKey.has(`host:${robot.host}`)) {
        throw Object.assign(new Error('连接验证期间有机器人任务启动，请稍后重试'), {
          statusCode: 409,
          code: 'RUN_IN_PROGRESS'
        });
      }
      if (!robot.id) {
        const known = fleetRegistry.findByHost(DATA_ROOT, robot.host);
        if (known) robot.id = known.id;
      }
      if (session.robot && session.robot !== robot) {
        session.robot._password = null;
      }
      session.robot = robot;
      committed = true;
      session.lastPlan = null;
      for (const id of session.motionPlans.keys()) {
        session.invalidMotionPlans.add(id);
        if (session.invalidMotionPlans.size > 100) {
          session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
        }
      }
      session.motionPlans.clear();
      clearRemoteCodePlans(session);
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
    if (activity.motionBusy || activeRunForSession(session)) {
      throw Object.assign(new Error('有机器人任务或运动测试正在运行，请先取消或等待结束后再断开连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (session.robot) session.robot._password = null;
    session.robot = null;
    session.lastPlan = null;
    for (const id of session.motionPlans.keys()) {
      session.invalidMotionPlans.add(id);
      if (session.invalidMotionPlans.size > 100) {
        session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
      }
    }
    session.motionPlans.clear();
    clearRemoteCodePlans(session);
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }
}

module.exports = { handleConnections };
