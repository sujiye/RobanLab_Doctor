import { api } from '../api.js';
import { state } from '../store.js';
import { icon } from '../icons.js';
import { toast, openConfirmModal, renderModelModalInPlace } from './overlays.js';
import { renderTopbarOnly, renderComposerOnly, renderSidebarOnly, dom } from './view.js';

function openClearModelKeyConfirm() {
  if (state.chat && state.chat.streaming) {
    toast('模型正在回复，请先停止或等待本轮结束。', { type: 'warn' });
    return;
  }
  const model = state.model || {};
  openConfirmModal({
    title: '清除内存中的 API Key？',
    sub: '不会删除服务端环境变量中的密钥',
    body: `<div class="callout callout-warn">${icon('alert-triangle')}<div><strong>当前密钥只存在于客户端服务进程内存，从未写入磁盘。</strong> 清除后，如果服务端也没有环境变量密钥，自由文本对话会回退到本地规则，模型入口显示为未配置。</div></div>
      <div class="kv" style="margin-top:12px">
        <div class="kv-row"><span class="kv-key">来源</span><span class="kv-value">${model.source === 'env' ? '服务端环境变量' : '本次进程内存'}</span></div>
        <div class="kv-row"><span class="kv-key">环境变量备份</span><span class="kv-value">${model.envAvailable ? '可用' : '无'}</span></div>
      </div>`,
    confirmLabel: '清除内存密钥',
    tone: 'red'
  }, { type: 'clear-model-key' });
}

async function refreshModelStatus() {
  try {
    const result = await api.modelStatus();
    if (result && result.model) state.model = result.model;
    renderTopbarOnly();
    renderComposerOnly();
    renderSidebarOnly();
    return state.model;
  } catch (_) {
    return state.model;
  }
}

function normalizeModelBaseInput(value) {
  const base = String(value || '').trim();
  try {
    const url = new URL(base);
    if (url.hostname.toLowerCase() === 'api.deepseek.com' && (!url.pathname || url.pathname === '/')) {
      return `${url.origin}/anthropic`;
    }
  } catch (_) { /* server validates the URL */ }
  return base;
}

async function handleModelForm(form) {
  const data = new FormData(form);
  const apiKey = String(data.get('apiKey') || '').trim();
  const baseUrl = normalizeModelBaseInput(data.get('baseUrl'));
  const modelName = String(data.get('model') || '').trim();
  const configured = Boolean(state.model && state.model.configured);

  if (apiKey && !/^[\x21-\x7E]+$/.test(apiKey)) {
    toast('API Key 只能包含英文、数字和符号；检测到中文、全角或空白字符，请重新复制密钥。', {
      type: 'warn',
      title: 'API Key 格式不正确'
    });
    const input = form.querySelector('[name="apiKey"]');
    if (input) input.focus();
    return;
  }
  if (!apiKey && !configured) {
    toast('请填写 API Key。也可以先设置服务端环境变量。', { type: 'warn', title: '缺少 API Key' });
    const input = form.querySelector('[name="apiKey"]');
    if (input) input.focus();
    return;
  }
  if (!baseUrl) {
    toast('请填写 Anthropic Messages 兼容的 Base URL。', { type: 'warn' });
    return;
  }
  if (!modelName) {
    toast('请填写模型名称。', { type: 'warn' });
    return;
  }

  const submit = dom.modalRoot.querySelector('button[form="model-form"]');
  const submitHtml = submit ? submit.innerHTML : '';
  if (submit) {
    submit.disabled = true;
    submit.innerHTML = `${icon('loader', 'spin')}正在保存并测试…`;
  }

  const payload = { baseUrl, model: modelName };
  if (apiKey) payload.apiKey = apiKey;

  let saved;
  try {
    saved = await api.saveModelConfig(payload);
  } catch (error) {
    toast(error.message, { type: 'error', title: '模型配置未保存' });
    if (submit) {
      submit.disabled = false;
      submit.innerHTML = submitHtml;
    }
    return;
  }

  state.model = saved.model || state.model;
  state.modelTest = null;
  // 立即重建弹窗：输入过的 Key 不会留在 DOM 里，也不会出现在任何响应中。
  renderModelModalInPlace();
  renderTopbarOnly();
  renderComposerOnly();
  renderSidebarOnly();
  toast('配置已保存到客户端服务进程内存（不写磁盘）。正在测试连通性…', {
    type: 'info',
    title: '已保存',
    timeout: 5000
  });

  try {
    const tested = await api.testModel();
    state.model = tested.model || state.model;
    state.modelTest = { ...(tested.test || {}), ok: true };
    renderModelModalInPlace();
    toast(`模型连通正常，延迟 ${Number((tested.test && tested.test.latencyMs) || 0)} ms。`, {
      type: 'ok',
      title: '连通成功',
      timeout: 5000
    });
  } catch (error) {
    state.modelTest = { ok: false, error: error.message || '模型连通失败' };
    try {
      const current = await api.modelStatus();
      if (current && current.model) state.model = current.model;
    } catch (_) { /* keep saved status */ }
    renderModelModalInPlace();
    toast(error.message, { type: 'error', title: '模型连通失败', timeout: 7000 });
  }
  renderTopbarOnly();
  renderComposerOnly();
  renderSidebarOnly();
}

export { refreshModelStatus, openClearModelKeyConfirm, handleModelForm };
