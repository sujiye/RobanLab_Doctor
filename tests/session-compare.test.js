'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compareChecks, buildComparison } = require('../workflow/session-compare.js');

function checks(pairs) {
  return pairs.map(([id, status, detail]) => ({ id, status, ...(detail === undefined ? {} : { detail }) }));
}

test('compareChecks：ok / isolated / common / unknown / missing 判定与检查项顺序', () => {
  const samples = [
    {
      id: 'robot-1', probe: { sshOk: true },
      checks: checks([
        ['alpha', 'ok'], ['beta', 'warn'], ['gamma', 'fail'],
        ['delta', 'ok'], ['eps', 'ok'], ['zeta', 'unknown']
      ])
    },
    {
      id: 'robot-2', probe: { sshOk: true },
      checks: checks([
        ['beta', 'ok'], ['alpha', 'ok'], ['gamma', 'fail'],
        ['eps', 'missing-status'], ['zeta', 'ok'], ['eta', 'warn']
      ])
    }
  ];
  const rows = compareChecks(samples);
  // 先按第一个样本的检查顺序，再追加其它样本出现的新 id
  assert.deepEqual(rows.map((r) => r.id), ['alpha', 'beta', 'gamma', 'delta', 'eps', 'zeta', 'eta']);

  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.alpha.verdict, 'ok');
  assert.deepEqual(byId.alpha.affected, []);
  assert.deepEqual(byId.alpha.values, ['ok', 'ok']);

  assert.equal(byId.beta.verdict, 'isolated');
  assert.deepEqual(byId.beta.affected, ['robot-1']);
  assert.deepEqual(byId.beta.values, ['warn', 'ok']);

  // 全部样本同项 fail → common
  assert.equal(byId.gamma.verdict, 'common');
  assert.deepEqual(byId.gamma.affected, ['robot-1', 'robot-2']);

  // 某样本缺失该检查（missing 不是合法状态）→ unknown
  assert.equal(byId.delta.verdict, 'unknown');
  assert.deepEqual(byId.delta.values, ['ok', 'missing']);

  // 非 ok/warn/fail 的状态 → unknown
  assert.equal(byId.eps.verdict, 'unknown');
  assert.equal(byId.zeta.verdict, 'unknown');
  // 新出现的检查项在另一台缺失 → unknown
  assert.equal(byId.eta.verdict, 'unknown');
  assert.deepEqual(byId.eta.values, ['missing', 'warn']);
});

test('compareChecks：任一样本离线（sshOk !== true）时所有行都是 unknown', () => {
  const samples = [
    { id: 'robot-1', probe: { sshOk: true }, checks: checks([['cpu', 'ok'], ['camera', 'fail']]) },
    { id: 'robot-2', probe: { sshOk: false }, checks: [] }
  ];
  const rows = compareChecks(samples);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.verdict, 'unknown');
    assert.deepEqual(row.values, row.id === 'cpu' ? ['ok', 'missing'] : ['fail', 'missing']);
  }
  // 缺失 probe 也视为离线
  const rows2 = compareChecks([
    { id: 'robot-1', probe: { sshOk: true }, checks: checks([['cpu', 'ok']]) },
    { id: 'robot-2', checks: checks([['cpu', 'ok']]) }
  ]);
  assert.equal(rows2[0].verdict, 'unknown');
});

test('compareChecks：单样本与空输入', () => {
  assert.deepEqual(compareChecks([]), []);
  const singleOk = compareChecks([{ id: 'robot-1', probe: { sshOk: true }, checks: checks([['a', 'ok']]) }]);
  assert.equal(singleOk[0].verdict, 'ok');
  const singleFail = compareChecks([{ id: 'robot-1', probe: { sshOk: true }, checks: checks([['a', 'warn']]) }]);
  assert.equal(singleFail[0].verdict, 'common');
});

function makeSamples() {
  return [
    {
      id: 'robot-1',
      probe: { sshOk: true, robotModel: 'Roban 1.0', bodyhubState: 'preReady', masterId: 0 },
      checks: checks([
        ['system.boot', 'ok', '开机 300s'],
        ['camera_chin', 'ok', '下巴相机节点正常'],
        ['ros_master', 'ok', 'ROS master 正常'],
        ['joint_temp', 'ok', '温度正常'],
        ['battery_voltage', 'warn', '电池电压偏低'],
        ['disk_usage', 'ok', '磁盘充足']
      ]),
      plans: [
        { title: '重启下巴相机节点', status: 'ready' },
        { title: '人工检查电池', status: 'manual' }
      ]
    },
    {
      id: 'robot-2',
      probe: { sshOk: true, robotModel: 'Roban 1.0', bodyhubState: 'preReady', masterId: 0 },
      checks: checks([
        ['camera_chin', 'fail', 'x'.repeat(400)],
        ['ros_master', 'ok', 'ROS master 正常'],
        ['joint_temp', 'ok', '温度正常'],
        ['battery_voltage', 'fail', '电池电压过低'],
        ['disk_usage', 'ok', '磁盘充足']
      ]),
      plans: [
        { title: '重启下巴相机节点', status: 'ready' },
        { title: '更换电池', status: 'ready' },
        { title: '复检', status: 'pending' }
      ]
    }
  ];
}

