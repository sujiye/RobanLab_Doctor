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
const fleetRegistry = require('../skills/fleet-registry');
const acceptanceReport = require('../skills/acceptance-report');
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

  // 全程深蹲双脚前后与高度对称
  const squat = registry.prepare('CP-LEGS-SQUAT-STAND').plan;
  for (const s of squat.samples) {
    const ang = initAngles.slice();
    for (const [k, v] of Object.entries(s.targets)) ang[Number(k) - 1] = v;
    const p = registry.computeSchematicPose(ang);
    assert.ok(Math.abs(p.endEffectors[6].z - p.endEffectors[12].z) < 1e-6);
    assert.ok(Math.abs(p.endEffectors[6].y - p.endEffectors[12].y) < 1e-6);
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
        assert.ok(!plan.steps.some(s => s.testId === 'CP-LEGS-SQUAT-STAND' || s.testId === 'CP-LEGS-SWAY-STAND'));
        assert.ok(plan.needsSuspension);
      }
    }
  }

  // 经典案例：J14（右肩外展）坏损 -> 左臂完整 + 右臂无外展避碰路线
  const j14Plan = degrade.planInspectionSuite({ disabledJointIds: [14], supportMode: 'ground_then_suspended' });
  const ids14 = j14Plan.steps.map(s => s.testId);
  assert.ok(ids14.includes('CP-ARM-LEFT-FULL'));
  assert.ok(ids14.includes('CP-ARM-RIGHT-NO-ABD'));
  assert.ok(!ids14.includes('CP-ARMS-FULL'));

  // 经典案例：J2（左髋滚转）坏损 -> 悬空态借右腿 J8 (+20°) 让路测偏航与踝滚转
  const j2Plan = degrade.planInspectionSuite({ disabledJointIds: [2], supportMode: 'suspended' });
  const ids2 = j2Plan.steps.map(s => s.testId);
  assert.ok(ids2.includes('CP-LEGS-YAW-RIGHT-CLEARANCE'));
  assert.ok(ids2.includes('CP-LEGS-ANKLE-ROLL-RIGHT-CLEARANCE'));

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

  for (const testId of ['CP-LEGS-YAW-STAGED', 'CP-LEGS-ROLL-SPREAD', 'CP-LEGS-PITCH-SUSPENDED', 'CP-LEGS-YAW-RIGHT-CLEARANCE']) {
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

  // draft 单轴悬空仍禁止实机运行
  const draftPrepared = flow.prepare(ctx, { testId: 'SJ-04', mode: 'remote' });
  assert.throws(
    () => gate.run(ctx, { prepared: draftPrepared, approval: { ...baseApproval, testId: 'SJ-04', trajectoryHash: draftPrepared.trajectoryHash } }),
    /CASE_NOT_APPROVED/
  );

  // 承重支撑依赖：禁用 J4 必须阻断平地侧摆 CP-LEGS-SWAY-STAND
  assert.throws(
    () => flow.prepare({ ...ctx, disabledJointIds: [4] }, { testId: 'CP-LEGS-SWAY-STAND', mode: 'remote' }),
    { code: 'JOINT_DISABLED', statusCode: 409 }
  );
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
  const srvProc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
    cwd: REPO,
    env: {
      ...process.env,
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

  // 5) 生成单机综合验收报告 -> 落盘到 reports/fleet/，且可被 /api/reports 与 /api/fleet/export 发现
  const rep = await post('/api/fleet/report', { robotId: 'R-14', inspectionId: 'insp-test-01' });
  assert.equal(rep.status, 200);
  assert.match(rep.body.reportPath, /^reports\/fleet\/acceptance-R-14-/);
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
});

test('deflected disabled joint triggers clearance block in planner and preflight DISABLED_JOINT_OFFSET in executor', () => {
  // J1 隔离时，即使 CP-LEGS-PITCH-SUSPENDED 本身不驱动 J1，也应给出同部位隔离净空提示
  const normalJ1 = degrade.planInspectionSuite({ disabledJointIds: [1], supportMode: 'suspended', includeHead: false, includeArms: false });
  const pitchStep = normalJ1.steps.find(s => s.testId === 'CP-LEGS-PITCH-SUSPENDED');
  assert.ok(pitchStep && pitchStep.clearanceNotice);

  // J1 偏转至 -15° 时，50Hz 包络复核应检出双脚最小间距 < 0.12m 并标记 clearanceBlocked
  const deflectedJ1 = degrade.planInspectionSuite({
    disabledJointIds: [1],
    disabledPoseOverrides: { 1: -15 },
    supportMode: 'suspended',
    includeHead: false,
    includeArms: false
  });
  const blockedPitch = deflectedJ1.steps.find(s => s.testId === 'CP-LEGS-PITCH-SUSPENDED');
  assert.equal(blockedPitch.clearanceBlocked, true);
  assert.ok(blockedPitch.envelopeCheck.minFootDistM < 0.12);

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
  assert.notEqual(rOk1.reportPath, rOk2.reportPath, '同秒连续生成报告不得覆盖文件名');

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
