'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const fleetRegistry = require('../skills/fleet-registry.js');

const REPO = path.resolve(__dirname, '..');

function makeNodeShim(dir, name, code) {
  const jsPath = path.join(dir, `${name}.js`);
  fs.writeFileSync(jsPath, code, 'utf8');
  return jsPath;
}

function httpJson(urlBase, method, reqPath, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(`${urlBase}${reqPath}`, {
      method,
      headers: {
        Origin: urlBase,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* ignore */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function startServerChild(extraEnv) {
  const proc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
    cwd: REPO,
    env: {
      ...process.env,
      CLIENT_HOST: '127.0.0.1',
      CLIENT_PORT: '0',
      ROBAN_SKIP_DOTENV: '1',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  let err = '';
  const urlBase = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server start timeout: ${out}\n${err}`)), 12000);
    proc.stdout.on('data', (d) => {
      out += d.toString('utf8');
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) { clearTimeout(timer); resolve(m[0]); }
    });
    proc.stderr.on('data', (d) => { err += d.toString('utf8'); });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${err}`)); });
  });
  return { proc, urlBase };
}

test('connect rememberDevice, key_only auto-reconnect, installKey graceful degradation, switch vs append', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-conn-rem-'));
  const dataDir = path.join(tmpDir, 'data');
  const sshDir = path.join(tmpDir, '.ssh');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(sshDir, { recursive: true });
  fs.writeFileSync(path.join(sshDir, 'id_ed25519'), 'FAKE_PRIV\n', 'utf8');
  fs.writeFileSync(path.join(sshDir, 'id_ed25519.pub'), 'ssh-ed25519 AAAAC3FAKEPUB test@local\n', 'utf8');
  const knownHostsFile = path.join(tmpDir, 'known_hosts');
  fs.writeFileSync(knownHostsFile, [
    '192.0.2.101 ssh-ed25519 AAAAC3HOST101',
    '192.0.2.102 ssh-ed25519 AAAAC3HOST102',
    '192.0.2.103 ssh-ed25519 AAAAC3HOST103'
  ].join('\n') + '\n', 'utf8');

  // Fake SSH behavior by host:
  // - 192.0.2.101: pubkey works immediately (simulates already key-configured robot)
  // - 192.0.2.102: pubkey fails; password 'lab-pass' works for hostname, but authorized_keys write fails (tests graceful degradation)
  // - 192.0.2.103: pubkey fails; password 'lab-pass' works for both hostname and bootstrap (then pubkey works)
  // - 192.0.2.104: pubkey fails; password + install works, but post-install verify hits Host key verification failed (B2)
  const stateFile = path.join(tmpDir, 'ssh-state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ keyInstalled103: false, keyInstalled104: false }), 'utf8');

  const fakeSsh = makeNodeShim(tmpDir, 'fake-ssh', `
    'use strict';
    const fs = require('fs');
    const state = JSON.parse(fs.readFileSync(process.env.TEST_SSH_STATE, 'utf8'));
    const args = process.argv.slice(2);
    const target = args.find((a) => a.includes('@')) || '';
    const host = target.split('@')[1] || '';
    const cmd = args[args.length - 1] || '';
    const pwd = process.env._ROBAN_ASKPASS_SECRET || '';
    const forcePwd = args.some((a) => a.includes('PubkeyAuthentication=no'));
    let stdin = '';
    if (!process.stdin.isTTY) {
      try { stdin = fs.readFileSync(0, 'utf8'); } catch (_) {}
    }

    if (host === '192.0.2.101') {
      if (forcePwd && pwd !== 'lab-pass') {
        process.stderr.write('Permission denied (publickey,password).\\n');
        process.exit(255);
      }
      process.stdout.write('roban-101\\n');
      process.exit(0);
    }

    if (host === '192.0.2.102') {
      if (!pwd) {
        process.stderr.write('Permission denied (publickey).\\n');
        process.exit(255);
      }
      if (pwd !== 'lab-pass') {
        process.stderr.write('Permission denied, please try again.\\n');
        process.exit(255);
      }
      if (cmd.includes('bash -s') || stdin.includes('authorized_keys')) {
        process.stderr.write('cannot write authorized_keys: Read-only file system\\n');
        process.exit(1);
      }
      process.stdout.write('roban-102\\n');
      process.exit(0);
    }

    if (host === '192.0.2.103') {
      if (cmd.includes('bash -s') || stdin.includes('authorized_keys')) {
        if (pwd !== 'lab-pass') {
          process.stderr.write('Permission denied (password).\\n');
          process.exit(255);
        }
        state.keyInstalled103 = true;
        fs.writeFileSync(process.env.TEST_SSH_STATE, JSON.stringify(state), 'utf8');
        process.stdout.write('KEY_INSTALLED\\n');
        process.exit(0);
      }
      if (state.keyInstalled103 && !forcePwd) {
        process.stdout.write('roban-103\\n');
        process.exit(0);
      }
      if (pwd === 'lab-pass') {
        process.stdout.write('roban-103\\n');
        process.exit(0);
      }
      process.stderr.write('Permission denied (publickey).\\n');
      process.exit(255);
    }

    if (host === '192.0.2.104') {
      if (cmd.includes('bash -s') || stdin.includes('authorized_keys')) {
        if (pwd !== 'lab-pass') {
          process.stderr.write('Permission denied (password).\\n');
          process.exit(255);
        }
        state.keyInstalled104 = true;
        fs.writeFileSync(process.env.TEST_SSH_STATE, JSON.stringify(state), 'utf8');
        process.stdout.write('KEY_INSTALLED\\n');
        process.exit(0);
      }
      if (state.keyInstalled104 && !pwd) {
        process.stderr.write('REMOTE HOST IDENTIFICATION HAS CHANGED!\\nHost key verification failed.\\n');
        process.exit(255);
      }
      if (pwd === 'lab-pass') {
        process.stdout.write('roban-104\\n');
        process.exit(0);
      }
      process.stderr.write('Permission denied (publickey).\\n');
      process.exit(255);
    }

    process.stderr.write('ssh: connect to host ' + host + ' port 22: Connection timed out\\n');
    process.exit(255);
  `);

  const fakeKeygen = makeNodeShim(tmpDir, 'fake-keygen', `
    'use strict';
    const args = process.argv.slice(2);
    const fIdx = args.indexOf('-F');
    const target = fIdx >= 0 ? args[fIdx + 1] : '';
    const map = {
      '192.0.2.101': 'SHA256:FP101AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      '192.0.2.102': 'SHA256:FP102AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      '192.0.2.103': 'SHA256:FP103AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    };
    if (fIdx >= 0 && map[target]) {
      console.log('256 ' + map[target] + ' ' + target + ' (ED25519)');
      process.exit(0);
    }
    if (args.includes('-l') && args.includes('-f') && args[args.indexOf('-f') + 1] === '-') {
      const fs = require('fs');
      const line = fs.readFileSync(0, 'utf8');
      for (const [h, fp] of Object.entries(map)) {
        if (line.includes(h)) {
          console.log('256 ' + fp + ' ' + h + ' (ED25519)');
          process.exit(0);
        }
      }
    }
    process.exit(1);
  `);

  const fakeKeyscan = makeNodeShim(tmpDir, 'fake-keyscan', `
    'use strict';
    const host = process.argv[process.argv.length - 1];
    const keys = {
      '192.0.2.101': '192.0.2.101 ssh-ed25519 AAAAC3HOST101',
      '192.0.2.102': '192.0.2.102 ssh-ed25519 AAAAC3HOST102',
      '192.0.2.103': '192.0.2.103 ssh-ed25519 AAAAC3HOST103'
    };
    if (keys[host]) {
      console.log(keys[host]);
      process.exit(0);
    }
    process.exit(1);
  `);

  let proc = null;
  try {
    const started = await startServerChild({
      ROBAN_CONNECT_CHECK: '1',
      ROBAN_DATA_DIR: dataDir,
      ROBAN_SSH_DIR: sshDir,
      ROBAN_SSH_BIN: fakeSsh,
      ROBAN_SSH_KEYGEN_BIN: fakeKeygen,
      ROBAN_SSH_KEYSCAN_BIN: fakeKeyscan,
      ROBAN_KNOWN_HOSTS: knownHostsFile,
      ROBAN_DEFAULT_SSH_PASSWORDS: 'lab-pass',
      TEST_SSH_STATE: stateFile
    });
    proc = started.proc;
    const { urlBase } = started;
    const sid = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'conn-test' })).json.session.id;

    // 1) key_only rejects unverified device
    const unverified = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.101', authPolicy: 'key_only'
    });
    assert.equal(unverified.status, 409);
    assert.equal(unverified.json.code, 'DEVICE_NOT_VERIFIED');

    // 2) New host with rememberDevice=true auto-creates R01 (source='connected') with verified fingerprint
    const first = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.101', installKey: true, rememberDevice: true
    });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.fleetSync.robotId, 'R01');
    assert.equal(first.json.fleetSync.created, true);
    assert.equal(first.json.session.robot.id, 'R01');
    assert.equal(first.json.session.robot.authMode, 'key');
    const savedR01 = fleetRegistry.get(dataDir, 'R01');
    assert.equal(savedR01.source, 'connected');
    assert.equal(savedR01.hostKeyFingerprint, 'SHA256:FP101AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');

    // 3) key_only succeeds on verified R01 with pure pubkey
    const sid2 = (await httpJson(urlBase, 'POST', '/api/sessions', { title: 'auto-reconn' })).json.session.id;
    const autoOk = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid2, host: '192.0.2.101', robotId: 'R01', authPolicy: 'key_only'
    });
    assert.equal(autoOk.status, 200, autoOk.text);
    assert.equal(autoOk.json.session.robot.host, '192.0.2.101');
    assert.equal(autoOk.json.session.robot.authMode, 'key');

    // 4) installKey graceful degradation on 192.0.2.102: password works via .env default, key write fails -> still connects with password_memory
    const degraded = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.102', installKey: true, rememberDevice: true, append: false
    });
    assert.equal(degraded.status, 200, degraded.text);
    assert.equal(degraded.json.session.robots.length, 1, 'append=false should switch primary robot instead of appending');
    assert.equal(degraded.json.session.robot.host, '192.0.2.102');
    assert.equal(degraded.json.session.robot.authMode, 'password_memory');
    assert.equal(degraded.json.keyInstallResult.ok, false);
    assert.equal(degraded.json.keyInstallResult.degraded, true);
    assert.equal(degraded.json.fleetSync.robotId, 'R02');

    // 5) key_only on R02 (where pubkey fails, even though .env has lab-pass) MUST NOT fall back to password, and reports authFailed=true
    const keyOnlyFail = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid2, host: '192.0.2.102', robotId: 'R02', authPolicy: 'key_only'
    });
    assert.equal(keyOnlyFail.status, 502, keyOnlyFail.text);
    assert.equal(keyOnlyFail.json.authFailed, true);

    // 6) append=true adds R03 alongside R02 AND installs pubkey via .env default password
    const added = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.103', installKey: true, rememberDevice: true, append: true
    });
    assert.equal(added.status, 200, added.text);
    assert.equal(added.json.session.robots.length, 2);
    assert.equal(added.json.session.robots[1].id, 'R03');
    assert.equal(added.json.session.robots[1].authMode, 'key');
    assert.equal(added.json.keyInstallResult.ok, true);
    assert.equal(added.json.keyInstallResult.alreadyInstalled, false);

    // 7) B2: host key failure during post-install pubkey verification MUST return 409 SSH_HOST_KEY_CHANGED (never degrade to 200)
    const hkPost = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid2, host: '192.0.2.104', installKey: true, rememberDevice: true
    });
    assert.equal(hkPost.status, 409, hkPost.text);
    assert.equal(hkPost.json.code, 'SSH_HOST_KEY_CHANGED');

    // 8) B3 (lightweight): rememberConnected(createOnly=true) rejects overwriting an existing robot ID with a different host
    assert.throws(
      () => fleetRegistry.rememberConnected(dataDir, { id: 'R01', host: '192.0.2.199' }, { createOnly: true }),
      (err) => err && err.code === 'DUPLICATE_ROBOT_ID' && err.statusCode === 409
    );

    // 9) I6 (lightweight): key_only rejects mismatched robotId vs unregistered host
    const mismatch = await httpJson(urlBase, 'POST', '/api/connect', {
      sessionId: sid2, host: '192.0.2.199', robotId: 'R01', authPolicy: 'key_only'
    });
    assert.equal(mismatch.status, 409, mismatch.text);
    assert.equal(mismatch.json.code, 'DEVICE_IDENTITY_MISMATCH');

    // 10) I5: onlyUntouchedConnected=1 skips deletion once a connected robot has been edited/promoted to ledger
    await httpJson(urlBase, 'POST', '/api/fleet/robot', { id: 'R01', host: '192.0.2.101', notes: '已备注', source: 'ledger' });
    const skipDel = await httpJson(urlBase, 'DELETE', '/api/fleet/robot?id=R01&onlyUntouchedConnected=1');
    assert.equal(skipDel.status, 200, skipDel.text);
    assert.equal(skipDel.json.skipped, true);
    assert.ok(fleetRegistry.get(dataDir, 'R01'), 'edited/promoted robot must not be deleted');
  } finally {
    if (proc) proc.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
