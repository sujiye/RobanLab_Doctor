import { api } from '../api.js';
import { state, ensureSession, activeSession } from '../store.js';
import { dispatchIntent } from './intents.js';
import { requestApproval } from './confirmation.js';
import { openCodeRepair } from './code-repair.js';
import { toast, openConnectModal } from './overlays.js';
import { ensureModelServerSession } from './chat.js';
import { go } from './navigation.js';
import { runDemo } from './demo.js';
import { handleMotionProposal } from './motion.js';

async function handleRunProposal(el) {
  const action = el.dataset.kind;
  const description = el.dataset.description || '';
  if (!action) return;
  el.disabled = true;
  try {
    if (action === 'selfcheck' || action === 'plan' || action === 'auto_dry_run') {
      const mode = action === 'auto_dry_run' ? 'auto' : action;
      const label = action === 'selfcheck' ? '只读自检' : action === 'plan' ? '修复计划' : '自动修复 dry-run';
      await dispatchIntent(
        { kind: 'workflow', mode, requiresRobot: true },
        { userText: `模型建议：${label}` }
      );
      return;
    }
    if (action === 'repair_confirm') {
      await requestApproval();
      return;
    }
    if (action === 'code_repair') {
      const messageEl = el.closest('[data-msg]');
      const session = activeSession();
      const msg = session && messageEl ? session.messages.find((item) => item.id === messageEl.dataset.msg) : null;
      const proposal = msg && msg.proposal ? msg.proposal : null;
      const params = proposal && proposal.params ? proposal.params : {};
      await openCodeRepair({
        targetPath: params.targetPath || '',
        edits: Array.isArray(params.edits) ? params.edits : [],
        reason: (proposal && proposal.reason) || '',
        planId: params.planId || null,
        mode: params.mode || 'auto',
        robot: params.robot || null,
        taskMode: params.taskMode || 'repair',
        instruction: params.instruction || ''
      });
      return;
    }
    if (action === 'exec_confirm') {
      const messageEl = el.closest('[data-msg]');
      const session = activeSession();
      const msg = session && messageEl ? session.messages.find((item) => item.id === messageEl.dataset.msg) : null;
      const proposal = msg && msg.proposal ? msg.proposal : null;
      const params = proposal && proposal.params ? proposal.params : {};
      const command = String(params.command || '');
      if (!command) { toast('动作卡缺少要执行的命令', { type: 'error' }); return; }
      if (!session || !session.robot) { toast('当前会话尚未连接机器人', { type: 'warn', title: '无法执行' }); return; }
      const approved = window.confirm('高危命令需要你本人确认\n\n' + command + '\n\n确认由你批准执行这一次吗？');
      if (!approved) return;
      try {
        const serverId = await ensureModelServerSession(session);
        const res = await api.robotExec({ sessionId: serverId, command, confirm: true });
        const out = res && res.exec ? res.exec : {};
        const body = String(out.stdout || out.stderr || '').trim().slice(0, 160);
        toast(`exit=${out.exitCode === undefined ? '?' : out.exitCode}${body ? ' · ' + body : ''}`, {
          type: out.ok ? 'ok' : 'warn', title: '高危命令已批准执行', timeout: 7000
        });
      } catch (error) {
        toast(error && error.message ? error.message : '命令执行失败', { type: 'error', title: '执行失败', timeout: 7000 });
      }
      return;
    }
    if (action === 'calibration') {
      state.calTab = 'calibrate';
      await go('calibration', { tab: 'calibrate' });
      return;
    }
    if (action === 'identify') {
      state.calTab = 'identify';
      await go('calibration', { tab: 'identify' });
      return;
    }
    if (action === 'visual_diagnosis') {
      if (description) state.diagnosis.description = description;
      await go('diagnosis');
      if (description) toast('已把模型建议填入故障描述；请补充图片或可见事实后开始诊断。', { type: 'info' });
      return;
    }
    if (action === 'motion_fault_review') {
      const messageEl = el.closest('[data-msg]');
      const session = activeSession();
      const msg = session && messageEl ? session.messages.find((item) => item.id === messageEl.dataset.msg) : null;
      const proposal = msg && msg.proposal ? msg.proposal : null;
      const params = proposal && proposal.params ? proposal.params : {};
      await go('motion');
      await handleMotionProposal(params, (proposal && proposal.reason) || '');
      return;
    }
    if (action === 'demo') {
      await runDemo('模型建议：运行演示');
      return;
    }
    if (action === 'connect_robot') {
      openConnectModal(ensureSession());
      return;
    }
    if (action === 'open_kb') { await go('kb'); return; }
    if (action === 'open_reports') { await go('reports'); return; }
    if (action === 'open_safety') { await go('safety'); return; }
    toast(`未知的模型动作：${action}`, { type: 'error' });
  } finally {
    if (el.isConnected) el.disabled = false;
  }
}

export { handleRunProposal };
