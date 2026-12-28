'use strict';

const registry = require('./motion-registry');
const { VALID_SUPPORT_MODES, normalizeDisabledJoints, ALL_JOINTS, caseById } = require('./motion/steps.js');
const { planHead, planArms } = require('./motion/upper-body.js');
const { planLegs } = require('./motion/legs.js');

/**
 * motion-degrade —— 联动动作中间关节损坏降级决策树引擎。
 *
 * 职责：
 *   1) 根据本机 disabledJointIds 与支撑模式（standing / suspended / ground_then_suspended）
 *      输出确定性、避碰安全的标准/降级验机步骤与完整决策路径；
 *   2) 当任意联动用例命中 409 JOINT_DISABLED 时，自动返回可直接切换预演的替代用例清单。
 */


function planInspectionSuite({
  disabledJointIds = [],
  disabledPoseOverrides = null,
  supportMode = 'ground_then_suspended',
  includeHead = true,
  includeArms = true,
  includeLegs = true
} = {}) {
  if (!VALID_SUPPORT_MODES.includes(supportMode)) {
    registry.fail('INVALID_SUPPORT_MODE', 400);
  }
  const disabled = normalizeDisabledJoints(disabledJointIds);
  const disabledSet = new Set(disabled);

  const steps = [];
  const decisionTree = [];
  const blockedInCurrentMode = [];
  const manualOrRepair = [];
  let suspendedUpgradeSteps = [];

  if (includeHead) {
    const h = planHead(disabledSet);
    steps.push(...h.steps);
    manualOrRepair.push(...h.manualOrRepair);
    decisionTree.push(h.node);
  }
  if (includeArms) {
    const a = planArms(disabledSet);
    steps.push(...a.steps);
    manualOrRepair.push(...a.manualOrRepair);
    decisionTree.push(...a.nodes);
  }
  if (includeLegs) {
    const l = planLegs(disabledSet, supportMode);
    steps.push(...l.steps);
    blockedInCurrentMode.push(...l.blockedInCurrentMode);
    manualOrRepair.push(...l.manualOrRepair);
    suspendedUpgradeSteps = l.suspendedUpgradeSteps;
    decisionTree.push(...l.nodes);
  }

  const hasDisabledInRegion = (step) => {
    const legStep = step.jointIds.some(id => id <= 12);
    const armStep = step.jointIds.some(id => id >= 13 && id <= 20);
    const headStep = step.jointIds.some(id => id >= 21);
    return disabled.some(d => (legStep && d <= 12) || (armStep && d >= 13 && d <= 20) || (headStep && d >= 21));
  };

  const numberedSteps = steps.map((s, idx) => {
    const item = { stepNo: idx + 1, ...s };
    if (!item.clearanceNotice && hasDisabledInRegion(item)) {
      item.clearanceNotice = '同部位存在已隔离关节，执行前需现场确认隔离关节处于安全静止位且无碰撞风险。';
    }
    if (disabledPoseOverrides && typeof disabledPoseOverrides === 'object' && Object.keys(disabledPoseOverrides).length > 0) {
      const prepared = registry.prepare(item.testId, item.recommendedParams);
      const env = registry.checkEnvelopeClearance(prepared.plan, disabledPoseOverrides);
      item.envelopeCheck = env;
      if (env.minFootDistM < 0.12 || env.minRightHandSideClearanceM < 0.08 || env.minLeftHandSideClearanceM < 0.08) {
        item.clearanceBlocked = true;
        item.clearanceNotice = `已隔离关节偏转位导致净空不足（双脚最小间距 ${env.minFootDistM} m），需先人工复位或确认净空后再执行。`;
      }
    }
    return item;
  });
  const plannedTestedSet = new Set();
  const clearanceOnlySet = new Set();
  for (const s of numberedSteps) {
    for (const id of s.testedJointIds) plannedTestedSet.add(id);
    for (const id of s.clearanceJointIds) clearanceOnlySet.add(id);
  }
  for (const id of plannedTestedSet) clearanceOnlySet.delete(id);

  const needsSuspensionSet = new Set(blockedInCurrentMode.map(x => x.jointId));
  const manualSet = new Set(manualOrRepair.map(x => x.jointId));
  for (const id of plannedTestedSet) {
    needsSuspensionSet.delete(id);
    manualSet.delete(id);
  }
  // 辅助避碰轴若未被其他步骤正式测试且未禁用/待悬空/待报修，则归入 clearanceOnly 并标明状态
  const plannedJointIds = [...plannedTestedSet].sort((a, b) => a - b);
  const clearanceOnlyJointIds = [...clearanceOnlySet].filter(id => !disabledSet.has(id) && !needsSuspensionSet.has(id) && !manualSet.has(id)).sort((a, b) => a - b);
  const pendingSuspensionJointIds = [...needsSuspensionSet].sort((a, b) => a - b);
  const manualOrRepairJointIds = [...manualSet].sort((a, b) => a - b);
  const accounted = new Set([...disabled, ...plannedJointIds, ...clearanceOnlyJointIds, ...pendingSuspensionJointIds, ...manualOrRepairJointIds]);
  const uncoveredJointIds = ALL_JOINTS.filter(id => !accounted.has(id));

  const needsSuspension = numberedSteps.some(s => s.requiresSuspension) || pendingSuspensionJointIds.length > 0;

  return {
    supportMode,
    disabledJointIds: disabled,
    steps: numberedSteps,
    suspendedUpgradeSteps,
    decisionTree,
    blockedInCurrentMode,
    manualOrRepair,
    plannedJointIds,
    clearanceOnlyJointIds,
    pendingSuspensionJointIds,
    manualOrRepairJointIds,
    needsSuspension,
    coverage: {
      total: 22,
      healthy: 22 - disabled.length,
      disabled: disabled.length,
      testableNow: plannedJointIds.length,
      clearanceOnly: clearanceOnlyJointIds.length,
      needsSuspension: pendingSuspensionJointIds.length,
      manualOrRepair: manualOrRepairJointIds.length,
      uncovered: uncoveredJointIds.length
    }
  };
}

