'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const registry = require('../skills/motion-registry');
const gate = require('../skills/motion-gate');
const degrade = require('../skills/motion-degrade');
const jointParser = require('../skills/motion-joint-parser');
const faultHybrid = require('../skills/motion-fault-hybrid');
const fleetRegistry = require('../skills/fleet-registry');
const acceptanceReport = require('../skills/acceptance-report');
const modelModule = require('../client/model');
const flow = require('../workflow/motion-test-workflow');
const { joints } = require('../motion/joint-map.json');

const REPO = path.resolve(__dirname, '..');
const suspensionChecklist = Object.fromEntries(gate.suspensionKeys.map(k => [k, true]));

test('3D skeleton mapping places arms on correct sides and keeps feet co-planar during standing and squatting', () => {
  const initAngles = joints.map(j => j.initPoseDeg);
  const initPose = registry.computeSchematicPose(initAngles);
  assert.ok(initPose.endEffectors[19].x > 0.2, '右手应在右侧 (+X)');
  assert.ok(initPose.endEffectors[20].x < -0.2, '左手应在左侧 (-X)');
  assert.ok(Math.abs(initPose.endEffectors[19].x + initPose.endEffectors[20].x) < 1e-6);
  assert.ok(Math.abs(initPose.endEffectors[6].z - initPose.endEffectors[12].z) < 1e-6, '初始站立双脚前后对齐');
  assert.ok(Math.abs(initPose.endEffectors[6].y - initPose.endEffectors[12].y) < 1e-6, '初始站立双脚等高');

  // 侧展加大应使双手更远离躯干中心
  const spread = initAngles.slice();
  spread[13] = -45; // J14
  spread[16] = 45;  // J17
  const spreadPose = registry.computeSchematicPose(spread);
  assert.ok(spreadPose.endEffectors[19].x > initPose.endEffectors[19].x);
  assert.ok(spreadPose.endEffectors[20].x < initPose.endEffectors[20].x);

  // 全程平地站立合并（深蹲段双脚前后与高度对称，侧摆段双脚等高共面）
  const stand = registry.prepare('CP-LEGS-STAND-FULL').plan;
  for (const s of stand.samples) {
    const ang = initAngles.slice();
    for (const [k, v] of Object.entries(s.targets)) ang[Number(k) - 1] = v;
    const p = registry.computeSchematicPose(ang);
    assert.ok(Math.abs(p.endEffectors[6].z - p.endEffectors[12].z) < 1e-6);
    assert.ok(Math.abs(p.endEffectors[6].y - p.endEffectors[12].y) < 0.005);
  }
});

test('all commissionable coupled and degraded trajectories maintain 50Hz envelope clearance', () => {
  const { cases } = registry.list();
  const commissionable = cases.filter(c => c.lifecycle === 'simulation_checked' && c.allowCommissioning);
  assert.ok(commissionable.length >= 30);
  for (const c of commissionable) {
    const prepared = registry.prepare(c.testId);
    const env = registry.checkEnvelopeClearance(prepared.plan);
    assert.ok(env.minFootDistM >= 0.12, `${c.testId} 双脚间距过近: ${env.minFootDistM}`);
    assert.ok(env.minRightHandSideClearanceM >= 0.08, `${c.testId} 右手越界: ${env.minRightHandSideClearanceM}`);
    assert.ok(env.minLeftHandSideClearanceM >= 0.08, `${c.testId} 左手越界: ${env.minLeftHandSideClearanceM}`);
  }
});

test('degradation decision tree handles all 22 single-joint failures across all 3 support modes cleanly', () => {
  for (let jointId = 1; jointId <= 22; jointId++) {
    for (const supportMode of degrade.VALID_SUPPORT_MODES) {
      const plan = degrade.planInspectionSuite({ disabledJointIds: [jointId], supportMode });
      assert.equal(plan.coverage.uncovered, 0, `J${jointId} (${supportMode}) 存在未归类关节`);
      assert.equal(plan.coverage.disabled, 1);
      for (const step of plan.steps) {
        assert.ok(!step.jointIds.includes(jointId), `J${jointId} (${supportMode}) 误入 ${step.testId}`);
        assert.ok(!step.supportJointIds.includes(jointId), `J${jointId} (${supportMode}) 命中承重依赖 ${step.testId}`);
      }
      // 腿部任一关节坏损时，平地模式不得安排任何平地闭链腿部用例
      if (jointId <= 12 && supportMode === 'standing') {
        assert.ok(!plan.steps.some(s => s.testId === 'CP-LEGS-STAND-FULL'));
        assert.ok(plan.needsSuspension);
      }
    }
  }

  // 经典案例：全健康悬空 -> 合并为 2 组紧凑大行程用例（总轨迹时长 <= 36s）
  const healthySusp = degrade.planInspectionSuite({ disabledJointIds: [], supportMode: 'suspended', includeHead: false, includeArms: false });
  assert.deepEqual(healthySusp.steps.map(s => s.testId), ['CP-LEGS-PITCH-SUSPENDED', 'CP-LEGS-ROLL-YAW-SUSPENDED']);
  const totalHealthySuspSec = healthySusp.steps.reduce((acc, s) => acc + registry.prepare(s.testId, s.recommendedParams).plan.samples.at(-1).t, 0);
  assert.ok(totalHealthySuspSec <= 36.0, `全健康悬空总时长过长: ${totalHealthySuspSec.toFixed(2)}s`);

  // 经典案例：J14（右肩外展）坏损 -> 左臂完整 + 右臂无外展避碰路线
  const j14Plan = degrade.planInspectionSuite({ disabledJointIds: [14], supportMode: 'ground_then_suspended' });
  const ids14 = j14Plan.steps.map(s => s.testId);
  assert.ok(ids14.includes('CP-ARM-LEFT-FULL'));
  assert.ok(ids14.includes('CP-ARM-RIGHT-NO-ABD'));
  assert.ok(!ids14.includes('CP-ARMS-FULL'));

  // 经典案例：J2（左髋滚转）坏损 -> 悬空态借右腿 J8 (+22°) 单次外展合并检测偏航与踝滚转（<= 20.5s）
  const j2Plan = degrade.planInspectionSuite({ disabledJointIds: [2], supportMode: 'suspended' });
  const ids2 = j2Plan.steps.map(s => s.testId);
  assert.ok(ids2.includes('CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE'));
  const j2Dur = registry.prepare('CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE').plan.samples.at(-1).t;
  assert.ok(j2Dur <= 20.5, `单侧让路合并时长过长: ${j2Dur.toFixed(2)}s`);

  // 单轴偏航/踝滚转故障走合并模板
  assert.ok(degrade.planInspectionSuite({ disabledJointIds: [1], supportMode: 'suspended' }).steps.some(s => s.testId === 'CP-LEGS-ROLL-YAW-NO-LEFT-YAW'));
  assert.ok(degrade.planInspectionSuite({ disabledJointIds: [7], supportMode: 'suspended' }).steps.some(s => s.testId === 'CP-LEGS-ROLL-YAW-NO-RIGHT-YAW'));
  assert.ok(degrade.planInspectionSuite({ disabledJointIds: [6], supportMode: 'suspended' }).steps.some(s => s.testId === 'CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL'));
  assert.ok(degrade.planInspectionSuite({ disabledJointIds: [12], supportMode: 'suspended' }).steps.some(s => s.testId === 'CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL'));

  // 多轴故障：J2 与 J8 同时坏损 -> 不强跑复杂错腿轨迹，明确标记建议报修换机
  const j28Plan = degrade.planInspectionSuite({ disabledJointIds: [2, 8], supportMode: 'suspended' });
  assert.ok(j28Plan.manualOrRepair.length >= 4);
  assert.ok(j28Plan.decisionTree.some(n => n.branch === 'legs_both_hip_roll_disabled'));
});

