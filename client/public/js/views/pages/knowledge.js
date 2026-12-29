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


function renderHeatmapPanel(state) {
  const hm = state.kbHeatmap;
  if (!hm) {
    return `<div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('activity')}<div><div class="panel-title">知识调用热力图</div><div class="panel-sub">K1–K4 知识层 × 故障域调用次数与命中率</div></div><span class="spacer" style="flex:1"></span><button class="btn btn-secondary btn-sm" data-action="refresh-kb-heatmap">${icon('refresh')}刷新热力图</button></div>
      <div class="panel-body">${state.kbHeatmapLoading ? '<div class="small faint">正在加载热力图…</div>' : '<div class="small faint">暂无热力图数据；执行自检、代码诊断、知识检索或模型问答后会自动累积调用记录。</div>'}</div>
    </div>`;
  }
  const rows = (hm.axes && hm.axes.rows) || [];
  const cols = (hm.axes && hm.axes.cols) || [];
  const matrix = hm.matrix || [];
  const cellMap = new Map(matrix.map((c) => [`${c.rowId}:${c.colId}`, c]));
  const maxCalls = Math.max(1, Number(hm.totals && hm.totals.maxCellCalls) || 1);
  const totals = hm.totals || {};
  const layerSummary = hm.layerSummary || [];
  const topItems = hm.topItems || [];
  const recent = hm.recentCitations || [];
  const days = state.kbHeatmapDays || '';
  const totalCalls = Number(totals.totalCalls || 0);
  return `<div class="panel" style="margin-top:14px">
    <div class="panel-head">${icon('activity')}<div><div class="panel-title">知识调用热力图</div><div class="panel-sub">K1–K4 知识层 × 故障域 · 真实检索/调用埋点（已脱敏 IP）</div></div><span class="spacer" style="flex:1"></span>
      <select class="select" data-heatmap-days style="height:28px;font-size:11px;margin-right:6px">
        <option value="" ${days === '' ? 'selected' : ''}>全部时间</option>
        <option value="7" ${days === '7' ? 'selected' : ''}>最近 7 天</option>
        <option value="30" ${days === '30' ? 'selected' : ''}>最近 30 天</option>
        <option value="90" ${days === '90' ? 'selected' : ''}>最近 90 天</option>
      </select>
      <button class="btn btn-secondary btn-sm" data-action="refresh-kb-heatmap">${icon('refresh')}刷新</button>
    </div>
    <div class="panel-body">
      <div class="kb-stats" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));margin-bottom:12px">
        <div class="stat-tile"><div class="label">总调用</div><div class="value">${esc(totalCalls)}</div><div class="sub">命中 ${esc(totals.totalHits || 0)} 次 · 命中率 ${totals.hitRate == null ? '—' : esc(totals.hitRate + '%')}</div></div>
        <div class="stat-tile"><div class="label">活跃知识层</div><div class="value">${esc(totals.activeLayers || 0)} / ${rows.length}</div><div class="sub">K1–K4 分层埋点</div></div>
        <div class="stat-tile"><div class="label">覆盖条目</div><div class="value">${esc(totals.uniqueTargets || 0)}</div><div class="sub">手册/档案/案例/接口</div></div>
        <div class="stat-tile"><div class="label">单格峰值</div><div class="value">${esc(maxCalls)}</div><div class="sub">颜色越深调用越多</div></div>
      </div>
      <div style="overflow-x:auto">
        <table class="heatmap-table" style="width:100%;border-collapse:collapse;font-size:11px">
          <thead><tr>
            <th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--line-strong);white-space:nowrap">知识层 \\ 故障域</th>
            ${cols.map((c) => `<th style="padding:6px 4px;border-bottom:1px solid var(--line-strong);font-weight:600;white-space:nowrap">${esc(c.label)}</th>`).join('')}
            <th style="padding:6px 6px;border-bottom:1px solid var(--line-strong)">合计</th>
          </tr></thead>
          <tbody>
            ${rows.map((row) => {
              const sum = layerSummary.find((l) => l.layer === row.id) || {};
              return `<tr>
                <th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap" title="${esc(row.description || '')}">${esc(row.shortLabel || row.label || row.id)}</th>
                ${cols.map((col) => {
                  const cell = cellMap.get(`${row.id}:${col.id}`) || { calls: 0, hits: 0, hitRate: null, intensity: 0, topCitations: [] };
                  const intensity = Number(cell.intensity) || (cell.calls ? Math.min(1, cell.calls / maxCalls) : 0);
                  const alpha = cell.calls ? Math.max(0.14, intensity) : 0;
                  const bg = cell.calls ? `color-mix(in srgb, var(--accent) ${Math.round(alpha * 82)}%, transparent)` : 'transparent';
                  const tip = cell.calls
                    ? `${row.id} × ${col.label}\n调用 ${cell.calls} 次 · 命中 ${cell.hits} 次${cell.hitRate == null ? '' : ` · 命中率 ${cell.hitRate}%`}${(cell.topCitations || []).length ? `\n代表引用：${cell.topCitations.map((t) => `${t.targetTitle || t.targetId || ''}${t.page ? ` p.${t.page}` : ''} ×${t.calls || 1}`).join('；')}` : ''}`
                    : `${row.id} × ${col.label}：暂无调用`;
                  return `<td title="${esc(tip)}" style="text-align:center;padding:5px 4px;border-bottom:1px solid var(--line);border-left:1px solid var(--line);background:${bg}">
                    <div class="mono" style="font-weight:700">${cell.calls || '·'}</div>
                    <div class="mono" style="font-size:9.5px;opacity:0.72">${cell.calls ? (cell.hitRate == null ? '—' : cell.hitRate + '%') : ''}</div>
                  </td>`;
                }).join('')}
                <td class="mono" style="text-align:center;padding:5px 6px;border-bottom:1px solid var(--line)">${esc(sum.calls || 0)}<div style="font-size:9.5px;opacity:0.7">${sum.hitRate == null ? '—' : esc(sum.hitRate + '%')}</div></td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;margin-top:14px">
        <div>
          <div class="small" style="font-weight:700;margin-bottom:6px">高频溯源条目</div>
          ${topItems.length ? topItems.slice(0, 8).map((item) => `<div class="small" style="padding:4px 0;border-bottom:1px solid var(--line)">
            <span class="pill pill-muted" style="margin-right:5px">${esc(item.layer || '')}</span>${esc(item.targetTitle || item.targetId || '—')}
            <span class="faint mono"> · 调用 ${esc(item.calls || 0)} · 命中 ${esc(item.hits || 0)}${item.page ? ` · p.${esc(item.page)}` : ''}</span>
          </div>`).join('') : '<div class="small faint">暂无调用记录</div>'}
        </div>
        <div>
          <div class="small" style="font-weight:700;margin-bottom:6px">最近引用溯源 <span class="faint" style="font-weight:400">（最近 ${recent.length} 条）</span></div>
          ${recent.length ? recent.slice(0, 12).map((ev) => `<div class="small" style="padding:4px 0;border-bottom:1px solid var(--line);line-height:1.6">
            <span class="pill pill-${ev.hit ? 'ok' : 'warn'}" style="margin-right:5px">${ev.hit ? '命中' : '未命中'}</span>
            <span class="pill pill-muted" style="margin-right:5px">${esc(ev.layer || '')}</span>
            <strong>${esc(ev.targetTitle || ev.targetId || '—')}</strong>${ev.page ? ` <span class="mono">p.${esc(ev.page)}</span>` : ''}
            <div class="faint" style="font-size:10px">${esc(fmtDateTime(ev.ts || 0))} · ${esc(ev.domainLabel || ev.domain || '')} · caller ${esc(ev.caller || '—')}${ev.query ? ` · 查询「${esc(String(ev.query).slice(0, 60))}」` : ''}${ev.sourceKind ? ` · ${esc(ev.sourceKind)}` : ''}</div>
          </div>`).join('') : '<div class="small faint">暂无真实调用；执行一次自检/模型问答/知识检索后这里会出现引用溯源。</div>'}
        </div>
      </div>
    </div>
  </div>`;
}

function renderKnowledgeSearchPanel(state) {
  const q = state.kbSearch || { query: '', loading: false };
  const res = q.result;
  let hits = [];
  if (res && res.layers) {
    for (const [layer, list] of Object.entries(res.layers)) {
      for (const item of (list || []).slice(0, 4)) hits.push({ layer, ...item });
    }
  }
  hits.sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  return `<div class="panel" style="margin-top:14px">
    <div class="panel-head">${icon('search')}<div><div class="panel-title">跨层知识检索（/api/knowledge/search）</div><div class="panel-sub">K1 设备档案 + K2 课程实验 + K3 官方手册/源码摘要 + K4 经验案例 · 检索同样计入热力图</div></div></div>
    <div class="panel-body">
      <form data-form="knowledge-search" style="display:flex;gap:8px;flex-wrap:wrap">
        <input class="input" name="q" style="flex:1;min-width:220px" placeholder="例如：下巴相机 / 零点 / StateJump / 舵机温度 / 代码报错" value="${esc(q.query || '')}" autocomplete="off">
        <button class="btn btn-primary btn-sm" type="submit" ${q.loading ? 'disabled' : ''}>${q.loading ? '检索中…' : '检索知识库'}</button>
      </form>
      ${q.error ? `<div class="callout callout-danger" style="margin-top:8px"><div>${esc(q.error)}</div></div>` : ''}
      ${res ? `<div class="small" style="margin-top:10px">查询「${esc(res.query || q.query)}」 · 故障域 ${esc(res.domain || '—')} · ${hits.length ? `${hits.length} 条相关结果` : '未命中'}</div>
        ${hits.length ? `<div style="margin-top:6px">${hits.slice(0, 8).map((item) => `<div style="padding:7px 0;border-bottom:1px solid var(--line)">
          <div class="small"><span class="pill pill-muted" style="margin-right:5px">${esc(item.layer || '')}</span><strong>${esc(item.title || item.id || '')}</strong>${item.score != null ? ` <span class="mono faint">score ${esc(item.score)}</span>` : ''}${item.page ? ` <span class="mono">p.${esc(item.page)}</span>` : ''}${item.sourceKind ? ` <span class="faint">· ${esc(item.sourceKind)}</span>` : ''}</div>
          ${item.snippet ? `<div class="small faint" style="margin-top:3px">${esc(String(item.snippet).slice(0, 260))}</div>` : ''}
        </div>`).join('')}</div>` : ''}` : ''}
    </div>
  </div>`;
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
      ${renderKnowledgeSearchPanel(state)}
      ${renderHeatmapPanel(state)}
      <div class="filter-row" style="margin-top:14px">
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
