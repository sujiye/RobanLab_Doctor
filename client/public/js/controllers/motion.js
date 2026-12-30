import { api } from '../api.js';
import { state, ensureSession } from '../store.js';
import { renderPageOnly } from './view.js';
import { toast } from './overlays.js';
import { ensureServerSession } from './connection.js';

const MOTION_APPROVAL_KEYS = ['confirm', 'motionApproved', 'previewConfirmed', 'operatorPresent', 'workspaceClear', 'supportConfirmed'];
let motionCaseGeneration = 0;
let motionPrepareGeneration = 0;
let motionExecuteGeneration = 0;

function slimJoint(j) {
  if (!j || typeof j !== 'object') return {};
  const out = {};
  for (const k of ['id', 'dataQuality', 'maxAbsErrorDeg', 'rmseDeg', 'endpointErrorDeg', 'holdDriftDeg', 'returnErrorDeg', 'responseDelayMs', 'withinThresholds']) out[k] = j[k];
  return out;
}

function slimMotionRecord(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const source = rec.entry && typeof rec.entry === 'object' ? { ...rec.entry, observation: rec.observation ?? rec.entry.observation, evaluation: rec.evaluation ?? rec.entry.evaluation, verdict: rec.verdict ?? rec.entry.verdict, triage: rec.triage ?? rec.entry.triage } : rec;
  const ev = source.evaluation && typeof source.evaluation === 'object' ? source.evaluation : {};
  const result = source.result && typeof source.result === 'object' ? source.result : {};
  const tc = source.prepared && source.prepared.testCase ? source.prepared.testCase : {};
  return {
    executionId: source.executionId,
    testId: source.testId || tc.testId,
    mode: source.mode,
    startedAt: source.startedAt,
    verdict: source.verdict || ev.verdict,
    triage: source.triage || ev.triage,
    observation: source.observation && typeof source.observation === 'object' ? source.observation : {},
    evaluation: {
      verdict: ev.verdict,
      triage: ev.triage,
      softwareStatus: ev.softwareStatus,
      feedbackSource: ev.feedbackSource,
      scope: ev.scope,
      reasons: Array.isArray(ev.reasons) ? ev.reasons : [],
      joints: Array.isArray(ev.joints) ? ev.joints.slice(0, 24).map(slimJoint) : [],
      imuSummary: ev.imuSummary || null
    },
    result: {
      errors: Array.isArray(result.errors) ? result.errors.slice(0, 10) : [],
      stoppedSafely: result.stoppedSafely
    }
  };
}

function slimExecutionList(list) {
  return (Array.isArray(list) ? list : []).map(slimMotionRecord).filter((item) => item && item.executionId);
}


function renderMotion() {
  if (state.route === 'motion') renderPageOnly();
}

async function motionSessionId() {
  const session = ensureSession();
  await ensureServerSession(session);
  return session.serverId;
}

function uniqueJoints(list) {
  return [...new Set((list || []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 22))].sort((a, b) => a - b);
}

async function loadMotionExecutions({ silent = true } = {}) {
  try {
    const sid = await motionSessionId();
    const data = await api.motionExecutions(sid);
    state.motion.executions = slimExecutionList(data.executions || []);
    state.motion.persistedExecutions = slimExecutionList(data.persistedExecutions || []);
    if (!silent) renderMotion();
    return data;
  } catch (_) {
    return null;
  }
}

