'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const codeInspect = require('../skills/code-inspect.js');
const generalWorkflow = require('../workflow/general-diagnosis-workflow.js');

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('远端代码检查脚本不在 source ROS 前启用 set -u，且 ROS Kinetic 优先选用 python(2.7)', () => {
  const script = codeInspect.buildRemotePythonExecBlock('inspect', []);
  assert.ok(!/^set -u$/m.test(script), '不应在 source ROS 前设置 set -u');
  assert.match(script, /set \+u/);
  assert.match(script, /ROS_DISTRO:-.*kinetic/);
  assert.match(script, /robot_ros_application_newest/);
});

test('probe.sh 与 active-tests.sh 精准识别 RealSense 字面量与 D435 设备号 8086:0b07，不误匹配 8086:0bff', () => {
  const probeSh = fs.readFileSync(path.join(REPO, 'templates', 'probe.sh'), 'utf8');
  const activeSh = fs.readFileSync(path.join(REPO, 'templates', 'active-tests.sh'), 'utf8');
  for (const text of [probeSh, activeSh]) {
    const m = text.match(/grep -iqE '([^']+)'/);
    assert.ok(m, '应存在 grep -iqE 规则');
    const re = new RegExp(m[1], 'i');
    assert.equal(re.test('Bus 002 Device 002: ID 8086:0b07 Intel Corp.'), true);
    assert.equal(re.test('Intel RealSense D435'), true);
    assert.equal(re.test('Bus 002 Device 002: ID 8086:0bff Intel Corp.'), false);
  }
});

test('泛用视觉诊断红旗症状短路跳过 env-probe 与 active-probe', async () => {
  const probeStep = generalWorkflow.STEPS.find((s) => s.id === 'probe');
  const selfcheckStep = generalWorkflow.STEPS.find((s) => s.id === 'selfcheck');
  const activeStep = generalWorkflow.STEPS.find((s) => s.id === 'active');
  const redState = { symptom: { redFlags: true }, probe: { sshOk: true } };
  assert.equal(probeStep.when({}, redState), false);
  assert.equal(selfcheckStep.when({}, redState), false);
  assert.equal(activeStep.when({}, redState), false);
});

test('dsh-workflow 缺少 cwd、安全失败或检测失败时立即中止，不派发修复', async () => {
  const src = fs.readFileSync(path.join(REPO, 'workflow', 'dsh-workflow.js'), 'utf8');
  assert.ok(!src.includes('/Users/sujiye'), '不得残留开发机个人路径');
  const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
  const runDsh = new AsyncFn('args', 'phase', 'log', 'agent', 'parallel', src);

  // 1) 缺 cwd
  const noCwd = await runDsh({ host: '127.0.0.1' }, () => {}, () => {}, async () => {}, async () => []);
  assert.equal(noCwd.error, 'missing_cwd');

  // 2) 安全失败立即终止
  const calls1 = [];
  const safetyFail = await runDsh(
    { host: '127.0.0.1', cwd: REPO, confirm: true },
    () => {},
    () => {},
    async (prompt, meta) => {
      calls1.push(meta.phase);
      return { ok: false, error: 'attention_missing' };
    },
    async () => { calls1.push('parallel'); return []; }
  );
  assert.equal(safetyFail.error, 'safety_failed');
  assert.deepEqual(calls1, ['safety']);

  // 3) 检测失败立即终止
  const calls2 = [];
  const detectFail = await runDsh(
    { host: '127.0.0.1', cwd: REPO, confirm: true },
    () => {},
    () => {},
    async (prompt, meta) => {
      calls2.push(meta.phase);
      if (meta.phase === 'safety') return '已读取 ATTENTION，规则明确。';
      return JSON.stringify({ error: 'ssh_unreachable' });
    },
    async () => { calls2.push('parallel'); return []; }
  );
  assert.equal(detectFail.error, 'detect_failed');
  assert.deepEqual(calls2, ['safety', 'detect']);

  // 4) 安全返回空字符串、false、中文失败文案、否定词、以及无 ATTENTION 路径的通用对象均必须立即中止
  for (const badSafety of ['', false, '未能读取安全文件', '未读取 ATTENTION.md', { ok: true }, { approved: true }]) {
    const c = [];
    const r = await runDsh(
      { host: '127.0.0.1', cwd: REPO, confirm: true },
      () => {},
      () => {},
      async (prompt, meta) => {
        c.push(meta.phase);
        if (meta.phase === 'safety') return badSafety;
        return JSON.stringify({ summary: { ok: 1 }, checks: [], planSummary: { ready: 1 }, plans: [{ status: 'ready', playbook: [{ action: 'restart-chin-camera' }] }] });
      },
      async () => []
    );
    assert.equal(r.error, 'safety_failed');
    assert.deepEqual(c, ['safety']);
  }

  // 5) planSummary.ready 与实际 plans 矛盾时必须拒绝派发 apply
  const cMismatch = [];
  const rMismatch = await runDsh(
    { host: '127.0.0.1', cwd: REPO, confirm: true },
    () => {},
    () => {},
    async (prompt, meta) => {
      cMismatch.push(meta.phase);
      if (meta.phase === 'safety') return '已完整读取 ATTENTION.md 规则。';
      if (meta.phase === 'detect') {
        return JSON.stringify({ summary: { ok: 1, fail: 1 }, checks: [], planSummary: { ready: 1 }, plans: [] });
      }
      return 'ok';
    },
    async () => ['a', 'b']
  );
  assert.equal(rMismatch.error, 'plan_inconsistent');
  assert.ok(!cMismatch.includes('apply'));

  // 6) confirm=true 但 ready=0 未派发 apply 时（即使检测结果伪造 repairParallel.mode=apply），repair.mode 不得误标为 apply
  const cDry = [];
  const rDry = await runDsh(
    { host: '127.0.0.1', cwd: REPO, confirm: true },
    () => {},
    () => {},
    async (prompt, meta) => {
      cDry.push(meta.phase);
      if (meta.phase === 'safety') return { path: 'ATTENTION/ATTENTION.md' };
      if (meta.phase === 'detect') {
        return JSON.stringify({ summary: { ok: 1 }, checks: [], planSummary: { ready: 0 }, plans: [], repairParallel: { mode: 'apply' } });
      }
      return 'ok';
    },
    async () => ['a', 'b']
  );
  assert.ok(!cDry.includes('apply'));
  assert.equal(rDry.repair.mode, 'dry_run');
  assert.equal(rDry.repair.applied, false);
});

