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
    if (k === 'speedDegPerSec' || k === 'holdMs') {
      out[k] = v;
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
    ...(src.avoidsJointIds ? { avoidsJointIds: mapIds(src.avoidsJointIds) } : {}),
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
  avoidsJointIds = null,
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
    ...(avoidsJointIds ? { avoidsJointIds: [...avoidsJointIds].sort((a, b) => a - b) } : {}),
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
    avoidsJointIds: [14],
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
    avoidsJointIds: [13],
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
    avoidsJointIds: [15],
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
    avoidsJointIds: [20],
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
    avoidsJointIds: [9, 10, 11],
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
    avoidsJointIds: [3],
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
    avoidsJointIds: [4],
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
    avoidsJointIds: [5],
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
    avoidsJointIds: [1],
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
    avoidsJointIds: [6],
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
    avoidsJointIds: [2],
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

  const bothLegsRollSpread = makeCase({
    testId: 'CP-LEGS-ROLL-SPREAD',
    version: 2,
    jointIds: [2, 6, 8, 12],
    testedJointIds: [2, 6, 8, 12],
    clearanceJointIds: [],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 16,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 2: -20, 6: L6, 8: 20, 12: R12 },
      targetWaypoints: [
        { 2: -20, 6: 16, 8: 20, 12: -16, label: '踝侧摆第一侧' },
        { 2: -20, 6: -16, 8: 20, 12: 16, label: '踝侧摆另一侧' }
      ]
    }
  });

  const bothLegsYawStaged = makeCase({
    testId: 'CP-LEGS-YAW-STAGED',
    version: 2,
    jointIds: [1, 2, 7, 8],
    testedJointIds: [1, 7],
    clearanceJointIds: [2, 8],
    requiresSuspension: true,
    trajectorySpec: {
      maxSpeedDegPerSec: 16,
      holdMs: 320,
      returnToStart: true,
      stagingPoseDeg: { 1: 0, 2: -16, 7: 0, 8: 16 },
      targetWaypoints: [
        { 1: 26, 2: -16, 7: -26, 8: 16, label: '双髋正向旋转' },
        { 1: -26, 2: -16, 7: 26, 8: 16, label: '双髋反向旋转' }
      ]
    }
  });

  // 多故障自动排程专用拆分子路线（仅在滚转/偏航同组坏损 >=2 轴时由决策树按需调用，不进入公开目录）
  const leftYawStaged = makeCase({
    testId: 'CP-LEG-LEFT-YAW-STAGED',
    version: 2,
    jointIds: [1, 2, 8],
    testedJointIds: [1],
    clearanceJointIds: [2, 8],
    avoidsJointIds: [7],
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
    avoidsJointIds: [12],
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
    avoidsJointIds: [2],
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
    avoidsJointIds: [2],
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
    bothLegsRollSpread, bothLegsYawStaged,
    leftYawStaged, rightYawStaged,
    leftRollSpread, rightRollSpread,
    yawRightClearance, yawLeftClearance,
    ankleRollRightClearance, ankleRollLeftClearance
  ];
}

const CASE_TITLES = {
  'SJ-13': '右肩前举单轴', 'SJ-14': '右肩外展单轴', 'SJ-15': '右肘单轴',
  'SJ-16': '左肩前举单轴', 'SJ-17': '左肩外展单轴', 'SJ-18': '左肘单轴',
  'SJ-19': '右手爪单轴', 'SJ-20': '左手爪单轴',
  'SJ-21': '头部水平单轴', 'SJ-22': '头部俯仰单轴',
  'CP-HEAD-SWEEP': '头部左右+俯仰联动',
  'CP-ARMS-FULL': '双臂与双爪全幅联动',
  'CP-LEGS-STAND-FULL': '平地闭链深蹲+侧摆联动',
  'CP-ARM-LEFT-FULL': '左臂联动（16/17/18）', 'CP-ARM-RIGHT-FULL': '右臂联动（13/14/15）',
  'CP-ARM-RIGHT-NO-ABD': '右臂无外展降级（13/15/19）', 'CP-ARM-LEFT-NO-ABD': '左臂无外展降级（16/18/20）',
  'CP-ARM-RIGHT-NO-FLEX': '右臂无前举降级（14/15/19）', 'CP-ARM-LEFT-NO-FLEX': '左臂无前举降级（17/18/20）',
  'CP-ARM-RIGHT-NO-ELBOW': '右臂无肘降级（13/14/19）', 'CP-ARM-LEFT-NO-ELBOW': '左臂无肘降级（16/17/20）',
  'CP-GRIPPER-RIGHT-ONLY': '右手爪单侧前抬开合', 'CP-GRIPPER-LEFT-ONLY': '左手爪单侧前抬开合',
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
  'CP-LEGS-ANKLE-ROLL-LEFT-CLEARANCE': '悬空左腿让路双踝滚转（J8 隔离）'
};

