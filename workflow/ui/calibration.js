'use strict';

const safety = require('../../skills/safety.js');
const fs = require('fs');
const path = require('path');
const skills = require('../../skills');
const calibrationWorkflow = require('../calibration-workflow.js');
const { makeEventCtx, fatal, dataDir, emit, VERSION, progress, STARTED_AT } = require('./events.js');
const { num } = require('./arguments.js');
const { extractPatch, finalResult } = require('./results.js');
const { executeSteps } = require('./runner.js');

async function runCalibration(command, flags) {
  const ctx = makeEventCtx();
  if (!ctx.remote.host) {
    fatal('缺少机器人 IP。IP 必须来自用户本次输入；客户端不会从历史记录读取。', 2);
    return;
  }
  ctx.calibrationDir = dataDir('calibration');
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });

  const jointId = num(flags.joint);
  if (!Number.isFinite(jointId) || jointId < 1 || jointId > 22) {
    fatal('关节 ID 必须是 1–22 的整数。', 2);
    return;
  }

  emit({
    type: 'hello',
    command,
    task: 'roban-zero-calibration',
    taskTitle: 'Roban 零位标定（人工在环）',
    demo: false,
    version: VERSION
  });

  if (command === 'calibrate-verify') {
    const expectedOffset = num(flags['expected-offset']);
    if (!Number.isFinite(expectedOffset)) {
      fatal('复检需要 --expected-offset。', 2);
      return;
    }
    progress.phase = 'verify';
    emit({ type: 'phase', id: 'verify', title: '复检 offset', label: '复检', status: 'start' });
    const t0 = Date.now();
    const out = await skills.get('calibration-verify').run(ctx, {
      jointId,
      layer: flags.layer || 'pose',
      expectedOffset
    });
    emit({ type: 'phase', id: 'verify', title: '复检 offset', label: '复检', status: 'done', ms: Date.now() - t0 });
    const state = { calibrationVerify: out, jointId };
    emit({ type: 'patch', phase: 'verify', data: extractPatch('verify', state, out) });
    emit({ type: 'result', data: finalResult(state, { command, mode: command }) });
    emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
    progress.phase = null;
    return;
  }

  const task = calibrationWorkflow.TASKS['roban-zero-calibration'];
  const state = {
    jointId,
    layer: flags.layer || 'pose',
    expectedAngle: num(flags['expected-angle']),
    actualAngle: num(flags['actual-angle']),
    captureFile: flags.capture || undefined,
    sign: num(flags.sign, 1),
    note: flags.note || '',
    calibrationDir: ctx.calibrationDir
  };
  if (!Number.isFinite(state.expectedAngle)) {
    fatal('标定需要 --expected-angle（期望角度）。', 2);
    return;
  }
  if (!Number.isFinite(state.actualAngle) && !state.captureFile) {
    fatal('标定需要实际角度：--actual-angle 或 --capture。<capture>', 2);
    return;
  }

  await executeSteps({
    ctx,
    task,
    steps: calibrationWorkflow.STEPS,
    state,
    until: 'report'
  });
  emit({ type: 'result', data: finalResult(state, { command, mode: command }) });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
}

async function runJointIdentify(flags) {
  const ctx = makeEventCtx();
  if (!ctx.remote.host) {
    fatal('缺少机器人 IP。IP 必须来自用户本次输入；客户端不会从历史记录读取。', 2);
    return;
  }
  ctx.calibrationDir = dataDir('calibration');
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });

  const phase = flags.phase || 'baseline';
  if (!['baseline', 'diff', 'zero'].includes(phase)) {
    fatal('阶段必须是 baseline / diff / zero。', 2);
    return;
  }
  if (flags['control-approved'] !== true) {
    fatal('控制读需要用户逐次批准：缺少 --control-approved。', 3);
    return;
  }
  ctx.controlApproved = true;

  emit({
    type: 'hello',
    command: 'joint-identify',
    task: 'joint-identify',
    taskTitle: `关节 ID 识别 · ${phase}`,
    demo: false,
    version: VERSION
  });

  const jointId = num(flags.joint, null);
  progress.phase = 'control-read';
  emit({
    type: 'phase',
    id: 'control-read',
    title: '刷新并读取关节角（StateJump setStatus → reset）',
    label: '控制读',
    status: 'start'
  });
  const out = await skills.get('joint-identify').run(ctx, {
    phase,
    controlApproved: true,
    jointId,
    expectedZero: num(flags['expected-zero'], 0),
    stateDir: path.join(ctx.calibrationDir, 'state')
  });
  const nonFailureStatuses = new Set([
    'baseline_saved',
    'identified',
    'zero_captured',
    'need_baseline',
    'need_identification',
    'no_clear_motion',
    'ambiguous'
  ]);
  const failedStatuses = new Set(['failed', 'blocked', 'release_failed', 'refresh_failed', 'read_failed']);
  const statusVal = out && out.status;
  const isFailure = !statusVal || failedStatuses.has(statusVal) || !nonFailureStatuses.has(statusVal);
  emit({
    type: 'phase',
    id: 'control-read',
    title: '刷新并读取关节角（StateJump setStatus → reset）',
    label: '控制读',
    status: isFailure ? 'error' : 'done'
  });
  const state = { jointIdentify: out };
  emit({ type: 'patch', phase: 'control-read', data: extractPatch('control-read', state, out) });
  emit({ type: 'result', data: finalResult(state, { command: 'joint-identify', mode: phase }) });
  if (isFailure) {
    const message = (out && (out.error || out.reason)) || `控制读未成功（status=${out && out.status}），已阻断后续标定。`;
    emit({ type: 'done', ok: false, exitCode: 1, message, durationMs: Date.now() - STARTED_AT });
    process.exitCode = 1;
  } else {
    emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
  }
  progress.phase = null;
}

module.exports = { runCalibration, runJointIdentify };
