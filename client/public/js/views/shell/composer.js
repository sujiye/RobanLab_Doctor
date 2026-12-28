import { esc } from '../../util.js';
import { icon } from '../../icons.js';
import { QUICK_ACTIONS, inferIntent, slashMatches } from '../../intents.js';
import { phaseLabelOf } from './summary.js';
import { modePillHtml } from './status.js';

function attachmentHtml(item) {
  return `<div class="attachment">
    <img src="${esc(item.dataUrl)}" alt="${esc(item.name)}">
    <button class="attachment-remove" data-action="remove-attachment" data-id="${esc(item.id)}" title="移除">${icon('x')}</button>
  </div>`;
}

function renderSlashMenu(state) {
  if (!state.slash.open) return '';
  const items = state.slash.items.length ? state.slash.items : slashMatches('');
  return `<div class="slash-menu" id="slash-menu">
    <div class="slash-head">命令 · ↑↓ 选择 · Enter 执行</div>
    ${items.map((item, index) => `<button class="slash-item ${index === state.slash.index ? 'is-active' : ''}" data-action="slash-select" data-command="${esc(item.name)}">
      <span class="slash-icon">${icon(item.icon)}</span>
      <span class="slash-text"><span class="slash-name">/${esc(item.name)}</span><span class="slash-desc">${esc(item.desc)}</span></span>
      <span class="slash-key">${index === state.slash.index ? '↵' : ''}</span>
    </button>`).join('') || '<div class="inspector-empty">没有匹配的命令</div>'}
  </div>`;
}

function renderSlashMenuInner(items, activeIndex) {
  return `<div class="slash-head">命令 · ↑↓ 选择 · Enter 执行</div>
    ${items.map((item, index) => `<button class="slash-item ${index === activeIndex ? 'is-active' : ''}" data-action="slash-select" data-command="${esc(item.name)}">
      <span class="slash-icon">${icon(item.icon)}</span>
      <span class="slash-text"><span class="slash-name">/${esc(item.name)}</span><span class="slash-desc">${esc(item.desc)}</span></span>
      <span class="slash-key">${index === activeIndex ? '↵' : ''}</span>
    </button>`).join('') || '<div class="inspector-empty">没有匹配的命令</div>'}`;
}

function renderComposer(state, session) {
  const intent = state.slash.open ? { kind: 'command' } : inferIntent(state.composerValue);
  const running = state.run && state.run.status === 'running';
  const streaming = state.chat && state.chat.streaming;
  const modelOn = Boolean(state.model && state.model.configured);
  const modelProvider = (state.model && state.model.provider) || '模型';
  const attachments = state.attachments || [];
  const quick = QUICK_ACTIONS.map((action) => `<button class="chip-action ${action.tone === 'orange' ? 'is-orange' : ''}" data-action="quick" data-quick="${esc(action.id)}" ${running || streaming ? 'disabled' : ''}>${icon(action.icon)}${action.label}</button>`).join('');

  const banner = running
    ? `<div class="run-banner">
        ${icon('loader', 'spin')}
        <span>正在运行：<strong>${esc(state.run.label || '任务')}</strong>${state.run.activePhase ? ` · ${esc(phaseLabelOf(state.run, state.run.activePhase))}` : ''}</span>
        <span class="spacer"></span>
        <button class="btn btn-danger btn-sm" data-action="cancel-run">${icon('square')}停止</button>
      </div>`
    : streaming
      ? `<div class="run-banner model-banner">
          ${icon('loader', 'spin')}
          <span>模型 <strong>${esc(modelProvider)}</strong> 正在回复…</span>
          <span class="spacer"></span>
          <button class="btn btn-danger btn-sm" data-action="stop-chat">${icon('square')}停止</button>
        </div>`
      : '';

  const hasThread = session && session.messages && session.messages.length > 0;
  const placeholder = streaming
    ? '模型回复中… 可点击停止'
    : running
      ? '任务运行中，可先输入下一步…'
      : modelOn
        ? '问 Roban Doctor，或输入 / 打开命令；模型只会提交动作卡'
        : '告诉 Roban Doctor 你想做什么，例如：只读自检，或 /plan';
  return `<div class="composer">
    ${renderSlashMenu(state)}
    ${banner}
    ${hasThread && !streaming ? `<div class="composer-quick">${quick}<span style="flex:1"></span><span class="composer-hint" style="padding:0 4px">${running ? '同一时间只允许一个机器人任务' : '/ 打开命令'}</span></div>` : ''}
    <div class="composer-box">
      ${attachments.length ? `<div class="attachments">${attachments.map(attachmentHtml).join('')}</div>` : ''}
      <textarea class="composer-input" id="composer-input" data-composer
        placeholder="${placeholder}" ${streaming ? 'disabled' : ''}
        rows="1" spellcheck="false">${esc(state.composerValue)}</textarea>
      <div class="composer-bar">
        <div class="composer-tools">
          <button class="icon-btn" data-action="attach-image" title="添加现场图片" ${streaming ? 'disabled' : ''}>${icon('paperclip')}</button>
          <button class="icon-btn" data-action="toggle-slash" title="命令" ${streaming ? 'disabled' : ''}>${icon('command')}</button>
          ${streaming ? `<span class="mode-pill is-violet">${icon('sparkles', 'xs')}模型</span>` : modePillHtml(intent)}
        </div>
        <span class="composer-hint">Enter 发送 · Shift + Enter 换行</span>
        ${streaming
          ? `<button class="send-btn is-stop" data-action="stop-chat" title="停止模型回复">${icon('square')}</button>`
          : running
            ? `<button class="send-btn is-stop" data-action="cancel-run" title="停止运行">${icon('square')}</button>`
            : `<button class="send-btn" data-action="send" title="发送" ${!state.composerValue.trim() && !attachments.length ? 'disabled' : ''}>${icon('arrow-up')}</button>`}
      </div>
    </div>
    <div class="composer-foot">
      <button class="foot-link" data-action="open-model">${icon('sparkles')}${modelOn ? `${esc(modelProvider)} · 模型` : '接入模型'}</button>
      <span class="foot-sep">·</span>
      ${icon('shield-check')}运行前重新读取 ATTENTION · IP 仅本次会话 · 真实执行需二次确认
    </div>
  </div>`;
}

export { renderSlashMenu, renderSlashMenuInner, renderComposer };
