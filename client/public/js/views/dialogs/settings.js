import { icon } from '../../icons.js';
import { esc } from '../../util.js';
import { modalShell } from './layout.js';

function renderSettingsModal(state) {
  const s = state.settings;
  const model = state.model || {};
  const body = `<form id="settings-form" data-form="settings">
    <div class="form-grid">
      <div class="field">
        <label>外观</label>
        <select class="select" name="theme">
          <option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>深色战术</option>
          <option value="light" ${s.theme === 'light' ? 'selected' : ''}>浅色档案（默认）</option>
        </select>
      </div>
      <div class="field">
        <label>修复并发上限</label>
        <select class="select" name="concurrency">
          ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(s.concurrency) === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>SSH 用户（默认）</label>
        <input class="input mono" name="sshUser" value="${esc(s.sshUser)}" autocomplete="off">
      </div>
      <div class="field">
        <label>SSH 端口（默认）</label>
        <input class="input mono" type="number" name="sshPort" value="${esc(s.sshPort)}">
      </div>
    </div>
    <div class="callout callout-info" style="margin-top:12px">${icon('shield')}<div><strong>这里不会保存机器人 IP。</strong> 地址只保存在当前会话内存；刷新页面或关闭客户端即丢失。SSH 用户与端口只作为输入默认值。</div></div>
    <div class="kv" style="margin-top:12px">
      <div class="kv-row"><span class="kv-key">本地服务</span><span class="kv-value mono">127.0.0.1:${esc(location.port || '8790')}</span></div>
      <div class="kv-row"><span class="kv-key">知识库</span><span class="kv-value mono">kb/</span></div>
      <div class="kv-row"><span class="kv-key">报告</span><span class="kv-value mono">reports/ · diagnosis/reports/ · calibration/reports/</span></div>
      <div class="kv-row"><span class="kv-key">存储原则</span><span class="kv-value">会话不落盘；偏好只存主题、SSH 用户/端口、并发</span></div>
    </div>
    <div class="result-section">
      <div class="result-title">${icon('sparkles')}模型对话</div>
      <div class="mini-row">
        <span class="name">${model.configured ? `${esc(model.provider || '模型')} · ${esc(model.model || '')}` : '未配置（自由文本使用本地规则）'}</span>
        <button class="btn btn-secondary btn-sm" type="button" data-action="open-model">${icon('sliders')}模型与 API Key</button>
      </div>
    </div>
  </form>`;
  const foot = `<button class="btn btn-danger btn-sm" data-action="reset-settings">${icon('refresh')}恢复默认</button>
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-primary" type="submit" form="settings-form">${icon('check')}保存</button>`;
  return modalShell({
    title: '设置',
    sub: '偏好与本地服务信息',
    iconName: 'settings',
    body,
    foot
  });
}

const MODEL_SOURCE_LABEL = {
  env: '服务端环境变量',
  memory: '本次进程内存',
  none: '未配置'
};

