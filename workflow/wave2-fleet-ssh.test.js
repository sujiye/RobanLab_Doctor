'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const reportSkill = require('../skills/report.js');
const dualReport = require('../skills/dual-report.js');
const sshRun = require('../skills/ssh-run.js');
const fleetRegistry = require('../skills/fleet-registry.js');
const setupKeys = require('../tools/setup-ssh-keys.js');

test('report.js 与 dual-report.js 默认脱敏 IP，开启 preserveRobotIdentity 时保留编号与 IP', () => {
  const probe = { host: 'lemon-nuc', ip: '198.51.100.42', time: '2026-12-28', bodyhubState: 'preReady', masterId: 0 };
  const checks = [{ id: 'ssh', status: 'ok', detail: 'ok' }];
  const summary = { ok: 1, warn: 0, fail: 0, unknown: 0 };

  const redacted = reportSkill.buildMarkdown({ probe, checks, summary });
  assert.ok(!redacted.includes('198.51.100.42'), '默认自检报告不得包含原始 IP');
  assert.ok(redacted.includes('[REDACTED_IP]'));

  const labReport = reportSkill.buildMarkdown({ probe, checks, summary, robotId: 'ROBAN-01', preserveRobotIdentity: true });
  assert.ok(labReport.includes('ROBAN-01'));
  assert.ok(labReport.includes('198.51.100.42'));

  const dualDefault = dualReport.buildMarkdown({
    mode: 'check', confirm: false,
    a: { label: 'A', host: '198.51.100.10', probe: { host: 'nuc-a', ip: '198.51.100.10' }, checks: [] },
    b: { label: 'B', host: '198.51.100.11', probe: { host: 'nuc-b', ip: '198.51.100.11' }, checks: [] },
    peerCompare: { checks: [], metrics: [] }
  });
  assert.ok(!dualDefault.includes('198.51.100.10') && !dualDefault.includes('198.51.100.11'));

  const dualPreserved = dualReport.buildMarkdown({
    mode: 'check', confirm: false, preserveRobotIdentity: true,
    a: { label: 'A', host: '198.51.100.10', probe: { host: 'nuc-a', ip: '198.51.100.10' }, checks: [] },
    b: { label: 'B', host: '198.51.100.11', probe: { host: 'nuc-b', ip: '198.51.100.11' }, checks: [] },
    peerCompare: { checks: [], metrics: [] }
  });
  assert.ok(dualPreserved.includes('198.51.100.10') && dualPreserved.includes('198.51.100.11'));
});

test('仓库已提交的历史 reports/*.md 不再包含明文私网 IP', () => {
  const dir = path.join(REPO, 'reports');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  for (const f of files) {
    const content = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/\b(10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/.test(content), `${f} 仍含明文私网 IP`);
  }
});

test('ssh-run.js 密钥与内存临时密码参数构造不暴露密码明文', () => {
  const keyArgs = sshRun.sshArgs({ host: '198.51.100.1', user: 'lemon', port: 22 }, 'hostname');
  assert.ok(keyArgs.includes('BatchMode=yes'));

  const pwArgs = sshRun.sshArgs({ host: '198.51.100.1', user: 'lemon', port: 22, password: 'secret-value' }, 'hostname');
  assert.ok(pwArgs.includes('BatchMode=no'));
  assert.ok(pwArgs.includes('PreferredAuthentications=publickey,password'));
  assert.ok(!pwArgs.join(' ').includes('secret-value'), '密码不得出现在命令行参数中');
});

