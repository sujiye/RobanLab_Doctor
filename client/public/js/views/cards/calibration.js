import { icon } from '../../icons.js';
import { esc, fmtNumber, markdown, fileNameOf } from '../../util.js';
import { card, artifactRow, reportButton, copyButton } from './common.js';

function offsetDiff(current, next) {
  return `<div class="offset-diff">
    <div class="offset-value">
      <div class="label">当前 offset</div>
      <div class="num">${fmtNumber(current, 2)}<small>°</small></div>
    </div>
    <div class="offset-arrow">${icon('arrow-right')}</div>
    <div class="offset-value new">
      <div class="label">候选 offset</div>
      <div class="num">${fmtNumber(next, 2)}<small>°</small></div>
    </div>
  </div>`;
}

function calibrationCards(result) {
  const cal = result.calibration || {};
  const plan = cal.plan;
  const measurement = cal.measurement;
  const offset = cal.offset;
  const verify = cal.verify;
  if (!plan && !measurement && !offset && !verify) return '';
  const pieces = [];

  if (plan || measurement) {
    const joint = (plan && plan.jointId) || (measurement && measurement.jointId) || '—';
    const delta = plan ? plan.delta : measurement ? measurement.delta : null;
    const warnings = (plan && plan.warnings) || [];
    const planBlocked = plan && plan.status === 'blocked';
    pieces.push(card({
      iconName: 'sliders',
      tone: planBlocked ? 'red' : 'orange',
      title: `零位标定 · ID${esc(joint)}`,
      sub: `${(plan && plan.layer) || (measurement && measurement.layer) || 'pose'} 层 · 人工在环 · ${(measurement && measurement.source) === 'phone' ? '手机测量' : '人工测量'}`,
      tools: planBlocked ? '<span class="pill pill-fail">BLOCKED</span>' : '<span class="pill pill-orange">OFFSET ONLY</span>',
      body: `<div class="kv">
        <div class="kv-row"><span class="kv-key">期望角度</span><span class="kv-value mono">${fmtNumber(plan ? plan.expectedAngle : measurement && measurement.expectedAngle, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">实测角度</span><span class="kv-value mono">${fmtNumber(plan ? plan.actualAngle : measurement && measurement.actualAngle, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">偏差 delta</span><span class="kv-value mono">${delta == null ? '—' : `${fmtNumber(delta, 2)}°`}</span></div>
        <div class="kv-row"><span class="kv-key">offset 文件</span><span class="kv-value mono">${esc((plan && plan.layerPath) || '—')}</span></div>
        <div class="kv-row"><span class="kv-key">修正方向 sign</span><span class="kv-value mono">${esc(plan ? plan.sign : '—')}</span></div>
      </div>
      ${warnings.map((warning) => `<div class="callout callout-warn" style="margin-top:8px">${icon('alert-triangle')}<div>${esc(warning)}</div></div>`).join('')}
      ${planBlocked ? `<div class="callout callout-danger" style="margin-top:8px">${icon('x-circle')}<div><strong>偏差过大，流程已阻止。</strong> 优先检查舵机臂齿位、连杆和装配，不要只靠软件 offset 补偿。</div></div>` : ''}`
    }));
  }

  if (offset) {
    const artifacts = [
      artifactRow({ pathValue: offset.backupPath, label: '原始 offset 备份', iconName: 'file-text' }),
      artifactRow({ pathValue: offset.patchPath, label: '候选 offset 补丁', iconName: 'file-text' }),
      artifactRow({ pathValue: offset.applyScriptPath, label: '人工 apply 脚本（agent 不执行）', iconName: 'terminal' })
    ].filter(Boolean).join('');
    pieces.push(card({
      iconName: 'zap',
      tone: 'amber',
      title: '候选 offset 已生成',
      sub: `${offset.layer || 'pose'} 层 · ID${esc(offset.jointId)} · 只生成补丁，不写机器人`,
      tools: '<span class="pill pill-orange">HUMAN APPLY</span>',
      body: `${offsetDiff(offset.currentOffset, offset.candidateOffset)}
        <div class="manual-steps" style="margin-top:14px">
          <div class="manual-step"><span>由你审阅 <code>${esc(fileNameOf(offset.applyScriptPath))}</code>，在机器人上手动运行。</span></div>
          <div class="manual-step"><span>手动重启 BodyHub（或在厂家流程下重新加载 offset）。agent 不会重启。</span></div>
          <div class="manual-step"><span>把关节放回同一参考姿态，再运行 offset 复检并人工目视确认。</span></div>
        </div>
        <div class="result-section"><div class="result-title">${icon('file-text')}生成的文件</div><div class="artifact-list">${artifacts}</div></div>`,
      foot: `${verify ? '' : `<button class="btn btn-secondary btn-sm" data-action="goto-calibration-verify" data-joint="${esc(offset.jointId)}" data-offset="${esc(offset.candidateOffset)}">${icon('refresh')}复检 offset</button>`}<span class="spacer"></span>${offset.reportPath ? reportButton(offset.reportPath) : ''}<span class="faint small">apply 必须由人工完成</span>`
    }));
  }

  if (verify) {
    const ok = verify.matches === true;
    pieces.push(card({
      iconName: ok ? 'shield-check' : 'alert-triangle',
      tone: ok ? 'accent' : 'red',
      title: 'offset 复检',
      sub: `只读比对 ${verify.layer || 'pose'} 层 · ID${esc(verify.jointId)}`,
      tools: `<span class="pill ${ok ? 'pill-ok' : 'pill-fail'}">${ok ? 'MATCH' : 'CHECK'}</span>`,
      body: `<div class="kv">
        <div class="kv-row"><span class="kv-key">当前 offset</span><span class="kv-value mono">${fmtNumber(verify.currentOffset, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">期望 offset</span><span class="kv-value mono">${fmtNumber(verify.expectedOffset, 2)}°</span></div>
        <div class="kv-row"><span class="kv-key">容差</span><span class="kv-value mono">${fmtNumber(verify.tolerance, 2)}°</span></div>
      </div>
      <div class="callout callout-info" style="margin-top:10px">${icon('eye')}<div>offset 数值匹配不等于机械零点正确：仍需人工在参考姿态复测实际角度。</div></div>`
    }));
  }

  if (cal.reportPath || cal.reportMarkdown) {
    pieces.push(card({
      iconName: 'file-text',
      tone: 'blue',
      title: '标定记录',
      sub: cal.reportPath ? esc(cal.reportPath) : '本次标定记录',
      body: cal.reportMarkdown
        ? `<details><summary class="small muted" style="cursor:pointer">展开 Markdown 记录</summary><div class="markdown" style="margin-top:10px">${markdown(cal.reportMarkdown)}</div></details>`
        : '',
      foot: `${cal.reportPath ? reportButton(cal.reportPath) : ''}${cal.reportPath ? copyButton(cal.reportPath) : ''}<span class="spacer"></span><button class="btn btn-ghost btn-sm" data-action="navigate" data-page="calibration">${icon('sliders')}打开标定页</button>`
    }));
  }

  return pieces.join('');
}

export { calibrationCards };