test('degradation tree covers all subsystem combinations for head (4) and arms (16x2)', () => {
  // 头部 4 种组合
  for (let mask = 0; mask < 4; mask++) {
    const disabled = [21, 22].filter((_, i) => (mask >> i) & 1);
    const p = degrade.planInspectionSuite({ disabledJointIds: disabled, includeArms: false, includeLegs: false });
    for (const s of p.steps) for (const d of disabled) assert.ok(!s.jointIds.includes(d));
  }
  // 右臂 16 种组合 & 左臂 16 种组合
  for (const arm of [[13, 14, 15, 19], [16, 17, 18, 20]]) {
    for (let mask = 0; mask < 16; mask++) {
      const disabled = arm.filter((_, i) => (mask >> i) & 1);
      const p = degrade.planInspectionSuite({ disabledJointIds: disabled, includeHead: false, includeLegs: false });
      for (const s of p.steps) for (const d of disabled) assert.ok(!s.jointIds.includes(d));
    }
  }
});

test('controlled suspended commissioning enforces 7-item checklist and commissioningApproved while keeping draft blocked', () => {
  const ctx = { remote: { host: '192.0.2.10' } };
  const baseApproval = {
    mode: 'remote',
    confirm: true,
    motionApproved: true,
    previewConfirmed: true,
    stopPlan: '现场硬件急停与电源开关',
    operatorPresent: true,
    workspaceClear: true,
    supportConfirmed: true,
    commissioningApproved: true,
    suspensionChecklist
  };

  for (const testId of ['CP-LEGS-YAW-STAGED', 'CP-LEGS-ROLL-YAW-SUSPENDED', 'CP-LEGS-PITCH-SUSPENDED', 'CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE']) {
    const prepared = flow.prepare(ctx, { testId, mode: 'remote', params: { scale: 1 } });
    gate.run(ctx, { prepared, approval: { ...baseApproval, testId, trajectoryHash: prepared.trajectoryHash } });
    assert.throws(
      () => gate.run(ctx, { prepared, approval: { ...baseApproval, testId, trajectoryHash: prepared.trajectoryHash, commissioningApproved: false } }),
      /CASE_NOT_APPROVED/
    );
    assert.throws(
      () => gate.run(ctx, { prepared, approval: { ...baseApproval, testId, trajectoryHash: prepared.trajectoryHash, suspensionChecklist: { ...suspensionChecklist, cablesClear: false } } }),
      /SUSPENSION_REQUIRED/
    );
  }

  // draft 生命周期即使吊挂齐全仍禁止实机运行
  const suspPrepared = flow.prepare(ctx, { testId: 'CP-LEGS-PITCH-SUSPENDED', mode: 'remote' });
  assert.throws(
    () => gate.checkLifecycle({ ...suspPrepared.testCase, lifecycle: 'draft', allowCommissioning: false }, suspPrepared.params, {
      ...baseApproval,
      testId: 'CP-LEGS-PITCH-SUSPENDED',
      trajectoryHash: suspPrepared.trajectoryHash
    }),
    /CASE_NOT_APPROVED/
  );

  // 承重支撑依赖：禁用 J4 或 J1 必须阻断平地合并站立 CP-LEGS-STAND-FULL
  for (const jid of [1, 4]) {
    assert.throws(
      () => flow.prepare({ ...ctx, disabledJointIds: [jid] }, { testId: 'CP-LEGS-STAND-FULL', mode: 'remote' }),
      { code: 'JOINT_DISABLED', statusCode: 409 }
    );
  }
});

test('CLI motion-test-adapter enforces one-time plan consumption and rejects replay', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-cli-plan-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const env = { ...process.env, ROBAN_DATA_DIR: tmpRoot };
  const adapter = path.join(REPO, 'workflow', 'motion-test-adapter.js');

  const prep = spawnSync(process.execPath, [adapter, 'prepare', 'SJ-21'], {
    input: JSON.stringify({ mode: 'simulate' }),
    encoding: 'utf8',
    env
  });
  assert.equal(prep.status, 0, prep.stderr);
  const prepared = JSON.parse(prep.stdout);
  assert.ok(prepared.motionPlanId);

  const execPayload = JSON.stringify({
    motionPlanId: prepared.motionPlanId,
    testId: 'SJ-21',
    mode: 'simulate',
    trajectoryHash: prepared.trajectoryHash,
    confirm: true,
    motionApproved: true,
    operatorPresent: true,
    workspaceClear: true,
    supportConfirmed: true,
    stopPlan: '离线仿真结束本地进程'
  });

  const first = spawnSync(process.execPath, [adapter, 'execute', 'SJ-21'], {
    input: execPayload,
    encoding: 'utf8',
    env
  });
  assert.equal(first.status, 0, first.stderr);
  const firstOut = JSON.parse(first.stdout);
  assert.equal(firstOut.result.stoppedSafely, true);

  // 同一 motionPlanId 再次重放必须被拒绝
  const replay = spawnSync(process.execPath, [adapter, 'execute', 'SJ-21'], {
    input: execPayload,
    encoding: 'utf8',
    env
  });
  assert.notEqual(replay.status, 0);
  assert.match(replay.stderr, /PLAN_CONSUMED|PLAN_REQUIRED/);

  // remote 模式未先 prepare 传 motionPlanId 必须拒绝
  const remoteNoPlan = spawnSync(process.execPath, [adapter, 'execute', 'SJ-21'], {
    input: JSON.stringify({ mode: 'remote', remote: { host: '192.0.2.10' } }),
    encoding: 'utf8',
    env
  });
  assert.notEqual(remoteNoPlan.status, 0);
  assert.match(remoteNoPlan.stderr, /PLAN_REQUIRED/);
});

