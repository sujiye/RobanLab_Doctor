'use strict';

const fs = require('fs');
const codeCommon = require('../../../skills/code-common.js');
const { PLAN_TTL_MS, KB_ROOT } = require('../config.js');
const { runs, activeRunsByKey, activity } = require('../runtime.js');
const { redactIps, dataPath } = require('../paths.js');

function rememberCodeDiagnosis(session, agent, requestedPath, robot) {
  session.lastCodeDiagnosis = {
    requestedPath, targetPath: agent.targetPath, baseHash: agent.inspection.baseHash,
    mode: agent.mode, host: agent.mode === 'remote' ? ((robot && robot.host) || null) : null,
    diagnosis: agent.diagnosis
  };
}

function rememberCodeInvalid(set, id) {
  if (!set || !id) return;
  set.add(id);
  if (set.size > 50) set.delete(set.values().next().value);
}

function clearRemoteCodePlans(session, host) {
  if (!session) return;
  if (host === undefined) {
    if (session?.lastCodeDiagnosis?.mode === 'remote') session.lastCodeDiagnosis = null;
  } else if (session.lastCodeDiagnosis && session.lastCodeDiagnosis.host === host) {
    session.lastCodeDiagnosis = null;
  }
  if (!session.codePlans) return;
  for (const [id, plan] of session.codePlans) {
    if (plan.mode !== 'remote') continue;
    if (host !== undefined && plan.host !== host) continue;
    session.codePlans.delete(id);
    rememberCodeInvalid(session.robotChangedCodePlans, id);
  }
}

function pruneCodePlans(session) {
  if (!session || !session.codePlans) return;
  const now = Date.now();
  for (const [id, plan] of session.codePlans) {
    if (now > plan.expiresAt || plan.createdAt < now - PLAN_TTL_MS) {
      session.codePlans.delete(id);
      rememberCodeInvalid(session.expiredCodePlans, id);
    }
  }
}

function resolveCodeMode(requestedMode, session, robot) {
  const mode = requestedMode || 'auto';
  if (!['auto', 'local', 'remote'].includes(mode)) {
    throw Object.assign(new Error(`不支持的 mode：${mode}`), { statusCode: 400, code: 'INVALID_MODE' });
  }
  const targetRobot = robot === undefined ? (session && session.robot) : robot;
  const actual = mode === 'auto' ? (targetRobot ? 'remote' : 'local') : mode;
  if (actual === 'remote' && !targetRobot) {
    throw Object.assign(new Error('远端代码检查/修复需要先在当前会话连接机器人'), { statusCode: 400, code: 'ROBOT_NOT_CONNECTED' });
  }
  return actual;
}

function makeCodeCtx(session, mode, options = {}) {
  const { skipLockCheck = false, robot } = options || {};
  const targetRobot = robot === undefined ? (session && session.robot) : robot;
  const activeLock = mode === 'remote' && targetRobot
    ? runs.get(activeRunsByKey.get('host:' + targetRobot.host))
    : null;
  if (activeLock && (activeLock.fleetCompare || activeLock.reserved)) {
    throw Object.assign(new Error('该设备正在多机对比，请等待任务结束。'), { statusCode: 409 });
  }
  if (mode === 'remote' && targetRobot && !skipLockCheck) {
    if (activity.motionBusy || activeRunsByKey.has('host:' + targetRobot.host)) {
      throw Object.assign(new Error('该机器人正在执行运动测试或其他任务，请等待结束后再操作'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
  }
  const logs = [];
  const remote = mode === 'remote' && targetRobot
    ? {
        host: targetRobot.host,
        user: targetRobot.user,
        port: targetRobot.port,
        proxy: targetRobot.proxy || undefined,
        password: targetRobot._password || undefined
      }
    : {};
  return {
    log: (msg) => { logs.push(redactIps(msg)); },
    fs,
    remote,
    kbDir: KB_ROOT,
    _logs: logs
  };
}

function serverAllowedCodeRoots(mode, session, robot) {
  // 绝不接受浏览器请求体传入任意 allowedRoots，目录白名单严格由服务端配置控制。
  if (mode === 'remote') {
    const user = (robot || (session && session.robot) || {}).user || 'lemon';
    return codeCommon.getDefaultRemoteAllowlist(user);
  }
  return codeCommon.getDefaultLocalAllowlist();
}

function codeReportDir() {
  return process.env.CLIENT_CODE_NO_REPORT === '1' ? null : dataPath('reports');
}

module.exports = {
  makeCodeCtx, resolveCodeMode, serverAllowedCodeRoots, rememberCodeDiagnosis,
  clearRemoteCodePlans, pruneCodePlans, codeReportDir
};
