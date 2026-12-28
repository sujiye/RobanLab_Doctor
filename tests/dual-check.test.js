'use strict';
/**
 * 双机对照的单元测试（零依赖，node:test）。
 *
 * 运行：node --test tests/dual-check.test.js
 *
 * 覆盖：
 *   1) peer-compare：差异矩阵、共因项、unknown 不确认、关键数值离群；
 *   2) gatePlans：confirmed 保留 ready，common/unconfirmed 转 manual；
 *   3) dual workflow：默认 dry-run，只把差异确认的单元送进修复；
 *   4) dual workflow：--confirm 后只对实际执行的机器人复检/写知识库；
 *   5) 任一机器人不可达：停止并写失败报告，不调用修复。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const peerCompare = require('../skills/peer-compare.js');
const repairPlanSkill = require('../skills/repair-plan.js');
const repairParallelSkill = require('../skills/repair-parallel.js');
const safetySkill = require('../skills/safety.js');
const { runDualCheck } = require('../workflow/dual-check-workflow.js');
const { parseArgs } = require('../workflow/dual-adapter.js');

const HOST_A = '10.0.0.1';
const HOST_B = '10.0.0.2';

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function checkList(items) {
  return {
    checks: items,
    summary: items.reduce(
      (summary, item) => {
        if (summary[item.status] !== undefined) summary[item.status] += 1;
        return summary;
      },
      { ok: 0, warn: 0, fail: 0, unknown: 0 }
    )
  };
}

function probeFor(overrides = {}) {
  return {
    host: 'test-host',
    ip: HOST_A,
    sshOk: true,
    bodyhubState: 'preReady',
    masterId: 0,
    battery: { voltage: 12.2, percentage: 0 },
    rates: {
      cameraColor: 16.5,
      chinCamera: 13.3,
      battery: 20,
      imuTorso: null,
      sensorTemperature: null,
      micWakeup: 1.2,
      bodyhubStatus: 2
    },
    diskUsedPct: 40,
    memAvailMb: 2000,
    nodeCount: 22,
    jointCount: 22,
    servoScanIds: Array.from({ length: 22 }, (_, index) => index + 1),
    temperatures: [40, 41, 0],
    usbServo: 'OK',
    usbCam: 'OK',
    rosMaster: 'OK',
    ...overrides
  };
}

const CHECKS_A = checkList([
  { id: 'camera_chin', status: 'fail', detail: 'A 下巴相机无数据' },
  { id: 'servo_temperature', status: 'fail', detail: 'A 温度偏高' },
  { id: 'imu_torso', status: 'unknown', detail: 'A 短窗口无数据' },
  { id: 'ssh', status: 'ok', detail: 'A SSH 正常' }
]);

const CHECKS_B = checkList([
  { id: 'camera_chin', status: 'ok', detail: 'B 下巴相机正常' },
  { id: 'servo_temperature', status: 'fail', detail: 'B 温度也偏高' },
  { id: 'imu_torso', status: 'ok', detail: 'B IMU 正常' },
  { id: 'ssh', status: 'ok', detail: 'B SSH 正常' }
]);

/* ------------------------------------------------------------------ *
 * 1) peer-compare
 * ------------------------------------------------------------------ */

test('peer-compare：区分单侧异常、两台均异常、unknown 与一致正常', () => {
  const result = peerCompare.build(
    { label: 'A', probe: probeFor(), checks: CHECKS_A.checks },
    { label: 'B', probe: probeFor({ ip: HOST_B }), checks: CHECKS_B.checks }
  );

  const verdict = Object.fromEntries(result.checks.map((item) => [item.id, item.verdict]));
  assert.equal(verdict.camera_chin, 'a_only');
  assert.equal(verdict.servo_temperature, 'both_abnormal');
  assert.equal(verdict.imu_torso, 'a_unknown');
  assert.equal(verdict.ssh, 'both_ok');
  assert.equal(result.summary.aOnly, 1);
  assert.equal(result.summary.bOnly, 0);
  assert.equal(result.summary.bothAbnormal, 1);
  assert.equal(result.summary.aUnknown, 1);
  assert.equal(result.summary.bothOk, 1);
  assert.deepEqual(result.asymmetry.map((item) => item.checkId), ['camera_chin']);
});