test('acceptance report, persistent motion history, 409 recommendations and HTTP fleet endpoints integrate cleanly', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-wave4-srv-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  // 预置一台带 J14 故障的台账机器与一条静态体检记录 + 一条实机运动记录
  fleetRegistry.upsert(tmpRoot, {
    id: 'R-14',
    name: '14号实验机',
    host: '192.0.2.42',
    user: 'lemon',
    model: 'Roban 2.0',
    disabledJointIds: [14],
    notes: '右肩外展故障测试'
  });
  fleetRegistry.updateSelfcheck(tmpRoot, 'R-14', {
    status: 'ok',
    hostname: 'lemon-NUC11PAHi5',
    robotModel: 'Roban 2.0',
    summary: { ok: 12, warn: 0, fail: 0, unknown: 0 },
    reportPath: null
  });

  // 写入一条模拟持久化的 remote 运动记录（演示服务重启后仍可补录 observe）
  const simPrepared = flow.prepare({ remote: { host: '192.0.2.42' }, disabledJointIds: [14] }, { testId: 'CP-ARM-RIGHT-NO-ABD', mode: 'remote' });
  const fakeRecord = {
    executionId: 'exec-r14-001',
    inspectionId: 'insp-test-01',
    startedAt: new Date().toISOString(),
    mode: 'remote',
    testId: 'CP-ARM-RIGHT-NO-ABD',
    trajectoryHash: simPrepared.trajectoryHash,
    prepared: simPrepared,
    approval: { mode: 'remote', disabledJointIds: [14], previewConfirmed: true },
    result: {
      stoppedSafely: true,
      errors: [],
      durationMs: 27200,
      preflight: { maxTemperature: 44 },
      postState: { status: 'preReady', masterId: 0 },
      feedbackSource: 'ServoPositions_topic'
    },
    evaluation: {
      verdict: 'inconclusive',
      triage: 'insufficient_evidence',
      softwareStatus: 'ok',
      reasons: [],
      joints: [
        { id: 13, maxAbsErrorDeg: 0.21, rmseDeg: 0.1, returnErrorDeg: 0, sampleRateHz: 50, dataQuality: 'valid', withinThresholds: true },
        { id: 15, maxAbsErrorDeg: 0.18, rmseDeg: 0.09, returnErrorDeg: 0, sampleRateHz: 50, dataQuality: 'valid', withinThresholds: true },
        { id: 19, maxAbsErrorDeg: 0.12, rmseDeg: 0.05, returnErrorDeg: 0, sampleRateHz: 50, dataQuality: 'valid', withinThresholds: true }
      ]
    },
    observation: {}
  };
  acceptanceReport.recordExecution(tmpRoot, {
    robotId: 'R-14',
    host: '192.0.2.42',
    model: 'Roban 2.0',
    inspectionId: 'insp-test-01',
    record: fakeRecord
  });

  const port = 18890 + Math.floor(Math.random() * 500);
  const cleanEnv = { ...process.env };
  for (const k of ['ROBAN_MODEL_API_KEY', 'DEEPSEEK_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'api_key']) {
    delete cleanEnv[k];
  }
  const srvProc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
    cwd: REPO,
    env: {
      ...cleanEnv,
      CLIENT_PORT: String(port),
      CLIENT_HOST: '127.0.0.1',
      ROBAN_DATA_DIR: tmpRoot,
      ROBAN_CONNECT_CHECK: '0'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => { try { srvProc.kill('SIGTERM'); } catch (_) {} });

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/status`);
      if (r.ok) break;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 100));
  }

  async function post(p, body) {
    const r = await fetch(`${baseUrl}${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json() };
  }

  // 1) 建立会话并连接 R-14
  const sessRes = await post('/api/sessions', { title: 'r14' });
  const sessionId = sessRes.body.session.id;
  const conn = await post('/api/connect', { sessionId, host: '192.0.2.42', user: 'lemon', port: 22 });
  assert.equal(conn.status, 200);

  // 2) plan-suite 自动合并台账中的 disabledJointIds=[14]
  const suite = await post('/api/motion/plan-suite', { sessionId, supportMode: 'ground_then_suspended' });
  assert.equal(suite.status, 200);
  assert.deepEqual(suite.body.disabledJointIds, [14]);
  assert.ok(suite.body.steps.some(s => s.testId === 'CP-ARM-RIGHT-NO-ABD'));

  // 3) prepare CP-ARMS-FULL 自动命中台账 J14 返回 409 且附带 recommendedAlternatives
  const blocked = await post('/api/motion/prepare', { sessionId, testId: 'CP-ARMS-FULL', mode: 'remote' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'JOINT_DISABLED');
  assert.deepEqual(blocked.body.blockedJointIds, [14]);
  assert.ok(Array.isArray(blocked.body.recommendedAlternatives) && blocked.body.recommendedAlternatives.length >= 2);
  assert.ok(blocked.body.recommendedAlternatives.some(a => a.testId === 'CP-ARM-RIGHT-NO-ABD'));

  // 4) 服务重启后通过 /api/motion/observe 补录持久化运动记录的人工观察
  const obs = await post('/api/motion/observe', {
    sessionId,
    executionId: 'exec-r14-001',
    observation: { physicalMotionMatchesPreview: true, directionCorrect: true, notes: '右臂前举避让正常' }
  });
  assert.equal(obs.status, 200);
  assert.equal(obs.body.verdict, 'pass');

  // 5) 生成单机综合验收报告 -> 落盘到 reports/fleet/acceptance-R-14.md（每台仅保留最新版），且可被 /api/reports 与 /api/fleet/export 发现
  const rep = await post('/api/fleet/report', { robotId: 'R-14', inspectionId: 'insp-test-01' });
  assert.equal(rep.status, 200);
  assert.equal(rep.body.reportPath, 'reports/fleet/acceptance-R-14.md');
  assert.equal(rep.body.overallStatus, '验机进行中'); // 仅测了 3/21，不得误判局部受限可用
  assert.ok(rep.body.markdown.includes('192.0.2.42'));
  assert.ok(rep.body.markdown.includes('J14'));
  assert.ok(rep.body.markdown.includes('0.210')); // 数组形式的 evaluation.joints 按 m.id 正确写入 J13 误差
  assert.ok(rep.body.markdown.includes('关节运动正常'));
  assert.ok(!rep.body.markdown.includes('student_software'));
  assert.equal(rep.body.motionSummary.passedCount, 3);

  // 5b) P0 校验：会话连在 R-14，传入另一台健康机器人的 robotId 不得绕过 J14 隔离
  fleetRegistry.upsert(tmpRoot, { id: 'R-HEALTHY', name: '健康机', host: '192.0.2.99', user: 'lemon', disabledJointIds: [] });
  const spoof = await post('/api/motion/prepare', { sessionId, robotId: 'R-HEALTHY', testId: 'CP-ARMS-FULL', mode: 'remote' });
  assert.equal(spoof.status, 409);
  assert.equal(spoof.body.code, 'ROBOT_CHANGED');

  // 5c) P1 校验：软件异常记录经重启后补录肯定观察，绝不可改判为 pass
  acceptanceReport.recordExecution(tmpRoot, {
    robotId: 'R-14',
    host: '192.0.2.42',
    model: 'Roban 2.0',
    inspectionId: 'insp-test-01',
    record: {
      ...fakeRecord,
      executionId: 'exec-r14-sw-bad',
      evaluation: {
        verdict: 'abnormal',
        triage: 'suspected_device',
        softwareStatus: 'abnormal',
        joints: [{ id: 13, maxAbsErrorDeg: 4.5, returnErrorDeg: 2.1, sampleRateHz: 50, dataQuality: 'valid', withinThresholds: false }]
      }
    }
  });
  const obsBad = await post('/api/motion/observe', {
    sessionId,
    executionId: 'exec-r14-sw-bad',
    observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
  });
  assert.equal(obsBad.status, 200);
  assert.equal(obsBad.body.verdict, 'abnormal');

  // 5d) P2 校验：补录观察后已有综合报告自动刷新，不再返回旧的“验机进行中”结论
  const refreshed = await (await fetch(`${baseUrl}/api/fleet/report?robotId=R-14`)).json();
  assert.equal(refreshed.ok, true);
  assert.ok(refreshed.markdown.includes('建议报修换机'));

  const listRep = await (await fetch(`${baseUrl}/api/reports`)).json();
  assert.ok(listRep.reports.some(r => r.id === refreshed.reportPath));

  const ledgerMd = await (await fetch(`${baseUrl}/api/fleet/export?format=md`)).json();
  assert.ok(ledgerMd.markdown.includes(refreshed.reportPath));

  const ledgerCsv = await (await fetch(`${baseUrl}/api/fleet/export?format=csv`)).text();
  assert.ok(ledgerCsv.includes('acceptance_report_path'));
  assert.ok(ledgerCsv.includes(refreshed.reportPath));

  // 5e) P2 校验：J3、J4 同时隔离时请求左腿矢状面不返回无关的右腿/偏航用例
  const altJ34 = degrade.recommendAlternatives({ testId: 'CP-LEG-LEFT-PITCH-SUSPENDED', disabledJointIds: [3, 4], supportMode: 'suspended' });
  assert.equal(altJ34.recommendedAlternatives.length, 0);
  assert.match(altJ34.decisionReason, /多轴故障|报修换机/);

  // 6) 自然语言故障关节申报 -> 服务端确认 -> 自动贯穿 prepare 与断连失效闭环
  const regRes = await (await fetch(`${baseUrl}/api/motion/registry`)).json();
  assert.ok(Array.isArray(regRes.symptomCatalog) && regRes.symptomCatalog.length >= 10);

  // 6a) 模糊描述触发 needs_clarification；未传 clarificationResolved=true 时即使带 confirmedJointIds 也不得绕过
  const ambRes = await post('/api/motion/parse-faults', { sessionId, text: '右手抬不起来' });
  assert.equal(ambRes.status, 200);
  assert.equal(ambRes.body.status, 'needs_clarification');
  assert.equal(ambRes.body.needsClarification, true);
  assert.equal(ambRes.body.source, 'rules');
  assert.ok(ambRes.body.draftId);
  const badConfirm = await post('/api/motion/confirm-faults', { sessionId, draftId: ambRes.body.draftId });
  assert.equal(badConfirm.status, 400);
  assert.equal(badConfirm.body.code, 'CLARIFICATION_REQUIRED');
  const bypassConfirm = await post('/api/motion/confirm-faults', {
    sessionId,
    draftId: ambRes.body.draftId,
    confirmedJointIds: [14]
  });
  assert.equal(bypassConfirm.status, 400);
  assert.equal(bypassConfirm.body.code, 'CLARIFICATION_REQUIRED');
  // 省略 draftId 或传 confirmedJointIds=null 均不得绕过未澄清草稿
  const omitDraftBypass = await post('/api/motion/confirm-faults', {
    sessionId,
    confirmedJointIds: [14]
  });
  assert.equal(omitDraftBypass.status, 400);
  assert.equal(omitDraftBypass.body.code, 'CLARIFICATION_REQUIRED');
  const nullIdsBypass = await post('/api/motion/confirm-faults', {
    sessionId,
    draftId: ambRes.body.draftId,
    confirmedJointIds: null,
    clarificationResolved: true
  });
  assert.equal(nullIdsBypass.status, 400);
  assert.equal(nullIdsBypass.body.code, 'CLARIFICATION_REQUIRED');
  // 用户显式人工澄清并传 clarificationResolved=true 后才允许确认
  const resolvedConfirm = await post('/api/motion/confirm-faults', {
    sessionId,
    draftId: ambRes.body.draftId,
    confirmedJointIds: [14],
    clarificationResolved: true,
    saveToFleet: false
  });
  assert.equal(resolvedConfirm.status, 200);
  assert.deepEqual(resolvedConfirm.body.effectiveDisabledJointIds, [14]);

  // 6b) 明确描述“左臂没事，就是左膝盖弯不了” -> 解析为 [4]，与 R-14 台账 [14] 合并为 [4, 14]
  const parsedRes = await post('/api/motion/parse-faults', { sessionId, text: '左臂没事，就是左膝盖弯不了', supportMode: 'suspended' });
  assert.equal(parsedRes.status, 200);
  assert.equal(parsedRes.body.status, 'pending_confirmation');
  assert.deepEqual(parsedRes.body.resolvedJointIds, [4]);
  assert.deepEqual(parsedRes.body.mergedDisabledJointIds, [4, 14]);
  assert.deepEqual(parsedRes.body.excluded, ['左臂没事']);

  // 仅持 draftId 时可通过 GET /api/motion/fault-draft 取回完整草稿供确认弹窗核对
  const draftRead = await (await fetch(`${baseUrl}/api/motion/fault-draft?sessionId=${encodeURIComponent(sessionId)}&draftId=${encodeURIComponent(parsedRes.body.draftId)}`)).json();
  assert.equal(draftRead.ok, true);
  assert.deepEqual(draftRead.resolvedJointIds, [4]);
  assert.deepEqual(draftRead.mergedDisabledJointIds, [4, 14]);

  // plan-suite 携带 faultDescription 保持只读，不修改台账中的 disabledJointIds
  const previewSuite = await post('/api/motion/plan-suite', { sessionId, faultDescription: '左膝盖弯不了', supportMode: 'suspended' });
  assert.equal(previewSuite.status, 200);
  assert.equal(previewSuite.body.status, 'pending_confirmation');
  assert.deepEqual(fleetRegistry.get(tmpRoot, 'R-14').disabledJointIds, [14]);

  // 6c) confirm-faults 仅临时生效（saveToFleet:false），后续 prepare 即使不传 disabledJointIds 也自动拦截 J4
  const confRes = await post('/api/motion/confirm-faults', {
    sessionId,
    draftId: parsedRes.body.draftId,
    saveToFleet: false
  });
  assert.equal(confRes.status, 200);
  assert.equal(confRes.body.status, 'confirmed');
  assert.equal(confRes.body.savedToFleet, false);
  assert.deepEqual(confRes.body.effectiveDisabledJointIds, [4, 14]);
  assert.deepEqual(fleetRegistry.get(tmpRoot, 'R-14').disabledJointIds, [14]);

  // 6c2) 连续第二次申报 J10 并确认时，不得丢失已确认的临时隔离 J4
  const parsed2 = await post('/api/motion/parse-faults', { sessionId, text: '右膝盖弯不了', supportMode: 'suspended' });
  assert.equal(parsed2.status, 200);
  assert.deepEqual(parsed2.body.mergedDisabledJointIds, [4, 10, 14]);
  const conf2 = await post('/api/motion/confirm-faults', {
    sessionId,
    draftId: parsed2.body.draftId,
    saveToFleet: false
  });
  assert.equal(conf2.status, 200);
  assert.deepEqual(conf2.body.effectiveDisabledJointIds, [4, 10, 14]);

  const blockedByTempConf = await post('/api/motion/prepare', {
    sessionId,
    testId: 'CP-LEG-LEFT-PITCH-SUSPENDED',
    mode: 'remote'
  });
  assert.equal(blockedByTempConf.status, 409);
  assert.equal(blockedByTempConf.body.code, 'JOINT_DISABLED');
  assert.ok(blockedByTempConf.body.blockedJointIds.includes(4));

  // 6d) 显式解除已修复关节（clearJointIds）+ saveToFleet:true 可写回台账
  const clearRes = await post('/api/motion/confirm-faults', {
    sessionId,
    confirmedJointIds: [4],
    clearJointIds: [10, 14],
    saveToFleet: true
  });
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.body.savedToFleet, true);
  assert.deepEqual(clearRes.body.effectiveDisabledJointIds, [4]);
  assert.deepEqual(fleetRegistry.get(tmpRoot, 'R-14').disabledJointIds, [4]);

  // 6e) 断开连接后，旧 faultConfirmationId 失效；未连接状态下 A 机草稿不可跨机确认写入 B 机台账
  await post('/api/disconnect', { sessionId });
  const staleConf = await post('/api/motion/plan-suite', {
    sessionId,
    faultConfirmationId: clearRes.body.faultConfirmationId
  });
  assert.equal(staleConf.status, 428);
  assert.equal(staleConf.body.code, 'CONFIRMATION_REQUIRED');

  fleetRegistry.upsert(tmpRoot, { id: 'R-B', name: 'B号机', host: '192.0.2.77', user: 'lemon', disabledJointIds: [6] });
  const draftA = await post('/api/motion/parse-faults', { sessionId, robotId: 'R-14', text: '右膝盖弯不了' });
  assert.equal(draftA.status, 200);
  const crossConfirm = await post('/api/motion/confirm-faults', {
    sessionId,
    robotId: 'R-B',
    draftId: draftA.body.draftId,
    saveToFleet: true
  });
  assert.equal(crossConfirm.status, 409);
  assert.equal(crossConfirm.body.code, 'ROBOT_CHANGED');
  assert.deepEqual(fleetRegistry.get(tmpRoot, 'R-B').disabledJointIds, [6]);
});

