'use strict';
/**
 * 双机对照 CLI：输入两台机器人 IP，互相对照、只修差异项。
 *
 * 用法：
 *   node workflow/dual-adapter.js check --host-a <IP-A> --host-b <IP-B>
 *   node workflow/dual-adapter.js auto  --host-a <IP-A> --host-b <IP-B>            # dry-run
 *   node workflow/dual-adapter.js auto  --host-a <IP-A> --host-b <IP-B> --confirm  # 真正执行
 *
 * 说明：
 *   - check：只读对照（探测 + 自检 + 对照 + 计划），不执行修复；
 *   - auto：在 check 基础上做并行修复预检（dry-run），加 --confirm 才真正执行；
 *   - 只有「本机异常、对侧正常」的差异项会进入自动修复；两台同时异常转人工；
 *   - 任一机器人 SSH 不可达时停止，不回退为单机模式；
 *   - 两个 IP 必须来自用户当前消息；不得从知识库、历史会话或报告读取。
 */

const fs = require('fs');
const safety = require('../skills/safety.js');
const { runDualCheck } = require('./dual-check-workflow.js');

function usage() {
  console.log([
    '用法: node workflow/dual-adapter.js <check|auto> --host-a <IP-A> --host-b <IP-B> [--confirm] [--motion-approved] [--json]',
    '',
    'mode:',
    '  check   # 只读对照：探测 + 自检 + 差异矩阵 + 修复计划（不执行）',
    '  auto    # 完整流程：对照 + 差异门禁 + 并行修复（默认 dry-run）→ 复检 → 写知识库',
    '',
    '参数:',
    '  --host-a <IP>   机器人 A 的 IP（必填，来自用户当前消息）',
    '  --host-b <IP>   机器人 B 的 IP（必填，必须与 A 不同）',
    '  --confirm       真正执行白名单修复；缺省只做 dry-run 预检',
    '  --json          只输出一行 JSON 摘要，便于 subagent/workflow 解析',
    '',
    '示例:',
    '  node workflow/dual-adapter.js auto --host-a 192.168.1.10 --host-b 192.168.1.11',
    '  node workflow/dual-adapter.js auto --host-a 192.168.1.10 --host-b 192.168.1.11 --confirm',
    '',
    '安全: 自动修复只处理「本机异常、对侧正常」的差异项；两台同时异常按共因转人工。'
  ].join('\n'));
}

function positionalsOf(argv) {
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    // --host-a/--host-b 的值不是模式；其它 --flag 也跳过。
    if (arg === '--host-a' || arg === '--host-b') {
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) continue;
    positionals.push(arg);
  }
  return positionals;
}

function parseArgs(argv) {
  const readFlag = (name) => {
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === `--${name}`) return argv[i + 1] || '';
      if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
    }
    return '';
  };
  const positionals = positionalsOf(argv);
  const modeToken = positionals[0];
  const mode = modeToken === undefined
    ? 'auto'
    : modeToken === 'check' || modeToken === 'auto'
      ? modeToken
      : null;
  return {
    mode,
    modeError: mode === null ? `未知模式：${modeToken}（只支持 check | auto）` : null,
    jsonOut: argv.includes('--json'),
    confirm: argv.includes('--confirm'),
    hostA: readFlag('host-a').trim(),
    hostB: readFlag('host-b').trim(),
    motionApproved:
      argv.includes('--motion-approved') || process.env.ROBAN_MOTION_APPROVED === '1',
    stopPlan: process.env.ROBAN_STOP_PLAN || ''
  };
}

function compactPlan(plan) {
  return {
    unitId: plan.unitId,
    title: plan.title,
    severity: plan.severity,
    status: plan.status,
    source: plan.source,
    caseId: plan.caseId || null,
    peerVerdict: plan.peerVerdict || null,
    peerEvidence: plan.peerEvidence || null,
    playbook: plan.playbook || [],
    reason: plan.reason || plan.advice || ''
  };
}

function compactOutcome(outcome) {
  return {
    unitId: outcome.unitId,
    component: outcome.component,
    status: outcome.status,
    planSource: outcome.planSource,
    executedSource: outcome.executedSource || null,
    caseId: outcome.caseId || null,
    peerVerdict: outcome.peerVerdict || null,
    durationMs: outcome.durationMs,
    attempts: (outcome.attempts || []).map((attempt) => ({
      action: attempt.action,
      attempt: attempt.attempt,
      status: attempt.status
    })),
    failureNote: outcome.failureNote || null,
    targets: outcome.targets || []
  };
}

