import { icon } from '../../icons.js';
import { esc, compactJson, CHECK_META, severityPill, summaryStatus, verdictText, verdictSub } from '../../util.js';
import { demoPill, SEVERITY_RANK, card } from './common.js';

const VERDICT_TONES = {
  ok: { color: 'var(--ok)', bg: 'color-mix(in srgb, var(--ok) 10%, transparent)', glow: 'color-mix(in srgb, var(--ok) 12%, transparent)', icon: 'shield-check' },
  warn: { color: 'var(--warn)', bg: 'var(--amber-soft)', glow: 'var(--amber-soft)', icon: 'alert-triangle' },
  fail: { color: 'var(--fail)', bg: 'var(--red-soft)', glow: 'var(--red-soft)', icon: 'x-circle' },
  unknown: { color: 'var(--blue)', bg: 'var(--blue-soft)', glow: 'var(--blue-soft)', icon: 'help-circle' }
};

function verdictCard(result, run) {
  const summary = result && result.summary;
  if (!summary) return '';
  const status = summaryStatus(summary);
  const tone = VERDICT_TONES[status] || VERDICT_TONES.unknown;
  const total = Number(summary.ok || 0) + Number(summary.warn || 0) + Number(summary.fail || 0) + Number(summary.unknown || 0);
  const timeLabel = result.probe && result.probe.time ? result.probe.time : '';
  const stats = [
    { key: 'ok', label: 'OK', value: summary.ok, color: 'var(--ok)' },
    { key: 'warn', label: 'WARN', value: summary.warn, color: 'var(--warn)' },
    { key: 'fail', label: 'FAIL', value: summary.fail, color: 'var(--fail)' },
    { key: 'unknown', label: 'UNKNOWN', value: summary.unknown, color: 'var(--unknown)' }
  ];
  const segments = stats
    .filter((item) => Number(item.value) > 0)
    .map((item) => `<span class="seg ${item.key}" style="width:${(Number(item.value) / Math.max(1, total)) * 100}%"></span>`)
    .join('');
  const meta = [
    result.demo ? demoPill() : '',
    timeLabel ? `<span class="pill pill-muted">${icon('clock', 'xs')}${esc(timeLabel)}</span>` : '',
    `<span class="pill pill-accent">${icon('lock', 'xs')}只读证据</span>`,
    `<span class="pill pill-muted">${total} 项检查</span>`
  ].filter(Boolean).join('');

  return `<section class="card verdict-card" style="--verdict-color:${tone.color};--verdict-bg:${tone.bg};--verdict-glow:${tone.glow}">
    <div class="verdict-body">
      <div class="verdict-mark">${icon(tone.icon)}</div>
      <div class="verdict-text">
        <h3 class="verdict-title">${esc(verdictText(summary))}</h3>
        <div class="verdict-sub">${esc(verdictSub(summary))}</div>
        <div class="verdict-meta">${meta}</div>
      </div>
    </div>
    <div style="padding:0 17px 15px"><div class="segbar">${segments}</div></div>
    <div class="stat-row">
      ${stats.map((item) => `<div class="stat">
        <div class="stat-top"><span class="dot" style="width:5px;height:5px;border-radius:50%;background:${item.color}"></span>${item.label}</div>
        <div class="stat-value" style="--stat-color:${item.color}">${Number(item.value) || 0}</div>
      </div>`).join('')}
    </div>
  </section>`;
}

/* ----------------------------- checks ---------------------------------- */

