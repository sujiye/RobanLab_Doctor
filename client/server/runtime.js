'use strict';

const sessions = new Map();
const runs = new Map();
const activeRunsByKey = new Map();
const slotWaiters = new Set();
const fleetBatches = new Map();
const activity = { motionBusy: false, activeMotion: null, activeMotionAbort: null, activeModelChats: 0, listenStartedAt: Date.now() };

function notifyRunSlot() {
  for (const fn of [...slotWaiters]) {
    slotWaiters.delete(fn);
    fn();
  }
}

function waitForRunSlot() {
  return new Promise((resolve) => {
    slotWaiters.add(resolve);
  });
}

function publicRobotRef(robot) {
  if (!robot) return null;
  return {
    id: robot.id || null,
    alias: robot.alias || null,
    host: robot.host,
    user: robot.user,
    port: robot.port,
    proxy: robot.proxy || null
  };
}
function runLockKey(config, robot) {
  if (config && config.demo === true) return '__demo__';
  if (robot && robot.host) return `host:${robot.host}`;
  return '__offline__';
}

function anyActiveRun() {
  for (const runId of activeRunsByKey.values()) {
    const run = runs.get(runId);
    if (run && run.status === 'running' && run.reserved !== true) return run;
  }
  return null;
}

function listActiveRuns() {
  const out = [];
  for (const [lockKey, runId] of activeRunsByKey.entries()) {
    const run = runs.get(runId);
    if (!run || run.status !== 'running' || run.reserved === true) continue;
    out.push({
      id: run.id,
      label: run.label,
      status: run.status,
      lockKey,
      sessionId: run.sessionId || null,
      host: run.robot ? run.robot.host : null,
      startedAt: run.startedAt
    });
  }
  return out;
}

function activeRunForSession(session) {
  if (!session) return null;
  for (const runId of activeRunsByKey.values()) {
    const run = runs.get(runId);
    if (!run || run.status !== 'running' || run.reserved === true) continue;
    if (run.sessionId === session.id) return run;
    if (run.robot && run.robot.host && (session.robots || []).some((r) => r && r.host === run.robot.host)) return run;
  }
  return null;
}

module.exports = {
  sessions, activeRunForSession, activeRunsByKey, notifyRunSlot, runLockKey, activity,
  runs, anyActiveRun, publicRobotRef, listActiveRuns, fleetBatches, waitForRunSlot
};