async function ensureMotion(force = false) {
  const m = state.motion;
  if (m.registry && !force) {
    if (!m.casePreview && m.selectedCaseId) await selectMotionCase(m.selectedCaseId, { silent: true });
    return m.registry;
  }
  m.loading = true;
  m.error = null;
  renderMotion();
  try {
    const registry = await api.motionRegistry();
    m.registry = registry;
    const cases = registry.cases || [];
    const planSteps = [
      ...((m.plan && m.plan.steps) || []),
      ...((m.plan && m.plan.suspendedUpgradeSteps) || [])
    ];
    const inPublic = Boolean(m.selectedCaseId && cases.some((item) => item.testId === m.selectedCaseId));
    const inActiveFlow = Boolean(m.selectedCaseId && (
      planSteps.some((s) => s && s.testId === m.selectedCaseId)
      || (m.prepared && m.prepared.testCase && m.prepared.testCase.testId === m.selectedCaseId)
      || (m.casePreview && m.casePreview.testCase && m.casePreview.testCase.testId === m.selectedCaseId)
    ));
    let selectionChanged = false;
    if (!m.selectedCaseId || (!inPublic && !inActiveFlow)) {
      const preferredId = registry.defaultCaseId || 'CP-ARMS-FULL';
      const preferred = cases.find((item) => item.testId === preferredId);
      const nextId = (preferred && preferred.testId) || (cases[0] && cases[0].testId) || null;
      selectionChanged = nextId !== m.selectedCaseId;
      m.selectedCaseId = nextId;
      if (selectionChanged) {
        motionCaseGeneration += 1;
        motionPrepareGeneration += 1;
        m.prepared = null;
        m.preparing = false;
        m.casePreview = null;
        m.prepareError = null;
      }
    }
    await loadMotionExecutions({ silent: true });
    if (m.selectedCaseId && (selectionChanged || !m.casePreview)) await selectMotionCase(m.selectedCaseId, { silent: true });
  } catch (error) {
    m.error = error.message || '运动测试目录加载失败';
    toast(m.error, { type: 'error', title: '运动测试加载失败' });
  } finally {
    m.loading = false;
    renderMotion();
  }
  return m.registry;
}

async function selectMotionCase(testId, { silent = false } = {}) {
  if (!testId) return;
  const m = state.motion;
  const reqCaseGen = ++motionCaseGeneration;
  motionPrepareGeneration += 1;
  const matched = (m.registry && Array.isArray(m.registry.cases))
    ? m.registry.cases.find((item) => item.testId === testId)
    : null;
  if (matched && matched.catalogGroup && matched.catalogGroup !== 'planner_only') {
    m.catalogGroup = matched.catalogGroup;
  }
  m.selectedCaseId = testId;
  m.caseLoading = true;
  m.prepared = null;
  m.preparing = false;
  m.prepareError = null;
  m.executeError = null;
  m.record = null;
  if (!silent) renderMotion();
  try {
    const preview = await api.motionCase(testId);
    if (reqCaseGen !== motionCaseGeneration || m.selectedCaseId !== testId) return;
    m.casePreview = preview;
  } catch (error) {
    if (reqCaseGen !== motionCaseGeneration || m.selectedCaseId !== testId) return;
    m.casePreview = null;
    m.prepareError = error.message || '用例预演加载失败';
  } finally {
    if (reqCaseGen === motionCaseGeneration && m.selectedCaseId === testId) {
      m.caseLoading = false;
      renderMotion();
    }
  }
}

async function parseMotionFaults(textOverride) {
  const m = state.motion;
  const text = String(textOverride !== undefined ? textOverride : m.faultText || '').trim();
  m.faultText = text;
  if (!text) {
    toast('请先填写学生描述的关节异常原话', { type: 'warn' });
    return;
  }
  m.faultParsing = true;
  m.faultError = null;
  renderMotion();
  try {
    const sid = await motionSessionId();
    const result = await api.motionParseFaults({
      sessionId: sid,
      text,
      supportMode: m.supportMode,
      llmMode: m.faultLlmMode
    });
    m.faultDraft = result;
    const known = Array.isArray(result.mergedDisabledJointIds)
      ? result.mergedDisabledJointIds
      : (result.resolvedJointIds || []);
    m.selectedJoints = uniqueJoints(known);
    if (result.needsClarification) {
      toast('解析存在歧义或未识别片段，请核对并选择最终隔离关节后确认。', { type: 'warn', title: '需要人工核对', timeout: 6000 });
    } else {
      toast(
        `已识别故障关节：${m.selectedJoints.length ? m.selectedJoints.map((id) => 'J' + id).join('、') : '无'}；请核对后确认。`,
        { type: 'info', title: '故障关节解析完成' }
      );
    }
  } catch (error) {
    m.faultError = error.message || '故障描述解析失败';
    toast(m.faultError, { type: 'error', title: '解析失败' });
  } finally {
    m.faultParsing = false;
    renderMotion();
  }
}

function toggleMotionJoint(id) {
  const m = state.motion;
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1 || n > 22) return;
  const set = new Set(m.selectedJoints || []);
  if (set.has(n)) set.delete(n);
  else set.add(n);
  m.selectedJoints = [...set].sort((a, b) => a - b);
  renderMotion();
}

