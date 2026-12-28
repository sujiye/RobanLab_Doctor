'use strict';

const selfcheck = require('../../skills/selfcheck.js');
const safety = require('../../skills/safety.js');
const fs = require('fs');
const path = require('path');
const diagnose = require('../../skills/diagnose.js');
const repairPlanSkill = require('../../skills/repair-plan.js');
const skills = require('../../skills');
const { makeEventCtx, emit, VERSION, progress, sleep, STARTED_AT } = require('./events.js');
const { extractPatch, finalResult } = require('./results.js');

/* ------------------------------------------------------------------ */
/* 演示模式：用真实规则 + 真实知识库跑一份合成证据，不连接、不执行修复。 */
/* ------------------------------------------------------------------ */

function demoProbe(scenario) {
  const healthy = scenario === 'healthy';
  const missingNodes = healthy
    ? selfcheck.EXPECTED_NODES.slice()
    : selfcheck.EXPECTED_NODES.filter((node) => node !== '/chin_camera');
  const probe = {
    time: '2026-11-26 10:24:00 +0800',
    uptime: '2 days, 4:12',
    uptimeSeconds: 187920,
    sshOk: true,
    sshExitCode: 0,
    ntpSynced: 'yes',
    diskUsedPct: 37,
    memAvailMb: 2140,
    memTotalMb: 7844,
    usbServo: 'OK',
    usbCam: 'OK',
    videoNodeCount: 3,
    rosMaster: 'OK',
    nodeCount: missingNodes.length,
    nodes: missingNodes,
    osRelease: 'Ubuntu 16.04.7 LTS',
    robotModel: 'Roban 1.0',
    rosDistro: 'kinetic',
    repo: { dir: 'OK', commitDate: '2024-03-18', commit: 'demo-2024-03' },
    boot: {
      lightdm: 'OK',
      autologinUser: 'lemon',
      autologinTimeout: '0',
      startScript: 'OK',
      roscoreProcs: 2
    },
    zeroPoint: { officialOffset: 'OK', officialOffsetLines: 22, stairOffset: 'OK' },
    chinLaunch: 'OK',
    officialCheck: { path: 'OK', size: 2408, items: ['joint', 'camera', 'battery'] },
    usb: { realsense: 'OK', deviceCount: 9 },
    topics: {
      count: 64,
      footPressure: ['/foot_pressure/left', '/foot_pressure/right'],
      sensorHub: ['/sensor_hub/imu', '/sensor_hub/temperature']
    },
    bodyhubServices: 5,
    bodyhubNode: 'OK',
    bodyhubState: 'preReady',
    poseQueue: 0,
    jointQueue: 0,
    masterId: 0,
    jointAngles: [
      0, 0, 0, 0, -12.4, 0, 2.1, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    ],
    jointCount: 22,
    temperatures: [41, 38, 40, 39, 43, 37, 42, 40, 38, 41, 39,
      40, 42, 0, 0, 38, 41, 39, 0, 40, 0, 0],
    tempZeroIds: [14, 15, 19, 21, 22],
    servoScanIds: Array.from({ length: 22 }, (_, i) => i + 1),
    servoScanRaw: '1..22',
    rates: {
      cameraColor: 16.6,
      chinCamera: healthy ? 12.8 : null,
      battery: 20,
      imuTorso: null,
      sensorTemperature: null,
      micWakeup: null
    },
    battery: { voltage: 12.2, percentage: 0, present: 'True' },
    chinCameraNode: healthy ? 'OK' : 'UNREACHABLE',
    realsenseNode: 'OK',
    logs: {
      dxlBulkReadErrors: healthy ? 0 : 2,
      timerTimeouts: 0,
      roslogErrors: healthy ? 0 : 1,
      deadProcesses: healthy ? 0 : 1,
      deadProcessNames: healthy ? '' : 'chin_camera-3',
      masterUnreachableLogs: 0
    }
  };
  return probe;
}

