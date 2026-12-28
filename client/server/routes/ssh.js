'use strict';

const fs = require('fs');
const sshRun = require('../../../skills/ssh-run.js');
const { readJson, sendError, sendJson } = require('../http/json.js');
const { validateRobot } = require('../sessions.js');
const { activity, activeRunsByKey } = require('../runtime.js');

async function handleSsh(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/ssh/bootstrap') {
    const body = await readJson(req);
    const robot = validateRobot(body);
    if (activity.motionBusy || activeRunsByKey.has(`host:${robot.host}`)) {
      robot._password = null;
      sendError(res, 409, '该机器人正在执行任务或运动测试，暂不能安装 SSH 公钥', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    const ctx = {
      fs,
      log: () => {},
      remote: { host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy }
    };
    try {
      const out = await sshRun.bootstrapKey(ctx, {
        password: robot._password,
        resetHostKey: body.resetHostKey === true
      });
      sendJson(res, 200, { ok: true, ...out });
    } catch (error) {
      sendError(res, 502, error.message, { code: 'SSH_BOOTSTRAP_FAILED' });
    } finally {
      robot._password = null;
    }
    return true;
  }
}

module.exports = { handleSsh };
