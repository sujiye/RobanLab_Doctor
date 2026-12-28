'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFleetCompare, compare } = require('../workflow/fleet-compare');
const { groupLock, operations, fleetMarkdown } = require('../workflow/fleet-operations');

const action = 'restart-chin-camera';
const devices = n => Array.from({ length: n }, (_, i) => ({
  id: 'R' + i, host: [192, 0, 2, i + 1].join('.'), user: 'lemon', port: 22
}));
function sample(id, bad = id === 'R0') {
  return { id, probe: { sshOk: true, robotModel: 'Roban 1.0', usbCam: 'OK', chinLaunch: 'OK',
    masterId: 0, bodyhubState: 'preReady', uptimeSeconds: 360 },
    checks: Object.entries({ camera_chin: bad ? 'fail' : 'ok', chin_camera_node: bad ? 'warn' : 'ok',
      bodyhub_queues: 'ok', ros_master: 'ok', expected_nodes: 'ok', servo_temperature: 'ok',
      battery_voltage: 'ok' }).map(([id, status]) => ({ id, status })),
    plans: [{ component: 'camera.chin', status: 'ready', autoRepairable: true,
      playbook: [{ action, retries: 3 }], unit: { checks: ['camera_chin', 'chin_camera_node'],
        generatedPlaybook: [{ action }] } }] };
}

function harness(n = 3) {
  const robots = devices(n);
  const locks = new Map();
  const runs = new Map();
  const events = [];
  const control = { time: 1, busy: false, concurrent: 0, peak: 0, sample, pass: true };
  const io = {
    now: () => control.time, list: () => robots,
    lock: groupLock({ runs, activeRunsByKey: locks, maxRuns: 4, motionBusy: () => control.busy,
      notifyRunSlot: () => events.push('unlock') }),
    async inspect(r) {
      control.peak = Math.max(control.peak, ++control.concurrent);
      await new Promise(resolve => setImmediate(resolve));
      control.concurrent--;
      events.push('inspect-' + r.id);
      return control.sample(r.id);
    },
    async apply(robot, password, plan) {
      assert.deepEqual(plan.playbook, [{ action }]);
      assert.deepEqual(plan.unit.generatedPlaybook, []);
      assert.equal(locks.size, n);
      events.push('apply-' + robot.id);
      return { status: 'success' };
    },
    async verify(r, pw, before, targets) {
      events.push('verify-' + r.id);
      return { verified: control.pass, targets: targets.map(id => ({ id, status: control.pass ? 'ok' : 'fail' })) };
    },
    async learn(r) { events.push('learn-' + r.id); return true; }
  };
  const service = createFleetCompare(io);
  const preview = () => service.preview({ robotIds: robots.map(r => r.id), password: 'temporary' });
  const confirm = result => ({ planId: result.planId, robotId: 'R0', action, confirm: true });
  return { service, preview, confirm, events, locks, runs, control, robots, io };
}

test('20 devices: bounded parallelism, no writes on preview, single attempt after recheck', async () => {
  const h = harness(20);
  const result = await h.preview();
  assert.equal(h.control.peak, 4);
  assert.equal(result.candidate.robotId, 'R0');
  assert.equal(result.matrix[0].values.length, 20);
  assert.equal(h.events.length, 21);
  assert.doesNotMatch(JSON.stringify(result), /temporary|probe|playbook|host/);
  const request = h.confirm(result);
  const out = await h.service.repair(request);
  assert.ok(out.verified && out.recorded);
  assert.deepEqual(h.events.slice(-5), ['inspect-R0', 'apply-R0', 'verify-R0', 'learn-R0', 'unlock']);
  assert.equal(h.events.filter(x => x.startsWith('inspect')).length, 40);
  assert.equal(h.locks.size + h.runs.size, 0);
  await assert.rejects(h.service.repair(request), /已使用/);
});

test('reject ambiguous groups and invalid or duplicate addresses before any read', async () => {
  const h = harness();
  for (const robotIds of [null, [], ['R0'], ['R0', 'R0'], ['R0', 'absent'], devices(21).map(r => r.id)])
    await assert.rejects(h.service.preview({ robotIds }));
  h.robots[1].host = h.robots[0].host;
  await assert.rejects(h.preview());
  h.robots[1].host = 'alias';
  await assert.rejects(h.preview());
  assert.deepEqual(h.events, []);
});