function summarizeSide(side) {
  return {
    host: side.host,
    summary: side.summary || null,
    planSummary: side.planSummary || null,
    gatedSummary: side.gatedSummary || null,
    plans: (side.plans || []).map(compactPlan),
    kbLookups: side.kbLookups || [],
    recurrences: side.recurrences || [],
    safety: side.safety
      ? {
          approved: side.safety.approved,
          violations: side.safety.violations,
          motionActions: side.safety.motionActions,
          rules: side.safety.rules
            ? {
                path: side.safety.rules.path,
                sha256: side.safety.rules.sha256,
                loadedAt: side.safety.rules.loadedAt
              }
            : null
        }
      : null,
    repair: side.repair
      ? {
          mode: side.repair.mode,
          executed: side.repair.executed,
          concurrency: side.repair.concurrency,
          maxConcurrency: side.repair.maxConcurrency,
          durationMs: side.repair.durationMs,
          summary: side.repair.summary,
          outcomes: (side.repair.outcomes || []).map(compactOutcome)
        }
      : null,
    verify: side.verify || null,
    kbWrite: side.kbWrite || null
  };
}

function summarizeResult(result) {
  return {
    mode: result.mode,
    hosts: result.hosts,
    peerCompare: result.peerCompare,
    a: summarizeSide(result.a),
    b: summarizeSide(result.b),
    reportPath: result.report && result.report.path ? result.report.path : null
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const failUsage = (message) => {
    if (args.jsonOut) {
      console.log(JSON.stringify({ error: 'usage', message }));
    } else {
      console.error('[fatal] ' + message);
      usage();
    }
    process.exit(2);
  };
  if (args.modeError) failUsage(args.modeError);
  if (!args.hostA || !args.hostB) {
    failUsage('缺少机器人 IP：需要 --host-a 和 --host-b，且必须来自用户当前消息。');
  }
  if (args.hostA === args.hostB) {
    failUsage('两台机器人 IP 相同，无法互相对照。请确认两个不同的 IP。');
  }
  if (args.hostA.startsWith('-') || args.hostB.startsWith('-')) {
    failUsage('IP 参数格式不正确（可能漏了 --host-a/--host-b 的值）。');
  }
  if (args.mode === 'check' && args.confirm) {
    failUsage('check 模式只读，不能与 --confirm 同时使用。');
  }

  // 每次运行入口先读取 ATTENTION；缺失/为空时 safety.loadRules 会抛错并阻止执行。
  const rules = safety.loadRules({ fs });
  const quiet = args.jsonOut;
  const log = quiet
    ? () => {}
    : (msg, data) => console.log(data === undefined ? msg : `${msg} ${JSON.stringify(data)}`);

  log(
    `[dual] A=${args.hostA} B=${args.hostB} mode=${args.mode} confirm=${args.confirm} ` +
    `motionApproved=${args.motionApproved}`
  );
  log(`[dual][safety] ATTENTION ${rules.path} sha256=${rules.sha256.slice(0, 12)} at=${rules.loadedAt}`);

  const result = await runDualCheck({
    hostA: args.hostA,
    hostB: args.hostB,
    mode: args.mode,
    confirm: args.confirm,
    motionApproved: args.motionApproved,
    stopPlan: args.stopPlan,
    log
  });

  if (result.error === 'unreachable') {
    if (args.jsonOut) {
      console.log(JSON.stringify({
        error: 'unreachable',
        side: result.side,
        message: result.message,
        reportPath: result.report && result.report.path ? result.report.path : null
      }));
    }
    console.error('[fatal] ' + result.message);
    if (result.report && result.report.path) {
      console.error('[report] ' + result.report.path);
    }
    process.exit(2);
  }

  if (args.jsonOut) {
    console.log(JSON.stringify(summarizeResult(result)));
    return;
  }

  console.log('\n' + result.report.markdown);
  console.log('\n[report] ' + result.report.path);

  // 自检发现 FAIL 是正常结果，不把整次运行当成工具失败；严格模式才返回 4。
  const failed =
    (result.summary.a && result.summary.a.fail > 0) ||
    (result.summary.b && result.summary.b.fail > 0);
  if (process.env.ROBAN_STRICT_EXIT === '1' && failed) {
    process.exitCode = 4;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[fatal]', err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, summarizeSide, summarizeResult, usage };
