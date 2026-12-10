const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export const attr = esc;

export function fmtClock(ts) {
  const d = ts instanceof Date ? ts : new Date(ts || Date.now());
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function fmtDate(ts) {
  const d = ts instanceof Date ? ts : new Date(ts || Date.now());
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function fmtDateTime(ts) {
  const d = ts instanceof Date ? ts : new Date(ts || Date.now());
  if (Number.isNaN(d.getTime())) return '';
  return `${fmtDate(d)} ${fmtClock(d)}`;
}

export function fmtRelative(ts, now = Date.now()) {
  const value = typeof ts === 'number' ? ts : new Date(ts).getTime();
  if (!Number.isFinite(value)) return '';
  const diff = Math.max(0, now - value);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  return fmtDate(value);
}

export function fmtDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60000) return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)} s`;
  const min = Math.floor(value / 60000);
  const sec = Math.round((value % 60000) / 1000);
  return `${min}m ${sec}s`;
}

export function fmtBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtNumber(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

export function truncate(text, max = 120) {
  const value = String(text || '');
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

export function compactJson(value, max = 240) {
  if (value == null) return '';
  try {
    const text = JSON.stringify(value);
    return truncate(text, max);
  } catch (_) {
    return '';
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function uid(prefix = 'id') {
  const random = Math.random().toString(36).slice(2, 9);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function debounce(fn, wait = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch (_) {
    try {
      const area = document.createElement('textarea');
      area.value = String(text);
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }
}

export function downloadText(filename, text, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const CHECK_META = {
  ok: { label: '正常', icon: 'check-circle', cls: 'ok', pill: 'pill-ok' },
  warn: { label: '警告', icon: 'alert-triangle', cls: 'warn', pill: 'pill-warn' },
  fail: { label: '故障', icon: 'x-circle', cls: 'fail', pill: 'pill-fail' },
  unknown: { label: '未知', icon: 'help-circle', cls: 'unknown', pill: 'pill-unknown' }
};

export const OUTCOME_META = {
  success: { label: '成功', icon: 'check', cls: 'success', pill: 'pill-ok' },
  failed: { label: '失败', icon: 'x', cls: 'failed', pill: 'pill-fail' },
  blocked: { label: '阻止', icon: 'lock', cls: 'blocked', pill: 'pill-warn' },
  manual_required: { label: '人工', icon: 'help-circle', cls: 'manual_required', pill: 'pill-info' },
  dry_run: { label: 'DRY-RUN', icon: 'eye', cls: 'dry_run', pill: 'pill-violet' },
  skipped: { label: '跳过', icon: 'minus', cls: 'blocked', pill: 'pill-muted' }
};

export const PLAN_STATUS = {
  ready: { label: '可执行', pill: 'pill-accent' },
  manual: { label: '人工', pill: 'pill-info' },
  blocked: { label: '阻止', pill: 'pill-fail' },
  done: { label: '完成', pill: 'pill-ok' }
};

export const SOURCE_LABEL = {
  kb: '知识库',
  'kb-manual': '知识库 · 人工',
  generated: '自行尝试',
  manual: '人工建议',
  none: '无方案',
  blocked: '安全阻止'
};

export const SEVERITY_LABEL = {
  fail: '故障',
  warn: '警告',
  unknown: '未知',
  ok: '正常'
};

export function severityPill(severity) {
  const meta = CHECK_META[severity] || CHECK_META.unknown;
  return `<span class="pill ${meta.pill}"><span class="dot"></span>${meta.label}</span>`;
}

export function outcomeMeta(status) {
  return OUTCOME_META[status] || {
    label: status || '未知',
    icon: 'help-circle',
    cls: 'manual_required',
    pill: 'pill-muted'
  };
}

export function summaryStatus(summary) {
  if (!summary) return 'unknown';
  if (summary.fail > 0) return 'fail';
  if (summary.warn > 0) return 'warn';
  if (summary.unknown > 0) return 'unknown';
  return 'ok';
}

export function verdictText(summary) {
  if (!summary) return '尚未完成检测';
  if (summary.fail > 0) return `发现 ${summary.fail} 项故障`;
  if (summary.warn > 0) return `有 ${summary.warn} 项需要注意`;
  if (summary.unknown > 0) return '未发现明确故障';
  return '各项检查正常';
}

export function verdictSub(summary) {
  if (!summary) return '';
  if (summary.fail > 0) {
    return `共 ${summary.ok + summary.warn + summary.fail + summary.unknown} 项检查，故障需要人工确认后再执行修复。`;
  }
  if (summary.warn > 0) {
    return `共 ${summary.ok + summary.warn + summary.fail + summary.unknown} 项检查。警告项不一定会自动修复，请结合知识库与现场观察判断。`;
  }
  if (summary.unknown > 0) {
    return `共 ${summary.ok + summary.warn + summary.fail + summary.unknown} 项检查。未知项通常是事件式发布或未接入的传感器，不代表故障。`;
  }
  return '所有可判定检查项均正常。';
}

export function pct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${Math.round(n * 100)}%`;
}