test('common, partial, offline, heterogeneous and contradictory evidence blocks repair', () => {
  for (const mutate of [
    (a,b) => Object.assign(b, sample(b.id, true)),
    (a,b) => b.checks.shift(),
    (a,b) => b.checks[0].status = 'unknown',
    (a,b) => b.probe.sshOk = false,
    (a,b) => b.probe.robotModel = 'Roban 2.0',
    a => a.probe.masterId = 3,
    a => a.probe.bodyhubState = 'running',
    a => a.probe.usbCam = 'MISSING',
    a => a.probe.uptimeSeconds = 30,
    a => a.checks[2].status = 'warn',
    a => a.checks[5].status = 'fail',
    a => a.checks[5].status = 'unknown',
    a => a.checks[6].status = 'warn',
    a => a.plans[0].status = 'blocked',
    a => a.plans[0].unit.checks.push('unseen'),
    a => a.plans[0].unit.generatedPlaybook.push({ action: 'other' }),
    a => a.plans[0].playbook[0].action = 'other'
  ]) {
    const a = sample('R0'), b = sample('R1');
    mutate(a,b);
    assert.equal(compare([a,b]).candidate, null, String(mutate));
  }
  assert.equal(compare([sample('R1'),sample('R2')]).candidate, null);
});

test('explicit robot and action required, confirmation cannot be forged or reused', async () => {
  const h = harness(2);
  const req = h.confirm(await h.preview());
  for (const bad of [{ confirm: 'true' }, { robotId: 'R1' }, { action: 'other' }, { planId: 'bad' }])
    await assert.rejects(h.service.repair({ ...req, ...bad }));
  h.control.time += 600001;
  await assert.rejects(h.service.repair(req));
  assert.ok(!h.events.some(x => x.startsWith('apply')));
});

test('stale binding, dropped connection, changed peers and recovery fail closed', async () => {
  for (const scenario of ['host', 'disconnect', 'unreachable', 'common', 'resolved', 'timeout']) {
    const h = harness();
    const req = h.confirm(await h.preview());
    if (scenario === 'host') h.robots[0].host = devices(4)[3].host;
    if (scenario === 'unreachable') h.control.sample = () => { throw Error('SSH'); };
    if (scenario === 'common') h.control.sample = id => sample(id, true);
    if (scenario === 'resolved') h.control.sample = id => sample(id, false);
    if (scenario === 'timeout') h.control.sample = id => { h.control.time += 600001; return sample(id); };
    await assert.rejects(h.service.repair(req, () => scenario !== 'disconnect'));
    assert.equal(h.locks.size + h.runs.size, 0);
    assert.ok(!h.events.some(x => x.startsWith('apply')));
  }
});

test('busy interlock and cleanup on failure', async () => {
  const h = harness();
  h.control.busy = true;
  await assert.rejects(h.preview(), /占用/);
  h.control.busy = false;
  const first = h.preview();
  await assert.rejects(h.preview(), /占用/);
  const req = h.confirm(await first);
  h.io.apply = async () => { throw Error('simulated'); };
  await assert.rejects(h.service.repair(req), /simulated/);
  assert.equal(h.locks.size + h.runs.size, 0);
});

test('verification failure remains a failure even when action reports success', async () => {
  const h = harness();
  h.control.pass = false;
  const out = await h.service.repair(h.confirm(await h.preview()));
  assert.equal(out.verified, false);
  assert.equal(out.recorded, true);
});

test('verification transport loss never reports success or retries a repair', async () => {
  const h = harness();
  h.io.verify = async () => { throw Error('offline'); };
  const result = await h.service.repair(h.confirm(await h.preview()));
  assert.equal(result.verified, false);
  assert.equal(result.targets.length, 3);
  assert.ok(result.targets.every(t => t.status === 'unknown'));
  assert.equal(h.events.filter(x => x.startsWith('apply')).length, 1);
});

test('a new preview invalidates previous approval and a severity change invalidates the new one', async () => {
  const h = harness();
  const old = h.confirm(await h.preview());
  const next = h.confirm(await h.preview());
  await assert.rejects(h.service.repair(old), /已使用/);
  h.control.sample = id => {
    const s = sample(id);
    if (id === 'R0') s.checks[0].status = 'warn';
    return s;
  };
  await assert.rejects(h.service.repair(next), /变化/);
  assert.ok(!h.events.some(e => e.startsWith('apply')));
});

