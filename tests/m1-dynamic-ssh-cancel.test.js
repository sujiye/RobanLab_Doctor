'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const REPO = path.resolve(__dirname, '..');
const fleetRegistry = require('../skills/fleet-registry.js');
const sshRun = require('../skills/ssh-run.js');
const motionRun = require('../skills/motion-run.js');
const motionWorkflow = require('../workflow/motion-test-workflow.js');
const acceptanceReport = require('../skills/acceptance-report.js');

function makeNodeShim(dir, name, jsSource) {
  const jsPath = path.join(dir, `${name}.js`);
  fs.writeFileSync(jsPath, jsSource, 'utf8');
  return jsPath;
}

function startServerChild(envExtra) {
  const sshTmp = envExtra && envExtra.ROBAN_SSH_DIR ? envExtra.ROBAN_SSH_DIR : null;
  if (sshTmp) {
    fs.mkdirSync(sshTmp, { recursive: true });
    const pub = path.join(sshTmp, 'id_ed25519.pub');
    if (!fs.existsSync(pub)) {
      fs.writeFileSync(pub, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITESTFICTIONALPUBLICKEY roban-test\n', 'utf8');
    }
  }
  const env = {
    ...process.env,
    CLIENT_PORT: '0',
    CLIENT_HOST: '127.0.0.1',
    CLIENT_CODE_NO_REPORT: '1',
    ROBAN_MODEL_API_KEY: '',
    DEEPSEEK_API_KEY: '',
    ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_API_KEY: ''
  };
  delete env.ROBAN_SSH_PASSWORD;
  delete env.ROBAN_DEFAULT_SSH_PASSWORDS;
  Object.assign(env, envExtra);
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
      cwd: REPO,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (_) { /* ignore */ }
      reject(new Error(`server start timeout:\n${stderr}`));
    }, 12000);
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      const m = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        rl.close();
        resolve({ proc, urlBase: `http://127.0.0.1:${m[1]}` });
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}):\n${stderr}`));
    });
  });
}

async function httpJson(urlBase, method, p, body) {
  const res = await fetch(urlBase + p, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* ignore */ }
  return { status: res.status, json, text };
}

test('M1: 动态 IP 主机密钥冲突恢复、.env 口令回退、installKey 复验清密与台账换址', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m1-ssh-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const knownHostsFile = path.join(tmpDir, 'known_hosts');
  const stateFile = path.join(tmpDir, 'ssh-state.json');
  fs.writeFileSync(knownHostsFile, '192.0.2.50 ssh-ed25519 AAAAC3OLDKEY\n', 'utf8');
  fs.writeFileSync(stateFile, JSON.stringify({
    changedHosts: { '192.0.2.50': true },
    installedHosts: {}
  }), 'utf8');
  // gitignored 本地 .env 配置默认回退口令（仅用于测试的虚构值）
  fs.writeFileSync(path.join(dataDir, '.env'), 'ROBAN_DEFAULT_SSH_PASSWORDS=fictional-lab-1,fictional-lab-2\n', 'utf8');

  const fakeSsh = makeNodeShim(tmpDir, 'fake-ssh', `
    'use strict';
    const fs = require('fs');
    const statePath = process.env.M1_STATE_FILE;
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const args = process.argv.slice(2);
    const hostArg = args.find((a) => a.includes('@')) || '';
    const host = hostArg.split('@')[1] || '';
    const cmd = args[args.length - 1] || '';
    const secret = process.env._ROBAN_ASKPASS_SECRET || '';
    const batchYes = args.includes('BatchMode=yes');
    if (state.changedHosts[host]) {
      console.error('@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@');
      console.error('@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @');
      console.error('Host key verification failed.');
      process.exit(255);
    }
    if (cmd === 'bash -s') {
      if (secret === 'fictional-lab-2') {
        state.installedHosts[host] = true;
        fs.writeFileSync(statePath, JSON.stringify(state), 'utf8');
        console.log('roban-new-host');
        process.exit(0);
      }
      console.error('Permission denied (publickey,password).');
      process.exit(255);
    }
    if (host === '192.0.2.50') {
      if (state.installedHosts[host] && batchYes) {
        console.log('roban-reassigned');
        process.exit(0);
      }
      if (!batchYes && secret === 'fictional-lab-2') {
        console.log('roban-reassigned');
        process.exit(0);
      }
      console.error('Permission denied (publickey,password).');
      process.exit(255);
    }
    console.log('roban-generic');
    process.exit(0);
  `);

  const fakeKeygen = makeNodeShim(tmpDir, 'fake-ssh-keygen', `
    'use strict';
    const fs = require('fs');
    const statePath = process.env.M1_STATE_FILE;
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const args = process.argv.slice(2);
    if (args.includes('-R')) {
      const target = args[args.indexOf('-R') + 1];
      delete state.changedHosts[target];
      fs.writeFileSync(statePath, JSON.stringify(state), 'utf8');
      console.log('# Host ' + target + ' removed');
      process.exit(0);
    }
    if (args.includes('-F')) {
      const target = args[args.indexOf('-F') + 1];
      if (state.changedHosts[target]) {
        console.log('256 SHA256:OLDFP111111111111111111111111111111111111111 ' + target + ' (ED25519)');
      } else {
        console.log('256 SHA256:NEWFP222222222222222222222222222222222222222 ' + target + ' (ED25519)');
      }
      process.exit(0);
    }
    if (args.includes('-l') && args.includes('-f') && args[args.indexOf('-f') + 1] === '-') {
      console.log('256 SHA256:NEWFP222222222222222222222222222222222222222 192.0.2.50 (ED25519)');
      process.exit(0);
    }
    process.exit(0);
  `);

  const fakeKeyscan = makeNodeShim(tmpDir, 'fake-ssh-keyscan', `
    'use strict';
    console.log('192.0.2.50 ssh-ed25519 AAAAC3NEWKEY');
    process.exit(0);
  `);

  // 先在台账登记 R-05（旧 IP 192.0.2.40 + 已确认故障关节 14 + 旧自检）
  fleetRegistry.upsert(dataDir, { id: 'R-05', name: '5号机', host: '192.0.2.40', disabledJointIds: [14] });
  fleetRegistry.updateSelfcheck(dataDir, 'R-05', { status: 'ok', summary: { ok: 10, warn: 0, fail: 0, unknown: 0 } });
  fleetRegistry.upsert(dataDir, { id: 'R-06', name: '6号机', host: '192.0.2.60' });

  let proc = null;
  try {
    const started = await startServerChild({
      ROBAN_CONNECT_CHECK: '1',
      ROBAN_DATA_DIR: dataDir,
      ROBAN_SSH_DIR: path.join(tmpDir, '.ssh'),
      ROBAN_SSH_BIN: fakeSsh,
      ROBAN_SSH_KEYGEN_BIN: fakeKeygen,
      ROBAN_SSH_KEYSCAN_BIN: fakeKeyscan,
      ROBAN_KNOWN_HOSTS: knownHostsFile,
      M1_STATE_FILE: stateFile
    });
    proc = started.proc;
    const { urlBase } = started;
    const sessionId = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'm1-dynamic' })).json.session.id;

    // 1) 尝试将 R-05 绑定到 R-06 已占用的 IP → 409 DUPLICATE_HOST
    const dup = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, robotId: 'R-05', host: '192.0.2.60'
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'DUPLICATE_HOST');

    // 2) R-05 换到 192.0.2.50，命中 known_hosts 冲突 → 409 SSH_HOST_KEY_CHANGED 且带旧/新指纹
    const changed = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, robotId: 'R-05', host: '192.0.2.50'
    });
    assert.equal(changed.status, 409, changed.text);
    assert.equal(changed.json.code, 'SSH_HOST_KEY_CHANGED');
    assert.equal(changed.json.oldFingerprints[0].fingerprint, 'SHA256:OLDFP111111111111111111111111111111111111111');
    assert.equal(changed.json.newFingerprints[0].fingerprint, 'SHA256:NEWFP222222222222222222222222222222222222222');

    // 3) 缺少 expectedFingerprint 要求 resetHostKey → 400 EXPECTED_FINGERPRINT_REQUIRED（禁止盲覆盖）
    const noFp = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, robotId: 'R-05', host: '192.0.2.50', resetHostKey: true
    });
    assert.equal(noFp.status, 400, noFp.text);
    assert.equal(noFp.json.code, 'EXPECTED_FINGERPRINT_REQUIRED');

    // 3b) 传入错误指纹要求 resetHostKey → 409 SSH_HOST_KEY_MISMATCH，原状态未被清除
    const wrongFp = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, robotId: 'R-05', host: '192.0.2.50',
      resetHostKey: true, expectedFingerprint: 'SHA256:WRONGFP'
    });
    assert.equal(wrongFp.status, 409, wrongFp.text);
    assert.equal(wrongFp.json.code, 'SSH_HOST_KEY_MISMATCH');

    // 4) 核对正确指纹后 resetHostKey + installKey（借助 .env 默认口令装公钥并纯公钥复验）
    const ok = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, robotId: 'R-05', host: '192.0.2.50',
      resetHostKey: true,
      expectedFingerprint: 'SHA256:NEWFP222222222222222222222222222222222222222',
      installKey: true
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.session.robot.authMode, 'key', '安装公钥后应以纯公钥模式连接且不保留密码');
    assert.equal(ok.json.session.robot.hostKeyFingerprint, 'SHA256:NEWFP222222222222222222222222222222222222222');
    assert.equal(ok.json.keyInstallResult.alreadyInstalled, false);
    assert.equal(ok.json.fleetSync.hostChanged, true);
    assert.equal(ok.json.fleetSync.previousHost, '192.0.2.40');
    assert.ok(!ok.text.includes('fictional-lab-1') && !ok.text.includes('fictional-lab-2'));
    assert.match(fs.readFileSync(knownHostsFile, 'utf8'), /192\.0\.2\.50 ssh-ed25519 AAAAC3NEWKEY/, '确认指纹后应把已核对公钥钉入 known_hosts');

    // 5) 验证台账已同步新 IP、指纹与变更历史，同时保留故障关节 14、标记旧自检待复检且不再计入健康数
    const updated = fleetRegistry.get(dataDir, 'R-05');
    assert.equal(updated.host, '192.0.2.50');
    assert.deepEqual(updated.disabledJointIds, [14]);
    assert.equal(updated.hostKeyFingerprint, 'SHA256:NEWFP222222222222222222222222222222222222222');
    assert.equal(updated.hostHistory.length, 1);
    assert.equal(updated.lastSelfcheck.staleForCurrentHost, true);
    assert.equal(updated.lastSelfcheck.checkedHost, '192.0.2.40');
    const fleetAfter = fleetRegistry.list(dataDir);
    assert.equal(fleetAfter.summary.healthy, 0, '换址后的旧自检不得计入当前健康数');
    assert.equal(fleetAfter.summary.staleSelfcheck, 1);
    assert.match(fleetRegistry.exportLedgerMarkdown(dataDir), /待复检/);
    assert.match(fleetRegistry.exportLedgerCsv(dataDir), /stale_recheck_required/);
    const acc = acceptanceReport.generateAcceptanceReport(dataDir, { robotId: 'R-05' });
    assert.equal(acc.overallStatus, '验机进行中');
    assert.match(acc.recommendation, /设备地址已变更/);

    // 6) append 模式：即使会话同时连着 R-05@old 与未编号的 new，追加 R-05@new 必须去重合并为单条且失效其他会话的旧绑定
    const sOther = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'other-session' })).json.session.id;
    const otherConn = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sOther, robotId: 'R-05', host: '192.0.2.50'
    });
    assert.equal(otherConn.status, 200, otherConn.text);

    const extraConn = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, host: '192.0.2.51', append: true
    });
    assert.equal(extraConn.status, 200, extraConn.text);
    assert.equal(extraConn.json.session.robots.length, 2);

    const moved = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId, robotId: 'R-05', host: '192.0.2.51', append: true
    });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.json.session.robots.length, 1, '同编号换址且命中已有未编号同地址时必须去重合并为 1 条');
    assert.equal(moved.json.session.robots[0].host, '192.0.2.51');
    assert.equal(moved.json.session.robots[0].alias, 'robot-1');
    const otherAfter = await httpJson(urlBase, 'GET', `/api/sessions/${sOther}`);
    assert.equal(otherAfter.json.session.robots.length, 0, '其他会话对旧地址的同编号绑定应一并失效');

    // 7) 经 /api/fleet/robot 手动修改台账不能篡改/清空 hostKeyFingerprint，但修改地址应同步失效已连旧地址的会话
    const fleetMut = await httpJson(urlBase, 'POST', '/api/fleet/robot', {
      id: 'R-05',
      host: '192.0.2.52',
      hostKeyFingerprint: 'SHA256:TAMPERED',
      notes: '手动换址'
    });
    assert.equal(fleetMut.status, 200, fleetMut.text);
    assert.equal(
      fleetMut.json.robot.hostKeyFingerprint,
      'SHA256:NEWFP222222222222222222222222222222222222222',
      '普通台账编辑不得覆盖已验证的主机密钥指纹'
    );
    const s1AfterManualMove = await httpJson(urlBase, 'GET', `/api/sessions/${sessionId}`);
    assert.equal(s1AfterManualMove.json.session.robots.length, 0, '手动修改台账地址后，原会话旧地址绑定应同步失效');
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

test('M1: clearKnownHost 在 ssh-keygen 失败时抛 HOST_KEY_CLEAR_FAILED', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m1-keygen-'));
  const knownHostsFile = path.join(tmpDir, 'known_hosts');
  fs.writeFileSync(knownHostsFile, '192.0.2.77 ssh-ed25519 AAAAC3TEST\n', 'utf8');
  const failKeygen = makeNodeShim(tmpDir, 'fail-keygen', `console.error('permission denied'); process.exit(2);`);
  const prevKnown = process.env.ROBAN_KNOWN_HOSTS;
  const prevBin = process.env.ROBAN_SSH_KEYGEN_BIN;
  try {
    process.env.ROBAN_KNOWN_HOSTS = knownHostsFile;
    process.env.ROBAN_SSH_KEYGEN_BIN = failKeygen;
    assert.throws(
      () => sshRun.clearKnownHost('192.0.2.77', 22),
      (err) => err && err.code === 'HOST_KEY_CLEAR_FAILED'
    );
  } finally {
    if (prevKnown === undefined) delete process.env.ROBAN_KNOWN_HOSTS; else process.env.ROBAN_KNOWN_HOSTS = prevKnown;
    if (prevBin === undefined) delete process.env.ROBAN_SSH_KEYGEN_BIN; else process.env.ROBAN_SSH_KEYGEN_BIN = prevBin;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

test('M1: /api/ssh/bootstrap 全程持有设备锁，拦截并发操作', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m1-lock-'));
  const slowSsh = makeNodeShim(tmpDir, 'slow-ssh', `
    setTimeout(() => { console.log('slow-host'); process.exit(0); }, 700);
  `);
  let proc = null;
  try {
    const started = await startServerChild({
      ROBAN_CONNECT_CHECK: '1',
      ROBAN_DATA_DIR: path.join(tmpDir, 'data'),
      ROBAN_SSH_DIR: path.join(tmpDir, '.ssh'),
      ROBAN_SSH_BIN: slowSsh,
      ROBAN_SKIP_DOTENV: '1'
    });
    proc = started.proc;
    const { urlBase } = started;
    const p1 = httpJson(urlBase, 'POST', '/api/ssh/bootstrap', { host: '192.0.2.88', user: 'lemon' });
    await new Promise((r) => setTimeout(r, 120));
    const p2 = await httpJson(urlBase, 'POST', '/api/ssh/bootstrap', { host: '192.0.2.88', user: 'lemon' });
    const r1 = await p1;
    assert.equal(p2.status, 409, p2.text);
    assert.equal(p2.json.code, 'RUN_IN_PROGRESS');
    assert.equal(r1.status, 200, r1.text);

    // 验证 /api/connect(installKey=true) 同样全程持有设备锁，拦截并发 /api/ssh/bootstrap
    const sid = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'lock-connect' })).json.session.id;
    const c1 = httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.89', user: 'lemon', installKey: true
    });
    await new Promise((r) => setTimeout(r, 120));
    const b2 = await httpJson(urlBase, 'POST', '/api/ssh/bootstrap', { host: '192.0.2.89', user: 'lemon' });
    const rc1 = await c1;
    assert.equal(b2.status, 409, b2.text);
    assert.equal(b2.json.code, 'RUN_IN_PROGRESS');
    assert.equal(rc1.status, 200, rc1.text);

    // 验证换址连接时若旧地址被另一任务占用，同样返回 409 RUN_IN_PROGRESS
    fleetRegistry.upsert(path.join(tmpDir, 'data'), { id: 'R-MIG', name: '迁移机', host: '192.0.2.88' });
    const oldBusy = httpJson(urlBase, 'POST', '/api/ssh/bootstrap', { host: '192.0.2.88', user: 'lemon' });
    await new Promise((r) => setTimeout(r, 120));
    const migrateWhileOldBusy = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, robotId: 'R-MIG', host: '192.0.2.90', user: 'lemon'
    });
    const oldDone = await oldBusy;
    assert.equal(migrateWhileOldBusy.status, 409, migrateWhileOldBusy.text);
    assert.equal(migrateWhileOldBusy.json.code, 'RUN_IN_PROGRESS');
    assert.equal(oldDone.status, 200, oldDone.text);
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

test('M1: motion-run 支持模拟执行器 AbortSignal 取消与三态 cancelState', async () => {
  const prepared = motionWorkflow.prepare({}, { testId: 'CP-HEAD-SWEEP', mode: 'simulate' });
  assert.equal(prepared.requiredApprovals.suspensionRequired, false);
  const ac = new AbortController();
  const slowSim = (_plan, _fault, { signal }) => new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve({ code: 0, stdout: '{}', stderr: '' }), 5000);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(Object.assign(new Error('motion-sim 已取消'), { code: 'ABORTED' }));
    }, { once: true });
  });
  setTimeout(() => ac.abort(), 80);
  const out = await motionRun.run(
    { simulateMotion: slowSim, signal: ac.signal },
    {
      prepared,
      approval: {
        mode: 'simulate',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '立即停止仿真',
        trajectoryHash: prepared.trajectoryHash,
        testId: prepared.testCase.testId
      },
      executionId: 'exec-sim-cancel-1'
    }
  );
  assert.equal(out.cancelled, true);
  assert.equal(out.cancelState, 'executor_stopped');
  assert.equal(out.controlReleased, true);
  assert.equal(out.stoppedSafely, true);
  assert.ok(out.errors.includes('CANCELLED'));

  // 远端在 SSH 断开前未能返回 postState 时明确标为 stop_unconfirmed_check_on_site
  const remotePrepared = motionWorkflow.prepare({ remote: { host: '192.0.2.91', user: 'lemon' } }, {
    testId: 'CP-HEAD-SWEEP',
    mode: 'remote'
  });
  assert.equal(remotePrepared.requiredApprovals.commissioningRequired, true);
  const ac2 = new AbortController();
  setTimeout(() => ac2.abort(), 60);
  const remoteOut = await motionRun.run(
    {
      remote: { host: '192.0.2.91', user: 'lemon' },
      sshRun: {
        run: (_ctx, { signal }) => new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(Object.assign(new Error('ssh-run 已取消'), { code: 'ABORTED' })), { once: true });
        })
      },
      signal: ac2.signal
    },
    {
      prepared: remotePrepared,
      approval: {
        mode: 'remote',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '现场断电并核对姿态',
        trajectoryHash: remotePrepared.trajectoryHash,
        testId: remotePrepared.testCase.testId
      },
      executionId: 'exec-remote-cancel-1'
    }
  );
  assert.equal(remoteOut.cancelled, true);
  assert.equal(remoteOut.cancelState, 'stop_unconfirmed_check_on_site');
  assert.equal(remoteOut.controlReleased, null);
  assert.equal(remoteOut.stoppedSafely, false);

  // 真实执行器 postState.status === 'preReady' + masterId === 0 契约验证（正常与取消均准确识别 controlReleased）
  const remoteNormal = await motionRun.run(
    {
      remote: { host: '192.0.2.91', user: 'lemon' },
      sshRun: {
        run: async () => ({
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            errors: [],
            stoppedSafely: true,
            preflight: { status: 'preReady', masterId: 0 },
            postState: { status: 'preReady', masterId: 0 },
            feedbackSeries: [],
            targetSeries: [],
            feedbackSource: 'GetJointAngle'
          })
        })
      }
    },
    {
      prepared: remotePrepared,
      approval: {
        mode: 'remote',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '现场断电并核对姿态',
        trajectoryHash: remotePrepared.trajectoryHash,
        testId: remotePrepared.testCase.testId
      },
      executionId: 'exec-remote-normal-1'
    }
  );
  assert.equal(remoteNormal.controlReleased, true);
  assert.equal(remoteNormal.cancelState, null);

  const remoteCleanCancel = await motionRun.run(
    {
      remote: { host: '192.0.2.91', user: 'lemon' },
      sshRun: {
        run: async () => ({
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            errors: ['CANCELLED'],
            stoppedSafely: true,
            preflight: { status: 'preReady', masterId: 0 },
            postState: { status: 'preReady', masterId: 0 },
            feedbackSeries: [],
            targetSeries: [],
            feedbackSource: 'GetJointAngle'
          })
        })
      }
    },
    {
      prepared: remotePrepared,
      approval: {
        mode: 'remote',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '现场断电并核对姿态',
        trajectoryHash: remotePrepared.trajectoryHash,
        testId: remotePrepared.testCase.testId
      },
      executionId: 'exec-remote-clean-cancel-1'
    }
  );
  assert.equal(remoteCleanCancel.cancelled, true);
  assert.equal(remoteCleanCancel.cancelState, 'control_released');
  assert.equal(remoteCleanCancel.controlReleased, true);
});

test('M1: /api/motion/cancel 绑定 sessionId + motionPlanId 并拒绝跨会话/错计划请求', async () => {
  const { startServer, stopServer } = require('../client/server.js');
  const { activity } = require('../client/server/runtime.js');
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const urlBase = srv.url;
  try {
    const s1 = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 's1' })).json.session.id;
    const s2 = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 's2' })).json.session.id;

    // 缺参 400
    const missing = await httpJson(urlBase, 'POST', '/api/motion/cancel', { sessionId: s1 });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.code, 'CANCEL_PARAMS_REQUIRED');

    // 无活动运动 409
    const none = await httpJson(urlBase, 'POST', '/api/motion/cancel', { sessionId: s1, motionPlanId: 'plan-x' });
    assert.equal(none.status, 409);
    assert.equal(none.json.code, 'NO_ACTIVE_MOTION');

    // 注入运行中活动运动，校验跨会话 403、错计划 409、正确会话+计划 200 与幂等重复取消
    const ac = new AbortController();
    activity.motionBusy = true;
    activity.activeMotionAbort = ac;
    activity.activeMotion = {
      sessionId: s1,
      motionPlanId: 'plan-active-1',
      testId: 'CP-HEAD-SWEEP',
      mode: 'simulate',
      startedAt: Date.now()
    };

    const cross = await httpJson(urlBase, 'POST', '/api/motion/cancel', { sessionId: s2, motionPlanId: 'plan-active-1' });
    assert.equal(cross.status, 403);
    assert.equal(cross.json.code, 'FORBIDDEN_CANCEL');
    assert.equal(ac.signal.aborted, false);

    // /api/status 不得泄露 sessionId / motionPlanId
    const statusRes = await httpJson(urlBase, 'GET', '/api/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.activeMotion.testId, 'CP-HEAD-SWEEP');
    assert.equal(statusRes.json.activeMotion.sessionId, undefined);
    assert.equal(statusRes.json.activeMotion.motionPlanId, undefined);
    assert.equal(statusRes.json.activeMotion.cancelRequested, false);

    const wrongPlan = await httpJson(urlBase, 'POST', '/api/motion/cancel', { sessionId: s1, motionPlanId: 'plan-other' });
    assert.equal(wrongPlan.status, 409);
    assert.equal(wrongPlan.json.code, 'MOTION_PLAN_MISMATCH');
    assert.equal(ac.signal.aborted, false);

    const ok1 = await httpJson(urlBase, 'POST', '/api/motion/cancel', { sessionId: s1, motionPlanId: 'plan-active-1' });
    assert.equal(ok1.status, 200);
    assert.equal(ok1.json.cancelled, true);
    assert.equal(ok1.json.alreadyRequested, false);
    assert.equal(ok1.json.cancelState, 'cancel_requested');
    assert.equal(ac.signal.aborted, true);

    const ok2 = await httpJson(urlBase, 'POST', '/api/motion/cancel', { sessionId: s1, motionPlanId: 'plan-active-1' });
    assert.equal(ok2.status, 200);
    assert.equal(ok2.json.alreadyRequested, true);
  } finally {
    activity.motionBusy = false;
    activity.activeMotion = null;
    activity.activeMotionAbort = null;
    await stopServer();
  }
});

test('M1: /api/uploads 正确放行 Base64 膨胀后合法大图并拒绝超限图', async () => {
  const { startServer, stopServer } = require('../client/server.js');
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const urlBase = srv.url;
  const uploadedPaths = [];
  try {
    // 构造一个 13 MiB 合法 PNG（IHDR + 大 IDAT + IEND），Base64 后约 17.3 MiB > 16 MiB
    // 旧实现 readJson(req, MAX_UPLOAD + 1024) 会误返 413，新实现应成功保存并返回 200。
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(25);
    ihdr.writeUInt32BE(13, 0);
    ihdr.write('IHDR', 4, 'ascii');
    ihdr.writeUInt32BE(1, 8);
    ihdr.writeUInt32BE(1, 12);
    const idatLen = 13 * 1024 * 1024;
    const idatHeader = Buffer.alloc(8);
    idatHeader.writeUInt32BE(idatLen, 0);
    idatHeader.write('IDAT', 4, 'ascii');
    const idatBody = Buffer.alloc(idatLen);
    const idatCrc = Buffer.alloc(4);
    const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    const pngBuf = Buffer.concat([sig, ihdr, idatHeader, idatBody, idatCrc, iend]);
    const res = await httpJson(urlBase, 'POST', '/api/uploads', {
      name: 'large-test.png',
      mime: 'image/png',
      data: pngBuf.toString('base64')
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.bytes, pngBuf.length);
    if (res.json.path) uploadedPaths.push(path.join(REPO, res.json.path));

    // 超出 MAX_UPLOAD（17 MiB 原始 PNG）必须被 413 拒绝
    const overLen = 17 * 1024 * 1024;
    const overHeader = Buffer.alloc(8);
    overHeader.writeUInt32BE(overLen, 0);
    overHeader.write('IDAT', 4, 'ascii');
    const overPng = Buffer.concat([sig, ihdr, overHeader, Buffer.alloc(overLen), idatCrc, iend]);
    const overRes = await httpJson(urlBase, 'POST', '/api/uploads', {
      name: 'too-large.png',
      mime: 'image/png',
      data: overPng.toString('base64')
    });
    assert.equal(overRes.status, 413, overRes.text);
  } finally {
    for (const p of uploadedPaths) {
      try { fs.unlinkSync(p); } catch (_) { /* ignore */ }
    }
    await stopServer();
  }
});

test('M1: 台账指纹不一致在认证与装公钥前直接拦截（零 SSH 调用），且 ROBAN_DEFAULT_SSH_PASSWORDS=off 关闭 .env 回退', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m1-prefp-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const sshLog = path.join(tmpDir, 'ssh-calls.log');
  fs.writeFileSync(path.join(dataDir, '.env'), 'ROBAN_DEFAULT_SSH_PASSWORDS=fictional-env-pwd\n', 'utf8');

  fleetRegistry.upsert(dataDir, {
    id: 'R-09',
    name: '9号机',
    host: '192.0.2.99',
    hostKeyFingerprint: 'SHA256:EXPECTEDFP1111111111111111111111111111111111'
  }, { allowIdentityWrite: true });

  const countingSsh = makeNodeShim(tmpDir, 'counting-ssh', `
    const fs = require('fs');
    fs.appendFileSync(process.env.M1_SSH_LOG, process.argv.slice(2).join(' ') + '\\n', 'utf8');
    console.error('Permission denied (publickey).');
    process.exit(255);
  `);
  const fakeKeyscan = makeNodeShim(tmpDir, 'scan-mismatch', `
    console.log('192.0.2.99 ssh-ed25519 AAAAC3DIFFERENT');
    process.exit(0);
  `);
  const fakeKeygen = makeNodeShim(tmpDir, 'keygen-mismatch', `
    console.log('256 SHA256:OTHERDEVICE222222222222222222222222222222222 192.0.2.99 (ED25519)');
    process.exit(0);
  `);

  let proc = null;
  try {
    const started = await startServerChild({
      ROBAN_CONNECT_CHECK: '1',
      ROBAN_DATA_DIR: dataDir,
      ROBAN_SSH_DIR: path.join(tmpDir, '.ssh'),
      ROBAN_SSH_BIN: countingSsh,
      ROBAN_SSH_KEYSCAN_BIN: fakeKeyscan,
      ROBAN_SSH_KEYGEN_BIN: fakeKeygen,
      ROBAN_DEFAULT_SSH_PASSWORDS: 'off',
      M1_SSH_LOG: sshLog
    });
    proc = started.proc;
    const { urlBase } = started;
    const sid = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'prefp' })).json.session.id;

    // 1) 台账指纹不符 → /api/connect 与 /api/ssh/bootstrap 均返回 409 且 SSH 零调用（不发密码也不装公钥）
    const res = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid,
      robotId: 'R-09',
      host: '192.0.2.99',
      password: 'should-never-be-sent',
      installKey: true
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.json.code, 'SSH_HOST_KEY_CHANGED');
    const bootMismatch = await httpJson(urlBase, 'POST', '/api/ssh/bootstrap', {
      robotId: 'R-09',
      host: '192.0.2.99',
      password: 'should-never-be-sent'
    });
    assert.equal(bootMismatch.status, 409, bootMismatch.text);
    assert.equal(bootMismatch.json.code, 'SSH_HOST_KEY_CHANGED');
    assert.equal(fs.existsSync(sshLog), false, '台账指纹不符时不得发起任何 SSH 认证或公钥安装');

    // 1b) 台账已记录指纹但远端扫描与本地 known_hosts 均为空 → 同样拦截 409 SSH_HOST_KEY_UNVERIFIED（零 SSH 调用）
    fleetRegistry.upsert(dataDir, {
      id: 'R-10',
      name: '10号机',
      host: '192.0.2.101',
      hostKeyFingerprint: 'SHA256:EXPECTEDFP2222222222222222222222222222222222'
    }, { allowIdentityWrite: true });
    const emptyScanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m1-empty-'));
    const emptyScan = makeNodeShim(emptyScanDir, 'empty-scan', 'process.exit(1);');
    const emptySrv = await startServerChild({
      ROBAN_CONNECT_CHECK: '1',
      ROBAN_DATA_DIR: dataDir,
      ROBAN_SSH_DIR: path.join(emptyScanDir, '.ssh'),
      ROBAN_KNOWN_HOSTS: path.join(emptyScanDir, 'known_hosts'),
      ROBAN_SSH_BIN: countingSsh,
      ROBAN_SSH_KEYSCAN_BIN: emptyScan,
      ROBAN_SSH_KEYGEN_BIN: fakeKeygen,
      ROBAN_DEFAULT_SSH_PASSWORDS: 'off',
      M1_SSH_LOG: sshLog
    });
    try {
      const esid = (await httpJson(emptySrv.urlBase, 'POST', '/api/sessions', { title: 'unverified' })).json.session.id;
      const unvConn = await httpJson(emptySrv.urlBase, 'POST', '/api/connect', {
        sessionId: esid, robotId: 'R-10', host: '192.0.2.101', password: 'never'
      });
      assert.equal(unvConn.status, 409, unvConn.text);
      assert.equal(unvConn.json.code, 'SSH_HOST_KEY_UNVERIFIED');
      const unvBoot = await httpJson(emptySrv.urlBase, 'POST', '/api/ssh/bootstrap', {
        robotId: 'R-10', host: '192.0.2.101', password: 'never'
      });
      assert.equal(unvBoot.status, 409, unvBoot.text);
      assert.equal(unvBoot.json.code, 'SSH_HOST_KEY_UNVERIFIED');
      assert.equal(fs.existsSync(sshLog), false, '无法核实台账指纹时不得发起任何 SSH 认证');
    } finally {
      try { emptySrv.proc.kill(); } catch (_) { /* ignore */ }
      try { fs.rmSync(emptyScanDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }

    // 2) 未登记设备在 ROBAN_DEFAULT_SSH_PASSWORDS=off 时不回退 .env 口令（只尝试一次纯公钥）
    const offRes = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid,
      host: '192.0.2.100'
    });
    assert.equal(offRes.status, 502, offRes.text);
    assert.ok(!String(offRes.json.error || '').includes('已自动尝试本机配置的默认密码'));
    const calls = fs.readFileSync(sshLog, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    assert.equal(calls.length, 1, 'ROBAN_DEFAULT_SSH_PASSWORDS=off 时应只做 1 次纯公钥尝试');
    assert.ok(calls[0].includes('BatchMode=yes'));
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

test('M1: 解析 Windows OpenSSH 9.5+ 与经典 ssh-keygen 两种指纹格式，且非交互 CLI --reset-host-key 拒绝无指纹', () => {
  const classic = sshRun.parseFingerprintLines('256 SHA256:CLASSICFP123 192.0.2.50 (ED25519)\n');
  assert.equal(classic.length, 1);
  assert.equal(classic[0].fingerprint, 'SHA256:CLASSICFP123');
  assert.equal(classic[0].keyType, 'ED25519');

  const winOpenSsh95 = sshRun.parseFingerprintLines('# Host 192.0.2.50 found: line 1\n192.0.2.50 ED25519 SHA256:WIN95FP456\n');
  assert.equal(winOpenSsh95.length, 1);
  assert.equal(winOpenSsh95[0].fingerprint, 'SHA256:WIN95FP456');
  assert.equal(winOpenSsh95[0].keyType, 'ED25519');

  const strictArgs = sshRun.sshArgs({ host: '192.0.2.50', user: 'lemon', strictHostKey: true, knownHostsFile: path.join(REPO, '.tmp-kh') }, 'hostname');
  assert.ok(strictArgs.includes('StrictHostKeyChecking=yes'));
  assert.ok(strictArgs.includes('GlobalKnownHostsFile=none'));

  const cliRes = require('node:child_process').spawnSync(
    process.execPath,
    [path.join(REPO, 'tools', 'setup-ssh-keys.js'), '--host', '192.0.2.50', '--reset-host-key'],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input: '' }
  );
  assert.equal(cliRes.status, 2);
  assert.match(cliRes.stderr, /expected-fingerprint/);
});

test('M1: 独立单密钥信任文件防多密钥错认、代理模式不直扫、同会话未编号旧地址换址去重', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-m1-pin-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const knownHostsFile = path.join(tmpDir, 'known_hosts');
  const khCapture = path.join(tmpDir, 'captured-kh.txt');
  fs.writeFileSync(knownHostsFile, [
    '192.0.2.71 ssh-ed25519 AAAAC3KEY_A',
    '192.0.2.71 ssh-ed25519 AAAAC3KEY_B'
  ].join('\n') + '\n', 'utf8');

  fleetRegistry.upsert(dataDir, {
    id: 'R-70',
    name: '70号机',
    host: '192.0.2.70',
    hostKeyFingerprint: 'SHA256:FP_KEY_B_22222222222222222222222222222222222'
  }, { allowIdentityWrite: true });

  const fakeSsh = makeNodeShim(tmpDir, 'pin-ssh', `
    const fs = require('fs');
    const args = process.argv.slice(2);
    const khArg = args.find((a) => a.startsWith('UserKnownHostsFile=')) || '';
    const strictArg = args.find((a) => a.startsWith('StrictHostKeyChecking=')) || '';
    const khPath = khArg.slice('UserKnownHostsFile='.length);
    const khText = khPath && fs.existsSync(khPath) ? fs.readFileSync(khPath, 'utf8') : '';
    fs.writeFileSync(process.env.M1_KH_CAPTURE, strictArg + '\\n' + khText, 'utf8');
    console.log('roban-70');
    process.exit(0);
  `);
  const fakeKeyscan = makeNodeShim(tmpDir, 'pin-scan', `
    const args = process.argv.slice(2);
    const host = args[args.length - 1];
    console.log(host + ' ssh-ed25519 AAAAC3KEY_A');
    console.log(host + ' ssh-ed25519 AAAAC3KEY_B');
    process.exit(0);
  `);
  const fakeKeygen = makeNodeShim(tmpDir, 'pin-keygen', `
    const fs = require('fs');
    const args = process.argv.slice(2);
    if (args.includes('-F')) {
      console.log('192.0.2.71 ED25519 SHA256:FP_KEY_A_11111111111111111111111111111111111');
      console.log('192.0.2.71 ED25519 SHA256:FP_KEY_B_22222222222222222222222222222222222');
      process.exit(0);
    }
    const stdin = fs.readFileSync(0, 'utf8');
    if (stdin.includes('AAAAC3KEY_A')) {
      console.log('256 SHA256:FP_KEY_A_11111111111111111111111111111111111 host (ED25519)');
    } else if (stdin.includes('AAAAC3KEY_B')) {
      console.log('256 SHA256:FP_KEY_B_22222222222222222222222222222222222 host (ED25519)');
    }
    process.exit(0);
  `);

  let proc = null;
  try {
    const started = await startServerChild({
      ROBAN_CONNECT_CHECK: '1',
      ROBAN_DATA_DIR: dataDir,
      ROBAN_SSH_DIR: path.join(tmpDir, '.ssh'),
      ROBAN_KNOWN_HOSTS: knownHostsFile,
      ROBAN_SSH_BIN: fakeSsh,
      ROBAN_SSH_KEYSCAN_BIN: fakeKeyscan,
      ROBAN_SSH_KEYGEN_BIN: fakeKeygen,
      M1_KH_CAPTURE: khCapture
    });
    proc = started.proc;
    const { urlBase } = started;
    const sid = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'pin-test' })).json.session.id;

    // 1) 先用未编号方式连上旧地址 192.0.2.70
    const first = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.70'
    });
    assert.equal(first.status, 200, first.text);

    // 2) 以编号 R-70 append 模式换址到 192.0.2.71（该地址 known_hosts 有 A 和 B 两把密钥，台账只认 B）
    const migrated = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, robotId: 'R-70', host: '192.0.2.71', append: true
    });
    assert.equal(migrated.status, 200, migrated.text);
    assert.equal(migrated.json.session.robots.length, 1, '同会话原未编号旧地址必须被原位替换');
    assert.equal(migrated.json.session.robots[0].host, '192.0.2.71');
    assert.equal(
      migrated.json.session.robots[0].hostKeyFingerprint,
      'SHA256:FP_KEY_B_22222222222222222222222222222222222',
      '认证后必须返回匹配到的唯一指纹 B 而非 known_hosts 首条 A'
    );
    const captured = fs.readFileSync(khCapture, 'utf8');
    assert.match(captured, /StrictHostKeyChecking=yes/);
    assert.match(captured, /AAAAC3KEY_B/);
    assert.ok(!captured.includes('AAAAC3KEY_A'), '临时独立信任文件只能包含已核实的密钥 B，不得包含密钥 A');

    // 3) 代理模式下请求 resetHostKey 禁止直连扫描，返回 409 SSH_HOST_KEY_UNVERIFIED
    const proxyReset = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid,
      robotId: 'R-70',
      host: '192.0.2.71',
      proxy: '127.0.0.1:1080',
      resetHostKey: true,
      expectedFingerprint: 'SHA256:FP_KEY_B_22222222222222222222222222222222222'
    });
    assert.equal(proxyReset.status, 409, proxyReset.text);
    assert.equal(proxyReset.json.code, 'SSH_HOST_KEY_UNVERIFIED');

    // 4) 8 台满员会话 + 未编号旧地址，随后登记台账并以新地址原位换址不得误报 400 TOO_MANY_ROBOTS
    const fullSid = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'full-8' })).json.session.id;
    for (let i = 1; i <= 8; i += 1) {
      const r = await httpJson(urlBase, 'POST', '/api/connect', {
        sessionId: fullSid, host: `192.0.2.${110 + i}`, append: i > 1
      });
      assert.equal(r.status, 200, r.text);
    }
    fleetRegistry.upsert(dataDir, { id: 'R-FULL', name: '满员测试机', host: '192.0.2.111' });
    const fullMigrated = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: fullSid, robotId: 'R-FULL', host: '192.0.2.125', append: true
    });
    assert.equal(fullMigrated.status, 200, fullMigrated.text);
    assert.equal(fullMigrated.json.session.robots.length, 8);
    assert.equal(fullMigrated.json.session.robots[0].host, '192.0.2.125');
    assert.equal(fullMigrated.json.session.robots[0].id, 'R-FULL');
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});