test('setup-ssh-keys.js 能解析 --hosts 与文本/JSON 设备清单', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-keys-'));
  try {
    const txt = path.join(tmp, 'robots.txt');
    fs.writeFileSync(txt, '# comment\nROBAN-01 198.51.100.1\n198.51.100.2\n', 'utf8');
    const fromTxt = setupKeys.loadTargetsFromFile(txt);
    assert.equal(fromTxt.length, 2);
    assert.equal(fromTxt[0].id, 'ROBAN-01');
    assert.equal(fromTxt[0].host, '198.51.100.1');
    assert.equal(fromTxt[1].host, '198.51.100.2');

    const parsed = setupKeys.parseArgs(['--hosts', '198.51.100.3,198.51.100.4', '--reset-host-key', '--concurrency', '6']);
    assert.equal(parsed.hosts.length, 2);
    assert.equal(parsed.resetHostKey, true);
    assert.equal(parsed.concurrency, 6);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fleet-registry 台账增删改查、校验与 Markdown/CSV 导出', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-fleet-'));
  try {
    assert.throws(() => fleetRegistry.upsert(tmp, { id: 'R1', host: '198.51.100.1', port: 0 }));
    assert.throws(() => fleetRegistry.upsert(tmp, { id: 'R1', host: '198.51.100.1', disabledJointIds: [25] }));

    const r1 = fleetRegistry.upsert(tmp, { id: 'ROBAN-01', name: '1号机', host: '198.51.100.1', disabledJointIds: [14], notes: '右肩损坏' });
    assert.equal(r1.id, 'ROBAN-01');
    assert.deepEqual(r1.disabledJointIds, [14]);

    fleetRegistry.updateSelfcheck(tmp, 'ROBAN-01', {
      status: 'warn', hostname: 'nuc-1', robotModel: 'Roban 1.0',
      summary: { ok: 30, warn: 2, fail: 0, unknown: 3 }, reportPath: 'reports/fleet/r1.md'
    });

    const listed = fleetRegistry.list(tmp);
    assert.equal(listed.summary.total, 1);
    assert.equal(listed.summary.warn, 1);
    assert.equal(listed.summary.withDisabledJoints, 1);

    const md = fleetRegistry.exportLedgerMarkdown(tmp);
    assert.ok(md.includes('ROBAN-01') && md.includes('198.51.100.1') && md.includes('J14'));
    const csv = fleetRegistry.exportLedgerCsv(tmp);
    assert.ok(csv.includes('ROBAN-01') && csv.includes('198.51.100.1'));

    assert.equal(fleetRegistry.remove(tmp, 'ROBAN-01'), true);
    assert.equal(fleetRegistry.list(tmp).summary.total, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('server.js Wave 2：内存密码不回显、多机台账 API 与按 IP 分锁并发隔离', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-w2-srv-'));
  const childCode = `
    process.env.ROBAN_DATA_DIR = ${JSON.stringify(tmpData)};
    process.env.ROBAN_CONNECT_CHECK = '0';
    process.env.CLIENT_PORT = '0';
    const { startServer, stopServer } = require(${JSON.stringify(path.join(REPO, 'client', 'server.js'))});
    startServer({ port: 0, quiet: true }).then((info) => {
      process.stdout.write(JSON.stringify({ url: info.url }) + '\\n');
    });
    process.on('SIGTERM', () => stopServer().then(() => process.exit(0)));
  `;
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
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      return { status: r.status, json, text };
    };

    // 1) Fleet CRUD & export
    const add = await j('POST', '/api/fleet/robot', { id: 'ROBAN-01', name: '1号机', host: '198.51.100.1', disabledJointIds: [14] });
    assert.equal(add.status, 200);
    const fl = await j('GET', '/api/fleet');
    assert.equal(fl.json.robots.length, 1);
    const expMd = await j('GET', '/api/fleet/export?format=md');
    assert.equal(expMd.status, 200);
    assert.ok(expMd.json.markdown.includes('ROBAN-01'));
    const expCsv = await j('GET', '/api/fleet/export?format=csv');
    assert.equal(expCsv.status, 200);
    assert.ok(expCsv.text.includes('ROBAN-01'));

    // 2) Connect with memory-only password never echoes password
    const s1 = (await j('POST', '/api/sessions', { title: 's1' })).json.session.id;
    const secretPw = 'temp-only-secret-xyz';
    const c1 = await j('POST', '/api/connect', { sessionId: s1, host: '198.51.100.1', password: secretPw });
    assert.equal(c1.status, 200);
    assert.equal(c1.json.session.robot.authMode, 'password_memory');
    assert.equal(c1.json.session.robot.id, 'ROBAN-01');
    assert.ok(!c1.text.includes(secretPw), '连接响应不得回显密码');

    const st = await j('GET', '/api/status');
    assert.ok(!st.text.includes(secretPw), '/api/status 不得回显密码');
    assert.equal(st.json.counts.fleetRobots, 1);

    // 3) Per-host lock: s1 running demo blocks s1 disconnect, but s2 on another host can still connect/disconnect
    const s2 = (await j('POST', '/api/sessions', { title: 's2' })).json.session.id;
    const demo = await j('POST', '/api/runs', { sessionId: s1, action: 'demo', scenario: 'camera' });
    assert.equal(demo.status, 202);
    const discS1 = await j('POST', '/api/disconnect', { sessionId: s1 });
    assert.equal(discS1.status, 409);
    const connS2 = await j('POST', '/api/connect', { sessionId: s2, host: '198.51.100.2' });
    assert.equal(connS2.status, 200);
    const discS2 = await j('POST', '/api/disconnect', { sessionId: s2 });
    assert.equal(discS2.status, 200);
    await j('POST', `/api/runs/${demo.json.runId}/cancel`);

    // Cleanup robot from fleet
    const del = await j('DELETE', '/api/fleet/robot?id=ROBAN-01');
    assert.equal(del.status, 200);
    assert.equal(del.json.fleet.robots.length, 0);
  } finally {
    child.kill();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
