'use strict';
const { randomUUID } = require('node:crypto');
const registry = require('../skills/motion-registry');
const gate = require('../skills/motion-gate');
const runner = require('../skills/motion-run');
const evaluator = require('../skills/motion-evaluate');
const { redactIps } = require('../skills/safety');
const saveDebug = require('./motion-debug');
const { fail } = registry;
const ttlMs = 20*60*1000;

function list(ctx) {
  return { ...registry.run(ctx), suspensionKeys:gate.suspensionKeys };
}
function prepare(ctx, input) {
  if (!input.testId) fail('TEST_REQUIRED',400);
  const mode = input.mode ?? 'simulate';
  if (!['remote','simulate'].includes(mode)) fail('INVALID_MODE',400);
  if (mode === 'remote' && !ctx.remote?.host) fail('ROBOT_NOT_CONNECTED',409);
  const preview = registry.run(ctx,input);
  const disabledJointIds = gate.checkDisabled(preview.testCase,ctx.disabledJointIds,input.disabledJointIds);
  const recommendedAlternatives = registry.recommendAlternatives(preview.testCase, disabledJointIds);
  const requiredApprovals = {
    suspensionRequired: Boolean(preview.testCase && preview.testCase.requiresSuspension),
    commissioningRequired: Boolean(
      mode === 'remote' &&
      preview.testCase &&
      preview.testCase.lifecycle !== 'approved' &&
      preview.testCase.allowCommissioning === true
    ),
    suspensionKeys: gate.suspensionKeys
  };
  return { ...preview, disabledJointIds, recommendedAlternatives, requiredApprovals, mode, robotBinding:gate.binding(ctx), motionPlanId:randomUUID(),
    expiresAt:Date.now()+ttlMs, suspensionKeys:gate.suspensionKeys };
}
function report(record) {
  const { testId, executionId, mode, trajectoryHash, evaluation, observation, result, approval, prepared } = record;
  const audit = redactIps({ executionId, mode, trajectoryHash, startedAt:record.startedAt,
    robotBinding:prepared.robotBinding, version:prepared.testCase.version, support:prepared.testCase.supportProfile, params:prepared.params,
    jointIds:prepared.plan.jointIds, holds:prepared.plan.holds, thresholds:prepared.testCase.thresholds,
    approval, preflight:result.preflight, postState:result.postState, stoppedSafely:result.stoppedSafely,
    errors:result.errors, durationMs:result.durationMs, evaluation, observation });
  return ['# 标准运动测试 '+testId, '', evaluation.verdict+' / '+evaluation.triage, '',
    '仿真和软件缓存均不能独立证明机械状态。基准待实机核验。', '',
    '~~~json',JSON.stringify(audit,null,2),'~~~'].join('\n');
}
function observe(ctx, record, input) {
  if (!record) fail('EXECUTION_NOT_FOUND',404);
  const observation = {};
  for (const key of ['physicalMotionMatchesPreview','directionCorrect','visiblePoseOffset','unusualNoiseOrSlip','inabilityToHold']) {
    if (input[key] == null) continue;
    if (typeof input[key] !== 'boolean') fail('INVALID_OBSERVATION',400);
    observation[key] = input[key];
  }
  observation.notes = redactIps(String(input.notes || '').slice(0,2000));
  const evaluation = evaluator.run(ctx,{...record,observation});
  Object.assign(record,{observation,evaluation,verdict:evaluation.verdict,triage:evaluation.triage});
  record.report = report(record);
  if (record.debugArtifacts && typeof saveDebug.saveObservation === 'function') {
    try { record.debugArtifacts.observationPath = saveDebug.saveObservation(record); } catch (_) { /* keep record */ }
  }
  return record;
}
async function execute(ctx, prepared, input, consume = () => {}) {
  if (!prepared || prepared.expiresAt <= Date.now()) fail('PLAN_REQUIRED');
  const mode = input.mode ?? prepared.mode;
  if (mode !== prepared.mode) fail('PLAN_MISMATCH',409);
  if (input.params !== undefined && registry.prepare(prepared.testCase.testId,input.params).trajectoryHash !== prepared.trajectoryHash)
    fail('PLAN_MISMATCH',409);
  const approval = { mode, disabledJointIds:gate.checkDisabled(prepared.testCase,
    ctx.disabledJointIds,prepared.disabledJointIds,input.disabledJointIds) };
  for (const k of ['confirm','motionApproved','previewConfirmed','allowOffsetDisabledJoints','stopPlan','operatorPresent','workspaceClear','supportConfirmed',
    'suspensionChecklist','commissioningApproved','trajectoryHash','testId','fault']) {
    if (input[k] !== undefined) approval[k] = input[k];
  }
  if (approval.fault !== undefined && (mode === 'remote' || !['normal','tracking_lag','stuck_joint',
    'overshoot','stale_feedback','precondition_busy','over_temp','torso_tilt'].includes(approval.fault))) fail('INVALID_FAULT',400);
  gate.run(ctx,{prepared,approval});
  consume();
  const executionId = randomUUID(), startedAt = new Date().toISOString();
  const debug = input.debug === true || ctx.debug === true || process.env.ROBAN_MOTION_DEBUG === '1';
  const result = await runner.run(ctx,{prepared,approval,executionId,debug,signal:input.signal || ctx.signal || null});
  const record = observe(ctx,{executionId,startedAt,mode,prepared,approval:redactIps(approval),
    testId:prepared.testCase.testId,trajectoryHash:prepared.trajectoryHash,result,
    cancelled: result.cancelled === true,
    cancelState: result.cancelState || null,
    controlReleased: result.controlReleased !== undefined ? result.controlReleased : null},{});
  record.debugArtifacts = null;
  if (debug) {
    try { record.debugArtifacts = saveDebug(record,ctx.debugDir); }
    catch { record.debugError = 'DEBUG_WRITE_FAILED'; }
  }
  return record;
}
async function reset(ctx, input = {}) {
  const executionId = input.executionId || randomUUID();
  const startedAt = new Date().toISOString();
  const mode = input.mode || 'remote';
  const result = await runner.runReset(ctx, {
    ...input,
    mode,
    executionId,
    signal: input.signal || ctx.signal || null
  });
  return {
    executionId,
    startedAt,
    mode,
    testId: 'MOTION-RESET',
    result,
    cancelled: result.cancelled === true,
    cancelState: result.cancelState || null,
    controlReleased: result.controlReleased !== undefined ? result.controlReleased : null,
    stoppedSafely: result.stoppedSafely === true,
    alreadyAtInit: result.alreadyAtInit === true,
    movedJointIds: Array.isArray(result.movedJointIds) ? result.movedJointIds : []
  };
}
module.exports = { list, prepare, execute, observe, report, reset };
