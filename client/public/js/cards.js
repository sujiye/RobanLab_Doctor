import { api } from './api.js';
import { icon } from './icons.js';
import {
  esc,
  fmtDateTime,
  fmtDuration,
  fmtNumber,
  fmtRelative,
  compactJson,
  markdown,
  CHECK_META,
  PLAN_STATUS,
  SOURCE_LABEL,
  OUTCOME_META,
  severityPill,
  outcomeMeta,
  summaryStatus,
  verdictText,
  verdictSub,
  fileNameOf
} from './util.js';

const SEVERITY_RANK = { fail: 0, warn: 1, unknown: 2, ok: 3 };

function card({
  iconName = 'activity',
  tone = '',
  title = '',
  sub = '',
  tools = '',
  body = '',
  foot = '',
  caption = '',
  className = ''
}) {
  return `<section class="card ${className}">
    <div class="card-head">
      <div class="card-icon ${tone}">${icon(iconName)}</div>
      <div class="card-head-text">
        <div class="card-title">${title}</div>
        ${sub ? `<div class="card-sub">${sub}</div>` : ''}
      </div>
      ${tools ? `<div class="card-tools">${tools}</div>` : ''}
    </div>
    ${body ? `<div class="card-body">${body}</div>` : ''}
    ${foot ? `<div class="card-foot">${foot}</div>` : ''}
    ${caption ? `<div class="card-caption">${caption}</div>` : ''}
  </section>`;
}

function demoPill() {
  return `<span class="pill pill-demo">${icon('sparkles', 'xs')}演示</span>`;
}

export function reportButton(pathValue, label = '查看报告') {
  if (!pathValue) return '';
  return `<button class="btn btn-secondary btn-sm" data-action="open-report" data-path="${esc(pathValue)}">${icon('file-text')}${label}</button>`;
}

function copyButton(text, label = '复制路径') {
  return `<button class="btn btn-ghost btn-sm" data-action="copy" data-copy="${esc(text)}">${icon('copy')}${label}</button>`;
}

function artifactRow({ pathValue, label, iconName = 'file-text', meta = '' }) {
  if (!pathValue) return '';
  return `<button class="artifact" data-action="open-artifact" data-path="${esc(pathValue)}">
    <span class="artifact-icon">${icon(iconName)}</span>
    <span class="artifact-text">
      <span class="artifact-name">${esc(label || fileNameOf(pathValue))}</span>
      <span class="artifact-path">${esc(pathValue)}</span>
    </span>
    ${meta ? `<span class="mono faint" style="font-size:9px">${esc(meta)}</span>` : icon('chevron-right', 'sm')}
  </button>`;
}

/* ----------------------------- verdict --------------------------------- */

const VERDICT_TONES = {
  ok: { color: 'var(--ok)', bg: 'color-mix(in srgb, var(--ok) 10%, transparent)', glow: 'color-mix(in srgb, var(--ok) 12%, transparent)', icon: 'shield-check' },
  warn: { color: 'var(--warn)', bg: 'var(--amber-soft)', glow: 'var(--amber-soft)', icon: 'alert-triangle' },
  fail: { color: 'var(--fail)', bg: 'var(--red-soft)', glow: 'var(--red-soft)', icon: 'x-circle' },
  unknown: { color: 'var(--blue)', bg: 'var(--blue-soft)', glow: 'var(--blue-soft)', icon: 'help-circle' }
};

