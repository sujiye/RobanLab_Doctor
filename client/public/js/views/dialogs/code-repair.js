import { icon } from '../../icons.js';
import { esc, fmtDateTime } from '../../util.js';
import { modalShell } from './layout.js';

function codeSyntaxLabel(syntax) {
  if (!syntax) return '';
  if (syntax.ok === true) return '通过';
  if (syntax.ok === false) {
    const line = syntax.line != null ? `第 ${syntax.line} 行：` : '';
    return `未通过 — ${line}${syntax.message || syntax.errorType || ''}`;
  }
  return `未验证 — ${syntax.message || syntax.errorType || '无法完成语法检查'}`;
}

function codePreviewStatus(status) {
  if (status === 'ready') return { label: 'READY', cls: 'pill-ok' };
  if (status === 'blocked_syntax') return { label: 'SYNTAX BLOCKED', cls: 'pill-fail' };
  if (status === 'blocked_forbidden') return { label: 'FORBIDDEN', cls: 'pill-fail' };
  return { label: String(status || 'preview').toUpperCase(), cls: 'pill-muted' };
}

function codeVerificationMeta(status) {
  if (status === 'static_verified') return { label: 'STATIC VERIFIED', cls: 'pill-ok' };
  if (status === 'partial_motion_unverified') return { label: 'MOTION UNVERIFIED', cls: 'pill-warn' };
  if (status === 'static_failed') return { label: 'STATIC FAILED', cls: 'pill-fail' };
  return { label: String(status || 'applied').toUpperCase(), cls: 'pill-muted' };
}

function renderCodeFindings(title, items, tone) {
  if (!Array.isArray(items) || !items.length) return '';
  const cls = tone === 'ok' ? 'is-ok' : tone === 'fail' ? 'is-fail' : 'is-warn';
  const rows = items.map((item) => `<div class="code-finding-row"><span class="mono code-finding-line">${item.line != null ? `L${item.line}` : '—'}</span><span>${esc(item.message || item.id || '')}</span></div>`).join('');
  return `<div class="code-findings ${cls}"><div class="code-findings-title">${esc(title)}</div>${rows}</div>`;
}

function renderUnifiedDiff(unified) {
  if (!unified) return '';
  const lines = String(unified).split('\n');
  const rows = lines.map((line) => {
    let cls = 'is-ctx';
    if (line.startsWith('+++') || line.startsWith('---')) cls = 'is-meta';
    else if (line.startsWith('+')) cls = 'is-add';
    else if (line.startsWith('-')) cls = 'is-del';
    else if (line.startsWith('@@')) cls = 'is-hunk';
    return `<div class="code-diff-line ${cls}">${esc(line || ' ')}</div>`;
  }).join('');
  const height = Math.min(Math.max(52, Math.min(lines.length, 18) * 17 + 12), 300);
  return `<div class="code-diff">
    <div class="code-diff-head">${icon('file-text', 'xs')}UNIFIED DIFF<span class="spacer"></span><span>+ 新增 / - 删除</span></div>
    <div class="code-diff-body" style="max-height:${height}px">${rows}</div>
  </div>`;
}

