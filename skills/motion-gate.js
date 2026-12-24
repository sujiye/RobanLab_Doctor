'use strict';
const safety = require('./safety');
const { prepare, fail, approved, hash } = require('./motion-registry');
const suspensionKeys = ['dynamicLoadApproved','anchorInspected','legClearance','cablesClear',
  'stableSuspension','supervisorAndEmergencyStop','suspendedOnly'];
function binding(ctx) {
  const r = ctx.remote || {};
  return r.host ? hash([r.host,r.user,r.port,r.proxy]) : null;
}
function checkLifecycle(c, params, a) {
  if (c.requiresSuspension || c.jointIds.some(id => id <= 12)) {
    if (!suspensionKeys.every(k => a.suspensionChecklist?.[k] === true)) fail('SUSPENSION_REQUIRED');
    if (a.mode === 'remote' && !approved(c)) fail('CASE_NOT_APPROVED');
  }
  if (a.mode !== 'remote') return;
  if (approved(c)) {
    if (params.amplitudeDeg !== c.trajectorySpec.amplitudeDeg ||
        params.speedDegPerSec !== c.trajectorySpec.maxSpeedDegPerSec) fail('REVALIDATION_REQUIRED');
    return;
  }
  if (!(c.lifecycle === 'simulation_checked' && c.allowCommissioning && a.commissioningApproved === true &&
        params.amplitudeDeg <= 20 && params.speedDegPerSec <= 20)) fail('CASE_NOT_APPROVED');
}
function run(ctx, { prepared, approval: a }) {
  if (!prepared || !a || !['remote','simulate'].includes(a.mode)) fail('PLAN_REQUIRED');
  if (a.mode !== prepared.mode || !Number.isFinite(prepared.expiresAt) || prepared.expiresAt <= Date.now())
    fail('PLAN_REQUIRED');
  if (prepared.robotBinding !== binding(ctx) || (a.mode === 'remote' && !ctx.remote?.host)) fail('ROBOT_CHANGED',409);
  const fresh = prepare(prepared.testCase.testId, prepared.params);
  if (fresh.trajectoryHash !== prepared.trajectoryHash || hash(fresh.plan) !== hash(prepared.plan) ||
      (a.testId !== undefined && a.testId !== fresh.testCase.testId) ||
      (a.trajectoryHash !== undefined && a.trajectoryHash !== fresh.trajectoryHash) ||
      (a.mode === 'remote' && a.trajectoryHash !== fresh.trajectoryHash)) fail('PLAN_MISMATCH',409);
  const review = safety.reviewActions(['motion-execute-standard'], { ctx, motionApproved:a.motionApproved, stopPlan:a.stopPlan });
  if (!review.approved || typeof a.stopPlan !== 'string' || !a.stopPlan.trim() ||
      !['confirm','motionApproved','operatorPresent','workspaceClear','supportConfirmed'].every(k => a[k] === true))
    fail('MOTION_APPROVAL_REQUIRED');
  checkLifecycle(fresh.testCase, fresh.params, a);
  return fresh;
}
module.exports = { id:'motion-gate', title:'运动审批检查', description:'复核设备、轨迹版本、逐次审批及支撑条件', inputs:{prepared:'object',approval:'object'}, level:'L0', run, binding, suspensionKeys, checkLifecycle };
