import { api, subscribeRun, readFileAsDataURL, uploadImage, chatStream } from './api.js';
import {
  state,
  applyTheme,
  saveSettings,
  resetSettings,
  createSession,
  ensureSession,
  activeSession,
  findSession,
  selectSession,
  addMessage,
  setSessionTitleFromText,
  setRobot,
  createRun,
  applyRunEvent,
  registerPlanFromRun,
  planIsFresh,
  navigate,
  setRouteFromHash,
  suggestionText,
  getRun
} from './store.js';
import {
  renderSidebar,
  renderTopbar,
  renderThread,
  renderComposer,
  renderInspector,
  renderRunInline,
  renderSlashMenuInner,
  summarizeResult,
  summaryForRun,
  latestRunOf,
  latestProbeOf
} from './components.js';
import { renderPage, kbResultsHtml, reportListHtml } from './pages.js';
import { QUICK_ACTIONS, inferIntent, slashMatches, slashCommand } from './intents.js';
import {
  renderConnectModal,
  renderApprovalModal,
  renderControlModal,
  renderSettingsModal,
  renderModelModal,
  renderCaseDrawer,
  renderArtifactDrawer,
  renderCodeRepairModal,
  renderConfirmModal
} from './modals.js';
import {
  esc,
  fmtDuration,
  fmtRelative,
  copyText,
  downloadText,
  isNearBottom,
  fileNameOf,
  uid
} from './util.js';
import { icon } from './icons.js';

const dom = {};
let fileInput = null;
let booted = false;
let liveTimers = new Map();
let modelRenderTimer = null;
let kbPromise = null;
let reportsPromise = null;
let calibrationPromise = null;
let reportToken = 0;

const ALLOWED_PAGES = new Set(['chat', 'kb', 'reports', 'calibration', 'diagnosis', 'safety']);
const MODE_LABEL = {
  probe: '只读探测',
  selfcheck: '只读自检',
  diagnose: '只读诊断',
  all: '完整自检报告',
  plan: '修复计划',
  repair: '修复阶段 dry-run',
  verify: '修复与复检',
  auto: '自动修复 dry-run'
};

/* --------------------------------- boot -------------------------------- */

document.addEventListener('DOMContentLoaded', boot);

async function boot() {
  dom.app = document.getElementById('app');
  dom.sidebar = document.getElementById('sidebar');
  dom.topbar = document.getElementById('topbar');
  dom.viewport = document.getElementById('viewport');
  dom.composerHost = document.getElementById('composer-host');
  dom.inspector = document.getElementById('inspector');
  dom.modalRoot = document.getElementById('modal-root');
  dom.drawerRoot = document.getElementById('drawer-root');
  dom.toastRoot = document.getElementById('toast-root');

  applyTheme();
  createFileInput();
  printWelcomeToConsole();

  const parsed = parseLocation();
  state.route = parsed.page;
  state.routeQuery = parsed.query;
  if (!ALLOWED_PAGES.has(state.route)) {
    state.route = 'chat';
    history.replaceState(null, '', '#/');
  }

  createSession('新的诊断会话');
  if (state.route === 'calibration' && state.routeQuery.get('tab')) {
    state.calTab = ['calibrate', 'identify', 'artifacts'].includes(state.routeQuery.get('tab'))
      ? state.routeQuery.get('tab') : 'calibrate';
  }

  bindEvents();

  const [statusResult, attentionResult, modelResult] = await Promise.allSettled([
    api.status(),
    api.attention(),
    api.modelStatus()
  ]);
  if (statusResult.status === 'fulfilled') state.status = statusResult.value;
  if (attentionResult.status === 'fulfilled') state.attention = attentionResult.value;
  if (modelResult.status === 'fulfilled') {
    state.model = modelResult.value.model || null;
  } else if (state.status && state.status.model) {
    state.model = state.status.model;
  }

  if (attentionResult.status === 'rejected') {
    toast(attentionResult.reason.message, { type: 'error', title: '安全规则读取失败' });
  }
  if (statusResult.status === 'fulfilled' && state.status.activeRun) {
    toast(`服务端仍有任务在运行：${state.status.activeRun.label}。新任务会被阻止，请等待或重启本地服务。`, {
      type: 'warn',
      title: '有后台运行',
      timeout: 8000
    });
  }

  booted = true;
  renderAll({ forceBottom: state.route === 'chat' });
  loadRouteData();

  setInterval(updateElapsedLabels, 1000);
  window.addEventListener('resize', onResize);
  window.addEventListener('hashchange', () => {
    if (!booted) return;
    handleRoute();
  });

  if (state.route === 'chat' && window.innerWidth > 720) {
    setTimeout(() => focusComposer(), 80);
  }
}

function printWelcomeToConsole() {
  try {
    console.info(
      '%cRobanLab Doctor Console%c  本地诊断工作台 · 安全门禁在服务端\n' +
      '机器人 IP 只保存在当前进程内存，不写入知识库或本地存储。',
      'color:#5fd0ab;font-weight:600',
      'color:#8a9992'
    );
  } catch (_) { /* ignore */ }
}

/* ------------------------------- render -------------------------------- */

function activeSessionOrNull() {
  return activeSession();
}

function renderAll({ forceBottom = false, resetScroll = false } = {}) {
  applyTheme();
  const isPage = state.route !== 'chat';
  dom.app.classList.toggle('is-page', isPage);
  if (!isPage && window.innerWidth > 1220) dom.app.classList.remove('inspector-open');

  renderSidebarOnly();
  renderTopbarOnly();

  const session = activeSessionOrNull();
  const previousScroll = dom.viewport.scrollTop;
  if (isPage) {
    dom.inspector.innerHTML = '';
    dom.composerHost.style.display = 'none';
    dom.composerHost.innerHTML = '';
    dom.viewport.innerHTML = renderPage(state);
    dom.viewport.scrollTop = resetScroll ? 0 : previousScroll;
  } else {
    dom.composerHost.style.display = 'block';
    dom.composerHost.innerHTML = renderComposer(state, session);
    dom.inspector.innerHTML = renderInspector(state);
    const near = isNearBottom(dom.viewport);
    const hasMessages = Boolean(session && session.messages && session.messages.length);
    dom.viewport.innerHTML = renderThread(state, session);
    if (!hasMessages) dom.viewport.scrollTop = 0;
    else if (forceBottom || near) scrollToBottom(false);
    else dom.viewport.scrollTop = previousScroll;
    autoResizeComposer();
  }
  updateDocumentTitle();
}

function renderSidebarOnly() {
  if (!dom.sidebar) return;
  const scroller = dom.sidebar.querySelector('.side-scroll');
  const top = scroller ? scroller.scrollTop : 0;
  dom.sidebar.innerHTML = renderSidebar(state);
  const next = dom.sidebar.querySelector('.side-scroll');
  if (next) next.scrollTop = top;
}

function renderTopbarOnly() {
  if (dom.topbar) dom.topbar.innerHTML = renderTopbar(state);
}

function renderInspectorOnly() {
  if (state.route !== 'chat') return;
  if (!dom.inspector) return;
  const previous = dom.inspector.querySelector('.inspector-body');
  const scrollTop = previous ? previous.scrollTop : 0;
  dom.inspector.innerHTML = renderInspector(state);
  const next = dom.inspector.querySelector('.inspector-body');
  if (next) next.scrollTop = scrollTop;
}

function renderComposerOnly({ focus = false } = {}) {
  if (state.route !== 'chat') return;
  const session = activeSessionOrNull();
  dom.composerHost.innerHTML = renderComposer(state, session);
  autoResizeComposer();
  if (focus) focusComposer(true);
}

function renderThreadOnly({ forceBottom = false, preserveScroll = true } = {}) {
  if (state.route !== 'chat') return;
  const session = activeSessionOrNull();
  const near = isNearBottom(dom.viewport);
  const previous = dom.viewport.scrollTop;
  dom.viewport.innerHTML = renderThread(state, session);
  if (forceBottom || (preserveScroll && near)) scrollToBottom(false);
  else dom.viewport.scrollTop = previous;
}

function renderPageOnly() {
  if (state.route === 'chat') return;
  dom.viewport.innerHTML = renderPage(state);
}

function renderRunnerState({ forceBottom = false } = {}) {
  renderSidebarOnly();
  renderTopbarOnly();
  if (state.route === 'chat') {
    renderThreadOnly({ forceBottom });
    renderComposerOnly();
    renderInspectorOnly();
  } else {
    renderPageOnly();
  }
  updateDocumentTitle();
}

function updateDocumentTitle() {
  const session = activeSessionOrNull();
  const pageTitle = {
    kb: '知识库',
    reports: '报告',
    calibration: '零位标定',
    diagnosis: '视觉诊断',
    safety: '安全规则'
  }[state.route];
  const title = state.route === 'chat'
    ? (session ? session.title : '新的诊断会话')
    : pageTitle;
  document.title = `${title} · RobanLab Doctor`;
}

function scrollToBottom(smooth = true) {
  if (!dom.viewport) return;
  dom.viewport.scrollTo({
    top: dom.viewport.scrollHeight,
    behavior: smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto'
  });
}

function focusComposer(atEnd = false) {
  const input = document.getElementById('composer-input');
  if (!input) return;
  input.focus();
  if (atEnd) {
    const length = input.value.length;
    try { input.setSelectionRange(length, length); } catch (_) { /* ignore */ }
  }
}

function autoResizeComposer() {
  const input = document.getElementById('composer-input');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(180, Math.max(50, input.scrollHeight)) + 'px';
}

function updateElapsedLabels() {
  document.querySelectorAll('[data-elapsed]').forEach((node) => {
    const started = Number(node.dataset.start);
    const ended = node.dataset.end ? Number(node.dataset.end) : Date.now();
    if (Number.isFinite(started)) {
      node.textContent = fmtDuration(Math.max(0, ended - started));
    }
  });
}

function onResize() {
  if (!dom.app) return;
  if (window.innerWidth > 1220) dom.app.classList.remove('inspector-open');
  if (window.innerWidth > 980) dom.app.classList.remove('sidebar-open');
}

/* -------------------------------- routing ------------------------------ */

