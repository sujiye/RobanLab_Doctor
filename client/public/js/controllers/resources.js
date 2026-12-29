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
  if (state.kb && !force) {
    if (!state.kbHeatmap) ensureKbHeatmap().catch(() => {});
    return state.kb;
  }
  state.loadingKb = true;
  if (state.route === 'kb') renderPageOnly();
  kbPromise = (async () => {
    try {
      const [kbRes, heatRes] = await Promise.allSettled([
        api.kb(),
        api.kbHeatmap(state.kbHeatmapDays ? { days: state.kbHeatmapDays, limit: 80 } : { limit: 80 })
      ]);
      if (kbRes.status === 'fulfilled') {
        state.kb = kbRes.value;
      } else {
        throw kbRes.reason;
      }
      if (heatRes.status === 'fulfilled') state.kbHeatmap = heatRes.value;
      if (state.inspectorTab === 'kb') renderInspectorOnly();
      return state.kb;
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

let heatmapPromise = null;
async function ensureKbHeatmap(force = false) {
  if (heatmapPromise) return heatmapPromise;
  if (state.kbHeatmap && !force) return state.kbHeatmap;
  state.kbHeatmapLoading = true;
  heatmapPromise = (async () => {
    try {
      const params = { limit: 80 };
      if (state.kbHeatmapDays) params.days = state.kbHeatmapDays;
      const data = await api.kbHeatmap(params);
      state.kbHeatmap = data;
      return data;
    } catch (error) {
      toast(error.message, { type: 'error', title: '知识热力图加载失败' });
      return null;
    } finally {
      state.kbHeatmapLoading = false;
      if (state.route === 'kb') renderPageOnly();
      heatmapPromise = null;
    }
  })();
  return heatmapPromise;
}

async function refreshKbHeatmap(days = '') {
  state.kbHeatmapDays = days === '' || days == null ? '' : String(days);
  state.kbHeatmap = null;
  return ensureKbHeatmap(true);
}

async function searchKnowledgeApi(query) {
  const q = String(query || '').trim();
  if (!q) {
    state.kbSearch = { query: '', loading: false, result: null };
    if (state.route === 'kb') renderPageOnly();
    return;
  }
  state.kbSearch = { query: q, loading: true, result: state.kbSearch.result };
  if (state.route === 'kb') renderPageOnly();
  try {
    const result = await api.knowledgeSearch({ q, limit: 8 });
    if (state.kbSearch.query !== q) return;
    state.kbSearch = { query: q, loading: false, result };
  } catch (error) {
    state.kbSearch = { query: q, loading: false, result: null, error: error.message || '检索失败' };
  }
  if (state.route === 'kb') renderPageOnly();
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

export { ensureKb, ensureKbHeatmap, refreshKbHeatmap, searchKnowledgeApi, ensureReports, ensureCalibration, refreshStatus, loadReport, reloadAttention };
