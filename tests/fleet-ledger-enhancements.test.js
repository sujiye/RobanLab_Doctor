'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const fleetRegistry = require('../skills/fleet-registry');
const acceptanceReport = require('../skills/acceptance-report');
const selfcheck = require('../skills/selfcheck');

function makeRemoteRecord(executionId, testedJointIds, {
  verdict = 'pass',
  softwareStatus = 'ok',
  stoppedSafely = true,
  cancelled = false,
  cancelState = null,
  controlReleased = true,
  errors = [],
  observation = { physicalMotionMatchesPreview: true, directionCorrect: true }
} = {}) {
  return {
    executionId,
    mode: 'remote',
    testId: 'CP-ARMS-FULL',
    startedAt: new Date().toISOString(),
    cancelled,
    cancelState,
    controlReleased,
    prepared: {
      testCase: { version: 1, jointIds: testedJointIds, testedJointIds },
      plan: { jointIds: testedJointIds },
      testedJointIds
    },
    approval: { mode: 'remote' },
    result: {
      stoppedSafely,
      cancelled,
      cancelState,
      controlReleased,
      errors,
      durationMs: 1200,
      preflight: { maxTemperature: 36 },
      postState: controlReleased ? { status: 'preReady', masterId: 0 } : { status: 'running', masterId: 98 }
    },
    evaluation: {
      verdict,
      triage: verdict === 'pass' ? 'student_software' : (verdict === 'abnormal' ? 'suspected_device' : 'insufficient_evidence'),
      softwareStatus,
      joints: testedJointIds.map((id) => ({
        id,
        maxAbsErrorDeg: 0.2,
        returnErrorDeg: 0.1,
        sampleRateHz: 50,
        dataQuality: 'valid',
        withinThresholds: verdict === 'pass'
      }))
    },
    observation
  };
}

