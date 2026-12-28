'use strict';

const { joints, mirrorPairs } = require('../../motion/joint-map.json');
const { cases: baseCases } = require('../../motion/registry.json');
const { fail } = require('./validation.js');

const DEFAULT_THRESHOLDS = {
  maxAbsErrorDeg: 1.2,
  rmseDeg: 0.65,
  endpointErrorDeg: 0.5,
  holdDriftDeg: 0.5,
  returnErrorDeg: 0.5,
  maxResponseDelayMs: 150,
  minSampleRateHz: 30,
  maxDataAgeMs: 100,
  baselineStatus: 'provisional_pending_real_robot'
};

const STANDING_OBS = [
  '核对实际关节、方向和幅度',
  '检查参考姿态及回位偏差',
  '观察保持下垂、异响和打滑',
  '确认支撑稳定及运动净空'
];

const SUSPENDED_OBS = [
  '核对实际关节、方向和幅度',
  '检查参考姿态及回位偏差',
  '观察保持下垂、异响和打滑',
  '确认动态吊挂稳定且全程悬空'
];

const MIRROR_MAP = new Map();
for (const [a, b, sign] of mirrorPairs) {
  MIRROR_MAP.set(a, { id: b, sign });
  MIRROR_MAP.set(b, { id: a, sign });
}

function mirrorPose(pose) {
  const out = {};
  for (const [k, v] of Object.entries(pose)) {
    if (k === 'label') {
      out.label = String(v).replace(/右/g, '§L§').replace(/左/g, '右').replace(/§L§/g, '左');
      continue;
    }
    const id = Number(k);
    const m = MIRROR_MAP.get(id);
    if (!m) fail('MIRROR_UNSUPPORTED', 500);
    out[String(m.id)] = Number((v * m.sign).toFixed(5));
  }
  return out;
}

function mirrorCase(src, testId, extra = {}) {
  const mapIds = list => list.map(id => MIRROR_MAP.get(id).id).sort((a, b) => a - b);
  const spec = { ...src.trajectorySpec };
  if (spec.stagingPoseDeg) spec.stagingPoseDeg = mirrorPose(spec.stagingPoseDeg);
  if (spec.targetWaypoints) spec.targetWaypoints = spec.targetWaypoints.map(mirrorPose);
  return {
    ...src,
    testId,
    jointIds: mapIds(src.jointIds),
    testedJointIds: mapIds(src.testedJointIds || src.jointIds),
    clearanceJointIds: mapIds(src.clearanceJointIds || []),
    supportJointIds: src.supportJointIds ? [...src.supportJointIds] : [],
    trajectorySpec: spec,
    ...extra
  };
}

function makeCase({
  testId,
  version: ver = 1,
  jointIds,
  testedJointIds = null,
  clearanceJointIds = [],
  supportJointIds = [],
  mode = 'coupled',
  lifecycle = 'simulation_checked',
  requiresSuspension = false,
  supportProfile = requiresSuspension ? 'approved_dynamic_suspension' : 'stable_supported_body',
  allowCommissioning = true,
  trajectorySpec,
  observationChecklist = requiresSuspension ? SUSPENDED_OBS : STANDING_OBS
}) {
  return {
    testId,
    version: ver,
    jointIds: [...jointIds].sort((a, b) => a - b),
    testedJointIds: (testedJointIds ? [...testedJointIds] : [...jointIds]).sort((a, b) => a - b),
    clearanceJointIds: [...clearanceJointIds].sort((a, b) => a - b),
    supportJointIds: [...supportJointIds].sort((a, b) => a - b),
    mode,
    lifecycle,
    requiresSuspension,
    supportProfile,
    allowCommissioning,
    trajectorySpec,
    thresholds: { ...DEFAULT_THRESHOLDS },
    observationChecklist: [...observationChecklist]
  };
}

