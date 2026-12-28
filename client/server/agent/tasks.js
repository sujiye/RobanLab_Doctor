'use strict';

const robotRead = require('../../../skills/robot-read.js');
const activeProbe = require('../../../skills/active-probe.js');
const safetyRules = require('../../../skills/safety.js');
const { finishRun, startRun, pushEvent } = require('../runs/lifecycle.js');
const { getSession } = require('../sessions.js');
const { buildRunConfig } = require('../runs/config.js');
const { redactIps } = require('../paths.js');
const { compactRunForModel } = require('./context.js');
const { makeCodeCtx } = require('../code/plans.js');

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
async function runWorkflowForAgent(sessionId, mode, signal) {
  const session = getSession(sessionId);
  const m = String(mode || 'selfcheck');
  if (!AGENT_WORKFLOW_MODES.includes(m)) {
    throw Object.assign(new Error(`不支持的只读工作流模式：${m}（允许：${AGENT_WORKFLOW_MODES.join(', ')}；真正修复请调用 propose_action 的 repair_confirm 动作卡走用户确认门禁）`), {
      statusCode: 400, code: 'INVALID_WORKFLOW_MODE'
    });
  }
  if (!session.robot) {
    throw Object.assign(new Error('当前会话尚未连接机器人：请先调用 propose_action(connect_robot)，让用户在弹窗里填写当前 IP 并确认连接'), {
      statusCode: 409, code: 'ROBOT_NOT_CONNECTED'
    });
  }
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，未启动工作流'), { statusCode: 499, code: 'ABORTED' });
  }
  const config = buildRunConfig(session, { action: 'workflow', mode: m, settings: {} });
  const run = startRun(session, config);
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
    ...compactRunForModel(run)
  };
}

/** 机器人 SSH 执行（模型工具入口：永不携带人工批准；高危命令返回 APPROVAL_REQUIRED 由模型转动作卡）。 */
async function robotReadForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const ctx = makeCodeCtx(session, 'remote');
  return robotRead.run(ctx, {
    command: args.command,
    timeoutMs: args.timeoutMs,
    approved: args.approved === true
  });
}

/** 让 Agent 自主选择并执行靶向只读实测项（active-probe）。 */
async function robotTestsForAgent(args, sessionId) {
  const session = getSession(sessionId);
  if (!session.robot) {
    throw Object.assign(new Error('当前会话尚未连接机器人：请先调用 propose_action(connect_robot)，让用户填写当前 IP 并确认连接'), {
      statusCode: 409, code: 'ROBOT_NOT_CONNECTED'
    });
  }
  const ctx = makeCodeCtx(session, 'remote');
  const out = await activeProbe.run(ctx, {
    description: String(args.description || '').slice(0, 500),
    tests: args.tests
  });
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

module.exports = { robotReadForAgent, robotTestsForAgent, runWorkflowForAgent };
