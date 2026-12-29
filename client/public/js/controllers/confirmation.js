import { api } from '../api.js';
import { state, ensureSession, setRobot, planIsFresh } from '../store.js';
import { esc } from '../util.js';
import { icon } from '../icons.js';
import {
  toast, openConnectModal, openApprovalModal, closeOverlay, updateApprovalValidity,
  openConfirmModal, openModelModal
} from './overlays.js';
import { startActionRun } from './runs.js';
import { dom, renderAll, renderTopbarOnly, renderComposerOnly, renderSidebarOnly } from './view.js';

async function requestApproval() {
  if (state.run && state.run.status === 'running') {
    toast('已有任务在运行，等它结束再执行修复。', { type: 'warn' });
    return;
  }
  const session = ensureSession();
  if (!state.attention || state.attention.ok !== true) {
    toast('ATTENTION 不可读取，不能执行修复。', { type: 'error' });
    return;
  }
  if (!session.robot) {
    state.pendingIntent = { intent: { kind: 'approval', requiresRobot: true }, userText: '', restore: true };
    openConnectModal(session);
    return;
  }
  if (planIsFresh(session) && session.lastPlan) {
    const ready = session.lastPlan.planSummary ? session.lastPlan.planSummary.ready : 0;
    if (ready > 0) {
      openApprovalModal(session, session.lastPlan);
    } else {
      toast('当前计划没有可自动执行的单元，只能人工处理。', { type: 'warn', title: '没有可执行动作' });
    }
    return;
  }
  state.pendingApproval = true;
  toast('先运行一次只读修复计划，计划完成后会弹出确认窗口。', { type: 'info', timeout: 5000 });
  const run = await startActionRun({
    action: 'workflow',
    mode: 'plan',
    userText: '先运行只读修复计划',
    label: '修复计划'
  });
  if (!run) state.pendingApproval = false;
}

async function confirmApproval() {
  const checkbox = dom.modalRoot.querySelector('[data-approval="checked"]');
  if (!checkbox || !checkbox.checked) {
    toast('请先勾选确认。', { type: 'warn' });
    return;
  }
  const motion = dom.modalRoot.querySelector('[data-approval="motionAck"]');
  const stop = dom.modalRoot.querySelector('[data-approval="stopPlan"]');
  const approval = {
    confirmRepair: true,
    checked: true,
    motionAck: Boolean(motion && motion.checked),
    motionApproved: Boolean(motion && motion.checked),
    stopPlan: stop ? stop.value.trim() : ''
  };
  if (motion && (!approval.motionAck || approval.stopPlan.length < 6)) {
    toast('该计划包含运动动作：必须逐次批准并填写立即停止方式。', { type: 'error', timeout: 6000 });
    return;
  }
  const button = dom.modalRoot.querySelector('[data-action="confirm-approval"]');
  if (button) {
    button.disabled = true;
    button.innerHTML = `${icon('loader', 'spin')}正在执行…`;
  }
  const session = ensureSession();
  const run = await startActionRun({
    action: 'workflow',
    mode: 'auto',
    approval,
    userText: '确认执行修复',
    label: '执行修复'
  });
  if (run) {
    session.lastPlan = null;
    closeOverlay({ preservePending: true });
    toast('已开始执行。动作来自白名单，执行后会整体复检；该计划已消费。', {
      type: 'warn',
      title: '修复执行中',
      timeout: 6000
    });
  } else if (state.lastRunError && /PLAN_/.test(state.lastRunError.code || '')) {
    closeOverlay({ preservePending: true });
    state.pendingApproval = true;
    toast('服务端计划已失效，正在重新运行只读计划。', { type: 'warn' });
    const planRun = await startActionRun({
      action: 'workflow',
      mode: 'plan',
      userText: '计划已失效，重新运行只读计划',
      label: '修复计划'
    });
    if (!planRun) state.pendingApproval = false;
  } else if (button) {
    button.disabled = false;
    updateApprovalValidity();
    button.innerHTML = `${icon('shield-check')}确认执行`;
  }
}

