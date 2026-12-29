'use strict';

const crypto = require('crypto');
const { MAX_CONCURRENT_RUNS } = require('./config.js');
const { runs, activeRunsByKey, notifyRunSlot, activity } = require('./runtime.js');

const CRITICAL_SELFCHECK_IDS = new Set([
  'ros_master',
  'bodyhub_state',
  'bodyhub_owner',
  'bodyhub_queues',
  'servo_temperature',
  'battery_voltage'
]);

function classifySelfcheckStatus(sshOk, sum = {}, checks = []) {
  if (!sshOk) {
    return { status: 'unreachable', criticalUnknown: false, criticalUnknownIds: [] };
  }
  const criticalUnknownIds = Array.isArray(checks)
    ? checks.filter((c) => c && CRITICAL_SELFCHECK_IDS.has(c.id) && c.status === 'unknown').map((c) => c.id)
    : [];
  const criticalUnknown = criticalUnknownIds.length > 0 || ((sum.ok || 0) === 0 && (sum.unknown || 0) > 0);
  if ((sum.fail || 0) > 0) {
    return { status: 'fail', criticalUnknown, criticalUnknownIds };
  }
  if (criticalUnknown) {
    return { status: 'unknown', criticalUnknown: true, criticalUnknownIds };
  }
  if ((sum.warn || 0) > 0) {
    return { status: 'warn', criticalUnknown: false, criticalUnknownIds: [] };
  }
  return { status: 'ok', criticalUnknown: false, criticalUnknownIds: [] };
}

async function withRemoteDevicesLock(hosts, label, fn) {
  const uniqueHosts = [...new Set((hosts || []).map((h) => (h ? String(h).trim() : '')).filter(Boolean))];
  if (!uniqueHosts.length) return fn();
  if (activity.motionBusy) {
    throw Object.assign(new Error('该机器人正在执行运动测试或其他任务，请等待结束后再操作'), {
      statusCode: 409,
      code: 'RUN_IN_PROGRESS'
    });
  }
  for (const host of uniqueHosts) {
    const lockKey = `host:${host}`;
    const activeLock = runs.get(activeRunsByKey.get(lockKey));
    if (activeLock && (activeLock.fleetCompare || activeLock.reserved)) {
      throw Object.assign(new Error('该设备正在多机对比，请等待任务结束。'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (activeRunsByKey.has(lockKey)) {
      throw Object.assign(new Error('该机器人正在执行运动测试或其他任务，请等待结束后再操作'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
  }
  const acquired = [];
  for (const host of uniqueHosts) {
    const lockKey = `host:${host}`;
    const lockId = `op-${crypto.randomBytes(6).toString('hex')}`;
    const pseudoRun = {
      id: lockId,
      lockKey,
      label: label || '远端操作',
      status: 'running',
      isFleetLock: true,
      robot: { host },
      startedAt: Date.now(),
      events: [],
      clients: new Set()
    };
    runs.set(lockId, pseudoRun);
    activeRunsByKey.set(lockKey, lockId);
    acquired.push({ lockKey, lockId, pseudoRun });
  }
  const ownLockIds = new Set(acquired.map((item) => item.lockId));
  try {
    return await fn(ownLockIds);
  } finally {
    for (const item of acquired) {
      item.pseudoRun.status = 'completed';
      if (activeRunsByKey.get(item.lockKey) === item.lockId) {
        activeRunsByKey.delete(item.lockKey);
      }
      runs.delete(item.lockId);
    }
    notifyRunSlot();
  }
}

async function withRemoteDeviceLock(session, label, fn, options = {}) {
  const target = options && options.robot !== undefined ? options.robot : (session && session.robot);
  const host = target && target.host ? target.host : null;
  if (!host) return fn();
  return withRemoteDevicesLock([host], label, fn);
}

/** 只看 reserved 占位（compare_robots 只读对比进行中），用于连接/断开互斥。 */
function reservedRunForHosts(hosts) {
  const wanted = new Set((hosts || []).filter(Boolean));
  if (!wanted.size) return null;
  for (const runId of activeRunsByKey.values()) {
    const run = runs.get(runId);
    if (run && run.reserved && run.robot && wanted.has(run.robot.host)) return run;
  }
  return null;
}

/**
 * 多机只读对比期间为每台机器人占位（reserved），阻止运动测试/其它运行并发占用同一设备；
 * 日志与 activeRuns 列表会跳过 reserved 条目，work 拿到允许的 SSH 并发上限。
 */
async function withRobotReservations(group, work) {
  const robots = Array.isArray(group) ? group : [];
  const slots = MAX_CONCURRENT_RUNS - activeRunsByKey.size;
  if (activity.motionBusy || !(slots >= 1) || robots.some((r) => activeRunsByKey.has('host:' + r.host))) {
    throw Object.assign(new Error('运动或其他任务占用设备，请稍后重试。'), { statusCode: 409 });
  }
  const reserved = robots.map((robot) => ({
    id: crypto.randomUUID(),
    reserved: true,
    // 与舰队多机对比共用同一把设备锁：只读对比期间任何 SSH 写操作/代码修复都必须等待。
    fleetCompare: true,
    robot: { host: robot.host, alias: robot.alias || null },
    lockKey: 'host:' + robot.host,
    status: 'running',
    startedAt: Date.now(),
    label: '多机对比 · ' + (robot.alias || robot.host),
    events: [],
    clients: new Set(),
    eventSeq: 0,
    child: null
  }));
  for (const run of reserved) {
    runs.set(run.id, run);
    activeRunsByKey.set(run.lockKey, run.id);
  }
  try {
    return await work(Math.max(1, Math.min(slots, robots.length)));
  } finally {
    for (const run of reserved) {
      if (activeRunsByKey.get(run.lockKey) === run.id) activeRunsByKey.delete(run.lockKey);
      runs.delete(run.id);
    }
    notifyRunSlot();
  }
}

module.exports = {
  CRITICAL_SELFCHECK_IDS,
  classifySelfcheckStatus,
  withRemoteDeviceLock,
  withRemoteDevicesLock,
  reservedRunForHosts,
  withRobotReservations
};
