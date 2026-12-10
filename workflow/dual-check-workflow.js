'use strict';
/**
 * 双机对照 workflow：输入两台机器人，互相对照、只修差异项。
 *
 * 流程：
 *   1) 同时只读探测 A/B（env-probe）；
 *   2) 各自 selfcheck / official-baseline / diagnose；
 *   3) peer-compare 生成差异矩阵与关键数值对照；
 *   4) 各自 repair-plan，并用对照结果加门禁：
 *        - 本机 fail/warn、对侧 ok → confirmed，允许自动修复；
 *        - 两台同时非 ok → common，转人工；
 *        - 仅 unknown/不可比 → unconfirmed，转人工复测；
 *   5) auto 模式：并行修复（默认 dry-run，confirm=true 才执行）→ 复检 → 写知识库；
 *      check 模式：只到计划为止，不执行任何修复。
 *   6) dual-report 输出 reports/roban-dual-<时间戳>.md。
 *
 * 安全边界：修复仍走 repair-parallel 的白名单与安全审查；任一机器人不可达时
 * 不进行对照，也不回退为单机修复。
 */

const fsDefault = require('fs');
const path = require('path');
const { collectPlanActions, verifyTargetsFromState } = require('./workflow.js');

const REPO = path.join(__dirname, '..');

const defaultDeps = {
  safety: require('../skills/safety.js'),
  envProbe: require('../skills/env-probe.js'),
  selfcheck: require('../skills/selfcheck.js'),
  officialBaseline: require('../skills/official-baseline.js'),
  diagnose: require('../skills/diagnose.js'),
  repairPlan: require('../skills/repair-plan.js'),
  repairParallel: require('../skills/repair-parallel.js'),
  verify: require('../skills/verify.js'),
  learn: require('../skills/learn.js'),
  peerCompare: require('../skills/peer-compare.js'),
  dualReport: require('../skills/dual-report.js')
};

function makeCtx({ label, host, user, port, proxy, motionApproved, stopPlan, reportDir, kbDir, log }) {
  return {
    log: (msg, data) => log(`[${label}] ${msg}`, data),
    fs: fsDefault,
    remote: { host, user, port, proxy },
    motionApproved: motionApproved === true,
    stopPlan: stopPlan || '',
    reportDir,
    kbDir
  };
}

function sideState(label, host, probeOut, checkOut, baselineOut, diagOut) {
  return {
    label,
    host,
    probe: probeOut.probe,
    checks: checkOut.checks,
    summary: checkOut.summary,
    baseline: baselineOut.baseline,
    findings: diagOut.findings,
    hypotheses: diagOut.hypotheses,
    repairCandidates: diagOut.repairCandidates,
    needsUserInput: diagOut.needsUserInput
  };
}

