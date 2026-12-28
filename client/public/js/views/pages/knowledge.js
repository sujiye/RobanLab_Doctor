import { icon } from '../../icons.js';
import { esc, fmtDateTime } from '../../util.js';
import { pageHeader, skeletonRows } from './layout.js';

const EVENT_KIND = {
  'repair-attempt': { label: '修复尝试', dot: 'repair-attempt' },
  recurrence: { label: '冷却期复发', dot: 'recurrence' },
  learn: { label: '经验更新', dot: 'success' }
};

function caseMatches(item, filter) {
  const query = String(filter.query || '').trim().toLowerCase();
  if (query) {
    const haystack = [
      item.title, item.component, item.id, item.notes,
      ...(item.checkIds || []), ...(item.caveats || [])
    ].join(' ').toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (filter.segment === 'auto' && !item.autoRepairable) return false;
  if (filter.segment === 'manual' && item.autoRepairable) return false;
  if (filter.segment === 'degraded' && !item.degraded) return false;
  if (filter.segment === 'learned' && item.source === 'seed') return false;
  return true;
}

function kbResultsHtml(state) {
  if (!state.kb) return '';
  const filtered = state.kb.cases.filter((item) => caseMatches(item, state.kbFilter));
  if (!filtered.length) {
    return `<div class="empty"><div class="empty-icon">${icon('search')}</div><div class="empty-title">没有匹配的案例</div><div class="empty-text">换一个关键词，或切换筛选条件。</div></div>`;
  }
  return `${filtered.map((item) => {
    const attempts = Number(item.stats.attempts || 0);
    const successes = Number(item.stats.successes || 0);
    const rate = attempts ? Math.round((successes / attempts) * 100) : 0;
    const sourceLabel = item.source === 'seed' ? '种子' : '习得';
    return `<button class="case-card" data-action="open-case" data-case="${esc(item.id)}">
      <div class="case-head">
        <span class="case-comp">${esc(item.component)}</span>
        <span class="spacer"></span>
        ${item.degraded ? '<span class="pill pill-fail">DEGRADED</span>' : ''}
        <span class="pill ${item.autoRepairable ? 'pill-accent' : 'pill-info'}">${item.autoRepairable ? '可自动' : '人工'}</span>
      </div>
      <div class="case-title">${esc(item.title)}</div>
      <div class="case-meta">
        <span>${sourceLabel}</span>
        <span>·</span>
        <span>${attempts ? `${successes}/${attempts}` : '未运行'}</span>
        ${item.cooldownMs ? `<span>· 冷却 ${Math.round(item.cooldownMs / 60000)}m</span>` : ''}
        ${item.recurrences ? `<span>· 复发 ${item.recurrences}</span>` : ''}
      </div>
      <div class="rate">
        <div class="rate-bar"><span style="width:${rate}%"></span></div>
        <span class="rate-label">${attempts ? rate + '%' : 'NO DATA'}</span>
      </div>
      ${item.containsIp ? `<div class="case-footnote" style="color:var(--fail)">${icon('alert-triangle', 'xs')}案例含 IP，展示时已脱敏，连接信息不会被采用</div>` : ''}
    </button>`;
  }).join('')}`;
}

function renderKbPage(state) {
  const summary = state.kb && state.kb.summary;
  const stats = summary ? [
    { label: '案例总数', value: summary.cases, sub: `${summary.learned} 个习得 · ${summary.cases - summary.learned} 个种子` },
    { label: '可自动修复', value: summary.autoRepairable, sub: '动作必须命中白名单' },
    { label: '历史成功率', value: summary.successRate == null ? '—' : `${summary.successRate}%`, sub: `${summary.successes}/${summary.attempts} 次尝试` },
    { label: '审计事件', value: summary.events, sub: `${summary.degraded} 个 degraded` }
  ] : [];

  const events = state.kb ? state.kb.events.slice(0, 12) : [];
  const eventHtml = events.map((event) => {
    const meta = EVENT_KIND[event.kind] || { label: event.kind, dot: '' };
    const dotClass = event.status === 'failed' ? 'failed' : event.status === 'success' ? 'success' : meta.dot;
    return `<div class="event-row">
      <span class="event-dot ${dotClass}"></span>
      <div class="event-main">
        <div class="event-title">
          <span>${esc(meta.label)}</span>
          ${event.unitId ? `<span class="pill pill-muted">${esc(event.unitId)}</span>` : ''}
          ${event.status ? `<span class="pill ${event.status === 'success' ? 'pill-ok' : event.status === 'failed' ? 'pill-fail' : 'pill-warn'}">${esc(event.status)}</span>` : ''}
          ${event.caseId ? `<button class="pill pill-kb" data-action="open-case" data-case="${esc(event.caseId)}" style="cursor:pointer">${esc(event.caseId)}</button>` : ''}
        </div>
        <div class="event-meta">
          <span>${esc(event.ts ? fmtDateTime(event.ts) : '')}</span>
          ${event.durationMs ? `<span>${Math.round(event.durationMs / 1000)}s</span>` : ''}
          ${event.targetResults && event.targetResults.length ? `<span>${event.targetResults.length} 个目标</span>` : ''}
        </div>
        ${event.note ? `<div class="event-note">${esc(event.note)}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  return `<div class="page">
    ${pageHeader({
      kicker: 'KNOWLEDGE BASE',
      title: '知识库',
      desc: '只存经验，不存命令。剧本动作必须命中 repair 白名单；连续失败会标记 degraded，冷却期内复发会转人工。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="refresh-kb">${icon('refresh')}刷新</button><a class="btn btn-outline btn-sm" href="#/safety">${icon('shield')}安全边界</a>`
    })}
    ${state.loadingKb && !state.kb ? skeletonRows(5) : state.kb ? `
      <div class="kb-stats">
        ${stats.map((item) => `<div class="stat-tile"><div class="label">${item.label}</div><div class="value">${esc(item.value)}</div><div class="sub">${esc(item.sub)}</div></div>`).join('')}
      </div>
      <div class="filter-row">
        <div class="search-box">${icon('search')}<input data-search="kb" placeholder="搜索案例、组件、检查项…" value="${esc(state.kbFilter.query)}" autocomplete="off"></div>
        ${[
          ['all', '全部'],
          ['auto', '可自动'],
          ['manual', '人工'],
          ['degraded', 'Degraded'],
          ['learned', '习得']
        ].map(([key, label]) => `<button class="chip-filter ${state.kbFilter.segment === key ? 'is-active' : ''}" data-action="kb-segment" data-segment="${key}">${label}</button>`).join('')}
        <span class="faint small mono" style="margin-left:auto">${state.kb.cases.length} cases</span>
      </div>
      <div id="kb-results" class="kb-grid">${kbResultsHtml(state)}</div>
      <div class="panel" style="margin-top:18px">
        <div class="panel-head">${icon('terminal')}<div><div class="panel-title">审计日志</div><div class="panel-sub">kb/events.jsonl · 展示时已脱敏 IP</div></div><span class="spacer"></span><span class="pill pill-muted">最近 ${events.length} 条</span></div>
        <div class="panel-body">
          ${eventHtml || '<div class="empty"><div class="empty-title">还没有审计事件</div><div class="empty-text">真实执行修复或发生复发后，这里会记录结果。</div></div>'}
        </div>
      </div>` : `<div class="empty"><div class="empty-icon">${icon('book')}</div><div class="empty-title">知识库未能加载</div><div class="empty-text">请确认 kb/cases 目录存在，然后刷新。</div></div>`}
  </div>`;
}

export { kbResultsHtml, renderKbPage };
