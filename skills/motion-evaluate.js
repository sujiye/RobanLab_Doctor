'use strict';
const safety = require('./safety');
const abs = Math.abs;
function metrics(id, result, plan, limits) {
  const { targetSeries:t, feedbackSeries:f } = result;
  const invalid = { id, dataQuality:'insufficient' };
  const ordered = (series,key) => series.length >= 2 && series.every((s,i) =>
    Number.isFinite(s.t) && Number.isFinite(s[key]?.[id]) && (!i || s.t > series[i-1].t));
  if (!ordered(t,'targets') || !ordered(f,'angles') || t.length !== plan.samples.length) return invalid;
  const rate = (f.length-1)/(f.at(-1).t-f[0].t);
  if (rate < limits.minSampleRateHz || f.some((s,i) => !Number.isFinite(s.ageMs) || s.ageMs < 0 ||
      s.ageMs > limits.maxDataAgeMs || (s.t-(i ? f[i-1].t : t[0].t))*1000 > limits.maxDataAgeMs) ||
      abs(f.at(-1).t-t.at(-1).t)*1000 > limits.maxDataAgeMs || f[0].t < 0)
    return { ...invalid, sampleRateHz:rate };
  let index = 0;
  const errors = f.map(s => {
    while (index+1 < t.length && t[index+1].t <= s.t) index++;
    const a = t[index], b = t[index+1];
    const expected = b ? a.targets[id] + (b.targets[id]-a.targets[id])*(s.t-a.t)/(b.t-a.t) : a.targets[id];
    return abs(expected-s.angles[id]);
  });
  const start = t[0].targets[id];
  const onset = t.find(s => abs(s.targets[id]-start) >= .4);
  const response = f.find(s => abs(s.angles[id]-start) >= .4);
  const mapPlanTime = (planT) => {
    const samples = plan.samples;
    if (planT <= samples[0].t) return t[0].t;
    const last = samples.length - 1;
    if (planT >= samples[last].t) return t[last].t;
    let lo = 0;
    let hi = last;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= planT) lo = mid;
      else hi = mid;
    }
    const s0 = samples[lo].t;
    const s1 = samples[hi].t;
    const u = s1 > s0 ? (planT - s0) / (s1 - s0) : 0;
    return t[lo].t + (t[hi].t - t[lo].t) * u;
  };
  let endpointErrorDeg = 0, holdDriftDeg = 0;
  for (const h of plan.holds) {
    const actualStart = mapPlanTime(h.start);
    const actualEnd = mapPlanTime(h.end);
    const hold = f.filter(s => s.t >= actualStart + .1 && s.t <= actualEnd).map(s => s.angles[id]);
    if (hold.length < 2) return invalid;
    holdDriftDeg = Math.max(holdDriftDeg, Math.max(...hold)-Math.min(...hold));
    const goal = h.targets[id]+start-plan.samples[0].targets[id];
    endpointErrorDeg = Math.max(endpointErrorDeg, abs(hold.at(-1)-goal));
  }
  const values = { maxAbsErrorDeg:Math.max(...errors),
    rmseDeg:Math.sqrt(errors.reduce((sum,e) => sum+e*e,0)/errors.length),
    endpointErrorDeg, holdDriftDeg, returnErrorDeg:abs(f.at(-1).angles[id]-start) };
  const responseDelayMs = response && onset ? Math.max(0,(response.t-onset.t)*1000) : null;
  return { id, ...values, responseDelayMs, sampleRateHz:rate, dataQuality:'valid',
    withinThresholds:responseDelayMs !== null && responseDelayMs <= limits.maxResponseDelayMs &&
      Object.entries(values).every(([key,value]) => value <= limits[key]) };
}
function symmetryMetrics(plan, result, joints) {
  const start = result.preflight?.angles;
  return (plan.mirrorPairs ?? []).map(([a,b,sign]) => {
    const pair = { jointIds:[a,b], sign, startAsymmetryDeg:null, maxTrackingResidualDeg:null };
    if (Number.isFinite(start?.[a-1]) && Number.isFinite(start?.[b-1]))
      pair.startAsymmetryDeg = abs(start[a-1]-sign*start[b-1]);
    if (joints.some(j => pair.jointIds.includes(j.id) && j.dataQuality !== 'valid')) return pair;
    // Subtract commanded asymmetry, including intentional same-direction lateral sway.
    const targets = result.targetSeries;
    const residual = q => q[a]-sign*q[b];
    let i = 0, peak = 0;
    for (const {t,angles} of result.feedbackSeries) {
      while (targets[i+1]?.t <= t) i++;
      const x = targets[i], y = targets[i+1];
      const u = y ? Math.max(0,(t-x.t)/(y.t-x.t)) : 0;
      const expected = (1-u)*residual(x.targets) + (y ? u*residual(y.targets) : 0);
      peak = Math.max(peak,abs(residual(angles)-expected));
    }
    return { ...pair, maxTrackingResidualDeg:peak };
  });
}
function evaluateWithObservation(softwareStatus, o = {}) {
  if (softwareStatus === 'cancelled') return { verdict: 'cancelled', triage: 'insufficient_evidence' };
  if (softwareStatus === 'aborted') return { verdict: 'aborted', triage: 'insufficient_evidence' };
  if (softwareStatus === 'abnormal') return { verdict: 'abnormal', triage: 'suspected_device' };
  if (softwareStatus === 'insufficient_evidence') return { verdict: 'inconclusive', triage: 'insufficient_evidence' };
  if (o.unusualNoiseOrSlip === true || o.inabilityToHold === true) {
    return { verdict: 'abnormal', triage: 'suspected_device' };
  }
  if (o.physicalMotionMatchesPreview === false || o.directionCorrect === false || o.visiblePoseOffset === true) {
    return { verdict: 'abnormal', triage: 'zero_offset_or_mapping' };
  }
  return o.physicalMotionMatchesPreview === true && o.directionCorrect === true
    ? { verdict: 'pass', triage: 'student_software' }
    : { verdict: 'inconclusive', triage: 'insufficient_evidence' };
}

