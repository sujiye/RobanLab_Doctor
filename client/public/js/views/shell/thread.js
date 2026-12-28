import { esc, fmtClock, fmtDuration, markdown } from '../../util.js';
import { icon } from '../../icons.js';
import { renderResultCards } from '../../cards.js';
import { summaryForRun } from './summary.js';
import { renderWelcome } from './welcome.js';

function runCard(run) {
  if (!run) return '';
  const running = run.status === 'running';
  const failed = run.status === 'failed';
  const cancelled = failed && /取消|已停止/.test(run.error || '');
  const progressClass = running ? 'is-running' : failed ? (cancelled ? 'is-stopped' : 'is-error') : 'is-done';
  const started = run.startedAt || Date.now();
  const elapsed = run.endedAt ? run.endedAt - started : Date.now() - started;
  const statusText = running ? '运行中' : cancelled ? '已停止' : failed ? '失败' : '完成';
  const phases = run.phases || [];
  const logCount = (run.logs || []).length;

  const phaseHtml = phases.length
    ? phases.map((phase) => {
        const cls = phase.status === 'start' ? 'is-active'
          : phase.status === 'done' ? 'is-done'
          : phase.status === 'error' ? 'is-error'
          : phase.status === 'stopped' ? 'is-stopped'
          : phase.status === 'skipped' ? 'is-skipped' : '';
        const nodeIcon = phase.status === 'start' ? 'loader'
          : phase.status === 'done' ? 'check'
          : phase.status === 'error' ? 'x'
          : phase.status === 'stopped' ? 'square'
          : phase.status === 'skipped' ? 'minus' : 'circle-dot';
        return `<div class="phase ${cls}">
          <span class="phase-node">${icon(nodeIcon)}</span>
          <span class="phase-name">${esc(phase.label || phase.title || phase.id)}</span>
          <span class="phase-ms">${phase.status === 'done' && phase.ms != null ? fmtDuration(phase.ms) : phase.status === 'error' ? '失败' : phase.status === 'stopped' ? '已中断' : phase.status === 'skipped' ? '跳过' : ''}</span>
        </div>`;
      }).join('')
    : `<div class="phase is-active"><span class="phase-node">${icon('loader')}</span><span class="phase-name">建立安全上下文</span><span class="phase-ms"></span></div>`;

  const logHtml = run.logOpen
    ? `<div class="log-lines" id="run-log-${esc(run.id)}">${(run.logs || []).slice(-160).map((line) => `<div class="log-line ${esc(line.level)}"><span class="t">${esc(fmtClock(line.ts))}</span><span>${esc(line.text)}</span></div>`).join('') || '<div class="log-line"><span class="t">—</span><span>暂无日志</span></div>'}</div>`
    : '';

  return `<section class="card run-card" data-run-card="${esc(run.id)}">
    <div class="run-progress ${progressClass}"><div class="run-progress-bar"></div></div>
    <div class="run-head">
      <div class="run-spinner ${running ? 'is-running' : cancelled ? 'is-stopped' : failed ? 'is-failed' : 'is-done'}">${icon(running ? 'loader' : cancelled ? 'square' : failed ? 'x' : 'check')}</div>
      <div class="run-title">
        <h4>${esc(run.label || '机器人任务')}${run.demo && !/演示/.test(run.label || '') ? ' · 演示' : ''}</h4>
        <p>${esc(run.command || 'workflow')} · ${running ? '实时' : '本地'}${run.rules && run.rules.sha256 ? ` · rules ${esc(String(run.rules.sha256).slice(0, 8))}` : ''}</p>
      </div>
      <div class="run-status">
        <span class="${running ? '' : failed ? 'faint' : 'faint'}">${statusText}</span>
        <span class="elapsed" data-elapsed data-start="${started}" data-end="${run.endedAt || ''}">${fmtDuration(elapsed)}</span>
        ${running ? `<button class="btn btn-ghost btn-sm" data-action="cancel-run" title="停止运行">${icon('square')}停止</button>` : ''}
      </div>
    </div>
    <div class="phase-list">${phaseHtml}</div>
    ${run.error ? `<div class="run-error ${cancelled ? 'is-stopped' : ''}">${esc(run.error)}</div>` : ''}
    <div class="run-log">
      <div class="log-toolbar" data-action="toggle-run-log" data-run="${esc(run.id)}">
        ${icon(run.logOpen ? 'chevron-down' : 'chevron-right')}
        <span>运行日志</span>
        <span class="faint">· ${logCount} 行</span>
        <span class="spacer"></span>
        ${running ? '<span class="log-live">live</span>' : ''}
      </div>
      ${logHtml}
    </div>
  </section>`;
}