test('natural-language joint fault parser handles negation, contrast, side inheritance, ID boundaries and conflicts', () => {
  const cases = [
    ['右胳膊平举抬不起来', [14], false],
    ['左膝盖弯不了', [4], false],
    ['左臂没事，就是右腿分不开', [8], false],
    ['不是左腿是右膝', [10], false],
    ['左膝正常，右膝卡死', [10], false],
    ['右肩前平举不行', [13], false],
    ['右脚掌左右翻不动', [12], false],
    ['右膝卡了两次', [10], false],
    ['右肩前举正常但侧举扫齿', [14], false],
    ['右手指头卡了', [19], false],
    ['14、15号关节卡死', [14, 15], false],
    ['右胳膊平举抬不起来，左膝盖弯不了', [4, 14], false],
    ['左膝不能正常弯曲', [4], false],
    ['右肩不能正常侧举', [14], false],
    ['J12转动不顺畅', [12], false],
    ['左膝盖弯曲不顺畅', [4], false],
    ['左膝无异常', [], false],
    ['左膝没卡住', [], false],
    ['左膝没异响', [], false],
    ['左膝没有坏', [], false],
    ['左膝没发烫', [], false],
    ['左膝没有卡住', [], false],
    ['都正常', [], false]
  ];
  for (const [text, expectedIds, expectedClarify] of cases) {
    const out = jointParser.parseJointFaults(text);
    assert.deepEqual(out.resolvedJointIds, expectedIds, `解析失败: ${text}`);
    assert.equal(out.needsClarification, expectedClarify, `澄清标记错误: ${text}`);
  }

  // 歧义与未识别必须触发 needsClarification
  const ambHand = jointParser.parseJointFaults('右手抬不起来');
  assert.equal(ambHand.needsClarification, true);
  assert.deepEqual(ambHand.ambiguous[0].candidates.map(c => c.id), [14, 13]);

  const bareLift = jointParser.parseJointFaults('抬不起来');
  assert.equal(bareLift.needsClarification, true);
  assert.deepEqual(bareLift.resolvedJointIds, []);

  assert.deepEqual(jointParser.parseJointFaults('114号机器').resolvedJointIds, []);
  assert.deepEqual(jointParser.parseJointFaults('第3次测试').resolvedJointIds, []);

  // 部分命中 + 未识别（如“腰也歪了”）不得放行，且触发 poseCheckRequired
  const partial = jointParser.parseJointFaults('左膝坏了，腰也歪了');
  assert.deepEqual(partial.resolvedJointIds, [4]);
  assert.equal(partial.needsClarification, true);
  assert.equal(partial.poseCheckRequired, true);
  assert.deepEqual(partial.unmatched, ['腰也歪了']);

  // 显式编号与部位冲突进入确认
  const conflict = jointParser.parseJointFaults('J14左膝卡死');
  assert.equal(conflict.needsClarification, true);
  assert.deepEqual(conflict.resolvedJointIds, []);
  assert.deepEqual(conflict.ambiguous[0].candidates.map(c => c.id), [4, 14]);

  // 提及已修复只生成解除建议，不直接删除
  const rep = jointParser.parseJointFaults('右肩外展修好了，左肘还在响');
  assert.deepEqual(rep.resolvedJointIds, [18]);
  assert.deepEqual(rep.repairedSuggestions.map(x => x.id), [14]);

  // 模型层工具与动作卡注册完整，前端具备 motion_fault_review 分支
  assert.ok(modelModule.ACTIONS.motion_fault_review);
  assert.ok(modelModule.TOOLS.some(t => t.name === 'parse_motion_faults'));
  assert.ok(modelModule.TOOLS.some(t => t.name === 'plan_motion_suite'));
  const proposalsJs = fs.readFileSync(path.join(REPO, 'client', 'public', 'js', 'controllers', 'proposals.js'), 'utf8');
  assert.match(proposalsJs, /action === 'motion_fault_review'/);
  const apiJs = fs.readFileSync(path.join(REPO, 'client', 'public', 'js', 'api.js'), 'utf8');
  assert.match(apiJs, /motionConfirmFaults:/);
});