const PLANNER_ONLY_IDS = new Set([
  'CP-GRIPPER-RIGHT-ONLY',
  'CP-GRIPPER-LEFT-ONLY',
  'CP-LEGS-ROLL-SPREAD',
  'CP-LEGS-YAW-STAGED',
  'CP-LEG-LEFT-YAW-STAGED',
  'CP-LEG-RIGHT-YAW-STAGED',
  'CP-LEG-LEFT-ROLL-SPREAD',
  'CP-LEG-RIGHT-ROLL-SPREAD',
  'CP-LEGS-YAW-RIGHT-CLEARANCE',
  'CP-LEGS-YAW-LEFT-CLEARANCE',
  'CP-LEGS-ANKLE-ROLL-RIGHT-CLEARANCE',
  'CP-LEGS-ANKLE-ROLL-LEFT-CLEARANCE'
]);

const DEFAULT_CASE_ID = 'CP-ARMS-FULL';

const PRIMARY_ORDER = new Map([
  ['CP-HEAD-SWEEP', 10],
  ['CP-ARMS-FULL', 20],
  ['CP-LEGS-STAND-FULL', 30],
  ['CP-LEGS-ROLL-YAW-SUSPENDED', 40],
  ['CP-LEGS-PITCH-SUSPENDED', 50]
]);

