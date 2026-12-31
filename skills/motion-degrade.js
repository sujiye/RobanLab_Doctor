'use strict';
/**
 * motion-degrade —— 联动动作中间关节损坏降级决策树引擎。
 *
 * 职责：
 *   1) 根据本机 disabledJointIds 与支撑模式（standing / suspended / ground_then_suspended）
 *      输出确定性、避碰安全的标准/降级验机步骤与完整决策路径；
 *   2) 当任意联动用例命中 409 JOINT_DISABLED 时，自动返回可直接切换预演的替代用例清单。
 */

const registry = require('./motion-registry');

const ALL_JOINTS = Array.from({ length: 22 }, (_, i) => i + 1);
const VALID_SUPPORT_MODES = ['standing', 'suspended', 'ground_then_suspended'];

function caseById(testId) {
  return registry.getCase(testId);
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
    title: registry.caseTitle(c) || c.testId,
    catalogGroup: c.catalogGroup,
    durationSec: c.durationSec,
    jointIds: [...c.jointIds],
    testedJointIds: [...(c.testedJointIds || c.jointIds)],
    clearanceJointIds: [...(c.clearanceJointIds || [])],
    supportJointIds: [...(c.supportJointIds || [])],
    requiresSuspension: c.requiresSuspension,
    supportProfile: c.supportProfile,
    degraded,
    recommendedParams: defaultParams,
    decisionReason: reason,
    ...(c.usageHint ? { usageHint: c.usageHint } : {}),
    ...(degraded ? { clearanceNotice: '执行前现场目视确认已隔离关节处于安全静止位且运动路径无碰撞风险。' } : {}),
    ...(note ? { note } : {})
  };
}

function planHead(disabledSet) {
  const d21 = disabledSet.has(21);
  const d22 = disabledSet.has(22);
  const steps = [];
  const manualOrRepair = [];
  let branch = '';
  let reason = '';
  if (!d21 && !d22) {
    branch = 'head_full';
    reason = '头部双轴正常，执行标准转头与俯仰联动。';
    steps.push(makeStep('CP-HEAD-SWEEP', 'head', reason));
  } else if (d21 && !d22) {
    branch = 'head_no_pan';
    reason = 'J21（头部水平）已隔离，降级单轴检测 J22（头部俯仰）。';
    steps.push(makeStep('SJ-22', 'head', reason, { degraded: true }));
  } else if (!d21 && d22) {
    branch = 'head_no_tilt';
    reason = 'J22（头部俯仰）已隔离，降级单轴检测 J21（头部水平）。';
    steps.push(makeStep('SJ-21', 'head', reason, { degraded: true }));
  } else {
    branch = 'head_all_disabled';
    reason = '头部 21、22 号均已隔离，跳过头部检测。';
  }
  return {
    steps,
    manualOrRepair,
    node: { group: 'head', branch, disabled: [21, 22].filter(id => disabledSet.has(id)), reason, steps: steps.map(s => s.testId) }
  };
}

