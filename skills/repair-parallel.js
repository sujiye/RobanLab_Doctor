'use strict';

const { defaultExecuteAction, defaultSleep, planForManual, executeUnit, outcomeBase } = require('./repair/unit.js');
const { createSemaphore, createLockTable } = require('./repair/locks.js');

/**
 * repair-parallel —— 并行执行修复计划。
 *
 *   - 每个故障单元一个执行任务，默认并发 3（ROBAN_REPAIR_CONCURRENCY 可调）；
 *   - 每个单元声明资源锁（locks），相同资源的单元自动串行，避免抢同一条链路；
 *   - 知识库优先：source=kb 时执行知识库剧本；剧本失败后用组件安全阶梯「自行尝试」；
 *   - 默认 dry-run：只做前置检查并返回计划，不写机器人、不写知识库。
 *
 * 安全边界：这里的 action 全部来自 repair 白名单；本模块不拼任意 shell。
 */


const id = 'repair-parallel';
const title = '并行修复（知识库优先，失败后自行尝试）';
const description = '按故障单元并行执行；资源锁串行化同一链路；默认 dry-run';
const inputs = {
  plans: 'repair-plan 输出的 plans',
  confirm: 'boolean，true 才真正执行；默认 false（dry-run）',
  concurrency: 'number，默认 3'
};


/* ------------------------------------------------------------------ *
 * 并行编排
 * ------------------------------------------------------------------ */

function summarize(outcomes, mode) {
  const summary = {
    total: outcomes.length,
    success: 0,
    failed: 0,
    blocked: 0,
    manual_required: 0,
    dry_run: 0
  };
  for (const outcome of outcomes) {
    if (summary[outcome.status] !== undefined) summary[outcome.status] += 1;
  }
  summary.mode = mode;
  return summary;
}

async function executePlans(ctx, plans = [], opts = {}) {
  const confirm = opts.confirm === true;
  const defaultConcurrency = Number(process.env.ROBAN_REPAIR_CONCURRENCY || 3);
  const concurrency = Math.max(1, Number(opts.concurrency || defaultConcurrency) || 3);
  const executeAction = opts.executeAction || defaultExecuteAction;
  const sleep = opts.sleep || defaultSleep;
  const motionApproved = opts.motionApproved === true;
  const stopPlan = opts.stopPlan || '';

  const semaphore = createSemaphore(concurrency);
  const lockTable = createLockTable();
  const outcomes = new Array(plans.length);
  const startedAt = Date.now();
  let active = 0;
  let maxConcurrency = 0;

  await Promise.all(
    plans.map(async (plan, index) => {
      if (!plan) {
        outcomes[index] = {
          unitId: 'unknown',
          status: 'blocked',
          reason: '计划为空',
          attempts: [],
          durationMs: 0
        };
        return;
      }
      if (plan.status === 'manual' || plan.status === 'blocked') {
        outcomes[index] = planForManual(plan);
        return;
      }
      await semaphore.acquire();
      active += 1;
      if (active > maxConcurrency) maxConcurrency = active;
      try {
        outcomes[index] = await lockTable.runWithLocks(plan.locks, () =>
          executeUnit(ctx, plan, { confirm, executeAction, sleep, motionApproved, stopPlan })
        );
      } catch (err) {
        outcomes[index] = {
          ...outcomeBase(plan),
          status: 'failed',
          failureNote: `执行异常：${err.message}`,
          durationMs: Date.now() - startedAt
        };
      } finally {
        active -= 1;
        semaphore.release();
      }
    })
  );

  const result = {
    mode: confirm ? 'apply' : 'dry_run',
    executed: confirm,
    concurrency,
    maxConcurrency,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    outcomes,
    summary: summarize(outcomes, confirm ? 'apply' : 'dry_run')
  };
  return result;
}

async function run(ctx, {
  plans = [],
  confirm = false,
  concurrency,
  motionApproved = false,
  stopPlan = ''
} = {}) {
  const result = await executePlans(ctx, plans, {
    confirm,
    concurrency,
    motionApproved,
    stopPlan
  });
  ctx.log(
    `[repair] mode=${result.mode} total=${result.summary.total} ` +
    `success=${result.summary.success} failed=${result.summary.failed} ` +
    `blocked=${result.summary.blocked} manual=${result.summary.manual_required} ` +
    `dry_run=${result.summary.dry_run} max_concurrency=${result.maxConcurrency} ` +
    `duration=${result.durationMs}ms`
  );
  return {
    state: { repairParallel: result, repairs: result.outcomes },
    ...result
  };
}

module.exports = {
  id,
  title,
  description,
  inputs,
  run,
  executePlans,
  executeUnit,
  createSemaphore,
  createLockTable,
  defaultExecuteAction
};