test('peer-compare：关键数值差异标出离群项', () => {
  const result = peerCompare.build(
    {
      label: 'A',
      probe: probeFor({ battery: { voltage: 11.2 }, rates: { cameraColor: 16.5, chinCamera: null } }),
      checks: []
    },
    {
      label: 'B',
      probe: probeFor({ battery: { voltage: 12.2 }, rates: { cameraColor: 16.5, chinCamera: 13.3 } }),
      checks: []
    }
  );
  const voltage = result.metrics.find((metric) => metric.key === 'battery.voltage');
  const chin = result.metrics.find((metric) => metric.key === 'rates.chinCamera');
  assert.equal(voltage.outlier, true);
  assert.match(voltage.note, /低于下限/);
  assert.equal(chin.outlier, true);
  assert.match(chin.note, /一侧无数据/);
});

/* ------------------------------------------------------------------ *
 * 2) gatePlans
 * ------------------------------------------------------------------ */

test('gatePlans：confirmed 保留 ready，common/unconfirmed 转 manual', () => {
  const peer = peerCompare.build(
    { label: 'A', probe: probeFor(), checks: CHECKS_A.checks },
    { label: 'B', probe: probeFor({ ip: HOST_B }), checks: CHECKS_B.checks }
  );
  const makePlan = (unitId, checkId) => ({
    unitId,
    component: unitId,
    title: unitId,
    severity: 'fail',
    status: 'ready',
    source: 'generated',
    playbook: [{ action: 'restart-chin-camera' }],
    unit: { checks: [checkId] }
  });
  const mixed = makePlan('camera.mixed', 'camera_chin');
  mixed.unit.checks = ['camera_chin', 'servo_temperature'];
  const plans = [
    makePlan('camera.chin', 'camera_chin'),
    makePlan('servo.temperature', 'servo_temperature'),
    makePlan('sensor.imu', 'imu_torso'),
    mixed,
    { ...makePlan('system.boot', 'ssh'), status: 'manual' }
  ];

  const gated = peerCompare.gatePlans(plans, peer, 'a');
  const byId = Object.fromEntries(gated.plans.map((plan) => [plan.unitId, plan]));
  assert.equal(byId['camera.chin'].peerVerdict, 'confirmed');
  assert.equal(byId['camera.chin'].status, 'ready');
  assert.equal(byId['servo.temperature'].peerVerdict, 'common');
  assert.equal(byId['servo.temperature'].status, 'manual');
  assert.match(byId['servo.temperature'].reason, /共因/);
  assert.equal(byId['sensor.imu'].peerVerdict, 'unconfirmed');
  assert.equal(byId['sensor.imu'].status, 'manual');
  // 同一单元同时含「单侧差异」和「两台均异常」：共因优先，转人工。
  assert.equal(byId['camera.mixed'].peerVerdict, 'common');
  assert.equal(byId['camera.mixed'].status, 'manual');
  assert.equal(byId['system.boot'].peerVerdict, 'not_ready');
  assert.equal(gated.summary.confirmed, 1);
  assert.equal(gated.summary.common, 2);
  assert.equal(gated.summary.unconfirmed, 1);
  assert.equal(gated.summary.notReady, 1);
});

/* ------------------------------------------------------------------ *
 * 3/4) dual workflow（依赖注入，不连机器人）
 * ------------------------------------------------------------------ */