function planSingleArm(side, disabledSet) {
  const isRight = side === 'right';
  const flex = isRight ? 13 : 16;
  const abd = isRight ? 14 : 17;
  const elbow = isRight ? 15 : 18;
  const grip = isRight ? 19 : 20;
  const sideZh = isRight ? '右臂' : '左臂';
  const sideEn = isRight ? 'RIGHT' : 'LEFT';
  const group = isRight ? 'right_arm' : 'left_arm';

  const df = disabledSet.has(flex);
  const da = disabledSet.has(abd);
  const de = disabledSet.has(elbow);
  const dg = disabledSet.has(grip);
  const armFaults = [flex, abd, elbow].filter(id => disabledSet.has(id));
  const allFaults = [flex, abd, elbow, grip].filter(id => disabledSet.has(id));
  const steps = [];
  const manualOrRepair = [];
  let branch = '';
  let reason = '';

  if (armFaults.length === 0) {
    branch = `${group}_full`;
    reason = dg
      ? `${sideZh}三轴正常，手爪 J${grip} 已隔离，执行${sideZh}完整联动。`
      : `${sideZh}肩肘正常，执行${sideZh}完整联动。`;
    steps.push(makeStep(`CP-ARM-${sideEn}-FULL`, group, reason, { degraded: dg }));
    if (!dg) {
      const gReason = `${sideZh}手爪正常，执行单侧前抬开爪检测。`;
      steps.push(makeStep(`CP-GRIPPER-${sideEn}-ONLY`, group, gReason, { degraded: true }));
    }
  } else if (armFaults.length === 1) {
    if (da && !dg) {
      branch = `${group}_no_abd`;
      reason = `J${abd}（${sideZh}肩外展）已隔离，改用 J${flex} 前举离开躯干后检测肘部与手爪。`;
      steps.push(makeStep(`CP-ARM-${sideEn}-NO-ABD`, group, reason, { degraded: true }));
    } else if (da && dg) {
      branch = `${group}_no_abd_no_grip`;
      reason = `J${abd} 与手爪 J${grip} 已隔离，降级单轴检测健康肩前举 J${flex} 与肘部 J${elbow}。`;
      steps.push(makeStep(`SJ-${flex}`, group, reason, { degraded: true }));
      steps.push(makeStep(`SJ-${elbow}`, group, reason, { degraded: true }));
    } else if (df && !dg) {
      branch = `${group}_no_flex`;
      reason = `J${flex}（${sideZh}肩前举）已隔离，改用 J${abd} 侧展离开大腿后检测肘部与手爪。`;
      steps.push(makeStep(`CP-ARM-${sideEn}-NO-FLEX`, group, reason, { degraded: true }));
    } else if (df && dg) {
      branch = `${group}_no_flex_no_grip`;
      reason = `J${flex} 与手爪 J${grip} 已隔离，降级单轴检测外展 J${abd}（限幅 20°）与肘部 J${elbow}。`;
      steps.push(makeStep(`SJ-${abd}`, group, reason, { degraded: true, params: { amplitudeDeg: 20, speedDegPerSec: 15 } }));
      steps.push(makeStep(`SJ-${elbow}`, group, reason, { degraded: true }));
    } else if (de && !dg) {
      branch = `${group}_no_elbow`;
      reason = `J${elbow}（${sideZh}肘）已隔离，保持 J${abd} 侧展预备位检测肩部与手爪。`;
      steps.push(makeStep(`CP-ARM-${sideEn}-NO-ELBOW`, group, reason, { degraded: true }));
    } else {
      branch = `${group}_no_elbow_no_grip`;
      reason = `J${elbow} 与手爪 J${grip} 已隔离，降级单轴检测肩前举 J${flex} 与肩外展 J${abd}。`;
      steps.push(makeStep(`SJ-${flex}`, group, reason, { degraded: true }));
      steps.push(makeStep(`SJ-${abd}`, group, reason, { degraded: true, params: { amplitudeDeg: 20, speedDegPerSec: 15 } }));
    }
  } else {
    // 同臂 >=2 个肩/肘关节损坏：优先对具备净空的剩余轴提供受控小幅单轴，多轴坏损直接标记建议报修换机
    const healthy = [flex, abd, elbow, grip].filter(id => !disabledSet.has(id));
    branch = `${group}_multi_fault`;
    if (healthy.length === 0) {
      reason = `${sideZh}全部关节均已隔离，建议报修换机。`;
    } else if (df && da) {
      reason = `${sideZh}肩前举 J${flex} 与外展 J${abd} 同时损坏，无法自动避让躯干与大腿，建议报修换机；如需核验剩余轴需人工确认侧方净空后单轴测试。`;
      for (const id of healthy) {
        manualOrRepair.push({ jointId: id, group, action: 'repair_or_manual_clearance', reason });
      }
    } else {
      reason = `${sideZh}存在多轴硬件故障（${armFaults.map(j => 'J' + j).join('、')}），建议报修换机；其余健康轴降级为单轴点测。`;
      for (const id of healthy) {
        const params = id === abd
          ? { amplitudeDeg: 15, speedDegPerSec: 10 }
          : { amplitudeDeg: 12, speedDegPerSec: 10 };
        steps.push(makeStep(`SJ-${id}`, group, reason, { degraded: true, params }));
      }
    }
  }

  return {
    steps,
    manualOrRepair,
    node: { group, branch, disabled: allFaults, reason, steps: steps.map(s => s.testId) }
  };
}