function checksCard(result, run) {
  const checks = (run && run.patch && run.patch.checks) || result.checks || [];
  if (!checks.length) return '';
  const summary = result.summary || (run && run.patch.summary) || {};
  const sorted = [...checks].sort((a, b) => {
    const rank = (SEVERITY_RANK[a.status] ?? 9) - (SEVERITY_RANK[b.status] ?? 9);
    return rank || String(a.id).localeCompare(String(b.id));
  });
  const abnormal = sorted.filter((item) => item.status !== 'ok').length;
  const visible = abnormal + (abnormal > 0 ? 3 : Math.min(6, sorted.length));
  const rows = sorted.map((item, index) => {
    const meta = CHECK_META[item.status] || CHECK_META.unknown;
    const hidden = index >= visible;
    const hasEvidence = item.evidence && typeof item.evidence === 'object'
      ? Object.keys(item.evidence).length > 0
      : Boolean(item.evidence);
    const evidence = hasEvidence && item.status !== 'ok'
      ? `<div class="check-evidence">${esc(compactJson(item.evidence, 220))}</div>`
      : '';
    return `<div class="check-row" ${hidden ? 'data-extra hidden' : ''}>
      <span class="check-status ${meta.cls}">${icon(meta.icon, 'sm')}</span>
      <div class="check-main">
        <div class="check-name"><span>${esc(item.id)}</span><span class="pill ${meta.pill}">${meta.label}</span></div>
        <div class="check-detail">${esc(item.detail || '')}</div>
        ${evidence}
      </div>
    </div>`;
  }).join('');
  const extra = sorted.length - visible;
  const foot = extra > 0
    ? `<button class="btn btn-ghost btn-sm" data-action="expand-checks">${icon('chevron-down')}展开其余 ${extra} 项</button>`
    : '';
  const tools = `<span class="pill pill-ok">${summary.ok || 0}</span><span class="pill pill-warn">${summary.warn || 0}</span><span class="pill pill-fail">${summary.fail || 0}</span><span class="pill pill-unknown">${summary.unknown || 0}</span>`;

  return `<section class="card" data-check-card>
    <div class="card-head">
      <div class="card-icon accent">${icon('activity')}</div>
      <div class="card-head-text">
        <div class="card-title">检查明细</div>
        <div class="card-sub">异常优先 · ${checks.length} 项只读检查${result.demo ? ' · 演示证据' : ''}</div>
      </div>
      <div class="card-tools">${tools}</div>
    </div>
    <div class="check-list">${rows}</div>
    ${foot ? `<div class="check-more">${foot}</div>` : ''}
  </section>`;
}

/* --------------------------- diagnosis --------------------------------- */

function diagnosisCard(result, run) {
  const findings = (run && run.patch.findings) || result.findings || [];
  const hypotheses = (run && run.patch.hypotheses) || result.hypotheses || [];
  const needs = (run && run.patch.needsUserInput) || result.needsUserInput || [];
  if (!findings.length && !hypotheses.length && !needs.length) return '';

  const findingHtml = findings.length
    ? `<div class="hyp-list">${findings.slice(0, 12).map((item) => `<div class="hypothesis">
        <div class="hypothesis-head">
          ${severityPill(item.severity)}
          <span class="hypothesis-title">${esc(item.id)}</span>
          <span class="confidence ${esc(item.confidence || 'low')}">${esc(item.category || 'other')} · ${esc(item.confidence || 'low')}</span>
        </div>
        <div class="hypothesis-text">${esc(item.statement || '')}</div>
      </div>`).join('')}</div>`
    : `<div class="faint small">没有额外的非正常发现。</div>`;

  const hypHtml = hypotheses.length
    ? `<div class="hyp-list">${hypotheses.slice(0, 10).map((item) => {
        const evidence = (item.evidence || []).map((value) => `<span class="evidence-tag">${esc(String(value))}</span>`).join('');
        return `<div class="hypothesis">
          <div class="hypothesis-head">
            <span class="hypothesis-title">${esc(item.id || 'hypothesis')}</span>
            <span class="confidence ${esc(item.confidence || 'low')}">置信度 ${esc(item.confidence || 'low')}</span>
          </div>
          <div class="hypothesis-text">${esc(item.statement || '')}</div>
          ${evidence ? `<div class="evidence-tags">${evidence}</div>` : ''}
        </div>`;
      }).join('')}</div>`
    : '';

  const todoHtml = needs.length
    ? `<div class="todo-list">${needs.map((item) => `<div class="todo">${icon('alert-triangle')}<span>${esc(item)}</span></div>`).join('')}</div>`
    : '';

  const body = [
    findings.length ? `<div class="result-section"><div class="result-title">${icon('activity')}发现</div>${findingHtml}</div>` : '',
    hypotheses.length ? `<div class="result-section"><div class="result-title">${icon('sparkles')}候选原因</div>${hypHtml}</div>` : '',
    needs.length ? `<div class="result-section"><div class="result-title">${icon('help-circle')}还需要你确认</div>${todoHtml}</div>` : ''
  ].filter(Boolean).join('');

  return card({
    iconName: 'sparkles',
    tone: 'violet',
    title: '归因与建议',
    sub: `${findings.length} 条发现 · ${hypotheses.length} 个候选原因 · ${needs.length} 个待确认`,
    body
  });
}

export { verdictCard, checksCard, diagnosisCard };
