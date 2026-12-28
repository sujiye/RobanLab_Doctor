'use strict';

const fs = require('fs');
const codeCommon = require('../../../skills/code-common.js');
const { PLAN_TTL_MS, KB_ROOT } = require('../config.js');
const { runs, activeRunsByKey } = require('../runtime.js');
const { redactIps, dataPath } = require('../paths.js');

function rememberCodeDiagnosis(session, agent, requestedPath) {
  session.lastCodeDiagnosis = {
    requestedPath, targetPath: agent.targetPath, baseHash: agent.inspection.baseHash,
    mode: agent.mode, host: agent.mode === 'remote' ? session.robot?.host : null,
    diagnosis: agent.diagnosis
  };
}

function rememberCodeInvalid(set, id) {
  if (!set || !id) return;
  set.add(id);
  if (set.size > 50) set.delete(set.values().next().value);
}

function clearRemoteCodePlans(session) {
  if (session?.lastCodeDiagnosis?.mode === 'remote') session.lastCodeDiagnosis = null;
  if (!session || !session.codePlans) return;
  for (const [id, plan] of session.codePlans) {
    if (plan.mode === 'remote') {
      session.codePlans.delete(id);
      rememberCodeInvalid(session.robotChangedCodePlans, id);
    }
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

function resolveCodeMode(requestedMode, session) {
  const mode = requestedMode || 'auto';
  if (!['auto', 'local', 'remote'].includes(mode)) {
    throw Object.assign(new Error(`不支持的 mode：${mode}`), { statusCode: 400, code: 'INVALID_MODE' });
  }
  const actual = mode === 'auto' ? (session && session.robot ? 'remote' : 'local') : mode;
  if (actual === 'remote' && (!session || !session.robot)) {
    throw Object.assign(new Error('远端代码检查/修复需要先在当前会话连接机器人'), { statusCode: 400, code: 'ROBOT_NOT_CONNECTED' });
  }
  return actual;
}

function makeCodeCtx(session, mode) {
  if (mode === 'remote' && session?.robot &&
      runs.get(activeRunsByKey.get('host:' + session.robot.host))?.fleetCompare) {
    throw Object.assign(new Error('该设备正在多机对比，请等待任务结束。'), { statusCode: 409 });
  }
  const logs = [];
  const remote = mode === 'remote' && session && session.robot
    ? {
        host: session.robot.host,
        user: session.robot.user,
        port: session.robot.port,
        proxy: session.robot.proxy || undefined,
        password: session.robot._password || undefined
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

function serverAllowedCodeRoots(mode, session) {
  // 绝不接受浏览器请求体传入任意 allowedRoots，目录白名单严格由服务端配置控制。
  if (mode === 'remote') {
    const user = (session && session.robot && session.robot.user) || 'lemon';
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