function addMotionJoint(id) {
  const m = state.motion;
  m.selectedJoints = uniqueJoints([...(m.selectedJoints || []), Number(id)]);
  renderMotion();
}

async function confirmMotionFaults() {
  const m = state.motion;
  m.confirming = true;
  m.planError = null;
  renderMotion();
  try {
    const sid = await motionSessionId();
    const payload = {
      sessionId: sid,
      confirmedJointIds: uniqueJoints(m.selectedJoints),
      clarificationResolved: true,
      saveToFleet: m.saveToFleet === true
    };
    if (m.faultDraft && m.faultDraft.draftId) payload.draftId = m.faultDraft.draftId;
    const result = await api.motionConfirmFaults(payload);
    m.confirmation = result;
    m.faultDraft = null;
    m.selectedJoints = uniqueJoints(result.effectiveDisabledJointIds || []);
    toast(
      `临时隔离已生效：${m.selectedJoints.length ? m.selectedJoints.map((id) => 'J' + id).join('、') : '无'}${result.savedToFleet ? '（已写入台账）' : ''}`,
      { type: 'ok', title: '故障关节确认完成', timeout: 6000 }
    );
    await planMotionSuite({ silentToast: true });
  } catch (error) {
    m.planError = error.message || '确认失败';
    toast(m.planError, { type: 'error', title: '确认故障关节失败' });
  } finally {
    m.confirming = false;
    renderMotion();
  }
}

async function clearMotionConfirmation() {
  const m = state.motion;
  const clearing = uniqueJoints([...(m.confirmation && m.confirmation.effectiveDisabledJointIds) || [], ...(m.selectedJoints || [])]);
  if (!clearing.length) {
    m.confirmation = null;
    renderMotion();
    return;
  }
  try {
    const sid = await motionSessionId();
    const result = await api.motionConfirmFaults({
      sessionId: sid,
      confirmedJointIds: [],
      clearJointIds: clearing,
      clarificationResolved: true,
      saveToFleet: false
    });
    m.confirmation = result;
    m.selectedJoints = [];
    m.faultDraft = null;
    m.plan = null;
    toast('已清除本次会话的临时隔离关节', { type: 'info' });
  } catch (error) {
    toast(error.message || '清除临时隔离失败', { type: 'error' });
  } finally {
    renderMotion();
  }
}

async function planMotionSuite({ silentToast = false } = {}) {
  const m = state.motion;
  m.planning = true;
  m.planError = null;
  renderMotion();
  try {
    const sid = await motionSessionId();
    const result = await api.motionPlanSuite({
      sessionId: sid,
      disabledJointIds: uniqueJoints(m.selectedJoints),
      supportMode: m.supportMode,
      includeHead: m.includeHead !== false,
      includeArms: m.includeArms !== false,
      includeLegs: m.includeLegs !== false
    });
    m.plan = result;
    if (!silentToast) {
      toast(`已生成 ${result.steps ? result.steps.length : 0} 步验机队列（隔离 ${(result.disabledJointIds || []).length} 关节）`, { type: 'ok', title: '降级验机方案已更新' });
    }
    if (result.steps && result.steps.length && !m.selectedCaseId) {
      m.selectedCaseId = result.steps[0].testId;
    }
    return result;
  } catch (error) {
    m.planError = error.message || '生成验机方案失败';
    toast(m.planError, { type: 'error', title: '生成方案失败' });
    return null;
  } finally {
    m.planning = false;
    renderMotion();
  }
}