/* ------------------------------- markdown ------------------------------ */

function splitRow(line) {
  let text = String(line).trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(String(line || ''));
}

function isBlockStart(lines, index) {
  const line = lines[index] || '';
  if (!line.trim()) return true;
  if (/^#{1,4}\s+/.test(line)) return true;
  if (/^\s*([-*_])\1{2,}\s*$/.test(line)) return true;
  if (/^(?:>|&gt;)\s?/.test(line)) return true;
  if (/^\s*[-*+]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  if (/^@@CODE\d+@@$/.test(line.trim())) return true;
  if (line.includes('|') && isTableSeparator(lines[index + 1])) return true;
  return false;
}

function inlineFormat(input) {
  const codeTokens = [];
  let text = String(input);
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000C${codeTokens.length - 1}\u0000`;
  });
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  text = text.replace(/\u0000C(\d+)\u0000/g, (_, index) => codeTokens[Number(index)] || '');
  return text;
}

/**
 * 极简 Markdown 渲染器：先整体转义，再解析块级/行内语法。
 * 报告里的标题、表格、列表、代码块足够用，且不会执行原始 HTML。
 */
export function markdown(source) {
  if (!source) return '';
  let text = String(source).replace(/\r\n/g, '\n');
  const codeBlocks = [];
  text = text.replace(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g, (_, lang, code) => {
    const token = `\u0000BLOCK${codeBlocks.length}\u0000`;
    codeBlocks.push(
      `<pre><code class="language-${esc(lang || 'text')}">${esc(code.replace(/\n$/, ''))}</code></pre>`
    );
    return token;
  });

  text = esc(text);
  const lines = text.split('\n');
  const out = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (/^\u0000BLOCK\d+\u0000$/.test(line.trim())) {
      closeList();
      const index = Number(line.trim().match(/\d+/)[0]);
      out.push(codeBlocks[index] || '');
      i += 1;
      continue;
    }

    if (!line.trim()) {
      closeList();
      i += 1;
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineFormat(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeList();
      out.push('<hr>');
      i += 1;
      continue;
    }

    if (line.includes('|') && isTableSeparator(lines[i + 1])) {
      closeList();
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      out.push(
        '<div class="table-wrap"><table><thead><tr>' +
        header.map((cell) => `<th>${inlineFormat(cell)}</th>`).join('') +
        '</tr></thead><tbody>' +
        rows.map((row) => '<tr>' + row.map((cell) => `<td>${inlineFormat(cell)}</td>`).join('') + '</tr>').join('') +
        '</tbody></table></div>'
      );
      continue;
    }

    if (/^(?:>|&gt;)\s?/.test(line)) {
      closeList();
      const quote = [];
      while (i < lines.length && /^(?:>|&gt;)\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^(?:>|&gt;)\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${quote.map(inlineFormat).join('<br>')}</blockquote>`);
      continue;
    }

    const unordered = line.match(/^\s*[-*+]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (unordered || ordered) {
      const type = unordered ? 'ul' : 'ol';
      if (!listType) {
        listType = type;
        out.push(`<${type}>`);
      } else if (listType !== type) {
        closeList();
        listType = type;
        out.push(`<${type}>`);
      }
      out.push(`<li>${inlineFormat((unordered || ordered)[1])}</li>`);
      i += 1;
      continue;
    }

    closeList();
    const paragraph = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      paragraph.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${paragraph.map(inlineFormat).join('<br>')}</p>`);
  }

  closeList();
  return out.join('\n');
}

/* ------------------------------- misc ---------------------------------- */

export function statusOfRun(run) {
  if (!run) return 'idle';
  if (run.status === 'running') return 'running';
  if (run.status === 'completed') return 'completed';
  if (run.status === 'failed') return 'failed';
  return run.status || 'idle';
}

export function isNearBottom(el, threshold = 140) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
}

export function safeUrl(url) {
  return /^(https?:)?\/\//.test(String(url || '')) || String(url || '').startsWith('/');
}

export function fileNameOf(pathValue) {
  return String(pathValue || '').split(/[\\/]/).pop() || '';
}

export function titleFromMarkdown(text, fallback) {
  const match = String(text || '').match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : fallback;
}

export function byteLength(text) {
  try {
    return new Blob([String(text)]).size;
  } catch (_) {
    return String(text).length;
  }
}
