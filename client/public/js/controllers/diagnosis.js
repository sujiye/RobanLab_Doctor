import { api, readFileAsDataURL, uploadImage } from '../api.js';
import { state } from '../store.js';
import { uid } from '../util.js';
import { dom, renderPageOnly, renderComposerOnly } from './view.js';
import { toast } from './overlays.js';
import { startActionRun } from './runs.js';

let fileInput = null;

function createFileInput() {
  fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.addEventListener('change', onFilePicked);
  document.body.appendChild(fileInput);
}

/* ------------------------------ diagnosis ------------------------------ */

const OBS_SAMPLE = {
  scene: '右前方拍摄，机器人站立，手臂与桌面可见',
  robotPose: '站立，左臂正常，右臂肘部明显下垂',
  affectedPart: '右臂肘关节附近',
  cables: '右臂外侧线缆可见，未看到明显脱落；肘部后方被遮挡',
  connectors: '无法从当前角度确认',
  leds: '胸部指示灯常亮，未看到红色闪烁',
  screenText: '无',
  damage: '未看到明显变形或破损',
  visibleFacts: '右臂肘部明显低于左臂\n右臂外侧线缆外观完整\n胸部指示灯常亮',
  uncertainties: '肘部后方接头被遮挡，无法确认是否松动\n无法从图片判断电机是否上电/扭矩是否正常\n无法判断是零点偏移还是机械卡阻'
};

function syncDiagnosisFromDom() {
  dom.viewport.querySelectorAll('[data-diag-field]').forEach((field) => {
    state.diagnosis[field.dataset.diagField] = field.value;
  });
  dom.viewport.querySelectorAll('[data-obs-field]').forEach((field) => {
    state.diagnosis.observations[field.dataset.obsField] = field.value;
  });
  const json = dom.viewport.querySelector('[data-obs-json]');
  if (json) state.diagnosis.jsonText = json.value;
}

function collectObservations() {
  const d = state.diagnosis;
  if (d.useJson) {
    const raw = String(d.jsonText || '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('observations JSON 必须是对象');
    }
    return parsed;
  }
  const obs = {};
  for (const [key, value] of Object.entries(d.observations)) {
    const text = String(value || '').trim();
    if (!text) continue;
    if (key === 'visibleFacts' || key === 'uncertainties') {
      obs[key] = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    } else {
      obs[key] = text;
    }
  }
  return Object.keys(obs).length ? obs : null;
}

async function handleVisualSubmit() {
  if (state.diagnosis.submitting) return;
  syncDiagnosisFromDom();
  const d = state.diagnosis;
  const description = String(d.description || '').trim();
  if (!description && !d.images.length) {
    toast('至少填写故障描述或添加一张现场图片。', { type: 'warn' });
    return;
  }
  let observations = null;
  try {
    observations = collectObservations();
  } catch (error) {
    toast(error.message, { type: 'error', title: '视觉观察 JSON 有误' });
    return;
  }

  state.diagnosis.submitting = true;
  renderPageOnly();
  try {
    const imagePaths = [];
    for (const item of d.images) {
      if (!item.serverPath) {
        if (!item.file) throw new Error('图片缺少文件内容，请重新添加');
        const uploaded = await uploadImage(item.file);
        item.serverPath = uploaded.path;
      }
      imagePaths.push(item.serverPath);
    }
    let observationsPath = null;
    if (observations) {
      const saved = await api.saveObservations(observations);
      observationsPath = saved.path;
    }
    const run = await startActionRun({
      action: 'visual',
      params: {
        description,
        part: d.part,
        since: d.since,
        recent: d.recent,
        error: d.error,
        images: imagePaths,
        observations: observationsPath
      },
      userText: `视觉诊断：${description ? description.slice(0, 60) : '现场图片'}`,
      label: '视觉诊断'
    });
    if (!run) {
      state.diagnosis.submitting = false;
      renderPageOnly();
    }
  } catch (error) {
    state.diagnosis.submitting = false;
    renderPageOnly();
    toast(error.message, { type: 'error', title: '视觉诊断未开始' });
  }
}

/* ------------------------------- files --------------------------------- */

function openFilePicker() {
  state.attachContext = state.route === 'diagnosis' ? 'diagnosis' : 'composer';
  if (!fileInput) return;
  fileInput.value = '';
  fileInput.click();
}

async function onFilePicked() {
  const files = Array.from(fileInput.files || []);
  if (!files.length) return;
  const context = state.attachContext || 'composer';
  const bucket = context === 'diagnosis' ? state.diagnosis.images : state.attachments;
  const remaining = 6 - bucket.length;
  for (const file of files.slice(0, Math.max(0, remaining))) {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      toast(`跳过非 PNG/JPEG/WebP 文件：${file.name}`, { type: 'warn' });
      continue;
    }
    if (file.size > 12 * 1024 * 1024) {
      toast(`图片过大（上限 12 MB）：${file.name}`, { type: 'warn' });
      continue;
    }
    try {
      const dataUrl = await readFileAsDataURL(file);
      bucket.push({
        id: uid('img'),
        name: file.name,
        size: file.size,
        dataUrl,
        file
      });
    } catch (error) {
      toast(`读取图片失败：${file.name}`, { type: 'error' });
    }
  }
  if (context === 'diagnosis') {
    if (state.route === 'diagnosis') renderPageOnly();
  } else {
    renderComposerOnly({ focus: true });
  }
}

async function addDroppedFiles(files) {
  if (state.route !== 'diagnosis') return;
  const bucket = state.diagnosis.images;
  for (const file of Array.from(files).slice(0, Math.max(0, 6 - bucket.length))) {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) continue;
    if (file.size > 12 * 1024 * 1024) continue;
    try {
      const dataUrl = await readFileAsDataURL(file);
      bucket.push({ id: uid('img'), name: file.name, size: file.size, dataUrl, file });
    } catch (_) { /* ignore */ }
  }
  renderPageOnly();
}

export {
  createFileInput, addDroppedFiles, openFilePicker, OBS_SAMPLE, syncDiagnosisFromDom,
  collectObservations, handleVisualSubmit
};
