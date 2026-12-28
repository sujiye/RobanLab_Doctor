import { api } from '../api.js';
import { state } from '../store.js';
import { renderCaseDrawer, renderArtifactDrawer } from '../modals.js';
import { copyText, downloadText, fileNameOf } from '../util.js';
import { ensureKb, ensureReports, loadReport } from './resources.js';
import { toast, setDrawer } from './overlays.js';
import { go } from './navigation.js';

/* ------------------------------- overlays ------------------------------ */

async function openCase(caseId) {
  if (!caseId) return;
  if (!state.kb) await ensureKb();
  const item = state.kb && state.kb.cases.find((entry) => entry.id === caseId);
  if (!item) {
    toast('案例不存在或知识库未加载。', { type: 'warn' });
    return;
  }
  setDrawer('case', renderCaseDrawer(state, item));
}

async function openArtifact(pathValue) {
  if (!pathValue) return;
  setDrawer('artifact', renderArtifactDrawer({ title: '文件内容', pathValue, text: '正在读取…' }), { text: '' });
  try {
    const data = await api.artifact(pathValue);
    setDrawer('artifact', renderArtifactDrawer({ title: fileNameOf(pathValue), pathValue, text: data.text }), { text: data.text });
  } catch (error) {
    setDrawer('artifact', renderArtifactDrawer({ title: fileNameOf(pathValue), pathValue, text: '', error: error.message }), { text: '' });
  }
}

async function openReport(pathValue) {
  if (!pathValue) return;
  state.reportId = pathValue;
  state.reportContent = null;
  await go('reports');
  await ensureReports();
  await loadReport(pathValue);
}

async function copyAction(text) {
  if (!text) return;
  const ok = await copyText(text);
  toast(ok ? '已复制到剪贴板。' : '复制失败，请手动选择。', { type: ok ? 'ok' : 'error' });
}

async function downloadReport() {
  if (!state.reportId) return;
  try {
    let markdown = state.reportContent && state.reportContent.id === state.reportId
      ? state.reportContent.markdown
      : null;
    if (!markdown) {
      const data = await api.report(state.reportId);
      markdown = data.markdown;
    }
    downloadText(fileNameOf(state.reportId), markdown);
    toast('报告已下载。', { type: 'ok' });
  } catch (error) {
    toast(error.message, { type: 'error' });
  }
}

export { openReport, copyAction, downloadReport, openArtifact, openCase };