test('hybrid rule+LLM fault parser handles auto-trigger, 4 merge scenarios, timeout/invalid fallback and ID conflict protection', async () => {
  // 1) 触发策略：简单明确短句不调模型；长句/现象词/未识别/always 才调模型；useLlm=false 关闭优先
  const shortRule = jointParser.parseJointFaults('左膝盖弯不了');
  assert.equal(faultHybrid.shouldInvokeLlm('左膝盖弯不了', shortRule, { hasKey: true, llmMode: 'auto' }), false);
  assert.equal(faultHybrid.shouldInvokeLlm('左膝盖弯不了', shortRule, { hasKey: true, llmMode: 'always' }), true);
  assert.equal(faultHybrid.shouldInvokeLlm('左膝盖弯不了', shortRule, { hasKey: true, llmMode: 'always', useLlm: false }), false);
  assert.equal(faultHybrid.shouldInvokeLlm('蹲下去右脚外侧翘起来', jointParser.parseJointFaults('蹲下去右脚外侧翘起来'), { hasKey: true, llmMode: 'auto' }), true);
  assert.equal(faultHybrid.shouldInvokeLlm('蹲下去右脚外侧翘起来', jointParser.parseJointFaults('蹲下去右脚外侧翘起来'), { hasKey: false, llmMode: 'auto' }), false);

  const mockTurn = (payloadObj) => async () => ({
    content: [{ type: 'text', text: JSON.stringify(payloadObj) }],
    stopReason: 'end_turn'
  });

  // 2) 场景 A：规则未识别现象（“蹲下去右脚外侧翘起来”）-> 模型补全为 J12 + poseCheckRequired
  const resA = await faultHybrid.parseJointFaultsHybrid('蹲下去右脚外侧翘起来', {
    llmMode: 'auto',
    llmClient: mockTurn({
      matches: [{ id: 12, clause: '蹲下去右脚外侧翘起来', reason: '右脚掌外侧翘起对应右踝滚转' }],
      excluded: [],
      ambiguous: [],
      unmatched: [],
      poseCheckRequired: true,
      summary: '右脚掌侧翻，建议核对右踝滚转（J12）。'
    })
  });
  assert.equal(resA.source, 'hybrid');
  assert.equal(resA.llmUsed, true);
  assert.deepEqual(resA.resolvedJointIds, [12]);
  assert.equal(resA.status, 'pending_confirmation');
  assert.equal(resA.poseCheckRequired, true);
  assert.equal(resA.unmatched.length, 0);

  // 3) 场景 B：规则歧义 -> 模型结合上下文在原候选内消歧
  const resB = await faultHybrid.parseJointFaultsHybrid('右胳膊抬不起来，刚试了往前抬其实挺顺的', {
    llmMode: 'auto',
    llmClient: mockTurn({
      matches: [{ id: 14, clause: '右胳膊抬不起来', reason: '往前抬正常，仅侧平举受限' }],
      excluded: ['刚试了往前抬其实挺顺的'],
      ambiguous: [],
      unmatched: [],
      poseCheckRequired: false,
      summary: '定位为右肩外展（J14）。'
    })
  });
  assert.equal(resB.source, 'hybrid');
  assert.deepEqual(resB.resolvedJointIds, [14]);
  assert.equal(resB.needsClarification, false);

  // 4) 场景 C：规则与模型对同一分句给出不同编号 -> 标为 kind='disagreement'，必须人工选择
  const resC = await faultHybrid.parseJointFaultsHybrid('右胳膊平举抬不起来', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [{ id: 13, clause: '右胳膊平举抬不起来', reason: '模型误判为前举' }],
      excluded: [],
      ambiguous: [],
      unmatched: [],
      poseCheckRequired: false
    })
  });
  assert.equal(resC.source, 'hybrid');
  assert.equal(resC.status, 'needs_clarification');
  assert.equal(resC.disagreements.length, 1);
  assert.equal(resC.disagreements[0].kind, 'disagreement');
  assert.deepEqual(resC.disagreements[0].candidates.map(c => c.id), [13, 14]);
  assert.deepEqual(resC.resolvedJointIds, []);

  // 5) 场景 D：规则判故障，模型却判正常 -> 保留规则证据并标为 fault_vs_normal 分歧，绝不静默放行
  const resD = await faultHybrid.parseJointFaultsHybrid('左膝盖弯不了', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [],
      excluded: ['左膝盖弯不了'],
      ambiguous: [],
      unmatched: [],
      poseCheckRequired: false
    })
  });
  assert.equal(resD.status, 'needs_clarification');
  assert.equal(resD.disagreements.length, 1);
  assert.equal(resD.disagreements[0].disagreementType, 'fault_vs_normal');
  assert.deepEqual(resD.disagreements[0].candidates.map(c => c.id), [4]);

  // 6) 显式编号与部位冲突（J14左膝卡死）永不被模型自动覆盖
  const resConflict = await faultHybrid.parseJointFaultsHybrid('J14左膝卡死', {
    llmMode: 'auto',
    llmClient: mockTurn({
      matches: [{ id: 4, clause: 'J14左膝卡死', reason: '按部位选左膝' }],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resConflict.status, 'needs_clarification');
  assert.deepEqual(resConflict.resolvedJointIds, []);
  assert.deepEqual(resConflict.ambiguous[0].candidates.map(c => c.id), [4, 14]);

  // 7) 超时 / 非法 JSON / 越界编号 / tool_use -> 优雅回退本地规则结果
  const resTimeout = await faultHybrid.parseJointFaultsHybrid('蹲下去右脚外侧翘起来', {
    llmMode: 'auto',
    llmClient: async () => { throw Object.assign(new Error('timeout'), { code: 'MODEL_TIMEOUT' }); }
  });
  assert.equal(resTimeout.source, 'rules');
  assert.equal(resTimeout.fallbackReason, 'MODEL_TIMEOUT');

  const resBadId = await faultHybrid.parseJointFaultsHybrid('蹲下去右脚外侧翘起来', {
    llmMode: 'auto',
    llmClient: mockTurn({ matches: [{ id: 99, clause: '蹲下去右脚外侧翘起来', reason: '越界' }] })
  });
  assert.equal(resBadId.source, 'rules');
  assert.equal(resBadId.fallbackReason, 'llm_invalid_match_id');

  const resToolUse = await faultHybrid.parseJointFaultsHybrid('蹲下去右脚外侧翘起来', {
    llmMode: 'auto',
    llmClient: async () => ({ content: [{ type: 'tool_use', name: 'x', input: {} }], stopReason: 'tool_use' })
  });
  assert.equal(resToolUse.source, 'rules');
  assert.equal(resToolUse.fallbackReason, 'llm_unexpected_tool_use');

  // 7b) 反向分歧：规则排除“J12正常”，模型判 J12 异常 -> 标为 normal_vs_fault 分歧，不静默并入 resolvedJointIds
  const resNormVsFault = await faultHybrid.parseJointFaultsHybrid('J12正常', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [{ id: 12, clause: 'J12正常', reason: '模型怀疑异常' }],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resNormVsFault.status, 'needs_clarification');
  assert.deepEqual(resNormVsFault.resolvedJointIds, []);
  assert.equal(resNormVsFault.disagreements[0].disagreementType, 'normal_vs_fault');

  // 跨分句覆盖正常排除项（J12正常，躯干异响）同样拦截为 normal_vs_fault 分歧
  const resCrossExcl = await faultHybrid.parseJointFaultsHybrid('J12正常，躯干异响', {
    llmMode: 'auto',
    llmClient: mockTurn({
      matches: [{ id: 12, clause: 'J12正常，躯干异响', reason: '跨分句覆盖' }],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resCrossExcl.status, 'needs_clarification');
  assert.deepEqual(resCrossExcl.resolvedJointIds, []);
  assert.equal(resCrossExcl.disagreements[0].disagreementType, 'normal_vs_fault');

  // 7c) 模型凭空编造原文不存在的分句、追加虚构长句、或单字证据 -> 均拒收 ungrounded_clause 并回退规则
  const resHallucinate = await faultHybrid.parseJointFaultsHybrid('J12坏了', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [
        { id: 12, clause: 'J12坏了', reason: '原话显式编号' },
        { id: 13, clause: '右肩故障', reason: '凭空编造' }
      ],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resHallucinate.source, 'rules');
  assert.equal(resHallucinate.fallbackReason, 'llm_ungrounded_clause');
  assert.deepEqual(resHallucinate.resolvedJointIds, [12]);

  const resAppendFake = await faultHybrid.parseJointFaultsHybrid('躯干异响', {
    llmMode: 'auto',
    llmClient: mockTurn({
      matches: [{ id: 13, clause: '躯干异响，J13坏了', reason: '虚构追加' }],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resAppendFake.source, 'rules');
  assert.equal(resAppendFake.fallbackReason, 'llm_ungrounded_clause');

  const resSingleChar = await faultHybrid.parseJointFaultsHybrid('J12坏了', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [
        { id: 12, clause: 'J12坏了', reason: '原话' },
        { id: 13, clause: '坏', reason: '单字凑证据' }
      ],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resSingleChar.source, 'rules');
  assert.equal(resSingleChar.fallbackReason, 'llm_ungrounded_clause');

  const resPunctOnly = await faultHybrid.parseJointFaultsHybrid('？！', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [{ id: 13, clause: '坏', reason: '纯标点输入虚构' }],
      excluded: [],
      ambiguous: [],
      unmatched: []
    })
  });
  assert.equal(resPunctOnly.source, 'rules');
  assert.equal(resPunctOnly.fallbackReason, 'llm_ungrounded_clause');
  assert.deepEqual(resPunctOnly.resolvedJointIds, []);

  // 7d) 空对象 {} 拒绝；模型新增 unmatched 保留；发往模型的提示词自动脱敏 IP 与密钥
  const resEmpty = await faultHybrid.parseJointFaultsHybrid('蹲下去右脚外侧翘起来', {
    llmMode: 'auto',
    llmClient: mockTurn({})
  });
  assert.equal(resEmpty.source, 'rules');
  assert.equal(resEmpty.fallbackReason, 'llm_missing_required_fields');

  const resUnmKeep = await faultHybrid.parseJointFaultsHybrid('左膝盖弯不了且躯干异响', {
    llmMode: 'always',
    llmClient: mockTurn({
      matches: [{ id: 4, clause: '左膝盖弯不了', reason: '左膝异常' }],
      excluded: [],
      ambiguous: [],
      unmatched: ['躯干异响']
    })
  });
  assert.equal(resUnmKeep.status, 'needs_clarification');
  assert.ok(resUnmKeep.unmatched.includes('躯干异响'));

  const promptSafe = faultHybrid.buildHybridPrompt('192.168.1.99 密码:mySecret sk-abcdef sk-abcdefghijklmno 右膝卡死', jointParser.parseJointFaults('右膝卡死'));
  assert.ok(!promptSafe.userContent.includes('192.168.1.99'));
  assert.ok(!promptSafe.userContent.includes('mySecret'));
  assert.ok(!promptSafe.userContent.includes('sk-abcdef'));
  assert.ok(!promptSafe.userContent.includes('sk-abcdefghijklmno'));

  // 8) deepseek-client.js 在 tools=[] 时省略 tools 与 tool_choice（验证请求载荷构造）
  const deepseekClient = require('../skills/deepseek-client');
  const origFetch = global.fetch;
  const capturedBodies = [];
  global.fetch = async (_url, opts) => {
    capturedBodies.push(JSON.parse(opts.body));
    return {
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: '{}' }],
        choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
        usage: {}
      })
    };
  };
  try {
    await deepseekClient.callDeepSeekTurn({
      config: { apiKey: 'test-key-ascii', baseUrl: 'https://api.deepseek.com/anthropic', protocol: 'anthropic', model: 'm', timeoutMs: 5000, sessionId: '' },
      system: 'sys',
      conversation: [{ role: 'user', content: 'hi' }],
      tools: []
    });
    await deepseekClient.callDeepSeekTurn({
      config: { apiKey: 'test-key-ascii', baseUrl: 'https://api.deepseek.com/v1', protocol: 'openai', model: 'm', timeoutMs: 5000, sessionId: '' },
      system: 'sys',
      conversation: [{ role: 'user', content: 'hi' }],
      tools: []
    });
  } finally {
    global.fetch = origFetch;
  }
  assert.equal(capturedBodies.length, 2);
  assert.equal('tools' in capturedBodies[0], false);
  assert.equal('tool_choice' in capturedBodies[0], false);
  assert.equal('tools' in capturedBodies[1], false);
  assert.equal('tool_choice' in capturedBodies[1], false);
});

