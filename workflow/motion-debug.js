'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { redactIps } = require('../skills/safety');
const { computeSchematicPose } = require('../skills/motion-registry');
const { joints } = require('../motion/joint-map.json');
const full = targets => joints.map(j => targets[j.id] ?? j.initPoseDeg);

function keyframes(plan, feedback) {
  const marks = [{t:0,label:'开始',targets:plan.samples[0].targets},
    ...plan.phaseTimeline.map(p => ({t:(p.reachSec+p.holdEndSec)/2,label:p.label,targets:p.targets})),
    {...plan.samples.at(-1),label:'结束'}];
  return marks.map(({t,label,targets}) => {
    const frame = feedback.reduce((best,f) => Math.abs(f.t-t) < Math.abs(best.t-t) ? f : best, {t:Infinity});
    const near = Math.abs(frame.t-t) <= .1 && frame.allAngles?.length === 22;
    return {t,label,target:computeSchematicPose(full(targets)),
      feedbackSec:near ? frame.t : null, actual:near ? computeSchematicPose(frame.allAngles) : null};
  });
}

function csv({targetSeries:series,feedbackSeries,phaseTimeline,jointIds}) {
  const columns = type => joints.map(j => 'J'+j.id+'_'+type);
  const rows = [['t_sec','wall_ms','phase','label',...columns('target'),...columns('actual'),'max_err_deg'].join(',')];
  let i = 0;
  for (const {t,wallMs,allAngles} of feedbackSeries) {
    while (series[i+1]?.t <= t) i++;
    const a = series[i], b = series[i+1];
    const u = b ? Math.max(0,(t-a.t)/(b.t-a.t)) : 0;
    const target = full(a?.targets ?? {});
    if (b) for (const id of jointIds) target[id-1] += u*(b.targets[id]-target[id-1]);
    const error = Math.max(...jointIds.map(id => Math.abs(target[id-1]-allAngles[id-1])));
    const p = phaseTimeline.find(p => t <= p.holdEndSec) ?? phaseTimeline.at(-1);
    rows.push([t,wallMs,p.phase,'"'+p.label.replaceAll('"','""')+'"',...target,...allAngles,error].join(','));
  }
  return rows.join('\n')+'\n';
}

function summary(trace) {
  const {testId,mode,evaluation:e,phaseTimeline,startedWallClockIso,startedEpochMs} = trace;
  const fmt = n => Number.isFinite(n) ? n.toFixed(3) : '—';
  return [
    '# '+testId+' · '+mode+' · '+e.verdict,'',
    'UTC '+(startedWallClockIso ?? '未启动')+' / epoch ms '+(startedEpochMs ?? '—'),
    '视频对齐时先校正相机时差，再按 t_sec 核对动作起点和停留段。仿真使用虚拟轨迹时间。','',
    '|阶段|动作|开始至停留结束 (s)|到达 (s)|目标 (°)|','|---|---|---|---|---|',
    ...phaseTimeline.map(p => ['|'+p.phase,p.label,p.startSec+'–'+p.holdEndSec,p.reachSec,
      Object.entries(p.targets).map(([id,q]) => 'J'+id+' '+fmt(q)).join(', ')+'|'].join('|')),
    '','测试关节最大绝对误差 (°) '+e.joints.map(j => 'J'+j.id+' '+fmt(j.maxAbsErrorDeg)).join(', '),'',
    '双侧对称性（起始偏差 / 最大跟踪残差，°） '+(e.symmetry.map(p =>
      p.jointIds.join('↔')+' '+fmt(p.startAsymmetryDeg)+' / '+fmt(p.maxTrackingResidualDeg)).join(', ') || '无配对'),''
  ].join('\n');
}

function saveDebug(record, root = path.join(__dirname,'..','reports','motion-debug')) {
  const {executionId,testId,mode,prepared:{plan,params},result,evaluation,observation,approval,trajectoryHash} = record;
  const {jointIds,phaseTimeline} = plan;
  // Flatten shared references before redaction so repeated holds retain their targets.
  const trace = redactIps(JSON.parse(JSON.stringify({
    executionId,testId,mode,trajectoryHash,params,jointIds,phaseTimeline,approval,
    startedEpochMs:null,startedWallClockIso:null,imuSummary:null,...result,
    schematicKeyframes:keyframes(plan,result.feedbackSeries),evaluation,observation
  })));
  const stamp = new Date(trace.startedEpochMs ?? record.startedAt).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-');
  const dir = path.resolve(root,stamp+'_'+testId+'_'+executionId.slice(0,8));
  fs.mkdirSync(dir,{recursive:true});
  function save(name,data) {
    const file = path.join(dir,name);
    fs.writeFileSync(file,redactIps(data),'utf8');
    return file;
  }
  return {dir,jsonPath:save('trace.json',JSON.stringify(trace,null,2)),
    csvPath:save('trace.csv',csv(trace)),summaryPath:save('summary.md',summary(trace))};
}

function saveObservation(record) {
  const dir = record && record.debugArtifacts && record.debugArtifacts.dir;
  if (!dir || !fs.existsSync(dir)) return null;
  const payload = redactIps(JSON.parse(JSON.stringify({
    executionId: record.executionId,
    testId: record.testId,
    updatedAt: new Date().toISOString(),
    verdict: record.verdict,
    triage: record.triage,
    observation: record.observation,
    evaluation: record.evaluation
  })));
  const file = path.join(dir, 'observation.json');
  fs.writeFileSync(file, redactIps(JSON.stringify(payload, null, 2)), 'utf8');
  return file;
}

saveDebug.saveObservation = saveObservation;
module.exports = saveDebug;
