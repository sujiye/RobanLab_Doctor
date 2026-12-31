'use strict';
/**
 * 实机前审查问题回归测试（覆盖热力图统计口径、标定/控制读/主动实测/综合验收、
 * 台账唯一性与防清空、跨设备防串台、设备锁互斥、未澄清草稿拦截、运动执行器控制权与承重姿态）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const telemetry = require('../skills/knowledge-telemetry.js');
const knowledgeEngine = require('../skills/knowledge-engine.js');
const calibrationVerify = require('../skills/calibration-verify.js');
const jointPositions = require('../skills/joint-positions.js');
const jointIdentify = require('../skills/joint-identify.js');
const activeProbe = require('../skills/active-probe.js');
const acceptanceReport = require('../skills/acceptance-report.js');
const fleetRegistry = require('../skills/fleet-registry.js');
const codeCommon = require('../skills/code-common.js');
const motionDegrade = require('../skills/motion-degrade.js');
const motionRegistry = require('../skills/motion-registry.js');
const sshRun = require('../skills/ssh-run.js');
const { ACTIONS, TOOLS } = require('../client/model.js');
const robotProfiles = require('../knowledge/robot-profiles.json');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(baseUrl, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          Origin: baseUrl
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) { /* ignore */ }
          resolve({ status: res.statusCode, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/* ----------------------------- 1. 热力图统计口径 ----------------------------- */

test('热力图：按 requestId 区分检索请求与引用次数，排除 miss 占位符并脱敏 Bearer 与中文口语密码', () => {
  const kbDir = makeTmp('roban-hm-fix-');
  try {
    // 1 次 K3 命中检索（返回最多 3 篇引用）+ 1 次 K3 未命中检索
    const hitRes = knowledgeEngine.searchManuals('下巴相机 黑屏', { kbDir, caller: 'chat', limit: 3, recordTelemetry: true });
    assert.ok(hitRes.hits.length >= 2);
    const missRes = knowledgeEngine.searchManuals('zzzz_nonexistent_token_987654321 密码是DemoPass99 Bearer eyJhbGciOiJIUzI1NiJ9.secret', {
      kbDir,
      caller: 'chat',
      limit: 3,
      recordTelemetry: true
    });
    assert.equal(missRes.hits.length, 0);

    const hm = telemetry.buildHeatmap({ kbDir });
    assert.equal(hm.totals.totalCalls, 2, '2 次检索只能记为 2 次调用，不能按引用条数重复计数');
    assert.equal(hm.totals.totalHits, 1);
    assert.equal(hm.totals.hitRate, 50);
    assert.equal(hm.totals.totalCitations, Math.min(3, hitRes.hits.length));
    assert.ok(hm.totals.uniqueTargets >= 1 && hm.totals.uniqueTargets <= 3);
    assert.ok(!hm.topItems.some((it) => /:miss$/i.test(it.id)), 'topItems 不得包含 manuals:miss');
    assert.ok(!hm.recentCitations.some((c) => /:miss$/i.test(c.targetId)), 'recentCitations 不得包含未命中占位符');
    assert.equal(typeof hm.coverage.truncated, 'boolean');

    // 验证脱敏覆盖 Bearer（含短 token、含 IP 前缀及中文标点衔接）与“密码是：xxx / 密码为 xxx”
    const rawLog = fs.readFileSync(telemetry.resolveUsageFile({ kbDir }), 'utf8');
    assert.ok(!rawLog.includes('DemoPass99'), '中文“密码是xxx”必须脱敏');
    assert.ok(!rawLog.includes('eyJhbGciOiJIUzI1NiJ9.secret'), 'Bearer token 必须脱敏');
    assert.ok(rawLog.includes('[REDACTED]') && rawLog.includes('[REDACTED_TOKEN]'));
    assert.equal(telemetry.scrubSecrets('Authorization: Bearer abc'), 'Authorization: Bearer [REDACTED_TOKEN]');
    const ipToken = telemetry.scrubSecrets('Bearer 192.0.2.1abcdef');
    assert.equal(ipToken, 'Bearer [REDACTED_TOKEN]');
    assert.ok(!ipToken.includes('abcdef'));
    const cnCombo = telemetry.scrubSecrets('密码是： demo123');
    assert.ok(!cnCombo.includes('demo123'), `密码是： demo123 未脱敏：${cnCombo}`);
    const cnColonVal = telemetry.scrubSecrets('密码：alpha:demo123');
    assert.equal(cnColonVal, '密码：[REDACTED]', `密码：alpha:demo123 必须完整脱敏：${cnColonVal}`);
    const bearerCn = telemetry.scrubSecrets('Bearer x，密码为 demo123');
    assert.ok(!bearerCn.includes('demo123'), `Bearer x，密码为 demo123 未脱敏：${bearerCn}`);
    const bearerZhQuote = telemetry.scrubSecrets('Bearer “demo123”');
    assert.equal(bearerZhQuote, 'Bearer [REDACTED_TOKEN]', `中文引号 Bearer 未脱敏：${bearerZhQuote}`);

    // 验证 K3 limit=6 完整记录全部 6 条引用，且 K4 缺失 cases 目录时仍记录未命中请求
    const kbDir2 = makeTmp('roban-hm-full-');
    try {
      const k3Six = knowledgeEngine.searchManuals('BodyHub', { kbDir: kbDir2, caller: 'chat', limit: 6, recordTelemetry: true });
      assert.equal(k3Six.hits.length, 6);
      const k4NoDir = knowledgeEngine.searchKbCases('BodyHub', { kbDir: kbDir2, caller: 'chat', recordTelemetry: true });
      assert.equal(k4NoDir.matches.length, 0);
      const hm2 = telemetry.buildHeatmap({ kbDir: kbDir2 });
      assert.equal(hm2.totals.totalCalls, 2);
      assert.equal(hm2.totals.totalHits, 1);
      assert.equal(hm2.totals.totalCitations, 6);
      const k4Sum = hm2.layerSummary.find((l) => l.layer === 'K4');
      assert.equal(k4Sum.calls, 1);
      assert.equal(k4Sum.hits, 0);
    } finally {
      fs.rmSync(kbDir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(kbDir, { recursive: true, force: true });
  }
});

/* ------------------------- 2. 标定/控制读/主动实测/综合验收 ------------------------- */

test('calibration-verify：缺失目标关节 ID 时不将 null 转为 0 误判匹配', async () => {
  const origRun = sshRun.run;
  sshRun.run = async () => ({ code: 0, stdout: 'offset:\n  ID1: 1.5\n', stderr: '' });
  try {
    const out = await calibrationVerify.run({ log() {}, fs }, {
      jointId: 7,
      layer: 'pose',
      expectedOffset: 0,
      tolerance: 0.01
    });
    assert.equal(out.currentOffset, null);
    assert.equal(out.missingJoint, true);
    assert.equal(out.matches, false, '缺失 ID7 时 expected=0 必须返回 matches=false');
  } finally {
    sshRun.run = origRun;
  }
});

test('joint-positions：校验 setStatus=22、22 个有限角与释放状态，兼容 Kinetic/Noetic 与新工作空间', async () => {
  assert.match(jointPositions.REFRESH_SCRIPT, /for distro in kinetic noetic melodic/);
  assert.match(jointPositions.REFRESH_SCRIPT, /robot_ros_application_newest/);

  const origRun = sshRun.run;
  try {
    // 1) 空角度 + 退出 0 仍必须判失败
    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    const emptyRes = await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true });
    assert.equal(emptyRes.status, 'read_failed');
    assert.equal(emptyRes.count, 0);

    // 2) setStatus 未返回 22 或缺失 MID_MASTER 必须判 set_status_failed
    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nANGLES=[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    const missingMidRes = await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true });
    assert.equal(missingMidRes.status, 'set_status_failed');

    // 2b) 多于 22 个角度值、含空元素或缺失右括号的残缺数组必须判 read_failed
    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23]\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    const excessRes = await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true });
    assert.equal(excessRes.status, 'read_failed');
    assert.equal(excessRes.count, 0);

    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=[1,,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    const holeRes = await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true });
    assert.equal(holeRes.status, 'read_failed');

    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    const truncatedRes = await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true });
    assert.equal(truncatedRes.status, 'read_failed');

    // 2c) 负数 stateRes: -22、浮点 stateRes: 22.5、前缀干扰 WARNING: line 22 stateRes: -22 及非法 reset 响应均必须拒绝
    for (const badSet of ['stateRes: -22', 'stateRes: 22.5', 'WARNING: line 22 stateRes: -22']) {
      sshRun.run = async () => ({
        code: 0,
        stdout: `BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=${badSet}\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n`,
        stderr: ''
      });
      assert.equal((await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true })).status, 'set_status_failed', `应拒绝 ${badSet}`);
    }
    for (const badReset of ['stateRes: -21', 'stateRes: 21.5', 'ERROR: timed out']) {
      sshRun.run = async () => ({
        code: 0,
        stdout: `BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=${badReset}\nANGLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n`,
        stderr: ''
      });
      assert.equal((await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true })).status, 'release_failed', `应拒绝 reset=${badReset}`);
    }

    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    assert.equal((await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true })).status, 'read_failed');

    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22] 99\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    assert.equal((await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true })).status, 'read_failed');

    // 3) 完整合法返回（含科学计数法）-> ok
    sshRun.run = async () => ({
      code: 0,
      stdout: 'BEFORE_STATE=preReady\nBEFORE_MASTER=0\nSET_RESULT=stateRes: 22\nMID_MASTER=99\nRESET_RESULT=stateRes: 21\nANGLES=[-1.2e-5,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]\nAFTER_MASTER=0\nAFTER_STATE=preReady\nREFRESH_STATUS=ok\n',
      stderr: ''
    });
    const okRes = await jointPositions.refreshAndRead({ log() {}, fs }, { controlApproved: true });
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.count, 22);
    assert.ok(Math.abs(okRes.values[0] - (-1.2e-5)) < 1e-12);
  } finally {
    sshRun.run = origRun;
  }
});

test('joint-identify：按机器人 host/robotId 隔离标定状态目录，不在路径中暴露明文 IP', async () => {
  const calDir = makeTmp('roban-ji-iso-');
  const origRefresh = jointPositions.refreshAndRead;
  try {
    jointPositions.refreshAndRead = async () => ({
      status: 'ok',
      values: new Array(22).fill(0)
    });
    const ctxA = { log() {}, fs, calibrationDir: calDir, remote: { host: '192.0.2.11', port: 22 } };
    const ctxB = { log() {}, fs, calibrationDir: calDir, remote: { host: '192.0.2.12', port: 22 } };
    const baseA = await jointIdentify.run(ctxA, { phase: 'baseline', controlApproved: true });
    assert.equal(baseA.status, 'baseline_saved');
    assert.ok(!baseA.file.includes('192.0.2.11'), '状态文件路径不得包含明文 IP');
    assert.ok(!jointIdentify.robotScopeKey({}, '192.0.2.1').includes('192.0.2.1'), 'IP 形态 robotId 也不得直接落入路径');

    const diffB = await jointIdentify.run(ctxB, { phase: 'diff', controlApproved: true });
    assert.equal(diffB.status, 'need_baseline', '机器人 B 不得误读机器人 A 的基线文件');
  } finally {
    jointPositions.refreshAndRead = origRefresh;
    fs.rmSync(calDir, { recursive: true, force: true });
  }
});

test('active-probe：SSH 返回 255 且中途中断时标 incomplete，缺失证据的 host/roslog 判 unknown 而非 ok', async () => {
  const origRun = sshRun.run;
  sshRun.run = async () => ({
    code: 255,
    stdout: 'LIVE_HOST=roban-test\nLIVE_TIME=2026-12-29 10:00:00 +0800\n',
    stderr: 'Connection closed by remote host'
  });
  try {
    const out = await activeProbe.run(
      { log() {}, fs, remote: { host: '192.0.2.15', user: 'lemon', port: 22 } },
      { tests: ['host', 'roslog'] }
    );
    assert.equal(out.activeTests.incomplete, true);
    const byId = Object.fromEntries(out.state.checks.map((c) => [c.id, c]));
    assert.equal(byId.live_ssh_incomplete.status, 'fail');
    assert.equal(byId.live_host.status, 'unknown');
    assert.equal(byId.live_roslog.status, 'unknown');

    // 单侧日志 UNAVAILABLE / 非法计数（0oops、-1）且另一侧为 0 -> 仍判 unknown；另一侧 >0 -> 保留 warn
    const partialZero = activeProbe.evaluate(
      { LIVE_ROSLOG_ERROR_COUNT: '0', LIVE_ROSLOG_DEAD_COUNT: 'UNAVAILABLE' },
      ['roslog'],
      {}
    );
    assert.equal(partialZero.checks[0].status, 'unknown');
    const badSuffix = activeProbe.evaluate(
      { LIVE_ROSLOG_ERROR_COUNT: '0oops', LIVE_ROSLOG_DEAD_COUNT: '0' },
      ['roslog'],
      {}
    );
    assert.equal(badSuffix.checks[0].status, 'unknown');
    const negCount = activeProbe.evaluate(
      { LIVE_ROSLOG_ERROR_COUNT: '-1', LIVE_ROSLOG_DEAD_COUNT: '0' },
      ['roslog'],
      {}
    );
    assert.equal(negCount.checks[0].status, 'unknown');
    const partialWarn = activeProbe.evaluate(
      { LIVE_ROSLOG_ERROR_COUNT: '3', LIVE_ROSLOG_DEAD_COUNT: 'UNAVAILABLE' },
      ['roslog'],
      {}
    );
    assert.equal(partialWarn.checks[0].status, 'warn');
  } finally {
    sshRun.run = origRun;
  }
});

