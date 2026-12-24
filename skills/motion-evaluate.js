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
  let endpointErrorDeg = 0, holdDriftDeg = 0;
  for (const h of plan.holds) {
    const hold = f.filter(s => s.t >= h.start+.1 && s.t <= h.end).map(s => s.angles[id]);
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
function run(ctx, { prepared, result, observation:o = {} }) {
  safety.assertActionAllowed(ctx,'motion-evaluate');
  const { testCase:c, plan } = prepared;
  const joints = c.jointIds.map(id => metrics(id,result,plan,c.thresholds));
  const summary = { joints, baselineStatus:c.thresholds.baselineStatus, feedbackSource:result.feedbackSource,
    independentMeasurement:false, scope:'仅限当前用例与工况，软件缓存或仿真不能证明实体状态。' };
  function decide(verdict,triage = 'insufficient_evidence') { return {...summary, verdict, triage}; }
  if (result.errors.length || result.stoppedSafely !== true) return decide('aborted');
  if (joints.some(j => j.dataQuality !== 'valid') || c.thresholds.baselineStatus === 'not_applicable' ||
      !['ServoPositions_topic','simulated_kinematics'].includes(result.feedbackSource)) return decide('inconclusive');
  if (joints.some(j => !j.withinThresholds) || o.unusualNoiseOrSlip === true || o.inabilityToHold === true)
    return decide('abnormal','suspected_device');
  if (o.physicalMotionMatchesPreview === false || o.directionCorrect === false || o.visiblePoseOffset === true)
    return decide('abnormal','zero_offset_or_mapping');
  return o.physicalMotionMatchesPreview === true && o.directionCorrect === true ?
    decide('pass','student_software') : decide('inconclusive');
}
module.exports = { id:'motion-evaluate', title:'运动证据评估', description:'对齐目标与反馈并结合操作员观察分流', inputs:{prepared:'object',result:'object',observation:'object'}, level:'L0', run };
