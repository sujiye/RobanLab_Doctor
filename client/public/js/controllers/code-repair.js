import { api } from '../api.js';
import { state, ensureSession } from '../store.js';
import { renderCodeRepairModal } from '../modals.js';
import { fileNameOf } from '../util.js';
import { dom } from './view.js';
import { ensureServerSession } from './connection.js';
import { toast, setModal } from './overlays.js';
import { ensureReports } from './resources.js';

/* --------------------------- 学生代码受控修复 --------------------------- */

function codeRepairState() {
  if (!state.codeRepair) {
    state.codeRepair = {
      targetPath: '', resolvedMode: '', requestedMode: 'auto', robot: null,
      taskMode: 'repair', instruction: '', edits: [], reason: '', planId: null,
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
    .map((e) => ({
      oldText: e.oldText,
      newText: e.newText,
      ...(e.replaceAll === true ? { replaceAll: true } : {})
    }));
  const cr = codeRepairState();
  cr.generation += 1;
  cr.targetPath = targetPath;
  cr.resolvedMode = '';
  cr.requestedMode = ['auto', 'local', 'remote'].includes(proposal && proposal.mode) ? proposal.mode : 'auto';
  cr.robot = proposal && proposal.robot ? String(proposal.robot).trim() : null;
  cr.taskMode = (proposal && proposal.taskMode === 'modify') ? 'modify' : 'repair';
  cr.instruction = String((proposal && proposal.instruction) || '');
  cr.edits = edits;
  cr.reason = String((proposal && proposal.reason) || '');
  cr.planId = (proposal && proposal.planId) ? String(proposal.planId).trim() : null;
  cr.preview = null;
  cr.apply = null;
  cr.rollback = null;
  cr.backups = [];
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
    const reqMode = cr.requestedMode || 'auto';
    const reqRobot = cr.robot || undefined;
    const response = await withCodeSession((sessionId) => api.codePreview({
      sessionId,
      targetPath,
      mode: reqMode,
      ...(reqRobot ? { robot: reqRobot } : {}),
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
  const mode = backup.mode || cr.resolvedMode || cr.requestedMode || undefined;
  const robot = backup.robotAlias || cr.robot || undefined;
  cr.busy = true;
  cr.error = null;
  renderCodeRepairModalInPlace();
  try {
    const response = await withCodeSession((sessionId) => api.codeRollback({
      sessionId,
      targetPath,
      backupPath,
      mode,
      ...(robot ? { robot } : {}),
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
  const reqRobot = cr.robot || undefined;
  try {
    const response = await withCodeSession((sessionId) => api.codeBackups(sessionId, targetPath, reqRobot));
    if (generation !== cr.generation || cr.targetPath !== targetPath) return;
    cr.backups = Array.isArray(response.backups) ? response.backups : [];
    if (state.modal && state.modal.type === 'codeRepair') renderCodeRepairModalInPlace();
  } catch (_) {
    // 备份列表是辅助信息，读取失败不打断预览/写入主流程
  }
}

export {
  openCodeRepair, runCodePreview, applyCodeRepair, requestCodeRollback, cancelCodeRollback,
  confirmCodeRollback, loadCodeBackups
};
