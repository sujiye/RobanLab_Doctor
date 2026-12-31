'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');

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

async function startOfflineServer(extraEnv = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-primary-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const proc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
    cwd: REPO,
    env: {
      ...process.env,
      CLIENT_HOST: '127.0.0.1',
      CLIENT_PORT: '0',
      ROBAN_DATA_DIR: dataDir,
      ROBAN_CONNECT_CHECK: '0',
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
  return { proc, urlBase, tmpDir };
}

test('POST /api/connect/primary switches primary without losing aliases, credentials, or peer devices', async () => {
  const srv = await startOfflineServer();
  try {
    const created = await httpJson(srv.urlBase, 'POST', '/api/sessions', { title: '多机切换测试' });
    assert.equal(created.status, 201);
    const sid = created.json.session.id;

    // 1. 连接 R01（password_memory）并追加 R02（key）
    const c1 = await httpJson(srv.urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.11', robotId: 'R01', user: 'lemon', port: 22, password: 'secret', append: false
    });
    assert.equal(c1.status, 200);
    assert.equal(c1.json.session.robot.host, '192.0.2.11');
    assert.equal(c1.json.session.robot.alias, 'robot-1');
    assert.equal(c1.json.session.robot.authMode, 'password_memory');

    const c2 = await httpJson(srv.urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.12', robotId: 'R02', user: 'lemon', port: 22, append: true
    });
    assert.equal(c2.status, 200);
    assert.deepEqual(c2.json.session.robots.map((r) => [r.host, r.alias]), [
      ['192.0.2.11', 'robot-1'],
      ['192.0.2.12', 'robot-2']
    ]);

    // 2. 空选择器返回 400
    const badEmpty = await httpJson(srv.urlBase, 'POST', '/api/connect/primary', { sessionId: sid, robot: '  ' });
    assert.equal(badEmpty.status, 400);
    assert.equal(badEmpty.json.code, 'ROBOT_SELECTOR_REQUIRED');

    // 3. 未知设备返回 409
    const badUnknown = await httpJson(srv.urlBase, 'POST', '/api/connect/primary', { sessionId: sid, robot: 'R99' });
    assert.equal(badUnknown.status, 409);
    assert.equal(badUnknown.json.code, 'ROBOT_NOT_FOUND');

    // 4. 在 R01 上创建一个运动预演计划和一个故障申报草稿
    const reg = await httpJson(srv.urlBase, 'GET', '/api/motion/registry');
    assert.equal(reg.status, 200);
    const firstTestId = (reg.json.cases || reg.json.tests || [])[0].testId;
    const prep1 = await httpJson(srv.urlBase, 'POST', '/api/motion/prepare', {
      sessionId: sid, testId: firstTestId, mode: 'simulate'
    });
    assert.equal(prep1.status, 200);
    const planId1 = prep1.json.motionPlanId;

    const draft1 = await httpJson(srv.urlBase, 'POST', '/api/motion/parse-faults', {
      sessionId: sid, text: '右肩外展卡顿', useLlm: false
    });
    assert.equal(draft1.status, 200);
    const draftId1 = draft1.json.draftId;

    // 5. 一步切换主设备到 R02：别名不变、R01 仍在线且保留 password_memory
    const sw = await httpJson(srv.urlBase, 'POST', '/api/connect/primary', { sessionId: sid, robot: 'R02' });
    assert.equal(sw.status, 200);
    assert.equal(sw.json.changed, true);
    assert.equal(sw.json.session.robot.host, '192.0.2.12');
    assert.equal(sw.json.session.robot.alias, 'robot-2');
    assert.deepEqual(sw.json.session.robots.map((r) => [r.host, r.alias, r.authMode]), [
      ['192.0.2.12', 'robot-2', 'key'],
      ['192.0.2.11', 'robot-1', 'password_memory']
    ]);

    // 重复选择当前主设备 R02 -> changed: false 无副作用
    const swSame = await httpJson(srv.urlBase, 'POST', '/api/connect/primary', { sessionId: sid, robot: 'robot-2' });
    assert.equal(swSame.status, 200);
    assert.equal(swSame.json.changed, false);

    // 6. 旧运动计划已作废（返回 409 ROBOT_CHANGED）
    const execOld = await httpJson(srv.urlBase, 'POST', '/api/motion/execute', {
      sessionId: sid, motionPlanId: planId1, confirm: true, motionApproved: true,
      previewConfirmed: true, operatorPresent: true, workspaceClear: true, supportConfirmed: true,
      stopPlan: '硬件急停'
    });
    assert.equal(execOld.status, 409);
    assert.equal(execOld.json.code, 'ROBOT_CHANGED');

    // 7. 切到 R02 时跨设备访问 R01 的故障草稿被拒，但草稿保留（切回 R01 后仍可用）
    const crossDraft = await httpJson(srv.urlBase, 'GET', `/api/motion/fault-draft?sessionId=${encodeURIComponent(sid)}&draftId=${encodeURIComponent(draftId1)}`);
    assert.equal(crossDraft.status, 409);
    assert.equal(crossDraft.json.code, 'ROBOT_CHANGED');

    const swBack = await httpJson(srv.urlBase, 'POST', '/api/connect/primary', { sessionId: sid, robot: '192.0.2.11' });
    assert.equal(swBack.status, 200);
    assert.equal(swBack.json.session.robot.host, '192.0.2.11');
    const draftStillThere = await httpJson(srv.urlBase, 'GET', `/api/motion/fault-draft?sessionId=${encodeURIComponent(sid)}&draftId=${encodeURIComponent(draftId1)}`);
    assert.equal(draftStillThere.status, 200);
    assert.equal(draftStillThere.json.draftId, draftId1);

    // 8. append + makePrimary 原子加入新设备 R03 并置顶，保留 R01、R02
    const c3 = await httpJson(srv.urlBase, 'POST', '/api/connect', {
      sessionId: sid, host: '192.0.2.13', robotId: 'R03', user: 'lemon', port: 22,
      append: true, makePrimary: true
    });
    assert.equal(c3.status, 200);
    assert.deepEqual(c3.json.session.robots.map((r) => [r.host, r.alias]), [
      ['192.0.2.13', 'robot-3'],
      ['192.0.2.11', 'robot-1'],
      ['192.0.2.12', 'robot-2']
    ]);

    // 9. 断开主设备 R03，下一台 R01 自动递补为主设备
    const disc = await httpJson(srv.urlBase, 'POST', '/api/disconnect', { sessionId: sid, host: '192.0.2.13' });
    assert.equal(disc.status, 200);
    assert.deepEqual(disc.json.session.robots.map((r) => r.host), ['192.0.2.11', '192.0.2.12']);
    assert.equal(disc.json.session.robot.host, '192.0.2.11');
  } finally {
    srv.proc.kill('SIGTERM');
    fs.rmSync(srv.tmpDir, { recursive: true, force: true });
  }
});

test('syncSessionRobots keeps lastPlan strictly bound to primary robot', () => {
  const { syncSessionRobots } = require('../client/server/robots.js');
  const session = {
    robots: [
      { host: '192.0.2.11', alias: 'robot-1' },
      { host: '192.0.2.12', alias: 'robot-2' }
    ],
    lastPlans: new Map([
      ['192.0.2.11', { host: '192.0.2.11', at: 100 }],
      ['192.0.2.12', { host: '192.0.2.12', at: 999 }]
    ])
  };
  syncSessionRobots(session);
  assert.equal(session.lastPlan.host, '192.0.2.11');

  // 切到 192.0.2.13（无计划）时，lastPlan 必须为 null，绝不回退到其他设备的计划
  session.robots.unshift({ host: '192.0.2.13', alias: 'robot-3' });
  syncSessionRobots(session);
  assert.equal(session.lastPlan, null);
});