const CASE_CATALOG_META = {
  'CP-HEAD-SWEEP': {
    hwStatus: 'dual_hw',
    note: '检测头部左右转动与上下点头',
    speedSummary: '20°/s'
  },
  'CP-ARMS-FULL': {
    hwStatus: 'sim',
    note: '检测双臂摆动、屈肘、侧展与双爪开合',
    speedSummary: '臂 20°/s · 爪 18°/s'
  },
  'CP-LEGS-STAND-FULL': {
    hwStatus: 'sim',
    note: '平地检测双腿起身、下蹲与左右侧摆',
    speedSummary: '深蹲 18°/s · 侧摆 6°/s'
  },
  'CP-LEGS-ROLL-YAW-SUSPENDED': {
    hwStatus: 'gen2_hw',
    note: '悬空检测双脚左右拧转与脚踝侧翻',
    speedSummary: '17°/s'
  },
  'CP-LEGS-PITCH-SUSPENDED': {
    hwStatus: 'gen2_hw',
    isSuspendedSpecial: true,
    note: '悬空检测双腿大幅屈伸',
    usageHint: '与平地双腿二选一，日常一般不用跑',
    speedSummary: '22°/s'
  },
  'CP-ARM-RIGHT-FULL': { hwStatus: 'sim', avoidsJointIds: [16, 17, 18], note: '左臂坏了，单独检测右臂', speedSummary: '22°/s' },
  'CP-ARM-LEFT-FULL': { hwStatus: 'sim', avoidsJointIds: [13, 14, 15], note: '右臂坏了，单独检测左臂', speedSummary: '22°/s' },
  'CP-ARM-RIGHT-NO-ABD': { hwStatus: 'gen2_hw', note: '右肩侧向平举坏了', speedSummary: '10°/s' },
  'CP-ARM-LEFT-NO-ABD': { hwStatus: 'sim', note: '左肩侧向平举坏了', speedSummary: '10°/s' },
  'CP-ARM-RIGHT-NO-FLEX': { hwStatus: 'gen2_hw', note: '右肩前后摆动坏了', speedSummary: '10°/s' },
  'CP-ARM-LEFT-NO-FLEX': { hwStatus: 'sim', note: '左肩前后摆动坏了', speedSummary: '10°/s' },
  'CP-ARM-RIGHT-NO-ELBOW': { hwStatus: 'gen2_hw', note: '右肘弯曲坏了', speedSummary: '10°/s' },
  'CP-ARM-LEFT-NO-ELBOW': { hwStatus: 'sim', note: '左肘弯曲坏了', speedSummary: '10°/s' },
  'CP-GRIPPER-RIGHT-ONLY': { hwStatus: 'gen2_hw', note: '左手爪坏了，单独检测右手爪', speedSummary: '15°/s' },
  'CP-GRIPPER-LEFT-ONLY': { hwStatus: 'sim', note: '右手爪坏了，单独检测左手爪', speedSummary: '15°/s' },
  'CP-LEG-LEFT-PITCH-SUSPENDED': { hwStatus: 'sim', note: '右腿屈伸坏了，悬空单测左腿', speedSummary: '22°/s' },
  'CP-LEG-RIGHT-PITCH-SUSPENDED': { hwStatus: 'sim', note: '左腿屈伸坏了，悬空单测右腿', speedSummary: '22°/s' },
  'CP-LEG-LEFT-NO-HIP-PITCH': { hwStatus: 'sim', note: '左大腿前后摆动坏了', speedSummary: '22°/s' },
  'CP-LEG-RIGHT-NO-HIP-PITCH': { hwStatus: 'sim', note: '右大腿前后摆动坏了', speedSummary: '22°/s' },
  'CP-LEG-LEFT-NO-KNEE': { hwStatus: 'sim', note: '左膝弯曲坏了', speedSummary: '20°/s' },
  'CP-LEG-RIGHT-NO-KNEE': { hwStatus: 'sim', note: '右膝弯曲坏了', speedSummary: '20°/s' },
  'CP-LEG-LEFT-NO-ANKLE-PITCH': { hwStatus: 'sim', note: '左脚踝上下勾压坏了', speedSummary: '20°/s' },
  'CP-LEG-RIGHT-NO-ANKLE-PITCH': { hwStatus: 'sim', note: '右脚踝上下勾压坏了', speedSummary: '20°/s' },
  'CP-LEGS-ROLL-YAW-NO-LEFT-YAW': { hwStatus: 'sim', note: '左脚左右拧转坏了', speedSummary: '17°/s' },
  'CP-LEGS-ROLL-YAW-NO-RIGHT-YAW': { hwStatus: 'sim', note: '右脚左右拧转坏了', speedSummary: '17°/s' },
  'CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL': { hwStatus: 'sim', note: '左脚踝左右侧翻坏了', speedSummary: '17°/s' },
  'CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL': { hwStatus: 'sim', note: '右脚踝左右侧翻坏了', speedSummary: '17°/s' },
  'CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE': { hwStatus: 'gen2_hw', note: '左大腿向外分开坏了', speedSummary: '14°/s' },
  'CP-LEGS-ROLL-YAW-LEFT-CLEARANCE': { hwStatus: 'sim', note: '右大腿向外分开坏了', speedSummary: '14°/s' },
  'SJ-13': { hwStatus: 'sim', note: '单独检测右肩前后摆动', speedSummary: '15°/s' },
  'SJ-14': { hwStatus: 'sim', note: '单独检测右肩侧向平举', speedSummary: '15°/s' },
  'SJ-15': { hwStatus: 'sim', note: '单独检测右肘弯曲', speedSummary: '15°/s' },
  'SJ-16': { hwStatus: 'sim', note: '单独检测左肩前后摆动', speedSummary: '15°/s' },
  'SJ-17': { hwStatus: 'sim', note: '单独检测左肩侧向平举', speedSummary: '15°/s' },
  'SJ-18': { hwStatus: 'sim', note: '单独检测左肘弯曲', speedSummary: '15°/s' },
  'SJ-19': { hwStatus: 'sim', note: '单独检测右手爪开合', speedSummary: '15°/s' },
  'SJ-20': { hwStatus: 'sim', note: '单独检测左手爪开合', speedSummary: '15°/s' },
  'SJ-21': { hwStatus: 'sim', note: '单独检测头部左右转动', speedSummary: '15°/s' },
  'SJ-22': { hwStatus: 'sim', note: '单独检测头部上下点头', speedSummary: '15°/s' }
};

function resolveCatalogGroup(c) {
  if (PRIMARY_ORDER.has(c.testId)) return 'primary';
  if (PLANNER_ONLY_IDS.has(c.testId)) return 'planner_only';
  if (c.mode === 'single_axis') return 'single_upper';
  const region = caseRegion(c);
  if (region === 'arms') return 'degraded_arm';
  if (region === 'legs') return 'degraded_leg';
  return 'planner_only';
}

