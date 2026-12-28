'use strict';
/**
 * dual-report —— 双机对照报告。
 *
 * 把两台机器人的自检结果、差异矩阵、关键数值、对照门禁后的修复计划与执行结果
 * 汇总成一份 Markdown，写入 reports/roban-dual-<时间戳>.md。
 *
 * 只写本地报告，不动机器人、不写知识库。
 */

const crypto = require('crypto');
const fsDefault = require('fs');
const path = require('path');
const safety = require('./safety.js');

const id = 'dual-report';
const title = '双机对照报告';
const description = '生成 A/B 两台机器人的对照报告（差异矩阵、关键数值、修复执行与复检）';
const inputs = {
  mode: 'check | auto；confirm=true 时为 apply',
  a: '机器人 A 的结果对象',
  b: '机器人 B 的结果对象',
  peerCompare: 'peer-compare 输出',
  rules: 'safety.loadRules 的返回值',
  error: '可选；任一机器人不可达时的错误对象'
};

const VERDICT_LABELS = {
  both_ok: '一致正常',
  a_only: '仅 A 异常',
  b_only: '仅 B 异常',
  both_abnormal: '两台均异常',
  a_unknown: 'A 无数据',
  b_unknown: 'B 无数据',
  incomparable: '不可比（检查项缺失）'
};

const PEER_VERDICT_LABELS = {
  confirmed: '差异确认',
  common: '共因/环境',
  unconfirmed: '证据不足',
  not_ready: '未就绪'
};

function escapeCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function stampNow() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function summaryOf(side) {
  if (side && side.summary) return side.summary;
  const summary = { ok: 0, warn: 0, fail: 0, unknown: 0 };
  for (const check of (side && side.checks) || []) {
    if (summary[check.status] !== undefined) summary[check.status] += 1;
  }
  return summary;
}