function buildDegradedCases() {
  const leftArmFull = baseCases.find(c => c.testId === 'CP-ARM-LEFT-FULL');
  const rightArmFull = mirrorCase(leftArmFull, 'CP-ARM-RIGHT-FULL');

  // 1) 右臂单关节损坏降级模板（镜像自动展开为左臂）
  const rightNoAbd = makeCase({
    testId: 'CP-ARM-RIGHT-NO-ABD',
    jointIds: [13, 15, 19],
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 13: -25, 15: -15, 19: 0 },
      targetWaypoints: [
        { 13: -35, 15: -15, 19: 0, label: '右肩安全前举' },
        { 13: -25, 15: -15, 19: 0, label: '右肩回到前举预备位' },
        { 13: -25, 15: -40, 19: 0, label: '前举位右肘屈曲' },
        { 13: -25, 15: -15, 19: 0, label: '右肘伸直回中' },
        { 13: -25, 15: -15, 19: -20, label: '前举位右爪张开' },
        { 13: -25, 15: -15, 19: 0, label: '右爪闭合回中' }
      ]
    }
  });
  const leftNoAbd = mirrorCase(rightNoAbd, 'CP-ARM-LEFT-NO-ABD');

  const rightNoFlex = makeCase({
    testId: 'CP-ARM-RIGHT-NO-FLEX',
    jointIds: [14, 15, 19],
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 14: -45, 15: -15, 19: 0 },
      targetWaypoints: [
        { 14: -45, 15: -40, 19: 0, label: '外展位右肘屈曲' },
        { 14: -45, 15: -15, 19: 0, label: '右肘伸直回中' },
        { 14: -45, 15: -15, 19: -20, label: '外展位右爪张开' },
        { 14: -45, 15: -15, 19: 0, label: '右爪闭合回中' },
        { 14: -25, 15: -15, 19: 0, label: '右肩进一步侧展' }
      ]
    }
  });
  const leftNoFlex = mirrorCase(rightNoFlex, 'CP-ARM-LEFT-NO-FLEX');

  const rightNoElbow = makeCase({
    testId: 'CP-ARM-RIGHT-NO-ELBOW',
    jointIds: [13, 14, 19],
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 13: 0, 14: -45, 19: 0 },
      targetWaypoints: [
        { 13: -35, 14: -45, 19: 0, label: '外展位右肩前摆' },
        { 13: 10, 14: -45, 19: 0, label: '外展位右肩后摆' },
        { 13: 0, 14: -45, 19: 0, label: '右肩摆动回中' },
        { 13: 0, 14: -45, 19: -20, label: '外展位右爪张开' },
        { 13: 0, 14: -45, 19: 0, label: '右爪闭合回中' },
        { 13: 0, 14: -25, 19: 0, label: '右肩进一步侧展' }
      ]
    }
  });
  const leftNoElbow = mirrorCase(rightNoElbow, 'CP-ARM-LEFT-NO-ELBOW');

  const rightGripperOnly = makeCase({
    testId: 'CP-GRIPPER-RIGHT-ONLY',
    jointIds: [13, 19],
    testedJointIds: [19],
    clearanceJointIds: [13],
    trajectorySpec: {
      maxSpeedDegPerSec: 15,
      holdMs: 500,
      returnToStart: true,
      stagingPoseDeg: { 13: -25, 19: 0 },
      targetWaypoints: [
        { 13: -25, 19: -30, label: '第一次右爪张开' },
        { 13: -25, 19: 0, label: '第一次右爪闭合' },
        { 13: -25, 19: -30, label: '第二次右爪张开' }
      ]
    }
  });
  const leftGripperOnly = mirrorCase(rightGripperOnly, 'CP-GRIPPER-LEFT-ONLY');

  // 2) 悬空矢状面腿部全健康与单关节损坏降级模板
  const L3 = joints[2].initPoseDeg;
  const L4 = joints[3].initPoseDeg;
  const L5 = joints[4].initPoseDeg;

  const leftLegPitch = makeCase({
    testId: 'CP-LEG-LEFT-PITCH-SUSPENDED',
    jointIds: [3, 4, 5],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      targetWaypoints: [
        { 3: 10, 4: L4, 5: L5, label: '左髋俯仰回摆' },
        { 3: 40, 4: L4, 5: L5, label: '左髋俯仰前抬' },
        { 3: L3, 4: L4, 5: L5, label: '左髋回中' },
        { 3: L3, 4: -22, 5: L5, label: '左膝伸展' },
        { 3: L3, 4: -65, 5: L5, label: '左膝屈曲' },
        { 3: L3, 4: L4, 5: L5, label: '左膝回中' },
        { 3: L3, 4: L4, 5: -8, label: '左踝俯仰正向' },
        { 3: L3, 4: L4, 5: -28, label: '左踝俯仰反向' }
      ]
    }
  });
  const rightLegPitch = mirrorCase(leftLegPitch, 'CP-LEG-RIGHT-PITCH-SUSPENDED');

  const bothLegsPitch = makeCase({
    testId: 'CP-LEGS-PITCH-SUSPENDED',
    jointIds: [3, 4, 5, 9, 10, 11],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      targetWaypoints: leftLegPitch.trajectorySpec.targetWaypoints.map(wp => ({
        ...wp,
        ...mirrorPose(wp),
        label: wp.label.replace(/^左/, '双腿')
      }))
    }
  });

  const leftNoHipPitch = makeCase({
    testId: 'CP-LEG-LEFT-NO-HIP-PITCH',
    jointIds: [4, 5],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      targetWaypoints: [
        { 4: -22, 5: L5, label: '左膝伸展' },
        { 4: -65, 5: L5, label: '左膝屈曲' },
        { 4: L4, 5: L5, label: '左膝回中' },
        { 4: L4, 5: -8, label: '左踝俯仰正向' },
        { 4: L4, 5: -28, label: '左踝俯仰反向' }
      ]
    }
  });
  const rightNoHipPitch = mirrorCase(leftNoHipPitch, 'CP-LEG-RIGHT-NO-HIP-PITCH');

  const leftNoKnee = makeCase({
    testId: 'CP-LEG-LEFT-NO-KNEE',
    jointIds: [3, 5],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      targetWaypoints: [
        { 3: 12, 5: L5, label: '定膝左髋俯仰回摆' },
        { 3: 28, 5: L5, label: '定膝左髋俯仰前抬' },
        { 3: L3, 5: L5, label: '左髋回中' },
        { 3: L3, 5: -8, label: '左踝俯仰正向' },
        { 3: L3, 5: -28, label: '左踝俯仰反向' }
      ]
    }
  });
  const rightNoKnee = mirrorCase(leftNoKnee, 'CP-LEG-RIGHT-NO-KNEE');

  const leftNoAnklePitch = makeCase({
    testId: 'CP-LEG-LEFT-NO-ANKLE-PITCH',
    jointIds: [3, 4],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 10,
      holdMs: 400,
      returnToStart: true,
      targetWaypoints: [
        { 3: 10, 4: L4, label: '左髋俯仰回摆' },
        { 3: 40, 4: L4, label: '左髋俯仰前抬' },
        { 3: L3, 4: L4, label: '左髋回中' },
        { 3: L3, 4: -22, label: '左膝伸展' },
        { 3: L3, 4: -65, label: '左膝屈曲' }
      ]
    }
  });
  const rightNoAnklePitch = mirrorCase(leftNoAnklePitch, 'CP-LEG-RIGHT-NO-ANKLE-PITCH');

  // 3) 悬空滚转与偏航单关节损坏降级模板
  const leftYawStaged = makeCase({
    testId: 'CP-LEG-LEFT-YAW-STAGED',
    jointIds: [1, 2, 8],
    testedJointIds: [1],
    clearanceJointIds: [2, 8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 12,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 2: -14, 8: 14 },
      targetWaypoints: [
        { 1: 22, 2: -14, 8: 14, label: '左髋正向旋转' },
        { 1: -22, 2: -14, 8: 14, label: '左髋反向旋转' }
      ]
    }
  });
  const rightYawStaged = mirrorCase(leftYawStaged, 'CP-LEG-RIGHT-YAW-STAGED');

  const L6 = joints[5].initPoseDeg;
  const R12 = joints[11].initPoseDeg;
  const leftRollSpread = makeCase({
    testId: 'CP-LEG-LEFT-ROLL-SPREAD',
    jointIds: [2, 6, 8],
    testedJointIds: [2, 6],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 12,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 2: -20, 6: L6, 8: 20 },
      targetWaypoints: [
        { 2: -20, 6: 12, 8: 20, label: '左踝滚转第一侧' },
        { 2: -20, 6: -12, 8: 20, label: '左踝滚转另一侧' }
      ]
    }
  });
  const rightRollSpread = mirrorCase(leftRollSpread, 'CP-LEG-RIGHT-ROLL-SPREAD');

  const yawRightClearance = makeCase({
    testId: 'CP-LEGS-YAW-RIGHT-CLEARANCE',
    jointIds: [1, 7, 8],
    testedJointIds: [1, 7],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 6,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 7: 0, 8: 20 },
      targetWaypoints: [
        { 1: 8, 7: 0, 8: 20, label: '右腿让路位左髋正转' },
        { 1: -8, 7: 0, 8: 20, label: '右腿让路位左髋反转' },
        { 1: 0, 7: 0, 8: 20, label: '左髋回中' },
        { 1: 0, 7: -8, 8: 20, label: '右腿让路位右髋正转' },
        { 1: 0, 7: 8, 8: 20, label: '右腿让路位右髋反转' }
      ]
    }
  });
  const yawLeftClearance = mirrorCase(yawRightClearance, 'CP-LEGS-YAW-LEFT-CLEARANCE');

  const ankleRollRightClearance = makeCase({
    testId: 'CP-LEGS-ANKLE-ROLL-RIGHT-CLEARANCE',
    jointIds: [6, 8, 12],
    testedJointIds: [6, 12],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 6,
      holdMs: 400,
      returnToStart: true,
      stagingPoseDeg: { 6: L6, 8: 20, 12: R12 },
      targetWaypoints: [
        { 6: 6, 8: 20, 12: R12, label: '右腿让路位左踝滚转正向' },
        { 6: -6, 8: 20, 12: R12, label: '右腿让路位左踝滚转反向' },
        { 6: L6, 8: 20, 12: R12, label: '左踝回中' },
        { 6: L6, 8: 20, 12: -6, label: '右腿让路位右踝滚转正向' },
        { 6: L6, 8: 20, 12: 6, label: '右腿让路位右踝滚转反向' }
      ]
    }
  });
  const ankleRollLeftClearance = mirrorCase(ankleRollRightClearance, 'CP-LEGS-ANKLE-ROLL-LEFT-CLEARANCE');

  return [
    rightArmFull,
    rightNoAbd, leftNoAbd,
    rightNoFlex, leftNoFlex,
    rightNoElbow, leftNoElbow,
    rightGripperOnly, leftGripperOnly,
    bothLegsPitch, leftLegPitch, rightLegPitch,
    leftNoHipPitch, rightNoHipPitch,
    leftNoKnee, rightNoKnee,
    leftNoAnklePitch, rightNoAnklePitch,
    leftYawStaged, rightYawStaged,
    leftRollSpread, rightRollSpread,
    yawRightClearance, yawLeftClearance,
    ankleRollRightClearance, ankleRollLeftClearance
  ];
}

function enrichCase(c) {
  let testedJointIds = Array.isArray(c.testedJointIds) ? [...c.testedJointIds] : [...c.jointIds];
  let clearanceJointIds = Array.isArray(c.clearanceJointIds) ? [...c.clearanceJointIds] : [];
  let supportJointIds = Array.isArray(c.supportJointIds) ? [...c.supportJointIds] : [];
  if (c.testId === 'CP-GRIPPERS-SYNC') {
    testedJointIds = [19, 20];
    clearanceJointIds = [13, 16];
  } else if (c.testId === 'CP-LEGS-YAW-STAGED') {
    testedJointIds = [1, 7];
    clearanceJointIds = [2, 8];
  } else if (c.supportProfile === 'flat_ground_standing_guarded' && supportJointIds.length === 0) {
    supportJointIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  }
  return { ...c, testedJointIds, clearanceJointIds, supportJointIds };
}

const cases = [...baseCases, ...buildDegradedCases()].map(enrichCase);

module.exports = { cases };