function buildSegments(c, { amplitudeDeg, speedDegPerSec, scale }) {
  const spec = c.trajectorySpec;
  const { targetWaypoints, stagingPoseDeg = null } = spec;
  const axes = c.jointIds.map(id => joints[id - 1]);
  const map = fn => Object.fromEntries(axes.map((j, i) => [j.id, fn(j, i)]));
  const init = map(j => j.initPoseDeg);
  const base = stagingPoseDeg ? map(({ id }) => stagingPoseDeg[id]) : init;

  const validateSegSpeed = raw => {
    if (raw === undefined || raw === null) return speedDegPerSec;
    if (!Number.isFinite(raw) || raw < 2 || raw > spec.maxSpeedDegPerSec) fail('LIMIT_EXCEEDED', 400);
    const eff = Math.min(speedDegPerSec, raw);
    if (axes.some(j => eff > j.maxSpeedDegPerSec)) fail('LIMIT_EXCEEDED', 400);
    return eff;
  };
  const validateSegHold = raw => {
    const val = raw === undefined || raw === null ? spec.holdMs : raw;
    if (!Number.isInteger(val) || val < 0 || val % 20 !== 0) fail('INVALID_PARAMS', 400);
    return val;
  };

  const segments = [];
  if (targetWaypoints) {
    if (stagingPoseDeg) {
      segments.push({
        targets: base,
        phase: 'staging',
        label: '进入准备姿态',
        speedDegPerSec: validateSegSpeed(spec.stagingSpeedDegPerSec),
        holdMs: validateSegHold(spec.stagingHoldMs)
      });
    }
    let lastSegSpeed = speedDegPerSec;
    let lastSegHoldMs = validateSegHold(spec.holdMs);
    for (let i = 0; i < targetWaypoints.length; i++) {
      const wp = targetWaypoints[i];
      for (const { id } of axes) {
        if (!Number.isFinite(wp[id])) fail('INVALID_PARAMS', 400);
      }
      const segSpeed = validateSegSpeed(wp.speedDegPerSec);
      const segHoldMs = validateSegHold(wp.holdMs);
      segments.push({
        targets: map(({ id }) => base[id] + scale * (wp[id] - base[id])),
        phase: 'sweep',
        label: wp.label || `动作 ${i + 1}`,
        speedDegPerSec: segSpeed,
        holdMs: segHoldMs
      });
      lastSegSpeed = segSpeed;
      lastSegHoldMs = segHoldMs;
    }
    if (stagingPoseDeg) {
      segments.push({
        targets: base,
        phase: 'return-to-staging',
        label: '回到准备姿态',
        speedDegPerSec: validateSegSpeed(spec.returnSpeedDegPerSec),
        holdMs: validateSegHold(spec.returnHoldMs)
      });
      segments.push({
        targets: init,
        phase: 'return-to-init',
        label: '回到初始姿态',
        speedDegPerSec: validateSegSpeed(spec.returnSpeedDegPerSec),
        holdMs: validateSegHold(spec.returnHoldMs)
      });
    } else {
      // 无独立准备姿态时，自动回位段继承末尾段速与保持时间（如平地侧摆回正保持 6°/s、600ms）
      segments.push({
        targets: init,
        phase: 'return-to-init',
        label: '回到初始姿态',
        speedDegPerSec: spec.returnSpeedDegPerSec !== undefined ? validateSegSpeed(spec.returnSpeedDegPerSec) : lastSegSpeed,
        holdMs: spec.returnHoldMs !== undefined ? validateSegHold(spec.returnHoldMs) : lastSegHoldMs
      });
    }
  } else {
    const defaultHold = validateSegHold(spec.holdMs);
    for (let i = 0; i < spec.waypoints.length; i++) {
      const factors = spec.waypoints[i];
      const isLast = i === spec.waypoints.length - 1;
      segments.push({
        targets: map((j, idx) => j.initPoseDeg + amplitudeDeg * factors[idx]),
        phase: isLast ? 'return-to-init' : 'sweep',
        label: isLast ? '回到初始姿态' : `动作 ${i + 1}`,
        speedDegPerSec,
        holdMs: defaultHold
      });
    }
  }
  return { axes, init, base, segments };
}