function makeFakes({ sshOkA = true, sshOkB = true } = {}) {
  const calls = {
    repair: [],
    verify: [],
    learn: []
  };

  const envProbe = {
    async run(ctx) {
      const isA = ctx.remote.host === HOST_A;
      return {
        probe: probeFor({
          host: isA ? 'robot-a' : 'robot-b',
          ip: ctx.remote.host,
          sshOk: isA ? sshOkA : sshOkB,
          battery: { voltage: isA ? 11.2 : 12.2 },
          rates: { cameraColor: 16.5, chinCamera: isA ? null : 13.3 }
        })
      };
    }
  };

  const selfcheck = {
    async run(ctx, { probe }) {
      const isA = ctx.remote.host === HOST_A;
      assert.equal(probe.ip, ctx.remote.host);
      return isA ? CHECKS_A : CHECKS_B;
    }
  };

  const officialBaseline = {
    async run() {
      return { baseline: { path: 'knowledge/official-baseline.json', source: 'file' } };
    }
  };

  const diagnose = {
    async run(ctx) {
      const isA = ctx.remote.host === HOST_A;
      return {
        findings: [],
        hypotheses: [],
        repairCandidates: [],
        needsUserInput: isA ? ['A 人工待办'] : ['B 人工待办']
      };
    }
  };

  const planCamera = {
    unitId: 'camera.chin',
    component: 'camera.chin',
    title: '下巴相机',
    severity: 'fail',
    status: 'ready',
    source: 'generated',
    targets: ['camera_chin', 'chin_camera_node'],
    playbook: [{ action: 'restart-chin-camera' }],
    unit: { checks: ['camera_chin'], generatedPlaybook: [{ action: 'restart-chin-camera' }] }
  };
  const planServo = {
    unitId: 'servo.temperature',
    component: 'servo.temperature',
    title: '舵机温度',
    severity: 'fail',
    status: 'ready',
    source: 'generated',
    targets: ['servo_temperature'],
    playbook: [{ action: 'restart-chin-camera' }],
    unit: { checks: ['servo_temperature'], generatedPlaybook: [{ action: 'restart-chin-camera' }] }
  };

  const repairPlan = {
    async run(ctx, input) {
      const isA = ctx.remote.host === HOST_A;
      const plans = isA ? [planCamera, planServo] : [planServo];
      const planSummary = { units: plans.length, ready: plans.length, blocked: 0, manual: 0, kbHits: 0 };
      const returned = {
        units: plans.map((plan) => plan.unit),
        plans,
        kbLookups: [],
        recurrences: [],
        kbDir: input.kbDir
      };
      // 与真实 repair-plan 契约一致：state.planSummary + 顶层 summary。
      return { state: { ...returned, planSummary }, ...returned, summary: planSummary };
    }
  };

  const repairParallel = {
    async run(ctx, { plans, confirm }) {
      calls.repair.push({
        host: ctx.remote.host,
        confirm,
        plans: plans.map((plan) => ({
          unitId: plan.unitId,
          status: plan.status,
          peerVerdict: plan.peerVerdict
        }))
      });
      const ready = plans.filter((plan) => plan.status === 'ready');
      const outcomes = ready.map((plan) => ({
        unitId: plan.unitId,
        component: plan.component,
        status: confirm ? 'success' : 'dry_run',
        planSource: plan.source,
        targets: plan.targets,
        attempts: []
      }));
      const summary = {
        total: plans.length,
        success: confirm ? ready.length : 0,
        failed: 0,
        blocked: 0,
        manual_required: plans.filter((plan) => plan.status === 'manual').length,
        dry_run: confirm ? 0 : ready.length
      };
      const repairParallel = {
        mode: confirm ? 'apply' : 'dry_run',
        executed: confirm,
        concurrency: 1,
        maxConcurrency: 1,
        durationMs: 1,
        outcomes,
        summary
      };
      // 与真实 repair-parallel 契约一致：state.repairParallel + 顶层展开。
      return { state: { repairParallel }, ...repairParallel };
    }
  };

  const verify = {
    async run(ctx, { targets }) {
      calls.verify.push({ host: ctx.remote.host, targets });
      const verify = {
        verified: true,
        before_summary: {},
        after_summary: {},
        changes: [],
        targets: targets.map((id) => ({ id, status: 'ok', detail: '' }))
      };
      // 与真实 verify 契约一致：state.verify + 顶层展开。
      return { state: { verify }, ...verify };
    }
  };

  const learn = {
    async run(ctx, input) {
      calls.learn.push({ host: ctx.remote.host, confirm: input.confirm, hasVerify: Boolean(input.verify) });
      const kbWrite = { skipped: false, eventsWritten: 1, casesWritten: [], casesUpdated: ['camera-chin-startup-order'] };
      return { state: { kbWrite }, kbWrite };
    }
  };

  return {
    calls,
    deps: { envProbe, selfcheck, officialBaseline, diagnose, repairPlan, repairParallel, verify, learn }
  };
}

async function runWithFakes({ confirm = false, fakes, mode = 'auto' }) {
  const reportDir = tempDir('roban-dual-report');
  try {
    const result = await runDualCheck({
      hostA: HOST_A,
      hostB: HOST_B,
      mode,
      confirm,
      reportDir,
      kbDir: path.join(reportDir, 'kb'),
      log: () => {},
      deps: fakes.deps
    });
    return { result, reportDir };
  } catch (err) {
    fs.rmSync(reportDir, { recursive: true, force: true });
    throw err;
  }
}

