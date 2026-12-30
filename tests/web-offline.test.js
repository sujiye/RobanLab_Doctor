'use strict';

// Only render strings. No browser, backend, network or robot account required.
const test = require('node:test');
const assert = require('node:assert/strict');

test('Web: the two themes retain navigation, session markup and every main page', async () => {
  const store = await import('../client/public/js/store.js');
  const shell = await import('../client/public/js/components.js');
  const { renderPage } = await import('../client/public/js/pages.js');
  assert.equal(store.state.motion.selectedCaseId, 'CP-ARMS-FULL');
  const session = store.createSession('示例 <test>');
  for (const theme of ['light', 'dark']) {
    const state = { ...store.state, settings: { ...store.state.settings, theme } };
    const sidebar = shell.renderSidebar(state);
    assert.match(sidebar, /示例 &lt;test&gt;/);
    assert.match(sidebar, /data-action="theme-toggle"/);
    assert.match(sidebar, /data-action="new-session"/);
    const html = new Set([shell.renderThread(state, session)]);
    for (const route of ['kb', 'reports', 'calibration', 'motion', 'fleet', 'diagnosis', 'safety']) {
      assert.ok(sidebar.includes('data-page="' + route + '"'), route);
      html.add(renderPage({ ...state, route }));
    }
    assert.equal(html.size, 8);
    for (const page of html) assert.ok(page.length > 100);
  }
});

test('Web: approval remains blocked and patch preview escapes student code', async () => {
  const { renderApprovalModal, renderCodeRepairModal } = await import('../client/public/js/modals.js');
  const { state } = await import('../client/public/js/store.js');
  const modal = renderApprovalModal(state, {}, { safety: { approved: false, violations: [] } });
  assert.match(modal, /data-approval="checked" disabled/);
  assert.match(modal, /data-action="confirm-approval" data-blocked="true"/);
  const patch = renderCodeRepairModal({ ...state, codeRepair: {
    targetPath: 'script.py', preview: { canApply: false, diff: { unified: '+<unsafe>' } }
  } });
  assert.match(patch, /&lt;unsafe&gt;/);
  assert.doesNotMatch(patch, /<unsafe>/);
  assert.match(patch, /data-action="code-apply"[^>]*disabled/);
});

test('Web: motion controller drops stale prepare response on case switch and blocks mismatched execute', async () => {
  const { state, ensureSession } = await import('../client/public/js/store.js');
  const { api } = await import('../client/public/js/api.js');
  const ctrl = await import('../client/public/js/controllers/motion.js');

  const session = ensureSession();
  session.serverId = 'srv-web-race';
  state.route = 'chat'; // avoid touching browser DOM in renderMotion()
  state.motion.registry = {
    cases: [
      { testId: 'CP-HEAD-SWEEP', catalogGroup: 'primary' },
      { testId: 'CP-ARMS-FULL', catalogGroup: 'primary' }
    ]
  };
  state.motion.selectedCaseId = 'CP-ARMS-FULL';
  state.motion.prepared = null;

  const origPrepare = api.motionPrepare;
  const origCase = api.motionCase;
  const origExecute = api.motionExecute;
  let resolveSlowPrepare;
  let executeCalled = false;
  try {
    api.motionPrepare = () => new Promise((resolve) => { resolveSlowPrepare = resolve; });
    api.motionCase = async (id) => ({ testCase: { testId: id }, schematicFrames: [] });
    api.motionExecute = async () => { executeCalled = true; return {}; };

    // 1) 发起 CP-ARMS-FULL 预演，但在返回前切换到 CP-HEAD-SWEEP
    const slowTask = ctrl.prepareMotion();
    await new Promise((r) => setTimeout(r, 10));
    await ctrl.selectMotionCase('CP-HEAD-SWEEP', { silent: true });
    resolveSlowPrepare({
      motionPlanId: 'stale-arms-plan',
      mode: 'simulate',
      trajectoryHash: 'hash-arms',
      testCase: { testId: 'CP-ARMS-FULL' }
    });
    await slowTask;

    assert.equal(state.motion.selectedCaseId, 'CP-HEAD-SWEEP');
    assert.equal(state.motion.prepared, null, '过期的 CP-ARMS-FULL 预演响应不得写入 prepared');
    assert.equal(state.motion.preparing, false);

    // 2) 即使状态中存在不匹配的 prepared，executeMotion 也必须拦截而不调用 API
    state.motion.prepared = {
      motionPlanId: 'mismatch-plan',
      mode: 'simulate',
      trajectoryHash: 'hash-arms',
      testCase: { testId: 'CP-ARMS-FULL' }
    };
    state.motion.approval = {
      confirm: true, motionApproved: true, previewConfirmed: true,
      operatorPresent: true, workspaceClear: true, supportConfirmed: true,
      commissioningApproved: true, stopPlan: '现场急停', suspension: {}
    };
    await ctrl.executeMotion();
    assert.equal(executeCalled, false, '选中用例与待执行计划不一致时不得调用 motionExecute');
  } finally {
    api.motionPrepare = origPrepare;
    api.motionCase = origCase;
    api.motionExecute = origExecute;
  }
});