test('acceptance-report：静态自检存在关键 unknown 或全 22 轴隔离时禁止判为可用/局部可用', () => {
  const dataRoot = makeTmp('roban-acc-fix-');
  try {
    // 1) 静态自检关键 unknown
    fleetRegistry.upsert(dataRoot, { id: 'R-UNK', host: '192.0.2.21', disabledJointIds: [] });
    fleetRegistry.updateSelfcheck(dataRoot, 'R-UNK', {
      status: 'unknown',
      criticalUnknown: true,
      criticalUnknownIds: ['bodyhub_owner', 'servo_temperature'],
      summary: { ok: 10, warn: 0, fail: 0, unknown: 2 }
    });
    const repUnk = acceptanceReport.generateAcceptanceReport(dataRoot, { robotId: 'R-UNK' });
    assert.equal(repUnk.overallStatus, '验机进行中');
    assert.match(repUnk.recommendation, /关键未知项/);

    // 2) 全 22 轴隔离（0 健康关节）
    fleetRegistry.upsert(dataRoot, {
      id: 'R-ALL-OFF',
      host: '192.0.2.22',
      disabledJointIds: Array.from({ length: 22 }, (_, i) => i + 1)
    });
    fleetRegistry.updateSelfcheck(dataRoot, 'R-ALL-OFF', {
      status: 'ok',
      summary: { ok: 18, warn: 0, fail: 0, unknown: 0 }
    });
    const repOff = acceptanceReport.generateAcceptanceReport(dataRoot, { robotId: 'R-ALL-OFF' });
    assert.equal(repOff.overallStatus, '建议报修换机');
    assert.equal(repOff.motionSummary.healthyCount, 0);
    assert.equal(repOff.motionSummary.verdict, 'abnormal');
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

/* ------------------------- 3. 台账唯一性 & 保留禁用关节 ------------------------- */

test('fleet-registry：强制 IP 唯一，且编辑设备省略 disabledJointIds 时保留原故障关节', () => {
  const dataRoot = makeTmp('roban-fleet-fix-');
  try {
    fleetRegistry.upsert(dataRoot, { id: 'R-01', host: '192.0.2.31', disabledJointIds: [14], notes: '初始' });
    // 同 IP 不同编号 -> 409 DUPLICATE_HOST
    assert.throws(
      () => fleetRegistry.upsert(dataRoot, { id: 'R-02', host: '192.0.2.31', disabledJointIds: [] }),
      (err) => err.statusCode === 409 && err.code === 'DUPLICATE_HOST'
    );
    // 更新备注省略 disabledJointIds -> 必须保留 [14]
    const updated = fleetRegistry.upsert(dataRoot, { id: 'R-01', host: '192.0.2.31', notes: '已更新备注' });
    assert.deepEqual(updated.disabledJointIds, [14]);
    assert.equal(updated.notes, '已更新备注');
    // 显式传 [] 才清空
    const cleared = fleetRegistry.upsert(dataRoot, { id: 'R-01', host: '192.0.2.31', disabledJointIds: [] });
    assert.deepEqual(cleared.disabledJointIds, []);
    // 已存在但被截断为空的台账文件必须报 FLEET_REGISTRY_CORRUPTED，不得静默当空台账覆盖
    fs.writeFileSync(path.join(dataRoot, 'fleet', 'robots.json'), '   \n', 'utf8');
    assert.throws(
      () => fleetRegistry.list(dataRoot),
      (err) => err.code === 'FLEET_REGISTRY_CORRUPTED'
    );
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

/* --------------------- 4. 服务端并发互斥/未澄清拦截/防串台/批量取消 --------------------- */

test('server.js：未澄清草稿拦截 prepare/execute、台账变更作废计划、运动互斥拦截 /api/robot/exec、cancel 返回 409 与批量锁不报 500', async () => {
  const dataRoot = makeTmp('roban-srv-fix-');
  const prevData = process.env.ROBAN_DATA_DIR;
  const prevCheck = process.env.ROBAN_CONNECT_CHECK;
  const prevPort = process.env.CLIENT_PORT;
  process.env.ROBAN_DATA_DIR = dataRoot;
  process.env.ROBAN_CONNECT_CHECK = '0';
  process.env.CLIENT_PORT = '0';

  delete require.cache[require.resolve('../client/server.js')];
  const srvMod = require('../client/server.js');
  const info = await srvMod.startServer();
  const baseUrl = info.url;

  try {
    // 建会话 + 登记机器人 + 连接
    const sRes = await httpJson(baseUrl, 'POST', '/api/sessions', { title: 'pre-hw-test' });
    assert.equal(sRes.status, 201);
    const sessionId = sRes.json.session.id;

    await httpJson(baseUrl, 'POST', '/api/fleet/robot', { id: 'R-10', host: '192.0.2.41', disabledJointIds: [] });
    await httpJson(baseUrl, 'POST', '/api/fleet/robot', { id: 'R-11', host: '192.0.2.42', disabledJointIds: [] });
    const cRes = await httpJson(baseUrl, 'POST', '/api/connect', { sessionId, host: '192.0.2.41', acknowledged: true });
    assert.equal(cRes.status, 200);

    // 1) 未澄清故障草稿阻塞 prepare（即使未经过 confirm-faults）
    const p1 = await httpJson(baseUrl, 'POST', '/api/motion/parse-faults', {
      sessionId, text: '右手抬不起来', useLlm: false
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.json.needsClarification, true);

    const prepBlocked = await httpJson(baseUrl, 'POST', '/api/motion/prepare', {
      sessionId, testId: 'CP-ARMS-FULL'
    });
    assert.equal(prepBlocked.status, 400);
    assert.equal(prepBlocked.json.code, 'CLARIFICATION_REQUIRED');

    // 再建一条明确草稿并单独确认（哪怕带 clarificationResolved=true）-> 只能清 p2，绝不能清掉未解决的 p1
    const p2 = await httpJson(baseUrl, 'POST', '/api/motion/parse-faults', {
      sessionId, text: '左膝盖弯不了', useLlm: false
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.json.needsClarification, false);

    const confP2 = await httpJson(baseUrl, 'POST', '/api/motion/confirm-faults', {
      sessionId, draftId: p2.json.draftId, clarificationResolved: true, confirmedJointIds: [4]
    });
    assert.equal(confP2.status, 200);

    // 再连续创建 20 条明确草稿 -> 未澄清草稿 p1 绝不能被 LRU 淘汰！
    for (let i = 0; i < 20; i += 1) {
      const filler = await httpJson(baseUrl, 'POST', '/api/motion/parse-faults', {
        sessionId, text: '左膝盖弯不了', useLlm: false
      });
      assert.equal(filler.status, 200);
    }

    // 此时 p1 仍未解决，prepare 必须继续拦截！
    const stillBlocked = await httpJson(baseUrl, 'POST', '/api/motion/prepare', {
      sessionId, testId: 'CP-ARMS-FULL'
    });
    assert.equal(stillBlocked.status, 400);
    assert.equal(stillBlocked.json.code, 'CLARIFICATION_REQUIRED');

    // 显式澄清并确认 p1 后 -> prepare 放行
    const confOk = await httpJson(baseUrl, 'POST', '/api/motion/confirm-faults', {
      sessionId,
      draftId: p1.json.draftId,
      clarificationResolved: true,
      confirmedJointIds: [14]
    });
    assert.equal(confOk.status, 200);

    const prepOk = await httpJson(baseUrl, 'POST', '/api/motion/prepare', {
      sessionId, testId: 'CP-HEAD-SWEEP'
    });
    assert.equal(prepOk.status, 200);
    const planId = prepOk.json.motionPlanId;

    // 2) 修改台账故障关节后，旧 motionPlanId 执行时必须被 PLAN_STALE 拦截
    const updFleet = await httpJson(baseUrl, 'POST', '/api/fleet/robot', {
      id: 'R-10', host: '192.0.2.41', disabledJointIds: [14]
    });
    assert.equal(updFleet.status, 200);

    const staleExec = await httpJson(baseUrl, 'POST', '/api/motion/execute', {
      sessionId,
      motionPlanId: planId,
      mode: 'simulate',
      approval: {
        mode: 'simulate',
        previewConfirmed: true,
        workspaceClearConfirmed: true,
        emergencyStopMethod: 'hardware_button'
      }
    });
    assert.equal(staleExec.status, 409);
    assert.equal(staleExec.json.code, 'PLAN_STALE');

    // 3) 空闲时调用 /api/motion/cancel 返回 409 NO_ACTIVE_MOTION
    const cancelIdle = await httpJson(baseUrl, 'POST', '/api/motion/cancel', {
      sessionId,
      motionPlanId: 'idle-plan'
    });
    assert.equal(cancelIdle.status, 409);
    assert.equal(cancelIdle.json.code, 'NO_ACTIVE_MOTION');

    // 4) 运动执行期间，/api/robot/exec 必须被 409 RUN_IN_PROGRESS 拦截，且 /api/motion/cancel 可中止
    const prep2 = await httpJson(baseUrl, 'POST', '/api/motion/prepare', {
      sessionId, testId: 'CP-HEAD-SWEEP', mode: 'remote'
    });
    assert.equal(prep2.status, 200);
    const origSshRun = sshRun.run;
    let releaseMotionSsh;
    let abortedSeen = false;
    sshRun.run = (_ctx, opts) => new Promise((resolve, reject) => {
      if (opts && opts.signal) {
        opts.signal.addEventListener('abort', () => {
          abortedSeen = true;
          reject(Object.assign(new Error('ssh-run 已取消'), { code: 'ABORTED' }));
        }, { once: true });
      }
      releaseMotionSsh = () => resolve({ code: 1, stdout: '', stderr: '' });
    });
    try {
      const execPromise = httpJson(baseUrl, 'POST', '/api/motion/execute', {
        sessionId,
        motionPlanId: prep2.json.motionPlanId,
        mode: 'remote',
        testId: 'CP-HEAD-SWEEP',
        trajectoryHash: prep2.json.trajectoryHash,
        confirm: true,
        motionApproved: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '现场红色急停按钮并立即断电'
      });
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(srvMod.runtimeStatus().busy, true);

      const execWhileMotion = await httpJson(baseUrl, 'POST', '/api/robot/exec', {
        sessionId,
        command: 'hostname',
        confirm: true
      });
      assert.equal(execWhileMotion.status, 409);
      assert.equal(execWhileMotion.json.code, 'RUN_IN_PROGRESS');

      // 物理运动期间，修改/删除台账设备（含带空格的编号）也必须被 409 拦截
      const fleetEditBusy = await httpJson(baseUrl, 'POST', '/api/fleet/robot', {
        id: 'R-10', host: '192.0.2.41', notes: '运动中修改'
      });
      assert.equal(fleetEditBusy.status, 409);
      const fleetDelBusy = await httpJson(baseUrl, 'DELETE', '/api/fleet/robot?id=R-10');
      assert.equal(fleetDelBusy.status, 409);
      const fleetDelTrimBusy = await httpJson(baseUrl, 'DELETE', '/api/fleet/robot?id=%20R-10%20');
      assert.equal(fleetDelTrimBusy.status, 409);

      const cancelActive = await httpJson(baseUrl, 'POST', '/api/motion/cancel', {
        sessionId,
        motionPlanId: prep2.json.motionPlanId
      });
      assert.equal(cancelActive.status, 200);
      assert.equal(cancelActive.json.cancelled, true);

      const execDone = await execPromise;
      assert.equal(execDone.status, 200);
      assert.equal(abortedSeen, true);
      assert.ok(execDone.json.result.errors.includes('CANCELLED'));
    } finally {
      sshRun.run = origSshRun;
      if (releaseMotionSsh) releaseMotionSsh();
    }

    // 4b) 远端回滚必须命中归属当前机器人的备份记录，未登记路径直接拒绝
    const unownedRollback = await httpJson(baseUrl, 'POST', '/api/code/rollback', {
      sessionId,
      mode: 'remote',
      targetPath: '/tmp/roban_lab/a.py',
      backupPath: '/tmp/roban_lab/.roban-doctor-backups/a.py.bak',
      confirm: true
    });
    assert.equal(unownedRollback.status, 404);
    assert.equal(unownedRollback.json.code, 'BACKUP_NOT_FOUND');

    // 5) 批量体检占用锁调 cancel/events 不得报 500
    const batchRes = await httpJson(baseUrl, 'POST', '/api/fleet/selfcheck', { robotIds: ['R-11'] });
    assert.equal(batchRes.status, 202);
    const statusRes = await httpJson(baseUrl, 'GET', '/api/status');
    const fleetRun = (statusRes.json.activeRuns || []).find((r) => String(r.id).startsWith('fleet-'));
    if (fleetRun) {
      const cancelFleet = await httpJson(baseUrl, 'POST', `/api/runs/${fleetRun.id}/cancel`, {});
      assert.ok([404, 409].includes(cancelFleet.status), `批量锁取消不应返回 500，实际 ${cancelFleet.status}`);
      const evFleet = await httpJson(baseUrl, 'GET', `/api/runs/${fleetRun.id}/events`);
      assert.ok([404, 409].includes(evFleet.status), `批量锁 SSE 不应返回 500，实际 ${evFleet.status}`);
    }
  } finally {
    await srvMod.stopServer();
    if (prevData === undefined) delete process.env.ROBAN_DATA_DIR;
    else process.env.ROBAN_DATA_DIR = prevData;
    if (prevCheck === undefined) delete process.env.ROBAN_CONNECT_CHECK;
    else process.env.ROBAN_CONNECT_CHECK = prevCheck;
    if (prevPort === undefined) delete process.env.CLIENT_PORT;
    else process.env.CLIENT_PORT = prevPort;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

/* ---------------- 5. motion_executor.py 模拟 ROS 承重姿态 & 控制权状态机 ---------------- */

function runMockedRosExecutor(plan, stubCode) {
  const dir = makeTmp('roban-ros-stub-');
  try {
    fs.mkdirSync(path.join(dir, 'bodyhub'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'sensor_msgs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'std_msgs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'bodyhub', '__init__.py'), '', 'utf8');
    fs.writeFileSync(path.join(dir, 'bodyhub', 'srv.py'), 'class SrvTLSstring: pass\nclass SrvString: pass\nclass SrvServoAllRead: pass\nclass SrvState: pass\nclass SrvPresentTemperature: pass\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'bodyhub', 'msg.py'), 'class ServoPositionAngle: pass\nclass JointControlPoint:\n  def __init__(self, positions=None, mainControlID=98): self.positions=positions\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'sensor_msgs', '__init__.py'), '', 'utf8');
    fs.writeFileSync(path.join(dir, 'sensor_msgs', 'msg.py'), 'class JointState:\n  def __init__(self, name=None, position=None): self.name=name; self.position=position\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'std_msgs', '__init__.py'), '', 'utf8');
    fs.writeFileSync(path.join(dir, 'std_msgs', 'msg.py'), 'class Float64MultiArray: pass\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'rospy.py'), stubCode, 'utf8');

    const py = process.platform === 'win32' ? 'python' : 'python3';
    const res = spawnSync(py, [path.join(REPO_ROOT, 'tools', 'motion_executor.py'), '--ros'], {
      input: JSON.stringify(plan),
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: dir },
      timeout: 15000,
      windowsHide: true
    });
    const logPath = path.join(dir, 'calls.json');
    const calls = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
    const output = res.stdout.trim() ? JSON.parse(res.stdout) : null;
    return { status: res.status, output, calls, stderr: res.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('motion_executor.py：站立合并闭链 J1 承重轴偏转 29° 被 SUPPORT_POSE 拦截，不申请控制权', () => {
  const prep = motionRegistry.prepare('CP-LEGS-STAND-FULL', { scale: 0.5, speedDegPerSec: 12 });
  const plan = { ...prep.plan, executionId: 'test-support-pose' };
  const stub = `
import json, os
CALLS = []
INIT = [29.0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
        0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
        0, -70, -15, 0, 70, 15, 0, 0, 0, 0]
def _save():
  with open(os.path.join(os.path.dirname(__file__), 'calls.json'), 'w') as f: json.dump(CALLS, f)
def init_node(*a, **k): pass
def on_shutdown(fn): pass
def is_shutdown(): return False
def wait_for_service(*a, **k): pass
class _R:
  def __init__(self, **k): self.__dict__.update(k)
class Publisher:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
  def publish(self, m): CALLS.append('publish'); _save()
class Subscriber:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
def ServiceProxy(name, typ):
  def fn(*a):
    CALLS.append([name, list(a)])
    _save()
    if name.endswith('GetMasterID'): return _R(data=0)
    if name.endswith('GetStatus'): return _R(data='preReady', jointQueueSize=0, poseQueueSize=0)
    if name.endswith('PresentTemperature'): return _R(presentTemperature=[35]*22)
    if name.endswith('GetJointAngle'): return _R(getData=list(INIT))
    return _R(stateRes=22)
  return fn
`;
  const r = runMockedRosExecutor(plan, stub);
  assert.ok(r.output, `未输出 JSON，stderr=${r.stderr}`);
  assert.ok(r.output.errors.includes('SUPPORT_POSE'), `应触发 SUPPORT_POSE，实际 errors=${r.output.errors}`);
  assert.ok(!r.calls.some((c) => Array.isArray(c) && String(c[0]).endsWith('StateJump')), '承重姿态失败时不得调用 StateJump');
});

test('motion_executor.py：抢权失败及播放中丢权时立即停发且绝不向其他控制器发 stop/reset', () => {
  const prep = motionRegistry.prepare('SJ-21', { amplitudeDeg: 5, speedDegPerSec: 15 });
  const plan = { ...prep.plan, executionId: 'test-ownership' };

  // 场景 A：setStatus 时被 master=7 抢占
  const stubRace = `
import json, os
CALLS = []
INIT = [0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
        0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
        0, -70, -15, 0, 70, 15, 0, 0, 0, 0]
MASTER = [0]
def _save():
  with open(os.path.join(os.path.dirname(__file__), 'calls.json'), 'w') as f: json.dump(CALLS, f)
def init_node(*a, **k): pass
def on_shutdown(fn): pass
def is_shutdown(): return False
def wait_for_service(*a, **k): pass
class _R:
  def __init__(self, **k): self.__dict__.update(k)
class Publisher:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
  def publish(self, m): CALLS.append('publish'); _save()
class Subscriber:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
def ServiceProxy(name, typ):
  def fn(*a):
    CALLS.append([name, list(a)])
    _save()
    if name.endswith('GetMasterID'): return _R(data=MASTER[0])
    if name.endswith('GetStatus'): return _R(data='preReady', jointQueueSize=0, poseQueueSize=0)
    if name.endswith('GetHeadQueueSize'): return _R(poseQueueSize=0)
    if name.endswith('PresentTemperature'): return _R(presentTemperature=[35]*22)
    if name.endswith('GetJointAngle'): return _R(getData=list(INIT))
    if name.endswith('StateJump') and len(a) >= 2 and a[1] == 'setStatus':
      MASTER[0] = 7
      return _R(stateRes=24)
    return _R(stateRes=21)
  return fn
`;
  const resA = runMockedRosExecutor(plan, stubRace);
  assert.ok(resA.output.errors.includes('ACQUIRE_FAILED'));
  const resetsA = resA.calls.filter((c) => Array.isArray(c) && String(c[0]).endsWith('StateJump') && (c[1][1] === 'stop' || c[1][1] === 'reset'));
  assert.equal(resetsA.length, 0, '抢权失败归属 master=7 时不得发送 stop/reset');

  // 场景 B：拿权发了 1 帧后 masterID 变为 7
  const stubLost = `
import json, os
CALLS = []
INIT = [0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
        0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
        0, -70, -15, 0, 70, 15, 0, 0, 0, 0]
MASTER = [0]
PUBS = [0]
SUB_CB = [None]
def _save():
  with open(os.path.join(os.path.dirname(__file__), 'calls.json'), 'w') as f: json.dump(CALLS, f)
def init_node(*a, **k): pass
def on_shutdown(fn): pass
def is_shutdown(): return False
def wait_for_service(*a, **k): pass
class _R:
  def __init__(self, **k): self.__dict__.update(k)
class Publisher:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
  def publish(self, m):
    PUBS[0] += 1
    CALLS.append('publish')
    if SUB_CB[0]: SUB_CB[0](_R(angle=list(INIT)))
    if PUBS[0] == 1: MASTER[0] = 7
    _save()
class Subscriber:
  def __init__(self, topic, typ, cb, **k):
    if 'ServoPositions' in topic: SUB_CB[0] = cb
  def get_num_connections(self): return 1
def ServiceProxy(name, typ):
  def fn(*a):
    CALLS.append([name, list(a)])
    _save()
    if name.endswith('GetMasterID'): return _R(data=MASTER[0])
    if name.endswith('GetStatus'): return _R(data='preReady' if MASTER[0] == 0 else 'running', jointQueueSize=0, poseQueueSize=0)
    if name.endswith('GetHeadQueueSize'): return _R(poseQueueSize=0)
    if name.endswith('PresentTemperature'): return _R(presentTemperature=[35]*22)
    if name.endswith('GetJointAngle'): return _R(getData=list(INIT))
    if name.endswith('StateJump') and len(a) >= 2 and a[1] == 'setStatus':
      MASTER[0] = 98
      return _R(stateRes=22)
    return _R(stateRes=21)
  return fn
`;
  const resB = runMockedRosExecutor(plan, stubLost);
  assert.ok(resB.output.errors.includes('CONTROL_LOST'));
  const pubCount = resB.calls.filter((c) => c === 'publish').length;
  assert.equal(pubCount, 1, `第 1 帧后丢权必须立刻拦截第 2 帧，实际发布 ${pubCount} 帧`);
  const resetsB = resB.calls.filter((c) => Array.isArray(c) && String(c[0]).endsWith('StateJump') && (c[1][1] === 'stop' || c[1][1] === 'reset'));
  assert.equal(resetsB.length, 0, '丢权后不得向新控制器 master=7 发 stop/reset');

  // 场景 C：在发布前的 master() RPC 期间触发取消信号，返回后不得发布任何帧
  const stubCancelInMaster = `
import json, os, signal
CALLS = []
INIT = [0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
        0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
        0, -70, -15, 0, 70, 15, 0, 0, 0, 0]
MASTER = [0]
HELD = [False]
AFTER_SET_MASTER = [0]
def _save():
  with open(os.path.join(os.path.dirname(__file__), 'calls.json'), 'w') as f: json.dump(CALLS, f)
def init_node(*a, **k): pass
def on_shutdown(fn): pass
def is_shutdown(): return False
def wait_for_service(*a, **k): pass
class _R:
  def __init__(self, **k): self.__dict__.update(k)
class Publisher:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
  def publish(self, m): CALLS.append('publish'); _save()
class Subscriber:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
def ServiceProxy(name, typ):
  def fn(*a):
    CALLS.append([name, list(a)])
    _save()
    if name.endswith('GetMasterID'):
      if HELD[0]:
        AFTER_SET_MASTER[0] += 1
        if AFTER_SET_MASTER[0] == 2:
          handler = signal.getsignal(signal.SIGINT)
          if callable(handler): handler(signal.SIGINT, None)
      return _R(data=MASTER[0])
    if name.endswith('GetStatus'): return _R(data='preReady' if MASTER[0] == 0 else 'running', jointQueueSize=0, poseQueueSize=0)
    if name.endswith('GetHeadQueueSize'): return _R(poseQueueSize=0)
    if name.endswith('PresentTemperature'): return _R(presentTemperature=[35]*22)
    if name.endswith('GetJointAngle'): return _R(getData=list(INIT))
    if name.endswith('StateJump') and len(a) >= 2 and a[1] == 'setStatus':
      MASTER[0] = 98
      HELD[0] = True
      return _R(stateRes=22)
    if name.endswith('StateJump') and len(a) >= 2 and a[1] == 'reset':
      MASTER[0] = 0
      HELD[0] = False
      return _R(stateRes=21)
    return _R(stateRes=21)
  return fn
`;
  const resC = runMockedRosExecutor(plan, stubCancelInMaster);
  assert.ok(resC.output && resC.output.errors.includes('CANCELLED'), `应报告 CANCELLED，实际 ${resC.output && resC.output.errors}`);
  assert.equal(resC.calls.filter((c) => c === 'publish').length, 0, 'master() 期间收到取消信号后不得发布任何帧');
});

/* ---------------- 6. UTF-8 跨块 / ROS 类型一致 / 接口小缺口 ---------------- */

test('ssh-run：跨块拆分中文 UTF-8 字符不产生乱码', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const cp = require('node:child_process');
  const origSpawn = cp.spawn;
  cp.spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      const b = Buffer.from('机器人中文输出正常', 'utf8');
      child.stdout.write(b.subarray(0, 4));
      setTimeout(() => {
        child.stdout.end(b.subarray(4));
        child.stderr.end();
        child.emit('close', 0);
      }, 20);
    });
    return child;
  };
  const sshKey = require.resolve('../skills/ssh-run.js');
  const prevSshMod = require.cache[sshKey];
  delete require.cache[sshKey];
  const freshSsh = require('../skills/ssh-run.js');
  try {
    const out = await freshSsh.run({ fs, remote: { host: '192.0.2.99' } }, { command: 'echo ok' });
    assert.equal(out.code, 0);
    assert.equal(out.stdout, '机器人中文输出正常');
    assert.ok(!out.stdout.includes('\uFFFD'));
  } finally {
    cp.spawn = origSpawn;
    if (prevSshMod) require.cache[sshKey] = prevSshMod;
    else delete require.cache[sshKey];
  }
});

test('ROS 服务类型与接口小缺口：code-common 与 robot-profiles 一致，409 推荐含 title，model 含 motion_test 与 fleet', () => {
  const catalog = codeCommon.loadRosCatalog();
  const profileIfaces = new Map((robotProfiles.interfaces || []).map((x) => [x.name, x.type]));
  for (const name of ['/MediumSize/BodyHub/GetMasterID', '/MediumSize/BodyHub/GetJointAngle', '/MediumSize/BodyHub/ScanServo']) {
    const catEntry = catalog.services.get(name);
    assert.ok(catEntry, `catalog 缺少 ${name}`);
    assert.equal(catEntry.type, profileIfaces.get(name), `${name} 类型应与 robot-profiles.json 一致`);
  }

  const alt = motionDegrade.recommendAlternatives({ testId: 'CP-ARMS-FULL', disabledJointIds: [14], supportMode: 'standing' });
  assert.ok(alt.recommendedAlternatives.length >= 1);
  for (const item of alt.recommendedAlternatives) {
    assert.ok(typeof item.title === 'string' && item.title.trim().length > 0, `推荐项 ${item.testId} 必须带中文 title`);
  }

  assert.ok(ACTIONS.motion_test && ACTIONS.motion_test.label);
  const listReportsTool = TOOLS.find((t) => t.name === 'list_reports');
  assert.ok(listReportsTool.input_schema.properties.kind.enum.includes('fleet'));
});

/* ---------------- 7. 远端真实停机（PID 实杀 + StateJump stop/reset）与停后限速安全复位 ---------------- */

test('motion-run：远端取消真实触发 PID 停机脚本与 StateJump stop/reset 且不自动回零', async () => {
  const motionRun = require('../skills/motion-run.js');
  const motionWorkflow = require('../workflow/motion-test-workflow.js');
  const prep = motionWorkflow.prepare({ remote: { host: '192.0.2.88', user: 'lemon' } }, {
    testId: 'CP-HEAD-SWEEP',
    mode: 'remote'
  });
  const execScript = motionRun.remoteScript({ ...prep.plan, executionId: 'exec-pid-check-1' });
  assert.match(execScript, /\/tmp\/roban_motion_exec-pid-check-1\.pid/);
  assert.match(execScript, /<<'ROBAN_EXECUTOR'/);

  const stopScript = motionRun.remoteStopScript('exec-pid-check-1');
  assert.match(stopScript, /\/tmp\/roban_motion_exec-pid-check-1\.pid/);
  assert.match(stopScript, /\/tmp\/roban_motion_cancel_exec-pid-check-1/);
  assert.match(stopScript, /--execution-id/);
  assert.match(stopScript, /verify_exec_pid/);
  assert.match(stopScript, /kill -TERM/);
  assert.match(stopScript, /MASTER_BEFORE_STOP/);
  assert.match(stopScript, /MASTER_BEFORE_RESET/);
  assert.match(stopScript, /StateJump 98 stop/);
  assert.match(stopScript, /StateJump 98 reset/);
  assert.doesNotMatch(stopScript, /jointControl|HeadPosition|MotoPosition/);

  // P0-1：已中止的 AbortSignal 在启动主 SSH 前直接拦截，不发起任何远端连接
  const preAborted = new AbortController();
  preAborted.abort();
  let preAbortSshCalls = 0;
  const preAbortedOut = await motionRun.run(
    {
      remote: { host: '192.0.2.88', user: 'lemon' },
      sshRun: { run: async () => { preAbortSshCalls += 1; return { code: 0, stdout: '{}', stderr: '' }; } },
      signal: preAborted.signal
    },
    {
      prepared: prep,
      approval: {
        mode: 'remote',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '硬件急停或点击停止运动',
        trajectoryHash: prep.trajectoryHash,
        testId: prep.testCase.testId
      },
      executionId: 'exec-pre-aborted-1'
    }
  );
  assert.equal(preAbortSshCalls, 0, '已中止请求不得启动主 SSH');
  assert.equal(preAbortedOut.cancelled, true);
  assert.equal(preAbortedOut.stoppedSafely, true);

  // P1-3：主 SSH 非零退出（137）早于旁路停机完成时，必须等待旁路完成再返回释放运动锁并合并结果
  const ac137 = new AbortController();
  let sideDone = false;
  const raceSsh = {
    run: (_ctx, opts) => {
      if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
        return new Promise((resolve) => {
          setTimeout(() => {
            sideDone = true;
            resolve({
              code: 0,
              stderr: '',
              stdout: 'ROBAN_STOP_JSON=' + JSON.stringify({
                pidFound: true, pidSignaled: true, pidExited: true,
                status: 'preReady', masterId: 0, jointQueueSize: 0, poseQueueSize: 0
              }) + '\n'
            });
          }, 120);
        });
      }
      return new Promise((resolve) => {
        setTimeout(() => resolve({ code: 137, stdout: '', stderr: '' }), 60);
      });
    }
  };
  setTimeout(() => ac137.abort(), 20);
  const out137 = await motionRun.run(
    { remote: { host: '192.0.2.88', user: 'lemon' }, sshRun: raceSsh, signal: ac137.signal },
    {
      prepared: prep,
      approval: {
        mode: 'remote',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '硬件急停或点击停止运动',
        trajectoryHash: prep.trajectoryHash,
        testId: prep.testCase.testId
      },
      executionId: 'exec-exit-137-1'
    }
  );
  assert.equal(sideDone, true, '主 SSH 提前返回 137 时必须等旁路停机完成后才返回释放锁');
  assert.equal(out137.cancelled, true);
  assert.equal(out137.cancelState, 'control_released');
  assert.equal(out137.controlReleased, true);

  const ac = new AbortController();
  const sshInputs = [];
  const fakeSsh = {
    run: (_ctx, opts) => {
      sshInputs.push(opts.input || '');
      if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
        return Promise.resolve({
          code: 0,
          stderr: '',
          stdout: 'ROBAN_STOP_JSON=' + JSON.stringify({
            pidFound: true,
            pidSignaled: true,
            pidExited: true,
            status: 'preReady',
            masterId: 0,
            jointQueueSize: 0,
            poseQueueSize: 0
          }) + '\n'
        });
      }
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('ssh-run 已取消'), { code: 'ABORTED' }));
        }, { once: true });
      });
    }
  };
  setTimeout(() => ac.abort(), 50);
  const out = await motionRun.run(
    { remote: { host: '192.0.2.88', user: 'lemon' }, sshRun: fakeSsh, remoteStopGraceMs: 20, signal: ac.signal },
    {
      prepared: prep,
      approval: {
        mode: 'remote',
        confirm: true,
        motionApproved: true,
        previewConfirmed: true,
        commissioningApproved: true,
        operatorPresent: true,
        workspaceClear: true,
        supportConfirmed: true,
        stopPlan: '硬件急停或点击停止运动',
        trajectoryHash: prep.trajectoryHash,
        testId: prep.testCase.testId
      },
      executionId: 'exec-true-stop-1'
    }
  );
  assert.equal(sshInputs.length, 2, '取消远端运动必须发起独立的远端停机 SSH 请求');
  assert.ok(sshInputs[1].includes('roban_motion_exec-true-stop-1.pid'));
  assert.equal(out.cancelled, true);
  assert.equal(out.cancelState, 'control_released');
  assert.equal(out.controlReleased, true);
  assert.equal(out.stoppedSafely, true);
  assert.equal(out.postState.masterId, 0);
  assert.equal(out.postState.status, 'preReady');
});

test('motion_executor.py --ros-reset：控制读刷新、限速插值、隔离轴不动、上肢分级避碰、闭链保形与中途 SIGTERM 原地停稳', () => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const runResetStub = (plan, stubCode) => {
    const dir = makeTmp('roban-reset-stub-');
    try {
      fs.mkdirSync(path.join(dir, 'bodyhub'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'sensor_msgs'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'std_msgs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'bodyhub', '__init__.py'), '', 'utf8');
      fs.writeFileSync(path.join(dir, 'bodyhub', 'srv.py'), 'class SrvTLSstring: pass\nclass SrvString: pass\nclass SrvServoAllRead: pass\nclass SrvState: pass\nclass SrvPresentTemperature: pass\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'bodyhub', 'msg.py'), 'class ServoPositionAngle: pass\nclass JointControlPoint:\n  def __init__(self, positions=None, mainControlID=98): self.positions=positions\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'sensor_msgs', '__init__.py'), '', 'utf8');
      fs.writeFileSync(path.join(dir, 'sensor_msgs', 'msg.py'), 'class JointState:\n  def __init__(self, name=None, position=None): self.name=name; self.position=position\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'std_msgs', '__init__.py'), '', 'utf8');
      fs.writeFileSync(path.join(dir, 'std_msgs', 'msg.py'), 'class Float64MultiArray: pass\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'rospy.py'), stubCode, 'utf8');
      const res = spawnSync(py, [path.join(REPO_ROOT, 'tools', 'motion_executor.py'), '--ros-reset'], {
        input: JSON.stringify(plan),
        encoding: 'utf8',
        env: { ...process.env, PYTHONPATH: dir },
        timeout: 20000,
        windowsHide: true
      });
      const logPath = path.join(dir, 'calls.json');
      const calls = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
      const output = res.stdout.trim() ? JSON.parse(res.stdout) : null;
      return { status: res.status, output, calls, stderr: res.stderr };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  // 场景 1：混合偏离（右臂前举+外展+隔离 J15、头部偏转、双腿闭链深蹲）
  const startAngles = [
    0, -1.81067, 24.2848, -44.5006, -20.2158, -1.81067,
    0, 1.81067, -24.2848, 44.5006, 20.2158, 1.81067,
    -15, -55, -35, 0, 70, 15, 0, 0, 12, 0
  ];
  const makeStub = ({ initMaster = 0, cancelAtFrame = -1, angles = startAngles }) => `
import json, os, signal
CALLS = []
ANGLES = ${JSON.stringify(angles)}
MASTER = [${initMaster}]
SUB_CB = [None]
PUB_N = [0]
def _save():
  with open(os.path.join(os.path.dirname(__file__), 'calls.json'), 'w') as f: json.dump(CALLS, f)
def init_node(*a, **k): pass
def on_shutdown(fn): pass
def is_shutdown(): return False
def wait_for_service(*a, **k): pass
class _R:
  def __init__(self, **k): self.__dict__.update(k)
class Publisher:
  def __init__(self, *a, **k): pass
  def get_num_connections(self): return 1
  def publish(self, m):
    PUB_N[0] += 1
    names = list(m.name[:-1])
    pos = list(m.position)
    CALLS.append(['publish', names, pos])
    for n_s, v in zip(names, pos):
      ANGLES[int(n_s) - 1] = float(v)
    if SUB_CB[0]: SUB_CB[0](_R(angle=list(ANGLES)))
    _save()
    if ${cancelAtFrame} > 0 and PUB_N[0] == ${cancelAtFrame}:
      h = signal.getsignal(signal.SIGTERM)
      if callable(h): h(signal.SIGTERM, None)
class Subscriber:
  def __init__(self, topic, typ, cb, **k):
    if topic.endswith('ServoPositions'): SUB_CB[0] = cb
  def get_num_connections(self): return 1
def ServiceProxy(name, typ):
  def fn(*a):
    CALLS.append([name, list(a)])
    _save()
    if name.endswith('GetMasterID'): return _R(data=MASTER[0])
    if name.endswith('GetStatus'): return _R(data='preReady' if MASTER[0] == 0 else 'running', jointQueueSize=0, poseQueueSize=0)
    if name.endswith('GetHeadQueueSize'): return _R(poseQueueSize=0)
    if name.endswith('PresentTemperature'): return _R(presentTemperature=[34]*22)
    if name.endswith('GetJointAngle'): return _R(getData=list(ANGLES))
    if name.endswith('StateJump') and len(a) >= 2:
      if a[1] == 'setStatus':
        MASTER[0] = 98
        return _R(stateRes=22)
      if a[1] == 'reset':
        MASTER[0] = 0
        return _R(stateRes=21)
      return _R(stateRes=23)
    return _R(stateRes=21)
  return fn
`;

  const r1 = runResetStub(
    { executionId: 'rst-mixed', disabledJointIds: [15], timeoutSec: 40 },
    makeStub({})
  );
  assert.equal(r1.status, 0, r1.stderr);
  assert.ok(r1.output && r1.output.stoppedSafely === true, JSON.stringify(r1.output));
  assert.deepEqual(r1.output.errors, []);
  assert.equal(r1.output.postState.masterId, 0);
  assert.equal(r1.output.postState.status, 'preReady');
  assert.ok(!r1.output.movedJointIds.includes(15), '已隔离的 J15 不得被复位指令驱动');
  assert.equal(r1.output.resetStages.length, 2, '右臂前举且外展时应先回前举再收回外展');
  const pubs1 = r1.calls.filter((c) => Array.isArray(c) && c[0] === 'publish');
  assert.ok(pubs1.length > 20);
  // 验证发布帧：不含 J15、闭链约束 q3+q4-q5==0、第一阶段 J14 保持 -55°，且各轴瞬时速度 <= 标准速度的 0.75 倍
  const stdPeakByJoint = [18, 18, 25, 30, 25, 18, 18, 18, 25, 30, 25, 18, 30, 25, 25, 30, 25, 25, 20, 20, 25, 25];
  const s1EndIdx = Math.floor(r1.output.resetStages[0].reachSec / 0.02);
  let maxObservedSpeed = 0;
  for (let idx = 0; idx < pubs1.length; idx++) {
    const [, names, pos] = pubs1[idx];
    assert.ok(!names.includes('15'));
    const q = Object.fromEntries(names.map((n, i) => [n, pos[i]]));
    assert.ok(Math.abs(q['3'] + q['4'] - q['5']) < 1e-4, `帧 ${idx} 违反左腿闭链`);
    assert.ok(Math.abs(q['3'] + q['9']) < 1e-4, `帧 ${idx} 违反左右镜像`);
    if (idx <= s1EndIdx) {
      assert.ok(Math.abs(q['14'] - (-55)) < 1e-4, `第一阶段 J14 应保持外展净空 -55°，实际 ${q['14']}`);
    }
    if (idx > 0) {
      const [, prevNames, prevPos] = pubs1[idx - 1];
      const pq = Object.fromEntries(prevNames.map((n, i) => [n, prevPos[i]]));
      for (const n of names) {
        const jid = Number(n);
        const stepSpeed = Math.abs(q[n] - pq[n]) / 0.02;
        if (stepSpeed > maxObservedSpeed) maxObservedSpeed = stepSpeed;
        const cap = 0.75 * stdPeakByJoint[jid - 1];
        assert.ok(stepSpeed <= cap + 0.6, `J${jid} 复位速度 ${stepSpeed.toFixed(2)}°/s 超过 0.75x 标准速度 ${cap}°/s`);
      }
    }
  }
  assert.ok(maxObservedSpeed > 12.0, `默认 0.75x 标准速度应明显快于旧 10°/s 限速，实际峰值 ${maxObservedSpeed.toFixed(2)}°/s`);
  assert.ok(r1.output.postState.maxInitOffsetDeg <= 0.1);

  // 场景 2：已在初姿时不发送任何运动帧
  const initPose = [
    0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
    0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
    0, -70, -15, 0, 70, 15, 0, 0, 0, 0
  ];
  const r2 = runResetStub(
    { executionId: 'rst-init', disabledJointIds: [], maxSpeedDegPerSec: 10 },
    makeStub({ angles: initPose })
  );
  assert.equal(r2.output.alreadyAtInit, true);
  assert.equal(r2.output.stoppedSafely, true);
  assert.equal(r2.calls.filter((c) => c[0] === 'publish').length, 0);

  // 场景 3：其他主控 7 占用时直接拒绝 BUSY
  const r3 = runResetStub(
    { executionId: 'rst-busy', disabledJointIds: [], maxSpeedDegPerSec: 10 },
    makeStub({ initMaster: 7 })
  );
  assert.ok(r3.output.errors.includes('BUSY'));
  assert.equal(r3.calls.filter((c) => Array.isArray(c) && String(c[0]).endsWith('StateJump')).length, 0);

  // 场景 4：复位中途收到 SIGTERM 立即原地停稳，绝不跳回 INIT
  const r4 = runResetStub(
    { executionId: 'rst-cancel', disabledJointIds: [15], maxSpeedDegPerSec: 12 },
    makeStub({ cancelAtFrame: 5 })
  );
  assert.ok(r4.output.errors.includes('CANCELLED'));
  assert.equal(r4.output.stoppedSafely, true);
  assert.equal(r4.output.postState.masterId, 0);
  assert.equal(r4.calls.filter((c) => c[0] === 'publish').length, 5, '收到 SIGTERM 后应立即停止发帧');
  assert.ok(r4.output.postState.maxInitOffsetDeg > 5.0, '急停应原地停稳而非跳回初姿');

  // 场景 5：存在故障/下垂的已隔离关节（如 J14 损坏下垂至 -95°），复位跳过隔离轴、不被全身净空门槛误拦，健康关节直接限速平滑归位
  const j14BrokenAngles = [...initPose];
  j14BrokenAngles[13] = -95;  // J14 损坏下垂（会触发普通用例的全身避碰门槛）
  j14BrokenAngles[15] = 28;   // 健康左肩前举偏离
  j14BrokenAngles[20] = 18;   // 健康头部偏离
  const r5 = runResetStub(
    { executionId: 'rst-j14-broken', disabledJointIds: [14], maxSpeedDegPerSec: 12 },
    makeStub({ angles: j14BrokenAngles })
  );
  assert.equal(r5.status, 0, r5.stderr);
  assert.deepEqual(r5.output.errors, [], `J14 隔离损坏时复位健康关节不得被净空/限位误拦，实际 ${r5.output.errors}`);
  assert.equal(r5.output.stoppedSafely, true);
  assert.ok(!r5.output.movedJointIds.includes(14), '已隔离的 J14 不得下发指令');
  assert.deepEqual(r5.output.movedJointIds, [16, 21]);
  assert.ok(r5.output.postState.maxInitOffsetDeg <= 0.1);

  // 场景 6：明显损坏编码器垃圾值（超出 ±180°）仍被拦截，避免发飞
  const oobAngles = [...initPose];
  oobAngles[12] = -210;
  const r6 = runResetStub(
    { executionId: 'rst-oob', disabledJointIds: [], maxSpeedDegPerSec: 10 },
    makeStub({ angles: oobAngles })
  );
  assert.ok(r6.output.errors.includes('RESET_START_OUT_OF_RANGE'), `超出 ±180° 异常读数应被拦截，实际 ${r6.output.errors}`);
  assert.equal(r6.calls.filter((c) => c[0] === 'publish').length, 0);

  // 场景 7：带轻微回差/偏置的中途停止后复位，平滑归位并释放控制权，正常完成并如实记录残余偏差
  const driftedAngles = [...initPose];
  driftedAngles[20] = 15;
  const r7 = runResetStub(
    { executionId: 'rst-direct-home', disabledJointIds: [14], maxSpeedDegPerSec: 12 },
    makeStub({ angles: driftedAngles })
  );
  assert.equal(r7.output.stoppedSafely, true);
  assert.deepEqual(r7.output.errors, []);
  assert.equal(r7.output.postState.masterId, 0);

  // 场景 8（P0-1）：远端取消标记文件已存在时，执行器启动即取消且零 StateJump
  const cancelDir = makeTmp('roban-cancel-marker-');
  const cancelMarker = path.join(cancelDir, 'cancel.flag');
  fs.writeFileSync(cancelMarker, '1', 'utf8');
  try {
    const dir = makeTmp('roban-reset-marker-stub-');
    try {
      fs.mkdirSync(path.join(dir, 'bodyhub'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'sensor_msgs'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'std_msgs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'bodyhub', '__init__.py'), '', 'utf8');
      fs.writeFileSync(path.join(dir, 'bodyhub', 'srv.py'), 'class SrvTLSstring: pass\nclass SrvString: pass\nclass SrvServoAllRead: pass\nclass SrvState: pass\nclass SrvPresentTemperature: pass\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'bodyhub', 'msg.py'), 'class ServoPositionAngle: pass\nclass JointControlPoint:\n  def __init__(self, positions=None, mainControlID=98): self.positions=positions\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'sensor_msgs', '__init__.py'), '', 'utf8');
      fs.writeFileSync(path.join(dir, 'sensor_msgs', 'msg.py'), 'class JointState:\n  def __init__(self, name=None, position=None): self.name=name; self.position=position\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'std_msgs', '__init__.py'), '', 'utf8');
      fs.writeFileSync(path.join(dir, 'std_msgs', 'msg.py'), 'class Float64MultiArray: pass\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'rospy.py'), makeStub({}), 'utf8');
      const resM = spawnSync(py, [path.join(REPO_ROOT, 'tools', 'motion_executor.py'), '--ros-reset', '--execution-id', 'marker-1'], {
        input: JSON.stringify({ executionId: 'marker-1', disabledJointIds: [], maxSpeedDegPerSec: 10 }),
        encoding: 'utf8',
        env: { ...process.env, PYTHONPATH: dir, ROBAN_CANCELFILE: cancelMarker },
        timeout: 15000,
        windowsHide: true
      });
      const outM = JSON.parse(resM.stdout);
      assert.ok(outM.errors.includes('CANCELLED'));
      const callsM = fs.existsSync(path.join(dir, 'calls.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'calls.json'), 'utf8')) : [];
      assert.equal(callsM.filter((c) => Array.isArray(c) && String(c[0]).endsWith('StateJump')).length, 0, '取消标记存在时不得申请控制权');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(cancelDir, { recursive: true, force: true });
  }
});

test('POST /api/motion/reset：单次安全确认门禁、模拟限速复位与远端复位中途 /api/motion/cancel 急停', async () => {
  const dataRoot = makeTmp('roban-reset-api-');
  const prevData = process.env.ROBAN_DATA_DIR;
  const prevCheck = process.env.ROBAN_CONNECT_CHECK;
  const prevPort = process.env.CLIENT_PORT;
  process.env.ROBAN_DATA_DIR = dataRoot;
  process.env.ROBAN_CONNECT_CHECK = '0';
  process.env.CLIENT_PORT = '0';

  const sshRun = require('../skills/ssh-run.js');
  const runtime = require('../client/server/runtime.js');
  runtime.activeRunsByKey.clear();
  runtime.activity.motionBusy = false;
  runtime.activity.activeMotion = null;
  runtime.activity.activeMotionAbort = null;
  const srvMod = require('../client/server.js');
  const { port } = await srvMod.startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const sess = await httpJson(baseUrl, 'POST', '/api/sessions', { title: 'reset-api-test' });
    const sessionId = sess.json.session.id;

    // 1) 未连接时请求实机复位 -> 409 ROBOT_NOT_CONNECTED
    const noRobot = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId, mode: 'remote', confirm: true, safetyConfirmed: true
    });
    assert.equal(noRobot.status, 409);
    assert.equal(noRobot.json.code, 'ROBOT_NOT_CONNECTED');

    // 2) 未勾选安全确认 -> 428 RESET_CONFIRM_REQUIRED
    await httpJson(baseUrl, 'POST', '/api/connect', { sessionId, host: '192.0.2.77', user: 'lemon', port: 22 });
    const unconfirmed = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId, mode: 'remote', confirm: true, safetyConfirmed: false
    });
    assert.equal(unconfirmed.status, 428);
    assert.equal(unconfirmed.json.code, 'RESET_CONFIRM_REQUIRED');

    // 3) 模拟模式限速复位成功
    const simAngles = [
      0, -1.81067, 19.2848, -34.5006, -15.2158, -1.81067,
      0, 1.81067, -19.2848, 34.5006, 15.2158, 1.81067,
      0, -70, -15, 0, 70, 15, 0, 0, 20, 0
    ];
    const simReset = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId, mode: 'simulate', confirm: true, safetyConfirmed: true, maxSpeedDegPerSec: 10, startAngles: simAngles
    });
    assert.equal(simReset.status, 200);
    assert.equal(simReset.json.stoppedSafely, true);
    assert.deepEqual(simReset.json.movedJointIds, [21]);

    // 4) 远端复位进行中调用 /api/motion/cancel 走真实远端停机脚本并确认释放控制权
    const origSshRun = sshRun.run;
    let stopScriptCalled = false;
    sshRun.run = (_ctx, opts) => {
      if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
        stopScriptCalled = true;
        return Promise.resolve({
          code: 0,
          stderr: '',
          stdout: 'ROBAN_STOP_JSON=' + JSON.stringify({
            pidFound: true, pidSignaled: true, pidExited: true,
            status: 'preReady', masterId: 0, jointQueueSize: 0, poseQueueSize: 0
          }) + '\n'
        });
      }
      return new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('ssh-run 已取消'), { code: 'ABORTED' }));
          }, { once: true });
        }
      });
    };
    try {
      const resetPromise = httpJson(baseUrl, 'POST', '/api/motion/reset', {
        sessionId,
        mode: 'remote',
        confirm: true,
        safetyConfirmed: true,
        maxSpeedDegPerSec: 10,
        motionPlanId: 'reset-live-stop-1'
      });
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(srvMod.runtimeStatus().busy, true);
      const cancelRes = await httpJson(baseUrl, 'POST', '/api/motion/cancel', {
        sessionId,
        motionPlanId: 'reset-live-stop-1'
      });
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.json.cancelled, true);

      const resetDone = await resetPromise;
      assert.equal(resetDone.status, 200);
      assert.equal(stopScriptCalled, true);
      assert.equal(resetDone.json.cancelled, true);
      assert.equal(resetDone.json.cancelState, 'control_released');
      assert.equal(resetDone.json.controlReleased, true);
    } finally {
      sshRun.run = origSshRun;
    }
  } finally {
    await srvMod.stopServer();
    if (prevData === undefined) delete process.env.ROBAN_DATA_DIR;
    else process.env.ROBAN_DATA_DIR = prevData;
    if (prevCheck === undefined) delete process.env.ROBAN_CONNECT_CHECK;
    else process.env.ROBAN_CONNECT_CHECK = prevCheck;
    if (prevPort === undefined) delete process.env.CLIENT_PORT;
    else process.env.CLIENT_PORT = prevPort;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('motion_executor：右肩 J14 故障下垂时运行左臂用例不被同侧偏移或净空误拦，且右臂保护仍生效', () => {
  const pyBin = process.env.ROBAN_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const script = `
import importlib.util, json
spec = importlib.util.spec_from_file_location('me', r'${path.join(REPO_ROOT, 'tools', 'motion_executor.py').replace(/\\/g, '\\\\')}')
me = importlib.util.module_from_spec(spec); spec.loader.exec_module(me)
angles = list(me.INIT)
angles[13] = -95.0  # 右肩外展 J14 严重故障下垂
# 左臂用例（J16/J17/J18）不应因右肩 J14 下垂触发净空误拦
me.check_envelope_clearance(angles, [{'t': 0.0, 'targets': {'16': 0.0, '17': 0.0, '18': 0.0}}], [16, 17, 18])
# 同侧右臂用例在 J14 下垂且在隔离列表时，仍受同侧分组保护（RIGHT_ARM_IDS 包含 14）
assert 14 in me.RIGHT_ARM_IDS and 14 not in me.LEFT_ARM_IDS
assert 16 in me.LEFT_ARM_IDS and 17 in me.LEFT_ARM_IDS and 18 in me.LEFT_ARM_IDS
print('OK')
`;
  const r = spawnSync(pyBin, ['-c', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'OK');
});

test('motion-evaluate 与 motion_executor：cancelled=true 判中止，ros_run 含 disabled_set，ros_reset 按 3° 标记 resetReached 且不阻断', async () => {
  const pyBin = process.env.ROBAN_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const motionEval = require('../skills/motion-evaluate.js');
  const motionWorkflow = require('../workflow/motion-test-workflow.js');
  const prep = motionWorkflow.prepare({}, { testId: 'CP-HEAD-SWEEP', mode: 'simulate' });
  const targetSeries = prep.plan.samples.map((s) => ({ t: s.t, targets: { ...s.targets } }));
  const feedbackSeries = prep.plan.samples.map((s) => ({ t: s.t, ageMs: 0, angles: { ...s.targets } }));
  const cancelledEval = motionEval.run({}, {
    prepared: prep,
    result: {
      targetSeries,
      feedbackSeries,
      feedbackSource: 'simulated_kinematics',
      errors: [],
      stoppedSafely: true,
      cancelled: true
    },
    observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
  });
  assert.equal(cancelledEval.softwareStatus, 'aborted');
  assert.equal(cancelledEval.verdict, 'aborted');

  const execSrc = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'motion_executor.py'), 'utf8');
  const rosRunIdx = execSrc.indexOf('def ros_run(p, out):');
  const cleanupIdx = execSrc.indexOf('def cleanup():', rosRunIdx);
  assert.ok(rosRunIdx > 0 && cleanupIdx > rosRunIdx);
  assert.match(execSrc.slice(rosRunIdx, cleanupIdx), /disabled_set\s*=\s*set\(/, 'ros_run 必须在 cleanup() 之前定义 disabled_set');

  const pyRes = spawnSync(pyBin, ['-c', `
import importlib.util, json
spec = importlib.util.spec_from_file_location('me', r'${path.join(REPO_ROOT, 'tools', 'motion_executor.py').replace(/\\/g, '\\\\')}')
me = importlib.util.module_from_spec(spec); spec.loader.exec_module(me)
out_init = {'preflight': {}, 'targetSeries': [], 'feedbackSeries': [], 'postState': {}, 'stoppedSafely': False, 'errors': []}
me.simulate_reset({'startAngles': list(me.INIT), 'disabledJointIds': [14]}, out_init)
print(json.dumps({'alreadyAtInit': out_init.get('alreadyAtInit'), 'resetReached': out_init.get('resetReached'), 'errors': out_init.get('errors')}))
`], { encoding: 'utf8' });
  assert.equal(pyRes.status, 0, pyRes.stderr);
  const parsed = JSON.parse(pyRes.stdout.trim());
  assert.equal(parsed.alreadyAtInit, true);
  assert.equal(parsed.resetReached, true);
  assert.deepEqual(parsed.errors, []);
});

test('motion.js 网关安全补强：普通确认不可解除台账固定故障、/reset 校验 expectedHost、早停取消意图跨请求锁存', async () => {
  const prevCheck = process.env.ROBAN_CONNECT_CHECK;
  process.env.ROBAN_CONNECT_CHECK = '0';

  const runtime = require('../client/server/runtime.js');
  runtime.activeRunsByKey.clear();
  runtime.activity.motionBusy = false;
  runtime.activity.activeMotion = null;
  runtime.activity.activeMotionAbort = null;
  const srvMod = require('../client/server.js');
  const { port } = await srvMod.startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const sess = await httpJson(baseUrl, 'POST', '/api/sessions', { title: 'motion-sec-test' });
    assert.ok(sess.status === 200 || sess.status === 201);
    const sessionId = sess.json.session.id;

    const fRes = await httpJson(baseUrl, 'POST', '/api/fleet/robot', {
      id: 'R14-SEC', name: '14号故障机', host: '192.0.2.114', disabledJointIds: [14]
    });
    assert.ok(fRes.status === 200 || fRes.status === 201);
    const cRes = await httpJson(baseUrl, 'POST', '/api/connect', {
      sessionId, host: '192.0.2.114', user: 'lemon', port: 22, robotId: 'R14-SEC', authMode: 'key'
    });
    assert.equal(cRes.status, 200);

    // P0-C：saveToFleet=false 时即便传 clearJointIds:[14] 也绝不能解除台账固定坏关节 J14
    const confRes = await httpJson(baseUrl, 'POST', '/api/motion/confirm-faults', {
      sessionId,
      confirmedJointIds: [],
      clearJointIds: [14],
      clarificationResolved: false,
      saveToFleet: false
    });
    assert.equal(confRes.status, 200);
    assert.deepEqual(confRes.json.effectiveDisabledJointIds, [14], '非写台账确认绝不能清除台账固定坏关节 J14');

    // P0-B：/api/motion/reset 的 expectedHost 与当前连接机器人不一致时必须 409 ROBOT_CHANGED 拦截
    const mismatchReset = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId,
      mode: 'remote',
      confirm: true,
      safetyConfirmed: true,
      expectedHost: '192.0.2.99',
      motionPlanId: 'reset-mismatch-1'
    });
    assert.equal(mismatchReset.status, 409);
    assert.equal(mismatchReset.json.code, 'ROBOT_CHANGED');

    // P1-4：/cancel 提前到达并锁存 planId 后，紧随到达的同 planId /reset 应直接按已取消返回而不触发远端运动
    const earlyCancel = await httpJson(baseUrl, 'POST', '/api/motion/cancel', {
      sessionId,
      motionPlanId: 'reset-early-cancel-1'
    });
    assert.equal(earlyCancel.status, 409);
    assert.equal(earlyCancel.json.code, 'NO_ACTIVE_MOTION');
    const earlyReset = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId,
      mode: 'remote',
      confirm: true,
      safetyConfirmed: true,
      expectedHost: '192.0.2.114',
      motionPlanId: 'reset-early-cancel-1'
    });
    assert.equal(earlyReset.status, 200);
    assert.equal(earlyReset.json.cancelled, true);
    assert.equal(earlyReset.json.controlReleased, true);

    await httpJson(baseUrl, 'DELETE', '/api/fleet/robot?id=R14-SEC');
  } finally {
    await srvMod.stopServer();
    if (prevCheck === undefined) delete process.env.ROBAN_CONNECT_CHECK;
    else process.env.ROBAN_CONNECT_CHECK = prevCheck;
  }
});