function addressOf(side) {
  const probe = (side && side.probe) || {};
  if (probe.host && probe.ip) return `${probe.host} (${probe.ip})`;
  if (probe.ip) return probe.ip;
  if (probe.host) return probe.host;
  return (side && side.host) || '—';
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

function renderHeader(input) {
  const { mode, confirm, rules, a, b } = input;
  const modeLabel = mode === 'check' ? 'check（只读对照，不修复）' : confirm ? 'apply（已执行白名单修复）' : 'auto（dry-run，不动机器人）';
  const lines = ['# Roban 双机对照报告', ''];
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push(`- 模式：${modeLabel}`);
  lines.push(`- 机器人 A：${addressOf(a)}`);
  lines.push(`- 机器人 B：${addressOf(b)}`);
  if (rules) {
    lines.push(`- 安全规则：${rules.path}（sha256=${String(rules.sha256 || '').slice(0, 12)}，读取于 ${rules.loadedAt}）`);
  }
  lines.push('');
  return lines;
}

function renderOverview(a, b) {
  const lines = ['## 总览', '', '| 机器人 | 地址 | OK | WARN | FAIL | UNKNOWN | BodyHub | masterID |', '|---|---|---|---|---|---|---|---|'];
  for (const side of [a, b]) {
    const summary = summaryOf(side);
    const probe = (side && side.probe) || {};
    lines.push(
      `| ${side.label || '?'} | ${escapeCell(addressOf(side))} | ${summary.ok || 0} | ${summary.warn || 0} | ` +
      `${summary.fail || 0} | ${summary.unknown || 0} | ${formatValue(probe.bodyhubState)} | ${formatValue(probe.masterId)} |`
    );
  }
  lines.push('');
  return lines;
}

function renderCheckMatrix(peerCompare) {
  const lines = ['## 检查项差异矩阵', '', '| 检查项 | A | B | 对照判定 | A 说明 | B 说明 |', '|---|---|---|---|---|---|'];
  for (const item of (peerCompare && peerCompare.checks) || []) {
    lines.push(
      `| ${escapeCell(item.id)} | ${item.a} | ${item.b} | ${VERDICT_LABELS[item.verdict] || item.verdict} | ` +
      `${escapeCell(item.detailA)} | ${escapeCell(item.detailB)} |`
    );
  }
  lines.push('');
  lines.push('判定说明：`仅 A/B 异常` = 一边 fail/warn、另一边 ok，可作为自动修复依据；' +
    '`两台均异常` = 疑似共因/环境问题，转人工；`A/B 无数据` = 只有 unknown，证据不足；' +
    '`不可比` = 一侧缺少该检查项（软件版本可能不同）。');
  lines.push('');
  return lines;
}

function renderMetrics(peerCompare) {
  const lines = ['## 关键数值对照', '', '| 指标 | A | B | 差异 | 判读 |', '|---|---|---|---|---|'];
  for (const metric of (peerCompare && peerCompare.metrics) || []) {
    const mark = metric.outlier ? '⚠ ' : '';
    lines.push(
      `| ${escapeCell(metric.label)} | ${formatValue(metric.a)} | ${formatValue(metric.b)} | ` +
      `${formatValue(metric.delta)} | ${escapeCell(mark + (metric.note || ''))} |`
    );
  }
  lines.push('');
  lines.push('数值差异只用于解释与排序，不作为自动修复依据；自动修复只看检查项的差异确认。');
  lines.push('');
  return lines;
}

function renderPlans(side) {
  const lines = [`### 机器人 ${side.label || '?'}`, ''];
  const gated = side.gatedSummary;
  if (gated) {
    lines.push(
      `对照门禁：confirmed=${gated.confirmed}，common=${gated.common}，` +
      `unconfirmed=${gated.unconfirmed}，not_ready=${gated.notReady}`
    );
    lines.push('');
  }
  if (side.planSummary) {
    lines.push(
      `计划摘要：units=${side.planSummary.units}，ready=${side.planSummary.ready}，` +
      `blocked=${side.planSummary.blocked}，manual=${side.planSummary.manual}，` +
      `kb_hits=${side.planSummary.kbHits}`
    );
    lines.push('');
  }
  const plans = side.plans || [];
  if (plans.length) {
    lines.push('| 单元 | 严重度 | 计划状态 | 来源 | 对照判定 | 说明 |');
    lines.push('|---|---|---|---|---|---|');
    for (const plan of plans) {
      lines.push(
        `| ${escapeCell(plan.unitId)} | ${escapeCell(plan.severity)} | ${escapeCell(plan.status)} | ` +
        `${escapeCell(plan.source)} | ${escapeCell(PEER_VERDICT_LABELS[plan.peerVerdict] || plan.peerVerdict || '—')} | ` +
        `${escapeCell(plan.reason || plan.advice || '')} |`
      );
    }
    lines.push('');
  } else {
    lines.push('没有需要修复的故障单元。');
    lines.push('');
  }

  const safety = side.safety;
  if (safety) {
    lines.push(
      `安全审查：approved=${safety.approved}，violations=` +
      `${(safety.violations || []).length ? escapeCell(safety.violations.map((v) => `${v.action}:${v.reason}`).join('；')) : '无'}`
    );
    lines.push('');
  }

  const repair = side.repair;
  if (repair && repair.skipped) {
    lines.push(`执行结果：未执行修复（${repair.reason || '安全审查未通过'}）`);
    lines.push('');
  } else if (repair) {
    lines.push(
      `执行结果：mode=${repair.mode}，success=${repair.summary.success}，failed=${repair.summary.failed}，` +
      `blocked=${repair.summary.blocked}，manual=${repair.summary.manual_required}，dry_run=${repair.summary.dry_run}`
    );
    lines.push('');
    if ((repair.outcomes || []).length) {
      lines.push('| 单元 | 状态 | 执行来源 | 备注 |');
      lines.push('|---|---|---|---|');
      for (const outcome of repair.outcomes) {
        lines.push(
          `| ${escapeCell(outcome.unitId)} | ${escapeCell(outcome.status)} | ` +
          `${escapeCell(outcome.executedSource || outcome.planSource || '—')} | ${escapeCell(outcome.failureNote || '')} |`
        );
      }
      lines.push('');
    }
  }

  const verify = side.verify;
  if (verify) {
    const before = verify.before_summary || {};
    const after = verify.after_summary || {};
    lines.push(
      `复检：verified=${verify.verified}；before ok=${before.ok || 0}/warn=${before.warn || 0}/fail=${before.fail || 0}/unknown=${before.unknown || 0}；` +
      `after ok=${after.ok || 0}/warn=${after.warn || 0}/fail=${after.fail || 0}/unknown=${after.unknown || 0}`
    );
    const targets = verify.targets || [];
    if (targets.length) {
      lines.push('');
      lines.push('| 复检目标 | 状态 | 说明 |');
      lines.push('|---|---|---|');
      for (const target of targets) {
        lines.push(`| ${escapeCell(target.id)} | ${escapeCell(target.status)} | ${escapeCell(target.detail || '')} |`);
      }
    }
    lines.push('');
  }

  const kbWrite = side.kbWrite;
  if (kbWrite) {
    lines.push(
      `知识库：skipped=${kbWrite.skipped === true}` +
      `${kbWrite.reason ? `（${escapeCell(kbWrite.reason)}）` : ''}，events=${kbWrite.eventsWritten || 0}，` +
      `new_cases=${(kbWrite.casesWritten || []).length}，updated_cases=${(kbWrite.casesUpdated || []).length}`
    );
    lines.push('');
  }
  return lines;
}

function renderTodos(a, b) {
  const lines = ['## 人工待办', ''];
  const entries = [];
  for (const side of [a, b]) {
    for (const todo of (side && side.needsUserInput) || []) {
      entries.push(`- [${side.label}] ${todo}`);
    }
    for (const plan of (side && side.plans) || []) {
      if (plan.status === 'manual' && (plan.peerVerdict === 'common' || plan.peerVerdict === 'unconfirmed')) {
        entries.push(`- [${side.label}] ${plan.unitId}：${plan.advice || plan.reason || '转人工确认'}`);
      }
    }
  }
  const deduped = [...new Set(entries)];
  if (deduped.length) lines.push(...deduped);
  else lines.push('- 无');
  lines.push('');
  lines.push('两台同时异常时优先排查共因（供电、网络、场地、软件版本、实验配置），不要按单机故障反复重启。');
  lines.push('');
  return lines;
}

function renderNotes() {
  return [
    '## 数据来源说明',
    '',
    '- 对照只能说明「两台存在差异」，不能单独证明硬件损坏；版本、配置、工况差异都会影响对照结果。',
    '- `GetJointAngle` 是软件缓存角，不是电机实测位置；温度 0 是无读数，不是 0°C。',
    '- `Status` / `ServoPositions` / `joint` 等话题是事件式发布，短窗口无消息不等于故障。',
    '- 自动修复只处理「本机异常、对侧正常」的差异项，且仅限白名单动作；两台同时异常一律转人工。',
    '- 知识库不记录机器人 IP；A/B 两台机器人共享同一份经验库，统计是两台合并后的结果。',
    ''
  ];
}

function buildErrorMarkdown(input) {
  const { error, a, b, rules } = input;
  const lines = ['# Roban 双机对照报告（未完成）', ''];
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push(`- 机器人 A：${addressOf(a)}（SSH ${a && a.probe && a.probe.sshOk ? '正常' : '不可达'}）`);
  lines.push(`- 机器人 B：${addressOf(b)}（SSH ${b && b.probe && b.probe.sshOk ? '正常' : '不可达'}）`);
  if (rules) {
    lines.push(`- 安全规则：${rules.path}（sha256=${String(rules.sha256 || '').slice(0, 12)}）`);
  }
  lines.push('');
  lines.push('## 停止原因');
  lines.push('');
  lines.push(error.message || String(error));
  lines.push('');
  lines.push('双机对照要求两台机器人都可读；任一台不可达时不会回退为单机修复。');
  lines.push('');
  return lines;
}

function buildMarkdown(input) {
  const preserveRobotIdentity = Boolean(input && input.preserveRobotIdentity === true);
  let raw;
  if (input.error) {
    raw = buildErrorMarkdown(input).join('\n');
  } else {
    const lines = [];
    lines.push(...renderHeader(input));
    lines.push(...renderOverview(input.a, input.b));
    lines.push(...renderCheckMatrix(input.peerCompare));
    lines.push(...renderMetrics(input.peerCompare));
    lines.push('## 修复计划与执行', '');
    lines.push(...renderPlans(input.a));
    lines.push(...renderPlans(input.b));
    lines.push(...renderTodos(input.a, input.b));
    lines.push(...renderNotes());
    raw = lines.join('\n');
  }
  return preserveRobotIdentity ? raw : safety.redactIps(raw);
}

async function run(ctx, input = {}) {
  const preserveRobotIdentity = input.preserveRobotIdentity === true || (ctx && ctx.preserveRobotIdentity === true);
  const markdown = buildMarkdown({ ...input, preserveRobotIdentity });
  const dir = (ctx && ctx.reportDir) || path.join(process.cwd(), 'reports');
  const stamp = stampNow();
  const baseName = `roban-dual-${stamp}`;
  let filePath = path.join(dir, `${baseName}-${crypto.randomBytes(3).toString('hex')}.md`);
  const fs = (ctx && ctx.fs) || fsDefault;
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = path.join(dir, `${baseName}-${crypto.randomBytes(3).toString('hex')}.md`);
      try {
        fs.writeFileSync(candidate, markdown, { encoding: 'utf8', flag: 'wx' });
        filePath = candidate;
        break;
      } catch (err) {
        if (err && err.code === 'EEXIST' && attempt < 4) continue;
        throw err;
      }
    }
    if (ctx && ctx.log) ctx.log(`[dual-report] ${filePath}`);
  } catch (err) {
    if (ctx && ctx.log) ctx.log(`[dual-report] 写报告失败：${err.message}`);
  }
  return {
    state: { dualReport: { path: filePath, markdown } },
    path: filePath,
    markdown
  };
}

module.exports = {
  id,
  title,
  description,
  inputs,
  run,
  buildMarkdown,
  summaryOf,
  addressOf
};
