'use strict';
/* 第二阶段运动体系回归：右臂免外展降级路线、409 自动替代推荐、合并平地与悬空大行程用例与吊挂门禁。 */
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

function allCase(testId) {
  return registry.getCase(testId);
}

test('右臂免外展降级 CP-ARM-RIGHT-NO-ABD：仅测 13/15/19，避开 14 号', async () => {
  const all = flow.list({});
  assert.equal(all.cases.length, 37);
  const testCase = all.cases.find((c) => c.testId === 'CP-ARM-RIGHT-NO-ABD');
  assert.ok(testCase, '应存在 CP-ARM-RIGHT-NO-ABD');
  assert.deepEqual(testCase.jointIds, [13, 15, 19]);
  assert.equal(testCase.requiresSuspension, false);
  assert.equal(testCase.lifecycle, 'simulation_checked');

  const p = flow.prepare({}, { testId: 'CP-ARM-RIGHT-NO-ABD', disabledJointIds: [14] });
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

test('命中禁用关节（409 JOINT_DISABLED）时自动推荐同部位降级用例', () => {
  assert.throws(
    () => flow.prepare({}, { testId: 'CP-ARMS-FULL', disabledJointIds: [14] }),
    (err) => {
      assert.equal(err.code, 'JOINT_DISABLED');
      assert.equal(err.statusCode, 409);
      assert.ok(err.extra && Array.isArray(err.extra.recommendedAlternatives));
      assert.deepEqual(err.extra.conflictingJointIds, [14]);
      assert.deepEqual(err.extra.disabledJointIds, [14]);
      assert.ok(err.extra.recommendedAlternatives.some((alt) => alt.testId === 'CP-ARM-RIGHT-NO-ABD'));
      assert.ok(err.extra.recommendedAlternatives.every((alt) => !alt.jointIds.includes(14)), '推荐用例不得包含禁用关节');
      return true;
    }
  );

  assert.throws(
    () => flow.prepare({}, { testId: 'SJ-14', disabledJointIds: [14] }),
    (err) => err.code === 'JOINT_DISABLED' && err.extra.recommendedAlternatives.some((alt) => alt.testId === 'CP-ARM-RIGHT-NO-ABD')
  );

  const ok = flow.prepare({}, { testId: 'CP-ARM-LEFT-FULL', disabledJointIds: [14] });
  assert.ok(Array.isArray(ok.recommendedAlternatives));
  const full = registry.recommendAlternatives(allCase('CP-ARMS-FULL'), [14]);
  assert.ok(full.length >= 2 && full.length <= 4);
  assert.ok(full.every((alt) => !alt.jointIds.includes(14)));
});

test('悬空双组大行程与合并平地站立用例门禁及仿真验证', async () => {
  const pitch = allCase('CP-LEGS-PITCH-SUSPENDED');
  const rollYaw = allCase('CP-LEGS-ROLL-YAW-SUSPENDED');
  const stand = allCase('CP-LEGS-STAND-FULL');
  assert.ok(pitch && rollYaw && stand);
  assert.equal(pitch.requiresSuspension, true);
  assert.equal(pitch.isSuspendedSpecial, true);
  assert.ok(pitch.usageHint && pitch.usageHint.includes('一般不用跑'));
  assert.equal(rollYaw.requiresSuspension, true);
  assert.equal(stand.requiresSuspension, false);
  assert.equal(stand.kinematicConstraint, 'closed_chain_stand_combined');

  // 合并两组悬空覆盖全部 12 腿轴
  const coveredLegs = new Set([...pitch.jointIds, ...rollYaw.jointIds]);
  for (let id = 1; id <= 12; id++) assert.ok(coveredLegs.has(id), `应覆盖 ${id} 号关节`);

  for (const id of ['CP-LEGS-PITCH-SUSPENDED', 'CP-LEGS-ROLL-YAW-SUSPENDED']) {
    const p = flow.prepare({}, { testId: id });
    assert.equal(p.suspensionKeys.length, 7);
    assert.ok(p.plan.timeoutSec <= 120);
    for (const key of gate.suspensionKeys) {
      assert.throws(
        () => gate.run({}, { prepared: p, approval: { ...approval, suspensionChecklist: { ...suspensionChecklist, [key]: false } } }),
        /SUSPENSION/,
        `缺少 ${key} 必须拦截`
      );
    }
    const record = await flow.execute({}, p, { ...approval, suspensionChecklist });
    assert.deepEqual(record.result.errors, []);
    assert.equal(flow.observe({}, record, good).verdict, 'pass');
  }

  // 平地站立合并版无需悬空清单即可仿真执行
  const standPrep = flow.prepare({}, { testId: 'CP-LEGS-STAND-FULL' });
  const standRec = await flow.execute({}, standPrep, approval);
  assert.deepEqual(standRec.result.errors, []);
  assert.equal(flow.observe({}, standRec, good).verdict, 'pass');
});
