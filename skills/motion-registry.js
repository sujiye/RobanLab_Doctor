'use strict';
const crypto = require('node:crypto');
const safety = require('./safety');
const { joints, version } = require('../motion/joint-map.json');
const { cases } = require('../motion/registry.json');
const approved = c => ['hardware_approved', 'enabled'].includes(c.lifecycle);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code, statusCode = 428) {
  throw Object.assign(new Error(code), { code, statusCode });
}
function list() {
  const count = items => new Set(items.flatMap(c => c.jointIds)).size;
  const accepted = cases.filter(approved);
  return { joints, cases, mappingVersion: version, coverage: {
    structureCoverage: new Set(joints.map(j => j.id)).size / 22,
    definitionCoverage: count(cases) / 22,
    hardwareApprovedCoverage: count(accepted) / 22,
    modeCoverage: new Set(accepted.flatMap(c => [c.mode, 'hold', 'return'])).size
  }};
}
function prepare(testId, params = {}) {
  const c = cases.find(item => item.testId === testId);
  if (!c) fail('UNKNOWN_TEST', 404);
  if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.keys(params).some(k => !['amplitudeDeg','speedDegPerSec'].includes(k))) fail('INVALID_PARAMS', 400);
  const spec = c.trajectorySpec;
  const { amplitudeDeg = spec.amplitudeDeg, speedDegPerSec = spec.maxSpeedDegPerSec } = params;
  const axes = c.jointIds.map(id => joints[id - 1]);
  if (![amplitudeDeg, speedDegPerSec].every(Number.isFinite) || amplitudeDeg < 2 || speedDegPerSec < 2 ||
      speedDegPerSec > spec.maxSpeedDegPerSec || axes.some(j => speedDegPerSec > j.maxSpeedDegPerSec))
    fail('LIMIT_EXCEEDED', 400);
  const map = fn => Object.fromEntries(axes.map((j,i) => [j.id, fn(j,i)]));
  const softLimits = map(j => j.provisionalSoftLimitsDeg);
  let from = map(j => j.initPoseDeg);
  const samples = [{ t: 0, targets: from }];
  const holds = [];
  function push(targets) { samples.push({ t: samples.length / 50, targets }); }
  for (const factors of spec.waypoints) {
    let distance = 0;
    const to = map((j,i) => {
      const q = j.initPoseDeg + amplitudeDeg * factors[i];
      const [lo,hi] = softLimits[j.id];
      if (!(q > lo && q < hi)) fail('LIMIT_EXCEEDED', 400);
      distance = Math.max(distance, Math.abs(q - from[j.id]));
      return q;
    });
    // Cubic smoothstep peaks at 1.5 times the average velocity.
    const steps = Math.ceil(75 * distance / speedDegPerSec);
    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      push(map(({id}) => from[id] + (to[id] - from[id]) * u*u*(3-2*u)));
    }
    const start = samples.at(-1).t;
    for (let k = 0; k < spec.holdMs / 20; k++) push(to);
    holds.push({ start, end: samples.at(-1).t, targets: to });
    from = to;
  }
  const plan = { testId, version: c.version, jointIds: c.jointIds, samples, holds, softLimits,
    maxSpeedDegPerSec: speedDegPerSec, timeoutSec: Math.ceil(samples.at(-1).t) + 12,
    ctlId: 98, transport: 'jointControl', startPoseToleranceDeg: 3 };
  return { testCase: c, params: { amplitudeDeg, speedDegPerSec }, plan,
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
module.exports = { id:'motion-registry', title:'标准运动目录及预演', description:'列出关节与覆盖度，生成限速轨迹和示意骨架关键帧', inputs:{testId:'string',params:'object'}, level:'L0', run, list, prepare, approved, fail, hash };