test('运动测试二审回归（P5/N3/N4/U5）：旁路停机证据严格校验、主备结果合并、断链短超时兜底与偏差计算', async () => {
  const motionRun = require('../skills/motion-run.js');
  const motionWorkflow = require('../workflow/motion-test-workflow.js');
  const { joints } = require('../motion/joint-map.json');

  // N3: 脚本不得硬编码 cancelMarked=True 或用 || true 掩盖 touch 失败
  const stopScript = motionRun.remoteStopScript('exec-n3-1');
  assert.match(stopScript, /CANCEL_MARKED=0/);
  assert.match(stopScript, /ROBAN_CANCEL_MARKED/);
  assert.ok(!stopScript.includes('"cancelMarked": True'));

  // N3: pidFound=true 且 pidExited=false 时即使 BodyHub 暂显示 preReady/0 也不得判 controlReleased=true；
  // 且 pidFound=true、pidExited=false、masterId=98 时不得返回 executor_stopped
  const aliveJson = 'ROBAN_STOP_JSON=' + JSON.stringify({
    pidFound: true, pidSignaled: true, pidExited: false, cancelMarked: false,
    status: 'preReady', masterId: 0
  }) + '\n';
  const parsedAlive = motionRun.parseRemoteStopStdout(aliveJson);
  assert.equal(parsedAlive.ok, true);
  assert.equal(parsedAlive.executorStopped, false);
  assert.equal(parsedAlive.controlReleased, null, '执行器未确认退出时绝不能判 controlReleased=true');

  const aliveHeldJson = 'ROBAN_STOP_JSON=' + JSON.stringify({
    pidFound: true, pidSignaled: true, pidExited: false, cancelMarked: true,
    status: 'running', masterId: 98
  }) + '\n';
  const acAliveHeld = new AbortController();
  const aliveHeldOut = await motionRun.run(
    {
      remote: { host: '192.0.2.81', user: 'lemon' },
      signal: acAliveHeld.signal,
      sshRun: {
        run: async (_ctx, opts) => {
          if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
            return { code: 0, stderr: '', stdout: aliveHeldJson };
          }
          acAliveHeld.abort();
          return new Promise((_res, rej) => {
            opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { code: 'ABORTED' })), { once: true });
          });
        }
      }
    },
    {
      prepared: motionWorkflow.prepare({ remote: { host: '192.0.2.81', user: 'lemon' } }, { testId: 'CP-HEAD-SWEEP', mode: 'remote' }),
      approval: {
        mode: 'remote', confirm: true, motionApproved: true, previewConfirmed: true, commissioningApproved: true,
        operatorPresent: true, workspaceClear: true, supportConfirmed: true, stopPlan: '硬件急停',
        trajectoryHash: motionWorkflow.prepare({ remote: { host: '192.0.2.81', user: 'lemon' } }, { testId: 'CP-HEAD-SWEEP', mode: 'remote' }).trajectoryHash,
        testId: 'CP-HEAD-SWEEP'
      },
      executionId: 'exec-alive-held'
    }
  );
  assert.equal(aliveHeldOut.controlReleased, false);
  assert.equal(aliveHeldOut.cancelState, 'stop_unconfirmed_check_on_site', '执行器未退出且控制权仍占用时不得回报 executor_stopped');

  // U5: 旁路停机回读 22 轴角度时自动计算 maxInitOffsetDeg 并排除已隔离轴
  const angles22 = joints.map((j) => Number(j.initPoseDeg || 0));
  angles22[13] += 45.0; // J14 已隔离
  angles22[15] += 8.25; // J16 健康轴偏移 8.25°
  const exitedJson = 'ROBAN_STOP_JSON=' + JSON.stringify({
    pidFound: true, pidSignaled: true, pidExited: true, cancelMarked: true,
    status: 'preReady', masterId: 0, angles: angles22
  }) + '\n';
  const parsedExited = motionRun.parseRemoteStopStdout(exitedJson, { disabledJointIds: [14] });
  assert.equal(parsedExited.controlReleased, true);
  assert.equal(parsedExited.postState.maxInitOffsetDeg, 8.25);

  const prep = motionWorkflow.prepare({ remote: { host: '192.0.2.81', user: 'lemon' } }, {
    testId: 'CP-HEAD-SWEEP',
    mode: 'remote'
  });
  const baseApproval = {
    mode: 'remote',
    confirm: true,
    motionApproved: true,
    previewConfirmed: true,
    commissioningApproved: true,
    operatorPresent: true,
    workspaceClear: true,
    supportConfirmed: true,
    stopPlan: '硬件急停',
    trajectoryHash: prep.trajectoryHash,
    testId: prep.testCase.testId
  };

  // P5: 主通道退出 0 返回未释放 JSON，但旁路已确认执行器退出且 BodyHub 释放 -> 合并为 control_released
  const ac = new AbortController();
  const merged = await motionRun.run(
    {
      remote: { host: '192.0.2.81', user: 'lemon' },
      signal: ac.signal,
      sshRun: {
        run: async (_ctx, opts) => {
          if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
            return { code: 0, stderr: '', stdout: exitedJson };
          }
          ac.abort();
          await new Promise((r) => setTimeout(r, 30));
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              errors: ['CANCELLED', 'CLEANUP_MASTER_CHECK: timeout'],
              stoppedSafely: false,
              preflight: {},
              postState: {},
              feedbackSeries: [],
              targetSeries: []
            })
          };
        }
      }
    },
    { prepared: prep, approval: baseApproval, executionId: 'exec-p5-merge' }
  );
  assert.equal(merged.cancelled, true);
  assert.equal(merged.controlReleased, true);
  assert.equal(merged.cancelState, 'control_released');
  assert.equal(merged.stoppedSafely, true);
  assert.equal(merged.postState.masterId, 0);

  // N4: 主 SSH 意外断链（ECONNRESET）触发 1 次旁路停机核验并保留 REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE
  let stopCalls = 0;
  const dropped = await motionRun.run(
    {
      remote: { host: '192.0.2.81', user: 'lemon' },
      sshRun: {
        run: async (_ctx, opts) => {
          if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
            stopCalls += 1;
            return { code: 0, stderr: '', stdout: exitedJson };
          }
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        }
      }
    },
    { prepared: prep, approval: baseApproval, executionId: 'exec-n4-drop' }
  );
  assert.equal(stopCalls, 1, '运行中断链应触发 1 次旁路停机核验');
  assert.ok(dropped.errors.includes('REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE'));
  assert.equal(dropped.controlReleased, true);
  assert.equal(dropped.postState.masterId, 0);

  // N4 裁剪约束：普通连不上（ECONNREFUSED）不触发旁路停机
  let refusedStopCalls = 0;
  const refused = await motionRun.run(
    {
      remote: { host: '192.0.2.81', user: 'lemon' },
      sshRun: {
        run: async (_ctx, opts) => {
          if ((opts.input || '').includes('ROBAN_STOP_JSON')) {
            refusedStopCalls += 1;
            return { code: 0, stderr: '', stdout: exitedJson };
          }
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        }
      }
    },
    { prepared: prep, approval: baseApproval, executionId: 'exec-n4-refused' }
  );
  assert.equal(refusedStopCalls, 0, '预检未连上（ECONNREFUSED）不得触发旁路停机');
  assert.ok(refused.errors.includes('REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE'));
  assert.equal(refused.controlReleased, null);
});

