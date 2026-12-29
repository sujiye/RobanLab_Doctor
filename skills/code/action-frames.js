'use strict';
/**
 * action-frames —— 基于 motion/joint-map.json 对课程动作脚本（client_action.action）
 * 做确定性静态帧安全分析（帧长、有限值、软限位、相邻帧角速度、疑似镜像反号、站立髋偏航、生命周期顺序）。
 */

const fs = require('fs');
const path = require('path');

const JOINT_MAP_PATH = path.join(__dirname, '..', '..', 'motion', 'joint-map.json');
let cachedJointMap = null;

function loadJointMap() {
  if (cachedJointMap) return cachedJointMap;
  const raw = JSON.parse(fs.readFileSync(JOINT_MAP_PATH, 'utf8'));
  const byId = new Map();
  for (const j of raw.joints || []) {
    byId.set(Number(j.id), j);
  }
  cachedJointMap = {
    version: raw.version || 2,
    joints: raw.joints || [],
    byId,
    mirrorPairs: Array.isArray(raw.mirrorPairs) ? raw.mirrorPairs : []
  };
  return cachedJointMap;
}

function round1(val) {
  return Math.round(Number(val) * 10) / 10;
}

function analyzeActionFrames(pyAnalysis) {
  const calls = Array.isArray(pyAnalysis && pyAnalysis.actionCalls) ? pyAnalysis.actionCalls : [];
  const lifecycleNotes = Array.isArray(pyAnalysis && pyAnalysis.lifecycleNotes) ? pyAnalysis.lifecycleNotes : [];
  if (!calls.length && !lifecycleNotes.length) {
    return {
      hasActionCalls: false,
      totalCalls: 0,
      totalFrames: 0,
      blockingCount: 0,
      warningCount: 0,
      infoCount: 0,
      calls: [],
      findings: []
    };
  }

  const jm = loadJointMap();
  const findings = [];
  const callSummaries = [];
  let totalFrames = 0;

  for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
    const call = calls[cIdx];
    const frames = Array.isArray(call.frames) ? call.frames : [];
    totalFrames += frames.length;
    const callLine = call.line || null;
    const callSummary = {
      callee: call.callee || 'client_action.action',
      line: callLine,
      frameCount: frames.length,
      dynamic: call.dynamic === true,
      limitViolations: 0,
      speedWarnings: 0,
      mirrorWarnings: 0,
      standingHipYawWarnings: 0
    };

    if (call.emptyFrames === true) {
      findings.push({
        id: `action_empty_${cIdx}_${callLine || 0}`,
        ruleId: 'ACTION-FRAME-STRUCT',
        checkId: 'ACTION',
        severity: 'blocking',
        category: 'student_software',
        line: callLine,
        elementCount: 0,
        message: `第 ${callLine || '?'} 行 ${callSummary.callee} 传入空动作帧列表 []，课程库无法执行空动作序列`,
        suggestion: '提供至少 1 帧标准三元组 (22轴角度列表, 运动时长ms, 等待时长ms)。'
      });
    } else if (call.dynamic && frames.length === 0) {
      findings.push({
        id: `action_dynamic_${cIdx}_${callLine || 0}`,
        ruleId: 'ACTION-DYNAMIC',
        checkId: 'ACTION',
        severity: 'info',
        category: 'student_software',
        line: callLine,
        message: `第 ${callLine || '?'} 行 ${callSummary.callee} 使用动态表达式构造动作帧，静态分析阶段无法展开全部目标角度`,
        suggestion: '在实机运行前先打印完整 22 轴帧列表，确认角度范围与帧间时长。'
      });
    }

    let prevAngles = null;
    let prevFrameNum = null;

    for (let i = 0; i < frames.length; i += 1) {
      const f = frames[i];
      const frameNum = i + 1;
      const fLine = f.line || callLine;

      if (f.invalidStructure === true) {
        findings.push({
          id: `action_struct_${cIdx}_${frameNum}`,
          ruleId: 'ACTION-FRAME-STRUCT',
          checkId: 'ACTION',
          severity: 'blocking',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          elementCount: f.elementCount,
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）帧元组包含 ${f.elementCount} 个元素，课程库 bezier.py 要求严格三元组 (22轴角度列表, 运动时长ms, 等待时长ms)`,
          suggestion: '补齐为三元组 (22轴角度列表, 正毫秒运动时长, 非负毫秒等待时长)。'
        });
        prevAngles = null;
        prevFrameNum = null;
        continue;
      }

      // 时长与延迟校验独立于角度是否动态，避免动态角度掩盖非法时长
      const durKind = f.durationKind || (f.durationMs === null || f.durationMs === undefined ? 'dynamic' : 'num');
      const dur = f.durationMs;
      if (durKind === 'invalid' || (durKind === 'num' && (!Number.isFinite(dur) || dur <= 0))) {
        findings.push({
          id: `action_dur_${cIdx}_${frameNum}`,
          ruleId: 'ACTION-DURATION',
          checkId: 'ACTION',
          severity: 'blocking',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          durationMs: dur,
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）运动时长 durationMs=${dur} 非法，必须为正数（毫秒）`,
          suggestion: '将运动时长设置为正毫秒值（例如 800–1500 ms），匹配帧间角度变化量。'
        });
      }

      const delayKind = f.delayKind || (f.delayMs === null || f.delayMs === undefined ? 'dynamic' : 'num');
      const delay = f.delayMs;
      if (delayKind === 'invalid' || (delayKind === 'num' && (!Number.isFinite(delay) || delay < 0))) {
        findings.push({
          id: `action_delay_${cIdx}_${frameNum}`,
          ruleId: 'ACTION-DELAY',
          checkId: 'ACTION',
          severity: 'blocking',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          delayMs: delay,
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）等待时长 delayMs=${delay} 非法，不能为负数`,
          suggestion: '将等待时长调整为非负毫秒值（>= 0）。'
        });
      }

      if (!Array.isArray(f.angles)) {
        findings.push({
          id: `action_dynamic_frame_${cIdx}_${frameNum}`,
          ruleId: 'ACTION-DYNAMIC',
          checkId: 'ACTION',
          severity: 'info',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）包含非字面量角度表达式，静态阶段无法展开全部关节角`,
          suggestion: '核对运行时生成的 22 维关节角数组是否落在项目基准限位内。'
        });
        prevAngles = null;
        prevFrameNum = null;
        continue;
      }

      const angles = f.angles;
      if (angles.length !== 22) {
        findings.push({
          id: `action_len_${cIdx}_${frameNum}`,
          ruleId: 'ACTION-FRAME-LEN',
          checkId: 'ACTION',
          severity: 'blocking',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          angleCount: angles.length,
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）关节数组长度为 ${angles.length}，Roban 标准动作帧必须包含 22 个关节角`,
          suggestion: '补齐或修正为 22 个关节角（依次对应 1–22 号关节）。'
        });
        prevAngles = null;
        prevFrameNum = null;
        continue;
      }

      const invalidAngleSet = new Set(Array.isArray(f.invalidAngleIndices) ? f.invalidAngleIndices : []);
      for (const badIdx of invalidAngleSet) {
        const jid = badIdx + 1;
        const meta = jm.byId.get(jid);
        const label = meta ? meta.label : `关节 ${jid}`;
        findings.push({
          id: `action_nan_${cIdx}_${frameNum}_J${jid}`,
          ruleId: 'ACTION-NON-FINITE',
          checkId: 'ACTION',
          severity: 'blocking',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          jointId: jid,
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）J${jid}（${label}）角度为非法非数值字面量（如 None/字符串/NaN）`,
          suggestion: `将 J${jid} 设为项目关节表软限位范围内的有限数值。`
        });
      }

      // 1) 逐轴软限位与有限值校验
      for (let jIdx = 0; jIdx < 22; jIdx += 1) {
        const jid = jIdx + 1;
        const val = angles[jIdx];
        if (val === null || val === undefined) continue; // 局部动态元素
        const meta = jm.byId.get(jid);
        const label = meta ? meta.label : `关节 ${jid}`;
        if (!Number.isFinite(val)) {
          findings.push({
            id: `action_nan_${cIdx}_${frameNum}_J${jid}`,
            ruleId: 'ACTION-NON-FINITE',
            checkId: 'ACTION',
            severity: 'blocking',
            category: 'student_software',
            line: fLine,
            frame: frameNum,
            jointId: jid,
            message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）J${jid}（${label}）角度不是有效有限数`,
            suggestion: `将 J${jid} 设为项目关节表软限位范围内的有限数值。`
          });
          continue;
        }
        if (meta && Array.isArray(meta.provisionalSoftLimitsDeg) && meta.provisionalSoftLimitsDeg.length === 2) {
          const [lo, hi] = meta.provisionalSoftLimitsDeg;
          if (val < lo || val > hi) {
            callSummary.limitViolations += 1;
            findings.push({
              id: `action_limit_${cIdx}_${frameNum}_J${jid}`,
              ruleId: 'ACTION-JOINT-LIMIT',
              checkId: 'ACTION',
              severity: 'blocking',
              category: 'student_software',
              line: fLine,
              frame: frameNum,
              jointId: jid,
              actualDeg: val,
              limitDeg: [lo, hi],
              message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）J${jid}（${label}）目标角 ${round1(val)}° 超出项目基准软限位 [${lo}°, ${hi}°]`,
              suggestion: `将第 ${frameNum} 帧索引 ${jIdx}（J${jid} ${label}）调整到 [${lo}°, ${hi}°] 内（初始位姿参考 ${meta.initPoseDeg}°）。`
            });
          }
        }
      }

      // 2) 相邻帧平均角速度校验（基于目标帧运动时长 durationMs）
      if (prevAngles && Number.isFinite(dur) && dur > 0) {
        const dtSec = dur / 1000;
        for (let jIdx = 0; jIdx < 22; jIdx += 1) {
          const a0 = prevAngles[jIdx];
          const a1 = angles[jIdx];
          if (!Number.isFinite(a0) || !Number.isFinite(a1)) continue;
          const delta = Math.abs(a1 - a0);
          if (delta < 1e-6) continue;
          const speed = delta / dtSec;
          const jid = jIdx + 1;
          const meta = jm.byId.get(jid);
          const maxSpd = (meta && Number(meta.maxSpeedDegPerSec)) || 30;
          if (speed > maxSpd) {
            callSummary.speedWarnings += 1;
            const label = meta ? meta.label : `关节 ${jid}`;
            const minDurMs = Math.ceil((delta / maxSpd) * 1000);
            findings.push({
              id: `action_speed_${cIdx}_${prevFrameNum}_${frameNum}_J${jid}`,
              ruleId: 'ACTION-SPEED-HIGH',
              checkId: 'ACTION',
              severity: 'warning',
              category: 'student_software',
              line: fLine,
              frame: frameNum,
              fromFrame: prevFrameNum,
              jointId: jid,
              speedDegPerSec: round1(speed),
              maxSpeedDegPerSec: maxSpd,
              message: `第 ${prevFrameNum}→${frameNum} 帧（第 ${fLine || '?'} 行）J${jid}（${label}）在 ${dur} ms 内变化 ${round1(delta)}°（${round1(a0)}° → ${round1(a1)}°），平均角速度 ${round1(speed)}°/s，高于项目验机速度基准 ${maxSpd}°/s`,
              suggestion: `将第 ${frameNum} 帧时长拉长至至少 ${minDurMs} ms 或减小单步角度跳变，避免冲击舵机齿轮。`
            });
          }
        }
      }

      // 3) 左右镜像关节疑似反号检查（仅对镜像符号为 -1、双侧绝对值均 >= 25° 且同号的大幅对称指令告警）
      for (const pair of jm.mirrorPairs) {
        const [leftId, rightId, sign] = pair;
        if (sign !== -1) continue;
        const va = angles[leftId - 1];
        const vb = angles[rightId - 1];
        if (!Number.isFinite(va) || !Number.isFinite(vb)) continue;
        if (Math.abs(va) < 25 || Math.abs(vb) < 25) continue;
        if (va * vb > 0) {
          const metaA = jm.byId.get(leftId);
          const metaB = jm.byId.get(rightId);
          const outA = metaA && (va < metaA.provisionalSoftLimitsDeg[0] || va > metaA.provisionalSoftLimitsDeg[1]);
          const outB = metaB && (vb < metaB.provisionalSoftLimitsDeg[0] || vb > metaB.provisionalSoftLimitsDeg[1]);
          if (outA || outB || Math.abs(va - vb) <= 5) {
            callSummary.mirrorWarnings += 1;
            findings.push({
              id: `action_mirror_${cIdx}_${frameNum}_J${leftId}_J${rightId}`,
              ruleId: 'ACTION-MIRROR-SIGN',
              checkId: 'ACTION',
              severity: 'warning',
              category: 'student_software',
              line: fLine,
              frame: frameNum,
              jointIds: [leftId, rightId],
              message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）左右镜像关节 J${leftId}（${metaA ? metaA.label : leftId}=${round1(va)}°）与 J${rightId}（${metaB ? metaB.label : rightId}=${round1(vb)}°）同号，按 Roban 镜像约定该组对称动作通常符号相反`,
              suggestion: `核对 J${leftId} 与 J${rightId} 的正负号方向（例如双臂外展标准初始位为 J14=-70°、J17=+70°）。`
            });
          }
        }
      }

      // 4) 站立态误动髋部偏航（J1 / J7）风险检查
      const j1 = angles[0];
      const j7 = angles[6];
      if ((Number.isFinite(j1) && Math.abs(j1) > 3) || (Number.isFinite(j7) && Math.abs(j7) > 3)) {
        callSummary.standingHipYawWarnings += 1;
        findings.push({
          id: `action_hip_yaw_${cIdx}_${frameNum}`,
          ruleId: 'ACTION-HIP-YAW-STANDING',
          checkId: 'ACTION',
          severity: 'warning',
          category: 'student_software',
          line: fLine,
          frame: frameNum,
          jointIds: [1, 7],
          message: `第 ${frameNum} 帧（第 ${fLine || '?'} 行）驱动了髋部偏航关节 J1=${Number.isFinite(j1) ? round1(j1) : '?'}° / J7=${Number.isFinite(j7) ? round1(j7) : '?'}°，平地站立双足承重时转动髋偏航易引起脚底拧转或失稳`,
          suggestion: '平地动作脚本请将 J1、J7 保持 0°；如确需测试髋偏航请改在吊挂悬空工况下执行。'
        });
      }

      prevAngles = angles;
      prevFrameNum = frameNum;
    }

    callSummaries.push(callSummary);
  }

  for (const note of lifecycleNotes) {
    if (note.kind === 'shutdown_before_spin') {
      findings.push({
        id: `ros_shutdown_before_spin_${note.shutdownLine || 0}`,
        ruleId: 'ROS-LIFECYCLE-ORDER',
        checkId: 'ROS',
        severity: 'info',
        category: 'student_software',
        line: note.shutdownLine || null,
        message: `第 ${note.shutdownLine || '?'} 行调用 rospy.signal_shutdown 后紧接着在第 ${note.spinLine || '?'} 行调用 rospy.spin()，节点关闭后 spin() 会立即返回而不产生等待效果`,
        suggestion: '若仅需动作结束后退出，可移除多余的 rospy.spin()；若需等待回调，请在退出条件满足后再调用 signal_shutdown。'
      });
    }
  }

  return {
    hasActionCalls: calls.length > 0,
    totalCalls: calls.length,
    totalFrames,
    blockingCount: findings.filter((f) => f.severity === 'blocking').length,
    warningCount: findings.filter((f) => f.severity === 'warning').length,
    infoCount: findings.filter((f) => f.severity === 'info').length,
    calls: callSummaries,
    findings
  };
}

function blockingSignature(f) {
  return [
    f.ruleId || '',
    f.frame ?? '',
    f.jointId ?? '',
    f.actualDeg ?? '',
    f.durationMs ?? '',
    f.delayMs ?? '',
    f.angleCount ?? '',
    f.elementCount ?? ''
  ].join(':');
}

function diffNewActionBlocking(beforeAnalysis, afterAnalysis) {
  // 使用多重集计数而非 Set，防止复制已有越界调用绕过新增阻塞判定。
  const beforeCounts = new Map();
  for (const f of (beforeAnalysis && beforeAnalysis.findings) || []) {
    if (f.severity !== 'blocking') continue;
    const sig = blockingSignature(f);
    beforeCounts.set(sig, (beforeCounts.get(sig) || 0) + 1);
  }
  const added = [];
  for (const f of (afterAnalysis && afterAnalysis.findings) || []) {
    if (f.severity !== 'blocking') continue;
    const sig = blockingSignature(f);
    const remain = beforeCounts.get(sig) || 0;
    if (remain > 0) {
      beforeCounts.set(sig, remain - 1);
    } else {
      added.push(f);
    }
  }
  return added;
}

module.exports = {
  loadJointMap,
  analyzeActionFrames,
  diffNewActionBlocking
};
