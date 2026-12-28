import { api, subscribeRun } from '../api.js';
import {
  state, ensureSession, addMessage, setSessionTitleFromText, createRun, applyRunEvent,
  registerPlanFromRun
} from '../store.js';
import { renderRunInline, summarizeResult, summaryForRun } from '../components.js';
import { isNearBottom } from '../util.js';
import { toast, openConnectModal, openApprovalModal } from './overlays.js';
import { ensureServerSession } from './connection.js';
import { MODE_LABEL } from './messages.js';
import {
  renderRunnerState, updateElapsedLabels, renderThreadOnly, scrollToBottom, renderPageOnly,
  renderTopbarOnly, renderInspectorOnly, dom, renderSidebarOnly, renderComposerOnly
} from './view.js';
import { refreshStatus, ensureCalibration } from './resources.js';

let liveTimers = new Map();

async function startActionRun({
  action,
  mode,
  params,
  approval = {},
  scenario,
  label,
  userText,
  addChat = true
}) {
  if (state.run && state.run.status === 'running') {
    toast('已有一个任务在运行。同一时间只允许一个机器人任务。', { type: 'warn' });
    return null;
  }
  if (!state.attention || state.attention.ok !== true) {
    toast('ATTENTION 不可读取，代码会阻止所有机器人操作。', { type: 'error', title: '安全规则缺失' });
    return null;
  }

  const session = ensureSession();
  const needsRobot = ['workflow', 'calibration', 'calibration-verify', 'joint-identify'].includes(action);
  if (needsRobot && !session.robot) {
    state.pendingIntent = null;
    openConnectModal(session);
    return null;
  }

  if (addChat && userText) {
    addMessage(session, { role: 'user', text: userText });
    setSessionTitleFromText(session, userText);
  }

  state.lastRunError = null;
  let serverSessionId;
  try {
    serverSessionId = await ensureServerSession(session);
  } catch (error) {
    handleRunStartFailure(session, error);
    return null;
  }

  const payload = {
    sessionId: serverSessionId,
    action,
    mode,
    params: params || {},
    approval,
    scenario,
    settings: { concurrency: state.settings.concurrency }
  };

  let response;
  try {
    response = await api.startRun(payload);
  } catch (error) {
    if (error.status === 404) {
      session.serverId = null;
      session.serverRobotKey = null;
      try {
        payload.sessionId = await ensureServerSession(session);
        response = await api.startRun(payload);
      } catch (retryError) {
        state.lastRunError = retryError;
        handleRunStartFailure(session, retryError);
        return null;
      }
    } else {
      state.lastRunError = error;
      handleRunStartFailure(session, error);
      return null;
    }
  }

  const run = createRun({
    id: response.runId,
    label: response.label || label || MODE_LABEL[mode] || action,
    demo: response.demo === true,
    action,
    command: mode || action,
    mode,
    sessionId: session.id
  });
  session.runIds.push(run.id);
  session.status = 'running';
  if (addChat) {
    addMessage(session, { role: 'assistant', kind: 'run', runId: run.id });
  }

  const close = subscribeRun(response.runId, {
    onEvent(event) {
      applyRunEvent(run, event);
      registerPlanFromRun(session, run);
      onRunEvent(run, event, session);
    },
    onEnd() {
      finalizeRun(run, session);
    },
    onClosed() {
      if (run.status === 'running') {
        // SSE 断开时不要假装成功；让用户看到明确状态。
        run.error = run.error || '事件流已断开；请检查本地客户端服务。';
        finalizeRun(run, session, { connectionLost: true });
      }
    }
  });
  run.close = close;

  renderRunnerState({ forceBottom: true });
  if (state.route !== 'chat') setTimeout(() => scrollToPageResults(), 40);
  updateElapsedLabels();
  return run;
}