async function prepareMotion() {
  const m = state.motion;
  if (!m.selectedCaseId) {
    toast('请先选择要预演的用例', { type: 'warn' });
    return;
  }
  const reqGen = ++motionPrepareGeneration;
  const reqTestId = m.selectedCaseId;
  m.preparing = true;
  m.prepareError = null;
  m.executeError = null;
  m.record = null;
  renderMotion();
  try {
    const sid = await motionSessionId();
    if (reqGen !== motionPrepareGeneration || m.selectedCaseId !== reqTestId) return;
    const params = {};
    if (m.params && String(m.params.amplitudeDeg || '').trim() !== '') params.amplitudeDeg = Number(m.params.amplitudeDeg);
    if (m.params && String(m.params.speedDegPerSec || '').trim() !== '') params.speedDegPerSec = Number(m.params.speedDegPerSec);
    if (m.params && String(m.params.scale || '').trim() !== '') params.scale = Number(m.params.scale);
    const payload = {
      sessionId: sid,
      testId: reqTestId,
      mode: m.mode === 'remote' ? 'remote' : 'simulate',
      disabledJointIds: uniqueJoints(m.selectedJoints)
    };
    if (Object.keys(params).length) payload.params = params;
    const result = await api.motionPrepare(payload);
    if (reqGen !== motionPrepareGeneration || m.selectedCaseId !== reqTestId) return;
    m.prepared = result;
    m.approval = {
      confirm: false, motionApproved: false, previewConfirmed: false,
      operatorPresent: false, workspaceClear: false, supportConfirmed: false,
      commissioningApproved: false, stopPlan: '', suspension: {}
    };
    toast(`预演计划已生成：${result.testCase.testId}（${result.mode}）`, { type: 'ok', title: '预演准备完成' });
  } catch (error) {
    if (reqGen !== motionPrepareGeneration || m.selectedCaseId !== reqTestId) return;
    m.prepareError = error.message || '预演失败';
    const alts = error.data && error.data.recommendedAlternatives;
    if (alts && alts.length) {
      m.prepareError += `；推荐替代用例：${alts.map((a) => a.testId || a).join('、')}`;
    }
    toast(m.prepareError, { type: 'error', title: '预演失败' });
  } finally {
    if (reqGen === motionPrepareGeneration && m.selectedCaseId === reqTestId) {
      m.preparing = false;
      renderMotion();
    }
  }
}

async function executeMotion() {
  const m = state.motion;
  const prepared = m.prepared;
  if (!prepared) {
    toast('请先生成预演计划', { type: 'warn' });
    return;
  }
  const preparedTestId = prepared.testCase && prepared.testCase.testId;
  if (m.selectedCaseId && preparedTestId && preparedTestId !== m.selectedCaseId) {
    m.executeError = '当前选中用例与待执行计划不一致，请重新生成预演计划后再执行。';
    toast(m.executeError, { type: 'warn', title: '计划已失效' });
    renderMotion();
    return;
  }
  const a = m.approval;
  const missing = [];
  if (!m.approval.confirm) missing.push('确认执行');
  if (!m.approval.motionApproved) missing.push('批准运动');
  if (!m.approval.previewConfirmed) missing.push('已核对预演轨迹');
  if (!m.approval.operatorPresent) missing.push('现场操作员在场');
  if (!m.approval.workspaceClear) missing.push('工作区净空');
  if (!m.approval.supportConfirmed) missing.push('支撑/吊挂确认');
  if (missing.length) {
    toast(`请先完成审批勾选：${missing.join('、')}`, { type: 'warn' });
    return;
  }
  if (!String(a.stopPlan || '').trim()) {
    toast('请填写立即停止方式', { type: 'warn' });
    return;
  }
  const execCaseGen = motionCaseGeneration;
  const execPrepareGen = motionPrepareGeneration;
  const execRunGen = ++motionExecuteGeneration;
  const execPlanId = prepared.motionPlanId;
  const execTestId = preparedTestId || m.selectedCaseId;
  const isCurrentPlanContext = () => (
    execCaseGen === motionCaseGeneration
    && execPrepareGen === motionPrepareGeneration
    && m.selectedCaseId === execTestId
  );
  m.executing = true;
  m.executeError = null;
  renderMotion();
  try {
    const sid = await motionSessionId();
    if (!isCurrentPlanContext() || m.prepared !== prepared) {
      return;
    }
    const suspensionChecklist = {};
    for (const key of prepared.suspensionKeys || (m.registry && m.registry.suspensionKeys) || []) {
      if (m.approval.suspension && m.approval.suspension[key]) suspensionChecklist[key] = true;
    }
    const payload = {
      sessionId: sid,
      motionPlanId: execPlanId,
      mode: prepared.mode,
      testId: execTestId,
      trajectoryHash: prepared.trajectoryHash,
      confirm: m.approval.confirm === true,
      motionApproved: m.approval.motionApproved === true,
      previewConfirmed: m.approval.previewConfirmed === true,
      operatorPresent: m.approval.operatorPresent === true,
      workspaceClear: m.approval.workspaceClear === true,
      supportConfirmed: m.approval.supportConfirmed === true,
      commissioningApproved: m.approval.commissioningApproved === true,
      stopPlan: String(m.approval.stopPlan || '').trim(),
      suspensionChecklist,
      debug: m.debug === true,
      disabledJointIds: uniqueJoints(m.selectedJoints)
    };
    const record = slimMotionRecord(await api.motionExecute(payload));
    if (m.prepared && m.prepared.motionPlanId === execPlanId) {
      m.prepared = null;
    }
    if (isCurrentPlanContext()) {
      m.record = record;
      m.observation = {
        physicalMotionMatchesPreview: null, directionCorrect: null, visiblePoseOffset: null,
        unusualNoiseOrSlip: null, inabilityToHold: null, notes: ''
      };
    }
    const ev = record.evaluation || {};
    toast(`执行完成：${ev.verdict || 'unknown'} / ${ev.triage || 'unknown'}`, {
      type: ev.verdict === 'pass' ? 'ok' : 'warn',
      title: '运动测试结果',
      timeout: 7000
    });
    await loadMotionExecutions({ silent: true });
  } catch (error) {
    if (isCurrentPlanContext()) {
      m.executeError = error.message || '运动执行失败';
    }
    toast(error.message || '运动执行失败', { type: 'error', title: '运动执行失败', timeout: 7000 });
  } finally {
    if (execRunGen === motionExecuteGeneration) {
      m.executing = false;
    }
    renderMotion();
  }
}