test('buildComparison：robots 摘要、isolated/common/unknown、details 截断与差异字段', () => {
  const result = buildComparison({ samples: makeSamples(), focus: '' });
  assert.equal(result.focus, null);
  assert.equal(result.robots.length, 2);
  assert.deepEqual(result.robots.map((r) => r.alias), ['robot-1', 'robot-2']);
  assert.equal(result.robots[0].online, true);
  assert.equal(result.robots[0].robotModel, 'Roban 1.0');
  assert.equal(result.robots[0].bodyhubState, 'preReady');
  assert.equal(result.robots[0].masterId, 0);
  assert.deepEqual(result.robots[0].summary, { ok: 5, warn: 1, fail: 0, unknown: 0, total: 6 });
  assert.deepEqual(result.robots[1].summary, { ok: 3, warn: 0, fail: 2, unknown: 0, total: 5 });
  // 元数据相同 → differences 为空
  assert.deepEqual(result.differences, {});

  // 矩阵行只保留精简字段
  for (const row of result.matrix) {
    assert.deepEqual(Object.keys(row).sort(), ['affected', 'id', 'values', 'verdict']);
  }
  const isolated = result.isolated.find((row) => row.id === 'camera_chin');
  assert.ok(isolated, 'camera_chin 应为 isolated');
  assert.deepEqual(isolated.affected, ['robot-2']);
  assert.equal(isolated.details.length, 1);
  assert.equal(isolated.details[0].alias, 'robot-2');
  assert.equal(isolated.details[0].status, 'fail');
  assert.equal(isolated.details[0].detail.length, 300);
  assert.equal(isolated.details[0].detail, 'x'.repeat(300));

  // battery_voltage 两台都异常（robot-1 warn / robot-2 fail）→ common，不应出现在 isolated
  assert.equal(result.isolated.some((row) => row.id === 'battery_voltage'), false);

  const common = result.common.find((row) => row.id === 'battery_voltage');
  assert.ok(common, 'battery_voltage 两台都非 ok → common');
  assert.deepEqual(Object.keys(common).sort(), ['id', 'values']);
  assert.deepEqual(common.values, ['warn', 'fail']);

  // system.boot 只出现在 robot-1 → unknown（robot-2 missing）
  assert.ok(result.unknownIds.includes('system.boot'));
  assert.equal(result.okCount, 3); // ros_master / joint_temp / disk_usage
  assert.ok(Array.isArray(result.matrix));
});

test('buildComparison：isolated 中全部样本均异常不会出现（common 优先），且 details 只列异常样本', () => {
  const result = buildComparison({ samples: makeSamples() });
  assert.equal(result.isolated.some((row) => row.id === 'battery_voltage'), false);
  const camera = result.isolated.find((row) => row.id === 'camera_chin');
  assert.equal(camera.details.length, 1);
  assert.equal(camera.details[0].alias, 'robot-2');
  assert.notEqual(camera.details[0].alias, 'robot-1');
});

test('buildComparison：离线样本 → robots.online false 且相关行为 unknown；元数据差异写入 differences', () => {
  const samples = [
    {
      id: 'robot-1',
      probe: { sshOk: true, robotModel: 'Roban 1.0', bodyhubState: 'preReady', masterId: 0 },
      checks: checks([['camera_chin', 'ok', '相机正常']]),
      plans: []
    },
    {
      id: 'robot-2',
      probe: { sshOk: false },
      checks: [],
      plans: []
    },
    {
      id: 'robot-3',
      probe: { sshOk: true, robotModel: 'Roban 2.0', bodyhubState: 'running', masterId: 1 },
      checks: checks([['camera_chin', 'fail', '相机离线']]),
      plans: []
    }
  ];
  const result = buildComparison({ samples });
  assert.deepEqual(result.robots.map((r) => r.online), [true, false, true]);
  assert.deepEqual(result.robots.map((r) => r.robotModel), ['Roban 1.0', 'UNKNOWN', 'Roban 2.0']);
  assert.deepEqual(result.robots[1].summary, { ok: 0, warn: 0, fail: 0, unknown: 0, total: 0 });
  assert.deepEqual(result.robots[1].bodyhubState, null);
  assert.deepEqual(result.robots[1].masterId, null);
  // 离线样本让 camera_chin 行无法判定
  assert.deepEqual(result.unknownIds, ['camera_chin']);
  assert.equal(result.isolated.length, 0);
  assert.deepEqual(result.differences.robotModel, [
    { alias: 'robot-1', value: 'Roban 1.0' },
    { alias: 'robot-2', value: 'UNKNOWN' },
    { alias: 'robot-3', value: 'Roban 2.0' }
  ]);
  assert.deepEqual(result.differences.bodyhubState, [
    { alias: 'robot-1', value: 'preReady' },
    { alias: 'robot-2', value: null },
    { alias: 'robot-3', value: 'running' }
  ]);
  assert.deepEqual(result.differences.masterId, [
    { alias: 'robot-1', value: 0 },
    { alias: 'robot-2', value: null },
    { alias: 'robot-3', value: 1 }
  ]);
  // 无差异字段不出现
  const same = buildComparison({
    samples: [
      { id: 'robot-1', probe: { sshOk: true, robotModel: 'Roban 1.0' }, checks: [], plans: [] },
      { id: 'robot-2', probe: { sshOk: true, robotModel: 'Roban 1.0' }, checks: [], plans: [] }
    ]
  });
  assert.deepEqual(same.differences, {});
});