function renderModelModal(state) {
  const model = state.model || {};
  const test = state.modelTest;
  const configured = model.configured === true;
  const source = MODEL_SOURCE_LABEL[model.source] || '未配置';
  const body = `
    <div class="approval-robot" style="margin-bottom:12px">
      ${icon('sparkles')}
      <span>${configured ? `${esc(model.provider || '模型')} · ${esc(model.model || '')}` : '模型未配置'}</span>
      <span class="spacer"></span>
      <span class="pill ${configured ? 'pill-ok' : 'pill-warn'}">${configured ? '已配置' : '未配置'}</span>
      <span class="pill pill-muted">${esc(source)}</span>
    </div>
    <div class="callout callout-info" style="margin-bottom:12px">${icon('shield')}<div><strong>API Key 只保存在本机客户端服务进程内存。</strong> 不写入磁盘、localStorage、报告或知识库；浏览器之后不会再次携带它。关闭/重启客户端服务后需要重新输入（服务端环境变量密钥除外）。</div></div>
    <form id="model-form" data-form="model">
      <div class="field" style="margin-bottom:12px">
        <label for="model-api-key">API Key ${configured ? '' : '<span class="req">*</span>'}</label>
        <div class="key-input-row">
          <input class="input mono" id="model-api-key" name="apiKey" type="password"
            autocomplete="new-password" spellcheck="false"
            placeholder="${configured ? '已配置；留空保持不变（不显示）' : '粘贴 API Key'}">
          <button class="icon-btn" type="button" data-action="toggle-model-key" title="显示/隐藏">${icon('eye')}</button>
        </div>
        <div class="hint">输入新 Key 会覆盖当前密钥；留空表示保持不变。只粘贴英文/数字密钥，中文或全角字符会被拒绝。${model.envAvailable ? ' 当前还有服务端环境变量密钥可用。' : ''}</div>
      </div>
      <div class="form-grid">
        <div class="field span-2">
          <label for="model-base-url">Base URL（Anthropic Messages 兼容端点）</label>
          <input class="input mono" id="model-base-url" name="baseUrl" value="${esc(model.baseUrl || 'https://api.deepseek.com/anthropic')}" placeholder="https://api.deepseek.com/anthropic" autocomplete="off" spellcheck="false">
          <div class="hint">必须 HTTPS；仅 localhost 允许 HTTP。DeepSeek 请填 <span class="mono">https://api.deepseek.com/anthropic</span>（只填域名会 404）。密钥只会发送到这个地址。</div>
        </div>
        <div class="field span-2">
          <label for="model-name">模型</label>
          <input class="input mono" id="model-name" name="model" value="${esc(model.model || 'deepseek-flash[1m]')}" placeholder="deepseek-flash[1m]" autocomplete="off" spellcheck="false">
        </div>
      </div>
      ${test ? (test.ok
        ? `<div class="callout callout-ok" style="margin-top:12px">${icon('check-circle')}<div><strong>连通成功</strong> · ${esc(model.provider || '模型')} ${esc(test.model || model.model || '')} · ${esc(String(test.latencyMs || 0))} ms${test.text ? `<br><span class="mono">${esc(test.text)}</span>` : ''}</div></div>`
        : `<div class="callout callout-danger" style="margin-top:12px">${icon('x-circle')}<div><strong>连通失败</strong><br>${esc(test.error || '未知错误')}</div></div>`)
        : ''}
      <div class="callout callout-warn" style="margin-top:12px">${icon('alert-triangle')}<div><strong>模型会看到对话上下文、工具结果和最近一次运行摘要</strong>（不含机器人 IP/主机名）。知识库与报告内容在送入模型前会做 IPv4 脱敏；但请仍不要在聊天里粘贴不必要的敏感信息。</div></div>
      <div class="hint" style="margin-top:8px">模型会自主调用工具（robot_exec SSH[普通命令直接执行、高危需你在弹窗确认]、靶向实测、只读工作流、学生代码诊断）收集证据并提交动作卡；ATTENTION 禁止项（重启/卸力/写零位等）不会执行。真实修复仍走“计划 → 二次确认 → 服务端复核”。</div>
    </form>`;
  const foot = `<div class="modal-foot-left">
      ${model.memoryKeyActive ? `<button class="btn btn-danger btn-sm" type="button" data-action="clear-model-key">${icon('trash')}清除内存密钥</button>` : ''}
      ${model.envAvailable && !model.memoryKeyActive ? `<span class="faint small">环境变量密钥可用</span>` : ''}
    </div>
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-primary" type="submit" form="model-form">${icon('sparkles')}保存并测试</button>`;
  return modalShell({
    title: '模型与 API Key',
    sub: '本地代理 · 流式对话 · 自主只读工具 + 动作提案',
    iconName: 'sparkles',
    body,
    foot,
    wide: true
  });
}

export { renderSettingsModal, renderModelModal };