function computeDefaultDurationSec(c) {
  const spec = c.trajectorySpec;
  const { axes, init, segments } = buildSegments(c, {
    amplitudeDeg: spec.amplitudeDeg,
    speedDegPerSec: spec.maxSpeedDegPerSec,
    scale: 1
  });
  let from = init;
  let totalSteps = 0;
  for (const seg of segments) {
    const distance = Math.max(...axes.map(({ id }) => Math.abs(seg.targets[id] - from[id])));
    const steps = Math.ceil(75 * distance / seg.speedDegPerSec);
    totalSteps += steps + seg.holdMs / 20;
    from = seg.targets;
  }
  return Number((totalSteps / 50).toFixed(2));
}

function enrichCase(c, idx) {
  let testedJointIds = Array.isArray(c.testedJointIds) ? [...c.testedJointIds] : [...c.jointIds];
  let clearanceJointIds = Array.isArray(c.clearanceJointIds) ? [...c.clearanceJointIds] : [];
  let supportJointIds = Array.isArray(c.supportJointIds) ? [...c.supportJointIds] : [];
  if (c.supportProfile === 'flat_ground_standing_guarded' && supportJointIds.length === 0) {
    supportJointIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  }
  const catalogGroup = resolveCatalogGroup(c);
  const groupBaseOrder = { primary: 0, degraded_arm: 100, degraded_leg: 200, single_upper: 300, planner_only: 900 }[catalogGroup] ?? 900;
  const catalogOrder = PRIMARY_ORDER.has(c.testId)
    ? PRIMARY_ORDER.get(c.testId)
    : groupBaseOrder + (c.mode === 'single_axis' ? c.jointIds[0] : idx + 1);
  const meta = CASE_CATALOG_META[c.testId] || {};
  const avoidsJointIds = Array.isArray(c.avoidsJointIds)
    ? [...c.avoidsJointIds]
    : (Array.isArray(meta.avoidsJointIds) ? [...meta.avoidsJointIds] : []);
  const durationSec = computeDefaultDurationSec(c);
  const defaultSpeed = c.trajectorySpec.maxSpeedDegPerSec;
  const jointMeta = c.jointIds && c.jointIds.length ? joints[c.jointIds[0] - 1] : null;
  const note = meta.note || (c.mode === 'single_axis'
    ? `单独检测${(jointMeta && (jointMeta.label || jointMeta.name)) || ('J' + c.jointIds[0])}`
    : (CASE_TITLES[c.testId] || c.testId));
  return {
    ...c,
    title: c.title || CASE_TITLES[c.testId] || c.testId,
    testedJointIds,
    clearanceJointIds,
    supportJointIds,
    ...(avoidsJointIds.length ? { avoidsJointIds } : {}),
    catalogGroup,
    catalogOrder,
    durationSec,
    hwStatus: meta.hwStatus || 'sim',
    note,
    speedSummary: meta.speedSummary || `${defaultSpeed}°/s`,
    ...(meta.isSuspendedSpecial ? { isSuspendedSpecial: true } : {}),
    ...(meta.usageHint ? { usageHint: meta.usageHint } : {})
  };
}

const allCases = [...baseCases, ...buildDegradedCases()]
  .map((c, idx) => enrichCase(c, idx))
  .sort((a, b) => a.catalogOrder - b.catalogOrder || a.testId.localeCompare(b.testId));

const catalogCases = allCases.filter(c => c.catalogGroup !== 'planner_only');
const plannerCases = allCases.filter(c => c.catalogGroup === 'planner_only');
const executableCaseMap = new Map(allCases.map(c => [c.testId, c]));

const CATALOG_GROUPS = [
  { key: 'primary', label: '标准验机', count: catalogCases.filter(c => c.catalogGroup === 'primary').length },
  { key: 'degraded_arm', label: '手臂降级', count: catalogCases.filter(c => c.catalogGroup === 'degraded_arm').length },
  { key: 'degraded_leg', label: '腿部降级', count: catalogCases.filter(c => c.catalogGroup === 'degraded_leg').length },
  { key: 'single_upper', label: '上肢单轴', count: catalogCases.filter(c => c.catalogGroup === 'single_upper').length }
];

function getCase(testId) {
  return executableCaseMap.get(testId) || null;
}

function allExecutableCases() {
  return allCases;
}

