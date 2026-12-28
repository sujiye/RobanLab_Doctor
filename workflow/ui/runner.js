'use strict';

const skills = require('../../skills');
const safety = require('../../skills/safety.js');
const fs = require('fs');
const path = require('path');
const { TASKS, stepsForTask } = require('../workflow.js');
const { emit, PHASE_LABELS, progress, fatal, makeEventCtx, VERSION, STARTED_AT } = require('./events.js');
const { extractPatch, finalResult } = require('./results.js');
const { MODES } = require('./arguments.js');

/**
 * 与 workflow.runTask 相同的执行语义，但多了 phase/patch 事件。
 * steps 显式传入，避免 calibration/general 的任务被误当成旧 STEPS。
 */
async function executeSteps({ ctx, task, steps, state, until, onStep }) {
  for (const step of steps) {
    if (step.when && !step.when(task, state)) {
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'skipped'
      });
      if (until === step.id) break;
      continue;
    }
    const skill = skills.get(step.skill);
    if (!skill) {
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'skipped',
        reason: `未注册 skill: ${step.skill}`
      });
      if (until === step.id) break;
      continue;
    }

    progress.phase = step.id;
    emit({
      type: 'phase',
      id: step.id,
      title: step.title,
      label: PHASE_LABELS[step.id] || step.title,
      status: 'start'
    });
    const t0 = Date.now();
    try {
      const input = typeof step.input === 'function' ? step.input(task, state) : step.input || {};
      const out = await skill.run(ctx, input);
      if (out && out.state) Object.assign(state, out.state);
      const ms = Date.now() - t0;
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'done',
        ms
      });
      emit({ type: 'patch', phase: step.id, data: extractPatch(step.id, state, out) });
      if (onStep) await onStep(step, state, out);
    } catch (err) {
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'error',
        error: err.message
      });
      progress.phase = null;
      throw err;
    }
    progress.phase = null;
    if (until === step.id) break;
  }
  return state;
}

async function runWorkflow(command, flags) {
  const route = MODES[command];
  if (!route) {
    fatal(`未知命令：${command}`, 2);
    return;
  }
  const ctx = makeEventCtx();
  if (!ctx.remote.host) {
    fatal('缺少机器人 IP。IP 必须来自用户本次输入；客户端不会从历史记录读取。', 2);
    return;
  }
  const confirm = flags.confirm === true;
  const motionApproved = flags['motion-approved'] === true || ctx.motionApproved === true;
  const stopPlan = flags['stop-plan'] || process.env.ROBAN_STOP_PLAN || '';

  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });
  ctx.log(`[ctx] mode=${command} confirm=${confirm} motionApproved=${motionApproved}`);
  ctx.log(`[safety] ATTENTION loaded sha256=${rules.sha256.slice(0, 12)}`);

  const task = TASKS[route.task];
  const state = {
    confirmRepair: confirm,
    motionApproved,
    stopPlan
  };
  emit({
    type: 'hello',
    command,
    task: task.id,
    taskTitle: task.title,
    confirm,
    motionApproved,
    demo: false,
    version: VERSION
  });

  const steps = stepsForTask(task);
  await executeSteps({ ctx, task, steps, state, until: route.until });
  const result = finalResult(state, { command, task: task.id, mode: command });
  emit({ type: 'result', data: result });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
}

module.exports = { executeSteps, runWorkflow };
