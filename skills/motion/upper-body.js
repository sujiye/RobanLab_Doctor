'use strict';

const { makeStep } = require('./steps.js');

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
    const sGrip = makeStep('CP-GRIPPERS-SYNC', 'arms', '双臂与双爪全部正常，执行双爪同步前抬测试。');
    const sArms = makeStep('CP-ARMS-FULL', 'arms', '双臂 6 轴正常，执行双臂镜像完整联动。');
    return {
      steps: [sGrip, sArms],
      manualOrRepair: [],
      nodes: [{
        group: 'arms',
        branch: 'arms_full',
        disabled: [],
        reason: '双臂与双爪全部正常，执行 CP-GRIPPERS-SYNC + CP-ARMS-FULL。',
        steps: [sGrip.testId, sArms.testId]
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

module.exports = { planHead, planArms };