function messageActions(run, result, session) {
  if (!result) return '';
  const items = [];
  if (result.summary || result.plans) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="selfcheck">${icon('refresh')}重新自检</button>`);
  }
  if (result.summary && !result.plans) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="quick-intent" data-intent="plan">${icon('book')}查看修复计划</button>`);
  }
  if (result.reportPath) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="open-report" data-path="${esc(result.reportPath)}">${icon('file-text')}打开报告</button>`);
  }
  if (result.calibration && result.calibration.offset) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="navigate" data-page="calibration">${icon('sliders')}去复检</button>`);
  }
  if (result.demo) {
    items.push(`<button class="btn btn-ghost btn-sm" data-action="connect">${icon('wifi')}连接真实机器人</button>`);
  }
  return items.length ? `<div class="msg-actions">${items.join('')}</div>` : '';
}

function renderModelProposal(proposal) {
  if (!proposal || !proposal.action) return '';
  const params = proposal.params || {};
  const physical = proposal.action === 'repair_confirm';
  const codeRepair = proposal.action === 'code_repair';
  const execConfirm = proposal.action === 'exec_confirm';
  const caution = physical || codeRepair || execConfirm;
  const description = params.description ? params.description : '';
  const targetPath = params.targetPath ? String(params.targetPath) : '';
  const edits = Array.isArray(params.edits) ? params.edits : [];
  const command = params.command ? String(params.command) : '';
  return `<div class="model-proposal ${caution ? 'is-physical' : ''}">
    <div class="model-proposal-head">
      ${icon('sparkles')}
      <span>模型建议下一步</span>
      <span class="pill ${caution ? 'pill-orange' : 'pill-accent'}">${esc(proposal.label || proposal.action)}</span>
    </div>
    <div class="model-proposal-reason">${esc(proposal.reason || '')}</div>
    ${targetPath ? `<div class="model-proposal-target mono">目标脚本：${esc(targetPath)}</div>` : ''}
    ${execConfirm && command ? `<pre class="code-diff-block mono" style="margin:8px 0 0; padding:8px; border:1px solid var(--line); background:#111; color:#e8e8e2; white-space:pre-wrap; overflow:auto; max-height:160px">${esc(command)}</pre><div class="model-proposal-hint faint small">高危命令：打开后需你本人确认并点击执行，模型不能自动运行。</div>` : ''}
    ${edits.length ? `<div class="model-proposal-hint faint small">模型建议 ${edits.length} 处替换（写入前会先展示 Diff 预览）</div>` : ''}
    <div class="model-proposal-actions">
      <button class="btn ${caution ? 'btn-amber' : 'btn-primary'} btn-sm"
        data-action="run-proposal"
        data-kind="${esc(proposal.action)}"
        data-description="${esc(description)}">
        ${icon(caution ? 'shield-check' : 'play')}${esc(proposal.button || '执行')}
      </button>
      <span class="faint small">${codeRepair ? '按钮只会生成只读 Diff 预览；写入前还需再次确认，模型不会直接改文件。' : (execConfirm ? '按钮打开人工确认弹窗；只有你明确批准后才执行这一次。' : '由客户端安全流程执行；模型不会自动运行')}</span>
    </div>
  </div>`;
}

function renderModelTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return '';
  return `<div class="model-tools">${tools.map((tool) => {
    const running = tool.status === 'running';
    const failed = tool.ok === false;
    const cls = running ? 'is-running' : failed ? 'is-error' : 'is-done';
    return `<span class="model-tool ${cls}">
      ${icon(running ? 'loader' : failed ? 'x-circle' : 'check', 'xs')}
      ${esc(tool.label || tool.name)}
      ${tool.summary && !running ? `<em>${esc(tool.summary)}</em>` : ''}
    </span>`;
  }).join('')}</div>`;
}

