import { icon } from './icons.js';
import { api } from './api.js';
import {
  esc,
  fmtBytes,
  fmtDate,
  fmtDateTime,
  fmtRelative,
  fmtNumber,
  markdown,
  summaryStatus,
  CHECK_META
} from './util.js';
import { calibrationCards, jointCards, renderResultCards } from './cards.js';
import { renderRunInline } from './components.js';

function pageHeader({ kicker, title, desc, actions = '' }) {
  return `<div class="page-head">
    <div class="page-head-text">
      <div class="page-kicker">${esc(kicker)}</div>
      <h1 class="page-title">${esc(title)}</h1>
      ${desc ? `<p class="page-desc">${esc(desc)}</p>` : ''}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </div>`;
}

function skeletonRows(count = 4) {
  return `<div class="panel"><div class="panel-body" style="display:flex;flex-direction:column;gap:10px">${Array.from({ length: count }).map(() => '<div class="skeleton" style="height:58px"></div>').join('')}</div></div>`;
}

/* --------------------------------- KB ---------------------------------- */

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

export function kbResultsHtml(state) {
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

export function renderKbPage(state) {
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

/* ------------------------------- reports ------------------------------- */

function reportMatches(item, filter, query) {
  if (filter !== 'all' && item.kind !== filter) return false;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return `${item.title} ${item.name} ${item.kindLabel}`.toLowerCase().includes(q);
}

export function reportListHtml(state) {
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

export function renderReportsPage(state) {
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

/* ----------------------------- calibration ----------------------------- */

function jointPicker(state) {
  const active = Number(state.calForm.jointId);
  return `<div class="joint-picker">${Array.from({ length: 22 }, (_, index) => index + 1).map((id) => `<button type="button" class="joint-btn ${id === active ? 'is-active' : ''}" data-action="cal-joint" data-joint="${id}">${id}</button>`).join('')}</div>`;
}

function captureOptions(state) {
  const files = state.calibrationData && state.calibrationData.groups && state.calibrationData.groups.captures
    ? state.calibrationData.groups.captures.files
    : [];
  return `<option value="">使用手填实际角度</option>${files.map((file) => `<option value="${esc(file.id)}" ${state.calCapture === file.id ? 'selected' : ''}>${esc(file.name)} · ${esc(fmtRelative(file.mtime))}</option>`).join('')}`;
}

function latestOffset(state) {
  if (!state.calResult || !state.calResult.calibration) return null;
  return state.calResult.calibration.offset || null;
}

function calibrationArtifacts(state) {
  const groups = state.calibrationData && state.calibrationData.groups;
  if (!groups) {
    return `<div class="empty"><div class="empty-icon">${icon('file-text')}</div><div class="empty-title">还没有标定产物</div><div class="empty-text">生成候选 offset 后，备份、补丁和 apply 脚本会出现在这里。</div></div>`;
  }
  const order = [
    ['patches', '候选补丁'],
    ['scripts', '人工 apply 脚本'],
    ['backups', '原始备份'],
    ['captures', '手机测量 JSON'],
    ['reports', '标定记录'],
    ['state', '识别状态']
  ];
  const filled = order.filter(([key]) => groups[key] && (groups[key].files || []).length > 0);
  if (!filled.length) {
    return `<div class="empty"><div class="empty-icon">${icon('file-text')}</div><div class="empty-title">还没有标定产物</div><div class="empty-text">生成候选 offset 后，备份、补丁和 apply 脚本会出现在这里。</div></div>`;
  }
  return filled.map(([key, label]) => {
    const group = groups[key];
    const rows = (group.files || []).slice(0, 8).map((file) => `<button class="artifact" data-action="open-artifact" data-path="${esc(file.id)}">
      <span class="artifact-icon">${icon(key === 'scripts' ? 'terminal' : key === 'captures' ? 'camera' : 'file-text')}</span>
      <span class="artifact-text"><span class="artifact-name">${esc(file.name)}</span><span class="artifact-path">${esc(file.id)}</span></span>
      <span class="mono faint" style="font-size:8.5px">${esc(fmtRelative(file.mtime))}</span>
    </button>`).join('');
    return `<div class="result-section"><div class="result-title">${icon('file-text')}${label} <span class="faint small mono" style="font-weight:400">${(group.files || []).length}</span></div><div class="artifact-list">${rows}</div></div>`;
  }).join('');
}

function calibrationResultPanel(state) {
  const activeRun = state.run && state.run.status === 'running' && ['calibration', 'calibration-verify'].includes(state.run.action)
    ? state.run : null;
  const result = state.calResult;
  if (!activeRun && !result) {
    return `<div class="panel"><div class="panel-head">${icon('sliders')}<div><div class="panel-title">本次标定</div><div class="panel-sub">人工在环 · 只生成补丁</div></div></div><div class="empty" style="padding:46px 20px">
      <div class="empty-icon">${icon('sliders')}</div>
      <div class="empty-title">还没有标定结果</div>
      <div class="empty-text">在左侧选择关节并填写期望/实测角度，生成候选 offset；过程不会写机器人。</div>
    </div></div>`;
  }
  return `<div class="panel">
    <div class="panel-head">${icon('sliders')}<div><div class="panel-title">本次标定</div><div class="panel-sub">${activeRun ? '运行中' : '结果只保存在本地'}</div></div><span class="spacer"></span>${result && result.demo ? '<span class="pill pill-demo">演示</span>' : ''}</div>
    <div class="panel-body" style="display:flex;flex-direction:column;gap:12px">
      ${activeRun ? renderRunInline(activeRun) : ''}
      ${result ? calibrationCards(result) : ''}
    </div>
  </div>`;
}

function calibrationVerifyPanel(state) {
  const latestOffset = state.calResult && state.calResult.calibration && state.calResult.calibration.offset
    ? state.calResult.calibration.offset.candidateOffset
    : '';
  const jointId = state.calVerify.jointId || state.calForm.jointId || 7;
  const offset = state.calVerify.offset || latestOffset || '';
  return `<form class="panel" data-form="calibration-verify">
    <div class="panel-head">${icon('refresh')}<div><div class="panel-title">apply 之后复检</div><div class="panel-sub">只读读取当前 offset 并比对；不校验机械真值</div></div><span class="spacer"></span><span class="pill pill-orange">人工在环</span></div>
    <div class="panel-body">
      <div class="form-grid">
        <div class="field">
          <label>关节 ID</label>
          <input class="input mono" type="number" min="1" max="22" data-cal-verify-joint value="${esc(jointId)}">
        </div>
        <div class="field">
          <label>期望 offset</label>
          <input class="input mono" name="expectedOffset" data-cal-verify-offset value="${esc(offset)}" placeholder="例如 8.2">
        </div>
      </div>
      <div class="callout callout-info" style="margin-top:10px">${icon('info')}<div>先由你手动运行 apply 脚本并手动重启 BodyHub，再回来复检；数值匹配后仍要人工复测机械角度。</div></div>
      <button class="btn btn-secondary btn-block" style="margin-top:10px" type="submit">${icon('refresh')}开始只读复检</button>
    </div>
  </form>`;
}

function identifyPanel(state) {
  const result = state.identify.result;
  const j = result && result.jointIdentify ? result.jointIdentify : null;
  const status = j && j.status;
  const activeRun = state.run && state.run.status === 'running' && state.run.action === 'joint-identify' ? state.run : null;
  const step1 = status ? 'is-done' : 'is-active';
  const step2 = ['identified', 'zero_captured'].includes(status) ? 'is-done' : status === 'baseline_saved' ? 'is-active' : '';
  const step3 = status === 'zero_captured' ? 'is-done' : status === 'identified' ? 'is-active' : '';
  const jointId = state.identify.jointId || (j && j.jointId) || '';
  return `<div class="cal-layout">
    <div style="display:flex;flex-direction:column;gap:12px">
      <div class="panel">
        <div class="panel-head">${icon('cpu')}<div><div class="panel-title">手动转动识别关节</div><div class="panel-sub">每一步控制读都需要逐次批准</div></div></div>
        <div class="panel-body">
          <div class="stepper">
            <div class="step ${step1}"><span class="step-num">${step1 === 'is-done' ? icon('check', 'xs') : '1'}</span>基线</div>
            <div class="step ${step2}"><span class="step-num">${step2 === 'is-done' ? icon('check', 'xs') : '2'}</span>转动 / 识别</div>
            <div class="step ${step3}"><span class="step-num">${step3 === 'is-done' ? icon('check', 'xs') : '3'}</span>零点 / offset</div>
          </div>
          <div class="callout callout-warn" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>控制读不是运动。</strong> 只执行 <code>StateJump setStatus → reset</code> 刷新缓存，不发布运动、不改扭矩；但会短暂占用 BodyHub 状态机，每次都必须由你批准。</div></div>
          <div class="manual-steps">
            <div class="manual-step"><span><strong>读取基线</strong>：机器人支撑好，处于 <code>preReady</code>，<code>masterID=0</code>。读取 22 个关节。</span></div>
            <div class="manual-step"><span><strong>只转动一个关节</strong>（其他关节保持不动），然后读取并比较变化量。</span></div>
            <div class="manual-step"><span><strong>把候选关节放到正确零点</strong>，再读一次软件角度，作为候选 offset 的实际角度。</span></div>
          </div>
          <div class="plan-action-row" style="margin-top:14px">
            <button class="btn btn-secondary btn-sm" data-action="identify-run" data-phase="baseline">${icon('refresh')}读取基线</button>
            <button class="btn btn-secondary btn-sm" data-action="identify-run" data-phase="diff" ${status ? '' : 'disabled'}>${icon('activity')}识别关节</button>
            <span class="spacer"></span>
            <input class="input mono" data-identify-joint value="${esc(jointId)}" placeholder="ID" style="width:64px" ${status === 'identified' ? '' : ''}>
            <button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="zero" ${jointId ? '' : 'disabled'}>${icon('circle-dot')}读取零点</button>
          </div>
        </div>
        <div class="card-caption">失败或状态机未释放时立即停止，不要继续标定。</div>
      </div>
      <div class="panel">
        <div class="panel-head">${icon('camera')}<div><div class="panel-title">手机测量辅助</div><div class="panel-sub">单张手持照片不能作为绝对零位</div></div></div>
        <div class="panel-body">
          <div class="small muted" style="line-height:1.65">在仓库根目录运行下面的命令，手机与电脑连同一 Wi-Fi，用页面标出基座参考线和连杆方向。提交后得到 capture JSON，可在“零位标定”表单里选用。</div>
          <div class="artifact" style="margin-top:10px;cursor:default">
            <span class="artifact-icon">${icon('terminal')}</span>
            <span class="artifact-text"><span class="artifact-name mono">node tools/phone-camera/server.js</span><span class="artifact-path">默认端口 8787</span></span>
            <button class="icon-btn" data-action="copy" data-copy="node tools/phone-camera/server.js" title="复制命令">${icon('copy')}</button>
          </div>
        </div>
      </div>
    </div>
    <div data-page-results>
      ${activeRun ? renderRunInline(activeRun) : ''}
      ${result ? jointCards(result) : `<div class="panel"><div class="empty" style="padding:46px 20px"><div class="empty-icon">${icon('cpu')}</div><div class="empty-title">还没有识别结果</div><div class="empty-text">先读取基线。每个阶段都会弹出控制读批准窗口，说明本次动作与前置条件。</div></div></div>`}
    </div>
  </div>`;
}

export function renderCalibrationPage(state) {
  const tabs = [
    ['calibrate', '零位标定', 'sliders'],
    ['identify', '关节 ID 识别', 'cpu'],
    ['artifacts', '产物与手机测量', 'file-text']
  ].map(([key, label, iconName]) => `<button class="tab-btn ${state.calTab === key ? 'is-active' : ''}" data-action="cal-tab" data-tab="${key}">${icon(iconName, 'xs')}${label}</button>`).join('');

  const calibrateTab = `<div class="cal-layout">
    <form class="panel" data-form="calibration">
      <div class="panel-head">${icon('sliders')}<div><div class="panel-title">生成候选 offset</div><div class="panel-sub">只读取 offset 与生成补丁，不写机器人</div></div><span class="spacer"></span><span class="pill pill-orange">人工在环</span></div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:12px">
        <div class="field">
          <label>关节 ID <span class="req">*</span></label>
          ${jointPicker(state)}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>offset 层</label>
            <select class="select" data-cal-field="layer">
              <option value="pose" ${state.calForm.layer === 'pose' ? 'selected' : ''}>pose · ~/.lejuconfig/offset.yaml</option>
              <option value="pack" ${state.calForm.layer === 'pack' ? 'selected' : ''}>pack · bodyhub_new/config/offset.yaml</option>
            </select>
          </div>
          <div class="field">
            <label>修正方向 sign</label>
            <select class="select" data-cal-field="sign">
              <option value="1" ${Number(state.calForm.sign) === 1 ? 'selected' : ''}>+1</option>
              <option value="-1" ${Number(state.calForm.sign) === -1 ? 'selected' : ''}>-1（归零常用）</option>
            </select>
          </div>
          <div class="field">
            <label>期望角度 <span class="req">*</span></label>
            <input class="input mono" type="number" step="0.1" data-cal-field="expectedAngle" value="${esc(state.calForm.expectedAngle)}" placeholder="0">
          </div>
          <div class="field">
            <label>实际角度（手填）</label>
            <input class="input mono" type="number" step="0.1" data-cal-field="actualAngle" value="${esc(state.calForm.actualAngle)}" placeholder="例如 3.2">
          </div>
          <div class="field span-2">
            <label>或选择手机测量 capture JSON</label>
            <select class="select" data-cal-capture>${captureOptions(state)}</select>
            <div class="hint">选择 capture 后优先使用其 angleDeg；单张照片必须由你确认。</div>
          </div>
          <div class="field span-2">
            <label>现场备注</label>
            <textarea class="textarea" data-cal-field="note" placeholder="是否拆装过舵机臂、测量工具、现场观察…">${esc(state.calForm.note)}</textarea>
          </div>
        </div>
        <div class="callout callout-warn">${icon('alert-triangle')}<div><strong>sign 不确定时先做小角度测试。</strong> 偏差 &gt;15° 会警告机械安装问题，&gt;45° 会阻止只靠软件补偿。</div></div>
        <button class="btn btn-amber btn-block" type="submit" ${state.calRunning ? 'disabled' : ''}>${icon('sliders')}${state.calRunning ? '正在生成…' : '生成候选 offset'}</button>
        <div class="hint" style="text-align:center">不会写 offset、不会重启 BodyHub、不会让关节运动</div>
      </div>
    </form>
    <div style="display:flex;flex-direction:column;gap:12px" data-page-results>
      ${calibrationResultPanel(state)}
      ${calibrationVerifyPanel(state)}
      <div class="panel">
        <div class="panel-head">${icon('file-text')}<div><div class="panel-title">最近产物</div><div class="panel-sub">点击查看文本内容</div></div><span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="refresh-calibration">${icon('refresh')}刷新</button></div>
        <div class="panel-body">${calibrationArtifacts(state)}</div>
      </div>
    </div>
  </div>`;

  const artifactsTab = `<div class="cal-layout">
    <div class="panel">
      <div class="panel-head">${icon('file-text')}<div><div class="panel-title">标定产物</div><div class="panel-sub">备份 / 补丁 / apply 脚本 / 测量记录</div></div><span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="refresh-calibration">${icon('refresh')}刷新</button></div>
      <div class="panel-body">${calibrationArtifacts(state)}</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:12px">
      <div class="panel">
        <div class="panel-head">${icon('camera')}<div><div class="panel-title">手机测量页</div><div class="panel-sub">零依赖本地 HTTP 服务</div></div></div>
        <div class="panel-body">
          <div class="manual-steps">
            <div class="manual-step"><span>在仓库根目录运行 <code>node tools/phone-camera/server.js</code>，终端会打印局域网地址。</span></div>
            <div class="manual-step"><span>手机和电脑连接同一 Wi-Fi，打开该地址。</span></div>
            <div class="manual-step"><span>固定手机，画面包含基座参考线；标出参考线两点和连杆两点，提交测量。</span></div>
            <div class="manual-step"><span>把生成的 <code>calibration/captures/capture-*.json</code> 选进零位标定表单。</span></div>
          </div>
          <div class="callout callout-info" style="margin-top:12px">${icon('info')}<div>手机页面只做人工测量辅助：手机要固定、画面要有基座参考线；手持单张照片不能当绝对零位真值。</div></div>
          <button class="btn btn-secondary btn-block" style="margin-top:12px" data-action="copy" data-copy="node tools/phone-camera/server.js">${icon('copy')}复制启动命令</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">${icon('shield')}<div><div class="panel-title">apply 之后</div><div class="panel-sub">必须由人工完成</div></div></div>
        <div class="panel-body">
          <div class="manual-steps">
            <div class="manual-step"><span>审阅并手动运行 <code>calibration/scripts/apply-offset-*.sh</code>。</span></div>
            <div class="manual-step"><span>手动重启 BodyHub，或按厂家流程重新加载 offset。</span></div>
            <div class="manual-step"><span>回到同一参考姿态复测，运行 offset 复检并目视确认。</span></div>
          </div>
        </div>
      </div>
    </div>
  </div>`;

  return `<div class="page">
    ${pageHeader({
      kicker: 'CALIBRATION',
      title: '零位标定',
      desc: '软件读不到机械零位。这里只做“人工测量 + 自动计算 + 生成补丁”，apply 和重启 BodyHub 必须由你手动完成。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="refresh-calibration">${icon('refresh')}刷新产物</button><a class="btn btn-outline btn-sm" href="#/safety">${icon('shield')}安全边界</a>`
    })}
    <div class="tabs" style="max-width:520px;margin-bottom:16px">${tabs}</div>
    ${state.calTab === 'identify' ? identifyPanel(state) : state.calTab === 'artifacts' ? artifactsTab : calibrateTab}
  </div>`;
}

/* ------------------------------ diagnosis ------------------------------ */

const PART_OPTIONS = [
  ['arm', '手臂 / 肘 / 肩'],
  ['head', '头部 / 颈部'],
  ['leg', '腿 / 胯 / 脚'],
  ['camera', '相机 / 视觉'],
  ['battery', '电源 / 电池'],
  ['voice', '麦克风 / 语音'],
  ['walk', '行走 / 步态'],
  ['other', '其他 / 不确定']
];

function diagnosisForm(state) {
  const d = state.diagnosis;
  const images = d.images.map((item) => `<div class="thumb">
    <img src="${esc(item.dataUrl || '')}" alt="${esc(item.name)}">
    <button class="attachment-remove" data-action="remove-diag-image" data-id="${esc(item.id)}" title="移除">${icon('x')}</button>
  </div>`).join('');
  const obs = d.observations;
  const field = (key, label, placeholder = '') => `<div class="field"><label>${label}</label><input class="input" data-obs-field="${key}" value="${esc(obs[key] || '')}" placeholder="${esc(placeholder)}"></div>`;
  return `<form class="panel" data-form="visual">
    <div class="panel-head">${icon('camera')}<div><div class="panel-title">现场描述与图片</div><div class="panel-sub">没有机器人连接也能先给候选原因</div></div><span class="spacer"></span><span class="pill pill-violet">多证据</span></div>
    <div class="panel-body" style="display:flex;flex-direction:column;gap:12px">
      <div class="field">
        <label>发生了什么？ <span class="req">*</span></label>
        <textarea class="textarea" data-diag-field="description" placeholder="例如：右臂抬不起来，肘部明显下垂，昨天还正常；没有摔倒。">${esc(d.description)}</textarea>
      </div>
      <div class="form-grid">
        <div class="field">
          <label>部位</label>
          <select class="select" data-diag-field="part">${PART_OPTIONS.map(([value, label]) => `<option value="${value}" ${d.part === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
        </div>
        <div class="field">
          <label>什么时候开始</label>
          <input class="input" data-diag-field="since" value="${esc(d.since)}" placeholder="例如：今天上午 / 上电后">
        </div>
        <div class="field">
          <label>最近变化</label>
          <input class="input" data-diag-field="recent" value="${esc(d.recent)}" placeholder="拆装 / 摔碰 / 升级 / 换电池">
        </div>
        <div class="field">
          <label>报错原文</label>
          <input class="input mono" data-diag-field="error" value="${esc(d.error)}" placeholder="终端红字 / ROS 报错">
        </div>
      </div>
      <div class="field">
        <label>现场图片</label>
        <button type="button" class="dropzone" data-action="attach-image">
          ${icon('upload')}
          <span>点击选择或拖入图片（PNG / JPEG / WebP，最多 6 张）</span>
          <span class="hint">上传到 diagnosis/images/，不会上传到外部服务</span>
        </button>
        ${images ? `<div class="thumb-grid">${images}</div>` : ''}
      </div>

      <div class="obs-section">
        <div class="obs-title">${icon('eye')}结构化视觉观察（由你看图填写）</div>
        <div class="hint" style="margin-bottom:8px">只写画面中确实可见的事实；看不清的放进“无法确认”。不能凭图片断言电机/编码器损坏。</div>
        <details ${d.obsOpen ? 'open' : ''}>
          <summary class="small muted" style="cursor:pointer;margin-bottom:8px">展开观察表单</summary>
          ${d.useJson
            ? `<textarea class="textarea mono" data-obs-json rows="10" placeholder='{"scene":"…","visibleFacts":["…"],"uncertainties":["…"]}'>${esc(d.jsonText)}</textarea>
               <button type="button" class="btn btn-ghost btn-sm" style="margin-top:6px" data-action="toggle-obs-json">${icon('sliders')}改用表单</button>`
            : `<div class="obs-grid">
                ${field('scene', '场景', '拍摄角度、光线、画面范围')}
                ${field('robotPose', '机器人姿态', '站立 / 坐 / 手臂下垂…')}
                <div class="field span-2"><label>受影响部位</label><input class="input" data-obs-field="affectedPart" value="${esc(obs.affectedPart || '')}" placeholder="描述可见的异常部位"></div>
                ${field('cables', '线缆', '脱落、破损、遮挡')}
                ${field('connectors', '接头', '松动、脱出、看不清')}
                ${field('leds', '指示灯', '颜色、闪烁')}
                ${field('screenText', '屏幕文字', '可见报错')}
                ${field('damage', '结构损伤', '变形、裂纹、缺失')}
                <div class="field"><label>可见事实（每行一条）</label><textarea class="textarea" data-obs-field="visibleFacts" placeholder="右臂肘部低于左臂...">${esc(obs.visibleFacts || '')}</textarea></div>
                <div class="field"><label>无法确认（每行一条）</label><textarea class="textarea" data-obs-field="uncertainties" placeholder="肘部后方被遮挡...">${esc(obs.uncertainties || '')}</textarea></div>
              </div>
              <div class="plan-action-row" style="margin-top:8px">
                <button type="button" class="btn btn-ghost btn-sm" data-action="fill-obs-example">${icon('sparkles')}填入示例</button>
                <span class="spacer"></span>
                <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-obs-json">${icon('terminal')}改用 JSON</button>
              </div>`}
        </details>
      </div>

      <div class="callout callout-info">${icon('info')}<div>如果机器人已连接，诊断会追加只读 probe/selfcheck；没有连接也能只基于描述与图片给出候选原因。出现冒烟/焦味/过热/跌落时请先断电。</div></div>
      <button class="btn btn-primary btn-block" type="submit" ${d.submitting ? 'disabled' : ''}>${icon('sparkles')}${d.submitting ? '正在整理证据…' : '开始诊断'}</button>
    </div>
  </form>`;
}

function diagnosisResultPanel(state) {
  const d = state.diagnosis;
  const activeRun = state.run && state.run.status === 'running' && state.run.action === 'visual' ? state.run : null;
  const run = d.runId ? state.runs.get(d.runId) : null;
  if (!activeRun && !d.result) {
    return `<div class="panel"><div class="panel-head">${icon('sparkles')}<div><div class="panel-title">诊断结果</div><div class="panel-sub">描述 + 视觉 + 软件证据</div></div></div><div class="empty" style="padding:46px 20px">
      <div class="empty-icon">${icon('camera')}</div>
      <div class="empty-title">还没有诊断结果</div>
      <div class="empty-text">填写描述并上传现场图片。视觉观察由你看图填写，workflow 不假装自己能看图。</div>
    </div></div>`;
  }
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  const reportPath = d.result && d.result.general ? d.result.general.reportPath : null;
  return `<div style="display:flex;flex-direction:column;gap:12px">
    ${activeRun ? renderRunInline(activeRun) : ''}
    ${d.result ? `<div class="result-clear-row">
      <span class="pill pill-accent">${icon('check', 'xs')}诊断完成</span>
      <span class="mono faint truncate" title="${esc(reportPath || '')}">${esc(reportPath || '')}</span>
      <span class="spacer"></span>
      ${reportPath ? `<button class="btn btn-ghost btn-sm" data-action="open-report" data-path="${esc(reportPath)}">${icon('file-text')}查看报告</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-action="reset-diagnosis">${icon('x')}清空结果</button>
    </div>` : ''}
    ${d.result ? renderResultCards(d.result, run, session) : ''}
  </div>`;
}

export function renderDiagnosisPage(state) {
  return `<div class="page">
    ${pageHeader({
      kicker: 'VISUAL DIAGNOSIS',
      title: '视觉诊断',
      desc: '症状说不清、可能是硬件/软件混合问题时，用描述、现场图片与只读软件证据交叉验证。图片只是证据，不是物理真值。',
      actions: `<a class="btn btn-secondary btn-sm" href="#/safety">${icon('shield')}红旗与边界</a>`
    })}
    <div class="diag-layout">
      ${diagnosisForm(state)}
      <div data-page-results>${diagnosisResultPanel(state)}</div>
    </div>
  </div>`;
}

/* -------------------------------- safety ------------------------------- */

export function renderSafetyPage(state) {
  const attention = state.attention;
  const rulesCard = attention && attention.ok
    ? `<div class="rules-card">
        <div class="rules-head">${icon('shield-check')}ATTENTION/ATTENTION.md<span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="reload-attention">${icon('refresh')}重新读取</button></div>
        <div class="rules-body"><div class="markdown">${markdown(attention.markdown)}</div></div>
      </div>`
    : `<div class="callout callout-danger" style="padding:18px">${icon('alert-triangle')}<div><strong>ATTENTION 不可读取。</strong> ${esc(attention && attention.error ? attention.error : '文件缺失或为空。')} 所有机器人执行都会被代码阻止。恢复文件后再继续。</div></div>`;

  const rules = [
    ['IP 只在内存', '机器人地址只保存在本次客户端进程会话中；不写知识库、日志、报告或 localStorage。'],
    ['先计划，再执行', '真实修复必须先在 20 分钟内完成一次只读计划；服务端会复核计划来源、机器人地址与安全审查。'],
    ['执行要二次确认', '确认弹窗列出动作、前置条件、知识库案例与安全结论；演示模式和被阻止计划不能执行。'],
    ['控制读逐次批准', '关节 ID 识别每一阶段都会单独弹窗，说明 StateJump setStatus → reset 的影响与停止方式。'],
    ['运动必须有停止方案', '含运动动作时，确认框强制填写立即停止方式；关闭网页/断开 SSH 不算停止。'],
    ['知识库 IP 脱敏', '读取知识库时界面会掩码 IPv4，写入由后端自动做 [REDACTED_IP]。']
  ].map(([title, desc], index) => `<div class="rule"><span class="rule-num">${index + 1}</span><div class="rule-text"><b>${title}</b><span>${desc}</span></div></div>`).join('');

  return `<div class="page">
    ${pageHeader({
      kicker: 'SAFETY',
      title: '安全规则',
      desc: 'ATTENTION 是最高优先级约束。每次运行前，后端都会重新读取并计算 SHA-256；文件缺失或为空时拒绝执行。',
      actions: `<button class="btn btn-secondary btn-sm" data-action="reload-attention">${icon('refresh')}重新读取</button>`
    })}
    <div class="safety-hero">
      <div class="shield">${icon('shield-check')}</div>
      <div style="min-width:0;flex:1">
        <h2>${attention && attention.ok ? 'ATTENTION 已加载' : 'ATTENTION 不可读取'}</h2>
        <p>规则优先级高于任何技能、知识库、历史经验或用户习惯。只有用户在当前对话中明确修改文件，才能改变规则。</p>
        <div class="sha">
          <span>${esc(attention && attention.path ? attention.path : 'ATTENTION/ATTENTION.md')}</span>
          <code>${esc(attention && attention.sha256 ? String(attention.sha256).slice(0, 32) + '…' : 'NO SHA')}</code>
          <span>${esc(attention && attention.loadedAt ? '读取于 ' + fmtDateTime(attention.loadedAt) : '')}</span>
        </div>
      </div>
      <span class="pill ${attention && attention.ok ? 'pill-ok' : 'pill-fail'}">${attention && attention.ok ? 'ENFORCED' : 'BLOCKED'}</span>
    </div>
    <div class="safety-layout">
      <div>${rulesCard}</div>
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="panel">
          <div class="panel-head">${icon('lock')}<div><div class="panel-title">界面如何执行这些规则</div><div class="panel-sub">不是提示词，是代码门禁</div></div></div>
          <div class="panel-body"><div class="rule-list">${rules}</div></div>
        </div>
        <div class="panel">
          <div class="panel-head">${icon('check-circle')}<div><div class="panel-title">确认机制</div><div class="panel-sub">按操作风险分级</div></div></div>
          <div class="table-wrap"><table class="data-table" style="min-width:0">
            <thead><tr><th>操作</th><th>需要</th></tr></thead>
            <tbody>
              <tr><td>只读查询</td><td>无需确认</td></tr>
              <tr><td>白名单修复</td><td>计划 + 二次确认</td></tr>
              <tr><td>控制读</td><td>逐次批准</td></tr>
              <tr><td>运动</td><td>逐次批准 + 停止方式</td></tr>
              <tr><td>写 offset / 重启</td><td class="strong">agent 不执行</td></tr>
            </tbody>
          </table></div>
        </div>
        <div class="panel">
          <div class="panel-head">${icon('alert-triangle')}<div><div class="panel-title">运行前检查清单</div><div class="panel-sub">界面会按此顺序阻断</div></div></div>
          <div class="panel-body">
            <div class="todo-list">
              <div class="todo">${icon('check')}<span>规则文件可读，SHA-256 已记录。</span></div>
              <div class="todo">${icon('check')}<span>IP 来自本次输入，不是历史记录。</span></div>
              <div class="todo">${icon('check')}<span>动作已分类：只读 / 非运动修复 / 运动 / 禁止。</span></div>
              <div class="todo">${icon('check')}<span>确认真实执行前的计划仍在 20 分钟有效期内。</span></div>
              <div class="todo">${icon('check')}<span>知识库读写均做 IP 脱敏。</span></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

export function renderPage(state) {
  switch (state.route) {
    case 'kb':
      return renderKbPage(state);
    case 'reports':
      return renderReportsPage(state);
    case 'calibration':
      return renderCalibrationPage(state);
    case 'diagnosis':
      return renderDiagnosisPage(state);
    case 'safety':
      return renderSafetyPage(state);
    default:
      return '';
  }
}