test('reports identify the same comparison, omit credentials, preserve verification on KB error', async () => {
  const h = harness();
  h.io.learn = async () => { throw Error('not writable'); };
  const before = await h.preview();
  const after = await h.service.repair(h.confirm(before));
  assert.ok(after.verified && !after.recorded);
  for (const doc of [fleetMarkdown(before), fleetMarkdown(after)]) {
    assert.ok(doc.includes(before.comparisonId));
    assert.ok(doc.includes('camera_chin'));
    assert.ok(!doc.includes(before.planId) && !doc.includes('temporary'));
    assert.ok(h.robots.every(r => !doc.includes(r.host)));
  }
});

test('mixed model metadata, any offline member, and all healthy groups stay read-only', async () => {
  const h = harness();
  h.robots[1].model = 'Roban 2.0';
  assert.equal((await h.preview()).candidate, null);
  h.robots[1].model = 'Roban 1.0';
  h.control.sample = id => {
    if (id === 'R1') throw Error('connection failed');
    return sample(id);
  };
  const partial = await h.preview();
  assert.equal(partial.candidate, null);
  assert.equal(partial.matrix[0].verdict, 'unknown');
  h.control.sample = id => sample(id, false);
  assert.equal((await h.preview()).candidate, null);
});

test('offline skill integration with actual selfcheck, diagnosis, planning, gates and verification', async t => {
  // Replace the transport and executor BEFORE loading any dependent skills.
  const fake = (name, exports) => {
    const key = require.resolve('../skills/' + name);
    assert.equal(require.cache[key], undefined);
    require.cache[key] = { loaded: true, exports };
    t.after(() => { delete require.cache[key]; });
  };
  const h = harness(3);
  let attempts = 0;
  const fs = require('node:fs'), path = require('node:path');
  const kbDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fleet-offline-'));
  t.after(() => fs.rmSync(kbDir, { recursive: true, force: true }));
  fake('ssh-run', { run: () => { throw Error('SSH disabled'); } });
  fake('repair', { ACTIONS: { [action]: {} }, async run(ctx, input) {
    assert.equal(ctx.remote.host, h.robots[0].host);
    assert.deepEqual(input, { action, confirm: true });
    attempts++;
    return { status: 'success' };
  } });
  fake('knowledge-telemetry', { recordUsage() {} });
  const probe = require('../skills/env-probe');
  const self = require('../skills/selfcheck');
  probe.run = async (ctx, { scan }) => {
    assert.equal(scan, false);
    const bad = ctx.remote.host === h.robots[0].host && !attempts;
    const p = probe.buildProbe({ OS_RELEASE: 'Ubuntu 16.04', UPTIME_SECONDS: '800',
      USB_CAM: 'OK', CHIN_LAUNCH: 'OK', ROS_MASTER: 'OK', BODYHUB_STATE: 'preReady',
      POSE_QUEUE: '0', JOINT_QUEUE: '0', MASTER_ID: '0', BATTERY_VOLTAGE: '13',
      TEMPERATURES: '32,34', RATE_chin_camera_image: bad ? 'NO_DATA' : '25',
      CHIN_CAMERA_NODE: bad ? 'UNREACHABLE' : 'OK' });
    p.nodes = self.EXPECTED_NODES.filter(n => !bad || n !== '/chin_camera');
    return { probe: { ...p, sshOk: true } };
  };
  const registry = new Map(['safety', 'env-probe', 'selfcheck', 'diagnose', 'repair-plan',
    'repair-parallel', 'verify', 'learn'].map(name => {
      const skill = require('../skills/' + name);
      return [skill.id, skill];
    }));
  Object.assign(h.io, operations(registry, kbDir));
  const result = await h.preview();
  assert.ok(result.candidate, result.reason);
  assert.equal(attempts, 0);
  const out = await h.service.repair(h.confirm(result));
  assert.ok(out.verified && out.recorded);
  assert.equal(attempts, 1);
  assert.ok(!fs.readFileSync(path.join(kbDir, 'events.jsonl'), 'utf8').includes(h.robots[0].host));
});
