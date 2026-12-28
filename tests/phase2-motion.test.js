'use strict';
/* 第二阶段（成员 1）运动体系回归：右臂备用路线、409 自动替代推荐、悬空腿部大幅度用例。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../workflow/motion-test-workflow');
const gate = require('../skills/motion-gate');
const registry = require('../skills/motion-registry');

const approval = {
  mode: 'simulate', confirm: true, motionApproved: true, stopPlan: '仅离线仿真，结束本地进程',
  supportConfirmed: true, operatorPresent: true, workspaceClear: true
};
const suspensionChecklist = Object.fromEntries(gate.suspensionKeys.map((key) => [key, true]));
const good = { physicalMotionMatchesPreview: true, directionCorrect: true };

test('右臂备用路线 CP-ARM-RIGHT-ALT：仅测 13/15/19，避开 14 号', async () => {
  const all = flow.list({});
  assert.ok(all.cases.length >= 45);
  const testCase = all.cases.find((c) => c.testId === 'CP-ARM-RIGHT-ALT');
  assert.ok(testCase, '应存在 CP-ARM-RIGHT-ALT');
  assert.deepEqual(testCase.jointIds, [13, 15, 19]);
  assert.equal(testCase.requiresSuspension, false);
  assert.equal(testCase.lifecycle, 'simulation_checked');

  const p = flow.prepare({}, { testId: 'CP-ARM-RIGHT-ALT', disabledJointIds: [14] });
  assert.deepEqual(p.disabledJointIds, [14]);
  assert.ok(Array.isArray(p.recommendedAlternatives));
  assert.ok(p.previewFrames.length > 10);
  assert.equal(p.previewFrames[0].anglesDeg.length, 22);
  assert.ok(p.plan.jointIds.every((id) => [13, 15, 19].includes(id)), '轨迹只包含 13/15/19 三个健康关节');
  assert.ok(p.plan.samples.every((sample) => !(14 in sample.targets)), '任何采样点都不应下发 14 号关节');

  const record = await flow.execute({}, p, approval);
  assert.deepEqual(record.result.errors, []);
  const observed = flow.observe({}, record, good);
  assert.equal(observed.verdict, 'pass');
});

test('命中禁用关节（409 JOINT_DISABLED）时自动推荐备用用例', () => {
  assert.throws(
    () => flow.prepare({}, { testId: 'CP-ARMS-FULL', disabledJointIds: [14] }),
    (err) => {
      assert.equal(err.code, 'JOINT_DISABLED');
      assert.equal(err.statusCode, 409);
      assert.ok(err.extra && Array.isArray(err.extra.recommendedAlternatives));
      assert.deepEqual(err.extra.conflictingJointIds, [14]);
      assert.deepEqual(err.extra.disabledJointIds, [14]);
      const first = err.extra.recommendedAlternatives[0];
      assert.equal(first.testId, 'CP-ARM-RIGHT-ALT', '14 号坏损时首选右臂备用路线');
      assert.deepEqual(first.jointIds, [13, 15, 19]);
      assert.ok(err.extra.recommendedAlternatives.every((alt) => !alt.jointIds.includes(14)), '推荐用例不得包含禁用关节');
      assert.match(first.reason, /备用/);
      return true;
    }
  );

  assert.throws(
    () => flow.prepare({}, { testId: 'SJ-14', disabledJointIds: [14] }),
    (err) => err.code === 'JOINT_DISABLED' && err.extra.recommendedAlternatives[0].testId === 'CP-ARM-RIGHT-ALT'
  );

  // 未命中禁用关节的用例可正常预演，响应始终带 recommendedAlternatives 字段
  const ok = flow.prepare({}, { testId: 'CP-ARM-LEFT-FULL', disabledJointIds: [14] });
  assert.ok(Array.isArray(ok.recommendedAlternatives));
  // 推荐结果本身不因禁用 14 而包含 14
  const full = registry.recommendAlternatives(allCase('CP-ARMS-FULL'), [14]);
  assert.ok(full.length >= 2 && full.length <= 4);
  assert.ok(full.every((alt) => !alt.jointIds.includes(14)));
});

function allCase(testId) {
  return flow.list({}).cases.find((c) => c.testId === testId);
}

test('CP-LEGS-SUSPENDED-FULL：完全悬空大幅度腿部用例（1/7 髋偏航 ±30° + 大行程屈伸/分腿）与吊挂门禁', async () => {
  const testCase = allCase('CP-LEGS-SUSPENDED-FULL');
  assert.ok(testCase, '应存在 CP-LEGS-SUSPENDED-FULL');
  assert.equal(testCase.requiresSuspension, true);
  assert.equal(testCase.lifecycle, 'draft', '悬空腿部新用例未实机批准前保持 draft');
  assert.equal(testCase.allowCommissioning, false);
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) assert.ok(testCase.jointIds.includes(id), `应覆盖 ${id} 号关节`);
  const labels = testCase.trajectorySpec.targetWaypoints.map((wp) => wp.label).join(' ');
  assert.match(labels, /髋偏航/);
  const yaw = testCase.trajectorySpec.targetWaypoints.filter((wp) => wp[1] !== undefined && Math.abs(wp[1]) === 30);
  assert.ok(yaw.length >= 2 && yaw.some((wp) => wp[7] === -wp[1]), '应包含 1/7 号髋偏航 ±30° 的镜像轨迹');
  assert.ok(testCase.trajectorySpec.maxSpeedDegPerSec <= 12);

  const p = flow.prepare({}, { testId: 'CP-LEGS-SUSPENDED-FULL' });
  assert.equal(p.suspensionKeys.length, 7);
  assert.ok(p.plan.timeoutSec <= 120);
  // 预览/仿真必须提供 7 项吊挂确认
  for (const key of gate.suspensionKeys) {
    assert.throws(
      () => gate.run({}, { prepared: p, approval: { ...approval, suspensionChecklist: { ...suspensionChecklist, [key]: false } } }),
      /SUSPENSION/,
      `缺少 ${key} 必须拦截`
    );
  }
  // draft 用例即使吊挂确认齐全也不能实机试运行
  const remoteCtx = { remote: { host: 'example.invalid' } };
  const remotePrepared = flow.prepare(remoteCtx, { testId: 'CP-LEGS-SUSPENDED-FULL', mode: 'remote' });
  assert.throws(
    () => gate.run(remoteCtx, {
      prepared: remotePrepared,
      approval: { ...approval, mode: 'remote', trajectoryHash: remotePrepared.trajectoryHash, commissioningApproved: true, suspensionChecklist }
    }),
    /CASE_NOT_APPROVED|NOT_APPROVED/
  );

  const record = await flow.execute({}, p, { ...approval, suspensionChecklist });
  assert.deepEqual(record.result.errors, []);
  assert.equal(flow.observe({}, record, good).verdict, 'pass');
  // 平地闭链方案保留
  for (const id of ['CP-LEGS-SQUAT-STAND', 'CP-LEGS-SWAY-STAND']) {
    const c = allCase(id);
    assert.ok(c, `${id} 应保留`);
    assert.equal(c.requiresSuspension, false);
    assert.equal(c.lifecycle, 'simulation_checked');
  }
});