function planArms(disabledSet) {
  const armAll = [13, 14, 15, 16, 17, 18, 19, 20];
  const anyArmFault = armAll.some(id => disabledSet.has(id));
  if (!anyArmFault) {
    const sArms = makeStep('CP-ARMS-FULL', 'arms', '双臂与双爪 8 轴正常，执行双臂与双爪合并全幅联动。');
    return {
      steps: [sArms],
      manualOrRepair: [],
      nodes: [{
        group: 'arms',
        branch: 'arms_full',
        disabled: [],
        reason: '双臂与双爪 8 轴全部正常，单步执行合并版 CP-ARMS-FULL。',
        steps: [sArms.testId]
      }]
    };
  }
  const right = planSingleArm('right', disabledSet);
  const left = planSingleArm('left', disabledSet);
  return {
    steps: [...left.steps, ...right.steps],
    manualOrRepair: [...left.manualOrRepair, ...right.manualOrRepair],
    nodes: [left.node, right.node]
  };
}

function planSuspendedLegPitchSide(side, disabledSet) {
  const isLeft = side === 'left';
  const hip = isLeft ? 3 : 9;
  const knee = isLeft ? 4 : 10;
  const ankle = isLeft ? 5 : 11;
  const sideZh = isLeft ? '左腿' : '右腿';
  const sideEn = isLeft ? 'LEFT' : 'RIGHT';
  const group = isLeft ? 'left_leg_pitch' : 'right_leg_pitch';
  const faults = [hip, knee, ankle].filter(id => disabledSet.has(id));
  const healthy = [hip, knee, ankle].filter(id => !disabledSet.has(id));
  const steps = [];
  const manualOrRepair = [];
  let branch = '';
  let reason = '';

  if (faults.length === 0) {
    branch = `${group}_full`;
    reason = `悬空态${sideZh}矢状面三轴正常，依次检测髋、膝、踝。`;
    steps.push(makeStep(`CP-LEG-${sideEn}-PITCH-SUSPENDED`, group, reason, { degraded: true }));
  } else if (faults.length === 1) {
    if (disabledSet.has(hip)) {
      branch = `${group}_no_hip`;
      reason = `J${hip}（${sideZh}髋俯仰）已隔离，悬空态降级检测膝关节 J${knee} 与踝俯仰 J${ankle}。`;
      steps.push(makeStep(`CP-LEG-${sideEn}-NO-HIP-PITCH`, group, reason, { degraded: true }));
    } else if (disabledSet.has(knee)) {
      branch = `${group}_no_knee`;
      reason = `J${knee}（${sideZh}膝）已隔离，悬空态降级为定膝限幅摆髋 J${hip} 与踝俯仰 J${ankle}。`;
      steps.push(makeStep(`CP-LEG-${sideEn}-NO-KNEE`, group, reason, { degraded: true }));
    } else {
      branch = `${group}_no_ankle`;
      reason = `J${ankle}（${sideZh}踝俯仰）已隔离，悬空态降级检测髋俯仰 J${hip} 与膝关节 J${knee}。`;
      steps.push(makeStep(`CP-LEG-${sideEn}-NO-ANKLE-PITCH`, group, reason, { degraded: true }));
    }
  } else {
    branch = `${group}_multi_fault`;
    reason = `${sideZh}矢状面存在多轴故障（${faults.map(j => 'J' + j).join('、')}），建议报修换机。`;
    for (const id of healthy) {
      manualOrRepair.push({ jointId: id, group, action: 'repair_or_manual_clearance', reason });
    }
  }

  return {
    steps,
    manualOrRepair,
    node: { group, branch, disabled: faults, reason, steps: steps.map(s => s.testId) }
  };
}

