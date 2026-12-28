import { icon } from '../../icons.js';
import { esc, fmtRelative, compactJson } from '../../util.js';
import { drawerShell } from './layout.js';

function renderCaseDrawer(state, item) {
  if (!item) return '';
  const attempts = Number(item.stats.attempts || 0);
  const successes = Number(item.stats.successes || 0);
  const rate = attempts ? Math.round((successes / attempts) * 100) : 0;
  const playbook = (item.playbook || []).map((step, index) => `<div class="manual-step"><span><strong>${esc(step.action)}</strong>${step.note ? `<br>${esc(step.note)}` : ''}</span></div>`).join('');
  const pre = item.preconditions ? Object.entries(item.preconditions).map(([key, value]) => `<div class="kv-row"><span class="kv-key">${esc(key)}</span><span class="kv-value mono">${esc(Array.isArray(value) ? value.join(', ') : value)}</span></div>`).join('') : '';
  const verification = item.verification ? Object.entries(item.verification).map(([key, value]) => `<div class="kv-row"><span class="kv-key">${esc(key)}</span><span class="kv-value mono">${esc(value)}</span></div>`).join('') : '';
  const body = `
    <div class="case-head" style="margin-bottom:10px">
      <span class="case-comp">${esc(item.component)}</span>
      <span class="spacer"></span>
      ${item.degraded ? '<span class="pill pill-fail">DEGRADED</span>' : ''}
      <span class="pill ${item.autoRepairable ? 'pill-accent' : 'pill-info'}">${item.autoRepairable ? '可自动' : '人工'}</span>
      <span class="pill pill-muted">${item.source === 'seed' ? 'SEED' : 'LEARNED'}</span>
    </div>
    <h3 style="margin:0 0 6px;font-size:15px;line-height:1.45">${esc(item.title)}</h3>
    <div class="case-meta" style="margin-bottom:14px">
      <span>${attempts ? `${successes}/${attempts} 成功` : '未运行'}</span>
      ${item.updatedAt ? `<span>· 更新于 ${esc(fmtRelative(item.updatedAt))}</span>` : ''}
      ${item.cooldownMs ? `<span>· 冷却 ${Math.round(item.cooldownMs / 60000)} 分钟</span>` : ''}
      ${item.recurrences ? `<span>· 复发 ${item.recurrences} 次</span>` : ''}
    </div>
    <div class="rate" style="margin-bottom:14px"><div class="rate-bar"><span style="width:${rate}%"></span></div><span class="rate-label">${attempts ? rate + '%' : 'NO DATA'}</span></div>
    ${item.containsIp ? `<div class="callout callout-danger" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>该案例文本包含 IP，已做展示脱敏。</strong> 连接地址不会被采用，也不应用于任何运行。</div></div>` : ''}
    <div class="result-section"><div class="result-title">${icon('zap')}修复剧本</div>${playbook ? `<div class="manual-steps">${playbook}</div>` : '<div class="faint small">没有可执行剧本，仅人工建议。</div>'}</div>
    <div class="result-section"><div class="result-title">${icon('lock')}前置条件</div>${pre ? `<div class="kv">${pre}</div>` : '<div class="faint small">无额外条件。</div>'}</div>
    <div class="result-section"><div class="result-title">${icon('check-circle')}验证</div>${verification ? `<div class="kv">${verification}</div>` : '<div class="faint small">未定义。</div>'}</div>
    <div class="result-section"><div class="result-title">${icon('activity')}故障签名</div><div class="evidence-tags">${(item.checkIds || []).map((id) => `<span class="evidence-tag">${esc(id)}</span>`).join('')}</div>${item.signature ? `<pre style="white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:9px;color:var(--faint);margin-top:8px">${esc(compactJson(item.signature, 1200))}</pre>` : ''}</div>
    ${item.notes ? `<div class="result-section"><div class="result-title">${icon('file-text')}现场备注</div><div class="assistant-text" style="font-size:11.5px">${esc(item.notes).replace(/\n/g, '<br>')}</div></div>` : ''}
    ${(item.caveats || []).length ? `<div class="result-section"><div class="result-title">${icon('alert-triangle')}注意事项</div>${item.caveats.map((text) => `<div class="todo">${icon('alert-triangle')}<span>${esc(text)}</span></div>`).join('')}</div>` : ''}`;
  const foot = `<button class="btn btn-secondary btn-sm" data-action="copy" data-copy="${esc(item.file || item.id)}">${icon('copy')}复制文件路径</button>
    <span class="spacer"></span><button class="btn btn-ghost" data-action="close-overlay">关闭</button>`;
  return drawerShell({
    title: '知识库案例',
    sub: esc(item.id),
    iconName: 'book',
    tone: 'violet',
    body,
    foot
  });
}

function renderArtifactDrawer({ title, pathValue, text, error }) {
  const body = error
    ? `<div class="callout callout-danger">${icon('x-circle')}<div>${esc(error)}</div></div>`
    : `<div class="callout callout-info" style="margin-bottom:12px">${icon('info')}<div>本文件来自本地标定/诊断产物，只读展示。</div></div>
      <pre style="white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:10.5px;line-height:1.7;background:var(--terminal-bg);color:var(--terminal-text);padding:14px;border-radius:10px;border:1px solid var(--line);max-height:60vh;overflow:auto">${esc(text || '(空文件)')}</pre>`;
  const foot = `<button class="btn btn-secondary btn-sm" data-action="copy" data-copy="${esc(text || '')}">${icon('copy')}复制内容</button>
    <button class="btn btn-secondary btn-sm" data-action="download-text" data-filename="${esc((pathValue || 'artifact').split('/').pop())}">${icon('download')}下载</button>
    <span class="spacer"></span><button class="btn btn-ghost" data-action="close-overlay">关闭</button>`;
  return drawerShell({
    title: title || '文件内容',
    sub: esc(pathValue || ''),
    iconName: 'file-text',
    body,
    foot
  });
}

export { renderCaseDrawer, renderArtifactDrawer };