test('deflected disabled joint triggers clearance block in planner and preflight DISABLED_JOINT_OFFSET in executor', () => {
  // J1 隔离时，即使 CP-LEGS-PITCH-SUSPENDED 本身不驱动 J1，也应给出同部位隔离净空提示
  const normalJ1 = degrade.planInspectionSuite({ disabledJointIds: [1], supportMode: 'suspended', includeHead: false, includeArms: false });
  const pitchStep = normalJ1.steps.find(s => s.testId === 'CP-LEGS-PITCH-SUSPENDED');
  assert.ok(pitchStep && pitchStep.clearanceNotice);

  // J2 隔离且向内偏转至 +3° 时，50Hz 包络复核应检出双脚最小间距 < 0.12m 并标记 clearanceBlocked
  const deflectedJ2 = degrade.planInspectionSuite({
    disabledJointIds: [2],
    disabledPoseOverrides: { 2: 3 },
    supportMode: 'suspended',
    includeHead: false,
    includeArms: false
  });
  const blockedClearance = deflectedJ2.steps.find(s => s.testId === 'CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE');
  assert.equal(blockedClearance.clearanceBlocked, true);
  assert.ok(blockedClearance.envelopeCheck.minFootDistM < 0.12);

  // motion_executor.py 预检拦截同部位偏转隔离关节
  const runner = require('../skills/motion-run');
  const p = { ...registry.prepare('CP-ARM-RIGHT-NO-ABD').plan, executionId: 'offset-check', disabledJointIds: [14] };
  p.samples = [p.samples[0], p.samples[1], { t: 0.04, targets: p.samples[0].targets }];
  const script = runner.remoteScript(p).split("<<'ROBAN_EXECUTOR'\n")[1].split('\nROBAN_EXECUTOR')[0];
  const mock = `
import sys, types
from types import SimpleNamespace as Obj
sys.argv = ['motion_executor.py', '--ros']
for name in ['bodyhub','sensor_msgs','bodyhub.msg','sensor_msgs.msg','bodyhub.srv','rospy']:
    sys.modules[name] = types.ModuleType(name)
import rospy, bodyhub
bodyhub.srv = sys.modules['bodyhub.srv']
for name in ['SrvString','SrvTLSstring','SrvServoAllRead','SrvState','SrvPresentTemperature']:
    setattr(bodyhub.srv, name, name)
sys.modules['bodyhub.msg'].ServoPositionAngle = Obj
sys.modules['bodyhub.msg'].JointControlPoint = Obj
sys.modules['sensor_msgs.msg'].JointState = Obj
angles = [0,-1.81067,19.2848,-34.5006,-15.2158,-1.81067,0,1.81067,-19.2848,34.5006,15.2158,1.81067,0,-55.0,-15,0,70,15,0,0,0,0]
rospy.init_node = rospy.wait_for_service = rospy.on_shutdown = lambda *a, **kw: None
rospy.is_shutdown = lambda: False
rospy.get_master = lambda: Obj(getSystemState=lambda: (1, '', [[], [], []]))
def proxy(path, kind):
    name = path.split('/')[-1]
    def handle(*args):
        if name == 'GetStatus': return Obj(data='preReady', jointQueueSize=0, poseQueueSize=0)
        if name == 'GetMasterID': return Obj(data=0)
        if name == 'PresentTemperature': return Obj(presentTemperature=[30]*22)
        if name == 'GetJointAngle': return Obj(getData=angles)
        return Obj(stateRes=21)
    return handle
rospy.ServiceProxy = proxy
rospy.Subscriber = lambda *a, **kw: Obj(get_num_connections=lambda: 1)
rospy.Publisher = lambda *a, **kw: Obj(get_num_connections=lambda: 1, publish=lambda m: None)
exec(compile(sys.stdin.read(), 'motion_executor.py', 'exec'))
`;
  const res = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', mock], {
    input: script,
    encoding: 'utf8',
    timeout: 8000
  });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.errors, ['DISABLED_JOINT_OFFSET']);
  assert.deepEqual(out.preflight.offsetDisabledJointIds, [14]);

  // 髋滚转 J2 隔离且向内偏转 4° 时，按 3° 收紧容差必须拦截（避免单侧让路双脚间距跌破 12 cm）
  const pHip = { ...registry.prepare('CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE').plan, executionId: 'hip-offset-check', disabledJointIds: [2] };
  pHip.samples = [pHip.samples[0], pHip.samples[1], { t: 0.04, targets: pHip.samples[0].targets }];
  const hipScript = runner.remoteScript(pHip).split("<<'ROBAN_EXECUTOR'\n")[1].split('\nROBAN_EXECUTOR')[0];
  const hipMock = mock.replace(
    'angles = [0,-1.81067,19.2848,-34.5006,-15.2158,-1.81067,0,1.81067,-19.2848,34.5006,15.2158,1.81067,0,-55.0,-15,0,70,15,0,0,0,0]',
    'angles = [0,2.18933,19.2848,-34.5006,-15.2158,-1.81067,0,1.81067,-19.2848,34.5006,15.2158,1.81067,0,-70,-15,0,70,15,0,0,0,0]'
  );
  const hipRes = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', hipMock], {
    input: hipScript,
    encoding: 'utf8',
    timeout: 8000
  });
  assert.equal(hipRes.status, 0, hipRes.stderr);
  const hipOut = JSON.parse(hipRes.stdout);
  assert.deepEqual(hipOut.errors, ['DISABLED_JOINT_OFFSET']);
  assert.deepEqual(hipOut.preflight.offsetDisabledJointIds, [2]);

  // 双髋同时向内偏转 2.9°（均在单轴 3° 内），平移后 50Hz 联合净空复核必须拦截 CLEARANCE_VIOLATION
  const dualMock = mock.replace(
    'angles = [0,-1.81067,19.2848,-34.5006,-15.2158,-1.81067,0,1.81067,-19.2848,34.5006,15.2158,1.81067,0,-55.0,-15,0,70,15,0,0,0,0]',
    'angles = [0,1.08933,19.2848,-34.5006,-15.2158,-1.81067,0,-1.08933,-19.2848,34.5006,15.2158,1.81067,0,-70,-15,0,70,15,0,0,0,0]'
  );
  const dualRes = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', dualMock], {
    input: hipScript,
    encoding: 'utf8',
    timeout: 8000
  });
  assert.equal(dualRes.status, 0, dualRes.stderr);
  const dualOut = JSON.parse(dualRes.stdout);
  assert.deepEqual(dualOut.errors, ['CLEARANCE_VIOLATION']);
  assert.ok(dualOut.preflight.envelopeCheck == null || dualOut.preflight.envelopeCheck.minFootDistM < 0.12);

  // 即使设置了 allowOffsetDisabledJoints=true，联合净空复核仍不可被绕过
  const pHipAllow = { ...pHip, allowOffsetDisabledJoints: true };
  const hipAllowScript = runner.remoteScript(pHipAllow).split("<<'ROBAN_EXECUTOR'\n")[1].split('\nROBAN_EXECUTOR')[0];
  const dualAllowRes = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', dualMock], {
    input: hipAllowScript,
    encoding: 'utf8',
    timeout: 8000
  });
  assert.equal(dualAllowRes.status, 0, dualAllowRes.stderr);
  const dualAllowOut = JSON.parse(dualAllowRes.stdout);
  assert.deepEqual(dualAllowOut.errors, ['CLEARANCE_VIOLATION']);
});

