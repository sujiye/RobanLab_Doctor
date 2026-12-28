import { api } from './api.js';
import { state, applyTheme, createSession } from './store.js';
import { dom, renderAll, updateElapsedLabels, onResize, focusComposer } from './controllers/view.js';
import { createFileInput } from './controllers/diagnosis.js';
import { parseLocation, ALLOWED_PAGES, loadRouteData, handleRoute } from './controllers/navigation.js';
import { bindEvents } from './controllers/events.js';
import { toast } from './controllers/overlays.js';

let booted = false;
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