function parseLocation() {
  const raw = (location.hash || '#/').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const page = pathPart.split('/').filter(Boolean)[0] || 'chat';
  return { page, query: new URLSearchParams(queryPart || '') };
}

async function go(page, params = {}) {
  if (page === 'calibration' && params.tab) state.calTab = params.tab;
  const query = new URLSearchParams(params).toString();
  const target = page === 'chat' ? '#/' : `#/${page}${query ? `?${query}` : ''}`;
  closeMobileChrome();
  if (location.hash === target) {
    setRouteFromHash();
    await handleRoute();
  } else {
    location.hash = target;
  }
}

async function handleRoute() {
  const parsed = parseLocation();
  let page = parsed.page;
  if (!ALLOWED_PAGES.has(page)) {
    page = 'chat';
    history.replaceState(null, '', '#/');
  }
  state.route = page;
  state.routeQuery = parsed.query;
  if (page === 'calibration' && parsed.query.get('tab')) {
    const tab = parsed.query.get('tab');
    if (['calibrate', 'identify', 'artifacts'].includes(tab)) state.calTab = tab;
  }
  closeMobileChrome();
  renderAll({ forceBottom: page === 'chat', resetScroll: true });
  await loadRouteData();
}

async function loadRouteData() {
  if (state.route === 'kb') await ensureKb();
  else if (state.route === 'reports') await ensureReports();
  else if (state.route === 'calibration') await ensureCalibration();
}

