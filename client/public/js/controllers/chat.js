import { api, chatStream } from '../api.js';
import { state, createSession, ensureSession, findSession, addMessage } from '../store.js';
import { isNearBottom } from '../util.js';
import { validateServerSession, connectRobot } from './connection.js';
import {
  dom, renderThreadOnly, scrollToBottom, renderComposerOnly, renderRunnerState,
  updateDocumentTitle, renderTopbarOnly, renderInspectorOnly, renderSidebarOnly,
  renderAll, focusComposer
} from './view.js';
import { cssEscape } from './runs.js';
import { addUserMessage } from './messages.js';
import { MODEL_PROBLEM_RE, MODEL_IPV4_RE, buildModelHistory, redactModelIps, buildModelContext } from './model-context.js';
import { toast, closeOverlay } from './overlays.js';
import { refreshModelStatus } from './model-settings.js';

let modelRenderTimer = null;

/* ------------------------------ model chat ----------------------------- */

async function ensureModelServerSession(session) {
  if (!session) return '';
  await validateServerSession(session);
  if (session.serverId) return session.serverId;
  // 只创建服务端会话用于工具读取历史运行；不连接机器人，避免纯问答被离线设备阻断。
  const created = await api.createSession(session.title);
  session.serverId = created.session ? created.session.id : null;
  session.serverRobotKey = null;
  return session.serverId || '';
}

function modelToolDone(msg, event) {
  for (let index = msg.tools.length - 1; index >= 0; index -= 1) {
    const tool = msg.tools[index];
    if (tool.name === event.name && tool.status === 'running') {
      tool.status = 'done';
      tool.ok = event.ok !== false;
      tool.summary = event.summary || '';
      return;
    }
  }
  msg.tools.push({
    name: event.name,
    label: event.label || event.name,
    status: 'done',
    ok: event.ok !== false,
    summary: event.summary || ''
  });
}

function scheduleModelRender() {
  if (modelRenderTimer) return;
  modelRenderTimer = setTimeout(() => {
    modelRenderTimer = null;
    const chat = state.chat;
    if (!chat || !chat.sessionId) return;
    if (state.activeSessionId !== chat.sessionId || state.route !== 'chat') return;
    const near = isNearBottom(dom.viewport);
    renderThreadOnly({ preserveScroll: true });
    if (near) scrollToBottom(false);
  }, 80);
}

function updateModelTextDom(msg) {
  const chat = state.chat;
  if (!chat || !chat.sessionId) return;
  if (state.activeSessionId !== chat.sessionId || state.route !== 'chat') return;
  const node = document.querySelector(`[data-model-msg="${cssEscape(msg.id)}"]`);
  if (!node) {
    scheduleModelRender();
    return;
  }
  const text = node.querySelector('[data-model-text]');
  if (!text) {
    scheduleModelRender();
    return;
  }
  text.textContent = msg.text;
  if (msg.text) {
    const status = node.querySelector('[data-model-status]');
    if (status) status.remove();
  }
  if (isNearBottom(dom.viewport)) scrollToBottom(false);
}

function handleModelEvent(msg, event) {
  if (!event || !event.type) return;
  switch (event.type) {
    case 'start':
      msg.model = event.model || msg.model;
      msg.provider = event.provider || msg.provider;
      break;
    case 'thinking':
      msg.thinking = event.text || '';
      scheduleModelRender();
      break;
    case 'delta':
      msg.text += event.text || '';
      updateModelTextDom(msg);
      break;
    case 'tool_start':
      msg.tools.push({
        name: event.name,
        label: event.label || event.name,
        status: 'running',
        ok: null,
        summary: ''
      });
      scheduleModelRender();
      break;
    case 'tool_done':
      modelToolDone(msg, event);
      scheduleModelRender();
      break;
    case 'proposal':
      msg.proposal = {
        action: event.action,
        label: event.label,
        button: event.button,
        safe: event.safe !== false,
        reason: event.reason || '',
        params: event.params || {}
      };
      scheduleModelRender();
      break;
    case 'notice':
      msg.notice = event.text || '';
      scheduleModelRender();
      break;
    case 'error':
      msg.error = event.message || '模型调用失败';
      scheduleModelRender();
      break;
    case 'done':
      msg.usage = event.usage || msg.usage;
      msg.durationMs = event.durationMs || msg.durationMs;
      msg.model = event.model || msg.model;
      if (event.ok === false && !msg.error) msg.error = '模型调用失败，请检查模型设置。';
      break;
    default:
      break;
  }
}