test('cross-batch observation never overwrites active batch ledger and static selfcheck status matrix is strict', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-matrix-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  fleetRegistry.upsert(tmpRoot, { id: 'R-M', name: '矩阵测试机', host: '192.0.2.88', user: 'lemon', disabledJointIds: [] });

  // 辅助：快速为指定批次写入全部 22 轴通过记录
  const all22 = Array.from({ length: 22 }, (_, i) => i + 1);
  function seedBatch(inspectionId, execId, { verdict = 'pass', softwareStatus = 'ok', observation = { physicalMotionMatchesPreview: true, directionCorrect: true } } = {}) {
    acceptanceReport.recordExecution(tmpRoot, {
      robotId: 'R-M',
      host: '192.0.2.88',
      inspectionId,
      record: {
        executionId: execId,
        inspectionId,
        startedAt: new Date().toISOString(),
        mode: 'remote',
        testId: 'CP-ALL-MOCK',
        trajectoryHash: 'h',
        prepared: { testCase: { version: 1, jointIds: all22, testedJointIds: all22 }, plan: { jointIds: all22 }, testedJointIds: all22 },
        approval: { mode: 'remote' },
        result: { stoppedSafely: true, errors: [], durationMs: 1000, preflight: { maxTemperature: 35 }, postState: { status: 'preReady', masterId: 0 } },
        evaluation: { verdict, triage: verdict === 'pass' ? 'student_software' : 'suspected_device', softwareStatus, joints: all22.map(id => ({ id, maxAbsErrorDeg: 0.1, returnErrorDeg: 0, sampleRateHz: 50, dataQuality: 'valid', withinThresholds: verdict === 'pass' })) },
        observation
      }
    });
  }

  // 1) 静态自检状态矩阵：unknown -> 验机进行中；warn -> 带告警可用；ok -> 可用
  seedBatch('batch-A', 'exec-A', { verdict: 'inconclusive', softwareStatus: 'ok', observation: {} });
  fleetRegistry.updateSelfcheck(tmpRoot, 'R-M', { status: 'unknown', summary: { ok: 0, warn: 0, fail: 0, unknown: 5 } });
  const rUnk = acceptanceReport.generateAcceptanceReport(tmpRoot, { robotId: 'R-M', inspectionId: 'batch-A' });
  assert.equal(rUnk.overallStatus, '验机进行中');

  seedBatch('batch-A', 'exec-A', { verdict: 'pass', softwareStatus: 'ok' });
  const rUnkAfterPass = acceptanceReport.generateAcceptanceReport(tmpRoot, { robotId: 'R-M', inspectionId: 'batch-A' });
  assert.equal(rUnkAfterPass.overallStatus, '验机进行中'); // 静态自检 unknown 时 22 轴全通也不得判可用

  fleetRegistry.updateSelfcheck(tmpRoot, 'R-M', { status: 'warn', summary: { ok: 11, warn: 1, fail: 0, unknown: 0 } });
  const rWarn = acceptanceReport.generateAcceptanceReport(tmpRoot, { robotId: 'R-M', inspectionId: 'batch-A' });
  assert.equal(rWarn.overallStatus, '带告警可用');

  fleetRegistry.updateSelfcheck(tmpRoot, 'R-M', { status: 'ok', summary: { ok: 12, warn: 0, fail: 0, unknown: 0 } });
  const rOk1 = acceptanceReport.generateAcceptanceReport(tmpRoot, { robotId: 'R-M', inspectionId: 'batch-A' });
  const rOk2 = acceptanceReport.generateAcceptanceReport(tmpRoot, { robotId: 'R-M', inspectionId: 'batch-A' });
  assert.equal(rOk1.overallStatus, '可用');
  assert.equal(rOk1.reportPath, 'reports/fleet/acceptance-R-M.md');
  assert.equal(rOk2.reportPath, rOk1.reportPath, '每台机器人应只保留最新一份固定文件名报告');

  // 2) 开启新活跃批次 B 且检出异常 -> 生成报告为「建议报修换机」
  seedBatch('batch-B', 'exec-B', { verdict: 'abnormal', softwareStatus: 'abnormal', observation: { physicalMotionMatchesPreview: true, directionCorrect: true } });
  const rB = acceptanceReport.generateAcceptanceReport(tmpRoot, { robotId: 'R-M', inspectionId: 'batch-B' });
  assert.equal(rB.overallStatus, '建议报修换机');

  // 3) 此时补录历史批次 A 的肯定观察 -> 绝不可覆盖当前活跃批次 B 的台账结论和最新报告
  acceptanceReport.updatePersistedObservation(tmpRoot, {
    executionId: 'exec-A',
    observation: { physicalMotionMatchesPreview: true, directionCorrect: true, notes: '补录历史批次' },
    evaluation: { verdict: 'pass', triage: 'student_software', reasons: [] }
  });
  const robotAfter = fleetRegistry.get(tmpRoot, 'R-M');
  assert.equal(robotAfter.lastMotion.inspectionId, 'batch-B');
  assert.equal(robotAfter.lastMotion.overallStatus, '建议报修换机');
  assert.equal(robotAfter.lastMotion.reportPath, rB.reportPath);
});