function closeMobileChrome() {
  dom.app.classList.remove('sidebar-open', 'inspector-open');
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

/* ------------------------------- loaders ------------------------------- */

async function ensureKb(force = false) {
  if (kbPromise) return kbPromise;
  if (state.kb && !force) return state.kb;
  state.loadingKb = true;
  if (state.route === 'kb') renderPageOnly();
  kbPromise = (async () => {
    try {
      const data = await api.kb();
      state.kb = data;
      if (state.inspectorTab === 'kb') renderInspectorOnly();
      return data;
    } catch (error) {
      toast(error.message, { type: 'error', title: '知识库加载失败' });
      return null;
    } finally {
      state.loadingKb = false;
      if (state.route === 'kb') renderPageOnly();
      kbPromise = null;
    }
  })();
  return kbPromise;
}

async function ensureReports(force = false) {
  if (reportsPromise) return reportsPromise;
  if (state.reports && !force) return state.reports;
  state.loadingReports = true;
  if (state.route === 'reports') renderPageOnly();
  reportsPromise = (async () => {
    try {
      const data = await api.reports();
      state.reports = data.reports || [];
      if (state.route === 'reports') {
        if (!state.reportId && state.reports.length) {
          state.reportId = state.reports[0].id;
          state.reportContent = null;
        }
        renderPageOnly();
        if (state.reportId && (!state.reportContent || state.reportContent.id !== state.reportId)) {
          loadReport(state.reportId, { silent: true });
        }
      }
      if (state.inspectorTab === 'report') renderInspectorOnly();
      return state.reports;
    } catch (error) {
      toast(error.message, { type: 'error', title: '报告加载失败' });
      return null;
    } finally {
      state.loadingReports = false;
      if (state.route === 'reports') renderPageOnly();
      reportsPromise = null;
    }
  })();
  return reportsPromise;
}

async function loadReport(id, { silent = false } = {}) {
  if (!id) return;
  if (!silent) {
    state.reportId = id;
    state.reportContent = null;
    if (state.route === 'reports') renderPageOnly();
  }
  const token = ++reportToken;
  try {
    const data = await api.report(id);
    if (token !== reportToken) return;
    if (state.reportId !== id) return;
    state.reportContent = data;
    if (state.route === 'reports') renderPageOnly();
  } catch (error) {
    if (token !== reportToken) return;
    toast(error.message, { type: 'error', title: '报告读取失败' });
    state.reportContent = null;
    if (state.route === 'reports') renderPageOnly();
  }
}

async function ensureCalibration(force = false) {
  if (calibrationPromise) return calibrationPromise;
  if (state.calibrationData && !force) return state.calibrationData;
  state.loadingCalibration = true;
  calibrationPromise = (async () => {
    try {
      const data = await api.calibration();
      state.calibrationData = data;
      if (state.route === 'calibration') renderPageOnly();
      return data;
    } catch (error) {
      toast(error.message, { type: 'error', title: '标定产物加载失败' });
      return null;
    } finally {
      state.loadingCalibration = false;
      calibrationPromise = null;
    }
  })();
  return calibrationPromise;
}

async function refreshStatus() {
  try {
    state.status = await api.status();
    renderSidebarOnly();
  } catch (_) { /* ignore */ }
}

async function reloadAttention({ silent = false } = {}) {
  try {
    state.attention = await api.attention();
    if (state.route === 'safety' || state.route === 'chat') renderAll();
    if (!silent) {
      toast(state.attention.ok ? 'ATTENTION 已重新读取' : 'ATTENTION 不可读取', {
        type: state.attention.ok ? 'ok' : 'error'
      });
    }
  } catch (error) {
    toast(error.message, { type: 'error', title: '安全规则读取失败' });
  }
}

/* ---------------------------- server session --------------------------- */

function robotKeyOf(robot) {
  if (!robot) return null;
  return [robot.host, robot.user || 'lemon', robot.port || 22, robot.proxy || ''].join('|');
}

async function validateServerSession(session) {
  if (!session || !session.serverId) return;
  try {
    const payload = await api.getSession(session.serverId);
    const server = payload && payload.session ? payload.session : null;
    if (!server) {
      session.serverId = null;
      session.serverRobotKey = null;
      return;
    }
    const robot = session.robot;
    const serverRobot = server.robot || null;
    if (robot && (!serverRobot || serverRobot.host !== robot.host || serverRobot.port !== robot.port)) {
      session.serverRobotKey = null;
    }
  } catch (error) {
    if (error && error.status === 404) {
      // 服务端重启或空闲过期后内存会话已清空；下次请求前重建，避免旧 id 让工具拿不到机器人上下文。
      session.serverId = null;
      session.serverRobotKey = null;
    }
    // 校验本身网络失败时不强制重建，保留原 id 让实际请求返回真实错误。
  }
}

async function ensureServerSession(session) {
  await validateServerSession(session);
  if (!session.serverId) {
    const created = await api.createSession(session.title);
    session.serverId = created.session.id;
    session.serverRobotKey = null;
  }
  if (session.robot) {
    const key = robotKeyOf(session.robot);
    if (session.serverRobotKey !== key) {
      await api.connect({
        sessionId: session.serverId,
        host: session.robot.host,
        user: session.robot.user,
        port: session.robot.port,
        proxy: session.robot.proxy || ''
      });
      session.serverRobotKey = key;
    }
  } else if (session.serverRobotKey) {
    try {
      await api.disconnect(session.serverId);
    } catch (_) { /* ignore */ }
    session.serverRobotKey = null;
  }
  return session.serverId;
}

async function connectRobot(session, data) {
  if (!session.serverId) {
    const created = await api.createSession(session.title);
    session.serverId = created.session.id;
    session.serverRobotKey = null;
  }
  const connected = await api.connect({
    sessionId: session.serverId,
    host: data.host,
    user: data.user,
    port: data.port,
    proxy: data.proxy || ''
  });
  const applied = connected && connected.session && connected.session.robot
    ? connected.session.robot
    : data;
  session.serverRobotKey = robotKeyOf(applied);
  setRobot(session, applied);
  return applied;
}

function setConnectBusy(form, busy) {
  if (!form) return;
  const submit = form.querySelector('button[type="submit"]')
    || (form.id ? document.querySelector(`button[form="${CSS.escape(form.id)}"]`) : null);
  if (!submit) return;
  if (busy) {
    submit.dataset.originalHtml = submit.innerHTML;
    submit.disabled = true;
    submit.textContent = '连接中…';
  } else {
    submit.disabled = false;
    if (submit.dataset.originalHtml) {
      submit.innerHTML = submit.dataset.originalHtml;
      delete submit.dataset.originalHtml;
    }
  }
}

function connectErrorText(error) {
  const tail = error && error.data && Array.isArray(error.data.stderrTail)
    ? error.data.stderrTail.filter(Boolean).join(' / ')
    : '';
  return tail ? `${error.message}（${tail}）` : (error.message || 'SSH 连接失败');
}

/* ------------------------------ toasts --------------------------------- */

function toast(message, { type = 'info', title = '', timeout = 4200 } = {}) {
  if (!dom.toastRoot) return;
  while (dom.toastRoot.children.length >= 3) dom.toastRoot.firstElementChild.remove();
  const iconName = type === 'ok' ? 'check-circle' : type === 'error' ? 'x-circle' : type === 'warn' ? 'alert-triangle' : 'info';
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.innerHTML = `${icon(iconName)}<div class="toast-text">${title ? `<b>${esc(title)}</b>` : ''}${esc(message)}</div>`;
  dom.toastRoot.appendChild(node);
  setTimeout(() => {
    node.classList.add('is-out');
    setTimeout(() => node.remove(), 220);
  }, timeout);
}

/* ------------------------------- overlays ------------------------------ */

function setModal(type, html) {
  state.modal = { type };
  dom.modalRoot.innerHTML = html;
  requestAnimationFrame(() => {
    const focus = dom.modalRoot.querySelector('input[autofocus], textarea[autofocus], input, textarea');
    if (focus && window.innerWidth > 720) focus.focus();
  });
}

function setDrawer(type, html, data = {}) {
  state.drawer = { type, ...data };
  dom.drawerRoot.innerHTML = html;
}

function closeOverlay({ preservePending = false } = {}) {
  const type = state.modal ? state.modal.type : null;
  if (type === 'connect' && !preservePending) {
    if (state.pendingIntent && state.pendingIntent.userText) {
      state.composerValue = state.pendingIntent.userText;
      renderComposerOnly({ focus: true });
    }
    state.pendingIntent = null;
  }
  if (type === 'approval') {
    state.pendingApproval = false;
  }
  state.modal = null;
  state.drawer = null;
  state.pendingConfirm = null;
  dom.modalRoot.innerHTML = '';
  dom.drawerRoot.innerHTML = '';
}

function openConnectModal(session) {
  const target = session || ensureSession();
  setModal('connect', renderConnectModal(state, target));
}

function openSettingsModal() {
  setModal('settings', renderSettingsModal(state));
}

function openModelModal() {
  state.modelTest = null;
  setModal('model', renderModelModal(state));
}

function renderModelModalInPlace() {
  if (!state.modal || state.modal.type !== 'model') return false;
  dom.modalRoot.innerHTML = renderModelModal(state);
  return true;
}

/* --------------------------- 学生代码受控修复 --------------------------- */

function codeRepairState() {
  if (!state.codeRepair) {
    state.codeRepair = {
      targetPath: '', resolvedMode: '', edits: [], reason: '', planId: null,
      preview: null, apply: null, rollback: null, backups: [],
      pendingRollback: null, busy: false, error: null, generation: 0
    };
  }
  return state.codeRepair;
}

function renderCodeRepairModalInPlace() {
  if (!state.modal || state.modal.type !== 'codeRepair') return;
  dom.modalRoot.innerHTML = renderCodeRepairModal(state);
}

async function withCodeSession(work) {
  const session = ensureSession();
  let serverId = await ensureServerSession(session);
  try {
    return await work(serverId);
  } catch (error) {
    if (error && error.status === 404 && !error.code) {
      // 仅当 404 来自“会话不存在或已过期”时重建会话并重试一次；业务 404（FILE_NOT_FOUND 等）原样返回。
      session.serverId = null;
      session.serverRobotKey = null;
      serverId = await ensureServerSession(session);
      return work(serverId);
    }
    throw error;
  }
}

async function openCodeRepair(proposal) {
  const targetPath = String((proposal && proposal.targetPath) || '').trim();
  if (!targetPath) {
    toast('模型动作卡没有给出 targetPath，无法预览补丁。', { type: 'warn', title: '缺少目标脚本路径' });
    return;
  }
  const rawEdits = proposal && Array.isArray(proposal.edits) ? proposal.edits : [];
  const edits = rawEdits
    .filter((e) => e && typeof e.oldText === 'string' && typeof e.newText === 'string')
    .map((e) => ({ oldText: e.oldText, newText: e.newText }));
  const cr = codeRepairState();
  cr.generation += 1;
  cr.targetPath = targetPath;
  cr.resolvedMode = '';
  cr.edits = edits;
  cr.reason = String((proposal && proposal.reason) || '');
  cr.planId = null;
  cr.preview = null;
  cr.apply = null;
  cr.rollback = null;
  cr.pendingRollback = null;
  cr.error = null;
  cr.busy = false;
  setModal('codeRepair', renderCodeRepairModal(state));
  if (!edits.length) {
    cr.error = '模型没有给出具体替换内容（edits）。请让模型先只读检查脚本并给出最小替换，再重新提议。';
    renderCodeRepairModalInPlace();
    return;
  }
  await runCodePreview();
  await loadCodeBackups();
}

async function runCodePreview() {
  const cr = codeRepairState();
  if (cr.busy || !cr.targetPath) return;
  if (!cr.edits.length) {
    cr.error = '没有可预览的替换内容（edits）。';
    renderCodeRepairModalInPlace();
    return;
  }
  const generation = cr.generation;
  cr.busy = true;
  cr.error = null;
  cr.planId = null;
  cr.preview = null;
  cr.apply = null;
  cr.rollback = null;
  cr.pendingRollback = null;
  renderCodeRepairModalInPlace();
  try {
    const targetPath = cr.targetPath;
    const edits = cr.edits;
    const reason = cr.reason;
    const response = await withCodeSession((sessionId) => api.codePreview({
      sessionId,
      targetPath,
      mode: 'auto',
      edits,
      reason: reason || undefined
    }));
    if (generation !== cr.generation) return;
    cr.planId = response.planId || null;
    cr.preview = response.preview || null;
    if (response.preview && response.preview.mode) cr.resolvedMode = response.preview.mode;
    if (response.preview && response.preview.targetPath) cr.targetPath = response.preview.targetPath;
  } catch (error) {
    if (generation !== cr.generation) return;
    cr.error = error.message || '生成预览失败';
  } finally {
    if (generation === cr.generation) {
      cr.busy = false;
      renderCodeRepairModalInPlace();
    }
  }
}

async function applyCodeRepair() {
  const cr = codeRepairState();
  if (cr.busy) return;
  const preview = cr.preview;
  const planId = cr.planId;
  if (!preview || !planId) {
    cr.error = '没有有效的补丁预览计划，请先重新预览。';
    renderCodeRepairModalInPlace();
    return;
  }
  if (preview.canApply !== true) {
    cr.error = '当前补丁未通过预检，服务端会拒绝写入。';
    renderCodeRepairModalInPlace();
    return;
  }
  const generation = cr.generation;
  cr.busy = true;
  cr.error = null;
  cr.pendingRollback = null;
  renderCodeRepairModalInPlace();
  try {
    const response = await withCodeSession((sessionId) => api.codeApply({
      sessionId,
      planId,
      expectedBaseHash: preview.baseHash,
      confirm: true
    }));
    if (generation !== cr.generation) return;
    const apply = response.apply || null;
    cr.apply = apply;
    cr.planId = null;
    cr.preview = null;
    cr.rollback = null;
    if (apply) {
      if (apply.targetPath) cr.targetPath = apply.targetPath;
      if (apply.mode) cr.resolvedMode = apply.mode;
      if (apply.verificationStatus === 'static_verified') {
        toast('静态复测通过；不会自动运行脚本，请现场验证后再运行。', { type: 'ok', title: '补丁已写入' });
      } else if (apply.verificationStatus === 'partial_motion_unverified') {
        toast('静态复测通过，但脚本涉及运动；不会自动运行。', { type: 'warn', title: '补丁已写入' });
      } else if (apply.verificationStatus === 'static_failed') {
        toast(apply.autoRolledBack === true ? '已自动回滚' : '请检查结果并决定是否回滚', { type: 'error', title: '补丁已写入但复测未通过' });
      } else {
        toast(apply.status || '', { type: 'ok', title: '补丁已写入' });
      }
    } else {
      toast('', { type: 'ok', title: '补丁已写入' });
    }
    await loadCodeBackups();
    if (state.reports) await ensureReports(true);
  } catch (error) {
    if (generation !== cr.generation) return;
    cr.error = error.message || '写入失败';
    if (error.code === 'CLIENT_TIMEOUT') {
      cr.planId = null;
      cr.preview = null;
      toast('服务端可能已完成写入；请刷新备份确认，不要重复提交', { type: 'warn', title: '写入请求超时' });
      await loadCodeBackups();
      if (state.reports) await ensureReports(true);
    } else {
      toast(error.message || '写入失败', { type: 'error', title: '写入失败' });
    }
  } finally {
    if (generation === cr.generation) {
      cr.busy = false;
      renderCodeRepairModalInPlace();
    }
  }
}

function requestCodeRollback(index) {
  const cr = codeRepairState();
  const backup = cr.backups[index];
  if (!backup) return;
  cr.pendingRollback = backup;
  cr.error = null;
  renderCodeRepairModalInPlace();
}

function cancelCodeRollback() {
  const cr = codeRepairState();
  cr.pendingRollback = null;
  renderCodeRepairModalInPlace();
}

async function confirmCodeRollback() {
  const cr = codeRepairState();
  if (cr.busy) return;
  const backup = cr.pendingRollback;
  if (!backup) return;
  const backupPath = backup.backupPath || '';
  const targetPath = backup.targetPath || cr.targetPath || '';
  if (!backupPath || !targetPath) {
    cr.error = '备份记录缺少路径，无法回滚。';
    renderCodeRepairModalInPlace();
    return;
  }
  const generation = cr.generation;
  const mode = backup.mode || cr.resolvedMode || undefined;
  cr.busy = true;
  cr.error = null;
  renderCodeRepairModalInPlace();
  try {
    const response = await withCodeSession((sessionId) => api.codeRollback({
      sessionId,
      targetPath,
      backupPath,
      mode,
      confirm: true
    }));
    if (generation !== cr.generation) return;
    cr.rollback = response.rollback || null;
    cr.pendingRollback = null;
    cr.apply = null;
    cr.preview = null;
    cr.planId = null;
    toast(fileNameOf(backupPath), { type: 'ok', title: '已回滚到备份' });
    await loadCodeBackups();
    if (state.reports) await ensureReports(true);
  } catch (error) {
    if (generation !== cr.generation) return;
    cr.error = error.message || '回滚失败';
    toast(error.message || '回滚失败', { type: 'error', title: '回滚失败' });
  } finally {
    if (generation === cr.generation) {
      cr.busy = false;
      renderCodeRepairModalInPlace();
    }
  }
}

async function loadCodeBackups() {
  const cr = codeRepairState();
  const targetPath = cr.targetPath;
  if (!targetPath) return;
  const generation = cr.generation;
  try {
    const response = await withCodeSession((sessionId) => api.codeBackups(sessionId, targetPath));
    if (generation !== cr.generation || cr.targetPath !== targetPath) return;
    cr.backups = Array.isArray(response.backups) ? response.backups : [];
    if (state.modal && state.modal.type === 'codeRepair') renderCodeRepairModalInPlace();
  } catch (_) {
    // 备份列表是辅助信息，读取失败不打断预览/写入主流程
  }
}

function openApprovalModal(session, plan) {
  state.approvalPlan = plan;
  setModal('approval', renderApprovalModal(state, session, plan));
  updateApprovalValidity();
}

function openControlModal(session, pending) {
  state.pendingControl = pending;
  setModal('control', renderControlModal(state, session, pending));
  updateControlValidity();
}

function openConfirmModal(config, pendingConfirm) {
  state.pendingConfirm = pendingConfirm;
  setModal('confirm', renderConfirmModal(config));
}

function closeModalOnly() {
  state.modal = null;
  state.pendingConfirm = null;
  dom.modalRoot.innerHTML = '';
}

function updateApprovalValidity() {
  const checkbox = dom.modalRoot.querySelector('[data-approval="checked"]');
  const motion = dom.modalRoot.querySelector('[data-approval="motionAck"]');
  const stop = dom.modalRoot.querySelector('[data-approval="stopPlan"]');
  const button = dom.modalRoot.querySelector('[data-action="confirm-approval"]');
  if (!button) return;
  if (button.dataset.blocked === 'true') {
    button.disabled = true;
    return;
  }
  let ok = Boolean(checkbox && checkbox.checked);
  if (motion) {
    ok = ok && motion.checked && Boolean(stop && stop.value.trim().length >= 6);
  }
  button.disabled = !ok;
}

function updateControlValidity() {
  const checkbox = dom.modalRoot.querySelector('[data-control="checked"]');
  const button = dom.modalRoot.querySelector('[data-action="confirm-control"]');
  if (button) button.disabled = !(checkbox && checkbox.checked);
}

/* ------------------------------ composer ------------------------------- */

function createFileInput() {
  fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.addEventListener('change', onFilePicked);
  document.body.appendChild(fileInput);
}

function inferComposerIntent() {
  return inferIntent(state.composerValue || '');
}

function updateModePill() {
  const current = document.getElementById('composer-mode');
  if (!current) return;
  const intent = state.slash.open ? { kind: 'command' } : inferComposerIntent();
  const wrapper = document.createElement('span');
  wrapper.innerHTML = renderModePill(intent);
  const next = wrapper.firstElementChild;
  if (next) current.replaceWith(next);
}

function renderModePill(intent) {
  const tone = intent.kind === 'approval' ? 'is-orange'
    : ['navigate'].includes(intent.kind) ? 'is-violet'
    : intent.kind === 'workflow' && intent.mode === 'auto' ? 'is-violet' : '';
  const label = {
    workflow: { selfcheck: '只读', probe: '只读 · 探测', plan: '只读 · 计划', auto: '修复 · dry-run' },
    navigate: { calibration: '人工在环', diagnosis: '多证据诊断', kb: '知识库', reports: '报告', safety: '安全规则' }
  };
  const text = intent.kind === 'workflow'
    ? label.workflow[intent.mode] || '只读'
    : intent.kind === 'navigate'
      ? label.navigate[intent.page] || '页面'
      : intent.kind === 'approval' ? '修复 · 需确认'
        : intent.kind === 'command' ? '命令'
          : intent.kind === 'demo' ? '演示'
            : intent.kind === 'connect' ? '连接'
              : intent.kind === 'cancel' ? '取消'
                : intent.kind === 'chat' ? '对话' : intent.kind === 'unknown' ? '未识别' : '只读';
  return `<span class="mode-pill ${tone}" id="composer-mode">${icon('command', 'xs')}${esc(text)}</span>`;
}

function updateSendButton() {
  if (state.run && state.run.status === 'running') return;
  const button = dom.composerHost.querySelector('[data-action="send"]');
  if (!button) return;
  button.disabled = !(state.composerValue.trim() || state.attachments.length);
}

function openSlashMenu() {
  state.slash.open = true;
  state.slash.index = 0;
  if (!state.composerValue) state.composerValue = '/';
  const query = state.composerValue.startsWith('/') ? state.composerValue.slice(1) : '';
  state.slash.items = slashMatches(query);
  renderComposerOnly({ focus: true });
  const input = document.getElementById('composer-input');
  if (input) {
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }
}

function updateSlashFromInput() {
  const value = state.composerValue;
  const isSlash = value.startsWith('/') && !/\s/.test(value);
  if (isSlash) {
    const query = value.slice(1);
    state.slash.items = slashMatches(query);
    state.slash.index = Math.min(state.slash.index, Math.max(0, state.slash.items.length - 1));
    if (!state.slash.open) {
      state.slash.open = true;
      state.slash.index = 0;
      renderComposerOnly({ focus: true });
      const input = document.getElementById('composer-input');
      if (input) {
        const length = input.value.length;
        input.setSelectionRange(length, length);
      }
      return;
    }
    const menu = document.getElementById('slash-menu');
    if (menu) menu.innerHTML = renderSlashMenuInner(state.slash.items, state.slash.index);
  } else if (state.slash.open) {
    state.slash.open = false;
    const menu = document.getElementById('slash-menu');
    if (menu) menu.remove();
    updateModePill();
  }
}

function moveCursorSlash(delta) {
  if (!state.slash.open) return;
  const count = state.slash.items.length;
  if (!count) return;
  state.slash.index = (state.slash.index + delta + count) % count;
  const menu = document.getElementById('slash-menu');
  if (menu) menu.innerHTML = renderSlashMenuInner(state.slash.items, state.slash.index);
}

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

function addUserMessage(text) {
  const session = ensureSession();
  if (!text) return;
  addMessage(session, { role: 'user', text });
  setSessionTitleFromText(session, text);
}

function addAssistantText(text, actions = '') {
  const session = ensureSession();
  addMessage(session, { role: 'assistant', text, actions });
}

function suggestionActions() {
  return `<button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="selfcheck">${icon('stethoscope')}只读自检</button>
    <button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="plan">${icon('book')}修复计划</button>
    <button class="btn btn-ghost btn-sm" data-action="run-demo">${icon('sparkles')}运行演示</button>
    ${state.model && state.model.configured ? '' : `<button class="btn btn-ghost btn-sm" data-action="open-model">${icon('sliders')}接入模型</button>`}`;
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

async function runDemo(userText) {
  const session = ensureSession();
  addUserMessage(userText || '运行演示');
  const result = await startActionRun({
    action: 'demo',
    scenario: 'camera',
    label: '演示 · 下巴相机故障',
    userText: null,
    addChat: true
  });
  if (!result) return;
}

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

const MODEL_IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/;
const MODEL_PROBLEM_RE = /冒烟|焦味|异味|发烫|过热|火花|跌落|摔倒|不动|没反应|没有反应|卡住|卡顿|抖动|异响|下垂|抬不起|动不了|失灵|坏了|故障|异常|报错|错误|黑屏|花屏|没画面|没有画面|无图像|连不上|断网|充不上|掉电|站不稳|听不到|不工作|无法|不能|没数据|无数据|不准|偏移|不对劲|问题|不转|不走|没力气|无力/;

function redactModelIps(value) {
  // 机器人地址只由服务端会话持有；模型历史与上下文中一律脱敏。
  return String(value == null ? '' : value).replace(
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    '[REDACTED_IP]'
  );
}

function buildModelHistory(session, excludeId) {
  const items = [];
  const push = (role, raw) => {
    const content = String(raw || '').trim().slice(0, 6000);
    if (!content) return;
    const last = items[items.length - 1];
    if (last && last.role === role) {
      last.content = `${last.content}\n\n${content}`.slice(0, 7000);
    } else {
      items.push({ role, content });
    }
  };
  for (const msg of session.messages) {
    if (msg.id === excludeId) continue;
    if (msg.role === 'user') {
      push('user', redactModelIps(msg.text));
    } else if (msg.role === 'assistant' && msg.kind === 'model') {
      const parts = [];
      if (msg.text) parts.push(msg.text);
      if (msg.proposal) {
        parts.push(`[已向用户展示动作卡：${msg.proposal.label || msg.proposal.action}] ${msg.proposal.reason || ''}`);
      }
      push('assistant', redactModelIps(parts.join('\n\n')));
    }
  }
  while (items.length && items[0].role !== 'user') items.shift();
  return items.slice(-20);
}

function modelContextChecks(checks) {
  if (!Array.isArray(checks)) return [];
  return checks
    .filter((item) => item && item.status !== 'ok')
    .slice(0, 12)
    .map((item) => ({
      id: item.id || item.label || 'check',
      status: item.status || 'unknown',
      detail: String(item.detail || item.message || '').slice(0, 200)
    }));
}

function buildModelContext(session) {
  const run = latestRunOf(state, session);
  const probe = latestProbeOf(state, session);
  const context = {
    interface: 'RobanLab Doctor 本地客户端',
    route: state.route,
    safety: {
      attentionOk: Boolean(state.attention && state.attention.ok),
      attentionSha256: (state.attention && state.attention.sha256) || null,
      realRepairRequiresConfirm: true
    },
    // 只提供状态，不提供机器人 IP、主机名、用户名或端口。
    robot: {
      connected: Boolean(session && session.robot),
      bodyhubState: probe && probe.bodyhubState ? probe.bodyhubState : null,
      robotModel: probe && probe.robotModel ? probe.robotModel : null
    },
    counts: state.status && state.status.counts ? state.status.counts : null
  };

  if (session && session.lastPlan) {
    context.lastPlan = {
      ageMinutes: Math.max(0, Math.round((Date.now() - session.lastPlan.at) / 60000)),
      planSummary: session.lastPlan.planSummary || null,
      units: (session.lastPlan.plans || []).slice(0, 8).map((plan) => ({
        title: plan.title,
        status: plan.status,
        severity: plan.severity,
        caseId: plan.caseId || null,
        reason: String(plan.reason || '').slice(0, 300)
      }))
    };
  }

  if (run) {
    context.lastRun = {
      label: run.label || null,
      action: run.action || null,
      mode: run.mode || null,
      demo: run.demo === true,
      status: run.status,
      summary: (run.status === 'running' ? summaryForRun(run) : (summarizeResult(run.result) || summaryForRun(run))).slice(0, 900),
      planSummary: (run.result && run.result.planSummary) || null,
      failedChecks: modelContextChecks(run.result && run.result.checks)
    };
  }

  const calibration = state.calResult && state.calResult.calibration;
  if (calibration) {
    context.recentCalibration = {
      offset: calibration.offset ? {
        jointId: calibration.offset.jointId,
        currentOffset: calibration.offset.currentOffset,
        candidateOffset: calibration.offset.candidateOffset,
        status: calibration.offset.status,
        warnings: (calibration.offset.warnings || []).slice(0, 5)
      } : null,
      verify: calibration.verify ? {
        matches: calibration.verify.matches,
        currentOffset: calibration.verify.currentOffset,
        expectedOffset: calibration.verify.expectedOffset
      } : null
    };
  }

  const diagnosis = state.diagnosis.result;
  const general = diagnosis && diagnosis.general && diagnosis.general.generalDiagnosis;
  if (general) {
    context.recentVisualDiagnosis = {
      hypotheses: (general.hypotheses || []).slice(0, 5).map((item) => ({
        cause: String(item.cause || '').slice(0, 400),
        confidence: item.confidence,
        nextChecks: (item.nextChecks || []).slice(0, 5),
        manualActions: (item.manualActions || []).slice(0, 5)
      })),
      needsUserInput: (general.needsUserInput || []).slice(0, 8),
      recommendedWorkflow: general.recommendedWorkflow || null
    };
  }

  return context;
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
        reason: (proposal && proposal.reason) || ''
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
      const params = proposal && proposal.params ? proposal.params : {};
      const supportMode = params.supportMode || 'ground_then_suspended';
      try {
        const serverId = await ensureModelServerSession(session);
        let parsed = null;
        if (params.draftId) {
          parsed = await api.motionFaultDraft(serverId, params.draftId);
        } else if (params.text) {
          parsed = await api.motionParseFaults({
            sessionId: serverId,
            text: params.text,
            supportMode
          });
        }
        const draftId = (parsed && parsed.draftId) || params.draftId || undefined;
        const suggestedIds = Array.isArray(params.resolvedJointIds) ? params.resolvedJointIds : [];
        const parsedIds = parsed ? (parsed.mergedDisabledJointIds || parsed.resolvedJointIds || []) : null;
        if (!parsed && !suggestedIds.length) {
          toast('动作卡缺少待核对的故障描述或草稿编号', { type: 'warn' });
          return;
        }
        const needsClarify = Boolean(parsed && parsed.needsClarification);
        const lines = [];
        if ((parsed && parsed.text) || params.text) lines.push(`故障描述：${(parsed && parsed.text) || params.text}`);
        if (parsed && parsed.llmSummary) lines.push(`语义复核：${parsed.llmSummary}`);
        if (needsClarify) {
          const hints = [
            ...(parsed.ambiguous || []).map((a) => a.question),
            ...(parsed.unmatched || []).map((u) => `未识别描述「${u}」`)
          ];
          lines.push(`存在待澄清/分歧项，需人工核对具体关节：\n- ${hints.join('\n- ')}`);
          if (parsedIds && parsedIds.length) {
            lines.push(`已明确候选：${parsedIds.map((id) => `J${id}`).join('、')}`);
          }
          const defaultInput = [...new Set([...(parsedIds || []), ...suggestedIds])].sort((a, b) => a - b).join(',');
          const rawChoice = window.prompt(
            lines.join('\n') + '\n\n请输入最终确认隔离的关节编号（1–22，逗号分隔；留空表示本次不隔离任何新关节）：',
            defaultInput
          );
          if (rawChoice === null) return;
          const tokens = rawChoice.trim() ? rawChoice.trim().split(/[\s,，、]+/).filter(Boolean) : [];
          const chosenSet = new Set();
          const invalidTokens = [];
          for (const tok of tokens) {
            const m = tok.match(/^(?:[Jj]\s*)?(\d{1,2})$/);
            const num = m ? Number(m[1]) : NaN;
            if (Number.isInteger(num) && num >= 1 && num <= 22) chosenSet.add(num);
            else invalidTokens.push(tok);
          }
          if (invalidTokens.length > 0) {
            toast(`存在无效关节编号「${invalidTokens.join('、')}」，请只输入 1–22 或 J1–J22`, {
              type: 'error', title: '未提交确认', timeout: 6000
            });
            return;
          }
          const chosen = [...chosenSet].sort((a, b) => a - b);
          const confirmed = await api.motionConfirmFaults({
            sessionId: serverId,
            ...(draftId ? { draftId } : {}),
            confirmedJointIds: chosen,
            clarificationResolved: true,
            saveToFleet: false
          });
          const planned = await api.motionPlanSuite({
            sessionId: serverId,
            faultConfirmationId: confirmed.faultConfirmationId,
            supportMode
          });
          const stepList = (planned.steps || []).map((s) => `${s.stepNo}. ${s.testId}`).join(' → ');
          toast(
            `已确认隔离 ${confirmed.effectiveDisabledJointIds.length ? confirmed.effectiveDisabledJointIds.map((id) => `J${id}`).join('、') : '无'}；规划 ${planned.steps.length} 步`,
            { type: 'ok', title: '故障关节隔离已生效', timeout: 7000 }
          );
          addMessage(session, {
            role: 'assistant',
            text: `已确认本次运动隔离关节：${confirmed.effectiveDisabledJointIds.length ? confirmed.effectiveDisabledJointIds.map((id) => `J${id}`).join('、') : '无'}。\n降级验机队列（${supportMode}）：${stepList || '无可执行步骤（建议报修换机）'}`
          });
          render();
          return;
        }

        const displayIds = parsed ? parsedIds : suggestedIds;
        lines.push(`拟隔离关节：${displayIds.length ? displayIds.map((id) => `J${id}`).join('、') : '无（全健康）'}`);
        if (parsed && parsed.excluded && parsed.excluded.length) {
          lines.push(`正常/排除片段：${parsed.excluded.join('；')}`);
        }
        lines.push('\n点击“确定”将在当前会话临时生效该隔离清单并生成降级运动方案（不直接改写台账）。');
        if (!window.confirm(lines.join('\n'))) return;

        const confirmPayload = { sessionId: serverId, saveToFleet: false };
        if (draftId) confirmPayload.draftId = draftId;
        else confirmPayload.confirmedJointIds = displayIds;
        const confirmed = await api.motionConfirmFaults(confirmPayload);
        const planned = await api.motionPlanSuite({
          sessionId: serverId,
          faultConfirmationId: confirmed.faultConfirmationId,
          supportMode
        });
        const stepList = (planned.steps || []).map((s) => `${s.stepNo}. ${s.testId}`).join(' → ');
        toast(
          `已确认隔离 ${confirmed.effectiveDisabledJointIds.length ? confirmed.effectiveDisabledJointIds.map((id) => `J${id}`).join('、') : '无'}；规划 ${planned.steps.length} 步`,
          { type: 'ok', title: '故障关节隔离已生效', timeout: 7000 }
        );
        addMessage(session, {
          role: 'assistant',
          text: `已确认本次运动隔离关节：${confirmed.effectiveDisabledJointIds.length ? confirmed.effectiveDisabledJointIds.map((id) => `J${id}`).join('、') : '无'}。\n降级验机队列（${supportMode}）：${stepList || '无可执行步骤（建议报修换机）'}`
        });
        render();
      } catch (error) {
        toast(error && error.message ? error.message : '故障关节核对失败', { type: 'error', title: '核对失败', timeout: 7000 });
      }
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

function openClearModelKeyConfirm() {
  if (state.chat && state.chat.streaming) {
    toast('模型正在回复，请先停止或等待本轮结束。', { type: 'warn' });
    return;
  }
  const model = state.model || {};
  openConfirmModal({
    title: '清除内存中的 API Key？',
    sub: '不会删除服务端环境变量中的密钥',
    body: `<div class="callout callout-warn">${icon('alert-triangle')}<div><strong>当前密钥只存在于客户端服务进程内存，从未写入磁盘。</strong> 清除后，如果服务端也没有环境变量密钥，自由文本对话会回退到本地规则，模型入口显示为未配置。</div></div>
      <div class="kv" style="margin-top:12px">
        <div class="kv-row"><span class="kv-key">来源</span><span class="kv-value">${model.source === 'env' ? '服务端环境变量' : '本次进程内存'}</span></div>
        <div class="kv-row"><span class="kv-key">环境变量备份</span><span class="kv-value">${model.envAvailable ? '可用' : '无'}</span></div>
      </div>`,
    confirmLabel: '清除内存密钥',
    tone: 'red'
  }, { type: 'clear-model-key' });
}

async function refreshModelStatus() {
  try {
    const result = await api.modelStatus();
    if (result && result.model) state.model = result.model;
    renderTopbarOnly();
    renderComposerOnly();
    renderSidebarOnly();
    return state.model;
  } catch (_) {
    return state.model;
  }
}

function normalizeModelBaseInput(value) {
  const base = String(value || '').trim();
  try {
    const url = new URL(base);
    if (url.hostname.toLowerCase() === 'api.deepseek.com' && (!url.pathname || url.pathname === '/')) {
      return `${url.origin}/anthropic`;
    }
  } catch (_) { /* server validates the URL */ }
  return base;
}

async function handleModelForm(form) {
  const data = new FormData(form);
  const apiKey = String(data.get('apiKey') || '').trim();
  const baseUrl = normalizeModelBaseInput(data.get('baseUrl'));
  const modelName = String(data.get('model') || '').trim();
  const configured = Boolean(state.model && state.model.configured);

  if (apiKey && !/^[\x21-\x7E]+$/.test(apiKey)) {
    toast('API Key 只能包含英文、数字和符号；检测到中文、全角或空白字符，请重新复制密钥。', {
      type: 'warn',
      title: 'API Key 格式不正确'
    });
    const input = form.querySelector('[name="apiKey"]');
    if (input) input.focus();
    return;
  }
  if (!apiKey && !configured) {
    toast('请填写 API Key。也可以先设置服务端环境变量。', { type: 'warn', title: '缺少 API Key' });
    const input = form.querySelector('[name="apiKey"]');
    if (input) input.focus();
    return;
  }
  if (!baseUrl) {
    toast('请填写 Anthropic Messages 兼容的 Base URL。', { type: 'warn' });
    return;
  }
  if (!modelName) {
    toast('请填写模型名称。', { type: 'warn' });
    return;
  }

  const submit = dom.modalRoot.querySelector('button[form="model-form"]');
  const submitHtml = submit ? submit.innerHTML : '';
  if (submit) {
    submit.disabled = true;
    submit.innerHTML = `${icon('loader', 'spin')}正在保存并测试…`;
  }

  const payload = { baseUrl, model: modelName };
  if (apiKey) payload.apiKey = apiKey;

  let saved;
  try {
    saved = await api.saveModelConfig(payload);
  } catch (error) {
    toast(error.message, { type: 'error', title: '模型配置未保存' });
    if (submit) {
      submit.disabled = false;
      submit.innerHTML = submitHtml;
    }
    return;
  }

  state.model = saved.model || state.model;
  state.modelTest = null;
  // 立即重建弹窗：输入过的 Key 不会留在 DOM 里，也不会出现在任何响应中。
  renderModelModalInPlace();
  renderTopbarOnly();
  renderComposerOnly();
  renderSidebarOnly();
  toast('配置已保存到客户端服务进程内存（不写磁盘）。正在测试连通性…', {
    type: 'info',
    title: '已保存',
    timeout: 5000
  });

  try {
    const tested = await api.testModel();
    state.model = tested.model || state.model;
    state.modelTest = { ...(tested.test || {}), ok: true };
    renderModelModalInPlace();
    toast(`模型连通正常，延迟 ${Number((tested.test && tested.test.latencyMs) || 0)} ms。`, {
      type: 'ok',
      title: '连通成功',
      timeout: 5000
    });
  } catch (error) {
    state.modelTest = { ok: false, error: error.message || '模型连通失败' };
    try {
      const current = await api.modelStatus();
      if (current && current.model) state.model = current.model;
    } catch (_) { /* keep saved status */ }
    renderModelModalInPlace();
    toast(error.message, { type: 'error', title: '模型连通失败', timeout: 7000 });
  }
  renderTopbarOnly();
  renderComposerOnly();
  renderSidebarOnly();
}

/* --------------------------- connect / settings ------------------------ */

async function handleConnectForm(form) {
  const data = new FormData(form);
  const host = String(data.get('host') || '').trim();
  const user = String(data.get('user') || state.settings.sshUser).trim();
  const port = Number(data.get('port') || state.settings.sshPort);
  const proxy = String(data.get('proxy') || '').trim();
  const ack = form.querySelector('[name="ack"]');
  if (!host) { toast('请填写机器人 IP。', { type: 'warn' }); return; }
  if (ack && !ack.checked) { toast('请先确认这是机器人当前地址。', { type: 'warn' }); return; }

  const session = ensureSession();
  const pending = state.pendingIntent;
  setConnectBusy(form, true);
  try {
    await connectRobot(session, { host, user, port, proxy });
    saveSettings({ sshUser: user, sshPort: port });
    state.pendingIntent = null;
    closeOverlay({ preservePending: true });
    renderAll();
    toast(`SSH 已验证：${host}。地址只保存在本次会话内存。`, { type: 'ok', title: 'SSH 已验证' });
    if (pending) {
      await dispatchIntent(pending.intent, { userText: pending.userText || '' });
    }
  } catch (error) {
    toast(connectErrorText(error), { type: 'error', title: 'SSH 连接失败', timeout: 12000 });
  } finally {
    setConnectBusy(form, false);
  }
}

async function handleQuickConnect(form) {
  const data = new FormData(form);
  const host = String(data.get('host') || '').trim();
  if (!host) { toast('请填写机器人 IP。', { type: 'warn' }); return; }
  const session = ensureSession();
  setConnectBusy(form, true);
  try {
    await connectRobot(session, {
      host,
      user: state.settings.sshUser,
      port: state.settings.sshPort,
      proxy: ''
    });
    renderAll();
    toast(`SSH 已验证：${host}，开始只读自检。`, { type: 'ok', title: 'SSH 已验证' });
    await dispatchIntent(
      { kind: 'workflow', mode: 'selfcheck', requiresRobot: true },
      { userText: '只读自检' }
    );
  } catch (error) {
    toast(connectErrorText(error), { type: 'error', title: 'SSH 连接失败', timeout: 12000 });
  } finally {
    setConnectBusy(form, false);
  }
}

function handleSettingsSubmit(form) {
  const data = new FormData(form);
  saveSettings({
    theme: String(data.get('theme') || 'dark'),
    sshUser: String(data.get('sshUser') || 'lemon'),
    sshPort: Number(data.get('sshPort') || 22),
    concurrency: Number(data.get('concurrency') || 3)
  });
  closeOverlay({ preservePending: true });
  renderAll();
  toast('设置已保存。机器人 IP 不在本地偏好中。', { type: 'ok' });
}

/* --------------------------- calibration ------------------------------- */

function syncCalFormFromDom() {
  dom.viewport.querySelectorAll('[data-cal-field]').forEach((field) => {
    const key = field.dataset.calField;
    if (!key) return;
    state.calForm[key] = field.type === 'number' ? field.value : field.value;
  });
}

async function handleCalibrationSubmit() {
  const session = ensureSession();
  if (!session.robot) {
    toast('零位标定需要连接机器人（只读 offset 与生成补丁）。', { type: 'warn' });
    openConnectModal(session);
    return;
  }
  syncCalFormFromDom();
  const jointId = Number(state.calForm.jointId);
  const expected = Number(state.calForm.expectedAngle);
  const actual = state.calForm.actualAngle === '' ? NaN : Number(state.calForm.actualAngle);
  const capture = state.calCapture || '';
  if (!Number.isInteger(jointId) || jointId < 1 || jointId > 22) {
    toast('请选择 1–22 的关节。', { type: 'warn' });
    return;
  }
  if (!Number.isFinite(expected)) {
    toast('请填写期望角度。', { type: 'warn' });
    return;
  }
  if (!capture && !Number.isFinite(actual)) {
    toast('请填写实际角度，或选择手机测量 capture JSON。', { type: 'warn' });
    return;
  }
  if (state.calRunning) return;
  state.calRunning = true;
  renderPageOnly();
  const params = {
    jointId,
    layer: state.calForm.layer,
    expectedAngle: expected,
    actualAngle: Number.isFinite(actual) ? actual : undefined,
    capture: capture || undefined,
    sign: Number(state.calForm.sign) === -1 ? -1 : 1,
    note: state.calForm.note || ''
  };
  const run = await startActionRun({
    action: 'calibration',
    params,
    userText: `零位标定 ID${jointId}（期望 ${expected}°，${capture ? '手机 capture' : `实测 ${actual}°`}）`,
    label: `零位标定 · ID${jointId}`
  });
  if (!run) {
    state.calRunning = false;
    renderPageOnly();
  }
}

async function handleCalibrationVerifySubmit() {
  const session = ensureSession();
  if (!session.robot) {
    toast('复检需要连接机器人。', { type: 'warn' });
    openConnectModal(session);
    return;
  }
  const input = dom.viewport.querySelector('[data-cal-verify-offset]');
  const expectedOffset = Number(input ? input.value : state.calVerify.offset);
  if (!Number.isFinite(expectedOffset)) {
    toast('请填写候选 offset。', { type: 'warn' });
    return;
  }
  state.calVerify.offset = expectedOffset;
  const jointInput = dom.viewport.querySelector('[data-cal-verify-joint]');
  const jointId = Number(jointInput ? jointInput.value : (state.calVerify.jointId || state.calForm.jointId));
  if (!Number.isInteger(jointId) || jointId < 1 || jointId > 22) {
    toast('复检需要 1–22 的关节 ID。', { type: 'warn' });
    return;
  }
  state.calVerify.jointId = jointId;
  const run = await startActionRun({
    action: 'calibration-verify',
    params: { jointId, layer: state.calForm.layer, expectedOffset },
    userText: `复检 ID${jointId} offset（期望 ${expectedOffset}°）`,
    label: `复检 ID${jointId} offset`
  });
  if (run) toast('已开始只读复检 offset。', { type: 'info' });
}

async function handleCaptureSelection(select) {
  state.calCapture = String(select.value || '');
  if (!state.calCapture) return;
  try {
    const data = await api.artifact(state.calCapture);
    const record = JSON.parse(data.text);
    const angle = Number(record.angleDeg);
    if (Number.isFinite(angle)) {
      state.calForm.actualAngle = angle;
      const input = dom.viewport.querySelector('[data-cal-field="actualAngle"]');
      if (input) input.value = angle;
      toast(`已从 capture 读取实际角度 ${angle}°。请由你确认测量结果。`, { type: 'info' });
    }
  } catch (error) {
    toast(`读取 capture 失败：${error.message}`, { type: 'error' });
  }
}

function handleGotoCalibrationVerify(joint, offset) {
  state.calTab = 'calibrate';
  state.calForm.jointId = Number(joint) || state.calForm.jointId;
  state.calVerify.offset = offset || '';
  go('calibration', { tab: 'calibrate' });
  toast('先手动 apply 并重启 BodyHub，再在这里复检。', { type: 'info', timeout: 6000 });
}

/* --------------------------- joint identify ---------------------------- */

function openIdentifyControl(phase, presetJoint) {
  const session = ensureSession();
  if (!session.robot) {
    toast('控制读需要先连接机器人。', { type: 'warn' });
    openConnectModal(session);
    return;
  }
  let jointId = presetJoint != null ? Number(presetJoint) : state.identify.jointId;
  if (phase === 'zero') {
    const input = dom.viewport.querySelector('[data-identify-joint]');
    const value = input ? Number(input.value) : Number(jointId);
    if (!Number.isInteger(value) || value < 1 || value > 22) {
      toast('请先填写 1–22 的关节 ID。', { type: 'warn' });
      return;
    }
    jointId = value;
    state.identify.jointId = value;
  }
  openControlModal(session, { phase, jointId });
}

function handleIdentifyToCalibration(joint, angle) {
  state.calTab = 'calibrate';
  state.calForm.jointId = Number(joint) || state.calForm.jointId;
  state.calForm.expectedAngle = 0;
  state.calForm.actualAngle = Number(angle);
  state.calForm.sign = -1;
  state.calForm.note = `手动转动识别 ID${joint} 后零点标定`;
  go('calibration', { tab: 'calibrate' });
  toast('已带入 zeroAngle 与 sign=-1，请确认后生成候选 offset。', { type: 'info' });
}

/* ------------------------------ diagnosis ------------------------------ */

const OBS_SAMPLE = {
  scene: '右前方拍摄，机器人站立，手臂与桌面可见',
  robotPose: '站立，左臂正常，右臂肘部明显下垂',
  affectedPart: '右臂肘关节附近',
  cables: '右臂外侧线缆可见，未看到明显脱落；肘部后方被遮挡',
  connectors: '无法从当前角度确认',
  leds: '胸部指示灯常亮，未看到红色闪烁',
  screenText: '无',
  damage: '未看到明显变形或破损',
  visibleFacts: '右臂肘部明显低于左臂\n右臂外侧线缆外观完整\n胸部指示灯常亮',
  uncertainties: '肘部后方接头被遮挡，无法确认是否松动\n无法从图片判断电机是否上电/扭矩是否正常\n无法判断是零点偏移还是机械卡阻'
};

function syncDiagnosisFromDom() {
  dom.viewport.querySelectorAll('[data-diag-field]').forEach((field) => {
    state.diagnosis[field.dataset.diagField] = field.value;
  });
  dom.viewport.querySelectorAll('[data-obs-field]').forEach((field) => {
    state.diagnosis.observations[field.dataset.obsField] = field.value;
  });
  const json = dom.viewport.querySelector('[data-obs-json]');
  if (json) state.diagnosis.jsonText = json.value;
}

function collectObservations() {
  const d = state.diagnosis;
  if (d.useJson) {
    const raw = String(d.jsonText || '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('observations JSON 必须是对象');
    }
    return parsed;
  }
  const obs = {};
  for (const [key, value] of Object.entries(d.observations)) {
    const text = String(value || '').trim();
    if (!text) continue;
    if (key === 'visibleFacts' || key === 'uncertainties') {
      obs[key] = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    } else {
      obs[key] = text;
    }
  }
  return Object.keys(obs).length ? obs : null;
}

async function handleVisualSubmit() {
  if (state.diagnosis.submitting) return;
  syncDiagnosisFromDom();
  const d = state.diagnosis;
  const description = String(d.description || '').trim();
  if (!description && !d.images.length) {
    toast('至少填写故障描述或添加一张现场图片。', { type: 'warn' });
    return;
  }
  let observations = null;
  try {
    observations = collectObservations();
  } catch (error) {
    toast(error.message, { type: 'error', title: '视觉观察 JSON 有误' });
    return;
  }

  state.diagnosis.submitting = true;
  renderPageOnly();
  try {
    const imagePaths = [];
    for (const item of d.images) {
      if (!item.serverPath) {
        if (!item.file) throw new Error('图片缺少文件内容，请重新添加');
        const uploaded = await uploadImage(item.file);
        item.serverPath = uploaded.path;
      }
      imagePaths.push(item.serverPath);
    }
    let observationsPath = null;
    if (observations) {
      const saved = await api.saveObservations(observations);
      observationsPath = saved.path;
    }
    const run = await startActionRun({
      action: 'visual',
      params: {
        description,
        part: d.part,
        since: d.since,
        recent: d.recent,
        error: d.error,
        images: imagePaths,
        observations: observationsPath
      },
      userText: `视觉诊断：${description ? description.slice(0, 60) : '现场图片'}`,
      label: '视觉诊断'
    });
    if (!run) {
      state.diagnosis.submitting = false;
      renderPageOnly();
    }
  } catch (error) {
    state.diagnosis.submitting = false;
    renderPageOnly();
    toast(error.message, { type: 'error', title: '视觉诊断未开始' });
  }
}

/* ------------------------------- files --------------------------------- */

function openFilePicker() {
  state.attachContext = state.route === 'diagnosis' ? 'diagnosis' : 'composer';
  if (!fileInput) return;
  fileInput.value = '';
  fileInput.click();
}

async function onFilePicked() {
  const files = Array.from(fileInput.files || []);
  if (!files.length) return;
  const context = state.attachContext || 'composer';
  const bucket = context === 'diagnosis' ? state.diagnosis.images : state.attachments;
  const remaining = 6 - bucket.length;
  for (const file of files.slice(0, Math.max(0, remaining))) {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      toast(`跳过非 PNG/JPEG/WebP 文件：${file.name}`, { type: 'warn' });
      continue;
    }
    if (file.size > 12 * 1024 * 1024) {
      toast(`图片过大（上限 12 MB）：${file.name}`, { type: 'warn' });
      continue;
    }
    try {
      const dataUrl = await readFileAsDataURL(file);
      bucket.push({
        id: uid('img'),
        name: file.name,
        size: file.size,
        dataUrl,
        file
      });
    } catch (error) {
      toast(`读取图片失败：${file.name}`, { type: 'error' });
    }
  }
  if (context === 'diagnosis') {
    if (state.route === 'diagnosis') renderPageOnly();
  } else {
    renderComposerOnly({ focus: true });
  }
}

async function addDroppedFiles(files) {
  if (state.route !== 'diagnosis') return;
  const bucket = state.diagnosis.images;
  for (const file of Array.from(files).slice(0, Math.max(0, 6 - bucket.length))) {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) continue;
    if (file.size > 12 * 1024 * 1024) continue;
    try {
      const dataUrl = await readFileAsDataURL(file);
      bucket.push({ id: uid('img'), name: file.name, size: file.size, dataUrl, file });
    } catch (_) { /* ignore */ }
  }
  renderPageOnly();
}

/* ------------------------------- overlays ------------------------------ */

async function openCase(caseId) {
  if (!caseId) return;
  if (!state.kb) await ensureKb();
  const item = state.kb && state.kb.cases.find((entry) => entry.id === caseId);
  if (!item) {
    toast('案例不存在或知识库未加载。', { type: 'warn' });
    return;
  }
  setDrawer('case', renderCaseDrawer(state, item));
}

async function openArtifact(pathValue) {
  if (!pathValue) return;
  setDrawer('artifact', renderArtifactDrawer({ title: '文件内容', pathValue, text: '正在读取…' }), { text: '' });
  try {
    const data = await api.artifact(pathValue);
    setDrawer('artifact', renderArtifactDrawer({ title: fileNameOf(pathValue), pathValue, text: data.text }), { text: data.text });
  } catch (error) {
    setDrawer('artifact', renderArtifactDrawer({ title: fileNameOf(pathValue), pathValue, text: '', error: error.message }), { text: '' });
  }
}

async function openReport(pathValue) {
  if (!pathValue) return;
  state.reportId = pathValue;
  state.reportContent = null;
  await go('reports');
  await ensureReports();
  await loadReport(pathValue);
}

async function copyAction(text) {
  if (!text) return;
  const ok = await copyText(text);
  toast(ok ? '已复制到剪贴板。' : '复制失败，请手动选择。', { type: ok ? 'ok' : 'error' });
}

async function downloadReport() {
  if (!state.reportId) return;
  try {
    let markdown = state.reportContent && state.reportContent.id === state.reportId
      ? state.reportContent.markdown
      : null;
    if (!markdown) {
      const data = await api.report(state.reportId);
      markdown = data.markdown;
    }
    downloadText(fileNameOf(state.reportId), markdown);
    toast('报告已下载。', { type: 'ok' });
  } catch (error) {
    toast(error.message, { type: 'error' });
  }
}

/* ------------------------------- events -------------------------------- */

function bindEvents() {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('submit', onDocumentSubmit);
  document.addEventListener('input', onDocumentInput);
  document.addEventListener('change', onDocumentChange);
  document.addEventListener('keydown', onDocumentKeydown);

  document.addEventListener('dragover', (event) => {
    const zone = event.target.closest && event.target.closest('.dropzone');
    if (!zone) return;
    event.preventDefault();
    zone.classList.add('is-over');
  });
  document.addEventListener('dragleave', (event) => {
    const zone = event.target.closest && event.target.closest('.dropzone');
    if (zone) zone.classList.remove('is-over');
  });
  document.addEventListener('drop', async (event) => {
    const zone = event.target.closest && event.target.closest('.dropzone');
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove('is-over');
    await addDroppedFiles(event.dataTransfer.files);
  });
}

async function onDocumentClick(event) {
  const el = event.target.closest && event.target.closest('[data-action]');
  if (!el) return;
  if (el.disabled) return;
  const action = el.dataset.action;

  if (el.tagName === 'A') event.preventDefault();

  try {
    switch (action) {
      case 'toggle-sidebar':
        dom.app.classList.toggle('sidebar-open');
        break;
      case 'toggle-inspector':
        if (window.innerWidth <= 1220) dom.app.classList.toggle('inspector-open');
        else dom.app.classList.toggle('inspector-hidden');
        break;
      case 'new-session':
        startNewSession();
        break;
      case 'select-session': {
        abortModelChatSilently();
        selectSession(el.dataset.session);
        state.composerValue = '';
        state.attachments = [];
        state.slash.open = false;
        go('chat');
        break;
      }
      case 'navigate':
        await go(el.dataset.page, el.dataset.tab ? { tab: el.dataset.tab } : {});
        break;
      case 'connect':
        state.pendingIntent = null;
        openConnectModal(ensureSession());
        break;
      case 'disconnect':
        openDisconnectConfirm();
        break;
      case 'quick':
        await handleQuick(el.dataset.quick);
        break;
      case 'quick-intent':
        await runIntentMode(el.dataset.intent);
        break;
      case 'run-demo':
        await runDemo('运行演示');
        break;
      case 'open-model':
        openModelModal();
        break;
      case 'toggle-model-key': {
        const input = document.getElementById('model-api-key');
        if (!input) break;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        const label = show ? '隐藏 API Key' : '显示 API Key';
        el.title = label;
        el.setAttribute('aria-label', label);
        break;
      }
      case 'clear-model-key':
        openClearModelKeyConfirm();
        break;
      case 'stop-chat':
        stopModelChat();
        break;
      case 'run-proposal':
        await handleRunProposal(el);
        break;
      case 'send':
        await handleSend();
        break;
      case 'cancel-run':
        openCancelConfirm();
        break;
      case 'attach-image':
        openFilePicker();
        break;
      case 'remove-attachment': {
        state.attachments = state.attachments.filter((item) => item.id !== el.dataset.id);
        renderComposerOnly({ focus: true });
        break;
      }
      case 'remove-diag-image':
        state.diagnosis.images = state.diagnosis.images.filter((item) => item.id !== el.dataset.id);
        renderPageOnly();
        break;
      case 'toggle-slash':
        if (state.slash.open) {
          state.slash.open = false;
          renderComposerOnly({ focus: true });
        } else {
          openSlashMenu();
        }
        break;
      case 'slash-select':
        await executeSlash(el.dataset.command);
        break;
      case 'expand-checks': {
        const card = el.closest('[data-check-card]');
        if (!card) break;
        card.querySelectorAll('[data-extra]').forEach((row) => row.removeAttribute('hidden'));
        const more = el.closest('.check-more');
        if (more) more.innerHTML = '<span class="faint small">已显示全部检查项</span>';
        break;
      }
      case 'toggle-run-log': {
        const run = getRun(el.dataset.run);
        if (!run) break;
        run.logOpen = !run.logOpen;
        refreshLiveRun(run);
        if (run.logOpen) {
          setTimeout(() => {
            const log = document.querySelector(`#run-log-${cssEscape(run.id)}`);
            if (log) log.scrollTop = log.scrollHeight;
          }, 30);
        }
        break;
      }
      case 'open-report':
        await openReport(el.dataset.path);
        break;
      case 'copy':
        await copyAction(el.dataset.copy || '');
        break;
      case 'download-report':
        await downloadReport();
        break;
      case 'download-text': {
        const text = state.drawer && state.drawer.text ? state.drawer.text : '';
        downloadText(el.dataset.filename || 'artifact.txt', text, 'text/plain;charset=utf-8');
        break;
      }
      case 'open-artifact':
        await openArtifact(el.dataset.path);
        break;
      case 'open-case':
        await openCase(el.dataset.case);
        break;
      case 'request-approval':
        await requestApproval();
        break;
      case 'confirm-approval':
        await confirmApproval();
        break;
      case 'confirm-control':
        await confirmControl();
        break;
      case 'confirm-pending':
        await confirmPending();
        break;
      case 'code-preview':
        await runCodePreview();
        break;
      case 'code-apply':
        await applyCodeRepair();
        break;
      case 'code-rollback-request':
        requestCodeRollback(Number(el.dataset.index));
        break;
      case 'code-rollback-cancel':
        cancelCodeRollback();
        break;
      case 'code-rollback-confirm':
        await confirmCodeRollback();
        break;
      case 'code-refresh-backups':
        await loadCodeBackups();
        break;
      case 'close-overlay':
        closeOverlay();
        break;
      case 'inspector-tab':
        state.inspectorTab = el.dataset.tab;
        renderInspectorOnly();
        if (state.inspectorTab === 'kb' && !state.kb) ensureKb();
        if (state.inspectorTab === 'report' && !state.reports) ensureReports();
        break;
      case 'focus-run': {
        const session = activeSessionOrNull();
        const run = (state.run && state.run.status === 'running') ? state.run : latestRunOf(state, session);
        if (run) {
          const card = document.querySelector(`[data-run-card="${cssEscape(run.id)}"]`);
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        break;
      }
      case 'theme-toggle':
        saveSettings({ theme: state.settings.theme === 'dark' ? 'light' : 'dark' });
        renderAll({ forceBottom: state.route === 'chat' });
        break;
      case 'open-settings':
        openSettingsModal();
        break;
      case 'reset-settings':
        resetSettings();
        closeOverlay({ preservePending: true });
        renderAll();
        toast('已恢复默认偏好（不涉及机器人地址）。', { type: 'ok' });
        break;
      case 'kb-segment':
        state.kbFilter.segment = el.dataset.segment || 'all';
        renderPageOnly();
        break;
      case 'report-filter':
        state.reportFilter = el.dataset.filter || 'all';
        renderPageOnly();
        break;
      case 'select-report':
        if (state.reportId !== el.dataset.path) loadReport(el.dataset.path);
        break;
      case 'refresh-kb':
        await ensureKb(true);
        break;
      case 'refresh-reports':
        await ensureReports(true);
        break;
      case 'refresh-calibration':
        await ensureCalibration(true);
        break;
      case 'reload-attention':
        await reloadAttention();
        break;
      case 'cal-tab':
        state.calTab = el.dataset.tab;
        renderPageOnly();
        break;
      case 'cal-joint': {
        const id = Number(el.dataset.joint);
        state.calForm.jointId = id;
        dom.viewport.querySelectorAll('.joint-btn').forEach((button) => {
          button.classList.toggle('is-active', Number(button.dataset.joint) === id);
        });
        break;
      }
      case 'goto-calibration-verify':
        handleGotoCalibrationVerify(el.dataset.joint, el.dataset.offset);
        break;
      case 'identify-run':
        openIdentifyControl(el.dataset.phase, el.dataset.joint);
        break;
      case 'identify-to-calibration':
        handleIdentifyToCalibration(el.dataset.joint, el.dataset.angle);
        break;
      case 'fill-obs-example':
        state.diagnosis.observations = { ...OBS_SAMPLE };
        state.diagnosis.useJson = false;
        renderPageOnly();
        toast('已填入示例观察，请按实际画面修改。', { type: 'info' });
        break;
      case 'toggle-obs-json': {
        syncDiagnosisFromDom();
        if (state.diagnosis.useJson) {
          try {
            const parsed = JSON.parse(state.diagnosis.jsonText || '{}');
            const next = {};
            for (const key of Object.keys(state.diagnosis.observations)) {
              if (parsed[key] == null) continue;
              next[key] = Array.isArray(parsed[key]) ? parsed[key].join('\n') : String(parsed[key]);
            }
            state.diagnosis.observations = { ...state.diagnosis.observations, ...next };
            state.diagnosis.useJson = false;
          } catch (error) {
            toast('JSON 解析失败，先修正格式。', { type: 'error' });
            return;
          }
        } else {
          let obs = null;
          try { obs = collectObservations(); } catch (_) { obs = null; }
          state.diagnosis.jsonText = JSON.stringify(obs || {}, null, 2);
          state.diagnosis.useJson = true;
        }
        renderPageOnly();
        break;
      }
      case 'reset-diagnosis':
        state.diagnosis.result = null;
        state.diagnosis.runId = null;
        renderPageOnly();
        break;
      default:
        break;
    }
  } catch (error) {
    toast(error.message || '操作失败', { type: 'error' });
  }
}

async function onDocumentSubmit(event) {
  const form = event.target.closest && event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;
  try {
    if (kind === 'connect') await handleConnectForm(form);
    else if (kind === 'quick-connect') await handleQuickConnect(form);
    else if (kind === 'settings') handleSettingsSubmit(form);
    else if (kind === 'model') await handleModelForm(form);
    else if (kind === 'calibration') await handleCalibrationSubmit();
    else if (kind === 'calibration-verify') await handleCalibrationVerifySubmit();
    else if (kind === 'visual') await handleVisualSubmit();
  } catch (error) {
    toast(error.message || '表单提交失败', { type: 'error' });
  }
}

function onDocumentInput(event) {
  const target = event.target;
  if (!target || !target.closest) return;

  if (target.matches('[data-composer]')) {
    state.composerValue = target.value;
    autoResizeComposer();
    updateModePill();
    updateSendButton();
    updateSlashFromInput();
    return;
  }

  if (target.matches('[data-cal-field]')) {
    const key = target.dataset.calField;
    state.calForm[key] = target.value;
    if (key === 'actualAngle') {
      state.calCapture = '';
      const select = dom.viewport.querySelector('[data-cal-capture]');
      if (select) select.value = '';
    }
    return;
  }

  if (target.matches('[data-cal-verify-offset]')) {
    state.calVerify.offset = target.value;
    return;
  }

  if (target.matches('[data-cal-verify-joint]')) {
    state.calVerify.jointId = target.value;
    return;
  }

  if (target.matches('[data-identify-joint]')) {
    state.identify.jointId = target.value;
    const zeroButton = document.querySelector('[data-action="identify-run"][data-phase="zero"]');
    const value = Number(target.value);
    if (zeroButton) {
      zeroButton.disabled = !(Number.isInteger(value) && value >= 1 && value <= 22);
    }
    return;
  }

  if (target.matches('[data-diag-field]')) {
    state.diagnosis[target.dataset.diagField] = target.value;
    return;
  }

  if (target.matches('[data-obs-field]')) {
    state.diagnosis.observations[target.dataset.obsField] = target.value;
    return;
  }

  if (target.matches('[data-obs-json]')) {
    state.diagnosis.jsonText = target.value;
    return;
  }

  if (target.matches('[data-search="kb"]')) {
    state.kbFilter.query = target.value;
    const container = document.getElementById('kb-results');
    if (container) container.innerHTML = kbResultsHtml(state);
    return;
  }

  if (target.matches('[data-search="reports"]')) {
    state.reportQuery = target.value;
    const container = document.getElementById('report-list');
    if (container) container.innerHTML = reportListHtml(state);
    return;
  }

  if (target.matches('[data-approval="stopPlan"], [data-approval="checked"], [data-approval="motionAck"]')) {
    updateApprovalValidity();
    return;
  }

  if (target.matches('[data-control="checked"]')) {
    updateControlValidity();
  }
}

function onDocumentChange(event) {
  const target = event.target;
  if (!target || !target.closest) return;
  if (target.matches('[data-cal-capture]')) {
    handleCaptureSelection(target);
  }
  if (target.matches('[data-approval="checked"], [data-approval="motionAck"], [data-control="checked"]')) {
    updateApprovalValidity();
    updateControlValidity();
  }
}

function onDocumentKeydown(event) {
  const tag = event.target && event.target.tagName;
  const inComposer = event.target && event.target.matches && event.target.matches('[data-composer]');

  if (event.key === 'Escape') {
    if (state.modal || state.drawer) {
      closeOverlay();
      event.preventDefault();
      return;
    }
    if (state.slash.open) {
      state.slash.open = false;
      renderComposerOnly({ focus: true });
      event.preventDefault();
      return;
    }
    if (dom.app.classList.contains('sidebar-open') || dom.app.classList.contains('inspector-open')) {
      dom.app.classList.remove('sidebar-open', 'inspector-open');
      event.preventDefault();
      return;
    }
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    focusComposer(true);
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    startNewSession();
    return;
  }

  if (inComposer && state.slash.open) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveCursorSlash(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveCursorSlash(-1);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const item = state.slash.items[state.slash.index];
      if (item) executeSlash(item.name);
      return;
    }
  }

  if (inComposer && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    handleSend();
    return;
  }

  if (inComposer && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    handleSend();
    return;
  }

  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if (event.key === '/' && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    focusComposer();
    openSlashMenu();
  }
}
