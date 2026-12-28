'use strict';

const registry = require('../motion-registry');

const ALL_JOINTS = Array.from({ length: 22 }, (_, i) => i + 1);
const VALID_SUPPORT_MODES = ['standing', 'suspended', 'ground_then_suspended'];

function caseById(testId) {
  return registry.list().cases.find(c => c.testId === testId) || null;
}

function normalizeDisabledJoints(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) {
    registry.fail('INVALID_DISABLED_JOINTS', 400);
  }
  const set = new Set();
  for (const raw of list) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 22) {
      registry.fail('INVALID_DISABLED_JOINTS', 400);
    }
    set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

function makeStep(testId, group, reason, { degraded = false, params = null, note = null } = {}) {
  const c = caseById(testId);
  if (!c) throw new Error(`Unknown testId in degradation tree: ${testId}`);
  const defaultParams = params || (c.trajectorySpec.targetWaypoints
    ? { scale: 1, speedDegPerSec: c.trajectorySpec.maxSpeedDegPerSec }
    : {
        amplitudeDeg: Math.min(c.trajectorySpec.amplitudeDeg, 20),
        speedDegPerSec: Math.min(c.trajectorySpec.maxSpeedDegPerSec, 20)
      });
  return {
    group,
    testId: c.testId,
    jointIds: [...c.jointIds],
    testedJointIds: [...(c.testedJointIds || c.jointIds)],
    clearanceJointIds: [...(c.clearanceJointIds || [])],
    supportJointIds: [...(c.supportJointIds || [])],
    requiresSuspension: c.requiresSuspension,
    supportProfile: c.supportProfile,
    degraded,
    recommendedParams: defaultParams,
    decisionReason: reason,
    ...(degraded ? { clearanceNotice: '执行前现场目视确认已隔离关节处于安全静止位且运动路径无碰撞风险。' } : {}),
    ...(note ? { note } : {})
  };
}

module.exports = { makeStep, VALID_SUPPORT_MODES, normalizeDisabledJoints, ALL_JOINTS, caseById };
