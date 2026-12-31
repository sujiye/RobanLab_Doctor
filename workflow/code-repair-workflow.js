'use strict';
/**
 * Roban 学生实验代码诊断与受控修复 workflow（R0 静态体检 / R1 补丁预演、备份应用与回滚）。
 *
 * 边界：
 *   - 可操作任意可访问路径的脚本（已取消目录白名单限制），但绝不修改 offset.yaml / bodyhub / 系统文件；
 *   - preview 只在内存中生成 Diff 与静态语法预检，不落盘；
 *   - apply 必须 confirm=true 且 expectedBaseHash 匹配当前文件；自动备份并原子写入；
 *   - 修复后执行静态复测，可选只读复诊（语法/依赖/ROS 话题拼写）；含运动接口的脚本标记为
 *     partial_motion_unverified，绝不自动运行运动脚本；
 *   - 所有写入磁盘的审计报告强制 IP 脱敏。
 */

const fsDefault = require('fs');
const path = require('path');
const safety = require('../skills/safety.js');
const codeInspect = require('../skills/code-inspect.js');
const codePatch = require('../skills/code-patch.js');
const codeDiagnose = require('../skills/code-diagnose.js');
const codeFixer = require('../skills/code-fixer.js');

const DEFAULT_REPORT_DIR = path.join(__dirname, '..', 'reports');

const TASKS = {
  'roban-code-repair': {
    id: 'roban-code-repair',
    title: 'Roban 学生实验代码诊断与受控修复',
    reportDir: DEFAULT_REPORT_DIR,
    notes: [
      'inspect（R0）：只读静态语法、依赖、ROS 话题拼写与运动风险检查',
      'diagnose（R0）：调用 DeepSeek 多轮 Agent 查代码/手册/知识库、软硬件分流',
      'generate-fix（R0）：仅针对学生软件问题生成并预检补丁',
      'cycle：诊断、按需预演、确认写入并复诊，默认最多 3 次修复',
      'preview（R0）：内存生成 Unified Diff 与静态预检，不写文件',
      'apply（R1）：需 confirm=true + baseHash 匹配，自动备份、原子写入并静态复测',
      'rollback（R1）：需 confirm=true，从 .roban-doctor-backups/ 原子恢复并复检'
    ]
  }
};

function buildAuditMarkdown({ mode, operation, result, inspection }) {
  const lines = [
    '# Roban 学生实验代码修复审计报告',
    '',
    `- 时间：${new Date().toISOString()}`,
    `- 操作：${operation}`,
    `- 模式：${mode}`,
    `- 目标文件：\`${result.targetPath}\``,
    `- ATTENTION SHA-256：\`${(result.safety && result.safety.rulesSha256) || 'unknown'}\``
  ];

  if (result.reason) lines.push(`- 修改原因：${result.reason}`);
  if (result.baseHash) lines.push(`- 修改前哈希：\`${result.baseHash}\``);
  if (result.newHash) lines.push(`- 修改后哈希：\`${result.newHash}\``);
  if (result.restoredHash) lines.push(`- 回滚后哈希：\`${result.restoredHash}\``);
  if (result.backupPath) lines.push(`- 备份路径：\`${result.backupPath}\``);
  if (result.verificationStatus) lines.push(`- 复测状态：**${result.verificationStatus}**`);

  if (result.delta) {
    lines.push('', '## 修复前后阻塞项对比', '');
    lines.push(`- 阻塞项：${result.delta.beforeBlockingCount} → ${result.delta.afterBlockingCount}`);
    if (result.delta.fixedFindings.length) {
      lines.push('- 已消除的问题：');
      for (const item of result.delta.fixedFindings) {
        lines.push(`  - ${item.message}`);
      }
    }
    if (result.delta.remainingBlocking.length) {
      lines.push('- 仍存在的阻塞项：');
      for (const item of result.delta.remainingBlocking) {
        lines.push(`  - ${item.message}`);
      }
    }
  }

  if (inspection && Array.isArray(inspection.findings) && inspection.findings.length && operation === 'inspect') {
    lines.push('', '## 静态检查发现', '');
    for (const f of inspection.findings) {
      lines.push(`- [${f.severity.toUpperCase()}][${f.ruleId}] ${f.message}${f.suggestion ? `（建议：${f.suggestion}）` : ''}`);
    }
  }

  if (result.diff && result.diff.unified) {
    lines.push('', '## Unified Diff', '', '```diff', result.diff.unified.trimEnd(), '```');
  }

  if (operation === 'diagnose' && result.diagnosis) {
    lines.push('', '## Agent 诊断结论', '');
    lines.push(`- 故障分流：**${result.diagnosis.faultCategory}**（强度：${result.diagnosis.confidence}）`);
    lines.push(`- 结论摘要：${result.diagnosis.summary}`);
    if ((result.diagnosis.nextSteps || []).length) {
      lines.push('- 下一步建议：');
      for (const s of result.diagnosis.nextSteps) lines.push(`  - ${s}`);
    }
  }

  if (Array.isArray(result.warnings) && result.warnings.length) {
    lines.push('', '## 安全提示', '');
    for (const w of result.warnings) lines.push(`- ${w}`);
  }

  return safety.redactIps(lines.join('\n') + '\n');
}