async function runDualCheck(options = {}) {
  const {
    hostA,
    hostB,
    mode = 'auto',
    confirm = false,
    motionApproved = false,
    stopPlan = '',
    kbDir,
    reportDir,
    concurrency,
    user = process.env.ROBAN_USER || 'lemon',
    port = Number(process.env.ROBAN_PORT || 22),
    proxy = process.env.ROBAN_PROXY || undefined,
    log = console.log,
    deps = {}
  } = options;

  if (mode !== 'check' && mode !== 'auto') {
    throw new Error(`未知模式：${mode}（只支持 check | auto）`);
  }
  if (!hostA || !hostB) {
    throw new Error('双机对照需要两个机器人 IP（--host-a 与 --host-b）');
  }
  if (hostA === hostB) {
    throw new Error('两台机器人 IP 相同，无法互相对照');
  }
  if (String(hostA).startsWith('-') || String(hostB).startsWith('-')) {
    throw new Error('机器人 IP 参数格式不正确');
  }
  const d = { ...defaultDeps, ...deps };
  const reportRoot = reportDir || process.env.ROBAN_REPORT_DIR || path.join(REPO, 'reports');
  const kbRoot = kbDir || process.env.ROBAN_KB_DIR || path.join(REPO, 'kb');
  const runRepair = mode !== 'check';

  const ctxCommon = { user, port, proxy, motionApproved, stopPlan, reportDir: reportRoot, kbDir: kbRoot, log };
  const ctxA = makeCtx({ ...ctxCommon, label: 'A', host: hostA });
  const ctxB = makeCtx({ ...ctxCommon, label: 'B', host: hostB });

  // 每次运行入口先读取 ATTENTION；缺失/为空时 loadRules 抛错并阻止执行。
  const rules = d.safety.loadRules({ fs: fsDefault });
  log(
    `[dual] A=${user}@${hostA}:${port} B=${user}@${hostB}:${port} ` +
    `mode=${mode} confirm=${confirm}`
  );
  log(`[dual][safety] ATTENTION ${rules.path} sha256=${rules.sha256.slice(0, 12)} at=${rules.loadedAt}`);

  // 1) 同时只读探测两台机器人
  const [probeA, probeB] = await Promise.all([
    d.envProbe.run(ctxA, { scan: true }),
    d.envProbe.run(ctxB, { scan: true })
  ]);

  if (!probeA.probe.sshOk || !probeB.probe.sshOk) {
    const badSide = !probeA.probe.sshOk ? 'A' : 'B';
    const error = {
      side: badSide,
      message:
        `机器人 ${badSide} SSH 不可达（A=${hostA}，B=${hostB}）；双机对照已停止，` +
        '不进行任何修复，也不会回退为单机模式。请确认两台机器人都在线且可免密 SSH。'
    };
    const errorReport = await d.dualReport.run(ctxA, {
      mode,
      confirm,
      rules,
      a: { label: 'A', host: hostA, probe: probeA.probe },
      b: { label: 'B', host: hostB, probe: probeB.probe },
      error
    });
    return {
      error: 'unreachable',
      side: badSide,
      message: error.message,
      rules,
      probes: { a: probeA.probe, b: probeB.probe },
      report: { path: errorReport.path, markdown: errorReport.markdown }
    };
  }

  // 2) 各自自检 / 官方基线 / 归因
  const checkA = await d.selfcheck.run(ctxA, { probe: probeA.probe });
  const checkB = await d.selfcheck.run(ctxB, { probe: probeB.probe });
  const baselineA = await d.officialBaseline.run(ctxA, { probe: probeA.probe, checks: checkA.checks });
  const baselineB = await d.officialBaseline.run(ctxB, { probe: probeB.probe, checks: checkB.checks });
  const diagA = await d.diagnose.run(ctxA, { probe: probeA.probe, checks: checkA.checks });
  const diagB = await d.diagnose.run(ctxB, { probe: probeB.probe, checks: checkB.checks });

  const sideA = sideState('A', hostA, probeA, checkA, baselineA, diagA);
  const sideB = sideState('B', hostB, probeB, checkB, baselineB, diagB);

  // 3) 双机对照
  const peerOut = await d.peerCompare.run(ctxA, {
    a: { label: 'A', probe: sideA.probe, checks: sideA.checks },
    b: { label: 'B', probe: sideB.probe, checks: sideB.checks }
  });
  const peerCompare = peerOut.peerCompare;

  // 4) 各自规划 + 对照门禁；5) auto 模式执行
  async function finishSide(side, ctx) {
    const planOut = await d.repairPlan.run(ctx, {
      probe: side.probe,
      checks: side.checks,
      findings: side.findings,
      repairCandidates: side.repairCandidates,
      kbDir: kbRoot
    });
    side.units = planOut.units;
    side.plans = planOut.plans;
    side.kbLookups = planOut.kbLookups;
    side.planSummary = (planOut.state && planOut.state.planSummary) || planOut.summary;
    side.recurrences = planOut.recurrences;

    const gated = d.peerCompare.gatePlans(planOut.plans, peerCompare, side.label.toLowerCase());
    side.plans = gated.plans;
    side.gatedSummary = gated.summary;

    const actions = collectPlanActions(gated.plans);
    const safetyOut = await d.safety.run(ctx, {
      actions,
      motionApproved,
      stopPlan,
      execute: confirm
    });
    side.safety = (safetyOut.state && safetyOut.state.safety) || safetyOut.safety || safetyOut;

    if (!runRepair) return side;

    // 与 workflow.js 的 STEPS_AUTO 一致：安全审查未通过时不进入修复。
    if (!side.safety || side.safety.approved !== true) {
      side.repair = {
        mode: confirm ? 'apply' : 'dry_run',
        executed: false,
        skipped: true,
        reason: '安全审查未通过，未执行修复',
        outcomes: [],
        summary: { total: gated.plans.length, success: 0, failed: 0, blocked: 0, manual_required: 0, dry_run: 0 }
      };
      return side;
    }

    const repairOut = await d.repairParallel.run(ctx, {
      plans: gated.plans,
      confirm,
      concurrency,
      motionApproved,
      stopPlan
    });
    side.repair = (repairOut.state && repairOut.state.repairParallel) || repairOut.repairParallel || repairOut;

    if (confirm && side.repair.executed) {
      const targets = verifyTargetsFromState({ repairParallel: side.repair });
      if (targets.length) {
        const verifyOut = await d.verify.run(ctx, {
          beforeChecks: side.checks,
          scan: true,
          targets
        });
        side.verify = (verifyOut.state && verifyOut.state.verify) || verifyOut.verify || verifyOut;
      }
    }

    const executed = (side.repair.outcomes || []).filter(
      (outcome) => outcome.status === 'success' || outcome.status === 'failed'
    );
    if (confirm && (executed.length || (side.recurrences || []).length)) {
      const learnOut = await d.learn.run(ctx, {
        outcomes: side.repair.outcomes || [],
        recurrences: side.recurrences || [],
        verify: side.verify || null,
        probe: side.probe,
        confirm,
        kbDir: planOut.kbDir || kbRoot
      });
      side.kbWrite = learnOut.kbWrite;
    }
    return side;
  }

  // 依次处理 A、B，日志顺序清晰；两台机器人互不共享状态。
  await finishSide(sideA, ctxA);
  await finishSide(sideB, ctxB);

  // 6) 报告
  const reportOut = await d.dualReport.run(ctxA, {
    mode,
    confirm,
    rules,
    a: sideA,
    b: sideB,
    peerCompare
  });

  const summary = {
    a: sideA.summary,
    b: sideB.summary,
    peer: peerCompare.summary,
    repairs: {
      a: sideA.repair ? sideA.repair.summary : null,
      b: sideB.repair ? sideB.repair.summary : null
    }
  };

  return {
    mode: !runRepair ? 'check' : confirm ? 'apply' : 'dry_run',
    hosts: { a: hostA, b: hostB },
    rules,
    a: sideA,
    b: sideB,
    peerCompare,
    report: { path: reportOut.path, markdown: reportOut.markdown },
    summary
  };
}

module.exports = {
  runDualCheck,
  defaultDeps,
  makeCtx
};