test('Web: executeMotion re-checks selection after async session setup and never clobbers a newer case plan', async () => {
  const { state, ensureSession } = await import('../client/public/js/store.js');
  const { api } = await import('../client/public/js/api.js');
  const ctrl = await import('../client/public/js/controllers/motion.js');

  const session = ensureSession();
  state.route = 'chat';
  state.motion.registry = {
    cases: [
      { testId: 'CP-HEAD-SWEEP', catalogGroup: 'primary' },
      { testId: 'CP-ARMS-FULL', catalogGroup: 'primary' }
    ]
  };

  const origCreateSession = api.createSession;
  const origPrepare = api.motionPrepare;
  const origCase = api.motionCase;
  const origExecute = api.motionExecute;
  const origExecutions = api.motionExecutions;
  const fullApproval = () => ({
    confirm: true, motionApproved: true, previewConfirmed: true,
    operatorPresent: true, workspaceClear: true, supportConfirmed: true,
    commissioningApproved: true, stopPlan: '现场急停', suspension: {}
  });
  try {
    api.motionCase = async (id) => ({ testCase: { testId: id }, schematicFrames: [] });
    api.motionExecutions = async () => ({ executions: [], persistedExecutions: [] });

    // 场景 1：await motionSessionId()（即 createSession）等待期间切换用例，旧计划不得发往 motionExecute
    session.serverId = null;
    let resolveSession;
    let execSent = [];
    api.createSession = () => new Promise((resolve) => { resolveSession = resolve; });
    api.motionExecute = async (payload) => { execSent.push(payload.testId); return { executionId: 'e1', testId: payload.testId, evaluation: { verdict: 'pass', triage: 'normal' } }; };

    await ctrl.selectMotionCase('CP-ARMS-FULL', { silent: true });
    state.motion.prepared = {
      motionPlanId: 'arms-plan-1',
      mode: 'simulate',
      trajectoryHash: 'hash-arms',
      testCase: { testId: 'CP-ARMS-FULL' }
    };
    state.motion.approval = fullApproval();

    const pendingExec1 = ctrl.executeMotion();
    await new Promise((r) => setTimeout(r, 10));
    await ctrl.selectMotionCase('CP-HEAD-SWEEP', { silent: true });
    resolveSession({ session: { id: 'srv-late-1' } });
    await pendingExec1;
    assert.deepEqual(execSent, [], '等待 session 就绪期间切换用例后不得发出旧用例执行请求');
    assert.equal(state.motion.executing, false);

    // 场景 2：motionExecute 在途期间切去新用例并生成新计划，旧执行返回不得覆盖新计划与 record
    session.serverId = 'srv-active-2';
    let resolveSlowExec;
    api.motionExecute = () => new Promise((resolve) => { resolveSlowExec = resolve; });
    api.motionPrepare = async (payload) => ({
      motionPlanId: 'head-plan-new',
      mode: payload.mode,
      trajectoryHash: 'hash-head',
      testCase: { testId: payload.testId }
    });

    await ctrl.selectMotionCase('CP-ARMS-FULL', { silent: true });
    state.motion.prepared = {
      motionPlanId: 'arms-plan-2',
      mode: 'simulate',
      trajectoryHash: 'hash-arms',
      testCase: { testId: 'CP-ARMS-FULL' }
    };
    state.motion.approval = fullApproval();

    const pendingExec2 = ctrl.executeMotion();
    await new Promise((r) => setTimeout(r, 10));
    await ctrl.selectMotionCase('CP-HEAD-SWEEP', { silent: true });
    await ctrl.prepareMotion();
    assert.equal(state.motion.prepared.motionPlanId, 'head-plan-new');

    resolveSlowExec({
      executionId: 'exec-old-arms',
      testId: 'CP-ARMS-FULL',
      mode: 'simulate',
      evaluation: { verdict: 'pass', triage: 'normal' }
    });
    await pendingExec2;

    assert.equal(state.motion.selectedCaseId, 'CP-HEAD-SWEEP');
    assert.equal(state.motion.prepared && state.motion.prepared.motionPlanId, 'head-plan-new', '旧执行返回不得清空新用例的新计划');
    assert.equal(state.motion.record, null, '旧执行返回不得覆盖新用例的 record');
    assert.equal(state.motion.executing, false);

    // 场景 3：同一用例重新生成新计划后，旧执行成功返回与异常返回均不得覆盖新计划的 record/observation/executeError
    await ctrl.selectMotionCase('CP-ARMS-FULL', { silent: true });
    let resolveSameCaseOk;
    api.motionExecute = () => new Promise((resolve) => { resolveSameCaseOk = resolve; });
    api.motionPrepare = async (payload) => ({
      motionPlanId: 'arms-plan-reprepared',
      mode: payload.mode,
      trajectoryHash: 'hash-arms-new',
      testCase: { testId: payload.testId }
    });
    state.motion.prepared = {
      motionPlanId: 'arms-plan-old-ok',
      mode: 'simulate',
      trajectoryHash: 'hash-arms-old',
      testCase: { testId: 'CP-ARMS-FULL' }
    };
    state.motion.approval = fullApproval();
    const pendingSameOk = ctrl.executeMotion();
    await new Promise((r) => setTimeout(r, 10));
    await ctrl.prepareMotion();
    state.motion.observation = { notes: 'keep-notes' };
    resolveSameCaseOk({
      executionId: 'exec-old-same-case',
      testId: 'CP-ARMS-FULL',
      mode: 'simulate',
      evaluation: { verdict: 'pass', triage: 'normal' }
    });
    await pendingSameOk;
    assert.equal(state.motion.prepared && state.motion.prepared.motionPlanId, 'arms-plan-reprepared');
    assert.equal(state.motion.record, null, '同用例重新生成计划后，旧执行成功结果不得污染 record');
    assert.equal(state.motion.observation.notes, 'keep-notes', '同用例重新生成计划后，旧执行成功结果不得重置 observation');

    let rejectSameCaseErr;
    api.motionExecute = () => new Promise((_, reject) => { rejectSameCaseErr = reject; });
    api.motionPrepare = async (payload) => ({
      motionPlanId: 'arms-plan-reprepared-2',
      mode: payload.mode,
      trajectoryHash: 'hash-arms-new-2',
      testCase: { testId: payload.testId }
    });
    state.motion.prepared = {
      motionPlanId: 'arms-plan-old-err',
      mode: 'simulate',
      trajectoryHash: 'hash-arms-old-err',
      testCase: { testId: 'CP-ARMS-FULL' }
    };
    state.motion.approval = fullApproval();
    const pendingSameErr = ctrl.executeMotion();
    await new Promise((r) => setTimeout(r, 10));
    await ctrl.prepareMotion();
    rejectSameCaseErr(new Error('stale execution failed'));
    await pendingSameErr;
    assert.equal(state.motion.prepared && state.motion.prepared.motionPlanId, 'arms-plan-reprepared-2');
    assert.equal(state.motion.executeError, null, '同用例重新生成计划后，旧执行异常不得覆盖 executeError');
  } finally {
    api.createSession = origCreateSession;
    api.motionPrepare = origPrepare;
    api.motionCase = origCase;
    api.motionExecute = origExecute;
    api.motionExecutions = origExecutions;
  }
});