function renderCodeRepairModal(state) {
  const cr = state.codeRepair || {};
  const preview = cr.preview || null;
  const apply = cr.apply || null;
  const rollback = cr.rollback || null;
  const backups = Array.isArray(cr.backups) ? cr.backups : [];
  const pending = cr.pendingRollback || null;
  const edits = Array.isArray(cr.edits) ? cr.edits : [];
  const targetPath = cr.targetPath || '';
  const mode = cr.resolvedMode || '';
  const busy = cr.busy === true;
  const error = cr.error || '';
  const baseName = (value) => String(value || '').split(/[\\/]/).pop() || '';

  const targetCard = `<div class="result-section">
    <div class="result-title">${icon('file-text')}目标脚本</div>
    <div class="kv">
      <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(targetPath || '—')}</span></div>
      <div class="kv-row"><span class="kv-key">替换</span><span class="kv-value">${edits.length} 处${mode ? ` · ${mode === 'remote' ? 'REMOTE' : 'LOCAL'}` : ''}</span></div>
      ${cr.reason ? `<div class="kv-row"><span class="kv-key">模型建议</span><span class="kv-value">${esc(cr.reason)}</span></div>` : ''}
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap">
      ${apply ? '' : `<button class="btn btn-secondary btn-sm" data-action="code-preview" ${busy || !edits.length ? 'disabled' : ''}>${icon('refresh')}重新预览</button>`}
      <span class="spacer"></span>
      <span class="faint small">预览只在服务端内存中生成，不写文件；写入前自动备份到 .roban-doctor-backups/。</span>
    </div>
  </div>`;

  let previewHtml = '';
  if (apply) {
    const delta = apply.delta || null;
    const vmeta = codeVerificationMeta(apply.verificationStatus);
    previewHtml = `<div class="result-section">
      <div class="result-title">${icon('shield-check')}写入结果 <span class="pill ${vmeta.cls}">${esc(vmeta.label)}</span></div>
      ${(apply.autoRolledBack === true || apply.status === 'rolled_back_after_verify_fail') ? `<div class="callout callout-warn" style="margin-bottom:8px">${icon('alert-triangle')}<div><strong>静态复测未通过，已自动回滚到备份。</strong></div></div>` : ''}
      <div class="kv">
        <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(apply.targetPath || targetPath)}</span></div>
        <div class="kv-row"><span class="kv-key">新哈希</span><span class="kv-value mono">${esc(String(apply.newHash || '').slice(0, 16))}</span></div>
        <div class="kv-row"><span class="kv-key">备份</span><span class="kv-value mono">${esc(apply.backupPath || '—')}</span></div>
        ${delta ? `<div class="kv-row"><span class="kv-key">阻塞项</span><span class="kv-value">${Number(delta.beforeBlockingCount || 0)} → ${Number(delta.afterBlockingCount || 0)}</span></div>` : ''}
      </div>
      ${delta ? renderCodeFindings('已消除', delta.fixedFindings, 'ok') + renderCodeFindings('仍存在阻塞项', delta.remainingBlocking, 'fail') + renderCodeFindings('新增发现', delta.newFindings, 'warn') : ''}
      ${(apply.warnings || []).map((warning) => `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(warning)}</div></div>`).join('')}
      <div class="callout callout-info" style="margin-top:8px">${icon('info')}<div>写入后只做静态复测，不会自动运行脚本或让机器人运动；请现场人工验证后再运行。</div></div>
    </div>`;
  } else if (preview) {
    const pMeta = codePreviewStatus(preview.status);
    const syntax = preview.preflightSyntax;
    const diff = preview.diff || {};
    previewHtml = `<div class="result-section">
      <div class="result-title">${icon('eye')}补丁预览 <span class="pill ${pMeta.cls}">${esc(pMeta.label)}</span></div>
      <div class="kv">
        <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(preview.targetPath || targetPath)}</span></div>
        <div class="kv-row"><span class="kv-key">Base 哈希</span><span class="kv-value mono">${esc(String(preview.baseHash || '').slice(0, 16))}</span></div>
        <div class="kv-row"><span class="kv-key">补丁哈希</span><span class="kv-value mono">${esc(String(preview.proposedHash || '').slice(0, 16))}</span></div>
        <div class="kv-row"><span class="kv-key">改动</span><span class="kv-value">+${Number(diff.added || 0)} / -${Number(diff.removed || 0)} 行（${Number(diff.hunks || 0)} 个 hunk）</span></div>
        ${syntax ? `<div class="kv-row"><span class="kv-key">语法预检</span><span class="kv-value">${esc(codeSyntaxLabel(syntax))}</span></div>` : ''}
      </div>
      ${(preview.warnings || []).map((warning) => `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(warning)}</div></div>`).join('')}
      ${preview.canApply !== true ? `<div class="callout callout-danger" style="margin-top:8px">${icon('x-circle')}<div><strong>当前补丁未通过预检，服务端会拒绝写入。</strong> 请重新检查文件或让模型修正补丁。</div></div>` : ''}
      ${renderUnifiedDiff(diff.unified || '')}
      <div style="display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn btn-amber btn-sm" data-action="code-apply" ${busy || preview.canApply !== true ? 'disabled' : ''}>${icon('shield-check')}确认写入并静态复测</button>
        <span class="spacer"></span>
        <span class="faint small">写入后只做静态复测，不会自动运行脚本或让机器人运动。</span>
      </div>
    </div>`;
  }

  const rollbackHtml = rollback ? `<div class="result-section">
    <div class="result-title">${icon('refresh')}回滚结果 <span class="pill pill-ok">ROLLED BACK</span></div>
    <div class="kv">
      <div class="kv-row"><span class="kv-key">文件</span><span class="kv-value mono">${esc(rollback.targetPath || targetPath)}</span></div>
      <div class="kv-row"><span class="kv-key">恢复哈希</span><span class="kv-value mono">${esc(String(rollback.restoredHash || '').slice(0, 16))}</span></div>
      <div class="kv-row"><span class="kv-key">来源备份</span><span class="kv-value mono">${esc(rollback.backupPath || '—')}</span></div>
      ${rollback.verifyAfter && rollback.verifyAfter.syntax ? `<div class="kv-row"><span class="kv-key">语法预检</span><span class="kv-value">${esc(codeSyntaxLabel(rollback.verifyAfter.syntax))}</span></div>` : ''}
      ${rollback.verifyAfter && rollback.verifyAfter.summary ? `<div class="kv-row"><span class="kv-key">复检状态</span><span class="kv-value">${esc(rollback.verifyAfter.summary.status || '—')}</span></div>` : ''}
    </div>
  </div>` : '';

  const backupRows = backups.length
    ? backups.map((item, index) => `<div class="code-backup-row">
        ${icon('file-text')}
        <div style="min-width:0;flex:1">
          <div class="mono small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(baseName(item.backupPath) || '备份')}</div>
          <div class="faint" style="font-size:9px">${esc(fmtDateTime(item.appliedAt) || '—')} · ${esc(item.mode || 'local')} · ${esc(item.verificationStatus || '—')}</div>
        </div>
        ${item.rolledBackAt ? '<span class="pill pill-muted">已回滚</span>' : `<button class="btn btn-secondary btn-sm" data-action="code-rollback-request" data-index="${index}" ${busy ? 'disabled' : ''}>回滚…</button>`}
      </div>`).join('')
    : '<div class="faint small">还没有该文件的备份。写入成功后会在目标目录 .roban-doctor-backups/ 生成。</div>';
  const pendingHtml = pending
    ? `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div><strong>确认回滚？</strong> 将用备份 ${esc(baseName(pending.backupPath))} 覆盖目标文件，并立即做静态复检；不会自动运行脚本。</div></div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-secondary btn-sm" data-action="code-rollback-cancel" ${busy ? 'disabled' : ''}>取消</button>
        <button class="btn btn-danger btn-sm" data-action="code-rollback-confirm" ${busy ? 'disabled' : ''}>${icon('alert-triangle')}确认回滚</button>
      </div>`
    : '';

  const body = `${targetCard}
    ${error ? `<div class="callout callout-danger" style="margin-top:10px">${icon('x-circle')}<div>${esc(error)}</div></div>` : ''}
    ${(busy && !preview && !apply) ? `<div class="callout callout-info" style="margin-top:10px">${icon('loader', 'spin')}<div>正在只读检查并生成 Diff 预览…</div></div>` : ''}
    ${previewHtml}
    ${rollbackHtml}
    <div class="result-section">
      <div class="result-title">${icon('clock')}本会话备份</div>
      ${backupRows}
      ${pendingHtml}
    </div>`;
  const foot = `<button class="btn btn-ghost btn-sm" data-action="code-refresh-backups" ${busy || !targetPath ? 'disabled' : ''}>${icon('refresh')}刷新备份</button>
    <span class="spacer"></span>
    <button class="btn btn-secondary btn-sm" data-action="close-overlay">关闭</button>`;

  return modalShell({
    title: '学生代码受控修复',
    sub: '只读预览 Diff · 明确确认后备份写入 · 仅静态复测',
    iconName: 'terminal',
    tone: 'violet',
    body,
    foot,
    wide: true
  });
}

export { renderCodeRepairModal };
