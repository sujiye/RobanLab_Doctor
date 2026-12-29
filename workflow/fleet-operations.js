'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');

// Reserve all member addresses atomically so motion and competing tasks cannot
// start between comparison and verification. SSH workers still use the global cap.
function groupLock({ runs, activeRunsByKey, maxRuns, motionBusy, notifyRunSlot }) {
  return async (group, work) => {
    const slots = maxRuns - activeRunsByKey.size;
    if (motionBusy() || !(slots >= 1) || group.some(r => activeRunsByKey.has('host:' + r.host))) {
      throw Object.assign(new Error('运动或其他任务占用设备，请稍后重试。'), { statusCode: 409 });
    }
    const reserved = group.map(({ id, host }) => ({
      id: randomUUID(), robot: { host }, fleetCompare: true, isFleetLock: true,
      label: '多机对比 · ' + id, lockKey: 'host:' + host,
      status: 'running', startedAt: Date.now(), events: [], clients: new Set()
    }));
    for (const run of reserved) {
      activeRunsByKey.set(run.lockKey, run.id);
      runs.set(run.id, run);
    }
    try {
      return await work(Math.floor(slots));
    } finally {
      for (const run of reserved) {
        if (activeRunsByKey.get(run.lockKey) === run.id) activeRunsByKey.delete(run.lockKey);
        runs.delete(run.id);
      }
      notifyRunSlot();
    }
  };
}

function operations(skills, kbDir) {
  function context({ host, user, port, proxy }, password) {
    return { fs, kbDir, log: () => {}, remote: { host, user, port, proxy, password },
      motionApproved: false };
  }
  return {
    async inspect(robot, password) {
      const ctx = context(robot, password);
      const gate = await skills.get('safety').run(ctx, { actions: [], execute: false });
      if (!gate.approved) throw new Error('安全审查失败');
      const { probe } = await skills.get('env-probe').run(ctx, { scan: false });
      if (!probe.sshOk) return { probe, checks: [] };
      const { checks } = await skills.get('selfcheck').run(ctx, { probe });
      const { findings, repairCandidates } = await skills.get('diagnose').run(ctx, { probe, checks });
      const { plans } = await skills.get('repair-plan').run(ctx, { probe, checks, findings, repairCandidates, kbDir });
      return { probe, checks, plans };
    },
    async apply(robot, password, plan) {
      const ctx = context(robot, password);
      const { outcomes } = await skills.get('repair-parallel').run(ctx, {
        plans: [plan], confirm: true, concurrency: 1, motionApproved: false
      });
      return outcomes[0];
    },
    async verify(robot, password, beforeChecks, targets) {
      const ctx = context(robot, password);
      const { state } = await skills.get('verify').run(ctx, { beforeChecks, targets, scan: false });
      return state.verify;
    },
    async learn(robot, outcome, probe, verify) {
      const { kbWrite } = await skills.get('learn').run(context(robot), {
        outcomes: [outcome], verify, probe, kbDir, confirm: true
      });
      return kbWrite.eventsWritten > 0;
    }
  };
}

// Deliberately render only derived fields. No raw probes, SSH logs or approval tokens.
function fleetMarkdown(result) {
  const title = result.matrix ? '多机只读对比' : '单机差异修复与复检';
  const lines = ['# ' + title, '', '对比编号 ' + result.comparisonId, '', new Date().toISOString(), ''];
  if (result.matrix) {
    const verdicts = { isolated: '单机异常', common: '多机异常', unknown: '证据不足', ok: '正常' };
    for (const r of result.robots) lines.push('- ' + r.id + ' · ' + (r.online ? r.model : '离线或检测失败'));
    lines.push('', result.reason || ('待确认 · ' + result.candidate.robotId + ' · 仅重启下巴相机节点一次'), '');
    const header = ['检查项', '判断', ...result.robots.map(r => r.id)];
    lines.push('| ' + header.join(' | ') + ' |', '| ' + header.map(() => '---').join(' | ') + ' |');
    for (const row of result.matrix) {
      lines.push('| ' + [row.id, verdicts[row.verdict], ...row.values].join(' | ') + ' |');
    }
  } else {
    lines.push(result.robotId + ' · ' + result.action + ' · ' + result.status,
      '', result.verified ? '复检通过' : '复检未通过，需要人工检查',
      '', result.recorded ? '经验已记录' : '经验未写入', '');
    for (const item of result.targets) lines.push('- ' + item.id + ' · ' + item.status);
  }
  return lines.join('\n') + '\n';
}

module.exports = { groupLock, operations, fleetMarkdown };