async function confirmControl() {
  const checkbox = dom.modalRoot.querySelector('[data-control="checked"]');
  if (!checkbox || !checkbox.checked) {
    toast('请先勾选逐次批准。', { type: 'warn' });
    return;
  }
  const pending = state.pendingControl;
  if (!pending) return;
  const session = ensureSession();
  closeOverlay({ preservePending: true });
  const phaseLabel = { baseline: '读取基线', diff: '识别关节', zero: '读取零点' }[pending.phase] || pending.phase;
  state.identify.phase = pending.phase;
  const run = await startActionRun({
    action: 'joint-identify',
    params: { phase: pending.phase, jointId: pending.jointId == null ? undefined : Number(pending.jointId) },
    approval: { controlApproved: true },
    userText: `控制读（${phaseLabel}）`,
    label: `关节 ID 识别 · ${pending.phase}`
  });
  if (run) {
    toast('控制读已开始。不要关闭页面；若状态机未释放请立即停止。', { type: 'warn', timeout: 5000 });
  }
}

function openCancelConfirm() {
  if (!state.run || state.run.status !== 'running') {
    toast('当前没有正在运行的任务。', { type: 'info' });
    return;
  }
  openConfirmModal({
    title: '停止当前运行？',
    sub: '只会终止本地 workflow 进程',
    body: `<div class="callout callout-danger">${icon('alert-triangle')}<div><strong>停止本地进程不等于停止机器人。</strong> 机器人端已经排队的指令可能继续执行；如果涉及运动，必须使用现场验证过的停止方式（硬件急停 / 断电 / 前台 Ctrl-C）。</div></div>
      <div class="kv" style="margin-top:12px">
        <div class="kv-row"><span class="kv-key">任务</span><span class="kv-value">${esc(state.run.label || '')}</span></div>
        <div class="kv-row"><span class="kv-key">当前阶段</span><span class="kv-value">${esc(state.run.activePhase || '—')}</span></div>
      </div>`,
    confirmLabel: '停止本地运行',
    tone: 'red'
  }, { type: 'cancel-run', runId: state.run.id });
}

function openDisconnectConfirm() {
  const session = ensureSession();
  if (!session.robot) {
    toast('尚未连接机器人。', { type: 'info' });
    return;
  }
  openConfirmModal({
    title: '断开机器人？',
    sub: '只清除本次会话的地址与计划',
    body: `<div class="callout callout-info">${icon('info')}<div>不会影响机器人当前运行状态，也不会重启任何节点。断开后需要重新输入当前 IP。</div></div>`,
    confirmLabel: '断开连接'
  }, { type: 'disconnect' });
}

async function confirmPending() {
  const pending = state.pendingConfirm;
  if (!pending) return;
  if (pending.type === 'cancel-run') {
    try {
      await api.cancelRun(pending.runId);
      closeOverlay({ preservePending: true });
    } catch (error) {
      toast(error.message, { type: 'error' });
    }
    return;
  }
  if (pending.type === 'disconnect') {
    const session = ensureSession();
    try {
      if (session.serverId) await api.disconnect(session.serverId);
    } catch (_) { /* ignore */ }
    setRobot(session, null);
    session.serverRobotKey = null;
    session.sshPasswordMem = null;
    closeOverlay({ preservePending: true });
    renderAll();
    toast('已断开本次会话的机器人地址。', { type: 'ok' });
    return;
  }
  if (pending.type === 'clear-model-key') {
    try {
      const result = await api.clearModelKey();
      state.model = result.model || state.model;
      state.modelTest = null;
      closeOverlay({ preservePending: true });
      openModelModal();
      renderTopbarOnly();
      renderComposerOnly();
      renderSidebarOnly();
      toast(
        state.model && state.model.configured
          ? '内存中的 API Key 已清除；服务端环境变量密钥仍可用。'
          : 'API Key 已从客户端服务进程内存清除。',
        { type: 'ok', title: '密钥已清除' }
      );
    } catch (error) {
      toast(error.message, { type: 'error', title: '清除失败' });
    }
  }
}

export {
  requestApproval, openCancelConfirm, openDisconnectConfirm, confirmApproval,
  confirmControl, confirmPending
};
