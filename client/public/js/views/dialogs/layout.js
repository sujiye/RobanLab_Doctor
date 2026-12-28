import { icon } from '../../icons.js';
import { esc } from '../../util.js';

function modalShell({ title, sub, iconName = 'shield', tone = '', body = '', foot = '', wide = false, narrow = false, headExtra = '' }) {
  return `<div class="modal-backdrop" data-action="close-overlay"></div>
  <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-panel ${wide ? 'wide' : ''} ${narrow ? 'narrow' : ''}">
      <div class="modal-head">
        <div class="modal-head-icon ${tone}">${icon(iconName)}</div>
        <div class="modal-head-text">
          <h2 class="modal-title">${esc(title)}</h2>
          ${sub ? `<p class="modal-sub">${sub}</p>` : ''}
        </div>
        ${headExtra}
        <button class="icon-btn modal-close" data-action="close-overlay" title="关闭">${icon('x')}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>
  </div>`;
}

function drawerShell({ title, sub, iconName = 'file-text', tone = '', body = '', foot = '', headExtra = '' }) {
  return `<div class="drawer-backdrop" data-action="close-overlay"></div>
  <div class="drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="drawer-panel">
      <div class="drawer-head">
        <div class="modal-head-icon ${tone}">${icon(iconName)}</div>
        <div class="modal-head-text">
          <h2 class="modal-title">${esc(title)}</h2>
          ${sub ? `<p class="modal-sub">${sub}</p>` : ''}
        </div>
        ${headExtra}
        <button class="icon-btn modal-close" data-action="close-overlay" title="关闭">${icon('x')}</button>
      </div>
      <div class="drawer-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>
  </div>`;
}

export { modalShell, drawerShell };