async function submitMotionObservation() {
  const m = state.motion;
  if (!m.record || !m.record.executionId) {
    toast('请先完成一次运动测试或选择历史记录', { type: 'warn' });
    return;
  }
  m.observing = true;
  m.observeError = null;
  renderMotion();
  try {
    const sid = await motionSessionId();
    const observation = {};
    for (const key of ['physicalMotionMatchesPreview', 'directionCorrect', 'visiblePoseOffset', 'unusualNoiseOrSlip', 'inabilityToHold']) {
      const value = m.observation[key];
      if (value === true || value === false) observation[key] = value;
    }
    observation.notes = String(m.observation.notes || '');
    const updated = slimMotionRecord(await api.motionObserve({
      sessionId: sid,
      executionId: m.record.executionId,
      observation
    }));
    m.record = updated;
    const ev = updated.evaluation || {};
    toast(`观察已记录：${ev.verdict || 'inconclusive'} / ${ev.triage || 'insufficient_evidence'}`, {
      type: ev.verdict === 'pass' ? 'ok' : 'warn',
      title: '人工观察评估',
      timeout: 6000
    });
    await loadMotionExecutions({ silent: true });
  } catch (error) {
    m.observeError = error.message || '提交观察失败';
    toast(m.observeError, { type: 'error', title: '观察提交失败' });
  } finally {
    m.observing = false;
    renderMotion();
  }
}

async function handleMotionProposal(params = {}, fallbackReason = '') {
  const m = state.motion;
  m.supportMode = ['standing', 'suspended', 'ground_then_suspended'].includes(params.supportMode)
    ? params.supportMode : m.supportMode;
  if (params.text) m.faultText = params.text;
  if (Array.isArray(params.resolvedJointIds)) m.selectedJoints = uniqueJoints(params.resolvedJointIds);
  await ensureMotion();
  if (params.draftId) {
    try {
      const sid = await motionSessionId();
      const draft = await api.motionFaultDraft(sid, params.draftId);
      m.faultDraft = draft;
      m.selectedJoints = uniqueJoints(draft.mergedDisabledJointIds || draft.resolvedJointIds || m.selectedJoints);
    } catch (error) {
      toast(error.message || '故障申报草稿已失效', { type: 'warn' });
    }
  } else if (params.text) {
    await parseMotionFaults(params.text);
  } else {
    renderMotion();
  }
  if (fallbackReason) toast('已打开运动测试页并填入模型建议的故障关节，请核对后确认。', { type: 'info', timeout: 6000 });
}

export {
  ensureMotion, loadMotionExecutions, selectMotionCase, parseMotionFaults, toggleMotionJoint, addMotionJoint,
  confirmMotionFaults, clearMotionConfirmation, planMotionSuite, prepareMotion, executeMotion,
  submitMotionObservation, handleMotionProposal, MOTION_APPROVAL_KEYS, slimMotionRecord
};
