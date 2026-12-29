'use strict';
const crypto = require('node:crypto');
const safety = require('./safety');
const { joints, mirrorPairs, version } = require('../motion/joint-map.json');
const { cases: baseCases } = require('../motion/registry.json');

const approved = c => ['hardware_approved', 'enabled'].includes(c.lifecycle);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code, statusCode = 428, extra = null) {
  const err = Object.assign(new Error(code), { code, statusCode });
  if (extra && typeof extra === 'object') err.extra = extra;
  throw err;
}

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

  // 2) 悬空矢状面腿部全健康与单关节损坏降级模板（方案 B：扩幅提速、合并去冗余）
  const L3 = joints[2].initPoseDeg;
  const L5 = joints[4].initPoseDeg;

  const leftLegPitch = makeCase({
    testId: 'CP-LEG-LEFT-PITCH-SUSPENDED',
    version: 2,
    jointIds: [3, 4, 5],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 22,
      holdMs: 320,
      returnToStart: true,
      targetWaypoints: [
        { 3: 3, 4: -6, 5: -3, label: '左腿接近伸直' },
        { 3: 55, 4: -90, 5: -37, label: '左腿大幅屈曲' },
        { 3: 55, 4: -90, 5: -6, label: '屈曲位左踝反转' }
      ]
    }
  });
  const rightLegPitch = mirrorCase(leftLegPitch, 'CP-LEG-RIGHT-PITCH-SUSPENDED');

  const bothLegsPitch = makeCase({
    testId: 'CP-LEGS-PITCH-SUSPENDED',
    version: 2,
    jointIds: [3, 4, 5, 9, 10, 11],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 22,
      holdMs: 320,
      returnToStart: true,
      targetWaypoints: leftLegPitch.trajectorySpec.targetWaypoints.map(wp => ({
        ...wp,
        ...mirrorPose(wp),
        label: wp.label.replace(/^左/, '双腿').replace(/左踝/, '双踝')
      }))
    }
  });

  const leftNoHipPitch = makeCase({
    testId: 'CP-LEG-LEFT-NO-HIP-PITCH',
    version: 2,
    jointIds: [4, 5],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 22,
      holdMs: 320,
      returnToStart: true,
      targetWaypoints: [
        { 4: -6, 5: -3, label: '左膝伸展与左踝上抬' },
        { 4: -90, 5: -37, label: '左膝大幅屈曲与左踝下压' },
        { 4: -90, 5: -6, label: '屈膝位左踝反转' }
      ]
    }
  });
  const rightNoHipPitch = mirrorCase(leftNoHipPitch, 'CP-LEG-RIGHT-NO-HIP-PITCH');

  const leftNoKnee = makeCase({
    testId: 'CP-LEG-LEFT-NO-KNEE',
    version: 2,
    jointIds: [3, 5],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 20,
      holdMs: 320,
      returnToStart: true,
      targetWaypoints: [
        { 3: 5, 5: L5, label: '定膝左髋伸展' },
        { 3: 38, 5: L5, label: '定膝左髋前抬' },
        { 3: L3, 5: L5, label: '左髋回中' },
        { 3: L3, 5: -3, label: '左踝大幅上勾' },
        { 3: L3, 5: -37, label: '左踝大幅下压' }
      ]
    }
  });
  const rightNoKnee = mirrorCase(leftNoKnee, 'CP-LEG-RIGHT-NO-KNEE');

  const leftNoAnklePitch = makeCase({
    testId: 'CP-LEG-LEFT-NO-ANKLE-PITCH',
    version: 2,
    jointIds: [3, 4],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 20,
      holdMs: 320,
      returnToStart: true,
      targetWaypoints: [
        { 3: 3, 4: -6, label: '左髋膝同步伸展' },
        { 3: 55, 4: -90, label: '左髋膝同步大屈' }
      ]
    }
  });
  const rightNoAnklePitch = mirrorCase(leftNoAnklePitch, 'CP-LEG-RIGHT-NO-ANKLE-PITCH');

  // 3) 悬空滚转与偏航合并模板及单关节损坏降级模板（一次分腿连测偏航与踝滚转）
  const L6 = joints[5].initPoseDeg;
  const R12 = joints[11].initPoseDeg;

  const bothLegsRollYaw = makeCase({
    testId: 'CP-LEGS-ROLL-YAW-SUSPENDED',
    version: 1,
    jointIds: [1, 2, 6, 7, 8, 12],
    testedJointIds: [1, 2, 6, 7, 8, 12],
    clearanceJointIds: [],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 17,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 2: -20, 6: L6, 7: 0, 8: 20, 12: R12 },
      targetWaypoints: [
        { 1: 26, 2: -20, 6: L6, 7: -26, 8: 20, 12: R12, label: '双髋偏航正向' },
        { 1: -26, 2: -20, 6: L6, 7: 26, 8: 20, 12: R12, label: '双髋偏航反向' },
        { 1: 0, 2: -20, 6: L6, 7: 0, 8: 20, 12: R12, label: '双髋偏航回中' },
        { 1: 0, 2: -20, 6: 16, 7: 0, 8: 20, 12: -16, label: '双踝滚转第一侧' },
        { 1: 0, 2: -20, 6: -16, 7: 0, 8: 20, 12: 16, label: '双踝滚转另一侧' }
      ]
    }
  });

  const rollYawNoLeftYaw = makeCase({
    testId: 'CP-LEGS-ROLL-YAW-NO-LEFT-YAW',
    version: 1,
    jointIds: [2, 6, 7, 8, 12],
    testedJointIds: [2, 6, 7, 8, 12],
    clearanceJointIds: [],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 17,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 2: -20, 6: L6, 7: 0, 8: 20, 12: R12 },
      targetWaypoints: [
        { 2: -20, 6: L6, 7: -26, 8: 20, 12: R12, label: '右髋偏航正向' },
        { 2: -20, 6: L6, 7: 26, 8: 20, 12: R12, label: '右髋偏航反向' },
        { 2: -20, 6: L6, 7: 0, 8: 20, 12: R12, label: '右髋偏航回中' },
        { 2: -20, 6: 16, 7: 0, 8: 20, 12: -16, label: '双踝滚转第一侧' },
        { 2: -20, 6: -16, 7: 0, 8: 20, 12: 16, label: '双踝滚转另一侧' }
      ]
    }
  });
  const rollYawNoRightYaw = mirrorCase(rollYawNoLeftYaw, 'CP-LEGS-ROLL-YAW-NO-RIGHT-YAW');

  const rollYawNoLeftAnkleRoll = makeCase({
    testId: 'CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL',
    version: 1,
    jointIds: [1, 2, 7, 8, 12],
    testedJointIds: [1, 2, 7, 8, 12],
    clearanceJointIds: [],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 17,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 2: -20, 7: 0, 8: 20, 12: R12 },
      targetWaypoints: [
        { 1: 26, 2: -20, 7: -26, 8: 20, 12: R12, label: '双髋偏航正向' },
        { 1: -26, 2: -20, 7: 26, 8: 20, 12: R12, label: '双髋偏航反向' },
        { 1: 0, 2: -20, 7: 0, 8: 20, 12: R12, label: '双髋偏航回中' },
        { 1: 0, 2: -20, 7: 0, 8: 20, 12: -16, label: '右踝滚转第一侧' },
        { 1: 0, 2: -20, 7: 0, 8: 20, 12: 16, label: '右踝滚转另一侧' }
      ]
    }
  });
  const rollYawNoRightAnkleRoll = mirrorCase(rollYawNoLeftAnkleRoll, 'CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL');

  const rollYawRightClearance = makeCase({
    testId: 'CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE',
    version: 1,
    jointIds: [1, 6, 7, 8, 12],
    testedJointIds: [1, 6, 7, 12],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 14,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 6: L6, 7: 0, 8: 22, 12: R12 },
      targetWaypoints: [
        { 1: 16, 6: L6, 7: -16, 8: 22, 12: R12, label: '右腿让路位双髋偏航正向' },
        { 1: -16, 6: L6, 7: 16, 8: 22, 12: R12, label: '右腿让路位双髋偏航反向' },
        { 1: 0, 6: L6, 7: 0, 8: 22, 12: R12, label: '双髋偏航回中' },
        { 1: 0, 6: 14, 7: 0, 8: 22, 12: -14, label: '右腿让路位双踝滚转第一侧' },
        { 1: 0, 6: -14, 7: 0, 8: 22, 12: 14, label: '右腿让路位双踝滚转另一侧' }
      ]
    }
  });
  const rollYawLeftClearance = mirrorCase(rollYawRightClearance, 'CP-LEGS-ROLL-YAW-LEFT-CLEARANCE');

  // 兼容保留原有单项滚转/偏航降级用例（供多轴故障分支与旧客户端调用）
  const leftYawStaged = makeCase({
    testId: 'CP-LEG-LEFT-YAW-STAGED',
    version: 2,
    jointIds: [1, 2, 8],
    testedJointIds: [1],
    clearanceJointIds: [2, 8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 16,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 2: -16, 8: 16 },
      targetWaypoints: [
        { 1: 26, 2: -16, 8: 16, label: '左髋正向旋转' },
        { 1: -26, 2: -16, 8: 16, label: '左髋反向旋转' }
      ]
    }
  });
  const rightYawStaged = mirrorCase(leftYawStaged, 'CP-LEG-RIGHT-YAW-STAGED');

  const leftRollSpread = makeCase({
    testId: 'CP-LEG-LEFT-ROLL-SPREAD',
    version: 2,
    jointIds: [2, 6, 8],
    testedJointIds: [2, 6],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 16,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 2: -20, 6: L6, 8: 20 },
      targetWaypoints: [
        { 2: -20, 6: 16, 8: 20, label: '左踝滚转第一侧' },
        { 2: -20, 6: -16, 8: 20, label: '左踝滚转另一侧' }
      ]
    }
  });
  const rightRollSpread = mirrorCase(leftRollSpread, 'CP-LEG-RIGHT-ROLL-SPREAD');

  const yawRightClearance = makeCase({
    testId: 'CP-LEGS-YAW-RIGHT-CLEARANCE',
    version: 2,
    jointIds: [1, 7, 8],
    testedJointIds: [1, 7],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 14,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 7: 0, 8: 22 },
      targetWaypoints: [
        { 1: 16, 7: -16, 8: 22, label: '右腿让路位双髋正转' },
        { 1: -16, 7: 16, 8: 22, label: '右腿让路位双髋反转' }
      ]
    }
  });
  const yawLeftClearance = mirrorCase(yawRightClearance, 'CP-LEGS-YAW-LEFT-CLEARANCE');

  const ankleRollRightClearance = makeCase({
    testId: 'CP-LEGS-ANKLE-ROLL-RIGHT-CLEARANCE',
    version: 2,
    jointIds: [6, 8, 12],
    testedJointIds: [6, 12],
    clearanceJointIds: [8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 14,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 6: L6, 8: 22, 12: R12 },
      targetWaypoints: [
        { 6: 14, 8: 22, 12: -14, label: '右腿让路位双踝滚转第一侧' },
        { 6: -14, 8: 22, 12: 14, label: '右腿让路位双踝滚转另一侧' }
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
    bothLegsRollYaw,
    rollYawNoLeftYaw, rollYawNoRightYaw,
    rollYawNoLeftAnkleRoll, rollYawNoRightAnkleRoll,
    rollYawRightClearance, rollYawLeftClearance,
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

function list() {
  const count = items => new Set(items.flatMap(c => c.testedJointIds || c.jointIds)).size;
  const accepted = cases.filter(approved);
  const commissionable = cases.filter(c => approved(c) || (c.lifecycle === 'simulation_checked' && c.allowCommissioning));
  return {
    joints,
    cases,
    mirrorPairs,
    mappingVersion: version,
    coverage: {
      structureCoverage: new Set(joints.map(j => j.id)).size / 22,
      definitionCoverage: count(cases) / 22,
      commissioningCoverage: count(commissionable) / 22,
      hardwareApprovedCoverage: count(accepted) / 22,
      modeCoverage: new Set(accepted.flatMap(c => [c.mode, 'hold', 'return'])).size
    }
  };
}

// Rotate each local offset through its ancestors, applying visualSign/visualZeroDeg.
function computeSchematicPose(angles22) {
  if (angles22.length !== 22 || !angles22.every(Number.isFinite)) fail('INVALID_ANGLES', 400);
  const origins = [[0, 0, 0]];
  function point(parent, offset) {
    let v = offset;
    for (let id = parent; id; id = joints[id - 1].skeleton.parent) {
      const sk = joints[id - 1].skeleton;
      const axis = sk.axis;
      const sign = sk.visualSign ?? 1;
      const zero = sk.visualZeroDeg ?? 0;
      const rad = sign * (angles22[id - 1] - zero) * Math.PI / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      const dot = axis.reduce((sum, a, i) => sum + a * v[i], 0);
      v = axis.map((a, i) => {
        const j = (i + 1) % 3, k = (i + 2) % 3;
        return c * v[i] + s * (axis[j] * v[k] - axis[k] * v[j]) + (1 - c) * dot * a;
      });
    }
    return v.map((x, i) => x + origins[parent][i]);
  }
  const coords = ([x, y, z]) => ({ x, y, z });
  const endEffectors = {};
  for (const { id, skeleton: { parent, offset, length } } of joints) {
    origins[id] = point(parent, offset);
    if ([6, 12, 19, 20, 22].includes(id)) {
      endEffectors[id] = coords(point(id, [0, id === 22 ? length : -length, 0]));
    }
  }
  return { joints: origins.slice(1).map(coords), endEffectors };
}

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function checkEnvelopeClearance(plan, poseOverrides = {}) {
  const init22 = joints.map(j => j.initPoseDeg);
  if (poseOverrides && typeof poseOverrides === 'object') {
    for (const [k, v] of Object.entries(poseOverrides)) {
      const idx = Number(k) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < 22 && Number.isFinite(v)) init22[idx] = v;
    }
  }
  let minFootDistM = Infinity;
  let minRightHandTorsoXM = Infinity;
  let minLeftHandTorsoXM = Infinity;
  for (const s of plan.samples) {
    const ang = init22.slice();
    for (const [k, v] of Object.entries(s.targets)) ang[Number(k) - 1] = v;
    const pose = computeSchematicPose(ang);
    minFootDistM = Math.min(minFootDistM, dist3(pose.endEffectors[6], pose.endEffectors[12]));
    minRightHandTorsoXM = Math.min(minRightHandTorsoXM, pose.endEffectors[19].x);
    minLeftHandTorsoXM = Math.min(minLeftHandTorsoXM, -pose.endEffectors[20].x);
  }
  return {
    minFootDistM: Number(minFootDistM.toFixed(4)),
    minRightHandSideClearanceM: Number(minRightHandTorsoXM.toFixed(4)),
    minLeftHandSideClearanceM: Number(minLeftHandTorsoXM.toFixed(4))
  };
}

function prepare(testId, params = {}) {
  const c = cases.find(item => item.testId === testId);
  if (!c) fail('UNKNOWN_TEST', 404);
  const spec = c.trajectorySpec;
  const { targetWaypoints, stagingPoseDeg = null } = spec;
  const allowed = ['speedDegPerSec', targetWaypoints ? 'scale' : 'amplitudeDeg'];
  if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.keys(params).some(k => !allowed.includes(k))) fail('INVALID_PARAMS', 400);
  const { amplitudeDeg = spec.amplitudeDeg, speedDegPerSec = spec.maxSpeedDegPerSec, scale = 1 } = params;
  if (targetWaypoints ? !Number.isFinite(scale) || scale < .25 || scale > 1 :
      !Number.isFinite(amplitudeDeg) || amplitudeDeg < 2) fail('LIMIT_EXCEEDED', 400);
  const axes = c.jointIds.map(id => joints[id - 1]);
  if (!Number.isFinite(speedDegPerSec) || speedDegPerSec < 2 ||
      speedDegPerSec > spec.maxSpeedDegPerSec || axes.some(j => speedDegPerSec > j.maxSpeedDegPerSec))
    fail('LIMIT_EXCEEDED', 400);
  const map = fn => Object.fromEntries(axes.map((j, i) => [j.id, fn(j, i)]));
  const softLimits = map(j => j.provisionalSoftLimitsDeg);
  const init = map(j => j.initPoseDeg);
  const base = stagingPoseDeg ?? init;
  const path = targetWaypoints
    ? targetWaypoints.map(target => map(({ id }) => base[id] + scale * (target[id] - base[id])))
    : spec.waypoints.map(factors => map((j, i) => j.initPoseDeg + amplitudeDeg * factors[i]));
  const phases = path.map((_, i) => !targetWaypoints && i === path.length - 1
    ? ['return-to-init', '回到初始姿态']
    : ['sweep', targetWaypoints?.[i].label || '动作 ' + (i + 1)]);
  if (stagingPoseDeg) {
    phases.unshift(['staging', '进入准备姿态']);
    phases.push(['return-to-staging', '回到准备姿态']);
    path.unshift(base);
    path.push(base);
  }
  if (targetWaypoints) {
    path.push(init);
    phases.push(['return-to-init', '回到初始姿态']);
  }
  const phaseTimeline = [];
  let from = init;
  const timeoutMarginSec = 12;
  const maxSteps = (120 - timeoutMarginSec) * 50;
  const samples = [];
  const holds = [];
  function push(targets) {
    const prev = samples.at(-1);
    for (const { id } of axes) {
      const [lo, hi] = softLimits[id];
      if (!(lo < targets[id] && targets[id] < hi)) fail('LIMIT_EXCEEDED', 400);
      if (prev && Math.abs(targets[id] - prev.targets[id]) * 50 > speedDegPerSec + 1e-7)
        fail('SPEED_EXCEEDED', 400);
    }
    samples.push({ t: samples.length / 50, targets });
  }
  push(init);
  for (const [index, to] of path.entries()) {
    const [phase, label] = phases[index];
    const startSec = samples.at(-1).t;
    const distance = Math.max(...axes.map(({ id }) => Math.abs(to[id] - from[id])));
    const steps = Math.ceil(75 * distance / speedDegPerSec);
    if (!Number.isFinite(steps) || samples.length - 1 + steps + spec.holdMs / 20 > maxSteps)
      fail('LIMIT_EXCEEDED', 400);
    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      push(map(({ id }) => from[id] + (to[id] - from[id]) * u * u * (3 - 2 * u)));
    }
    const start = samples.at(-1).t;
    for (let k = 0; k < spec.holdMs / 20; k++) push(to);
    holds.push({ start, end: samples.at(-1).t, targets: to });
    phaseTimeline.push({ index, phase, label, startSec, reachSec: start, holdEndSec: samples.at(-1).t, targets: to });
    from = to;
  }
  const metadata = {
    phaseTimeline,
    kinematicConstraint: c.kinematicConstraint ?? null,
    stagingPoseDeg,
    scale,
    testedJointIds: c.testedJointIds,
    clearanceJointIds: c.clearanceJointIds,
    supportJointIds: c.supportJointIds,
    mirrorPairs: mirrorPairs.filter(([a, b]) => c.jointIds.includes(a) && c.jointIds.includes(b))
  };
  const plan = {
    ...metadata,
    testId,
    version: c.version,
    jointIds: c.jointIds,
    samples,
    holds,
    softLimits,
    maxSpeedDegPerSec: speedDegPerSec,
    timeoutSec: Math.ceil(samples.at(-1).t) + timeoutMarginSec,
    ctlId: 98,
    transport: 'jointControl',
    startPoseToleranceDeg: 3
  };
  const previewFrames = samples
    .filter((s, i) => i % 5 === 0 || i === samples.length - 1)
    .map(s => ({ t: s.t, anglesDeg: joints.map(j => s.targets[j.id] ?? j.initPoseDeg) }));
  const schematicFrames = previewFrames.map(f => ({
    t: f.t,
    ...computeSchematicPose(f.anglesDeg)
  }));
  return {
    ...metadata,
    testCase: c,
    params: targetWaypoints ? { scale, speedDegPerSec } : { amplitudeDeg, speedDegPerSec },
    plan,
    trajectoryHash: hash([version, axes, c, plan]),
    joints: axes,
    previewFrames,
    schematicFrames,
    warning: '执行前核对全身支撑、周围净空与硬件急停位置，停止及复位过程可能带动关节回位。',
    stopInstructions: safety.stopInstructions()
  };
}
/* --------------------------- 备用用例推荐（避开坏损关节） --------------------------- */