test('运动测试二审回归（P6/N7）：规划层左右臂独立净空与评估器实际时间轴保持段映射', () => {
  const motionEval = require('../skills/motion-evaluate.js');
  const motionWorkflow = require('../workflow/motion-test-workflow.js');

  // P6: 右肩 J14 严重下垂（-105°）只阻断右臂步骤，绝不误拦左臂/头部/腿部步骤
  const suite = motionDegrade.planInspectionSuite({
    disabledJointIds: [14],
    disabledPoseOverrides: { 14: -105 },
    supportMode: 'ground_then_suspended'
  });
  const rightStep = suite.steps.find((s) => s.testId === 'CP-ARM-RIGHT-NO-ABD');
  const leftStep = suite.steps.find((s) => s.testId === 'CP-ARM-LEFT-FULL');
  const headStep = suite.steps.find((s) => s.testId === 'CP-HEAD-SWEEP');
  assert.ok(rightStep && rightStep.clearanceBlocked === true, '右臂应识别右手净空不足');
  assert.match(rightStep.clearanceNotice, /右手侧向净空/);
  assert.ok(leftStep && !leftStep.clearanceBlocked, '右肩下垂绝不能误拦左臂步骤');
  assert.ok(headStep && !headStep.clearanceBlocked, '右肩下垂绝不能误拦头部步骤');

  // N7: 允许范围内（245ms）发送延迟且 0° 实际跟踪误差时，评估器按实际 targetSeries 时间映射保持段不误判异常
  const prep = motionWorkflow.prepare({}, { testId: 'CP-HEAD-SWEEP', mode: 'simulate' });
  const n = prep.plan.samples.length;
  const targetSeries = prep.plan.samples.map((s, idx) => ({
    t: Number((s.t + 0.245 * (idx / Math.max(1, n - 1))).toFixed(5)),
    targets: { ...s.targets }
  }));
  const feedbackSeries = targetSeries.map((s) => ({
    t: s.t,
    ageMs: 0,
    angles: { ...s.targets }
  }));
  const ev = motionEval.run({}, {
    prepared: prep,
    result: {
      targetSeries,
      feedbackSeries,
      feedbackSource: 'simulated_kinematics',
      errors: [],
      stoppedSafely: true,
      cancelled: false
    },
    observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
  });
  assert.equal(ev.softwareStatus, 'ok', `245ms 正常发送延迟下不应误判异常：${JSON.stringify(ev.joints)}`);
  assert.equal(ev.verdict, 'pass');
  for (const j of ev.joints) {
    assert.equal(j.holdDriftDeg, 0);
    assert.equal(j.endpointErrorDeg, 0);
  }
});

