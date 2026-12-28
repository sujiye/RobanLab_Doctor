import { state } from '../store.js';
import { renderSlashMenuInner } from '../components.js';
import { inferIntent, slashMatches } from '../intents.js';
import { esc } from '../util.js';
import { icon } from '../icons.js';
import { dom, renderComposerOnly } from './view.js';

/* ------------------------------ composer ------------------------------- */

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

export { openSlashMenu, updateModePill, updateSendButton, updateSlashFromInput, moveCursorSlash };
