import { state, ensureSession } from '../store.js';
import {
  renderConnectModal, renderApprovalModal, renderControlModal, renderSettingsModal,
  renderModelModal, renderConfirmModal
} from '../modals.js';
import { esc } from '../util.js';
import { icon } from '../icons.js';
import { dom, renderComposerOnly } from './view.js';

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

export {
  toast, setModal, openModelModal, openConnectModal, closeOverlay, openApprovalModal,
  updateApprovalValidity, openConfirmModal, renderModelModalInPlace, openControlModal,
  setDrawer, openSettingsModal, updateControlValidity
};