function planSuspendedLegs(disabledSet) {
  const steps = [];
  const manualOrRepair = [];
  const nodes = [];

  // A) 矢状面 3,4,5 / 9,10,11
  const pitchJoints = [3, 4, 5, 9, 10, 11];
  if (pitchJoints.every(id => !disabledSet.has(id))) {
    const reason = '悬空态双腿矢状面 6 轴正常，执行双腿同步摆髋、屈膝与踝俯仰检测。';
    const s = makeStep('CP-LEGS-PITCH-SUSPENDED', 'legs_pitch', reason);
    steps.push(s);
    nodes.push({ group: 'legs_pitch', branch: 'legs_pitch_full', disabled: [], reason, steps: [s.testId] });
  } else {
    const left = planSuspendedLegPitchSide('left', disabledSet);
    const right = planSuspendedLegPitchSide('right', disabledSet);
    steps.push(...left.steps, ...right.steps);
    manualOrRepair.push(...left.manualOrRepair, ...right.manualOrRepair);
    nodes.push(left.node, right.node);
  }

  // B) 滚转与偏航 1,2,6 / 7,8,12（核心避碰轴为 J2、J8；方案 B 合并一次分腿连测偏航与踝滚转）
  const d1 = disabledSet.has(1), d2 = disabledSet.has(2), d6 = disabledSet.has(6);
  const d7 = disabledSet.has(7), d8 = disabledSet.has(8), d12 = disabledSet.has(12);
  const rollYawDisabled = [1, 2, 6, 7, 8, 12].filter(id => disabledSet.has(id));

  if (!d2 && !d8) {
    // 双侧髋滚转正常，可稳定外展分腿 ±20° 避碰
    if (!d1 && !d7 && !d6 && !d12) {
      const reason = '悬空态滚转与偏航 6 轴正常，一次分腿（±20°）连续检测双髋偏航（±26°）与双踝滚转（±16°）。';
      const s = makeStep('CP-LEGS-ROLL-YAW-SUSPENDED', 'legs_roll_yaw', reason);
      steps.push(s);
      nodes.push({ group: 'legs_roll_yaw', branch: 'legs_roll_yaw_full', disabled: [], reason, steps: [s.testId] });
    } else if (d1 && !d7 && !d6 && !d12) {
      const reason = 'J1（左髋偏航）已隔离，一次分腿合并检测右髋偏航 J7、双髋外展与双踝滚转。';
      const s = makeStep('CP-LEGS-ROLL-YAW-NO-LEFT-YAW', 'legs_roll_yaw', reason, { degraded: true });
      steps.push(s);
      nodes.push({ group: 'legs_roll_yaw', branch: 'legs_roll_yaw_no_l_yaw', disabled: [1], reason, steps: [s.testId] });
    } else if (!d1 && d7 && !d6 && !d12) {
      const reason = 'J7（右髋偏航）已隔离，一次分腿合并检测左髋偏航 J1、双髋外展与双踝滚转。';
      const s = makeStep('CP-LEGS-ROLL-YAW-NO-RIGHT-YAW', 'legs_roll_yaw', reason, { degraded: true });
      steps.push(s);
      nodes.push({ group: 'legs_roll_yaw', branch: 'legs_roll_yaw_no_r_yaw', disabled: [7], reason, steps: [s.testId] });
    } else if (d6 && !d12 && !d1 && !d7) {
      const reason = 'J6（左踝滚转）已隔离，一次分腿合并检测双髋偏航、双髋外展与右踝滚转 J12。';
      const s = makeStep('CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL', 'legs_roll_yaw', reason, { degraded: true });
      steps.push(s);
      nodes.push({ group: 'legs_roll_yaw', branch: 'legs_roll_yaw_no_l_ankle', disabled: [6], reason, steps: [s.testId] });
    } else if (!d6 && d12 && !d1 && !d7) {
      const reason = 'J12（右踝滚转）已隔离，一次分腿合并检测双髋偏航、双髋外展与左踝滚转 J6。';
      const s = makeStep('CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL', 'legs_roll_yaw', reason, { degraded: true });
      steps.push(s);
      nodes.push({ group: 'legs_roll_yaw', branch: 'legs_roll_yaw_no_r_ankle', disabled: [12], reason, steps: [s.testId] });
    } else {
      // 多轴故障分支（J2、J8 正常但偏航/踝滚转组合缺失 >= 2 轴）：回退至分项安全轨迹
      if (!d6 && !d12) {
        const reason = '滚转 4 轴正常，先外展分腿至 ±20° 后同步检测双踝滚转。';
        const s = makeStep('CP-LEGS-ROLL-SPREAD', 'legs_roll', reason, { degraded: true });
        steps.push(s);
        nodes.push({ group: 'legs_roll', branch: 'legs_roll_full', disabled: [], reason, steps: [s.testId] });
      } else if (!d6 && d12) {
        const reason = 'J12（右踝滚转）已隔离，双髋分腿后降级检测左腿滚转（J2、J6）。';
        const s = makeStep('CP-LEG-LEFT-ROLL-SPREAD', 'legs_roll', reason, { degraded: true });
        steps.push(s);
        nodes.push({ group: 'legs_roll', branch: 'legs_roll_no_r_ankle', disabled: [12], reason, steps: [s.testId] });
      } else if (d6 && !d12) {
        const reason = 'J6（左踝滚转）已隔离，双髋分腿后降级检测右腿滚转（J8、J12）。';
        const s = makeStep('CP-LEG-RIGHT-ROLL-SPREAD', 'legs_roll', reason, { degraded: true });
        steps.push(s);
        nodes.push({ group: 'legs_roll', branch: 'legs_roll_no_l_ankle', disabled: [6], reason, steps: [s.testId] });
      } else {
        const reason = '双踝滚转（J6、J12）均已隔离，J2、J8 通过偏航分腿姿态或人工核验覆盖。';
        nodes.push({ group: 'legs_roll', branch: 'legs_roll_both_ankles_disabled', disabled: [6, 12], reason, steps: [] });
      }

      if (!d1 && !d7) {
        const reason = '悬空态双髋分腿（±16°）后同步检测 J1、J7 髋偏航（±26°）。';
        const s = makeStep('CP-LEGS-YAW-STAGED', 'legs_yaw', reason, { degraded: true });
        steps.push(s);
        nodes.push({ group: 'legs_yaw', branch: 'legs_yaw_full', disabled: [], reason, steps: [s.testId] });
      } else if (!d1 && d7) {
        const reason = 'J7（右髋偏航）已隔离，双髋分腿后降级检测左髋偏航 J1。';
        const s = makeStep('CP-LEG-LEFT-YAW-STAGED', 'legs_yaw', reason, { degraded: true });
        steps.push(s);
        nodes.push({ group: 'legs_yaw', branch: 'legs_yaw_no_right', disabled: [7], reason, steps: [s.testId] });
      } else if (d1 && !d7) {
        const reason = 'J1（左髋偏航）已隔离，双髋分腿后降级检测右髋偏航 J7。';
        const s = makeStep('CP-LEG-RIGHT-YAW-STAGED', 'legs_yaw', reason, { degraded: true });
        steps.push(s);
        nodes.push({ group: 'legs_yaw', branch: 'legs_yaw_no_left', disabled: [1], reason, steps: [s.testId] });
      } else {
        const reason = 'J1、J7 均已隔离，跳过髋偏航检测。';
        nodes.push({ group: 'legs_yaw', branch: 'legs_yaw_all_disabled', disabled: [1, 7], reason, steps: [] });
        if (d6 && d12) {
          const repairReason = '双踝滚转与双髋偏航均已隔离，剩余 J2、J8 建议报修换机后复检。';
          for (const id of [2, 8]) {
            manualOrRepair.push({ jointId: id, group: 'legs_roll_yaw', action: 'repair_or_manual_clearance', reason: repairReason });
          }
        }
      }
    }
  } else if (d2 !== d8) {
    // 仅一侧髋滚转损坏：借对侧健康髋滚转外展 ±22° 让路，隔离坏轴并合并检测偏航与踝滚转
    const brokenRoll = d2 ? 2 : 8;
    const clearRoll = d2 ? 8 : 2;
    const dir = d2 ? 'RIGHT' : 'LEFT';
    const clearZh = d2 ? '右腿 J8 (+22°)' : '左腿 J2 (-22°)';
    const added = [];

    if (!d1 && !d7 && !d6 && !d12) {
      const reason = `J${brokenRoll}（髋滚转）已隔离，借对侧${clearZh}单次外展让路，连续检测双髋偏航（±16°）与双踝滚转（±14°）。`;
      const s = makeStep(`CP-LEGS-ROLL-YAW-${dir}-CLEARANCE`, 'legs_roll_yaw', reason, { degraded: true });
      steps.push(s);
      added.push(s.testId);
    } else {
      if (!d1 && !d7) {
        const reason = `J${brokenRoll}（髋滚转）已隔离，借对侧${clearZh}外展让路，检测 J1、J7 髋偏航（±16°）。`;
        const s = makeStep(`CP-LEGS-YAW-${dir}-CLEARANCE`, 'legs_yaw', reason, { degraded: true });
        steps.push(s);
        added.push(s.testId);
      } else if (!d1 || !d7) {
        const remainYaw = !d1 ? 1 : 7;
        const reason = `J${brokenRoll} 与 J${d1 ? 1 : 7} 同时损坏，多轴硬件故障建议报修换机，J${remainYaw} 需人工确认净空后复检。`;
        manualOrRepair.push({ jointId: remainYaw, group: 'legs_yaw', action: 'repair_or_manual_clearance', reason });
      }

      if (!d6 && !d12) {
        const reason = `J${brokenRoll}（髋滚转）已隔离，借对侧${clearZh}外展让路，检测 J6、J12 踝滚转（±14°）。`;
        const s = makeStep(`CP-LEGS-ANKLE-ROLL-${dir}-CLEARANCE`, 'legs_roll', reason, { degraded: true });
        steps.push(s);
        added.push(s.testId);
      } else if (!d6 || !d12) {
        const remainAnkle = !d6 ? 6 : 12;
        const reason = `J${brokenRoll} 与 J${d6 ? 6 : 12} 同时损坏，多轴硬件故障建议报修换机，J${remainAnkle} 需人工确认净空后复检。`;
        manualOrRepair.push({ jointId: remainAnkle, group: 'legs_roll', action: 'repair_or_manual_clearance', reason });
      }
    }

    if (added.length === 0) {
      const reason = `J${brokenRoll} 与同组多个滚转/偏航轴同时损坏，建议报修换机。`;
      manualOrRepair.push({ jointId: clearRoll, group: 'legs_roll', action: 'repair_or_manual_clearance', reason });
    }
    nodes.push({
      group: 'legs_roll_yaw',
      branch: d2 ? 'legs_no_left_hip_roll_borrow_right' : 'legs_no_right_hip_roll_borrow_left',
      disabled: rollYawDisabled,
      reason: `J${brokenRoll} 已隔离，采用对侧${clearZh}外展让路策略保护其余健康偏航与踝滚转轴。`,
      steps: added
    });
  } else {
    // J2 与 J8 同时损坏：不引入复杂双故障错腿悬空联动，直接判定多轴硬件故障建议报修换机
    const remain = [1, 6, 7, 12].filter(id => !disabledSet.has(id));
    const reason = '双侧髋滚转（J2、J8）同时损坏，无法自动分腿避碰，判定为双腿多轴硬件故障，建议直接报修换机。';
    for (const id of remain) {
      manualOrRepair.push({ jointId: id, group: 'legs_roll_yaw', action: 'repair_or_manual_clearance', reason });
    }
    nodes.push({
      group: 'legs_roll_yaw',
      branch: 'legs_both_hip_roll_disabled',
      disabled: rollYawDisabled,
      reason,
      steps: []
    });
  }

  return { steps, manualOrRepair, nodes };
}

