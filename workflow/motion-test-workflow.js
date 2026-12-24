'use strict';
const { randomUUID } = require('node:crypto');
const registry = require('../skills/motion-registry');
const gate = require('../skills/motion-gate');
const runner = require('../skills/motion-run');
const evaluator = require('../skills/motion-evaluate');
const { redactIps } = require('../skills/safety');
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
  return { ...registry.run(ctx,input), mode, robotBinding:gate.binding(ctx), motionPlanId:randomUUID(),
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
  return record;
}
async function execute(ctx, prepared, input, consume = () => {}) {
  if (!prepared || prepared.expiresAt <= Date.now()) fail('PLAN_REQUIRED');
  const mode = input.mode ?? prepared.mode;
  if (mode !== prepared.mode) fail('PLAN_MISMATCH',409);
  const approval = { mode };
  for (const k of ['confirm','motionApproved','stopPlan','operatorPresent','workspaceClear','supportConfirmed',
    'suspensionChecklist','commissioningApproved','trajectoryHash','testId','fault']) {
    if (input[k] !== undefined) approval[k] = input[k];
  }
  if (approval.fault !== undefined && (mode === 'remote' || !['normal','tracking_lag','stuck_joint',
    'overshoot','stale_feedback','precondition_busy','over_temp'].includes(approval.fault))) fail('INVALID_FAULT',400);
  gate.run(ctx,{prepared,approval});
  consume();
  const executionId = randomUUID(), startedAt = new Date().toISOString();
  const result = await runner.run(ctx,{prepared,approval,executionId});
  return observe(ctx,{executionId,startedAt,mode,prepared,approval:redactIps(approval),
    testId:prepared.testCase.testId,trajectoryHash:prepared.trajectoryHash,result},{});
}
module.exports = { list, prepare, execute, observe, report };
