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
function run(ctx, input = {}) {
  safety.assertActionAllowed(ctx, 'motion-preview');
  return input.testId ? prepare(input.testId, input.params) : list();
}
module.exports = { id:'motion-registry', title:'标准运动目录及预演', description:'列出关节与覆盖度，生成限速轨迹和示意骨架关键帧', inputs:{testId:'string',params:'object'}, level:'L0', run, list, prepare, approved, fail, hash, computeSchematicPose };