test('buildComparison：focus 命中行排最前，其余非 ok 行优先，最后 ok 行', () => {
  const samples = [
    {
      id: 'robot-1',
      probe: { sshOk: true },
      checks: checks([
        ['audio', 'ok', '音频节点正常'],
        ['camera_chin', 'ok', '下巴相机正常'],
        ['joint_temp', 'ok', '关节温度正常'],
        ['servo_scan', 'warn', '舵机扫描告警']
      ])
    },
    {
      id: 'robot-2',
      probe: { sshOk: true },
      checks: checks([
        ['audio', 'ok', '音频节点正常'],
        ['camera_chin', 'fail', '相机黑屏'],
        ['joint_temp', 'ok', '关节温度正常'],
        ['servo_scan', 'ok', '舵机扫描正常']
      ])
    }
  ];
  const result = buildComparison({ samples, focus: '相机' });
  assert.equal(result.focus, '相机');
  const ids = result.matrix.map((row) => row.id);
  // camera_chin 命中 focus（非 ok）排第一；servo_scan 非 ok 第二；其余 ok 保持原顺序
  assert.equal(ids[0], 'camera_chin');
  assert.equal(ids[1], 'servo_scan');
  assert.deepEqual(ids.slice(2), ['audio', 'joint_temp']);
  // focus 命中即使该行为 ok，也排在非 ok 行之前
  const okFocus = buildComparison({ samples, focus: '关节温度' });
  assert.equal(okFocus.matrix[0].id, 'joint_temp');
  assert.equal(okFocus.matrix[1].id, 'camera_chin');
  assert.equal(okFocus.matrix[2].id, 'servo_scan');
});

test('buildComparison：矩阵最多 60 行并给出 truncated/truncatedRows；unknownIds 最多 30 个', () => {
  const many = (prefix, count, status) => checks(
    Array.from({ length: count }, (_, i) => [prefix + i, status, 'detail'])
  );
  const samples = [
    { id: 'robot-1', probe: { sshOk: true }, checks: many('c', 75, 'ok'), plans: [] },
    { id: 'robot-2', probe: { sshOk: true }, checks: many('c', 75, 'ok'), plans: [] }
  ];
  const result = buildComparison({ samples });
  assert.equal(result.matrix.length, 60);
  assert.equal(result.truncated, true);
  assert.equal(result.truncatedRows, 15);
  assert.equal(result.okCount, 75);

  const unknownSamples = [
    { id: 'robot-1', probe: { sshOk: false }, checks: many('u', 40, 'ok'), plans: [] },
    { id: 'robot-2', probe: { sshOk: false }, checks: many('u', 40, 'ok'), plans: [] }
  ];
  const unknown = buildComparison({ samples: unknownSamples });
  assert.equal(unknown.unknownIds.length, 30);
});

test('buildComparison：robotPlans 摘要（units / ready 数 / titles 前 5 条截断 60 字符）', () => {
  const longTitle = '很长的计划标题'.repeat(20);
  const plans = Array.from({ length: 7 }, (_, i) => ({
    title: i === 0 ? longTitle : '计划' + i,
    status: i < 3 ? 'ready' : (i === 3 ? 'manual' : null)
  }));
  const result = buildComparison({
    samples: [
      { id: 'robot-1', probe: { sshOk: true }, checks: [], plans },
      { id: 'robot-2', probe: { sshOk: true }, checks: [] }
    ]
  });
  assert.deepEqual(result.robotPlans[0], {
    alias: 'robot-1',
    planSummary: {
      units: 7,
      ready: 3,
      titles: plans.slice(0, 5).map((plan) => ({
        title: String(plan.title || '').slice(0, 60),
        status: plan.status || null
      }))
    }
  });
  assert.equal(result.robotPlans[0].planSummary.titles.length, 5);
  assert.equal(result.robotPlans[0].planSummary.titles[0].title.length, 60);
  assert.equal(result.robotPlans[0].planSummary.titles[3].status, 'manual');
  assert.equal(result.robotPlans[0].planSummary.titles[4].status, null);
  assert.deepEqual(result.robotPlans[1], {
    alias: 'robot-2',
    planSummary: { units: 0, ready: 0, titles: [] }
  });
});

test('buildComparison：结果不含 host / IP（只使用别名与派生字段）', () => {
  const result = buildComparison({ samples: makeSamples() });
  const text = JSON.stringify(result);
  assert.doesNotMatch(text, /"host"/);
  assert.doesNotMatch(text, /\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  assert.match(result.note, /isolated/);
  assert.match(result.note, /common/);
  assert.match(result.note, /unknown/);
  assert.match(result.note, /ok/);
});