function run(ctx, { prepared, result, observation: o = {} }) {
  safety.assertActionAllowed(ctx, 'motion-evaluate');
  const { testCase: c, plan } = prepared;
  const joints = c.jointIds.map(id => metrics(id, result, plan, c.thresholds));
  const imuSummary = result.imuSummary ?? { available: false, sampleCount: 0 };
  const errs = Array.isArray(result.errors) ? result.errors : [];
  const isPureManualCancel = result.cancelled === true &&
    result.stoppedSafely === true &&
    result.controlReleased === true &&
    errs.every(e => e === 'CANCELLED');
  let softwareStatus = 'ok';
  if (isPureManualCancel) {
    softwareStatus = 'cancelled';
  } else if (result.cancelled === true || errs.length || result.stoppedSafely !== true) {
    softwareStatus = 'aborted';
  } else if (c.supportProfile === 'flat_ground_standing_guarded' && c.kinematicConstraint && imuSummary.available &&
      (imuSummary.maxRollDriftDeg > 6 || imuSummary.maxPitchDriftDeg > 8)) {
    softwareStatus = 'abnormal';
  } else if (joints.some(j => j.dataQuality !== 'valid') || c.thresholds.baselineStatus === 'not_applicable' ||
      !['ServoPositions_topic', 'simulated_kinematics'].includes(result.feedbackSource)) {
    softwareStatus = 'insufficient_evidence';
  } else if (joints.some(j => !j.withinThresholds)) {
    softwareStatus = 'abnormal';
  }
  const decision = evaluateWithObservation(softwareStatus, o);
  return {
    joints,
    imuSummary,
    symmetry: symmetryMetrics(plan, result, joints),
    baselineStatus: c.thresholds.baselineStatus,
    feedbackSource: result.feedbackSource,
    independentMeasurement: false,
    softwareStatus,
    scope: '限当前用例与工况，需结合现场肉眼观察确认机械状态。',
    verdict: decision.verdict,
    triage: decision.triage
  };
}
module.exports = { id: 'motion-evaluate', title: '运动证据评估', description: '对齐目标与反馈并结合操作员观察分流', inputs: { prepared: 'object', result: 'object', observation: 'object' }, level: 'L0', run, evaluateWithObservation };
