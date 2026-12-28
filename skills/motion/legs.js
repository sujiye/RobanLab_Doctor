'use strict';

const { makeStep } = require('./steps.js');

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

  // B) 滚转与偏航 1,2,6 / 7,8,12（核心避碰轴为 J2、J8）
  const d1 = disabledSet.has(1), d2 = disabledSet.has(2), d6 = disabledSet.has(6);
  const d7 = disabledSet.has(7), d8 = disabledSet.has(8), d12 = disabledSet.has(12);
  const rollYawDisabled = [1, 2, 6, 7, 8, 12].filter(id => disabledSet.has(id));

  if (!d2 && !d8) {
    // 双侧髋滚转正常，可稳定外展分腿避碰
    if (!d6 && !d12) {
      const reason = '悬空态滚转 4 轴正常，先外展分腿至 ±20° 后同步检测双踝滚转。';
      const s = makeStep('CP-LEGS-ROLL-SPREAD', 'legs_roll', reason);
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
      const reason = '悬空态双髋分腿（±14°）后同步检测 J1、J7 髋偏航（±22°）。';
      const s = makeStep('CP-LEGS-YAW-STAGED', 'legs_yaw', reason);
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
  } else if (d2 !== d8) {
    // 仅一侧髋滚转损坏：借对侧健康髋滚转外展 ±20° 让路，隔离坏轴并小幅依次测剩余偏航与踝滚转
    const brokenRoll = d2 ? 2 : 8;
    const clearRoll = d2 ? 8 : 2;
    const dir = d2 ? 'RIGHT' : 'LEFT';
    const clearZh = d2 ? '右腿 J8 (+20°)' : '左腿 J2 (-20°)';
    const added = [];

    if (!d1 && !d7) {
      const reason = `J${brokenRoll}（髋滚转）已隔离，借对侧${clearZh}外展让路，依次小幅检测 J1、J7 髋偏航（±8°）。`;
      const s = makeStep(`CP-LEGS-YAW-${dir}-CLEARANCE`, 'legs_yaw', reason, { degraded: true });
      steps.push(s);
      added.push(s.testId);
    } else if (!d1 || !d7) {
      const remainYaw = !d1 ? 1 : 7;
      const reason = `J${brokenRoll} 与 J${d1 ? 1 : 7} 同时损坏，多轴硬件故障建议报修换机，J${remainYaw} 需人工确认净空后复检。`;
      manualOrRepair.push({ jointId: remainYaw, group: 'legs_yaw', action: 'repair_or_manual_clearance', reason });
    }

    if (!d6 && !d12) {
      const reason = `J${brokenRoll}（髋滚转）已隔离，借对侧${clearZh}外展让路，依次小幅检测 J6、J12 踝滚转（±6°）。`;
      const s = makeStep(`CP-LEGS-ANKLE-ROLL-${dir}-CLEARANCE`, 'legs_roll', reason, { degraded: true });
      steps.push(s);
      added.push(s.testId);
    } else if (!d6 || !d12) {
      const remainAnkle = !d6 ? 6 : 12;
      const reason = `J${brokenRoll} 与 J${d6 ? 6 : 12} 同时损坏，多轴硬件故障建议报修换机，J${remainAnkle} 需人工确认净空后复检。`;
      manualOrRepair.push({ jointId: remainAnkle, group: 'legs_roll', action: 'repair_or_manual_clearance', reason });
    }

    // 借对侧让路时，对侧髋滚转 clearRoll 仅作避碰辅助轴，若需完整测试仍归类为已参与运动但需注意单侧故障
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
    const sSway = makeStep('CP-LEGS-SWAY-STAND', 'legs_roll', '平地双脚贴地且承重轴完好，执行平行四边形左右侧摆（2, 6, 8, 12）。');
    const sSquat = makeStep('CP-LEGS-SQUAT-STAND', 'legs_pitch', '平地双脚贴地且承重轴完好，执行闭链同步深蹲（3, 4, 5, 9, 10, 11）。');
    const sYaw = makeStep('CP-LEGS-YAW-STAGED', 'legs_yaw', 'J1、J7 髋偏航须提离或吊挂悬空后执行（16 秒）。');

    if (supportMode === 'ground_then_suspended') {
      return {
        steps: [sSway, sSquat, sYaw],
        suspendedUpgradeSteps: [sYaw],
        blockedInCurrentMode: [],
        manualOrRepair: [],
        nodes: [
          { group: 'legs_standing', branch: 'legs_standing_20_ok', disabled: [], reason: '双腿 12 轴正常，平地完成侧摆与深蹲 10 轴，随后悬空补测 J1、J7。', steps: [sSway.testId, sSquat.testId, sYaw.testId] }
        ]
      };
    }

    return {
      steps: [sSway, sSquat],
      suspendedUpgradeSteps: [sYaw],
      blockedInCurrentMode: [
        { jointId: 1, reason: '髋偏航关节平地踩地无法旋转，需提离或吊挂悬空后运行 CP-LEGS-YAW-STAGED。', suggestedTestId: 'CP-LEGS-YAW-STAGED' },
        { jointId: 7, reason: '髋偏航关节平地踩地无法旋转，需提离或吊挂悬空后运行 CP-LEGS-YAW-STAGED。', suggestedTestId: 'CP-LEGS-YAW-STAGED' }
      ],
      manualOrRepair: [],
      nodes: [
        { group: 'legs_standing', branch: 'legs_standing_20_ok', disabled: [], reason: '平地执行双腿侧摆与深蹲 10 轴；J1、J7 需提离或吊挂后补测。', steps: [sSway.testId, sSquat.testId] }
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

module.exports = { planLegs };