function list() {
  const count = items => new Set(items.flatMap(c => c.testedJointIds || c.jointIds)).size;
  const accepted = allCases.filter(approved);
  const commissionable = allCases.filter(c => approved(c) || (c.lifecycle === 'simulation_checked' && c.allowCommissioning));
  return {
    joints,
    cases: catalogCases,
    defaultCaseId: DEFAULT_CASE_ID,
    catalogGroups: CATALOG_GROUPS,
    plannerOnlyCount: plannerCases.length,
    mirrorPairs,
    mappingVersion: version,
    coverage: {
      structureCoverage: new Set(joints.map(j => j.id)).size / 22,
      definitionCoverage: count(allCases) / 22,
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

function prepareCase(c, params = {}) {
  if (!c) fail('UNKNOWN_TEST', 404);
  const testId = c.testId;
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
  const { init, segments } = buildSegments(c, { amplitudeDeg, speedDegPerSec, scale });
  const phaseTimeline = [];
  let from = init;
  const timeoutMarginSec = 12;
  const maxSteps = (120 - timeoutMarginSec) * 50;
  const samples = [];
  const holds = [];
  function push(targets, stepSpeedLimit) {
    const prev = samples.at(-1);
    for (const { id } of axes) {
      const [lo, hi] = softLimits[id];
      if (!(lo < targets[id] && targets[id] < hi)) fail('LIMIT_EXCEEDED', 400);
      if (prev && Math.abs(targets[id] - prev.targets[id]) * 50 > stepSpeedLimit + 1e-7)
        fail('SPEED_EXCEEDED', 400);
    }
    samples.push({ t: samples.length / 50, targets });
  }
  push(init, speedDegPerSec);
  for (const [index, seg] of segments.entries()) {
    const { targets: to, phase, label, speedDegPerSec: segSpeed, holdMs: segHoldMs } = seg;
    const startSec = samples.at(-1).t;
    const distance = Math.max(...axes.map(({ id }) => Math.abs(to[id] - from[id])));
    const steps = Math.ceil(75 * distance / segSpeed);
    if (!Number.isFinite(steps) || samples.length - 1 + steps + segHoldMs / 20 > maxSteps)
      fail('LIMIT_EXCEEDED', 400);
    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      push(map(({ id }) => from[id] + (to[id] - from[id]) * u * u * (3 - 2 * u)), segSpeed);
    }
    const start = samples.at(-1).t;
    for (let k = 0; k < segHoldMs / 20; k++) push(to, segSpeed);
    holds.push({ start, end: samples.at(-1).t, targets: to });
    phaseTimeline.push({
      index,
      phase,
      label,
      startSec,
      reachSec: start,
      holdEndSec: samples.at(-1).t,
      speedDegPerSec: segSpeed,
      holdMs: segHoldMs,
      targets: to
    });
    from = to;
  }
  const metadata = {
    phaseTimeline,
    kinematicConstraint: c.kinematicConstraint ?? null,
    stagingPoseDeg,
    scale,
    testedJointIds: c.testedJointIds || c.jointIds,
    clearanceJointIds: c.clearanceJointIds || [],
    supportJointIds: c.supportJointIds || [],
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

function prepare(testId, params = {}) {
  return prepareCase(getCase(testId), params);
}
/* --------------------------- 备用用例推荐（避开坏损关节） --------------------------- */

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
  for (const c of allCases) {
    if (c.testId === original.testId) continue;
    if (!approved(c) && c.lifecycle !== 'simulation_checked') continue;
    if (region !== 'other' && caseRegion(c) !== region) continue;
    const ids = c.jointIds || [];
    const sup = c.supportJointIds || [];
    if (!ids.length || ids.some((id) => disabled.has(id)) || sup.some((id) => disabled.has(id))) continue;
    let score = 0;
    const reasons = [];
    if (Array.isArray(c.avoidsJointIds) && c.avoidsJointIds.some((id) => disabled.has(id))) {
      score += 80;
      reasons.push('专用降级路线');
    } else if (Array.isArray(c.alternativeFor) && c.alternativeFor.includes(original.testId)) {
      score += 80;
      reasons.push('专用备用路线');
    }
    if (approved(c)) score += 100;
    else score += 40;
    if (caseRegion(c) === region) {
      score += 25;
      reasons.push('同部位');
    }
    if (c.catalogGroup !== 'planner_only') score += 8;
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
  getCase,
  allExecutableCases,
  prepare,
  prepareCase,
  approved,
  fail,
  hash,
  computeSchematicPose,
  checkEnvelopeClearance,
  caseRegion,
  caseTitle,
  CASE_TITLES,
  CATALOG_GROUPS,
  DEFAULT_CASE_ID,
  recommendAlternatives
};
