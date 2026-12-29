'use strict';

const fs = require('fs');
const sshRun = require('../../../skills/ssh-run.js');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const { readJson, sendError, sendJson } = require('../http/json.js');
const { validateRobot, assertFleetHostIdentity } = require('../sessions.js');
const { withRemoteDevicesLock } = require('../locks.js');
const { DATA_ROOT } = require('../config.js');

async function handleSsh(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/ssh/bootstrap') {
    const body = await readJson(req);
    const robot = validateRobot(body);
    const resetHostKey = body.resetHostKey === true;
    const expectedFingerprint = body.expectedFingerprint ? String(body.expectedFingerprint).trim() : null;
    const requestedFleet = robot.id ? fleetRegistry.get(DATA_ROOT, robot.id) : null;
    const hostFleet = fleetRegistry.findByHost(DATA_ROOT, robot.host);
    if (requestedFleet && hostFleet && hostFleet.id !== requestedFleet.id) {
      robot._password = null;
      sendError(res, 409, `地址 ${robot.host} 已被台账中的 ${hostFleet.id} 占用，不能写入 ${requestedFleet.id}`, {
        code: 'DUPLICATE_HOST',
        conflictRobotId: hostFleet.id,
        host: robot.host
      });
      return true;
    }
    const targetFleet = requestedFleet || hostFleet;
    const lockHosts = [robot.host, targetFleet && targetFleet.host !== robot.host ? targetFleet.host : null];
    try {
      const out = await withRemoteDevicesLock(lockHosts, '安装 SSH 公钥', async () => {
        const identity = assertFleetHostIdentity(robot, targetFleet, { resetHostKey });
        const pinnedFile = identity && identity.pinnedFile ? identity.pinnedFile : null;
        try {
          const ctx = {
            fs,
            log: () => {},
            remote: {
              host: robot.host,
              user: robot.user,
              port: robot.port,
              proxy: robot.proxy,
              strictHostKey: robot._strictHostKey === true,
              ...(robot._knownHostsFile ? { knownHostsFile: robot._knownHostsFile } : {})
            }
          };
          return await sshRun.bootstrapKey(ctx, {
            password: robot._password,
            resetHostKey,
            expectedFingerprint,
            requireFingerprint: true
          });
        } finally {
          delete robot._knownHostsFile;
          delete robot._strictHostKey;
          delete robot._pinnedFingerprint;
          if (pinnedFile) pinnedFile.cleanup();
        }
      });
      sendJson(res, 200, { ok: true, ...out });
    } catch (error) {
      const status = error && error.statusCode ? error.statusCode : 502;
      const code = (error && error.code) || 'SSH_BOOTSTRAP_FAILED';
      sendError(res, status, error.message, { code, ...(error && error.extra ? error.extra : {}) });
    } finally {
      robot._password = null;
    }
    return true;
  }
}

module.exports = { handleSsh };
