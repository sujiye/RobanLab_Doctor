import { api } from '../api.js';
import { state } from '../store.js';
import { renderPageOnly, renderInspectorOnly, renderSidebarOnly, renderAll } from './view.js';
import { toast } from './overlays.js';

let kbPromise = null;
let reportsPromise = null;
let calibrationPromise = null;
let reportToken = 0;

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

export { ensureKb, ensureReports, ensureCalibration, refreshStatus, loadReport, reloadAttention };