test('运动测试二审回归（N1/P1/N2/N8/P7）：预期设备校验、草稿撤销与候选轴保守复位、断连历史与观察隔离', async () => {
  const prevCheck = process.env.ROBAN_CONNECT_CHECK;
  process.env.ROBAN_CONNECT_CHECK = '0';

  const { DATA_ROOT } = require('../client/server/config.js');
  const runtime = require('../client/server/runtime.js');
  runtime.activeRunsByKey.clear();
  runtime.activity.motionBusy = false;
  runtime.activity.activeMotion = null;
  runtime.activity.activeMotionAbort = null;
  const srvMod = require('../client/server.js');
  const { port } = await srvMod.startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const sess = await httpJson(baseUrl, 'POST', '/api/sessions', { title: 'r2-motion-sec' });
    const sessionId = sess.json.session.id;

    // 连接 R-A (.201) 并追加 R-B (.202)
    await httpJson(baseUrl, 'POST', '/api/fleet/robot', { id: 'R-A', name: 'A机', host: '192.0.2.201', disabledJointIds: [] });
    await httpJson(baseUrl, 'POST', '/api/fleet/robot', { id: 'R-B', name: 'B机', host: '192.0.2.202', disabledJointIds: [] });
    assert.equal((await httpJson(baseUrl, 'POST', '/api/connect', { sessionId, host: '192.0.2.201', robotId: 'R-A' })).status, 200);
    assert.equal((await httpJson(baseUrl, 'POST', '/api/connect', { sessionId, host: '192.0.2.202', robotId: 'R-B', append: true })).status, 200);

    // N1: 实机 prepare 传入不匹配的 expectedHost 必须 409 ROBOT_CHANGED
    const badPrep = await httpJson(baseUrl, 'POST', '/api/motion/prepare', {
      sessionId, testId: 'CP-HEAD-SWEEP', mode: 'remote', expectedHost: '192.0.2.202'
    });
    assert.equal(badPrep.status, 409);
    assert.equal(badPrep.json.code, 'ROBOT_CHANGED');

    // N2 & P1: 申报歧义故障「肩外展坏了」-> 确认空数组必须被逐组澄清拦截；安全复位保守跳过 J14/J17
    const amb = await httpJson(baseUrl, 'POST', '/api/motion/parse-faults', {
      sessionId, text: '肩外展坏了', useLlm: false
    });
    assert.equal(amb.status, 200);
    assert.equal(amb.json.needsClarification, true);
    const emptyClarify = await httpJson(baseUrl, 'POST', '/api/motion/confirm-faults', {
      sessionId, draftId: amb.json.draftId, clarificationResolved: true, confirmedJointIds: []
    });
    assert.equal(emptyClarify.status, 400);
    assert.equal(emptyClarify.json.code, 'CLARIFICATION_REQUIRED');

    const { joints } = require('../motion/joint-map.json');
    const startAngles = joints.map((j) => Number(j.initPoseDeg || 0));
    startAngles[13] = -95; // J14 偏离
    startAngles[20] = 10;  // J21 健康轴偏离
    const resetRes = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId, mode: 'simulate', confirm: true, safetyConfirmed: true, startAngles
    });
    assert.equal(resetRes.status, 200);
    assert.deepEqual(resetRes.json.skippedCandidateJointIds, [14, 17]);
    assert.ok(!resetRes.json.movedJointIds.includes(14), '未澄清草稿候选轴 J14 不得参与复位');
    assert.ok(resetRes.json.movedJointIds.includes(21), '健康轴 J21 应正常复位');

    // P1: 切到 B 机再切回 A 机，/api/motion/executions 必须带回 A 机待澄清草稿 pendingFaultDrafts
    assert.equal((await httpJson(baseUrl, 'POST', '/api/connect/primary', { sessionId, robot: 'R-B' })).status, 200);
    assert.equal((await httpJson(baseUrl, 'POST', '/api/connect/primary', { sessionId, robot: 'R-A' })).status, 200);
    const exBack = await httpJson(baseUrl, 'GET', `/api/motion/executions?sessionId=${encodeURIComponent(sessionId)}`);
    assert.equal(exBack.status, 200);
    assert.ok(Array.isArray(exBack.json.pendingFaultDrafts) && exBack.json.pendingFaultDrafts.some((d) => d.draftId === amb.json.draftId));

    // P1 & N2: 调用 /api/motion/discard-fault-drafts 主动撤销草稿 -> 复位立即恢复 J14 且 prepare 放行
    const disc = await httpJson(baseUrl, 'POST', '/api/motion/discard-fault-drafts', { sessionId });
    assert.equal(disc.status, 200);
    assert.ok(disc.json.discardedDraftIds.includes(amb.json.draftId));
    const resetAfterDiscard = await httpJson(baseUrl, 'POST', '/api/motion/reset', {
      sessionId, mode: 'simulate', confirm: true, safetyConfirmed: true, startAngles
    });
    assert.equal(resetAfterDiscard.status, 200);
    assert.deepEqual(resetAfterDiscard.json.skippedCandidateJointIds, []);
    assert.ok(resetAfterDiscard.json.movedJointIds.includes(14));

    // P1 & N2 & 原子清除回归：在 /confirm-faults 通过 discardPendingDrafts 原子清除临时隔离与草稿
    const ambAtomic = await httpJson(baseUrl, 'POST', '/api/motion/parse-faults', {
      sessionId, text: '肩外展坏了', useLlm: false
    });
    assert.equal(ambAtomic.status, 200);
    const atomicClear = await httpJson(baseUrl, 'POST', '/api/motion/confirm-faults', {
      sessionId,
      confirmedJointIds: [],
      clearJointIds: [4],
      clarificationResolved: false,
      discardPendingDrafts: true,
      discardDraftIds: [ambAtomic.json.draftId],
      saveToFleet: false
    });
    assert.equal(atomicClear.status, 200);
    const exAfterAtomic = await httpJson(baseUrl, 'GET', `/api/motion/executions?sessionId=${encodeURIComponent(sessionId)}`);
    assert.equal(exAfterAtomic.json.pendingFaultDrafts.length, 0);

    // P7: 持久化历史记录在断连或切至未登记新机（不同 host）时，/observe 必须 409 ROBOT_CHANGED 拒绝；断连后 /executions 不漏出实机记录
    const prepOk = await httpJson(baseUrl, 'POST', '/api/motion/prepare', {
      sessionId, testId: 'CP-HEAD-SWEEP', mode: 'remote', expectedHost: '192.0.2.201', expectedRobotId: 'R-A'
    });
    assert.equal(prepOk.status, 200);
    acceptanceReport.recordExecution(DATA_ROOT, {
      robotId: 'R-A',
      host: '192.0.2.201',
      record: {
        executionId: 'exec-ra-p7',
        testId: 'CP-HEAD-SWEEP',
        mode: 'remote',
        startedAt: new Date().toISOString(),
        prepared: prepOk.json,
        result: { stoppedSafely: true, errors: [], feedbackSource: 'ServoPositions_topic', postState: { status: 'preReady', masterId: 0 } },
        evaluation: { verdict: 'inconclusive', triage: 'insufficient_evidence', softwareStatus: 'ok', joints: [] }
      }
    });
    assert.equal((await httpJson(baseUrl, 'POST', '/api/disconnect', { sessionId })).status, 200);
    const obsDisc = await httpJson(baseUrl, 'POST', '/api/motion/observe', {
      sessionId, executionId: 'exec-ra-p7', observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
    });
    assert.equal(obsDisc.status, 409);
    assert.equal(obsDisc.json.code, 'ROBOT_CHANGED');

    // 连接到未登记台账的新机 (.250) 后仍不可补录 R-A (.201) 的持久化记录
    assert.equal((await httpJson(baseUrl, 'POST', '/api/connect', { sessionId, host: '192.0.2.250' })).status, 200);
    const obsUnreg = await httpJson(baseUrl, 'POST', '/api/motion/observe', {
      sessionId, executionId: 'exec-ra-p7', observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
    });
    assert.equal(obsUnreg.status, 409);
    assert.equal(obsUnreg.json.code, 'ROBOT_CHANGED');

    await httpJson(baseUrl, 'DELETE', '/api/fleet/robot?id=R-A');
    await httpJson(baseUrl, 'DELETE', '/api/fleet/robot?id=R-B');
    const histFile = path.join(DATA_ROOT, 'fleet', 'motion-history', 'R-A.json');
    if (fs.existsSync(histFile)) fs.unlinkSync(histFile);
  } finally {
    await srvMod.stopServer();
    if (prevCheck === undefined) delete process.env.ROBAN_CONNECT_CHECK;
    else process.env.ROBAN_CONNECT_CHECK = prevCheck;
  }
});

