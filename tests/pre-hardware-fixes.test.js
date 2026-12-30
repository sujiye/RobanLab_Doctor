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
  delete require.cache[require.resolve('../skills/ssh-run.js')];
  const freshSsh = require('../skills/ssh-run.js');
  try {
    const out = await freshSsh.run({ fs, remote: { host: '192.0.2.99' } }, { command: 'echo ok' });
    assert.equal(out.code, 0);
    assert.equal(out.stdout, '机器人中文输出正常');
    assert.ok(!out.stdout.includes('\uFFFD'));
  } finally {
    cp.spawn = origSpawn;
    delete require.cache[require.resolve('../skills/ssh-run.js')];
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
