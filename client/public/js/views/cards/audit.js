import { icon } from '../../icons.js';
import { esc, fmtDateTime, fileNameOf } from '../../util.js';
import { card, artifactRow, reportButton, copyButton } from './common.js';

function safetyCard(result, run) {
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

function kbWriteCard(result) {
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

function reportCard(result) {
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

export { safetyCard, kbWriteCard, reportCard };