async function sendToModel(text) {
  const session = ensureSession();
  addUserMessage(text);
  const placeholder = addMessage(session, {
    role: 'assistant',
    kind: 'model',
    streaming: true,
    text: '',
    thinking: '',
    tools: [],
    proposal: null,
    notice: '',
    error: null,
    stopped: false,
    model: state.model ? state.model.model : null,
    provider: state.model ? state.model.provider : null
  });

  state.composerValue = '';
  state.slash.open = false;
  state.attachments = [];
  const controller = new AbortController();
  state.chat = {
    streaming: true,
    controller,
    messageId: placeholder.id,
    sessionId: session.id,
    startedAt: Date.now(),
    model: state.model ? { ...state.model } : null
  };
  renderComposerOnly();
  renderRunnerState({ forceBottom: true });
  updateDocumentTitle();

  try {
    // 描述故障且消息带当前机器人 IP：先做一次只读 SSH 验证自动连接（与 Windows 原生端一致），
    // 成功后再把问题交给模型 Agent 自主调查；模型历史/上下文中一律不含 IP。
    if (MODEL_PROBLEM_RE.test(text)) {
      const ipMatch = MODEL_IPV4_RE.exec(text);
      if (ipMatch && (!session.robot || session.robot.host !== ipMatch[0])) {
        try {
          const user = String(state.settings.sshUser || 'lemon').trim();
          const port = Number(state.settings.sshPort) || 22;
          await connectRobot(session, { host: ipMatch[0], user, port, proxy: '' });
          toast('已从当前消息识别地址并验证 SSH；接下来由 Agent 自主选择只读实测。', {
            type: 'ok', title: 'SSH 已验证', timeout: 4200
          });
          renderTopbarOnly();
        } catch (error) {
          toast(error && error.message ? error.message : '自动连接失败', {
            type: 'warn', title: 'SSH 验证未通过', timeout: 6500
          });
        }
      }
    }
    if (controller.signal.aborted) return;
    let serverSessionId = '';
    try {
      serverSessionId = await ensureModelServerSession(session);
    } catch (_) {
      // 工具历史不可用时仍允许自由问答。
    }
    const messages = buildModelHistory(session, placeholder.id);
    if (!messages.length || messages[messages.length - 1].role !== 'user') {
      messages.push({ role: 'user', content: redactModelIps(text) });
    }
    const context = buildModelContext(session);
    await chatStream({ sessionId: serverSessionId, messages, context }, {
      onEvent(event) { handleModelEvent(placeholder, event); }
    }, controller.signal);
  } catch (error) {
    if (error && error.name === 'AbortError') {
      if (!placeholder.stopped) placeholder.stopped = true;
    } else {
      placeholder.error = error && error.message ? error.message : '模型请求失败';
      if (error && error.status === 428) {
        try { await refreshModelStatus(); } catch (_) { /* ignore */ }
      }
      toast(placeholder.error, { type: 'error', title: '模型调用失败', timeout: 7000 });
    }
  } finally {
    placeholder.streaming = false;
    if (!placeholder.text && !placeholder.proposal && !placeholder.error && !placeholder.stopped) {
      placeholder.error = '模型没有返回可显示的内容。可以重试，或检查模型设置。';
    }
    if (state.chat.messageId === placeholder.id) {
      state.chat.streaming = false;
      state.chat.controller = null;
    }
    const stillActive = state.activeSessionId === session.id && state.route === 'chat';
    if (stillActive) {
      renderThreadOnly({ preserveScroll: true });
      if (isNearBottom(dom.viewport)) scrollToBottom(false);
      renderComposerOnly();
      renderInspectorOnly();
    }
    renderTopbarOnly();
    renderSidebarOnly();
    updateDocumentTitle();
  }
}

function stopModelChat() {
  const chat = state.chat;
  if (!chat || !chat.streaming) return;
  const session = chat.sessionId ? findSession(chat.sessionId) : null;
  const msg = session ? session.messages.find((item) => item.id === chat.messageId) : null;
  if (msg) {
    msg.stopped = true;
    msg.streaming = false;
  }
  const controller = chat.controller;
  chat.streaming = false;
  chat.controller = null;
  if (controller) {
    try { controller.abort(); } catch (_) { /* ignore */ }
  }
  renderRunnerState({ forceBottom: true });
  updateDocumentTitle();
  toast('已停止模型回复。模型没有执行任何机器人动作。', {
    type: 'warn',
    title: '已停止',
    timeout: 5000
  });
}

function abortModelChatSilently() {
  const chat = state.chat;
  if (!chat || !chat.streaming) return;
  const session = chat.sessionId ? findSession(chat.sessionId) : null;
  const msg = session ? session.messages.find((item) => item.id === chat.messageId) : null;
  if (msg) {
    msg.stopped = true;
    msg.streaming = false;
  }
  const controller = chat.controller;
  chat.streaming = false;
  chat.controller = null;
  if (controller) {
    try { controller.abort(); } catch (_) { /* ignore */ }
  }
}

function startNewSession() {
  abortModelChatSilently();
  createSession('新的诊断会话');
  state.composerValue = '';
  state.attachments = [];
  state.slash.open = false;
  state.pendingIntent = null;
  closeOverlay({ preservePending: true });
  state.route = 'chat';
  if (location.hash !== '#/') {
    location.hash = '#/';
  } else {
    renderAll({ forceBottom: false });
  }
  setTimeout(() => focusComposer(), 60);
}

export {
  sendToModel, ensureModelServerSession, startNewSession, abortModelChatSilently,
  stopModelChat
};