const CASE_TITLES = {
  'SJ-01': '1 号关节单轴', 'SJ-02': '2 号关节单轴', 'SJ-03': '3 号关节单轴', 'SJ-04': '4 号关节单轴',
  'SJ-05': '5 号关节单轴', 'SJ-06': '6 号关节单轴', 'SJ-07': '7 号关节单轴', 'SJ-08': '8 号关节单轴',
  'SJ-09': '9 号关节单轴', 'SJ-10': '10 号关节单轴', 'SJ-11': '11 号关节单轴', 'SJ-12': '12 号关节单轴',
  'SJ-13': '13 号关节单轴', 'SJ-14': '14 号关节单轴', 'SJ-15': '15 号关节单轴', 'SJ-16': '16 号关节单轴',
  'SJ-17': '17 号关节单轴', 'SJ-18': '18 号关节单轴', 'SJ-19': '19 号关节单轴', 'SJ-20': '20 号关节单轴',
  'SJ-21': '21 号关节单轴', 'SJ-22': '22 号关节单轴',
  'AX-HEAD-PAN': '头部水平单轴', 'AX-HEAD-TILT': '头部俯仰单轴',
  'AX-R-SHOULDER-FLEX': '右肩前举单轴', 'AX-R-SHOULDER-ABD': '右肩外展单轴', 'AX-R-ELBOW': '右肘单轴',
  'AX-L-SHOULDER-FLEX': '左肩前举单轴', 'AX-L-SHOULDER-ABD': '左肩外展单轴', 'AX-L-ELBOW': '左肘单轴',
  'CP-HEAD-SWEEP': '头部左右+俯仰联动', 'CP-ARMS-FULL': '双臂全幅联动',
  'CP-ARM-LEFT-FULL': '左臂联动（16/17/18）', 'CP-ARM-RIGHT-FULL': '右臂联动（13/14/15）',
  'CP-ARM-RIGHT-NO-ABD': '右臂无外展降级（13/15/19）', 'CP-ARM-LEFT-NO-ABD': '左臂无外展降级（16/18/20）',
  'CP-ARM-RIGHT-NO-FLEX': '右臂无前举降级（14/15/19）', 'CP-ARM-LEFT-NO-FLEX': '左臂无前举降级（17/18/20）',
  'CP-ARM-RIGHT-NO-ELBOW': '右臂无肘降级（13/14/19）', 'CP-ARM-LEFT-NO-ELBOW': '左臂无肘降级（16/17/20）',
  'CP-GRIPPER-RIGHT-ONLY': '右手爪单侧前抬开合', 'CP-GRIPPER-LEFT-ONLY': '左手爪单侧前抬开合',
  'CP-ARM-RIGHT-ALT': '右臂备用路线（13/15/19）', 'CP-GRIPPERS-SYNC': '双爪同步开合',
  'CP-LEGS-SQUAT-STAND': '平地闭链深蹲起立', 'CP-LEGS-SWAY-STAND': '平地闭链侧摆',
  'CP-LEGS-ROLL-YAW-SUSPENDED': '悬空分腿+偏航与踝滚转合并（1/2/6/7/8/12）',
  'CP-LEGS-ROLL-YAW-NO-LEFT-YAW': '悬空无左髋偏航合并（2/6/7/8/12）',
  'CP-LEGS-ROLL-YAW-NO-RIGHT-YAW': '悬空无右髋偏航合并（1/2/6/8/12）',
  'CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL': '悬空无左踝滚转合并（1/2/7/8/12）',
  'CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL': '悬空无右踝滚转合并（1/2/6/7/8）',
  'CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE': '悬空右腿让路偏航与踝滚转合并（J2 隔离）',
  'CP-LEGS-ROLL-YAW-LEFT-CLEARANCE': '悬空左腿让路偏航与踝滚转合并（J8 隔离）',
  'CP-LEGS-ROLL-SPREAD': '悬空分腿+双踝滚转', 'CP-LEGS-YAW-STAGED': '悬空分腿+双髋偏航',
  'CP-LEGS-PITCH-SUSPENDED': '悬空双腿大行程矢状面（3/4/5/9/10/11）',
  'CP-LEG-LEFT-PITCH-SUSPENDED': '悬空左腿大行程矢状面（3/4/5）',
  'CP-LEG-RIGHT-PITCH-SUSPENDED': '悬空右腿大行程矢状面（9/10/11）',
  'CP-LEG-LEFT-NO-HIP-PITCH': '悬空左腿无髋俯仰降级（4/5）',
  'CP-LEG-RIGHT-NO-HIP-PITCH': '悬空右腿无髋俯仰降级（10/11）',
  'CP-LEG-LEFT-NO-KNEE': '悬空左腿无膝降级（3/5）',
  'CP-LEG-RIGHT-NO-KNEE': '悬空右腿无膝降级（9/11）',
  'CP-LEG-LEFT-NO-ANKLE-PITCH': '悬空左腿无踝俯仰降级（3/4）',
  'CP-LEG-RIGHT-NO-ANKLE-PITCH': '悬空右腿无踝俯仰降级（9/10）',
  'CP-LEG-LEFT-YAW-STAGED': '悬空分腿单测左髋偏航（J1）',
  'CP-LEG-RIGHT-YAW-STAGED': '悬空分腿单测右髋偏航（J7）',
  'CP-LEG-LEFT-ROLL-SPREAD': '悬空分腿左腿滚转（2/6）',
  'CP-LEG-RIGHT-ROLL-SPREAD': '悬空分腿右腿滚转（8/12）',
  'CP-LEGS-YAW-RIGHT-CLEARANCE': '悬空右腿让路双髋偏航（J2 隔离）',
  'CP-LEGS-YAW-LEFT-CLEARANCE': '悬空左腿让路双髋偏航（J8 隔离）',
  'CP-LEGS-ANKLE-ROLL-RIGHT-CLEARANCE': '悬空右腿让路双踝滚转（J2 隔离）',
  'CP-LEGS-ANKLE-ROLL-LEFT-CLEARANCE': '悬空左腿让路双踝滚转（J8 隔离）',
  'CP-LEGS-SUSPENDED-FULL': '悬空双腿大幅度联动（草案）',
  'RP-ARMS-REFERENCE': '双臂参考姿态', 'CP-LR-SYMMETRY': '左右对称联动',
  'LG-HIP-SUSPENDED': '悬空髋关节', 'LG-KNEE-SUSPENDED': '悬空膝关节', 'LG-ANKLE-SUSPENDED': '悬空踝关节'
};

