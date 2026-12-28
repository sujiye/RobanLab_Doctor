import { icon } from '../../icons.js';
import { esc, fmtBytes, fmtDateTime, fmtRelative, markdown } from '../../util.js';
import { pageHeader, skeletonRows } from './layout.js';

function reportMatches(item, filter, query) {
  if (filter !== 'all' && item.kind !== filter) return false;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return `${item.title} ${item.name} ${item.kindLabel}`.toLowerCase().includes(q);
}

function reportListHtml(state) {
  if (!state.reports) return '';
  const filtered = state.reports.filter((item) => reportMatches(item, state.reportFilter, state.reportQuery));
  if (!filtered.length) {
    return `<div class="empty"><div class="empty-icon">${icon('file-text')}</div><div class="empty-title">没有匹配的报告</div><div class="empty-text">运行一次自检或标定后，报告会出现在这里。</div></div>`;
  }
  return filtered.map((item) => {
    const stamp = (item.name.match(/\d{4}-\d{2}-\d{2}T[\d-]+/) || [])[0] || '';
    return `<button class="report-item ${state.reportId === item.id ? 'is-active' : ''}" data-action="select-report" data-path="${esc(item.id)}">
      <span class="report-item-title">${esc(item.title)}</span>
      <span class="report-item-meta"><span class="pill pill-muted">${esc(item.kindLabel)}</span><span>${esc(fmtRelative(item.mtime))}</span><span>${fmtBytes(item.size)}</span></span>
      ${stamp ? `<span class="report-item-meta mono" style="color:var(--faint)">${esc(stamp)}</span>` : ''}
    </button>`;
  }).join('');
}

function renderReportsPage(state) {
  const content = state.reportContent;
  const active = state.reports ? state.reports.find((item) => item.id === state.reportId) : null;
  const activeStamp = active ? ((active.name.match(/\d{4}-\d{2}-\d{2}T[\d-]+/) || [])[0] || '') : '';
  return `<div class="page">
    ${pageHeader({
      kicker: 'REPORTS',
      title: '报告',
      desc: '自检、自动修复、视觉诊断和零位标定的 Markdown 产物。报告可能包含历史 IP，仅作证据记录，不会用于连接。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="refresh-reports">${icon('refresh')}刷新</button>`
    })}
    ${state.loadingReports && !state.reports ? skeletonRows(4) : `<div class="reports-layout">
      <div class="panel">
        <div class="panel-head">${icon('file-text')}<div><div class="panel-title">全部报告</div><div class="panel-sub">${state.reports ? state.reports.length : 0} 个文件</div></div></div>
        <div class="panel-body" style="padding:10px">
          <div class="search-box" style="max-width:none;margin-bottom:8px">${icon('search')}<input data-search="reports" placeholder="搜索报告…" value="${esc(state.reportQuery)}" autocomplete="off"></div>
          <div class="filter-row" style="margin-bottom:8px">
            ${[['all', '全部'], ['selfcheck', '自检'], ['diagnosis', '诊断'], ['calibration', '标定']].map(([key, label]) => `<button class="chip-filter ${state.reportFilter === key ? 'is-active' : ''}" data-action="report-filter" data-filter="${key}">${label}</button>`).join('')}
          </div>
          <div class="report-list" id="report-list">${reportListHtml(state)}</div>
        </div>
      </div>
      <div class="report-reader">
        ${active ? `<div class="report-toolbar">
          <span class="title">${esc(active.title)}</span>
          <span class="meta">${esc(activeStamp || fmtDateTime(active.mtime))} · ${fmtBytes(active.size)}</span>
          <button class="icon-btn" data-action="copy" data-copy="${esc(active.id)}" title="复制路径">${icon('copy')}</button>
          <button class="icon-btn" data-action="download-report" title="下载 Markdown">${icon('download')}</button>
        </div>` : ''}
        <div class="report-markdown">
          ${active
            ? (content ? `<div class="markdown">${markdown(content.markdown)}</div>` : `<div style="display:flex;flex-direction:column;gap:10px"><div class="skeleton" style="height:26px;width:50%"></div><div class="skeleton" style="height:110px"></div><div class="skeleton" style="height:110px"></div></div>`)
            : `<div class="empty" style="min-height:320px"><div class="empty-icon">${icon('file-text')}</div><div class="empty-title">选择一份报告</div><div class="empty-text">左侧列表来自 reports/、diagnosis/reports/ 和 calibration/reports/。</div></div>`}
        </div>
      </div>
    </div>`}
  </div>`;
}

export { reportListHtml, renderReportsPage };
