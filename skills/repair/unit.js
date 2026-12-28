'use strict';

const repair = require('../repair.js');
const safety = require('../safety.js');

const ABORT_PREFIX = 'aborted';

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function defaultExecuteAction(ctx, action, options) {
  return repair.run(ctx, {
    action,
    confirm: options && options.confirm === true
  });
}

/* ------------------------------------------------------------------ *
 * 单元执行
 * ------------------------------------------------------------------ */

function outcomeBase(plan) {
  const unit = plan.unit || {};
  return {
    unitId: plan.unitId,
    component: plan.component,
    title: plan.title,
    severity: plan.severity,
    planSource: plan.source,
    caseId: plan.caseId || null,
    targets: (plan.targets || []).slice(),
    unitChecks: (unit.checks || []).slice(),
    unitPredicates: (unit.predicates || []).slice(),
    unitKeywords: (unit.keywords || []).slice(),
    unitPreconditions: unit.preconditions || null,
    verification: unit.verification || null,
    attempts: [],
    usedPlaybook: [],
    kbPlaybookStatus: null,
    executedSource: null
  };
}

function planForManual(plan) {
  return {
    ...outcomeBase(plan),
    status: plan.status === 'manual' ? 'manual_required' : 'blocked',
    reason: plan.reason || plan.advice || '',
    durationMs: 0,
    dry_run: false
  };
}

/**
 * 执行一个修复单元。
 *
 * 返回 status: success | failed | blocked | dry_run | manual_required
 */
