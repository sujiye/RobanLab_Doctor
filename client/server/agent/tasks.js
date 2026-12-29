'use strict';

const robotRead = require('../../../skills/robot-read.js');
const activeProbe = require('../../../skills/active-probe.js');
const safetyRules = require('../../../skills/safety.js');
const { operations } = require('../../../workflow/fleet-operations.js');
const { buildComparison } = require('../../../workflow/session-compare.js');
const { finishRun, startRun, pushEvent } = require('../runs/lifecycle.js');
const { getSession } = require('../sessions.js');
const { buildRunConfig } = require('../runs/config.js');
const { redactIps } = require('../paths.js');
const { compactRunForModel } = require('./context.js');
const { makeCodeCtx } = require('../code/plans.js');
const { resolveSessionRobot } = require('../robots.js');
const { withRemoteDeviceLock, withRobotReservations } = require('../locks.js');
const { KB_ROOT, MAX_SESSION_ROBOTS } = require('../config.js');

const fleetOperations = operations(require('../../../skills'), KB_ROOT);

// 工作流的模式限制只作用于工作流入口。另一路远端命令由 robot-read 分级审查。
const AGENT_WORKFLOW_MODES = ['probe', 'selfcheck', 'baseline', 'diagnose', 'plan', 'auto'];
function waitForRunEnd(run, timeoutMs) {
  return new Promise((resolve) => {
    if (run.status !== 'running') return resolve();
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (run.status !== 'running') {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        run.error = 'Agent 只读工作流等待超时，已终止本地进程。机器人端已开始执行的只读命令可能短暂继续。';
        try { run.child && run.child.kill(); } catch (_) { /* ignore */ }
        finishRun(run, false, { error: run.error });
        resolve();
      }
    }, 120);
    timer.unref?.();
  });
}

/** 运行一次只读 workflow（永远不会带 --confirm），供 Agent 自主取证；返回紧凑结果。 */
async function runWorkflowForAgent(sessionId, mode, signal, robotSelector) {
  const session = getSession(sessionId);
  const m = String(mode || 'selfcheck');
  if (!AGENT_WORKFLOW_MODES.includes(m)) {
    throw Object.assign(new Error(`不支持的只读工作流模式：${m}（允许：${AGENT_WORKFLOW_MODES.join(', ')}；真正修复请调用 propose_action 的 repair_confirm 动作卡走用户确认门禁）`), {
      statusCode: 400, code: 'INVALID_WORKFLOW_MODE'
    });
  }
  const robot = robotSelector ? resolveSessionRobot(session, robotSelector) : (session.robot || resolveSessionRobot(session, null));
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，未启动工作流'), { statusCode: 499, code: 'ABORTED' });
  }
  const config = buildRunConfig(session, { action: 'workflow', mode: m, settings: {} }, robot);
  const run = startRun(session, config, robot);
  const onAbort = () => {
    if (run.status !== 'running') return;
    run.error = '模型对话已停止，已取消由 Agent 启动的只读工作流。机器人端已开始的远端只读命令可能短暂继续。';
    pushEvent(run, { type: 'log', level: 'error', text: run.error });
    try { run.child && run.child.kill(); } catch (_) { /* ignore */ }
    finishRun(run, false, { error: run.error });
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    await waitForRunEnd(run, Number(process.env.CLIENT_AGENT_WORKFLOW_TIMEOUT_MS || 4 * 60 * 1000));
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已停止，由 Agent 启动的只读工作流已取消'), { statusCode: 499, code: 'ABORTED' });
  }
  if (run.status !== 'completed' || !run.result) {
    throw Object.assign(new Error(`只读工作流未完成：${redactIps(run.error || '适配器未返回结果')}`), {
      statusCode: 502, code: 'WORKFLOW_FAILED'
    });
  }
  return {
    mode: m,
    robot: robot.alias || null,
    ...compactRunForModel(run)
  };
}