function scrollToPageResults() {
  if (state.route === 'chat') return;
  const target = document.querySelector('[data-page-results]');
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function handleRunStartFailure(session, error) {
  const message = error && error.message ? error.message : '无法开始运行';
  addMessage(session, {
    role: 'assistant',
    text: `无法开始运行：${message}`
  });
  toast(message, {
    type: error && error.status === 409 ? 'warn' : 'error',
    title: '运行未开始',
    timeout: 6000
  });
  renderRunnerState({ forceBottom: true });
}

function onRunEvent(run, event, session) {
  if (event.type === 'result') {
    if (state.route === 'chat') {
      renderThreadOnly({ preserveScroll: true });
      const stack = document.querySelector(`[data-result-stack="${cssEscape(run.id)}"]`);
      if (stack) stack.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else scrollToBottom(true);
    } else if (isActivePageRun(run)) {
      applyPageRunResult(run, session);
      renderPageOnly();
      setTimeout(() => scrollToPageResults(), 40);
    }
    renderTopbarOnly();
    renderInspectorOnly();
    return;
  }
  if (event.type === 'run-end') return;
  scheduleLiveRefresh(run);
}

function isActivePageRun(run) {
  if (state.route === 'chat') return false;
  if (state.route === 'calibration') return ['calibration', 'calibration-verify', 'joint-identify'].includes(run.action);
  if (state.route === 'diagnosis') return run.action === 'visual';
  return false;
}

function scheduleLiveRefresh(run) {
  if (liveTimers.has(run.id)) return;
  const timer = setTimeout(() => {
    liveTimers.delete(run.id);
    refreshLiveRun(run);
  }, 110);
  liveTimers.set(run.id, timer);
}

function refreshLiveRun(run) {
  if (!run) return;
  const selector = `[data-run-card="${cssEscape(run.id)}"]`;
  const card = document.querySelector(selector);
  if (card) {
    const message = card.closest('.msg-assistant');
    if (message) {
      const text = message.querySelector('.assistant-text');
      if (text) text.textContent = summaryForRun(run);
    }
    const logWasOpen = run.logOpen;
    card.outerHTML = renderRunInline(run);
    if (logWasOpen) {
      const log = document.querySelector(`#run-log-${cssEscape(run.id)}`);
      if (log) log.scrollTop = log.scrollHeight;
    }
    if (isNearBottom(dom.viewport)) scrollToBottom(false);
  } else if (state.route !== 'chat' && isActivePageRun(run)) {
    renderPageOnly();
  }
  renderInspectorOnly();
  updateElapsedLabels();
}

function cssEscape(value) {
  if (window.CSS && CSS.escape) return CSS.escape(String(value));
  return String(value).replace(/["\\]/g, '\\$&');
}

function finalizeRun(run, session, { connectionLost = false } = {}) {
  if (!run || run.finalized) return;
  run.finalized = true;
  if (run.status === 'running') {
    run.status = connectionLost ? 'failed' : 'completed';
    run.endedAt = Date.now();
    run.done = true;
  }
  if (run.status === 'failed') run.logOpen = true;

  const completed = run.status === 'completed';
  const cancelled = !completed && /取消|已停止/.test(run.error || '');
  session.status = completed ? 'success' : cancelled ? 'stopped' : 'fail';
  session.lastResult = run.result || session.lastResult;

  applyPageRunResult(run, session);
  if (!completed) {
    if (run.action === 'calibration' || run.action === 'calibration-verify') {
      state.calRunning = false;
    }
    if (run.action === 'visual') {
      state.diagnosis.submitting = false;
    }
  }

  if (state.route === 'chat') {
    if (run.result) {
      // 结果卡片已在 result 事件时渲染并滚动到卡片顶部；
      // run-end 只就地更新运行卡片，避免把刚滚到的结果位置重置。
      refreshLiveRun(run);
    } else {
      renderThreadOnly({ preserveScroll: true });
      if (isNearBottom(dom.viewport)) scrollToBottom(false);
    }
  } else if (isActivePageRun(run)) {
    renderPageOnly();
    setTimeout(() => scrollToPageResults(), 40);
  }
  renderSidebarOnly();
  renderTopbarOnly();
  renderComposerOnly();
  renderInspectorOnly();

  if (completed) {
    const demo = run.demo ? '演示' : '任务';
    toast(`${demo}完成。${summarizeResult(run.result).slice(0, 90)}`, { type: 'ok', title: '完成', timeout: 5000 });
  } else if (cancelled) {
    toast('本地运行已停止。请现场确认机器人状态；断连不等于机器人停止。', {
      type: 'warn',
      title: '已停止',
      timeout: 6000
    });
  } else {
    toast(run.error || '运行失败，请查看日志。', { type: 'error', title: '任务失败', timeout: 7000 });
  }

  updateElapsedLabels();
  refreshStatus();
  if (run.action === 'calibration' || run.action === 'calibration-verify') {
    ensureCalibration(true);
  }
  if (run.action === 'joint-identify') {
    ensureCalibration(true);
  }
  if (run.action === 'visual' && state.route === 'diagnosis') {
    // 页面已在 applyPageRunResult 中更新
  }

  if (state.pendingApproval && run.action === 'workflow') {
    state.pendingApproval = false;
    const summary = run.result && run.result.planSummary;
    if (summary && summary.ready > 0 && session.lastPlan) {
      setTimeout(() => openApprovalModal(session, session.lastPlan), 120);
    } else {
      toast('计划里没有可自动执行的单元，或计划未生成。请先处理人工项。', {
        type: 'warn',
        title: '无法执行',
        timeout: 6000
      });
    }
  }
}

function applyPageRunResult(run, session) {
  if (!run || !run.result) return;
  if (run.action === 'calibration') {
    state.calResult = run.result;
    state.calResultRunId = run.id;
    state.calRunning = false;
    const offset = run.result.calibration && run.result.calibration.offset;
    if (offset) state.calVerify.offset = offset.candidateOffset;
  } else if (run.action === 'calibration-verify') {
    if (state.calResult && state.calResult.calibration) {
      state.calResult.calibration.verify = run.result.calibration ? run.result.calibration.verify : null;
    } else {
      state.calResult = run.result;
    }
    state.calRunning = false;
  } else if (run.action === 'joint-identify') {
    state.identify.result = run.result;
    state.identify.runId = run.id;
    const j = run.result.jointIdentify;
    if (j) {
      state.identify.phase = j.phase || null;
      if (j.status === 'identified' && j.jointId) state.identify.jointId = j.jointId;
      if (j.status === 'zero_captured' && j.jointId) state.identify.jointId = j.jointId;
      if (j.status === 'baseline_saved') state.identify.baseline = j;
      state.calRunning = false;
    }
  } else if (run.action === 'visual') {
    state.diagnosis.result = run.result;
    state.diagnosis.runId = run.id;
    state.diagnosis.submitting = false;
  } else if (run.action === 'demo') {
    // 会话聊天中展示
  }
}

export { startActionRun, cssEscape, refreshLiveRun };
