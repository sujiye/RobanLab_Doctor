'use strict';
const crypto = require('node:crypto');
const safety = require('./safety');
const { joints, mirrorPairs, version } = require('../motion/joint-map.json');
const { cases } = require('../motion/registry.json');
const approved = c => ['hardware_approved', 'enabled'].includes(c.lifecycle);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code, statusCode = 428) {
  throw Object.assign(new Error(code), { code, statusCode });
}
function list() {
  const count = items => new Set(items.flatMap(c => c.jointIds)).size;
  const accepted = cases.filter(approved);
  return { joints, cases, mirrorPairs, mappingVersion: version, coverage: {
    structureCoverage: new Set(joints.map(j => j.id)).size / 22,
    definitionCoverage: count(cases) / 22,
    hardwareApprovedCoverage: count(accepted) / 22,
    modeCoverage: new Set(accepted.flatMap(c => [c.mode, 'hold', 'return'])).size
  }};
}
// Rotate each local offset through its ancestors, using the schematic's unit axes.
function computeSchematicPose(angles22) {
  if (angles22.length !== 22 || !angles22.every(Number.isFinite)) fail('INVALID_ANGLES',400);
  const origins = [[0,0,0]];
  function point(parent, offset) {
    let v = offset;
    for (let id = parent; id; id = joints[id-1].skeleton.parent) {
      const axis = joints[id-1].skeleton.axis;
      const rad = angles22[id-1]*Math.PI/180;
      const c = Math.cos(rad), s = Math.sin(rad);
      const dot = axis.reduce((sum,a,i) => sum+a*v[i],0);
      v = axis.map((a,i) => {
        const j = (i+1)%3, k = (i+2)%3;
        return c*v[i]+s*(axis[j]*v[k]-axis[k]*v[j])+(1-c)*dot*a;
      });
    }
    return v.map((x,i) => x+origins[parent][i]);
  }
  const coords = ([x,y,z]) => ({x,y,z});
  const endEffectors = {};
  for (const {id,skeleton:{parent,offset,length}} of joints) {
    origins[id] = point(parent,offset);
    if ([6,12,19,20,22].includes(id))
      endEffectors[id] = coords(point(id,[0,id === 22 ? length : -length,0]));
  }
  return { joints:origins.slice(1).map(coords), endEffectors };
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
  const map = fn => Object.fromEntries(axes.map((j,i) => [j.id, fn(j,i)]));
  const softLimits = map(j => j.provisionalSoftLimitsDeg);
  const init = map(j => j.initPoseDeg);
  const base = stagingPoseDeg ?? init;
  const path = targetWaypoints
    ? targetWaypoints.map(target => map(({id}) => base[id] + scale * (target[id] - base[id])))
    : spec.waypoints.map(factors => map((j,i) => j.initPoseDeg + amplitudeDeg * factors[i]));
  const phases = path.map((_,i) => !targetWaypoints && i === path.length-1
    ? ['return-to-init','回到初始姿态']
    : ['sweep',targetWaypoints?.[i].label || '动作 '+(i+1)]);
  if (stagingPoseDeg) {
    phases.unshift(['staging','进入准备姿态']);
    phases.push(['return-to-staging','回到准备姿态']);
    path.unshift(base);
    path.push(base);
  }
  if (targetWaypoints) {
    path.push(init);
    phases.push(['return-to-init','回到初始姿态']);
  }
  const phaseTimeline = [];
  let from = init;
  const timeoutMarginSec = 12;
  const maxSteps = (120-timeoutMarginSec)*50;
  const samples = [];
  const holds = [];
  function push(targets) {
    const prev = samples.at(-1);
    for (const {id} of axes) {
      const [lo,hi] = softLimits[id];
      if (!(lo < targets[id] && targets[id] < hi)) fail('LIMIT_EXCEEDED',400);
      if (prev && Math.abs(targets[id]-prev.targets[id])*50 > speedDegPerSec+1e-7)
        fail('SPEED_EXCEEDED',400);
    }
    samples.push({ t:samples.length / 50, targets });
  }
  push(init);
  for (const [index,to] of path.entries()) {
    const [phase,label] = phases[index];
    const startSec = samples.at(-1).t;
    const distance = Math.max(...axes.map(({id}) => Math.abs(to[id]-from[id])));
    // Cubic smoothstep peaks at 1.5 times the average velocity.
    const steps = Math.ceil(75 * distance / speedDegPerSec);
    if (!Number.isFinite(steps) || samples.length-1 + steps + spec.holdMs/20 > maxSteps)
      fail('LIMIT_EXCEEDED',400);
    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      push(map(({id}) => from[id] + (to[id] - from[id]) * u*u*(3-2*u)));
    }
    const start = samples.at(-1).t;
    for (let k = 0; k < spec.holdMs / 20; k++) push(to);
    holds.push({ start, end: samples.at(-1).t, targets: to });
    phaseTimeline.push({ index, phase, label, startSec, reachSec:start, holdEndSec:samples.at(-1).t, targets:to });
    from = to;
  }
  const metadata = { phaseTimeline, kinematicConstraint:c.kinematicConstraint ?? null, stagingPoseDeg, scale,
    mirrorPairs:mirrorPairs.filter(([a,b]) => c.jointIds.includes(a) && c.jointIds.includes(b)) };
  const plan = { ...metadata, testId, version: c.version, jointIds: c.jointIds, samples, holds, softLimits,
    maxSpeedDegPerSec: speedDegPerSec, timeoutSec: Math.ceil(samples.at(-1).t) + timeoutMarginSec,
    ctlId: 98, transport: 'jointControl', startPoseToleranceDeg: 3 };
  return { ...metadata, testCase:c, params:targetWaypoints ? { scale, speedDegPerSec } : { amplitudeDeg, speedDegPerSec }, plan,
    trajectoryHash: hash([version, axes, c, plan]), joints: axes,
    previewFrames: samples.filter((s,i) => i%5 === 0 || i === samples.length-1).map(s => ({
      t: s.t, anglesDeg: joints.map(j => s.targets[j.id] ?? j.initPoseDeg)
    })), warning: '示意轴向、限位和基准待实机验证。检查全身支撑、碰撞、失稳和跌落风险。停止及复位可能引起全身回位。',
    stopInstructions: safety.stopInstructions() };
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
  'CP-ARM-LEFT-FULL': '左臂联动（16/17/18）', 'CP-GRIPPERS-SYNC': '双爪同步开合',
  'CP-LEGS-SQUAT-STAND': '平地闭链深蹲起立', 'CP-LEGS-SWAY-STAND': '平地闭链侧摆',
  'CP-LEGS-ROLL-SPREAD': '悬空踝侧展（吊挂草案）', 'CP-LEGS-YAW-STAGED': '悬空髋偏航（吊挂草案）',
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

/**
 * 当请求的用例命中禁用关节（409 JOINT_DISABLED）时，推荐可执行的备用用例：
 *   - 候选用例的关节不得与禁用集合相交；
 *   - 仅推荐 simulation_checked / hardware_approved 用例（draft 不做实机推荐）；
 *   - 优先「专用备用路线」（用例的 alternativeFor 命中当前用例）、同部位、覆盖更多健康关节。
 */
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
    if (!ids.length || ids.some((id) => disabled.has(id))) continue;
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
module.exports = { id:'motion-registry', title:'标准运动目录及预演', description:'列出关节与覆盖度，生成限速轨迹和示意骨架关键帧', inputs:{testId:'string',params:'object'}, level:'L0', run, list, prepare, approved, fail, hash, computeSchematicPose, caseRegion, caseTitle, CASE_TITLES, recommendAlternatives };
