'use strict';

/**
 * 会话多机器人状态：robots[] 按连接顺序保存，robot 永远等于 robots[0] || null；
 * lastPlans 以 host 为键，lastPlan 永远等于 lastPlans 中最新的条目。
 */

function listSessionRobots(session) {
  return session && Array.isArray(session.robots) ? session.robots : [];
}

function publicRobot(robot) {
  if (!robot) return null;
  return {
    id: robot.id || null,
    alias: robot.alias || null,
    host: robot.host,
    user: robot.user,
    port: robot.port,
    proxy: robot.proxy || null,
    connectedAt: robot.connectedAt,
    authMode: robot._password ? 'password_memory' : 'key',
    hostname: robot.hostname || null,
    hostKeyFingerprint: robot.hostKeyFingerprint || null,
    sshOk: robot.sshOk === true ? true : robot.sshOk === false ? false : null,
    sshCheckedAt: robot.sshCheckedAt || null,
    sshLatencyMs: robot.sshLatencyMs ?? null
  };
}

function clearSessionSecrets(session) {
  if (!session) return;
  for (const robot of session.robots || []) {
    if (robot) robot._password = null;
  }
  if (session.robot) session.robot._password = null;
}

function syncSessionRobots(session) {
  if (!session) return session;
  if (!Array.isArray(session.robots)) session.robots = [];
  if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
  session.robot = session.robots[0] || null;
  let latest = null;
  for (const plan of session.lastPlans.values()) {
    if (!plan) continue;
    if (!latest || (Number(plan.at) || 0) >= (Number(latest.at) || 0)) latest = plan;
  }
  session.lastPlan = latest;
  return session;
}

function assignRobotAlias(session, robot) {
  const used = new Set();
  for (const item of listSessionRobots(session)) {
    if (!item || item === robot) continue;
    if (item.alias) used.add(item.alias);
  }
  let n = 1;
  while (used.has('robot-' + n)) n += 1;
  return 'robot-' + n;
}

function resolveSessionRobot(session, selector) {
  const list = listSessionRobots(session);
  if (!list.length) {
    throw Object.assign(new Error('当前会话尚未连接机器人：请先调用 propose_action(connect_robot)，让用户填写当前 IP 并确认连接'), {
      statusCode: 409,
      code: 'ROBOT_NOT_CONNECTED'
    });
  }
  const key = selector == null ? '' : String(selector).trim();
  if (!key || key === 'primary' || key === '主机器人') return list[0];
  const found = list.find((r) => r && (r.alias === key || r.host === key || (r.id && r.id === key)));
  if (!found) {
    throw Object.assign(new Error('未知的机器人：' + key + '（可用：' + list.map((r) => r.alias).join(', ') + '）'), {
      statusCode: 409,
      code: 'ROBOT_NOT_FOUND'
    });
  }
  return found;
}

function robotStillConnected(session, host, connectSeq) {
  if (!host) return false;
  const cur = listSessionRobots(session).find((r) => r && r.host === host);
  if (!cur) return false;
  return connectSeq == null || cur.connectSeq == null || cur.connectSeq === connectSeq;
}

function planForRobot(session, robot) {
  if (!session || !robot) return null;
  if (session.lastPlans instanceof Map) {
    const plan = session.lastPlans.get(robot.host);
    if (plan) return plan;
  }
  if (session.lastPlan && session.lastPlan.host === robot.host) return session.lastPlan;
  return null;
}

function codeTarget(session, body) {
  return body && body.robot ? resolveSessionRobot(session, body.robot) : ((session && session.robot) || null);
}

module.exports = {
  listSessionRobots,
  publicRobot,
  clearSessionSecrets,
  syncSessionRobots,
  assignRobotAlias,
  resolveSessionRobot,
  robotStillConnected,
  planForRobot,
  codeTarget
};