function writeAuditReport(ctx, reportDir, payload) {
  if (!reportDir) return null;
  const fs = (ctx && ctx.fs) || fsDefault;
  fs.mkdirSync(reportDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(reportDir, `roban-code-repair-${stamp}.md`);
  const markdown = buildAuditMarkdown(payload);
  fs.writeFileSync(file, markdown, 'utf8');
  return { path: file, markdown };
}

function stripSkillState(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const { state: _state, ...rest } = obj;
  return rest;
}

async function runInspect(ctx, input = {}) {
  const inspection = stripSkillState(await codeInspect.run(ctx, input));
  let report = null;
  if (input.writeReport === true && input.reportDir !== null) {
    report = writeAuditReport(ctx, input.reportDir || DEFAULT_REPORT_DIR, {
      mode: inspection.mode,
      operation: 'inspect',
      result: inspection,
      inspection
    });
  }
  return {
    ok: true,
    operation: 'inspect',
    inspection,
    reportPath: report ? report.path : null
  };
}

async function runDiagnose(ctx, input = {}) {
  const diagnosed = stripSkillState(await codeDiagnose.run(ctx, input));
  let report = null;
  if (input.writeReport === true && input.reportDir !== null) {
    report = writeAuditReport(ctx, input.reportDir || DEFAULT_REPORT_DIR, {
      mode: diagnosed.mode,
      operation: 'diagnose',
      result: diagnosed
    });
  }
  return {
    ok: true,
    operation: 'diagnose',
    agent: diagnosed,
    reportPath: report ? report.path : null
  };
}

async function runGenerateFix(ctx, input = {}) {
  const fixer = stripSkillState(await codeFixer.run(ctx, input));
  return { ok: true, operation: 'generate-fix', fixer };
}

async function runPreview(ctx, input = {}) {
  const preview = stripSkillState(await codePatch.run(ctx, { ...input, operation: 'preview' }));
  return {
    ok: true,
    operation: 'preview',
    preview
  };
}

async function runApply(ctx, input = {}) {
  const apply = stripSkillState(await codePatch.run(ctx, { ...input, operation: 'apply' }));
  let report = null;
  if (input.writeReport !== false && input.reportDir !== null) {
    try {
      report = writeAuditReport(ctx, input.reportDir || DEFAULT_REPORT_DIR, {
        mode: apply.mode,
        operation: 'apply',
        result: apply
      });
    } catch (reportErr) {
      const msg = `补丁已写入并保留备份，但审计报告落盘失败：${safety.redactIps(reportErr && reportErr.message ? reportErr.message : String(reportErr))}`;
      apply.warnings = Array.isArray(apply.warnings) ? [...apply.warnings, msg] : [msg];
    }
  }
  // 写入已经完成，复诊失败也必须向调用方返回备份与真实写入状态。
  let postFixDiagnosis = null;
  let recheckError = null;
  if (input.recheckWithDiagnose === true && !apply.autoRolledBack) {
    try {
      postFixDiagnosis = (await runDiagnose(ctx, {
        ...input, targetPath: apply.targetPath, mode: apply.mode,
        errorText: '', logPath: '', writeReport: false
      })).agent;
    } catch (err) {
      recheckError = { code: err.code || 'RECHECK_FAILED', message: safety.redactIps(err.message) };
    }
  }
  return {
    ok: true,
    operation: 'apply',
    postFixDiagnosis,
    recheckError,
    apply,
    reportPath: report ? report.path : null
  };
}

async function runRepairCycle(ctx, input = {}) {
  const maxCycles = Math.min(10, Math.max(1, Math.floor(Number(input.maxCycles ?? 3) || 1)));
  const cycles = [];
  let agent = (await runDiagnose(ctx, input)).agent;
  const finish = (stopReason) => ({
    ok: stopReason !== 'recheck_failed', operation: 'cycle', stopReason, cycles, finalDiagnosis: agent
  });
  while (agent.diagnosis.shouldRepairCode) {
    if (cycles.length >= maxCycles) return finish('max_cycles');
    const { fixer } = await runGenerateFix(ctx, {
      ...input, targetPath: agent.targetPath, diagnosis: agent.diagnosis, inspection: agent.inspection
    });
    const patch = fixer.proposedPatch;
    const cycle = { agent, fixer };
    cycles.push(cycle);
    const approved = typeof input.approvePatch === 'function'
      ? await input.approvePatch(patch, agent, cycles.length)
      : input.confirm;
    if (approved !== true) return finish('awaiting_confirmation');
    const result = await runApply(ctx, {
      ...input, targetPath: patch.targetPath, mode: agent.mode, edits: patch.edits,
      newContent: undefined, reason: patch.reason, expectedBaseHash: patch.preview.baseHash,
      confirm: true, recheckWithDiagnose: true
    });
    cycle.apply = result.apply;
    cycle.reportPath = result.reportPath;
    if (result.apply.autoRolledBack) return finish('rolled_back');
    agent = result.postFixDiagnosis;
    if (!agent) {
      cycle.recheckError = result.recheckError;
      return finish('recheck_failed');
    }
  }
  return finish(agent.diagnosis.faultCategory);
}

async function runRollback(ctx, input = {}) {
  const rollback = stripSkillState(await codePatch.run(ctx, { ...input, operation: 'rollback' }));
  let report = null;
  if (input.writeReport !== false && input.reportDir !== null) {
    report = writeAuditReport(ctx, input.reportDir || DEFAULT_REPORT_DIR, {
      mode: rollback.mode,
      operation: 'rollback',
      result: rollback
    });
  }
  return {
    ok: true,
    operation: 'rollback',
    rollback,
    reportPath: report ? report.path : null
  };
}

async function runTask(ctx, task, opts = {}) {
  const state = { ...(opts.state || {}) };
  const operation = state.operation || opts.operation || 'inspect';
  const reportDir = state.reportDir !== undefined
    ? state.reportDir
    : (task && task.reportDir !== undefined ? task.reportDir : DEFAULT_REPORT_DIR);

  const input = { ...state, reportDir };
  if (operation === 'inspect') return runInspect(ctx, input);
  if (operation === 'diagnose') return runDiagnose(ctx, input);
  if (operation === 'generate-fix') return runGenerateFix(ctx, input);
  if (operation === 'cycle') return runRepairCycle(ctx, input);
  if (operation === 'preview') return runPreview(ctx, input);
  if (operation === 'apply') return runApply(ctx, input);
  if (operation === 'rollback') return runRollback(ctx, input);
  throw new Error(`未知代码修复操作：${operation}`);
}

module.exports = {
  TASKS,
  DEFAULT_REPORT_DIR,
  buildAuditMarkdown,
  runInspect,
  runDiagnose,
  runGenerateFix,
  runRepairCycle,
  runPreview,
  runApply,
  runRollback,
  runTask
};