export function verdictCard(result, run) {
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

export function checksCard(result, run) {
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

export function diagnosisCard(result, run) {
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

/* ------------------------------ plan ----------------------------------- */

export function planCard(result, run, session) {
  const plans = (run && run.patch && run.patch.plans && run.patch.plans.length)
    ? run.patch.plans
    : (result.plans || []);
  const summary = (run && run.patch && run.patch.planSummary) || result.planSummary || null;
  if (!plans.length && !summary) return '';
  const units = (run && run.patch && run.patch.units) || result.units || [];
  const unitMap = new Map(units.map((unit) => [unit.id, unit]));
  const kbLookups = (run && run.patch && run.patch.kbLookups) || result.kbLookups || [];
  const lookupMap = new Map(kbLookups.map((lookup) => [lookup.unitId, lookup]));
  const recurrences = (run && run.patch && run.patch.recurrences) || result.recurrences || [];
  const ready = plans.filter((item) => item.status === 'ready');
  const manual = plans.filter((item) => item.status === 'manual');
  const blocked = plans.filter((item) => item.status === 'blocked');
  const safety = (run && run.patch && run.patch.safety) || result.safety || null;
  const demo = result.demo || (run && run.demo);
  const safetyBlocked = safety && safety.approved === false;
  const planFresh = Boolean(session && session.lastPlan && Date.now() - session.lastPlan.at < 20 * 60 * 1000);
  const canExecute = ready.length > 0 && !demo && session && session.robot && !safetyBlocked && planFresh;
  const disabledReason = canExecute
    ? ''
    : demo
      ? '演示模式不会执行真实修复'
      : safetyBlocked
        ? '安全审查未通过'
        : !session || !session.robot
          ? '先连接机器人并在 20 分钟内运行一次只读计划'
          : !planFresh
            ? '计划已消费或超过 20 分钟，需要重新运行只读计划'
            : '当前计划没有可自动执行的单元';

  const rows = plans.map((plan) => {
    const unit = plan.unit || unitMap.get(plan.unitId) || {};
    const lookup = lookupMap.get(plan.unitId) || null;
    const caseId = plan.caseId || (lookup && lookup.matchedCaseId) || null;
    const caseTitle = plan.caseTitle || (lookup && lookup.matchedTitle) || null;
    const score = plan.score == null ? (lookup && lookup.score) : plan.score;
    const checks = (unit.checks || plan.checks || []).join(', ');
    const kbCell = caseId
      ? `<div class="kb-cell"><span class="kb-name">${esc(caseTitle || caseId)}</span><span class="kb-score">score ${fmtNumber(score, 2)}${plan.recurrence ? ' · 复发' : ''}</span></div>`
      : `<span class="faint">未命中</span>`;
    const status = PLAN_STATUS[plan.status] || { label: plan.status || '—', pill: 'pill-muted' };
    return `<tr title="${esc(plan.reason || '')}">
      <td>
        <div class="unit-info">
          <span class="unit-name">${esc(plan.title || plan.unitId || '未命名单元')}</span>
          <span class="unit-checks">${esc(checks || plan.unitId || '')}</span>
        </div>
      </td>
      <td>${severityPill(plan.severity)}</td>
      <td>${kbCell}</td>
      <td><span class="pill pill-muted">${esc(SOURCE_LABEL[plan.source] || plan.source || '—')}</span></td>
      <td><span class="pill ${status.pill}">${status.label}</span></td>
    </tr>`;
  }).join('');

  const table = `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>组件 / 检查项</th><th>严重度</th><th>知识库匹配</th><th>来源</th><th>状态</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;

  const kbHits = kbLookups.filter((item) => item.matched).length;
  const actionParts = [];
  if (ready.length) {
    actionParts.push(`<div class="plan-action-row">
      <span class="pill pill-orange">${icon('zap', 'xs')}真实执行需二次确认</span>
      <span class="plan-action-desc">${ready.length} 个单元可自动执行；先 dry-run，确认后再动机器人。</span>
      <span class="spacer"></span>
      <button class="btn btn-secondary btn-sm" data-action="quick-intent" data-intent="auto">${icon('play')}运行完整 dry-run</button>
      <button class="btn btn-amber btn-sm" data-action="request-approval" ${canExecute ? '' : 'disabled'} title="${esc(disabledReason)}">${icon('shield-check')}确认执行修复…</button>
    </div>`);
  }
  if (manual.length) {
    const advice = manual.slice(0, 3).map((plan) => `<div class="plan-action-desc"><strong>${esc(plan.title || plan.unitId)}</strong>：${esc(plan.reason || '需要人工检查。')}</div>`).join('');
    actionParts.push(`<div class="plan-action-row"><span class="pill pill-info">${manual.length} 个单元只能人工处理</span></div>${advice}${manual.length > 3 ? `<div class="plan-action-desc faint">还有 ${manual.length - 3} 个单元，详见计划或报告。</div>` : ''}`);
  }
  if (blocked.length) {
    actionParts.push(`<div class="plan-action-row"><span class="pill pill-fail">${blocked.length} 个单元被阻止</span></div>${blocked.slice(0, 3).map((plan) => `<div class="plan-action-desc">${esc(plan.reason || '安全前置条件不满足或处于冷却期。')}</div>`).join('')}`);
  }
  if (recurrences.length) {
    actionParts.push(`<div class="callout callout-danger" style="margin-top:4px">${icon('alert-triangle')}<div><strong>检测到冷却期复发。</strong> 相同故障在修复后短时间复发，本次不会自动重启，请先检查线缆/供电/接口。</div></div>`);
  }
  if (demo) {
    actionParts.push(`<div class="callout callout-info">${icon('sparkles')}<div><strong>演示模式。</strong> 以上是真实规则与知识库对合成证据的结果；不会执行修复，也不能点“确认执行”。</div></div>`);
  }
  if (safetyBlocked) {
    const reasons = (safety.violations || []).map((item) => `${item.action}：${item.reason}`).join('；');
    actionParts.push(`<div class="callout callout-danger">${icon('shield')}<div><strong>安全审查未通过。</strong> ${esc(reasons || '存在未授权或禁止动作。')}</div></div>`);
  }

  return `<section class="card">
    <div class="card-head">
      <div class="card-icon violet">${icon('book')}</div>
      <div class="card-head-text">
        <div class="card-title">修复计划</div>
        <div class="card-sub">${summary ? `${summary.units} 个单元 · ${summary.ready} 可执行 · ${summary.manual} 人工 · ${summary.blocked} 阻止 · ${kbHits} 条知识库命中` : `${plans.length} 个单元`}</div>
      </div>
      <div class="card-tools">${summary && summary.kbHits ? `<span class="pill pill-kb">${icon('book', 'xs')}KB ${summary.kbHits}</span>` : ''}</div>
    </div>
    ${table}
    ${actionParts.length ? `<div class="plan-actions">${actionParts.join('')}</div>` : ''}
    <div class="card-caption">知识库只提供“故障签名 → 修复剧本”，动作必须命中白名单；任何真实执行都会先在服务端复核计划与安全审查。</div>
  </section>`;
}

/* ----------------------------- repair ---------------------------------- */

export function repairCard(result, run) {
  const parallel = (run && run.patch && run.patch.repairParallel) || result.repairParallel || null;
  const single = result.repair || null;
  if (!parallel && !single) return '';
  if (single && !parallel) {
    const meta = outcomeMeta(single.status);
    return card({
      iconName: 'zap',
      tone: 'orange',
      title: '修复动作',
      sub: `${single.action || '白名单动作'} · ${single.status || '未知状态'}`,
      body: `<div class="callout ${single.status === 'success' ? 'callout-ok' : 'callout-info'}">${icon(meta.icon)}<div>${esc(single.status === 'dry_run' ? '本次为 dry-run，没有接触机器人。' : single.status === 'success' ? '动作成功，需复检确认整体效果。' : '动作未执行或失败；请查看报告。')}</div></div>`
    });
  }
  const summary = parallel.summary || {};
  const outcomes = parallel.outcomes || [];
  const pills = [
    ['success', '成功', 'pill-ok'],
    ['failed', '失败', 'pill-fail'],
    ['blocked', '阻止', 'pill-warn'],
    ['manual_required', '人工', 'pill-info'],
    ['dry_run', 'DRY-RUN', 'pill-violet']
  ].filter(([key]) => Number(summary[key] || 0) > 0)
    .map(([key, label, cls]) => `<span class="pill ${cls}">${label} ${summary[key]}</span>`)
    .join('');

  const rows = outcomes.map((outcome) => {
    const meta = outcomeMeta(outcome.status);
    const attempts = (outcome.attempts || []).map((attempt) =>
      `<span class="attempt">${esc(attempt.action || 'action')} · #${esc(attempt.attempt || 1)} · ${esc(attempt.status || '')}</span>`
    ).join('');
    const kb = outcome.caseId ? `<span class="pill pill-kb">${esc(outcome.caseId)}</span>` : '';
    return `<div class="outcome">
      <span class="outcome-icon ${meta.cls}">${icon(meta.icon)}</span>
      <div class="outcome-main">
        <div class="outcome-title">
          ${esc(outcome.unitId || outcome.component || '未命名单元')}
          <span class="pill ${meta.pill}">${meta.label}</span>
          ${kb}
        </div>
        <div class="outcome-meta">
          <span>来源 ${esc(SOURCE_LABEL[outcome.executedSource || outcome.planSource] || outcome.executedSource || outcome.planSource || '—')}</span>
          ${outcome.durationMs ? `<span>${fmtDuration(outcome.durationMs)}</span>` : ''}
          ${(outcome.targets || []).length ? `<span>目标 ${(outcome.targets || []).length} 项</span>` : ''}
        </div>
        ${outcome.failureNote ? `<div class="outcome-note">${esc(outcome.failureNote)}</div>` : ''}
        ${attempts ? `<div class="attempts">${attempts}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  const modeNote = parallel.mode === 'apply'
    ? '本次为真实执行模式，已通过确认门禁。'
    : '本次为 dry-run：只做前置检查与计划，没有接触机器人。';

  return `<section class="card">
    <div class="card-head">
      <div class="card-icon orange">${icon('zap')}</div>
      <div class="card-head-text">
        <div class="card-title">修复执行</div>
        <div class="card-sub">${esc(modeNote)} · 并发上限 ${parallel.concurrency ?? 1} · 耗时 ${fmtDuration(parallel.durationMs || 0)}</div>
      </div>
      <div class="card-tools">${pills || '<span class="pill pill-muted">无执行单元</span>'}</div>
    </div>
    <div class="card-body">
      ${rows ? `<div class="outcome-list">${rows}</div>` : '<div class="faint small">没有进入执行队列的单元。</div>'}
      ${result.demo ? `<div class="callout callout-info" style="margin-top:10px">${icon('sparkles')}<div>演示结果，不包含真实动作。</div></div>` : ''}
    </div>
  </section>`;
}

/* ----------------------------- verify ---------------------------------- */

export function verifyCard(result) {
  const verify = result.verify;
  if (!verify) return '';
  const ok = verify.verified === true;
  const changes = verify.changes || [];
  const rows = changes.map((change) => `<tr>
    <td class="mono strong">${esc(change.id)}</td>
    <td>${severityPill(change.before)}</td>
    <td>${severityPill(change.after)}</td>
  </tr>`).join('');
  return `<section class="card">
    <div class="card-head">
      <div class="card-icon ${ok ? 'accent' : 'red'}">${icon(ok ? 'shield-check' : 'alert-triangle')}</div>
      <div class="card-head-text">
        <div class="card-title">修复后复检</div>
        <div class="card-sub">${ok ? '目标检查项全部通过' : '目标检查项仍未全部通过'} · 前后对比</div>
      </div>
      <div class="card-tools"><span class="pill ${ok ? 'pill-ok' : 'pill-fail'}">${ok ? 'PASS' : 'FAIL'}</span></div>
    </div>
    ${rows ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>检查项</th><th>修复前</th><th>修复后</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
    ${!ok ? `<div class="card-caption">复检未通过时，本次修复不会被记为“有效经验”。</div>` : ''}
  </section>`;
}

/* ----------------------------- safety ---------------------------------- */

export function safetyCard(result, run) {
  const safety = (run && run.patch && run.patch.safety) || result.safety || null;
  if (!safety) return '';
  const rules = safety.rules || {};
  const actions = safety.actions || [];
  const violations = safety.violations || [];
  const motionActions = safety.motionActions || [];
  const approved = safety.approved === true;
  const actionRows = actions.slice(0, 8).map((item) => {
    const kind = item.forbidden ? ['禁止', 'pill-fail'] : item.motion ? ['运动', 'pill-orange'] : item.allowed ? ['允许', 'pill-ok'] : ['未授权', 'pill-warn'];
    return `<div class="mini-row"><span class="name mono">${esc(item.action)}</span><span class="pill ${kind[1]}">${kind[0]}</span></div>`;
  }).join('');
  const shortRulesPath = String(rules.path || 'ATTENTION/ATTENTION.md')
    .split(/[\\/]/)
    .slice(-2)
    .join('/');
  const body = `
    <div class="kv">
      <div class="kv-row"><span class="kv-key">规则文件</span><span class="kv-value mono" title="${esc(rules.path || '')}">${esc(shortRulesPath)}</span></div>
      <div class="kv-row"><span class="kv-key">SHA-256</span><span class="kv-value mono">${esc(String(rules.sha256 || '').slice(0, 24))}${rules.sha256 ? '…' : ''}</span></div>
      <div class="kv-row"><span class="kv-key">读取时间</span><span class="kv-value">${esc(rules.loadedAt ? fmtDateTime(rules.loadedAt) : '—')}</span></div>
      <div class="kv-row"><span class="kv-key">执行模式</span><span class="kv-value">${safety.execute === true ? '真实执行' : '计划 / dry-run'}</span></div>
    </div>
    ${motionActions.length ? `<div class="callout callout-warn" style="margin-top:10px">${icon('alert-triangle')}<div><strong>包含 ${motionActions.length} 个运动动作。</strong> 必须逐次批准并给出立即停止方式。</div></div>` : ''}
    ${actionRows ? `<div class="result-section"><div class="result-title">${icon('lock')}动作分类</div><div class="mini-list">${actionRows}</div></div>` : ''}
    ${violations.length ? `<div class="callout callout-danger" style="margin-top:10px">${icon('x-circle')}<div><strong>违规 ${violations.length} 项：</strong> ${esc(violations.map((item) => `${item.action}：${item.reason}`).join('；'))}</div></div>` : ''}
  `;
  return card({
    iconName: 'shield',
    tone: approved ? 'accent' : 'red',
    title: '安全审查',
    sub: '每次运行前由代码重新读取 ATTENTION',
    tools: `<span class="pill ${approved ? 'pill-ok' : 'pill-fail'}">${approved ? 'APPROVED' : 'BLOCKED'}</span>`,
    body
  });
}

/* ----------------------------- kb write -------------------------------- */

export function kbWriteCard(result) {
  const write = result.kbWrite;
  if (!write) return '';
  const skipped = write.skipped === true;
  const body = skipped
    ? `<div class="callout callout-info">${icon('info')}<div>${esc(write.reason || '本次没有写入知识库。')}</div></div>`
    : `<div class="kv">
        <div class="kv-row"><span class="kv-key">新增事件</span><span class="kv-value mono">${write.eventsWritten ?? 0}</span></div>
        <div class="kv-row"><span class="kv-key">新案例</span><span class="kv-value mono">${write.casesWritten ?? 0}</span></div>
        <div class="kv-row"><span class="kv-key">更新案例</span><span class="kv-value mono">${write.casesUpdated ?? 0}</span></div>
      </div>`;
  return card({
    iconName: 'book',
    tone: 'violet',
    title: '知识库经验',
    sub: skipped ? '本次未写入' : '成功/失败经验已记录（写入前自动 IP 脱敏）',
    tools: `<button class="btn btn-ghost btn-sm" data-action="navigate" data-page="kb">${icon('arrow-right')}查看</button>`,
    body
  });
}

/* ----------------------------- report ---------------------------------- */

export function reportCard(result) {
  const pathValue = result.reportPath;
  if (!pathValue) return '';
  return card({
    iconName: 'file-text',
    tone: 'blue',
    title: '诊断报告',
    sub: 'Markdown 已写入本地报告目录',
    body: `<div class="artifact-list">${artifactRow({ pathValue, label: `${fileNameOf(pathValue)}`, iconName: 'file-text' })}</div>`,
    foot: `${reportButton(pathValue)}${copyButton(pathValue)}<span class="spacer"></span><span class="faint small mono">${esc(pathValue)}</span>`
  });
}

/* -------------------------- calibration -------------------------------- */

function offsetDiff(current, next) {
  return `<div class="offset-diff">
    <div class="offset-value">
      <div class="label">当前 offset</div>
      <div class="num">${fmtNumber(current, 2)}<small>°</small></div>
    </div>
    <div class="offset-arrow">${icon('arrow-right')}</div>
    <div class="offset-value new">
      <div class="label">候选 offset</div>
      <div class="num">${fmtNumber(next, 2)}<small>°</small></div>
    </div>
  </div>`;
}

export function calibrationCards(result) {
  const cal = result.calibration || {};
  const plan = cal.plan;
  const measurement = cal.measurement;
  const offset = cal.offset;
  const verify = cal.verify;
  if (!plan && !measurement && !offset && !verify) return '';
  const pieces = [];

  if (plan || measurement) {
    const joint = (plan && plan.jointId) || (measurement && measurement.jointId) || '—';
    const delta = plan ? plan.delta : measurement ? measurement.delta : null;
    const warnings = (plan && plan.warnings) || [];
    const planBlocked = plan && plan.status === 'blocked';
    pieces.push(card({
      iconName: 'sliders',
      tone: planBlocked ? 'red' : 'orange',
      title: `零位标定 · ID${esc(joint)}`,
      sub: `${(plan && plan.layer) || (measurement && measurement.layer) || 'pose'} 层 · 人工在环 · ${(measurement && measurement.source) === 'phone' ? '手机测量' : '人工测量'}`,
      tools: planBlocked ? '<span class="pill pill-fail">BLOCKED</span>' : '<span class="pill pill-orange">OFFSET ONLY</span>',
      body: `<div class="kv">
        <div class="kv-row"><span class="kv-key">期望角度</span><span class="kv-value mono">${fmtNumber(plan ? plan.expectedAngle : measurement && measurement.expectedAngle, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">实测角度</span><span class="kv-value mono">${fmtNumber(plan ? plan.actualAngle : measurement && measurement.actualAngle, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">偏差 delta</span><span class="kv-value mono">${delta == null ? '—' : `${fmtNumber(delta, 2)}°`}</span></div>
        <div class="kv-row"><span class="kv-key">offset 文件</span><span class="kv-value mono">${esc((plan && plan.layerPath) || '—')}</span></div>
        <div class="kv-row"><span class="kv-key">修正方向 sign</span><span class="kv-value mono">${esc(plan ? plan.sign : '—')}</span></div>
      </div>
      ${warnings.map((warning) => `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(warning)}</div></div>`).join('')}
      ${planBlocked ? `<div class="callout callout-danger" style="margin-top:8px">${icon('x-circle')}<div><strong>偏差过大，流程已阻止。</strong> 优先检查舵机臂齿位、连杆和装配，不要只靠软件 offset 补偿。</div></div>` : ''}`
    }));
  }

  if (offset) {
    const artifacts = [
      artifactRow({ pathValue: offset.backupPath, label: '原始 offset 备份', iconName: 'file-text' }),
      artifactRow({ pathValue: offset.patchPath, label: '候选 offset 补丁', iconName: 'file-text' }),
      artifactRow({ pathValue: offset.applyScriptPath, label: '人工 apply 脚本（agent 不执行）', iconName: 'terminal' })
    ].filter(Boolean).join('');
    pieces.push(card({
      iconName: 'zap',
      tone: 'amber',
      title: '候选 offset 已生成',
      sub: `${offset.layer || 'pose'} 层 · ID${esc(offset.jointId)} · 只生成补丁，不写机器人`,
      tools: '<span class="pill pill-orange">HUMAN APPLY</span>',
      body: `${offsetDiff(offset.currentOffset, offset.candidateOffset)}
        <div class="manual-steps" style="margin-top:14px">
          <div class="manual-step"><span>由你审阅 <code>${esc(fileNameOf(offset.applyScriptPath))}</code>，在机器人上手动运行。</span></div>
          <div class="manual-step"><span>手动重启 BodyHub（或在厂家流程下重新加载 offset）。agent 不会重启。</span></div>
          <div class="manual-step"><span>把关节放回同一参考姿态，再运行 offset 复检并人工目视确认。</span></div>
        </div>
        <div class="result-section"><div class="result-title">${icon('file-text')}生成的文件</div><div class="artifact-list">${artifacts}</div></div>`,
      foot: `${verify ? '' : `<button class="btn btn-secondary btn-sm" data-action="goto-calibration-verify" data-joint="${esc(offset.jointId)}" data-offset="${esc(offset.candidateOffset)}">${icon('refresh')}复检 offset</button>`}<span class="spacer"></span>${offset.reportPath ? reportButton(offset.reportPath) : ''}<span class="faint small">apply 必须由人工完成</span>`
    }));
  }

  if (verify) {
    const ok = verify.matches === true;
    pieces.push(card({
      iconName: ok ? 'shield-check' : 'alert-triangle',
      tone: ok ? 'accent' : 'red',
      title: 'offset 复检',
      sub: `只读比对 ${verify.layer || 'pose'} 层 · ID${esc(verify.jointId)}`,
      tools: `<span class="pill ${ok ? 'pill-ok' : 'pill-fail'}">${ok ? 'MATCH' : 'CHECK'}</span>`,
      body: `<div class="kv">
        <div class="kv-row"><span class="kv-key">当前 offset</span><span class="kv-value mono">${fmtNumber(verify.currentOffset, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">期望 offset</span><span class="kv-value mono">${fmtNumber(verify.expectedOffset, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">容差</span><span class="kv-value mono">${fmtNumber(verify.tolerance, 2)}°</span></div>
      </div>
      <div class="callout callout-info" style="margin-top:10px">${icon('eye')}<div>offset 数值匹配不等于机械零点正确：仍需人工在参考姿态复测实际角度。</div></div>`
    }));
  }

  if (cal.reportPath || cal.reportMarkdown) {
    pieces.push(card({
      iconName: 'file-text',
      tone: 'blue',
      title: '标定记录',
      sub: cal.reportPath ? esc(cal.reportPath) : '本次标定记录',
      body: cal.reportMarkdown
        ? `<details><summary class="small muted" style="cursor:pointer">展开 Markdown 记录</summary><div class="markdown" style="margin-top:10px">${markdown(cal.reportMarkdown)}</div></details>`
        : '',
      foot: `${cal.reportPath ? reportButton(cal.reportPath) : ''}${cal.reportPath ? copyButton(cal.reportPath) : ''}<span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="navigate" data-page="calibration">${icon('sliders')}打开标定页</button>`
    }));
  }

  return pieces.join('');
}

/* -------------------------- visual diagnosis --------------------------- */

function confidenceLabel(value) {
  return { high: '高', medium: '中', low: '低' }[value] || value || '—';
}

export function visualCards(result) {
  const general = result.general || {};
  const symptom = general.symptom;
  const evidence = general.visualEvidence;
  const diagnosis = general.generalDiagnosis;
  if (!symptom && !evidence && !diagnosis) return '';
  const pieces = [];

  if (symptom && symptom.redFlags) {
    pieces.push(`<div class="callout callout-danger">${icon('alert-triangle')}<div><strong>检测到高风险描述（冒烟/焦味/过热/跌落）。</strong> 请先停止机器人并人工断电检查，不要继续运行或执行动作。</div></div>`);
  }

  if (symptom) {
    const tags = (symptom.tags || []).map((tag) => `<span class="pill pill-violet">${esc(tag)}</span>`).join('');
    const questions = (symptom.questions || []).map((q) => `<div class="todo">${icon('help-circle')}<span>${esc(q)}</span></div>`).join('');
    pieces.push(card({
      iconName: 'message',
      tone: 'blue',
      title: '症状理解',
      sub: '自然语言只是证据，不是物理真值',
      tools: `<span class="pill ${symptom.severity === 'critical' ? 'pill-fail' : symptom.severity === 'medium' ? 'pill-warn' : 'pill-muted'}">${esc(symptom.severity || 'low')}</span>`,
      body: `<div class="assistant-text" style="margin-bottom:10px">${esc(symptom.description || '（未填写描述）')}</div>
        ${tags ? `<div class="evidence-tags">${tags}</div>` : ''}
        ${questions ? `<div class="result-section"><div class="result-title">${icon('help-circle')}建议补充</div><div class="todo-list">${questions}</div></div>` : ''}`
    }));
  }

  if (evidence) {
    const images = (evidence.images || []).slice(0, 4).map((item) => {
      const src = api.imageUrl(item.path);
      return `<a class="thumb" href="${esc(src)}" target="_blank" rel="noopener" title="${esc(item.label || fileNameOf(item.path))}"><img src="${esc(src)}" alt="${esc(item.label || '现场图片')}" loading="lazy"></a>`;
    }).join('');
    const obs = evidence.visionObservations || {};
    const facts = (obs.visibleFacts || []).map((item) => `<div class="todo">${icon('eye')}<span>${esc(item)}</span></div>`).join('');
    const uncertain = (obs.uncertainties || []).map((item) => `<div class="todo">${icon('help-circle')}<span>${esc(item)}</span></div>`).join('');
    const missing = (evidence.missing || []).map((item) => `<div class="todo">${icon('alert-triangle')}<span>${esc(item)}</span></div>`).join('');
    const kvFields = [
      ['scene', '场景'], ['robotPose', '机器人姿态'], ['affectedPart', '受影响部位'],
      ['cables', '线缆'], ['connectors', '接头'], ['leds', '指示灯'],
      ['screenText', '屏幕文字'], ['damage', '损伤']
    ].filter(([key]) => obs[key]).map(([key, label]) => `<div class="kv-row"><span class="kv-key">${label}</span><span class="kv-value">${esc(obs[key])}</span></div>`).join('');
    pieces.push(card({
      iconName: 'camera',
      tone: 'blue',
      title: '视觉证据',
      sub: `${(evidence.images || []).length} 张图片 · ${evidence.hasObservations ? '已填写结构化观察' : '尚未填写观察'}`,
      tools: `<span class="pill ${evidence.ready ? 'pill-ok' : 'pill-warn'}">${evidence.ready ? 'READY' : 'INCOMPLETE'}</span>`,
      body: `${images ? `<div class="thumb-grid" style="margin-bottom:12px">${images}</div>` : ''}
        ${kvFields ? `<div class="kv">${kvFields}</div>` : ''}
        ${facts ? `<div class="result-section"><div class="result-title">${icon('eye')}画面中可见</div><div class="todo-list">${facts}</div></div>` : ''}
        ${uncertain ? `<div class="result-section"><div class="result-title">${icon('help-circle')}无法确认</div><div class="todo-list">${uncertain}</div></div>` : ''}
        ${missing ? `<div class="callout callout-warn" style="margin-top:10px">${icon('alert-triangle')}<div>${missing}</div></div>` : ''}`
    }));
  }

  if (diagnosis) {
    const hypotheses = (diagnosis.hypotheses || []).map((item) => {
      const evidenceTags = (item.evidence || []).map((value) => `<span class="evidence-tag">${esc(String(value))}</span>`).join('');
      const next = (item.nextChecks || []).map((value) => `<div class="todo">${icon('arrow-right')}<span>${esc(value)}</span></div>`).join('');
      const manual = (item.manualActions || []).map((value) => `<div class="todo">${icon('lock')}<span>${esc(value)}</span></div>`).join('');
      const safe = (item.safeActions || []).map((value) => `<span class="pill pill-orange">${esc(value.action || value)}</span>`).join('');
      return `<div class="hypothesis">
        <div class="hypothesis-head">
          <span class="hypothesis-title">${esc(item.id || item.category || 'candidate')}</span>
          <span class="confidence ${esc(item.confidence || 'low')}">置信度 ${confidenceLabel(item.confidence)}</span>
        </div>
        <div class="hypothesis-text">${esc(item.cause || item.statement || '')}</div>
        ${evidenceTags ? `<div class="evidence-tags">${evidenceTags}</div>` : ''}
        ${next ? `<div class="result-section"><div class="result-title">${icon('search')}下一步检查</div><div class="todo-list">${next}</div></div>` : ''}
        ${manual ? `<div class="result-section"><div class="result-title">${icon('lock')}人工动作</div><div class="todo-list">${manual}</div></div>` : ''}
        ${safe ? `<div class="evidence-tags" style="margin-top:8px"><span class="small faint">白名单动作：</span>${safe}</div>` : ''}
      </div>`;
    }).join('');
    const recommended = diagnosis.recommendedWorkflow
      ? `<div class="callout callout-info" style="margin-top:10px">${icon('arrow-right')}<div><strong>推荐下一步：</strong> ${esc(diagnosis.recommendedWorkflow)}</div></div>`
      : '';
    pieces.push(card({
      iconName: 'sparkles',
      tone: 'violet',
      title: '候选原因',
      sub: `描述 + 视觉 + 软件证据交叉校验 · ${(diagnosis.hypotheses || []).length} 个候选`,
      body: `<div class="hyp-list">${hypotheses || '<div class="faint small">没有可用候选原因。</div>'}</div>${recommended}`,
      caption: '不能仅凭图片断言电机/编码器损坏；视觉诊断只读，白名单动作仍需用户确认。'
    }));
  }

  if (general.reportPath) {
    pieces.push(reportCard({ reportPath: general.reportPath }));
  }

  return pieces.join('');
}

/* -------------------------- joint identify ----------------------------- */

const JOINT_STATUS = {
  baseline_saved: { title: '基线已保存', tone: 'ok', text: '22 个关节的软件缓存角已记录。现在请手动大幅转动一个关节，其他关节保持不动。' },
  identified: { title: '已识别关节', tone: 'ok', text: '按变化量最大的关节作为候选。请确认后，把它手动放到正确零点。' },
  ambiguous: { title: '无法唯一识别', tone: 'warn', text: '多个关节同时变化。请只转动一个关节，或重新做 baseline。' },
  no_clear_motion: { title: '没有明显变化', tone: 'warn', text: '最大变化小于 1.5°。确认关节已解锁/可自由转动，并再大幅转动一次。' },
  need_baseline: { title: '需要先做 baseline', tone: 'warn', text: '还没有基线数据，先读取一次 22 个关节。' },
  zero_captured: { title: '零点角度已读取', tone: 'ok', text: '可以把 zeroAngle 作为实际角度，生成候选 offset。' },
  blocked: { title: '控制读被阻止', tone: 'fail', text: '缺少用户批准或安全前置条件不满足。' },
  release_failed: { title: '状态机未释放', tone: 'fail', text: '立即停止，人工确认 BodyHub 状态后再决定是否继续。' },
  refresh_failed: { title: '刷新读取失败', tone: 'fail', text: '本次控制读失败，不要继续标定。' }
};

export function jointCards(result) {
  const data = result.jointIdentify;
  if (!data) return '';
  const status = data.status || 'unknown';
  const meta = JOINT_STATUS[status] || { title: status, tone: 'warn', text: data.message || '' };
  const candidates = data.candidates || [];
  const values = data.values || [];
  const maxDelta = Math.max(...candidates.map((item) => Math.abs(Number(item.delta) || 0)), 1);

  const candidateRows = candidates.length
    ? `<div class="delta-list">${candidates.map((item, index) => `
        <div class="delta-row">
          <span class="delta-id mono">ID${esc(item.jointId)}</span>
          <span class="delta-bar"><span style="width:${Math.max(2, (Math.abs(item.delta) / maxDelta) * 100)}%"></span></span>
          <span class="delta-val mono">${Number(item.delta) > 0 ? '+' : ''}${fmtNumber(item.delta, 2)}°</span>
          ${index === 0 ? '<span class="pill pill-accent">TOP</span>' : ''}
        </div>`).join('')}</div>`
    : '';

  const valueGrid = values.length
    ? `<div class="joint-values">${values.map((value, index) => `<div class="joint-value"><span class="id">${index + 1}</span><span class="deg">${fmtNumber(value, 1)}°</span></div>`).join('')}</div>`
    : '';

  const zeroBlock = status === 'zero_captured'
    ? `<div class="offset-diff" style="margin-top:12px">
        <div class="offset-value"><div class="label">软件角度 zeroAngle</div><div class="num">${fmtNumber(data.zeroAngle, 2)}<small>°</small></div></div>
        <div class="offset-arrow">${icon('arrow-right')}</div>
        <div class="offset-value new"><div class="label">建议修正量（sign=-1）</div><div class="num">${fmtNumber(-Number(data.zeroAngle), 2)}<small>°</small></div></div>
      </div>`
    : '';

  const buttons = [];
  if (status === 'baseline_saved') {
    buttons.push(`<button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="diff">${icon('refresh')}读取并识别关节</button>`);
  } else if (status === 'identified') {
    buttons.push(`<button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="zero" data-joint="${esc(data.jointId)}">${icon('circle-dot')}读取 ID${esc(data.jointId)} 零点</button>`);
  } else if (status === 'zero_captured') {
    buttons.push(`<button class="btn btn-amber btn-sm" data-action="identify-to-calibration" data-joint="${esc(data.jointId)}" data-angle="${esc(data.zeroAngle)}">${icon('sliders')}用此角度生成 offset</button>`);
  } else if (['ambiguous', 'no_clear_motion', 'need_baseline', 'refresh_failed'].includes(status)) {
    buttons.push(`<button class="btn btn-secondary btn-sm" data-action="identify-run" data-phase="baseline">${icon('refresh')}重新 baseline</button>`);
    buttons.push(`<button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="diff">${icon('activity')}再识别一次</button>`);
  }

  return `<section class="card">
    <div class="card-head">
      <div class="card-icon ${meta.tone === 'fail' ? 'red' : meta.tone === 'warn' ? 'orange' : 'accent'}">${icon(meta.tone === 'fail' ? 'x-circle' : meta.tone === 'warn' ? 'alert-triangle' : 'cpu')}</div>
      <div class="card-head-text">
        <div class="card-title">关节 ID 识别 · ${esc(meta.title)}</div>
        <div class="card-sub">控制读：StateJump setStatus → reset · 不运动、不改扭矩</div>
      </div>
      <div class="card-tools"><span class="pill ${meta.tone === 'fail' ? 'pill-fail' : meta.tone === 'warn' ? 'pill-warn' : 'pill-ok'}">${esc(status)}</span></div>
    </div>
    <div class="card-body">
      <div class="callout ${meta.tone === 'fail' ? 'callout-danger' : meta.tone === 'warn' ? 'callout-warn' : 'callout-info'}">${icon(meta.tone === 'fail' ? 'x-circle' : 'info')}<div>${esc(data.message || meta.text)}</div></div>
      ${candidateRows ? `<div class="result-section"><div class="result-title">${icon('activity')}变化量前 5 名</div>${candidateRows}</div>` : ''}
      ${zeroBlock}
      ${valueGrid ? `<details class="result-section"><summary class="small muted" style="cursor:pointer">查看本次读到的 ${values.length} 个关节角</summary>${valueGrid}</details>` : ''}
      ${buttons.length ? `<div class="plan-action-row" style="margin-top:12px">${buttons.join('')}</div>` : ''}
    </div>
    <div class="card-caption">控制读会短暂占用 BodyHub 状态机并立即 reset；每次读取都需要在弹窗中逐次批准。失败时不要继续标定。</div>
  </section>`;
}

/* ----------------------------- dispatcher ------------------------------ */

export function renderResultCards(result, run, session) {
  if (!result) return '';
  const pieces = [];
  const isVisual = Boolean(result.general);
  if (result.demo) {
    pieces.push(`<div class="callout callout-warn">${icon('sparkles')}<div><strong>演示运行。</strong> 证据是合成的，规则与知识库是真实的；没有连接机器人，也不会写报告或知识库。</div></div>`);
  }
  if (result.summary) pieces.push(verdictCard(result, run));
  if (result.checks && result.checks.length) pieces.push(checksCard(result, run));
  if (result.findings || result.hypotheses || result.needsUserInput) pieces.push(diagnosisCard(result, run));
  if (result.plans || result.planSummary) pieces.push(planCard(result, run, session));
  if (result.repairParallel || result.repair) pieces.push(repairCard(result, run));
  if (result.verify) pieces.push(verifyCard(result));
  if (!isVisual && result.safety) pieces.push(safetyCard(result, run));
  if (result.kbWrite) pieces.push(kbWriteCard(result));
  if (result.calibration) pieces.push(calibrationCards(result));
  if (result.general) pieces.push(visualCards(result));
  if (result.jointIdentify) pieces.push(jointCards(result));
  if (isVisual && result.safety) pieces.push(safetyCard(result, run));
  if (result.reportPath) pieces.push(reportCard(result));
  return pieces.filter(Boolean).join('');
}