function recommendAlternatives({ testId, disabledJointIds = [], supportMode = 'standing' } = {}) {
  const c = caseById(testId);
  const disabled = normalizeDisabledJoints(disabledJointIds);
  const disabledSet = new Set(disabled);
  if (!c) {
    return {
      blockedJointIds: [],
      recommendedAlternatives: [],
      decisionReason: '未找到对应标准用例。',
      needsSuspension: false
    };
  }
  const related = new Set([...c.jointIds, ...(c.supportJointIds || [])]);
  const blockedJointIds = [...related].filter(id => disabledSet.has(id)).sort((a, b) => a - b);

  const isHead = c.jointIds.some(id => id >= 21);
  const isArms = c.jointIds.some(id => id >= 13 && id <= 20);
  const isLegs = c.jointIds.some(id => id <= 12);

  // 对腿部用例被平地闭链阻断时，直接返回悬空态降级替代方案并标明 needsSuspension=true
  const effectiveMode = isLegs ? 'suspended' : supportMode;
  const plan = planInspectionSuite({
    disabledJointIds: disabled,
    supportMode: effectiveMode,
    includeHead: isHead,
    includeArms: isArms,
    includeLegs: isLegs
  });

  const targetScope = new Set(c.jointIds);
  const alts = plan.steps.filter(s => s.testId !== testId && s.jointIds.some(id => targetScope.has(id)));

  const recommendedAlternatives = alts.map(s => ({
    testId: s.testId,
    jointIds: s.jointIds,
    testedJointIds: s.testedJointIds,
    clearanceJointIds: s.clearanceJointIds,
    requiresSuspension: s.requiresSuspension,
    recommendedParams: s.recommendedParams,
    reason: s.decisionReason,
    ...(s.clearanceNotice ? { clearanceNotice: s.clearanceNotice } : {})
  }));

  const relatedManual = plan.manualOrRepair.filter(m => targetScope.has(m.jointId));
  const needsSuspension = isLegs && (c.requiresSuspension || recommendedAlternatives.some(a => a.requiresSuspension) || relatedManual.length > 0);
  const primaryReason = recommendedAlternatives.length > 0
    ? `当前用例命中已隔离关节（${blockedJointIds.map(j => 'J' + j).join('、')}），已自动推荐 ${recommendedAlternatives.length} 项安全降级替代方案。`
    : (relatedManual[0]?.reason || plan.manualOrRepair[0]?.reason || `当前用例命中已隔离关节（${blockedJointIds.map(j => 'J' + j).join('、')}），目标部位存在多轴故障，需人工确认净空或报修换机。`);

  return {
    blockedJointIds,
    recommendedAlternatives,
    decisionReason: primaryReason,
    needsSuspension
  };
}

module.exports = {
  id: 'motion-degrade',
  title: '联动动作中间关节损坏降级决策引擎',
  description: '按物理避碰与闭链约束生成标准/降级验机步骤及 409 替代方案推荐',
  VALID_SUPPORT_MODES,
  normalizeDisabledJoints,
  planInspectionSuite,
  recommendAlternatives
};