async function executeUnit(ctx, plan, {
  confirm = false,
  executeAction = defaultExecuteAction,
  sleep = defaultSleep,
  motionApproved = false,
  stopPlan = ''
} = {}) {
  const startedAt = Date.now();
  const outcome = outcomeBase(plan);
  outcome.safety = null;

  if (!plan || plan.status === 'manual' || plan.status === 'blocked') {
    return planForManual(plan || {});
  }

  const unit = plan.unit || {};
  const playbook = Array.isArray(plan.playbook) ? plan.playbook : [];
  const fallbackPlaybook = Array.isArray(unit.generatedPlaybook) && unit.generatedPlaybook.length
    ? unit.generatedPlaybook
    : [];

  // 每次执行前重新读取 ATTENTION，并审查知识库/自行尝试的全部动作。
  const gate = safety.reviewActions(
    [...playbook, ...fallbackPlaybook].map((step) => step && step.action),
    {
      ctx,
      execute: confirm,
      motionApproved: motionApproved === true || ctx.motionApproved === true,
      stopPlan: stopPlan || ctx.stopPlan || ''
    }
  );
  if (!gate.approved) {
    const reason = gate.violations.map((item) => `${item.action}: ${item.reason}`).join('；');
    return {
      ...outcome,
      status: 'blocked',
      failureNote: `安全审查未通过：${reason}`,
      safety: gate,
      durationMs: Date.now() - startedAt
    };
  }
  if (gate.motionActions.length) {
    ctx.log('[repair][safety-motion] ' + gate.stopInstructions);
  }
  outcome.safety = gate;

  /**
   * 顺序执行剧本（阶梯语义）：
   *   - 每一步按自身 retries 重试（重试间隔 retryDelayMs，默认 3s）；
   *   - 任一步成功（success / noop_already_running）即整体成功，不再执行后续步骤；
   *   - 某一步重试耗尽仍失败，则继续执行下一步（下一步是更保守的阶梯）；
   *   - aborted_* 或非预期状态立即中止整个剧本，不再尝试后续步骤。
   */
  async function runPlaybook(steps, phase) {
    let last = { ok: false, action: null, status: 'no_attempt', stepIndex: -1 };
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex];
      const retries = confirm ? Math.max(0, Number(step.retries || 0)) : 0;
      const tries = 1 + retries;
      for (let attempt = 1; attempt <= tries; attempt += 1) {
        const actionOut = await executeAction(ctx, step.action, { confirm, plan, step });
        const status = actionOut && actionOut.status;
        outcome.attempts.push({
          phase,
          stepIndex,
          action: step.action,
          attempt,
          status: status || 'unknown',
          dry_run: Boolean(actionOut && actionOut.dry_run),
          before: actionOut && actionOut.before,
          after: actionOut && actionOut.after,
          exit_code: actionOut && actionOut.exit_code,
          logTail: actionOut && actionOut.log_tail ? String(actionOut.log_tail).slice(-1200) : ''
        });
        if (status === 'success' || status === 'noop_already_running') {
          return { ok: true, action: step.action, status, stepIndex };
        }
        if (status === 'failed' || status === 'skipped' || !status) {
          last = { ok: false, action: step.action, status: status || 'unknown', stepIndex };
          if (attempt < tries) {
            await sleep(step.retryDelayMs || 3000);
            continue;
          }
          break; // 本步骤重试耗尽 → 进入下一步
        }
        // aborted_* 或未知状态：立即停止，不再尝试后续步骤
        return {
          ok: false,
          action: step.action,
          status,
          stepIndex,
          aborted: String(status).startsWith(ABORT_PREFIX)
        };
      }
    }
    return last;
  }

  // dry-run：只做一次前置检查（repair 脚本在 APPLY=0 时不会写机器人）
  if (!confirm) {
    const first = playbook[0];
    if (!first) {
      return {
        ...outcome,
        status: 'failed',
        failureNote: '计划没有可执行步骤',
        durationMs: Date.now() - startedAt
      };
    }
    const actionOut = await executeAction(ctx, first.action, { confirm: false, plan, step: first });
    outcome.attempts.push({
      phase: 'dry-run',
      action: first.action,
      attempt: 1,
      status: (actionOut && actionOut.status) || 'unknown',
      dry_run: true,
      before: actionOut && actionOut.before,
      after: actionOut && actionOut.after,
      exit_code: actionOut && actionOut.exit_code
    });
    return {
      ...outcome,
      status: 'dry_run',
      dry_run: true,
      durationMs: Date.now() - startedAt,
      plannedPlaybook: playbook
    };
  }

  if (plan.source === 'kb') {
    const kbRun = await runPlaybook(playbook, 'kb');
    outcome.kbPlaybookStatus = kbRun.ok ? 'success' : 'failed';
    if (kbRun.ok) {
      outcome.status = 'success';
      outcome.executedSource = 'kb';
      outcome.usedPlaybook = playbook;
      outcome.durationMs = Date.now() - startedAt;
      outcome.verification = { ...(unit.verification || {}), reported: true };
      return outcome;
    }
    if (kbRun.aborted) {
      outcome.status = 'blocked';
      outcome.executedSource = 'kb';
      outcome.failureNote = `执行中被安全条件中止：${kbRun.status}`;
      outcome.durationMs = Date.now() - startedAt;
      return outcome;
    }
    // 知识库剧本失败 → 自行尝试
    if (fallbackPlaybook.length) {
      const fallback = await runPlaybook(fallbackPlaybook, 'generated');
      outcome.executedSource = 'kb+fallback';
      outcome.usedPlaybook = fallbackPlaybook;
      outcome.status = fallback.ok ? 'success' : 'failed';
      outcome.failureNote = fallback.ok
        ? `知识库剧本失败（${kbRun.status}），自行尝试成功`
        : `知识库剧本失败（${kbRun.status}），自行尝试仍失败（${fallback.status}）`;
      outcome.durationMs = Date.now() - startedAt;
      outcome.verification = { ...(unit.verification || {}), reported: fallback.ok };
      return outcome;
    }
    outcome.status = 'failed';
    outcome.executedSource = 'kb';
    outcome.usedPlaybook = playbook;
    outcome.failureNote = `知识库剧本失败（${kbRun.status}），且该组件无自行尝试阶梯`;
    outcome.durationMs = Date.now() - startedAt;
    return outcome;
  }

  // source = generated：直接自行尝试
  const run = await runPlaybook(playbook, 'generated');
  outcome.executedSource = 'generated';
  outcome.usedPlaybook = playbook;
  outcome.status = run.ok ? 'success' : run.aborted ? 'blocked' : 'failed';
  outcome.durationMs = Date.now() - startedAt;
  outcome.verification = { ...(unit.verification || {}), reported: run.ok };
  if (!run.ok) outcome.failureNote = `自行尝试失败：${run.status}`;
  return outcome;
}

module.exports = { defaultExecuteAction, defaultSleep, planForManual, executeUnit, outcomeBase };