test('双机 workflow dry-run：只有差异确认的单元进入修复，共因项转人工', async () => {
  const fakes = makeFakes();
  const { result, reportDir } = await runWithFakes({ confirm: false, fakes });
  try {
    assert.equal(result.error, undefined);
    assert.equal(result.peerCompare.summary.aOnly, 1);
    assert.equal(result.peerCompare.summary.bothAbnormal, 1);

    const gatedA = Object.fromEntries(result.a.plans.map((plan) => [plan.unitId, plan]));
    assert.equal(gatedA['camera.chin'].peerVerdict, 'confirmed');
    assert.equal(gatedA['camera.chin'].status, 'ready');
    assert.equal(gatedA['servo.temperature'].peerVerdict, 'common');
    assert.equal(gatedA['servo.temperature'].status, 'manual');

    const gatedB = Object.fromEntries(result.b.plans.map((plan) => [plan.unitId, plan]));
    assert.equal(gatedB['servo.temperature'].peerVerdict, 'common');
    assert.equal(gatedB['servo.temperature'].status, 'manual');

    assert.equal(fakes.calls.repair.length, 2);
    const repairA = fakes.calls.repair.find((call) => call.host === HOST_A);
    const repairB = fakes.calls.repair.find((call) => call.host === HOST_B);
    assert.equal(repairA.confirm, false);
    assert.equal(repairA.plans.filter((plan) => plan.status === 'ready').length, 1);
    assert.equal(repairA.plans.find((plan) => plan.status === 'ready').unitId, 'camera.chin');
    assert.equal(repairB.confirm, false);
    assert.equal(repairB.plans.filter((plan) => plan.status === 'ready').length, 0);

    assert.equal(fakes.calls.verify.length, 0);
    assert.equal(fakes.calls.learn.length, 0);
    assert.equal(result.a.repair.mode, 'dry_run');
    assert.equal(result.a.safety.approved, true);
    assert.equal(result.a.planSummary.units, 2);
    assert.ok(fs.existsSync(result.report.path), '应写入双机报告');
    const markdown = fs.readFileSync(result.report.path, 'utf8');
    assert.match(markdown, /## 检查项差异矩阵/);
    assert.match(markdown, /仅 A 异常/);
    assert.match(markdown, /两台均异常/);
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
});

test('双机 workflow --confirm：只对实际执行修复的机器人复检并写知识库', async () => {
  const fakes = makeFakes();
  const { result, reportDir } = await runWithFakes({ confirm: true, fakes });
  try {
    assert.equal(result.mode, 'apply');
    assert.equal(fakes.calls.repair.length, 2);
    assert.ok(fakes.calls.repair.every((call) => call.confirm === true));
    assert.deepEqual(fakes.calls.verify.map((call) => call.host), [HOST_A]);
    assert.deepEqual(fakes.calls.learn.map((call) => call.host), [HOST_A]);
    assert.equal(result.a.verify.verified, true);
    assert.equal(fakes.calls.learn[0].hasVerify, true, '复检结果必须传给 learn');
    assert.ok(result.a.kbWrite);
    assert.equal(result.b.kbWrite, undefined);
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
});

test('双机 workflow check 模式：只到计划为止，不调用修复', async () => {
  const fakes = makeFakes();
  const { result, reportDir } = await runWithFakes({ confirm: false, fakes, mode: 'check' });
  try {
    assert.equal(result.mode, 'check');
    assert.equal(fakes.calls.repair.length, 0);
    assert.equal(fakes.calls.verify.length, 0);
    assert.equal(fakes.calls.learn.length, 0);
    assert.equal(result.a.safety.approved, true);
    assert.equal(result.a.planSummary.units, 2);
    assert.ok(fs.existsSync(result.report.path), '应写入双机报告');
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
});

test('安全审查不通过时不执行修复', async () => {
  const fakes = makeFakes();
  fakes.deps.safety = {
    loadRules: () => ({ path: 'ATTENTION/ATTENTION.md', sha256: 'a'.repeat(64), loadedAt: 'test', text: '' }),
    run: async () => ({
      state: {
        safety: {
          approved: false,
          violations: [{ action: 'restart-chin-camera', reason: '测试阻断' }]
        }
      }
    })
  };
  const { result, reportDir } = await runWithFakes({ confirm: true, fakes });
  try {
    assert.equal(fakes.calls.repair.length, 0);
    assert.equal(result.a.repair.skipped, true);
    assert.equal(result.b.repair.skipped, true);
    const markdown = fs.readFileSync(result.report.path, 'utf8');
    assert.match(markdown, /未执行修复/);
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
});

test('双机 workflow 使用真实 repair-parallel：全人工计划不崩溃', async () => {
  const fakes = makeFakes();
  delete fakes.deps.repairParallel; // 使用真实 repair-parallel
  const planSummary = { units: 1, ready: 1, blocked: 0, manual: 0, kbHits: 0 };
  const manualPlan = {
    unitId: 'servo.temperature',
    component: 'servo.temperature',
    title: '舵机温度',
    severity: 'fail',
    status: 'ready',
    source: 'generated',
    targets: ['servo_temperature'],
    playbook: [{ action: 'restart-chin-camera' }],
    unit: { checks: ['servo_temperature'], generatedPlaybook: [{ action: 'restart-chin-camera' }] }
  };
  fakes.deps.repairPlan = {
    async run(ctx, input) {
      const returned = {
        units: [manualPlan.unit],
        plans: [manualPlan],
        kbLookups: [],
        recurrences: [],
        kbDir: input.kbDir
      };
      return { state: { ...returned, planSummary }, ...returned, summary: planSummary };
    }
  };

  const { result, reportDir } = await runWithFakes({ confirm: false, fakes });
  try {
    assert.equal(result.error, undefined);
    assert.ok(result.a.repair, '必须读取到真实 repair-parallel 的结果');
    assert.equal(result.a.repair.mode, 'dry_run');
    assert.equal(result.a.repair.summary.manual_required, 1);
    assert.equal(result.a.repair.summary.dry_run, 0);
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
});

test('真实 skill 契约：planSummary / repairParallel / safety 都在 state 下返回', async () => {
  const planOut = await repairPlanSkill.run(
    { log() {}, kbDir: path.join(__dirname, '..', 'kb') },
    { probe: {}, checks: [], findings: [], repairCandidates: [] }
  );
  assert.ok(planOut.state.planSummary, 'repair-plan 必须返回 state.planSummary');

  const repairOut = await repairParallelSkill.run({ log() {} }, { plans: [] });
  assert.ok(repairOut.state.repairParallel, 'repair-parallel 必须返回 state.repairParallel');

  const safetyOut = await safetySkill.run({ log() {}, fs }, { actions: [], execute: false });
  assert.ok(safetyOut.state.safety, 'safety 必须返回 state.safety');
});

test('dual-adapter 参数解析：模式校验与 --host-a=IP 形式', () => {
  const check = parseArgs(['check', '--host-a', '1.2.3.4', '--host-b=5.6.7.8']);
  assert.equal(check.mode, 'check');
  assert.equal(check.hostA, '1.2.3.4');
  assert.equal(check.hostB, '5.6.7.8');
  assert.equal(check.modeError, null);

  const auto = parseArgs(['--host-a', '1.2.3.4', '--host-b', '5.6.7.8']);
  assert.equal(auto.mode, 'auto');

  const bad = parseArgs(['chek', '--host-a', '1.2.3.4', '--host-b', '5.6.7.8']);
  assert.equal(bad.mode, null);
  assert.match(bad.modeError, /未知模式/);
});

test('双机 workflow：一侧不可达时停止，不调用修复并写失败报告', async () => {
  const fakes = makeFakes({ sshOkA: false });
  const { result, reportDir } = await runWithFakes({ confirm: true, fakes });
  try {
    assert.equal(result.error, 'unreachable');
    assert.equal(result.side, 'A');
    assert.match(result.message, /A SSH 不可达/);
    assert.equal(fakes.calls.repair.length, 0);
    assert.ok(fs.existsSync(result.report.path), '应写入失败报告');
    const markdown = fs.readFileSync(result.report.path, 'utf8');
    assert.match(markdown, /未完成/);
    assert.match(markdown, /停止原因/);
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
});
