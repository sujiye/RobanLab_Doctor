import { esc, markdown } from '../../util.js';
import { modalShell } from './layout.js';

function renderConfirmModal({ title, sub, body, confirmLabel = '确认', tone = 'orange', iconName = 'alert-triangle' }) {
  return modalShell({
    title,
    sub,
    iconName,
    tone,
    body,
    narrow: true,
    foot: `<span class="spacer"></span>
      <button class="btn btn-secondary" data-action="close-overlay">取消</button>
      <button class="btn ${tone === 'red' ? 'btn-danger' : 'btn-amber'}" data-action="confirm-pending">${esc(confirmLabel)}</button>`
  });
}

function renderMarkdownModal({ title, sub, markdown: source }) {
  return modalShell({
    title,
    sub,
    iconName: 'file-text',
    wide: true,
    body: `<div class="markdown">${markdown(source || '')}</div>`,
    foot: `<span class="spacer"></span><button class="btn btn-ghost" data-action="close-overlay">关闭</button>`
  });
}

export { renderConfirmModal, renderMarkdownModal };
