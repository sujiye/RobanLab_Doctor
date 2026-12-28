import { icon } from '../../icons.js';
import { esc, fmtDuration, fmtNumber, PLAN_STATUS, SOURCE_LABEL, severityPill, outcomeMeta } from '../../util.js';
import { card } from './common.js';

function planCard(result, run, session) {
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

function repairCard(result, run) {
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

function verifyCard(result) {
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

export { planCard, repairCard, verifyCard };
