import { state, applyTheme, activeSession } from '../store.js';
import { renderSidebar, renderTopbar, renderThread, renderComposer, renderInspector } from '../components.js';
import { renderPage } from '../pages.js';
import { fmtDuration, isNearBottom } from '../util.js';

const dom = {};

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

export {
  dom, renderAll, updateElapsedLabels, onResize, focusComposer, renderPageOnly,
  renderInspectorOnly, renderSidebarOnly, renderComposerOnly, renderRunnerState,
  renderThreadOnly, scrollToBottom, updateDocumentTitle, renderTopbarOnly,
  activeSessionOrNull, autoResizeComposer
};