test('student_code_inspector.py 非法 MAX_BYTES 返回结构化 UTF-8 JSON 而非未捕获异常', () => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const proc = spawnSync(py, [path.join(REPO, 'tools', 'student_code_inspector.py'), 'inspect'], {
    env: { ...process.env, MAX_BYTES: 'not-a-number', TARGET_PATH: '/tmp/a.py', ALLOWED_ROOTS_JSON: '[]' },
    encoding: 'utf8',
    timeout: 8000
  });
  assert.equal(proc.status, 0);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'INVALID_MAX_BYTES');
});

test('桌面打包清单包含 motion 与 tools，desktop/main.js 不使用 fs.cpSync', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('motion/**/*'));
  assert.ok(pkg.build.files.includes('tools/**/*'));
  const nativePy = fs.readFileSync(path.join(REPO, 'windows', 'RobanLabConsole', 'package_native.py'), 'utf8');
  assert.match(nativePy, /"motion"/);
  assert.match(nativePy, /"text"/);
  const mainJs = fs.readFileSync(path.join(REPO, 'desktop', 'main.js'), 'utf8');
  assert.ok(!/\bfs\.cpSync\s*\(/.test(mainJs), 'Windows 中文路径禁用 fs.cpSync 调用');
});

test('client/server.js 修复项：port=0 拒绝、伪图片拦截、同秒上传不覆盖、运行中禁止 disconnect、ROBAN_DATA_DIR 与标定映射', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-wave1-data-'));
  const codeDir = path.join(tmpData, 'code');
  fs.mkdirSync(codeDir, { recursive: true });
  const scriptFile = path.join(codeDir, 'sample.py');
  fs.writeFileSync(scriptFile, 'x = 1\n', 'utf8');

  const childCode = `
    process.env.ROBAN_DATA_DIR = ${JSON.stringify(tmpData)};
    process.env.ROBAN_LOCAL_CODE_ROOTS = ${JSON.stringify(codeDir)};
    process.env.ROBAN_CONNECT_CHECK = '0';
    process.env.CLIENT_PORT = '0';
    const { startServer, stopServer } = require(${JSON.stringify(path.join(REPO, 'client', 'server.js'))});
    startServer({ port: 0, quiet: true }).then((info) => {
      process.stdout.write(JSON.stringify({ url: info.url }) + '\\n');
    });
    process.on('SIGTERM', () => stopServer().then(() => process.exit(0)));
  `;
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, ['-e', childCode], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const base = await new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d.toString();
        const nl = buf.indexOf('\n');
        if (nl >= 0) resolve(JSON.parse(buf.slice(0, nl)).url);
      });
      child.on('error', reject);
      child.on('exit', (c) => reject(new Error('server exited ' + c)));
    });

    const j = async (method, p, body) => {
      const r = await fetch(base + p, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    };

    const s = (await j('POST', '/api/sessions', { title: 'wave1' })).json.session.id;

    // 1) port: 0 rejected with 400
    const p0 = await j('POST', '/api/connect', { sessionId: s, host: '127.0.0.1', port: 0 });
    assert.equal(p0.status, 400);

    // Connect offline
    const c1 = await j('POST', '/api/connect', { sessionId: s, host: '127.0.0.1' });
    assert.equal(c1.status, 200);

    // 2) Fake PNG text, truncated 8-byte PNG, PNG missing IEND CRC, and truncated JPEG with COM FF D9 all rejected (400)
    const fakePng = await j('POST', '/api/uploads', {
      name: 'fake.png', mime: 'image/png', data: Buffer.from('not a png').toString('base64')
    });
    assert.equal(fakePng.status, 400);
    const truncPng = await j('POST', '/api/uploads', {
      name: 'trunc.png', mime: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
    });
    assert.equal(truncPng.status, 400);
    const pngMissingCrc = Buffer.from(TINY_PNG_B64, 'base64').subarray(0, -4);
    const truncPngCrc = await j('POST', '/api/uploads', {
      name: 'no-crc.png', mime: 'image/png', data: pngMissingCrc.toString('base64')
    });
    assert.equal(truncPngCrc.status, 400);
    // SOI + COM segment containing fake FF D9 + SOF0 + SOS + entropy without trailing EOI
    const fakeEoiJpg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xfe, 0x00, 0x04, 0xff, 0xd9,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
      0x12, 0x34
    ]);
    const truncJpg = await j('POST', '/api/uploads', {
      name: 'trunc-com.jpg', mime: 'image/jpeg', data: fakeEoiJpg.toString('base64')
    });
    assert.equal(truncJpg.status, 400);

    // 3) Same-second duplicate uploads produce unique filenames
    const [u1, u2] = await Promise.all([
      j('POST', '/api/uploads', { name: 'same.png', mime: 'image/png', data: TINY_PNG_B64 }),
      j('POST', '/api/uploads', { name: 'same.png', mime: 'image/png', data: TINY_PNG_B64 })
    ]);
    assert.equal(u1.status, 200);
    assert.equal(u2.status, 200);
    assert.notEqual(u1.json.path, u2.json.path);

    // 4) Disconnect blocked with 409 while demo run is active
    const demo = await j('POST', '/api/runs', { sessionId: s, action: 'demo', scenario: 'camera' });
    assert.equal(demo.status, 202);
    const discBusy = await j('POST', '/api/disconnect', { sessionId: s });
    assert.equal(discBusy.status, 409);
    assert.equal(discBusy.json.code, 'RUN_IN_PROGRESS');
    await j('POST', `/api/runs/${demo.json.runId}/cancel`);

    // 5) /api/code/apply writes audit report into ROBAN_DATA_DIR/reports (not REPO/reports)
    const prev = await j('POST', '/api/code/preview', {
      sessionId: s, mode: 'local', targetPath: scriptFile,
      edits: [{ oldText: 'x = 1', newText: 'x = 2' }], reason: 'wave1 test'
    });
    assert.equal(prev.status, 200);
    const app = await j('POST', '/api/code/apply', {
      sessionId: s, planId: prev.json.planId, confirm: true
    });
    assert.equal(app.status, 200);
    assert.ok(app.json.reportPath && app.json.reportPath.startsWith('reports/'));
    assert.ok(fs.existsSync(path.join(tmpData, app.json.reportPath)));

    // 6) /api/motion/execute debug writes into ROBAN_DATA_DIR/reports/motion-debug and observe saves observation.json
    const mp = await j('POST', '/api/motion/prepare', { sessionId: s, testId: 'SJ-21', mode: 'simulate' });
    const me = await j('POST', '/api/motion/execute', {
      sessionId: s, motionPlanId: mp.json.motionPlanId, mode: 'simulate',
      trajectoryHash: mp.json.trajectoryHash,
      confirm: true, motionApproved: true, operatorPresent: true, workspaceClear: true, supportConfirmed: true,
      stopPlan: '仅离线仿真', debug: true
    });
    assert.equal(me.status, 200);
    assert.ok(me.json.debugArtifacts.dir.startsWith(tmpData), 'debugArtifacts 应落在 ROBAN_DATA_DIR 内');
    const obs = await j('POST', '/api/motion/observe', {
      sessionId: s, executionId: me.json.executionId,
      observation: { physicalMotionMatchesPreview: true, directionCorrect: true, notes: 'ok' }
    });
    assert.equal(obs.status, 200);
    assert.ok(obs.json.debugArtifacts.observationPath && fs.existsSync(obs.json.debugArtifacts.observationPath));

    // 7) Motion plan survives double robot switch as ROBOT_CHANGED (409)
    const mp2 = await j('POST', '/api/motion/prepare', { sessionId: s, testId: 'SJ-21', mode: 'simulate' });
    await j('POST', '/api/connect', { sessionId: s, host: '127.0.0.2' });
    await j('POST', '/api/connect', { sessionId: s, host: '127.0.0.3' });
    const me2 = await j('POST', '/api/motion/execute', {
      sessionId: s, motionPlanId: mp2.json.motionPlanId, mode: 'simulate',
      trajectoryHash: mp2.json.trajectoryHash,
      confirm: true, motionApproved: true, operatorPresent: true, workspaceClear: true, supportConfirmed: true,
      stopPlan: '仅离线仿真'
    });
    assert.equal(me2.status, 409);
    assert.equal(me2.json.code, 'ROBOT_CHANGED');
  } finally {
    child.kill();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