function planLegs(disabledSet, supportMode) {
  const legIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const anyLegDisabled = legIds.some(id => disabledSet.has(id));
  const suspended = planSuspendedLegs(disabledSet);

  if (supportMode === 'suspended') {
    return {
      steps: suspended.steps,
      suspendedUpgradeSteps: [],
      blockedInCurrentMode: [],
      manualOrRepair: suspended.manualOrRepair,
      nodes: suspended.nodes
    };
  }

  // standing 或 ground_then_suspended：平地闭链要求全部 12 腿部承重轴完好
  if (!anyLegDisabled) {
    const sStand = makeStep('CP-LEGS-STAND-FULL', 'legs_standing', '平地双脚贴地且 12 承重轴完好，单步执行闭链深蹲（18°/s）与回正低速侧摆（6°/s），覆盖平地 10 轴。');
    const sRollYaw = makeStep('CP-LEGS-ROLL-YAW-SUSPENDED', 'legs_roll_yaw', '平地完成后仅需悬空执行一次分腿滚转偏航（20.7 秒），补齐 J1、J7 即覆盖全部 22 轴；日常无需再跑悬空矢状面。');

    if (supportMode === 'ground_then_suspended') {
      return {
        steps: [sStand, sRollYaw],
        suspendedUpgradeSteps: [sRollYaw],
        blockedInCurrentMode: [],
        manualOrRepair: [],
        nodes: [
          { group: 'legs_standing', branch: 'legs_standing_20_ok', disabled: [], reason: '双腿 12 轴正常，平地合并完成深蹲与侧摆 10 轴，随后悬空执行一次分腿偏航滚转补齐 J1、J7。', steps: [sStand.testId, sRollYaw.testId] }
        ]
      };
    }

    return {
      steps: [sStand],
      suspendedUpgradeSteps: [sRollYaw],
      blockedInCurrentMode: [
        { jointId: 1, reason: '髋偏航关节平地踩地无法旋转，需提离或吊挂悬空后运行 CP-LEGS-ROLL-YAW-SUSPENDED。', suggestedTestId: 'CP-LEGS-ROLL-YAW-SUSPENDED' },
        { jointId: 7, reason: '髋偏航关节平地踩地无法旋转，需提离或吊挂悬空后运行 CP-LEGS-ROLL-YAW-SUSPENDED。', suggestedTestId: 'CP-LEGS-ROLL-YAW-SUSPENDED' }
      ],
      manualOrRepair: [],
      nodes: [
        { group: 'legs_standing', branch: 'legs_standing_20_ok', disabled: [], reason: '平地合并执行深蹲与侧摆 10 轴；J1、J7 需提离或吊挂后运行 CP-LEGS-ROLL-YAW-SUSPENDED 补测。', steps: [sStand.testId] }
      ]
    };
  }

  // 腿部存在任一坏损关节：平地闭链禁止执行，必须切换悬空开链
  const legFaults = legIds.filter(id => disabledSet.has(id));
  const healthyLegs = legIds.filter(id => !disabledSet.has(id));
  const switchReason = `腿部存在损坏关节（${legFaults.map(j => 'J' + j).join('、')}），平地站立闭链约束与承重稳定被破坏，禁止平地深蹲与侧摆，需切换悬空模式检测其余健康腿部关节。`;

  if (supportMode === 'ground_then_suspended') {
    return {
      steps: suspended.steps,
      suspendedUpgradeSteps: suspended.steps,
      blockedInCurrentMode: [],
      manualOrRepair: suspended.manualOrRepair,
      nodes: [
        { group: 'legs_standing', branch: 'legs_standing_blocked_switch_suspended', disabled: legFaults, reason: switchReason, steps: [] },
        ...suspended.nodes
      ]
    };
  }

  const testMap = new Map();
  for (const s of suspended.steps) {
    for (const jid of s.testedJointIds) {
      if (!testMap.has(jid)) testMap.set(jid, s.testId);
    }
  }
  const blockedInCurrentMode = healthyLegs
    .filter(id => !suspended.manualOrRepair.some(m => m.jointId === id))
    .map(id => ({
      jointId: id,
      reason: switchReason,
      suggestedTestId: testMap.get(id) || null
    }));

  return {
    steps: [],
    suspendedUpgradeSteps: suspended.steps,
    blockedInCurrentMode,
    manualOrRepair: suspended.manualOrRepair,
    nodes: [
      { group: 'legs_standing', branch: 'legs_standing_blocked_need_suspension', disabled: legFaults, reason: switchReason, steps: [] }
    ]
  };
}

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

  const RIGHT_ARM_IDS = new Set([13, 14, 15, 19]);
  const LEFT_ARM_IDS = new Set([16, 17, 18, 20]);
  const hasDisabledInRegion = (step) => {
    const legStep = step.jointIds.some(id => id <= 12);
    const rArmStep = step.jointIds.some(id => RIGHT_ARM_IDS.has(id));
    const lArmStep = step.jointIds.some(id => LEFT_ARM_IDS.has(id));
    const headStep = step.jointIds.some(id => id >= 21);
    return disabled.some(d =>
      (legStep && d <= 12) ||
      (rArmStep && RIGHT_ARM_IDS.has(d)) ||
      (lArmStep && LEFT_ARM_IDS.has(d)) ||
      (headStep && d >= 21)
    );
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
      const checkLegs = item.jointIds.some(id => id <= 12);
      const checkRarm = item.jointIds.some(id => RIGHT_ARM_IDS.has(id));
      const checkLarm = item.jointIds.some(id => LEFT_ARM_IDS.has(id));
      const violations = [];
      if (checkLegs && env.minFootDistM < 0.12) {
        violations.push(`双脚最小间距 ${env.minFootDistM} m`);
      }
      if (checkRarm && env.minRightHandSideClearanceM < 0.08) {
        violations.push(`右手侧向净空 ${env.minRightHandSideClearanceM} m`);
      }
      if (checkLarm && env.minLeftHandSideClearanceM < 0.08) {
        violations.push(`左手侧向净空 ${env.minLeftHandSideClearanceM} m`);
      }
      if (violations.length > 0) {
        item.clearanceBlocked = true;
        item.clearanceNotice = `已隔离关节偏转位导致净空不足（${violations.join('，')}），需先人工复位或确认净空后再执行。`;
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
    title: s.title || registry.caseTitle(caseById(s.testId)) || s.testId,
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