function renderModelMessage(state, msg) {
  const provider = msg.provider || (state.model && state.model.provider) || '模型';
  const modelName = msg.model || (state.model && state.model.model) || '';
  const streaming = msg.streaming === true;
  const thinking = msg.thinking
    ? `<details class="model-thinking"><summary>${icon('sparkles', 'xs')}模型思考过程 · ${msg.thinking.length} 字</summary><div class="model-thinking-text">${esc(msg.thinking)}</div></details>`
    : '';
  const tools = renderModelTools(msg.tools);
  const waiting = streaming && !msg.text
    ? `<div class="model-status-line" data-model-status>${icon('loader', 'spin')}${msg.thinking ? '思考完成，正在组织回答…' : '正在思考…'}</div>`
    : '';
  const text = msg.text
    ? (streaming
      ? `<div class="model-text streaming" data-model-text>${esc(msg.text)}</div>`
      : `<div class="model-text markdown" data-model-text>${markdown(msg.text)}</div>`)
    : (streaming ? `<div class="model-text streaming" data-model-text></div>` : '');
  const notice = msg.notice
    ? `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(msg.notice)}</div></div>`
    : '';
  const proposal = renderModelProposal(msg.proposal);
  const error = msg.error
    ? `<div class="callout callout-danger">${icon('x-circle')}<div><strong>模型调用失败。</strong> ${esc(msg.error)}<div style="margin-top:8px"><button class="btn btn-secondary btn-sm" data-action="open-model">${icon('sliders')}模型与 API Key</button></div></div></div>`
    : '';
  const stopped = msg.stopped
    ? `<div class="model-status-line is-stopped">${icon('square')}已停止模型回复</div>`
    : '';
  const empty = !streaming && !msg.stopped && !msg.text && !msg.proposal && !msg.error
    ? `<div class="model-status-line">模型没有返回可显示的文本。</div>`
    : '';
  const usage = msg.usage
    ? `<span>输入 ${Number(msg.usage.input_tokens || 0)} / 输出 ${Number(msg.usage.output_tokens || 0)} tokens</span>`
    : '';
  const duration = msg.durationMs ? `<span>${fmtDuration(msg.durationMs)}</span>` : '';
  const meta = (streaming && !msg.usage)
    ? `<div class="model-meta"><span>${esc(provider)}${modelName ? ' · ' + esc(modelName) : ''}</span></div>`
    : `<div class="model-meta"><span>${esc(provider)}${modelName ? ' · ' + esc(modelName) : ''}</span>${duration}${usage}</div>`;
  return `<div class="msg msg-assistant model-message" data-msg="${esc(msg.id)}" data-model-msg="${esc(msg.id)}">
    <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
    <div class="msg-body">
      <div class="msg-head">
        <span class="msg-name">Roban Doctor</span>
        <span class="msg-role">model · ${esc(provider)}</span>
        <span class="msg-time">${esc(fmtClock(msg.at))}</span>
      </div>
      ${thinking}
      ${tools}
      ${waiting}
      ${text}
      ${notice}
      ${proposal}
      ${error}
      ${stopped}
      ${empty}
      ${meta}
    </div>
  </div>`;
}

function renderMessage(state, msg, session) {
  if (msg.role === 'user') {
    return `<div class="msg msg-user">
      <div class="bubble-user">${esc(msg.text)}<span class="msg-time">${esc(fmtClock(msg.at))}</span></div>
    </div>`;
  }
  if (msg.role === 'system') {
    return `<div class="msg system-note">${icon('info')}<span>${esc(msg.text)}</span></div>`;
  }
  if (msg.kind === 'model') {
    return renderModelMessage(state, msg);
  }
  const run = msg.runId ? state.runs.get(msg.runId) : null;
  if (msg.kind === 'run' && run) {
    return `<div class="msg msg-assistant" data-msg="${esc(msg.id)}" data-run-msg="${esc(run.id)}">
      <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
      <div class="msg-body">
        <div class="msg-head">
          <span class="msg-name">Roban Doctor</span>
          <span class="msg-role">diagnostics</span>
          <span class="msg-time">${esc(fmtClock(msg.at))}</span>
        </div>
        <p class="assistant-text">${esc(summaryForRun(run))}</p>
        <div class="msg-stack">
          ${runCard(run)}
          ${run.result ? `<div class="result-stack" data-result-stack="${esc(run.id)}">${renderResultCards(run.result, run, session)}</div>` : ''}
          ${messageActions(run, run.result, session)}
        </div>
      </div>
    </div>`;
  }
  return `<div class="msg msg-assistant">
    <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
    <div class="msg-body">
      <div class="msg-head">
        <span class="msg-name">Roban Doctor</span>
        <span class="msg-role">console</span>
        <span class="msg-time">${esc(fmtClock(msg.at))}</span>
      </div>
      <div class="assistant-text">${esc(msg.text || '').replace(/\n/g, '<br>')}</div>
      ${msg.actions ? `<div class="msg-actions">${msg.actions}</div>` : ''}
    </div>
  </div>`;
}

function renderThread(state, session) {
  const messages = session ? session.messages : [];
  if (!messages.length) return renderWelcome(state, session);
  return `<div class="thread"><div class="thread-inner">${messages.map((msg) => renderMessage(state, msg, session)).join('')}</div></div>`;
}

function renderRunInline(run) {
  return runCard(run);
}

export { renderThread, renderRunInline };