async function runDemo(flags) {
  const scenario = flags.scenario === 'healthy' ? 'healthy' : 'camera';
  const ctx = makeEventCtx();
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });
  emit({
    type: 'hello',
    command: 'demo',
    task: 'roban-demo',
    taskTitle: scenario === 'healthy' ? '演示 · 健康基线' : '演示 · 下巴相机故障',
    demo: true,
    scenario,
    version: VERSION
  });
  ctx.log('[demo] 演示模式：合成证据 + 真实规则与知识库；不连接机器人，不执行任何修复。');

  const probe = demoProbe(scenario);
  const state = {};

  progress.phase = 'safety';
  emit({ type: 'phase', id: 'safety', title: '执行前安全审查', label: '安全审查', status: 'start' });
  await sleep(450);
  emit({ type: 'phase', id: 'safety', title: '执行前安全审查', label: '安全审查', status: 'done', ms: 12 });
  emit({ type: 'patch', phase: 'safety', data: { rules: { path: path.basename(rules.path), sha256: rules.sha256, loadedAt: rules.loadedAt } } });

  progress.phase = 'probe';
  emit({ type: 'phase', id: 'probe', title: '只读基线探测', label: '只读探测', status: 'start' });
  ctx.log('[probe] 连接 lemon-NUC8i3BEH（演示合成，不发送 SSH）');
  await sleep(900);
  state.probe = probe;
  emit({ type: 'phase', id: 'probe', title: '只读基线探测', label: '只读探测', status: 'done', ms: 812 });
  emit({ type: 'patch', phase: 'probe', data: extractPatch('probe', state) });

  progress.phase = 'selfcheck';
  emit({ type: 'phase', id: 'selfcheck', title: '规则化自检判定', label: '规则自检', status: 'start' });
  await sleep(700);
  const evaluated = selfcheck.evaluate(probe);
  state.checks = evaluated.checks;
  state.summary = evaluated.summary;
  ctx.log(`[selfcheck] ok=${evaluated.summary.ok} warn=${evaluated.summary.warn} fail=${evaluated.summary.fail} unknown=${evaluated.summary.unknown}`);
  emit({ type: 'phase', id: 'selfcheck', title: '规则化自检判定', label: '规则自检', status: 'done', ms: 486 });
  emit({ type: 'patch', phase: 'selfcheck', data: extractPatch('selfcheck', state) });

  emit({ type: 'phase', id: 'baseline', title: '官方基线对照', label: '官方基线', status: 'skipped' });

  progress.phase = 'diagnose';
  emit({ type: 'phase', id: 'diagnose', title: '归因与候选原因', label: '归因分析', status: 'start' });
  await sleep(700);
  const diagnosis = diagnose.build(probe, state.checks);
  state.findings = diagnosis.findings;
  state.hypotheses = diagnosis.hypotheses;
  state.repairCandidates = diagnosis.repairCandidates;
  state.needsUserInput = diagnosis.needsUserInput;
  emit({ type: 'phase', id: 'diagnose', title: '归因与候选原因', label: '归因分析', status: 'done', ms: 12 });
  emit({ type: 'patch', phase: 'diagnose', data: extractPatch('diagnose', state) });

  progress.phase = 'plan';
  emit({ type: 'phase', id: 'plan', title: '故障分组 + 知识库检索 + 修复计划', label: '修复规划', status: 'start' });
  await sleep(800);
  const plan = await repairPlanSkill.run({ ...ctx, demo: true, recordTelemetry: false }, {
    probe,
    checks: state.checks,
    findings: state.findings,
    repairCandidates: state.repairCandidates,
    kbDir: ctx.kbDir
  });
  Object.assign(state, plan.state);
  ctx.log(
    `[plan] units=${plan.summary.units} ready=${plan.summary.ready} manual=${plan.summary.manual} ` +
    `kb_hits=${plan.summary.kbHits}`
  );
  emit({ type: 'phase', id: 'plan', title: '故障分组 + 知识库检索 + 修复计划', label: '修复规划', status: 'done', ms: 41 });
  emit({ type: 'patch', phase: 'plan', data: extractPatch('plan', state) });

  progress.phase = 'safety-review';
  emit({ type: 'phase', id: 'safety-review', title: '修复前安全审查', label: '安全检查', status: 'start' });
  await sleep(500);
  const actions = [];
  for (const item of state.plans || []) {
    for (const step of item.playbook || []) if (step.action) actions.push(step.action);
  }
  const review = await skills.get('safety').run(ctx, {
    actions: [...new Set(actions)],
    motionApproved: false,
    stopPlan: '',
    execute: false
  });
  state.safety = review;
  emit({ type: 'phase', id: 'safety-review', title: '修复前安全审查', label: '安全检查', status: 'done', ms: 18 });
  emit({ type: 'patch', phase: 'safety-review', data: extractPatch('safety-review', state) });

  progress.phase = 'repair';
  emit({ type: 'phase', id: 'repair', title: '并行修复（演示 dry-run）', label: '修复执行', status: 'start' });
  ctx.log('[repair] 演示模式：只生成 dry-run 结果，不连接机器人、不重启节点');
  await sleep(900);
  const outcomes = (state.plans || []).map((item) => ({
    unitId: item.unitId,
    component: item.component,
    status: item.status === 'ready' ? 'dry_run' : item.status === 'blocked' ? 'blocked' : 'manual_required',
    planSource: item.source,
    executedSource: null,
    caseId: item.caseId || null,
    durationMs: 0,
    attempts: [],
    failureNote: null,
    targets: item.unit ? item.unit.targets : []
  }));
  state.repairParallel = {
    mode: 'dry_run',
    executed: 0,
    concurrency: 3,
    maxConcurrency: 0,
    durationMs: 0,
    summary: {
      total: outcomes.length,
      success: 0,
      failed: 0,
      blocked: outcomes.filter((item) => item.status === 'blocked').length,
      manual_required: outcomes.filter((item) => item.status === 'manual_required').length,
      dry_run: outcomes.filter((item) => item.status === 'dry_run').length,
      mode: 'dry_run'
    },
    outcomes
  };
  emit({ type: 'phase', id: 'repair', title: '并行修复（演示 dry-run）', label: '修复执行', status: 'done', ms: 26 });
  emit({ type: 'patch', phase: 'repair', data: extractPatch('repair', state) });

  emit({ type: 'phase', id: 'verify', title: '复检', label: '复检', status: 'skipped' });
  emit({ type: 'phase', id: 'learn', title: '经验写回知识库', label: '经验回写', status: 'skipped' });
  emit({ type: 'phase', id: 'report', title: '生成报告', label: '生成报告', status: 'skipped' });

  const result = finalResult(state, {
    command: 'demo',
    mode: 'demo',
    demo: true,
    scenario,
    demoNote: '演示使用合成证据与真实规则/知识库；未连接机器人，未执行修复，未写入知识库或报告。'
  });
  emit({ type: 'result', data: result });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
  progress.phase = null;
}

module.exports = { runDemo };