/** 机器人 SSH 执行（模型工具入口：永不携带人工批准；高危命令返回 APPROVAL_REQUIRED 由模型转动作卡）。 */
async function robotReadForAgent(args, sessionId) {
  const session = getSession(sessionId);
  let robot;
  if (args && args.robot) {
    robot = resolveSessionRobot(session, args.robot);
  } else {
    try {
      robot = resolveSessionRobot(session, null);
    } catch (error) {
      // 未连接机器人时仍让 robot-read 先做 ATTENTION/风险分级（禁止与需批准的命令优先拦截），
      // 其余命令再由 robot-read 抛出 ROBOT_NOT_CONNECTED。
      if (error && error.code === 'ROBOT_NOT_CONNECTED') robot = null;
      else throw error;
    }
  }
  return withRemoteDeviceLock(session, 'Agent SSH 执行', async () => {
    const ctx = makeCodeCtx(session, 'remote', { skipLockCheck: true, robot });
    return robotRead.run(ctx, {
      command: args.command,
      timeoutMs: args.timeoutMs,
      approved: args.approved === true
    });
  }, { robot });
}

/** 让 Agent 自主选择并执行靶向只读实测项（active-probe）。 */
async function robotTestsForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const robot = resolveSessionRobot(session, args && args.robot);
  const out = await withRemoteDeviceLock(session, 'Agent 靶向实测', async () => {
    const ctx = makeCodeCtx(session, 'remote', { skipLockCheck: true, robot });
    return activeProbe.run(ctx, {
      description: String(args.description || '').slice(0, 500),
      tests: args.tests
    });
  }, { robot });
  const at = out.activeTests || {};
  return safetyRules.redactIps({
    ranAt: at.ranAt || null,
    tests: at.tests || [],
    redFlags: at.redFlags === true,
    skipped: at.skipped === true,
    reason: at.reason || '',
    steps: (at.steps || []).slice(0, 14).map((step) => ({
      id: step.id, title: step.title, status: step.status,
      detail: String(step.detail || '').slice(0, 420)
    })),
    readings: at.readings || null,
    summary: (out.state && out.state.summary) || null,
    error: at.error || null
  });
}

/**
 * 多机只读横向对比：逐台运行只读探测/自检/计划（与实验室多机对比同一套 skill 管线），
 * 用纯函数 buildComparison 汇总成判定矩阵；不修改/不重启任何设备，结果不含 host/IP 或原始 SSH 输出。
 */
async function compareRobotsForAgent(args, sessionId, signal) {
  const session = getSession(sessionId);
  const requested = args && Array.isArray(args.robots) ? args.robots : [];
  let group = [];
  if (requested.length) {
    const seen = new Set();
    for (const selector of requested) {
      const robot = resolveSessionRobot(session, selector);
      if (!robot || seen.has(robot.host)) continue;
      seen.add(robot.host);
      group.push(robot);
    }
  } else {
    group = (session.robots || []).slice();
  }
  if (!group.length) resolveSessionRobot(session, null);
  group = group.slice(0, MAX_SESSION_ROBOTS);
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，未启动多机对比'), { statusCode: 499, code: 'ABORTED' });
  }
  const samples = new Array(group.length);
  await withRobotReservations(group, async (limit) => {
    let cursor = 0;
    async function worker() {
      while (cursor < group.length) {
        if (signal && signal.aborted) return;
        const i = cursor++;
        const robot = group[i];
        try {
          const out = await fleetOperations.inspect(
            { id: robot.alias, host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy },
            robot._password || undefined
          );
          if (signal && signal.aborted) return;
          samples[i] = {
            id: robot.alias,
            probe: (out && out.probe) || { sshOk: false },
            checks: Array.isArray(out && out.checks) ? out.checks : [],
            plans: Array.isArray(out && out.plans) ? out.plans : []
          };
        } catch (_) {
          samples[i] = { id: robot.alias, probe: { sshOk: false }, checks: [], plans: [], error: '检测失败' };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, group.length)) }, worker));
  });
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，多机对比已中止'), { statusCode: 499, code: 'ABORTED' });
  }
  const filled = samples.map((sample, i) => sample || {
    id: group[i].alias, probe: { sshOk: false }, checks: [], plans: [], error: '检测失败'
  });
  const focus = args && typeof args.focus === 'string'
    ? args.focus.replace(/\u0000/g, '').trim().slice(0, 80)
    : '';
  const comparison = buildComparison({ samples: filled, focus });
  return JSON.parse(redactIps(JSON.stringify(comparison)));
}

module.exports = {
  robotReadForAgent, robotTestsForAgent, runWorkflowForAgent, compareRobotsForAgent
};