/** 按关节编号划分部位：head / arms / legs / other。 */
function caseRegion(c) {
  const ids = (c && c.jointIds) || [];
  if (!ids.length) return 'other';
  if (ids.every((id) => id >= 21 && id <= 22)) return 'head';
  if (ids.every((id) => id >= 13 && id <= 20)) return 'arms';
  if (ids.every((id) => id >= 1 && id <= 12)) return 'legs';
  return 'other';
}

function caseTitle(c) {
  return (c && (c.title || CASE_TITLES[c.testId])) || (c && c.testId) || '';
}

function recommendAlternatives(testCase, disabledIds = [], { limit = 4 } = {}) {
  const disabled = new Set((Array.isArray(disabledIds) ? disabledIds : []).map(Number)
    .filter((id) => Number.isInteger(id) && id >= 1 && id <= 22));
  if (!disabled.size) return [];
  const original = testCase || {};
  const originalIds = new Set(original.jointIds || []);
  const region = caseRegion(original);
  const candidates = [];
  for (const c of cases) {
    if (c.testId === original.testId) continue;
    if (!approved(c) && c.lifecycle !== 'simulation_checked') continue;
    const ids = c.jointIds || [];
    const sup = c.supportJointIds || [];
    if (!ids.length || ids.some((id) => disabled.has(id)) || sup.some((id) => disabled.has(id))) continue;
    let score = 0;
    const reasons = [];
    if (Array.isArray(c.alternativeFor) && c.alternativeFor.includes(original.testId)) {
      score += 80;
      reasons.push('专用备用路线');
    }
    if (approved(c)) score += 100;
    else score += 40;
    if (caseRegion(c) === region) {
      score += 25;
      reasons.push('同部位');
    }
    const overlap = ids.filter((id) => originalIds.has(id) && !disabled.has(id)).length;
    if (overlap) {
      score += 12 * overlap;
      reasons.push(`覆盖原用例健康关节 ${overlap} 个`);
    }
    if (ids.length > 1) score += 6;
    if (c.allowCommissioning) score += 4;
    score += ids.length * 2;
    candidates.push({
      score,
      entry: {
        testId: c.testId,
        title: caseTitle(c),
        jointIds: ids.slice(),
        lifecycle: c.lifecycle,
        mode: c.mode,
        allowCommissioning: c.allowCommissioning === true,
        reason: reasons.join('；') || '避开全部禁用关节的可用用例'
      }
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.entry.testId.localeCompare(b.entry.testId));
  const max = Math.max(1, Math.min(8, Number(limit) || 4));
  return candidates.slice(0, max).map((item) => item.entry);
}

function run(ctx, input = {}) {
  safety.assertActionAllowed(ctx, 'motion-preview');
  return input.testId ? prepare(input.testId, input.params) : list();
}
module.exports = {
  id: 'motion-registry',
  title: '标准运动目录及预演',
  description: '列出关节与覆盖度，生成限速轨迹和示意骨架关键帧',
  inputs: { testId: 'string', params: 'object' },
  level: 'L0',
  run,
  list,
  prepare,
  approved,
  fail,
  hash,
  computeSchematicPose,
  checkEnvelopeClearance,
  caseRegion,
  caseTitle,
  CASE_TITLES,
  recommendAlternatives
};