test('运动侧与台账联动收口：纯手动安全停止判 cancelled 且不污染台账、saveToFleet 重算 lastMotion、/observe 拒绝 manual_pass', async () => {
  const motionEval = require('../skills/motion-evaluate.js');
  const motionWorkflow = require('../workflow/motion-test-workflow.js');
  const acceptanceReport = require('../skills/acceptance-report.js');
  const fleetRegistry = require('../skills/fleet-registry.js');
  const { DATA_ROOT } = require('../client/server/config.js');

  // 1) motion-evaluate：纯手动安全停止（cancelled+stoppedSafely+controlReleased 且仅 CANCELLED）判 cancelled；后续观察不得改判 pass/abnormal
  const prep = motionWorkflow.prepare({}, { testId: 'CP-HEAD-SWEEP', mode: 'simulate' });
  const targetSeries = prep.plan.samples.map((s) => ({ t: s.t, targets: { ...s.targets } }));
  const feedbackSeries = prep.plan.samples.map((s) => ({ t: s.t, ageMs: 0, angles: { ...s.targets } }));
  const pureCancelEval = motionEval.run({}, {
    prepared: prep,
    result: {
      targetSeries,
      feedbackSeries,
      feedbackSource: 'simulated_kinematics',
      errors: ['CANCELLED'],
      stoppedSafely: true,
      cancelled: true,
      controlReleased: true
    },
    observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
  });
  assert.equal(pureCancelEval.softwareStatus, 'cancelled');
  assert.equal(pureCancelEval.verdict, 'cancelled');
  assert.equal(pureCancelEval.triage, 'insufficient_evidence');
  assert.deepEqual(
    motionEval.evaluateWithObservation('cancelled', { physicalMotionMatchesPreview: true, directionCorrect: true }),
    { verdict: 'cancelled', triage: 'insufficient_evidence' }
  );
  assert.deepEqual(
    motionEval.evaluateWithObservation('cancelled', { unusualNoiseOrSlip: true }),
    { verdict: 'cancelled', triage: 'insufficient_evidence' }
  );

  // 未确认释控或含真实错误仍判 aborted
  for (const badResult of [
    { errors: ['CANCELLED'], stoppedSafely: true, cancelled: true, controlReleased: false },
    { errors: ['CANCELLED'], stoppedSafely: true, cancelled: true, controlReleased: null },
    { errors: ['CANCELLED'], stoppedSafely: false, cancelled: true, controlReleased: true },
    { errors: ['CANCELLED', 'CONTROL_NOT_RELEASED'], stoppedSafely: true, cancelled: true, controlReleased: true }
  ]) {
    const evBad = motionEval.run({}, {
      prepared: prep,
      result: { targetSeries, feedbackSeries, feedbackSource: 'simulated_kinematics', ...badResult },
      observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
    });
    assert.equal(evBad.softwareStatus, 'aborted');
    assert.equal(evBad.verdict, 'aborted');
  }

  // 2) HTTP 路由联动：confirm-faults(saveToFleet=true) 重算 lastMotion + /observe 拒绝 manual_pass + 纯手动停止不污染台账
  const prevCheck = process.env.ROBAN_CONNECT_CHECK;
  process.env.ROBAN_CONNECT_CHECK = '0';
  const runtime = require('../client/server/runtime.js');
  runtime.activeRunsByKey.clear();
  runtime.activity.motionBusy = false;
  runtime.activity.activeMotion = null;
  runtime.activity.activeMotionAbort = null;
  const srvMod = require('../client/server.js');
  const { port } = await srvMod.startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const baseUrl = `http://127.0.0.1:${port}`;
  const rid = 'R-LINK-TEST';
  const host = '192.0.2.219';
  try {
    const sess = await httpJson(baseUrl, 'POST', '/api/sessions', { title: 'motion-ledger-link' });
    const sessionId = sess.json.session.id;
    assert.equal((await httpJson(baseUrl, 'POST', '/api/fleet/robot', {
      id: rid, name: '联动测试机', host, disabledJointIds: []
    })).status, 200);
    fleetRegistry.updateSelfcheck(DATA_ROOT, rid, { status: 'ok', summary: { ok: 12, warn: 0, fail: 0, unknown: 0 } });
    assert.equal((await httpJson(baseUrl, 'POST', '/api/connect', { sessionId, host, robotId: rid })).status, 200);

    // 写入 J21/J22 通过 + J14 异常
    acceptanceReport.recordExecution(DATA_ROOT, {
      robotId: rid,
      host,
      inspectionId: 'insp-link-1',
      record: {
        executionId: 'exec-link-head-pass',
        testId: 'CP-HEAD-SWEEP',
        mode: 'remote',
        startedAt: new Date().toISOString(),
        prepared: { testCase: { version: 1, jointIds: [21, 22], testedJointIds: [21, 22] }, plan: { jointIds: [21, 22] }, testedJointIds: [21, 22] },
        result: { stoppedSafely: true, controlReleased: true, errors: [], feedbackSource: 'ServoPositions_topic', postState: { status: 'preReady', masterId: 0 } },
        evaluation: { verdict: 'pass', triage: 'student_software', softwareStatus: 'ok', joints: [] },
        observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
      }
    });
    acceptanceReport.recordExecution(DATA_ROOT, {
      robotId: rid,
      host,
      inspectionId: 'insp-link-1',
      record: {
        executionId: 'exec-link-j14-abn',
        testId: 'SJ-14',
        mode: 'remote',
        startedAt: new Date().toISOString(),
        prepared: { testCase: { version: 1, jointIds: [14], testedJointIds: [14] }, plan: { jointIds: [14] }, testedJointIds: [14] },
        result: { stoppedSafely: true, controlReleased: true, errors: [], feedbackSource: 'ServoPositions_topic', postState: { status: 'preReady', masterId: 0 } },
        evaluation: { verdict: 'abnormal', triage: 'suspected_device', softwareStatus: 'abnormal', joints: [] },
        observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
      }
    });

    // 再写入一条纯手动安全停止（J21/J22）并尝试 /observe 补录肯定观察 -> 必须维持 cancelled 且不破坏 J21/J22 通过状态
    acceptanceReport.recordExecution(DATA_ROOT, {
      robotId: rid,
      host,
      inspectionId: 'insp-link-1',
      record: {
        executionId: 'exec-link-pure-cancel',
        testId: 'CP-HEAD-SWEEP',
        mode: 'remote',
        startedAt: new Date().toISOString(),
        cancelled: true,
        cancelState: 'control_released',
        controlReleased: true,
        prepared: { testCase: { version: 1, jointIds: [21, 22], testedJointIds: [21, 22] }, plan: { jointIds: [21, 22] }, testedJointIds: [21, 22] },
        result: { stoppedSafely: true, cancelled: true, cancelState: 'control_released', controlReleased: true, errors: ['CANCELLED'], feedbackSource: 'ServoPositions_topic', postState: { status: 'preReady', masterId: 0 } },
        evaluation: { verdict: 'cancelled', triage: 'insufficient_evidence', softwareStatus: 'cancelled', joints: [] },
        observation: {}
      }
    });
    const obsCancel = await httpJson(baseUrl, 'POST', '/api/motion/observe', {
      sessionId,
      executionId: 'exec-link-pure-cancel',
      observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
    });
    assert.equal(obsCancel.status, 200);
    assert.equal(obsCancel.json.evaluation.verdict, 'cancelled', '纯手动安全停止补录观察后绝不能改判 pass');
    const afterObsCancel = fleetRegistry.get(DATA_ROOT, rid);
    assert.equal(afterObsCancel.lastMotion.passedCount, 2);
    assert.deepEqual(afterObsCancel.lastMotion.recheckJointIds, []);

    // 通过 /api/motion/confirm-faults (saveToFleet=true) 隔离 J14 -> 自动重算 lastMotion，清除异常并转为局部受限
    assert.deepEqual(fleetRegistry.get(DATA_ROOT, rid).lastMotion.abnormalJointIds, [14]);
    const cfSave = await httpJson(baseUrl, 'POST', '/api/motion/confirm-faults', {
      sessionId,
      confirmedJointIds: [14],
      clarificationResolved: false,
      saveToFleet: true
    });
    assert.equal(cfSave.status, 200);
    assert.equal(cfSave.json.savedToFleet, true);
    const updatedRobot = fleetRegistry.get(DATA_ROOT, rid);
    assert.deepEqual(updatedRobot.disabledJointIds, [14]);
    assert.deepEqual(updatedRobot.lastMotion.abnormalJointIds, [], 'saveToFleet 后必须自动重算 lastMotion 消除已隔离关节异常');
    assert.equal(fleetRegistry.computeRobotStatus(updatedRobot).code, 'limited');

    // 创建台账人工确认通过记录 -> /api/motion/observe 必须返回 409 MANUAL_PASS_IMMUTABLE 拒绝改写
    const mp = acceptanceReport.recordManualJointPass(DATA_ROOT, { robotId: rid, passJointIds: [15] });
    assert.ok(mp.entry && mp.entry.executionId);
    const obsManual = await httpJson(baseUrl, 'POST', '/api/motion/observe', {
      sessionId,
      executionId: mp.entry.executionId,
      observation: { physicalMotionMatchesPreview: false, directionCorrect: false }
    });
    assert.equal(obsManual.status, 409);
    assert.equal(obsManual.json.code, 'MANUAL_PASS_IMMUTABLE');
  } finally {
    await httpJson(baseUrl, 'DELETE', `/api/fleet/robot?id=${encodeURIComponent(rid)}`).catch(() => {});
    const histFile = path.join(DATA_ROOT, 'fleet', 'motion-history', `${rid}.json`);
    if (fs.existsSync(histFile)) fs.unlinkSync(histFile);
    const repFile = path.join(DATA_ROOT, 'reports', 'fleet', `acceptance-${rid}.md`);
    if (fs.existsSync(repFile)) fs.unlinkSync(repFile);
    await srvMod.stopServer();
    if (prevCheck === undefined) delete process.env.ROBAN_CONNECT_CHECK;
    else process.env.ROBAN_CONNECT_CHECK = prevCheck;
  }
});