test('纯手动安全停止留痕不覆盖旧通过记录，真实异常中断仍触发需复检', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-cancel-ledger-'));
  try {
    fleetRegistry.upsert(tmp, { id: 'R10', name: '十号机', host: '192.0.2.10' });
    fleetRegistry.updateSelfcheck(tmp, 'R10', { status: 'ok', summary: { ok: 12, warn: 0, fail: 0, unknown: 0 } });

    // 先通过 J13-J18
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R10',
      host: '192.0.2.10',
      inspectionId: 'insp-1',
      record: makeRemoteRecord('exec-pass-1', [13, 14, 15, 16, 17, 18], { verdict: 'pass', softwareStatus: 'ok' })
    });

    // 再来一次纯手动安全停止（即使上游尚未改 motion-evaluate 传了 aborted，history 也应识别为 cancelled 且不覆盖）
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R10',
      host: '192.0.2.10',
      inspectionId: 'insp-1',
      record: makeRemoteRecord('exec-cancel-pure', [13, 14, 15], {
        verdict: 'aborted',
        softwareStatus: 'aborted',
        stoppedSafely: true,
        cancelled: true,
        cancelState: 'control_released',
        controlReleased: true,
        errors: ['CANCELLED'],
        observation: {}
      })
    });

    const hist = acceptanceReport.readHistory(tmp, 'R10');
    const cancelEntry = hist.executions.find((e) => e.executionId === 'exec-cancel-pure');
    assert.equal(cancelEntry.verdict, 'cancelled');
    assert.equal(cancelEntry.cancelled, true);
    assert.equal(cancelEntry.controlReleased, true);

    const robotAfterPureCancel = fleetRegistry.get(tmp, 'R10');
    assert.deepEqual(robotAfterPureCancel.lastMotion.passedCount, 6);
    assert.deepEqual(robotAfterPureCancel.lastMotion.recheckJointIds, []);
    assert.equal(fleetRegistry.computeRobotStatus(robotAfterPureCancel).code, 'ok');

    // 未确认释控的中止仍必须触发需复检
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R10',
      host: '192.0.2.10',
      inspectionId: 'insp-1',
      record: makeRemoteRecord('exec-cancel-unsafe', [14], {
        verdict: 'aborted',
        softwareStatus: 'aborted',
        stoppedSafely: false,
        cancelled: true,
        cancelState: 'executor_stopped',
        controlReleased: false,
        errors: ['CANCELLED', 'CONTROL_NOT_RELEASED'],
        observation: {}
      })
    });

    const robotAfterUnsafe = fleetRegistry.get(tmp, 'R10');
    assert.deepEqual(robotAfterUnsafe.lastMotion.recheckJointIds, [14]);
    assert.equal(robotAfterUnsafe.lastMotion.verdict, 'recheck');
    assert.equal(fleetRegistry.computeRobotStatus(robotAfterUnsafe).code, 'warn');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('按关节人工确认正常、撤销、新实机测试覆盖、200 条截断保护与禁止 observe 改写', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-manual-pass-'));
  try {
    fleetRegistry.upsert(tmp, { id: 'R20', name: '二十号机', host: '192.0.2.20' });
    fleetRegistry.updateSelfcheck(tmp, 'R20', { status: 'ok', summary: { ok: 12, warn: 0, fail: 0, unknown: 0 } });

    // J14、J15 检出运动异常
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R20',
      host: '192.0.2.20',
      inspectionId: 'insp-mp',
      record: makeRemoteRecord('exec-bad', [14, 15], {
        verdict: 'abnormal',
        softwareStatus: 'abnormal',
        observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
      })
    });

    // 静态自检 ok 不能掩盖运动异常
    let listOut = fleetRegistry.list(tmp);
    assert.equal(listOut.robots[0].effectiveStatus.code, 'fail');
    assert.equal(listOut.summary.fail, 1);
    assert.equal(listOut.summary.healthy, 0);

    // 仅人工确认 J15 正常，J14 仍保持异常
    const mp = acceptanceReport.recordManualJointPass(tmp, { robotId: 'R20', passJointIds: [15] });
    assert.deepEqual(mp.passedJointIds, [15]);
    assert.deepEqual(mp.robot.lastMotion.abnormalJointIds, [14]);
    assert.deepEqual(mp.robot.lastMotion.manualPassedJointIds, [15]);

    // observe 不允许改写 manual_pass
    assert.throws(
      () => acceptanceReport.updatePersistedObservation(tmp, {
        executionId: mp.entry.executionId,
        observation: { physicalMotionMatchesPreview: false, directionCorrect: false },
        evaluation: { verdict: 'abnormal', triage: 'suspected_device', reasons: [] }
      }),
      (err) => err && err.code === 'MANUAL_PASS_IMMUTABLE'
    );

    // 隔离 J14 后重算 lastMotion，异常消除变为局部受限
    fleetRegistry.upsert(tmp, { id: 'R20', host: '192.0.2.20', disabledJointIds: [14] });
    acceptanceReport.syncRobotMotionSummary(tmp, 'R20');
    listOut = fleetRegistry.list(tmp);
    assert.equal(listOut.robots[0].effectiveStatus.code, 'limited');
    assert.equal(listOut.summary.fail, 0);
    assert.equal(listOut.summary.limited, 1);

    // 撤销 J15 的人工确认 -> J15 回到原先异常状态
    acceptanceReport.recordManualJointPass(tmp, { robotId: 'R20', revokeJointIds: [15] });
    const afterRevoke = fleetRegistry.get(tmp, 'R20');
    assert.deepEqual(afterRevoke.lastMotion.manualPassedJointIds, []);
    assert.ok(afterRevoke.lastMotion.abnormalJointIds.includes(15));

    // 重新人工确认 J15，超过 200 条执行时仍保留活跃批次 manual_pass
    acceptanceReport.recordManualJointPass(tmp, { robotId: 'R20', passJointIds: [15] });
    for (let i = 0; i < 205; i += 1) {
      acceptanceReport.recordExecution(tmp, {
        robotId: 'R20',
        host: '192.0.2.20',
        inspectionId: 'insp-mp',
        record: makeRemoteRecord(`exec-pad-${i}`, [21], { verdict: 'pass', softwareStatus: 'ok' })
      });
    }
    const afterPad = fleetRegistry.get(tmp, 'R20');
    assert.ok(afterPad.lastMotion.manualPassedJointIds.includes(15), '活跃批次 manual_pass 不可被 200 条截断挤掉');

    // 随后用新的实机异常测试覆盖 J15 的人工确认
    assert.deepEqual(fleetRegistry.get(tmp, 'R20').lastMotion.abnormalJointIds, []);
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R20',
      host: '192.0.2.20',
      inspectionId: 'insp-mp',
      record: makeRemoteRecord('exec-retest-bad', [15], { verdict: 'abnormal', softwareStatus: 'abnormal' })
    });
    assert.deepEqual(fleetRegistry.get(tmp, 'R20').lastMotion.abnormalJointIds, [15]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('保修单原话故障、前缀防误删（R1 vs R1-A）与仅保留最新版报告', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-report-latest-'));
  try {
    fleetRegistry.upsert(tmp, { id: 'R1', name: '一号机', host: '192.0.2.1', manualFaultNote: '下巴相机松动，线束接触不良' });
    fleetRegistry.upsert(tmp, { id: 'R1-A', name: '一A机', host: '192.0.2.11' });
    fleetRegistry.updateSelfcheck(tmp, 'R1', { status: 'ok', summary: { ok: 12, warn: 0, fail: 0, unknown: 0 } });
    fleetRegistry.updateSelfcheck(tmp, 'R1-A', { status: 'ok', summary: { ok: 12, warn: 0, fail: 0, unknown: 0 } });

    // 预置旧版时间戳报告与多机对比报告
    const fleetDir = path.join(tmp, 'reports', 'fleet');
    fs.mkdirSync(fleetDir, { recursive: true });
    const legacyR1 = path.join(fleetDir, 'acceptance-R1-insp1-2026-01-01-aaaa.md');
    const legacyR1A = path.join(fleetDir, 'acceptance-R1-A-insp1-2026-01-01-bbbb.md');
    const compareFile = path.join(fleetDir, 'compare-abc.md');
    fs.writeFileSync(legacyR1, '# Roban 单机综合验收报告 · R1\nold\n', 'utf8');
    fs.writeFileSync(legacyR1A, '# Roban 单机综合验收报告 · R1-A\nkeep\n', 'utf8');
    fs.writeFileSync(compareFile, '# 多机对比\nkeep\n', 'utf8');

    const rep = acceptanceReport.generateAcceptanceReport(tmp, { robotId: 'R1' });
    assert.equal(rep.reportPath, 'reports/fleet/acceptance-R1.md');
    assert.equal(rep.overallStatus, '建议报修换机');
    assert.ok(rep.markdown.includes('下巴相机松动，线束接触不良'));

    // R1 旧报告应被清理，但 R1-A 与 compare 报告绝不能误删
    assert.equal(fs.existsSync(legacyR1), false);
    assert.equal(fs.existsSync(legacyR1A), true);
    assert.equal(fs.existsSync(compareFile), true);

    // 汇总与导出均体现 manualFaultNote
    const listed = fleetRegistry.list(tmp);
    const r1 = listed.robots.find((r) => r.id === 'R1');
    const r1a = listed.robots.find((r) => r.id === 'R1-A');
    assert.equal(r1.effectiveStatus.code, 'fail');
    assert.equal(r1a.effectiveStatus.code, 'ok');
    assert.equal(r1a.effectiveStatus.label, '自检通过');
    assert.equal(listed.summary.fail, 1);
    assert.equal(listed.summary.healthy, 1);
    assert.equal(listed.summary.withManualFault, 1);
    assert.ok(fleetRegistry.exportLedgerMarkdown(tmp).includes('下巴相机松动，线束接触不良'));
    assert.ok(fleetRegistry.exportLedgerCsv(tmp).includes('下巴相机松动，线束接触不良'));

    // 清空故障原话后恢复正常
    fleetRegistry.upsert(tmp, { id: 'R1', host: '192.0.2.1', manualFaultNote: '' });
    assert.equal(fleetRegistry.list(tmp).robots.find((r) => r.id === 'R1').effectiveStatus.code, 'ok');

    // 历史批次调用 generateAcceptanceReport / syncRobotMotionSummary 绝不覆写活跃批次或返回活跃报告路径
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R1',
      host: '192.0.2.1',
      inspectionId: 'insp-old',
      record: makeRemoteRecord('exec-old-1', [21], { verdict: 'pass', softwareStatus: 'ok' })
    });
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R1',
      host: '192.0.2.1',
      inspectionId: 'insp-new',
      record: makeRemoteRecord('exec-new-1', [21], { verdict: 'abnormal', softwareStatus: 'abnormal' })
    });
    acceptanceReport.generateAcceptanceReport(tmp, { robotId: 'R1', inspectionId: 'insp-new' });
    const oldRep = acceptanceReport.generateAcceptanceReport(tmp, { robotId: 'R1', inspectionId: 'insp-old' });
    assert.equal(oldRep.reportPath, null, '历史批次报告不得误返回活跃批次固定路径');
    acceptanceReport.syncRobotMotionSummary(tmp, 'R1', { inspectionId: 'insp-old' });
    assert.equal(fleetRegistry.get(tmp, 'R1').lastMotion.inspectionId, 'insp-new', '历史批次 syncRobotMotionSummary 不得覆写活跃台账');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP API：/api/fleet/robot/manual-pass、编辑自动重算 lastMotion 与 onlyUntouchedConnected 保护 manualFaultNote', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-fleet-api-'));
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
  const reqJson = (base, method, p, body) => new Promise((resolve, reject) => {
    const u = new URL(p, base);
    const data = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(u, {
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

  try {
    const urlBase = await new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d.toString();
        const line = buf.split('\n')[0];
        if (line && line.startsWith('{')) resolve(JSON.parse(line).url);
      });
      child.on('exit', (code) => reject(new Error(`server exited ${code}`)));
    });

    // 1) 创建设备并写入一条 J14 异常执行
    const createRes = await reqJson(urlBase, 'POST', '/api/fleet/robot', {
      id: 'R30', host: '192.0.2.30', name: '三十号机', source: 'connected', manualFaultNote: '电池电压不稳'
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.body.fleet.summary.fail, 1);
    assert.equal(createRes.body.fleet.summary.checked, 0, '未体检设备仅填保修原话不得虚增已检计数');

    // 1b) manual-pass 非法参数校验（非数组或交集均返回 400）
    const badType = await reqJson(urlBase, 'POST', '/api/fleet/robot/manual-pass', {
      robotId: 'R30', passJointIds: '15'
    });
    assert.equal(badType.status, 400);
    const badOverlap = await reqJson(urlBase, 'POST', '/api/fleet/robot/manual-pass', {
      robotId: 'R30', passJointIds: [15], revokeJointIds: [15]
    });
    assert.equal(badOverlap.status, 400);

    // 2) onlyUntouchedConnected=1 不得删除含 manualFaultNote 的自动记住设备
    const delGuard = await reqJson(urlBase, 'DELETE', '/api/fleet/robot?id=R30&onlyUntouchedConnected=1');
    assert.equal(delGuard.status, 200);
    assert.equal(delGuard.body.skipped, true);

    // 3) 写入异常关节并通过 /api/fleet/robot/manual-pass 人工确认通过
    acceptanceReport.recordExecution(tmpData, {
      robotId: 'R30',
      host: '192.0.2.30',
      inspectionId: 'insp-api',
      record: makeRemoteRecord('exec-api-bad', [14, 15], { verdict: 'abnormal', softwareStatus: 'abnormal' })
    });
    const mpRes = await reqJson(urlBase, 'POST', '/api/fleet/robot/manual-pass', {
      robotId: 'R30',
      passJointIds: [15]
    });
    assert.equal(mpRes.status, 200);
    assert.deepEqual(mpRes.body.robot.lastMotion.manualPassedJointIds, [15]);
    assert.deepEqual(mpRes.body.robot.lastMotion.abnormalJointIds, [14]);

    // 4) 编辑隔离 J14 并清空整机故障 -> 自动重算 lastMotion，返回最新 summary
    const editRes = await reqJson(urlBase, 'POST', '/api/fleet/robot', {
      id: 'R30', host: '192.0.2.30', disabledJointIds: [14], manualFaultNote: ''
    });
    assert.equal(editRes.status, 200);
    assert.deepEqual(editRes.body.robot.lastMotion.abnormalJointIds, []);
    assert.equal(editRes.body.fleet.summary.fail, 0);
    assert.equal(editRes.body.fleet.summary.limited, 1);

    // 5) 生成/查看单机报告并返回 fleet
    const repRes = await reqJson(urlBase, 'POST', '/api/fleet/report', { robotId: 'R30' });
    assert.equal(repRes.status, 200);
    assert.equal(repRes.body.reportPath, 'reports/fleet/acceptance-R30.md');
    assert.ok(repRes.body.fleet && repRes.body.fleet.summary);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('机型 UNKNOWN 自动清理覆写、Roban 2.0 BodyHub 节点兼容与综合报告表格格式化', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-model-sc-'));
  try {
    // 1) UNKNOWN 不写入 model，已有旧 UNKNOWN 在识别到 Roban 1.0 时自动覆盖
    fleetRegistry.upsert(tmp, { id: 'R1', name: '一号机', host: '192.0.2.1', model: 'UNKNOWN' });
    assert.equal(fleetRegistry.get(tmp, 'R1').model, '');
    // 模拟历史磁盘残留 "UNKNOWN"
    const rawFile = path.join(tmp, 'fleet', 'robots.json');
    const rawJson = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
    rawJson.robots[0].model = 'UNKNOWN';
    fs.writeFileSync(rawFile, JSON.stringify(rawJson, null, 2), 'utf8');

    fleetRegistry.updateSelfcheck(tmp, 'R1', {
      status: 'fail',
      hostname: 'lemon-NUC8i3BEH',
      robotModel: 'Roban 1.0',
      summary: { ok: 30, warn: 1, fail: 1, unknown: 3 },
      reportPath: 'reports/fleet/selfcheck/R1.md'
    });
    assert.equal(fleetRegistry.get(tmp, 'R1').model, 'Roban 1.0');

    // 离线 UNKNOWN 绝不覆盖已有有效机型
    fleetRegistry.updateSelfcheck(tmp, 'R1', {
      status: 'unreachable',
      robotModel: 'UNKNOWN',
      summary: { ok: 0, warn: 0, fail: 1, unknown: 1 },
      reportPath: 'reports/fleet/selfcheck/R1.md'
    });
    assert.equal(fleetRegistry.get(tmp, 'R1').model, 'Roban 1.0');

    // 2) 自检高亮提取必须读 3 列真实检查表（如 81°C），跳过 4 列官方建议表，且清理旧顶层自检但保留 R1-A
    const scDir = path.join(tmp, 'reports', 'fleet', 'selfcheck');
    fs.mkdirSync(scDir, { recursive: true });
    fs.writeFileSync(path.join(scDir, 'R1.md'), [
      '# Roban 自检报告',
      '',
      '- 机器人编号：R1',
      '',
      '## 检查项',
      '',
      '| 状态 | 检查 | 说明 |',
      '|---|---|---|',
      '| OK | ssh | SSH 连接正常 |',
      '| UNKNOWN | battery_voltage | 电池话题未收到数据 |',
      '| WARN | servo_bus_errors | rosout 中 dxlBulkRead 错误 43 次 |',
      '| FAIL | servo_temperature | 舵机最高温度 81°C \\| 超过 70°C |',
      '',
      '## 官方对照',
      '',
      '| 检查项 | 状态 | 官方出处 | 官方建议（人工） |',
      '|---|---|---|---|',
      '| servo_temperature | FAIL | 《使用入门》 p.7 | 温度 0 是无读数不是 0°C |',
      ''
    ].join('\n'), 'utf8');
    const fleetDir = path.join(tmp, 'reports', 'fleet');
    const legacyScR1 = path.join(fleetDir, 'roban-selfcheck-R1-2026-12-31T01-00-00-abc123.md');
    const legacyScR1A = path.join(fleetDir, 'roban-selfcheck-R1-A-2026-12-31T01-00-00-def456.md');
    fs.writeFileSync(legacyScR1, '# Roban 自检报告\n\n- 机器人编号：R1\n', 'utf8');
    fs.writeFileSync(legacyScR1A, '# Roban 自检报告\n\n- 机器人编号：R1-A\n', 'utf8');

    // 补一条 21 轴人工确认与一条无 postState 字段的中止记录，检查格式无 undefined 与长轴串压缩
    acceptanceReport.recordExecution(tmp, {
      robotId: 'R1',
      host: '192.0.2.1',
      inspectionId: 'insp-fmt',
      record: {
        ...makeRemoteRecord('exec-empty-post', [21, 22], { verdict: 'aborted', softwareStatus: 'aborted', stoppedSafely: false, controlReleased: false, errors: ['TIMEOUT'], observation: {} }),
        result: { stoppedSafely: false, errors: ['TIMEOUT'], postState: {} }
      }
    });
    acceptanceReport.recordManualJointPass(tmp, {
      robotId: 'R1',
      passJointIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20, 21, 22]
    });

    const rep = acceptanceReport.generateAcceptanceReport(tmp, { robotId: 'R1', inspectionId: 'insp-fmt' });
    assert.ok(rep.markdown.includes('舵机最高温度 81°C \\| 超过 70°C'), '静态告警应展示含转义竖线的真实测量值');
    assert.ok(rep.markdown.includes('### 静态自检告警与异常项'), '应保留告警与异常项突出表格');
    assert.ok(rep.markdown.includes('### 静态自检完整检查项（共 4 项）'), '应嵌入静态自检完整检查项汇总表');
    assert.ok(rep.markdown.includes('| ssh | OK | SSH 连接正常 |'), '完整检查项表应包含 OK 项');
    assert.ok(rep.markdown.includes('| battery_voltage | UNKNOWN | 电池话题未收到数据 |'), '完整检查项表应包含 UNKNOWN 项');
    const fullTableIdx = rep.markdown.indexOf('### 静态自检完整检查项（共 4 项）');
    const fullTableSlice = rep.markdown.slice(fullTableIdx);
    const idxFail = fullTableSlice.indexOf('| servo_temperature | FAIL |');
    const idxWarn = fullTableSlice.indexOf('| servo_bus_errors | WARN |');
    const idxUnknown = fullTableSlice.indexOf('| battery_voltage | UNKNOWN |');
    const idxOk = fullTableSlice.indexOf('| ssh | OK |');
    assert.ok(
      idxFail >= 0 && idxFail < idxWarn && idxWarn < idxUnknown && idxUnknown < idxOk,
      '完整检查项表应按 FAIL -> WARN -> UNKNOWN -> OK 排序'
    );
    assert.ok(!rep.markdown.includes('《使用入门》'), '不应把 4 列官方建议表错列塞入静态告警或完整检查表');
    assert.ok(!rep.markdown.includes('undefined'), '报告不得出现 undefined');
    assert.ok(rep.markdown.includes('- **机型**：Roban 1.0'), '报告应显示正确机型 Roban 1.0');
    assert.ok(!rep.markdown.includes('**机型**：UNKNOWN'), '报告机型不得为 UNKNOWN');
    assert.ok(rep.markdown.includes('J1–J13、J15–J22（共 21 轴）'), '多轴应紧凑区间展示');
    assert.equal(fs.existsSync(legacyScR1), false, '同机旧顶层自检报告应被清理');
    assert.equal(fs.existsSync(legacyScR1A), true, '不同编号 R1-A 旧自检绝不可误删');

    // 3) Roban 2.0 BodyHub 节点兼容：/BodyHubNode 或 bodyhubState=preReady + services>0 不误报，真正缺失仍报 FAIL
    const nodesNoNew = selfcheck.EXPECTED_NODES.filter((n) => n !== '/BodyHubNodeNew');
    const baseProbe = {
      sshOk: true, rosMaster: 'OK', uptimeSeconds: 3600,
      jointCount: 22, servoScanRaw: '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]',
      servoScanIds: Array.from({ length: 22 }, (_, i) => i + 1),
      temperatures: Array(22).fill(45), realsenseNode: 'OK', chinCameraNode: 'OK', usbCam: 'OK', usbServo: 'OK',
      rates: { cameraColor: 30, chinCamera: 15, battery: 20 },
      battery: { voltage: 12.1 },
      logs: { dxlBulkReadErrors: 0, deadProcesses: [] }
    };
    const r2OkByName = selfcheck.evaluate({
      ...baseProbe,
      nodes: [...nodesNoNew, '/BodyHubNode'],
      bodyhubState: 'preReady', bodyhubServices: 12
    }).checks.find((c) => c.id === 'expected_nodes');
    assert.equal(r2OkByName.status, 'ok');

    const r2OkByService = selfcheck.evaluate({
      ...baseProbe,
      nodes: nodesNoNew,
      bodyhubState: 'preReady', bodyhubServices: 12
    }).checks.find((c) => c.id === 'expected_nodes');
    assert.equal(r2OkByService.status, 'ok');

    const bodyhubDead = selfcheck.evaluate({
      ...baseProbe,
      nodes: [...nodesNoNew, '/bodyhub_client'],
      bodyhubState: 'UNKNOWN', bodyhubServices: 0, jointCount: 0
    }).checks.find((c) => c.id === 'expected_nodes');
    assert.equal(bodyhubDead.status, 'fail', '仅有辅助节点 /bodyhub_client 且服务不可用时仍应判 FAIL');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('对话一键自检 lifecycle 自动登记台账、落盘静态明细与同模板综合验收报告，并保留历史运动汇总与脱敏口径', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-lifecycle-sc-'));
  const script = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const { handleAdapterEvent } = require(${JSON.stringify(path.join(repoRoot, 'client', 'server', 'runs', 'lifecycle.js'))});
    const fleetRegistry = require(${JSON.stringify(path.join(repoRoot, 'skills', 'fleet-registry.js'))});
    const acceptanceReport = require(${JSON.stringify(path.join(repoRoot, 'skills', 'acceptance-report.js'))});
    const { listReports } = require(${JSON.stringify(path.join(repoRoot, 'client', 'server', 'artifacts.js'))});
    const dataRoot = process.env.ROBAN_DATA_DIR;

    // 1) 未登记直连机器跑对话 selfcheck（按 summarizeProbe 真实契约仅含 hostname，不含 probe.host/ip）
    const run1 = {
      id: 'run-sc-auto-1',
      demo: false,
      robot: { host: '192.0.2.77', user: 'lemon', port: 22 },
      settings: {},
      events: [],
      clients: new Set(),
      result: null
    };
    const ev1 = {
      type: 'result',
      data: {
        probe: { sshOk: true, hostname: 'roban-77', robotModel: 'Roban 2.0' },
        checks: [
          { id: 'ssh', status: 'ok', detail: 'SSH 连接正常' },
          { id: 'servo_temperature', status: 'warn', detail: '最高温度 62°C' }
        ],
        summary: { ok: 1, warn: 1, fail: 0, unknown: 0 },
        reportPath: null
      }
    };
    handleAdapterEvent(run1, ev1);

    const bot = fleetRegistry.findByHost(dataRoot, '192.0.2.77');
    assert.ok(bot && bot.id, '未登记机器应自动登记进台账');
    assert.equal(bot.model, 'Roban 2.0');
    assert.equal(bot.lastSelfcheck.hostname, 'roban-77', '必须兼容 summarizeProbe() 的 hostname 字段');
    assert.equal(bot.lastSelfcheck.reportPath, 'reports/fleet/selfcheck/' + bot.id + '.md');
    const scMd1 = fs.readFileSync(path.join(dataRoot, bot.lastSelfcheck.reportPath), 'utf8');
    assert.ok(scMd1.includes('roban-77') && scMd1.includes('192.0.2.77'), '静态明细头部应保留主机名与 IP，不得退化为 unknown');
    assert.ok(run1.result.acceptanceReport && run1.result.acceptanceReport.reportPath === 'reports/fleet/acceptance-' + bot.id + '.md');
    assert.equal(run1.result.fleetRobotId, bot.id);
    const accMd1 = fs.readFileSync(path.join(dataRoot, run1.result.acceptanceReport.reportPath), 'utf8');
    assert.ok(accMd1.includes('- **主机名**：roban-77'));
    assert.ok(accMd1.includes('### 静态自检告警与异常项'));
    assert.ok(accMd1.includes('### 静态自检完整检查项（共 2 项）'));
    assert.ok(accMd1.includes('| ssh | OK | SSH 连接正常 |'));
    assert.ok(listReports().some((r) => r.id === 'reports/fleet/acceptance-' + bot.id + '.md'), '报告页列表应立即可见该综合验收报告');

    // 2) 写入一条运动执行记录后，再次跑对话 selfcheck -> 保留已有运动汇总且不冲掉 reportPath，并校验 preserveRobotIdentity=false 全量脱敏
    acceptanceReport.recordExecution(dataRoot, {
      robotId: bot.id,
      host: '192.0.2.77',
      inspectionId: 'insp-keep-motion',
      record: {
        executionId: 'exec-keep-1',
        testId: 'CP-HEAD-SWEEP',
        mode: 'remote',
        startedAt: '2026-12-31T01:00:00.000Z',
        finishedAt: '2026-12-31T01:00:04.000Z',
        durationMs: 4000,
        testCase: { testId: 'CP-HEAD-SWEEP', jointIds: [21, 22] },
        result: { stoppedSafely: true, controlReleased: true, errors: [], postState: { status: 'preReady', masterId: 0 }, maxTemperature: 44 },
        evaluation: { verdict: 'pass', softwareStatus: 'pass', jointMetrics: [{ id: 21, maxAbsErrorDeg: 0.2, returnErrorDeg: 0.1 }, { id: 22, maxAbsErrorDeg: 0.2, returnErrorDeg: 0.1 }] },
        observation: { physicalMotionMatchesPreview: true, directionCorrect: true }
      }
    });
    const run2 = {
      id: 'run-sc-auto-2',
      demo: false,
      robot: { host: '192.0.2.77', user: 'lemon', port: 22 },
      settings: { preserveRobotIdentity: false },
      events: [],
      clients: new Set(),
      result: null
    };
    const ev2 = {
      type: 'result',
      data: {
        probe: { sshOk: true, hostname: 'roban-77', robotModel: 'UNKNOWN' },
        checks: [{ id: 'ssh', status: 'ok', detail: 'SSH 连接正常' }],
        summary: { ok: 1, warn: 0, fail: 0, unknown: 0 },
        reportPath: null
      }
    };
    handleAdapterEvent(run2, ev2);
    const botAfter = fleetRegistry.findByHost(dataRoot, '192.0.2.77');
    assert.equal(botAfter.model, 'Roban 2.0', 'UNKNOWN 不得覆盖已有有效机型');
    assert.equal(botAfter.lastSelfcheck.hostname, 'roban-77');
    assert.equal(botAfter.lastSelfcheck.reportPath, 'reports/fleet/selfcheck/' + bot.id + '.md');
    assert.equal(run2.result.acceptanceReport.host, null, 'preserveRobotIdentity=false 时 acceptanceReport.host 必须脱敏');
    const accMd2 = fs.readFileSync(path.join(dataRoot, run2.result.acceptanceReport.reportPath), 'utf8');
    assert.ok(accMd2.includes('CP-HEAD-SWEEP'), '阶段一落盘应顺带保留台账已有最新运动记录');
    assert.ok(!accMd2.includes('192.0.2.77'), 'preserveRobotIdentity=false 时综合报告必须脱敏 IP');
    const scMd2 = fs.readFileSync(path.join(dataRoot, botAfter.lastSelfcheck.reportPath), 'utf8');
    assert.ok(!scMd2.includes('192.0.2.77'), 'preserveRobotIdentity=false 时静态明细也必须脱敏 IP');
  `;
  const { execFileSync } = require('node:child_process');
  try {
    execFileSync(process.execPath, ['-e', script], {
      cwd: repoRoot,
      env: { ...process.env, ROBAN_DATA_DIR: tmpData },
      stdio: 'pipe'
    });
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
