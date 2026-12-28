'use strict';

const telemetry = require('./knowledge-telemetry.js');
const { findBest, evaluatePreconditions, cooldownState, matchPredicates, scoring, isDegraded } = require('./knowledge/matching.js');
const {
  resolveDir, validatePlaybook, DEFAULT_DIR, SCHEMA_VERSION, ACTION_IDS, ensureLayout,
  loadCases, loadCaseById, validateCase
} = require('./knowledge/store.js');
const { recordEvent, recordRecurrence, applyOutcomes, learnedCaseId, probeSnapshot } = require('./knowledge/learning.js');

/**
 * kb —— 本地经验知识库的读写层。
 *
 * 职责：
 *   1) 加载 / 校验 kb/cases/*.json（剧本动作必须在 repair 白名单内）；
 *   2) 对故障单元做「组件 + 谓词 + 检查项 + 关键词」匹配，返回最优经验；
 *   3) 生成修复计划：命中经验优先；未命中或经验 degraded 时回退到组件的安全动作阶梯；
 *   4) 把实际执行结果写回：events.jsonl 审计日志 + 案例统计 / 自动习得的新案例。
 *
 * 写操作全部串行化（进程内文件锁 + tmp+rename 原子写），避免并行修复时互相覆盖。
 */


/* ------------------------------------------------------------------ *
 * 计划
 * ------------------------------------------------------------------ */

/**
 * 为一个故障单元生成修复计划。
 *
 * status:
 *   ready   —— 可以执行（source=kb 或 generated）
 *   blocked —— 安全前置条件不满足，禁止执行
 *   manual  —— 无自动修复路径，只给人工建议
 */
function planForUnit(dir, unit, probe, opts = {}) {
  const best = findBest(dir, unit, probe);
  if (opts.recordTelemetry !== false) {
    telemetry.recordUsage(
      {
        layer: 'K4',
        sourceKind: 'kb_case',
        targetId: best ? best.caseDef.id : `kb:miss:${unit.component || 'unknown'}`,
        targetTitle: best ? best.caseDef.title : `经验未命中：${unit.title || unit.component || '未知单元'}`,
        component: unit.component,
        checkId: Array.isArray(unit.checks) && unit.checks.length ? unit.checks[0] : null,
        caller: opts.caller || 'repair-plan',
        query: unit.title || unit.component || '',
        hit: Boolean(best),
        score: best ? best.score : 0
      },
      { kbDir: resolveDir(dir) }
    );
  }
  const match = best
    ? {
        caseId: best.caseDef.id,
        caseTitle: best.caseDef.title,
        score: best.score,
        source: best.caseDef.source || 'unknown',
        reasons: best.reasons,
        degraded: best.degraded,
        autoRepairable: best.caseDef.autoRepairable === true
      }
    : null;
  const pre = evaluatePreconditions(unit.preconditions, probe);
  const base = {
    unitId: unit.id,
    title: unit.title,
    severity: unit.severity,
    component: unit.component,
    targets: unit.targets,
    locks: unit.locks,
    autoRepairable: unit.autoRepairable === true,
    match,
    unit
  };

  if (!unit.autoRepairable) {
    const advice =
      (match && best.caseDef.manualAdvice) || unit.manualReason || '无自动修复路径，需人工处理。';
    return {
      ...base,
      status: 'manual',
      source: match ? 'kb-manual' : 'none',
      reason: advice,
      advice,
      playbook: []
    };
  }

  // 1) 知识库命中且可用
  if (match && match.autoRepairable && !match.degraded) {
    const validation = validatePlaybook(best.caseDef.playbook);
    if (validation.ok) {
      const cooldown = cooldownState(best.caseDef);
      if (cooldown) {
        const minutes = Math.round((cooldown.elapsedMs / 60000) * 10) / 10;
        return {
          ...base,
          status: 'blocked',
          source: 'kb',
          caseId: best.caseDef.id,
          caseTitle: best.caseDef.title,
          score: best.score,
          playbook: [],
          recurrence: cooldown,
          reason:
            `上次修复成功（${cooldown.previousSuccessAt}）后 ${minutes} 分钟内同故障复发；` +
            '冷却期内停止自动重启，疑似 USB/供电链路不稳定，转人工检查线缆与接口。'
        };
      }
      if (pre.ok) {
        return {
          ...base,
          status: 'ready',
          source: 'kb',
          caseId: best.caseDef.id,
          caseTitle: best.caseDef.title,
          score: best.score,
          playbook: best.caseDef.playbook,
          reason: `命中知识库：${best.caseDef.title}`
        };
      }
      return {
        ...base,
        status: 'blocked',
        source: 'kb',
        caseId: best.caseDef.id,
        caseTitle: best.caseDef.title,
        score: best.score,
        playbook: [],
        reason: `知识库经验命中，但安全前置条件不满足：${pre.reasons.join('；')}`
      };
    }
  }

  // 2) 未命中 / 经验不可用 / degraded → 自行尝试
  if (!pre.ok) {
    return {
      ...base,
      status: 'blocked',
      source: 'generated',
      playbook: [],
      reason: `自行尝试也被安全前置条件阻止：${pre.reasons.join('；')}`
    };
  }
  return {
    ...base,
    status: 'ready',
    source: 'generated',
    caseId: null,
    playbook: unit.generatedPlaybook || [],
    reason: match
      ? '知识库经验不可用（degraded 或剧本无效），改用自行尝试'
      : '知识库未命中，使用自行尝试'
  };
}

module.exports = {
  DEFAULT_DIR,
  SCHEMA_VERSION,
  ACTION_IDS,
  resolveDir,
  ensureLayout,
  loadCases,
  loadCaseById,
  validateCase,
  validatePlaybook,
  matchPredicates,
  scoring,
  isDegraded,
  cooldownState,
  findBest,
  evaluatePreconditions,
  planForUnit,
  recordEvent,
  recordRecurrence,
  applyOutcomes,
  learnedCaseId,
  probeSnapshot
};