test('pruned 37+12 catalog, default 4-step 22-axis plan, gripper faults and 64 roll-yaw subsets', () => {
  // 1) 健康默认路径精确匹配 4 步并覆盖 22/22 轴
  const defPlan = degrade.planInspectionSuite({ disabledJointIds: [], supportMode: 'ground_then_suspended' });
  assert.deepEqual(defPlan.steps.map(s => s.testId), [
    'CP-HEAD-SWEEP',
    'CP-ARMS-FULL',
    'CP-LEGS-STAND-FULL',
    'CP-LEGS-ROLL-YAW-SUSPENDED'
  ]);
  assert.equal(defPlan.coverage.testableNow, 22);
  assert.equal(defPlan.coverage.uncovered, 0);

  // 2) 健康平地覆盖 20/22，待悬空仅 J1、J7 且升级推荐 CP-LEGS-ROLL-YAW-SUSPENDED
  const standPlan = degrade.planInspectionSuite({ disabledJointIds: [], supportMode: 'standing' });
  assert.deepEqual(standPlan.steps.map(s => s.testId), ['CP-HEAD-SWEEP', 'CP-ARMS-FULL', 'CP-LEGS-STAND-FULL']);
  assert.equal(standPlan.coverage.testableNow, 20);
  assert.deepEqual(standPlan.pendingSuspensionJointIds, [1, 7]);
  assert.deepEqual(standPlan.suspendedUpgradeSteps.map(s => s.testId), ['CP-LEGS-ROLL-YAW-SUSPENDED']);

  // 3) J19/J20 单坏与双坏
  const j19 = degrade.planInspectionSuite({ disabledJointIds: [19], includeHead: false, includeLegs: false });
  assert.deepEqual(j19.steps.map(s => s.testId), ['CP-ARM-LEFT-FULL', 'CP-GRIPPER-LEFT-ONLY', 'CP-ARM-RIGHT-FULL']);
  const j20 = degrade.planInspectionSuite({ disabledJointIds: [20], includeHead: false, includeLegs: false });
  assert.deepEqual(j20.steps.map(s => s.testId), ['CP-ARM-LEFT-FULL', 'CP-ARM-RIGHT-FULL', 'CP-GRIPPER-RIGHT-ONLY']);
  const j1920 = degrade.planInspectionSuite({ disabledJointIds: [19, 20], includeHead: false, includeLegs: false });
  assert.deepEqual(j1920.steps.map(s => s.testId), ['CP-ARM-LEFT-FULL', 'CP-ARM-RIGHT-FULL']);

  // 4) 滚转偏航组全部 64 种隔离组合零遗漏且所有返回步骤均可 prepare
  const ry = [1, 2, 6, 7, 8, 12];
  for (let mask = 0; mask < 64; mask++) {
    const dis = ry.filter((_, i) => (mask >> i) & 1);
    const p = degrade.planInspectionSuite({ disabledJointIds: dis, supportMode: 'suspended' });
    assert.equal(p.coverage.uncovered, 0, `mask=${mask} 存在未归类关节`);
    for (const step of p.steps) {
      assert.ok(registry.getCase(step.testId), `步骤 ${step.testId} 必须可解析`);
      for (const d of dis) assert.ok(!step.jointIds.includes(d));
    }
  }

  // 5) 公开目录 37 项不含历史草案与 planner_only，但 12 条自动排程专用均可 prepare
  const listed = registry.list();
  assert.equal(listed.cases.length, 37);
  assert.equal(listed.plannerOnlyCount, 12);
  assert.ok(listed.cases.every(c => c.catalogGroup !== 'planner_only'));
  assert.ok(!listed.cases.some(c => /^(SJ-0|SJ-1[0-2]|AX-|LG-|RP-|CP-LR-|CP-GRIPPERS-SYNC|CP-LEGS-SQUAT-STAND|CP-LEGS-SWAY-STAND|CP-ARM-RIGHT-ALT|CP-LEGS-SUSPENDED-FULL|CP-LEGS-YAW-STAGED)/.test(c.testId)));
  const plannerOnly = registry.allExecutableCases().filter(c => c.catalogGroup === 'planner_only');
  assert.equal(plannerOnly.length, 12);
  for (const c of plannerOnly) {
    assert.ok(registry.prepare(c.testId).plan.samples.length > 2);
  }
});
