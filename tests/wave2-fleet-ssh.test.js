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

test('report.js 同秒无编号两份报告生成独立文件且互不覆盖', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-rep-uniq-'));
  try {
    const baseInput = {
      checks: [{ id: 'ssh', status: 'ok', detail: 'ok' }],
      summary: { ok: 1, warn: 0, fail: 0, unknown: 0 }
    };
    const r1 = await reportSkill.run(
      { fs, log: () => {}, reportDir: tmpDir },
      { ...baseInput, probe: { host: 'robot-alpha', ip: '198.51.100.1', time: '2026-12-28', bodyhubState: 'preReady', masterId: 0 } }
    );
    const r2 = await reportSkill.run(
      { fs, log: () => {}, reportDir: tmpDir },
      { ...baseInput, probe: { host: 'robot-beta', ip: '198.51.100.2', time: '2026-12-28', bodyhubState: 'preReady', masterId: 0 } }
    );
    assert.notEqual(r1.path, r2.path);
    assert.ok(fs.readFileSync(r1.path, 'utf8').includes('robot-alpha'));
    assert.ok(fs.readFileSync(r2.path, 'utf8').includes('robot-beta'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.js Wave 2 复测回归：robotIds 参数校验、忙碌目标拒绝跨会话连接、全局并发上限与实验室报告保留规则', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-w2-r2-'));
  const childCode = `
    process.env.ROBAN_DATA_DIR = ${JSON.stringify(tmpData)};
    process.env.ROBAN_CONNECT_CHECK = '0';
    process.env.CLIENT_MAX_CONCURRENT_RUNS = '2';
    process.env.CLIENT_PORT = '0';
    // 用可控 mock 替换 ssh-run，让真实 env-probe -> selfcheck -> report 完整跑通且不碰真实设备
    const sshRun = require(${JSON.stringify(path.join(REPO, 'skills', 'ssh-run.js'))});
    sshRun.run = async (ctx) => {
      await new Promise((r) => setTimeout(r, 120));
      return {
        code: 0,
        stdout: 'HOST=mock-' + ctx.remote.host + '\\nBODYHUB_STATE=preReady\\nMASTER_ID=0\\n',
        stderr: ''
      };
    };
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

    // 登记 3 台测试机
    await j('POST', '/api/fleet/robot', { id: 'R-A', name: 'A', host: '198.51.100.10' });
    await j('POST', '/api/fleet/robot', { id: 'R-B', name: 'B', host: '198.51.100.11' });
    await j('POST', '/api/fleet/robot', { id: 'R-C', name: 'C', host: '198.51.100.12' });

    // 1) robotIds 传空数组、null 或非数组字符串返回 400
    assert.equal((await j('POST', '/api/fleet/selfcheck', { robotIds: [] })).status, 400);
    assert.equal((await j('POST', '/api/fleet/selfcheck', { robotIds: null })).status, 400);
    assert.equal((await j('POST', '/api/fleet/selfcheck', { robotIds: 'R-A' })).status, 400);

    // 2) 批量验机写入 reports/fleet/ 默认保留编号与固定 IP，显式传 false 时脱敏
    const bDefault = await j('POST', '/api/fleet/selfcheck', { robotIds: ['R-A'] });
    assert.equal(bDefault.status, 202);
    let st1 = bDefault.json.batch;
    while (st1.status === 'running') {
      await new Promise((r) => setTimeout(r, 50));
      st1 = (await j('GET', `/api/fleet/batch/${bDefault.json.batchId}`)).json.batch;
    }
    assert.ok(st1.items[0].reportPath, '批量验机应生成实验室单机报告');
    const repDefault = await j('GET', `/api/report?id=${encodeURIComponent(st1.items[0].reportPath)}`);
    assert.equal(repDefault.status, 200);
    assert.ok(repDefault.json.markdown.includes('R-A') && repDefault.json.markdown.includes('198.51.100.10'), '批量验机报告默认保留编号与实验室固定 IP');

    const bRedact = await j('POST', '/api/fleet/selfcheck', { robotIds: ['R-A'], preserveRobotIdentity: false });
    let st2 = bRedact.json.batch;
    while (st2.status === 'running') {
      await new Promise((r) => setTimeout(r, 50));
      st2 = (await j('GET', `/api/fleet/batch/${bRedact.json.batchId}`)).json.batch;
    }
    const repRedact = await j('GET', `/api/report?id=${encodeURIComponent(st2.items[0].reportPath)}`);
    assert.equal(repRedact.status, 200);
    assert.ok(!repRedact.json.markdown.includes('198.51.100.10'), '显式 preserveRobotIdentity=false 时脱敏 IP');

    // 3) 占用 2 个槽位（上限为 2）：A 跑普通任务、B 跑普通任务 -> 跨会话连 A 返回 409；
    //    同时对 [R-A, R-C] 发起批量体检 -> 活动总数不得超过 2，A 被跳过，C 等槽位释放后完成
    const sA = (await j('POST', '/api/sessions', { title: 'sA' })).json.session.id;
    const sB = (await j('POST', '/api/sessions', { title: 'sB' })).json.session.id;
    const sOther = (await j('POST', '/api/sessions', { title: 'sOther' })).json.session.id;
    await j('POST', '/api/connect', { sessionId: sA, host: '198.51.100.10' });
    await j('POST', '/api/connect', { sessionId: sB, host: '198.51.100.11' });

    const runA = await j('POST', '/api/runs', { sessionId: sA, action: 'workflow', mode: 'probe' });
    const runB = await j('POST', '/api/runs', { sessionId: sB, action: 'workflow', mode: 'probe' });
    assert.equal(runA.status, 202);
    assert.equal(runB.status, 202);

    // 跨会话连接忙碌主机 A 以及 bootstrap 忙碌主机 A 均返回 409
    const connBusy = await j('POST', '/api/connect', { sessionId: sOther, host: '198.51.100.10' });
    assert.equal(connBusy.status, 409);
    assert.equal(connBusy.json.code, 'RUN_IN_PROGRESS');
    const bootBusy = await j('POST', '/api/ssh/bootstrap', { host: '198.51.100.10' });
    assert.equal(bootBusy.status, 409);
    assert.equal(bootBusy.json.code, 'RUN_IN_PROGRESS');

    // 批量体检 [R-A, R-C] 期间活动任务总数不得突破上限 2
    const bCap = await j('POST', '/api/fleet/selfcheck', { robotIds: ['R-A', 'R-C'] });
    assert.equal(bCap.status, 202);
    await new Promise((r) => setTimeout(r, 80));
    const statusMid = await j('GET', '/api/status');
    assert.ok(statusMid.json.activeRuns.length <= 2, `并发上限 2 不得被突破，实际=${statusMid.json.activeRuns.length}`);

    // 取消 A/B 释放槽位后，批次顺利收尾：A 为 skipped_busy，C 完成
    await j('POST', `/api/runs/${runA.json.runId}/cancel`);
    await j('POST', `/api/runs/${runB.json.runId}/cancel`);
    let stCap = bCap.json.batch;
    const deadline = Date.now() + 5000;
    while (stCap.status === 'running' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
      stCap = (await j('GET', `/api/fleet/batch/${bCap.json.batchId}`)).json.batch;
    }
    assert.equal(stCap.status, 'completed');
    const itemA = stCap.items.find((x) => x.id === 'R-A');
    const itemC = stCap.items.find((x) => x.id === 'R-C');
    assert.equal(itemA.status, 'skipped_busy');
    assert.notEqual(itemC.status, 'pending');
    assert.notEqual(itemC.status, 'skipped_busy');
  } finally {
    child.kill();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
