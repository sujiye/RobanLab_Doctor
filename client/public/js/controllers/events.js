import { state, saveSettings, resetSettings, ensureSession, selectSession, getRun } from '../store.js';
import { latestRunOf } from '../components.js';
import { kbResultsHtml, reportListHtml } from '../pages.js';
import { downloadText } from '../util.js';
import {
  addDroppedFiles, openFilePicker, OBS_SAMPLE, syncDiagnosisFromDom, collectObservations,
  handleVisualSubmit
} from './diagnosis.js';
import {
  dom, renderComposerOnly, renderPageOnly, renderInspectorOnly, activeSessionOrNull,
  renderAll, autoResizeComposer, focusComposer
} from './view.js';
import { startNewSession, abortModelChatSilently, stopModelChat } from './chat.js';
import { go } from './navigation.js';
import {
  openConnectModal, openModelModal, closeOverlay, openSettingsModal, toast,
  updateApprovalValidity, updateControlValidity
} from './overlays.js';
import {
  openDisconnectConfirm, openCancelConfirm, requestApproval, confirmApproval,
  confirmControl, confirmPending
} from './confirmation.js';
import { handleQuick, runIntentMode, handleSend, executeSlash } from './intents.js';
import { runDemo } from './demo.js';
import { openClearModelKeyConfirm, handleModelForm } from './model-settings.js';
import { handleRunProposal } from './proposals.js';
import { openSlashMenu, updateModePill, updateSendButton, updateSlashFromInput, moveCursorSlash } from './composer.js';
import { refreshLiveRun, cssEscape } from './runs.js';
import { openReport, copyAction, downloadReport, openArtifact, openCase } from './artifacts.js';
import {
  runCodePreview, applyCodeRepair, requestCodeRollback, cancelCodeRollback,
  confirmCodeRollback, loadCodeBackups
} from './code-repair.js';
import { ensureKb, ensureReports, loadReport, ensureCalibration, reloadAttention, refreshKbHeatmap, searchKnowledgeApi } from './resources.js';
import {
  ensureMotion, loadMotionExecutions, selectMotionCase, parseMotionFaults, toggleMotionJoint, addMotionJoint,
  confirmMotionFaults, clearMotionConfirmation, planMotionSuite, prepareMotion, executeMotion, submitMotionObservation
} from './motion.js';
import {
  handleGotoCalibrationVerify, openIdentifyControl, handleIdentifyToCalibration,
  handleCalibrationSubmit, handleCalibrationVerifySubmit, handleCaptureSelection
} from './calibration.js';
import { handleConnectForm, handleQuickConnect, handleSettingsSubmit } from './settings.js';
import {
  ensureFleet, fleetAdd, fleetDelete, fleetToggle, fleetCompare, fleetRepair, fleetBatch,
  fleetGenerateReport, fleetExportMd, fleetLoadReport
} from './fleet.js';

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
      case 'refresh-kb-heatmap':
        await refreshKbHeatmap(state.kbHeatmapDays || '');
        break;
      case 'motion-refresh':
        await ensureMotion(true);
        break;
      case 'fleet-refresh':
        await ensureFleet(true);
        break;
      case 'fleet-toggle':
        fleetToggle(el.dataset.id);
        break;
      case 'fleet-delete':
        await fleetDelete(el.dataset.id);
        break;
      case 'fleet-compare':
        await fleetCompare();
        break;
      case 'fleet-repair':
        await fleetRepair();
        break;
      case 'fleet-batch':
        await fleetBatch();
        break;
      case 'fleet-report':
        await fleetGenerateReport(el.dataset.id);
        break;
      case 'fleet-load-report':
        await fleetLoadReport(el.dataset.id);
        break;
      case 'fleet-export-md':
        await fleetExportMd();
        break;
      case 'motion-parse':
        await parseMotionFaults();
        break;
      case 'motion-confirm':
        await confirmMotionFaults();
        break;
      case 'motion-clear-confirm':
        await clearMotionConfirmation();
        break;
      case 'motion-plan':
        await planMotionSuite();
        break;
      case 'motion-filter-group': {
        state.motion.catalogGroup = el.dataset.group || 'primary';
        renderPageOnly();
        break;
      }
      case 'motion-select-case':
        await selectMotionCase(el.dataset.case);
        break;
      case 'motion-toggle-joint':
        toggleMotionJoint(el.dataset.joint);
        break;
      case 'motion-add-joint':
        addMotionJoint(el.dataset.joint);
        break;
      case 'motion-fill-symptom': {
        state.motion.faultText = el.dataset.text || '';
        const area = dom.viewport.querySelector('[data-motion-field="faultText"]');
        if (area) { area.value = state.motion.faultText; area.focus(); }
        break;
      }
      case 'motion-prepare':
        await prepareMotion();
        break;
      case 'motion-execute':
        await executeMotion();
        break;
      case 'motion-observe':
        await submitMotionObservation();
        break;
      case 'motion-load-execution': {
        const id = el.dataset.id;
        const rec = (state.motion.executions || []).find((item) => item.executionId === id)
          || (state.motion.persistedExecutions || []).find((item) => (item.executionId || (item.entry && item.entry.executionId)) === id);
        if (rec) {
          const normalized = rec.entry ? { executionId: rec.entry.executionId, ...rec.entry } : rec;
          state.motion.record = normalized;
          state.motion.observation = {
            physicalMotionMatchesPreview: null, directionCorrect: null, visiblePoseOffset: null,
            unusualNoiseOrSlip: null, inabilityToHold: null, notes: ''
          };
          renderPageOnly();
        }
        break;
      }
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
    else if (kind === 'knowledge-search') await searchKnowledgeApi(form.querySelector('[name="q"]')?.value || '');
    else if (kind === 'fleet-add') await fleetAdd();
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

  if (target.matches('[data-fleet-field]')) {
    const key = target.dataset.fleetField;
    if (['newId', 'newHost', 'password'].includes(key)) state.fleet[key] = target.value;
    return;
  }

  if (target.matches('[data-motion-field]')) {
    const key = target.dataset.motionField;
    const m = state.motion;
    if (key === 'faultText') m.faultText = target.value;
    else if (key === 'stopPlan') {
      if (!m.approval) m.approval = {};
      m.approval.stopPlan = target.value;
      syncMotionExecuteButton();
    } else if (key === 'obsNotes') {
      m.observation.notes = target.value;
    } else if (key === 'paramAmplitude') {
      if (!m.params) m.params = {};
      m.params.amplitudeDeg = target.value;
    } else if (key === 'paramSpeed') {
      if (!m.params) m.params = {};
      m.params.speedDegPerSec = target.value;
    } else if (key === 'paramScale') {
      if (!m.params) m.params = {};
      m.params.scale = target.value;
    }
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

function syncMotionExecuteButton() {
  const m = state.motion || {};
  const a = m.approval || {};
  const ready = Boolean(a.confirm && a.motionApproved && a.previewConfirmed && a.operatorPresent
    && a.workspaceClear && a.supportConfirmed && String(a.stopPlan || '').trim());
  const btn = document.querySelector('[data-action="motion-execute"]');
  if (btn) btn.disabled = !ready || m.executing === true;
  const hint = btn && btn.parentElement ? btn.parentElement.querySelector('.small.faint') : null;
  if (hint) hint.textContent = ready ? '审批信息完整。' : '请先勾选全部审批项并填写立即停止方式。';
}

function onDocumentChange(event) {
  const target = event.target;
  if (!target || !target.closest) return;
  if (target.matches('[data-cal-capture]')) {
    handleCaptureSelection(target);
  }
  if (target.matches('[data-heatmap-days]')) {
    refreshKbHeatmap(target.value || '');
    return;
  }
  if (target.matches('[data-fleet-approval]')) {
    state.fleet.approval = target.checked;
    renderPageOnly();
    return;
  }
  if (target.matches('[data-fleet-field]')) {
    const key = target.dataset.fleetField;
    if (['newId', 'newHost', 'password'].includes(key)) state.fleet[key] = target.value;
    return;
  }
  if (target.matches('[data-motion-field]')) {
    const key = target.dataset.motionField;
    const m = state.motion;
    if (key === 'supportMode') {
      m.supportMode = target.value;
      document.querySelectorAll('[data-motion-field="supportMode"]').forEach((el) => { el.value = target.value; });
    } else if (key === 'faultLlmMode') {
      m.faultLlmMode = target.value;
    } else if (key === 'mode') {
      m.mode = target.value;
    }
    return;
  }
  if (target.matches('[data-motion-check]')) {
    const key = target.dataset.motionCheck;
    state.motion[key] = target.checked;
    return;
  }
  if (target.matches('[data-motion-approval]')) {
    if (!state.motion.approval) state.motion.approval = {};
    state.motion.approval[target.dataset.motionApproval] = target.checked;
    syncMotionExecuteButton();
    return;
  }
  if (target.matches('[data-motion-suspension]')) {
    if (!state.motion.approval) state.motion.approval = {};
    if (!state.motion.approval.suspension) state.motion.approval.suspension = {};
    state.motion.approval.suspension[target.dataset.motionSuspension] = target.checked;
    return;
  }
  if (target.matches('[data-motion-obs]')) {
    const key = target.dataset.motionObs;
    state.motion.observation[key] = target.value === '' ? null : target.value === 'true';
    return;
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

export { bindEvents };
