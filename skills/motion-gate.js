'use strict';
const safety = require('./safety');
const { prepare, fail, approved, hash, recommendAlternatives } = require('./motion-registry');
const suspensionKeys = ['dynamicLoadApproved','anchorInspected','legClearance','cablesClear',
  'stableSuspension','supervisorAndEmergencyStop','suspendedOnly'];
function binding(ctx) {
  const r = ctx.remote || {};
  return r.host ? hash([r.host,r.user,r.port,r.proxy]) : null;
}
function checkDisabled(c, ...sources) {
  const ids = new Set();
  for (const list of sources) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some(i => !Number.isInteger(i) || i < 1 || i > 22))
      fail('INVALID_DISABLED_JOINTS',400);
    for (const id of list) ids.add(id);
  }
  const disabledIds = [...ids].sort((a, b) => a - b);
  const conflicts = c.jointIds.filter(id => ids.has(id));
  if (conflicts.length) {
    // 409 自动替代推荐：附带冲突关节与可执行的备用用例（如右臂 14 号坏损 → CP-ARM-RIGHT-ALT）。
    let recommendedAlternatives = [];
    try { recommendedAlternatives = recommendAlternatives(c, disabledIds); } catch (_) { recommendedAlternatives = []; }
    const err = Object.assign(new Error('JOINT_DISABLED'), {
      code: 'JOINT_DISABLED',
      statusCode: 409,
      extra: { disabledJointIds: disabledIds, conflictingJointIds: conflicts, recommendedAlternatives }
    });
    throw err;
  }
  return disabledIds;
}
function checkLifecycle(c, params, a) {
  const standing = c.requiresSuspension === false && c.supportProfile === 'flat_ground_standing_guarded' &&
    c.mode === 'coupled' && ['closed_chain_squat','parallelogram_lateral_sway'].includes(c.kinematicConstraint);
  if (c.requiresSuspension || (!standing && c.jointIds.some(id => id <= 12))) {
    if (!suspensionKeys.every(k => a.suspensionChecklist?.[k] === true)) fail('SUSPENSION_REQUIRED');
    if (a.mode === 'remote' && !approved(c)) fail('CASE_NOT_APPROVED');
  }
  if (a.mode !== 'remote') return;
  if (approved(c)) {
    if ((c.trajectorySpec.targetWaypoints && params.scale !== 1) || params.amplitudeDeg !== c.trajectorySpec.amplitudeDeg ||
        params.speedDegPerSec !== c.trajectorySpec.maxSpeedDegPerSec) fail('REVALIDATION_REQUIRED');
    return;
  }
  if (!(c.lifecycle === 'simulation_checked' && c.allowCommissioning && a.commissioningApproved === true &&
        (c.trajectorySpec.targetWaypoints
          ? params.scale >= .25 && params.scale <= 1 && params.speedDegPerSec <= c.trajectorySpec.maxSpeedDegPerSec
          : params.amplitudeDeg <= 20 && params.speedDegPerSec <= 20))) fail('CASE_NOT_APPROVED');
}
function run(ctx, { prepared, approval: a }) {
  if (!prepared || !a || !['remote','simulate'].includes(a.mode)) fail('PLAN_REQUIRED');
  if (a.mode !== prepared.mode || !Number.isFinite(prepared.expiresAt) || prepared.expiresAt <= Date.now())
    fail('PLAN_REQUIRED');
  if (prepared.robotBinding !== binding(ctx) || (a.mode === 'remote' && !ctx.remote?.host)) fail('ROBOT_CHANGED',409);
  const fresh = prepare(prepared.testCase.testId, prepared.params);
  checkDisabled(fresh.testCase,ctx.disabledJointIds,prepared.disabledJointIds,a.disabledJointIds);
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
module.exports = { id:'motion-gate', title:'运动审批检查', description:'复核设备、轨迹版本、逐次审批及支撑条件', inputs:{prepared:'object',approval:'object'}, level:'L0', run, binding, checkDisabled, suspensionKeys, checkLifecycle };
