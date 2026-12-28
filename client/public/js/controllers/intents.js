import { state, ensureSession, suggestionText } from '../store.js';
import { QUICK_ACTIONS, inferIntent, slashCommand } from '../intents.js';
import { toast, openModelModal, openConnectModal } from './overlays.js';
import { renderComposerOnly, renderRunnerState } from './view.js';
import { go } from './navigation.js';
import { sendToModel } from './chat.js';
import { addUserMessage, addAssistantText, suggestionActions, MODE_LABEL } from './messages.js';
import { requestApproval, openCancelConfirm } from './confirmation.js';
import { runDemo } from './demo.js';
import { startActionRun } from './runs.js';

/* ------------------------------- actions ------------------------------- */

async function handleSend() {
  if (state.run && state.run.status === 'running') {
    toast('已有任务在运行。请先等待完成或停止。', { type: 'warn' });
    return;
  }
  if (state.chat && state.chat.streaming) {
    toast('模型正在回复，请先等待或点击停止。', { type: 'warn' });
    return;
  }
  const text = state.composerValue.trim();
  if (!text && !state.attachments.length) return;
  state.slash.open = false;

  if (state.attachments.length) {
    const attachments = state.attachments.slice();
    for (const item of attachments) {
      state.diagnosis.images.push({ ...item });
    }
    state.attachments = [];
    if (text) {
      state.diagnosis.description = state.diagnosis.description || text;
    }
    state.composerValue = '';
    renderComposerOnly();
    await go('diagnosis');
    toast('图片已加入视觉诊断。补充可见事实后开始诊断。', { type: 'info' });
    return;
  }

  if (text.startsWith('/')) {
    const [, name] = text.split(/\s+/);
    const rest = text.slice(1 + (name || '').length).trim();
    await executeSlash(String(name || '').toLowerCase(), rest);
    return;
  }

  if (/^(模型设置|接入模型|API\s*Key|apiKey)$/i.test(text)) {
    state.composerValue = '';
    renderComposerOnly();
    openModelModal();
    return;
  }

  if (state.model && state.model.configured) {
    await sendToModel(text);
    return;
  }

  state.composerValue = '';
  renderComposerOnly();
  const intent = inferIntent(text);
  await dispatchIntent(intent, { userText: text });
}

async function executeSlash(name, rest = '') {
  state.slash.open = false;
  state.composerValue = '';
  renderComposerOnly();
  if (!name) return;
  const command = slashCommand(name);
  if (!command) {
    addUserMessage(`/${name}`);
    addAssistantText(`未知命令：/${name}\n\n${suggestionText()}`, suggestionActions());
    renderRunnerState({ forceBottom: true });
    return;
  }
  if (['selfcheck', 'plan', 'auto'].includes(name)) {
    await dispatchIntent(
      { kind: 'workflow', mode: name, requiresRobot: true },
      { userText: `/${name}${rest ? ' ' + rest : ''}` }
    );
    return;
  }
  if (name === 'repair') {
    await requestApproval();
    return;
  }
  if (name === 'calibrate') {
    state.calTab = 'calibrate';
    await go('calibration', { tab: 'calibrate' });
    return;
  }
  if (name === 'identify') {
    state.calTab = 'identify';
    await go('calibration', { tab: 'identify' });
    return;
  }
  if (name === 'diagnose') {
    if (rest) state.diagnosis.description = rest;
    await go('diagnosis');
    return;
  }
  if (name === 'report') { await go('reports'); return; }
  if (name === 'kb') { await go('kb'); return; }
  if (name === 'safety') { await go('safety'); return; }
  if (name === 'connect') { openConnectModal(ensureSession()); return; }
  if (name === 'model') { openModelModal(); return; }
  if (name === 'demo') {
    await dispatchIntent({ kind: 'demo' }, { userText: '/demo' });
  }
}

async function dispatchIntent(intent, { userText = '' } = {}) {
  if (!intent || intent.kind === 'empty') return;
  const session = ensureSession();

  if (intent.kind === 'navigate') {
    if (intent.page === 'calibration' && intent.tab) state.calTab = intent.tab;
    if (intent.page === 'diagnosis' && userText && !/^视觉|看图|图片|照片|诊断$/.test(userText)) {
      state.diagnosis.description = userText;
    }
    await go(intent.page, intent.tab ? { tab: intent.tab } : {});
    return;
  }
  if (intent.kind === 'connect') {
    openConnectModal(session);
    return;
  }
  if (intent.kind === 'model') {
    openModelModal();
    return;
  }
  if (intent.kind === 'cancel') {
    if (state.run && state.run.status === 'running') openCancelConfirm();
    else toast('当前没有正在运行的任务。', { type: 'info' });
    return;
  }
  if (intent.kind === 'demo') {
    await runDemo(userText || '运行演示');
    return;
  }
  if (intent.kind === 'chat') {
    addUserMessage(userText);
    addAssistantText('我在。可以让我做只读自检、查看修复计划，或用 /demo 看一次演示。');
    renderRunnerState({ forceBottom: true });
    return;
  }
  if (intent.kind === 'unknown') {
    addUserMessage(userText || '（未识别）');
    addAssistantText(`我还不能把这句话映射成安全动作。\n\n${suggestionText()}`, suggestionActions());
    renderRunnerState({ forceBottom: true });
    return;
  }
  if (intent.requiresRobot && !session.robot) {
    state.pendingIntent = { intent, userText };
    openConnectModal(session);
    return;
  }
  if (intent.kind === 'approval') {
    await requestApproval();
    return;
  }
  if (intent.kind === 'workflow') {
    await startActionRun({
      action: 'workflow',
      mode: intent.mode,
      userText: userText || MODE_LABEL[intent.mode] || intent.mode,
      approval: {}
    });
  }
}

async function handleQuick(quickId) {
  const action = QUICK_ACTIONS.find((item) => item.id === quickId);
  if (!action) return;
  if (action.intent.kind === 'navigate') {
    await go(action.intent.page, action.intent.tab ? { tab: action.intent.tab } : {});
    return;
  }
  await dispatchIntent(action.intent, { userText: action.label });
}

async function runIntentMode(mode) {
  if (!mode) return;
  await dispatchIntent({ kind: 'workflow', mode, requiresRobot: true }, { userText: MODE_LABEL[mode] || mode });
}

export { dispatchIntent, handleQuick, runIntentMode, handleSend, executeSlash };
