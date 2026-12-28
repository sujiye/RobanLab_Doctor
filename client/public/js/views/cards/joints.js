import { icon } from '../../icons.js';
import { esc, fmtNumber } from '../../util.js';

const JOINT_STATUS = {
  baseline_saved: { title: '基线已保存', tone: 'ok', text: '22 个关节的软件缓存角已记录。现在请手动大幅转动一个关节，其他关节保持不动。' },
  identified: { title: '已识别关节', tone: 'ok', text: '按变化量最大的关节作为候选。请确认后，把它手动放到正确零点。' },
  ambiguous: { title: '无法唯一识别', tone: 'warn', text: '多个关节同时变化。请只转动一个关节，或重新做 baseline。' },
  no_clear_motion: { title: '没有明显变化', tone: 'warn', text: '最大变化小于 1.5°。确认关节已解锁/可自由转动，并再大幅转动一次。' },
  need_baseline: { title: '需要先做 baseline', tone: 'warn', text: '还没有基线数据，先读取一次 22 个关节。' },
  zero_captured: { title: '零点角度已读取', tone: 'ok', text: '可以把 zeroAngle 作为实际角度，生成候选 offset。' },
  blocked: { title: '控制读被阻止', tone: 'fail', text: '缺少用户批准或安全前置条件不满足。' },
  release_failed: { title: '状态机未释放', tone: 'fail', text: '立即停止，人工确认 BodyHub 状态后再决定是否继续。' },
  refresh_failed: { title: '刷新读取失败', tone: 'fail', text: '本次控制读失败，不要继续标定。' }
};

function jointCards(result) {
  const data = result.jointIdentify;
  if (!data) return '';
  const status = data.status || 'unknown';
  const meta = JOINT_STATUS[status] || { title: status, tone: 'warn', text: data.message || '' };
  const candidates = data.candidates || [];
  const values = data.values || [];
  const maxDelta = Math.max(...candidates.map((item) => Math.abs(Number(item.delta) || 0)), 1);

  const candidateRows = candidates.length
    ? `<div class="delta-list">${candidates.map((item, index) => `
        <div class="delta-row">
          <span class="delta-id mono">ID${esc(item.jointId)}</span>
          <span class="delta-bar"><span style="width:${Math.max(2, (Math.abs(item.delta) / maxDelta) * 100)}%"></span></span>
          <span class="delta-val mono">${Number(item.delta) > 0 ? '+' : ''}${fmtNumber(item.delta, 2)}°</span>
          ${index === 0 ? '<span class="pill pill-accent">TOP</span>' : ''}
        </div>`).join('')}</div>`
    : '';

  const valueGrid = values.length
    ? `<div class="joint-values">${values.map((value, index) => `<div class="joint-value"><span class="id">${index + 1}</span><span class="deg">${fmtNumber(value, 1)}°</span></div>`).join('')}</div>`
    : '';

  const zeroBlock = status === 'zero_captured'
    ? `<div class="offset-diff" style="margin-top:12px">
        <div class="offset-value"><div class="label">软件角度 zeroAngle</div><div class="num">${fmtNumber(data.zeroAngle, 2)}<small>°</small></div></div>
        <div class="offset-arrow">${icon('arrow-right')}</div>
        <div class="offset-value new"><div class="label">建议修正量（sign=-1）</div><div class="num">${fmtNumber(-Number(data.zeroAngle), 2)}<small>°</small></div></div>
      </div>`
    : '';

  const buttons = [];
  if (status === 'baseline_saved') {
    buttons.push(`<button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="diff">${icon('refresh')}读取并识别关节</button>`);
  } else if (status === 'identified') {
    buttons.push(`<button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="zero" data-joint="${esc(data.jointId)}">${icon('circle-dot')}读取 ID${esc(data.jointId)} 零点</button>`);
  } else if (status === 'zero_captured') {
    buttons.push(`<button class="btn btn-amber btn-sm" data-action="identify-to-calibration" data-joint="${esc(data.jointId)}" data-angle="${esc(data.zeroAngle)}">${icon('sliders')}用此角度生成 offset</button>`);
  } else if (['ambiguous', 'no_clear_motion', 'need_baseline', 'refresh_failed'].includes(status)) {
    buttons.push(`<button class="btn btn-secondary btn-sm" data-action="identify-run" data-phase="baseline">${icon('refresh')}重新 baseline</button>`);
    buttons.push(`<button class="btn btn-primary btn-sm" data-action="identify-run" data-phase="diff">${icon('activity')}再识别一次</button>`);
  }

  return `<section class="card">
    <div class="card-head">
      <div class="card-icon ${meta.tone === 'fail' ? 'red' : meta.tone === 'warn' ? 'orange' : 'accent'}">${icon(meta.tone === 'fail' ? 'x-circle' : meta.tone === 'warn' ? 'alert-triangle' : 'cpu')}</div>
      <div class="card-head-text">
        <div class="card-title">关节 ID 识别 · ${esc(meta.title)}</div>
        <div class="card-sub">控制读：StateJump setStatus → reset · 不运动、不改扭矩</div>
      </div>
      <div class="card-tools"><span class="pill ${meta.tone === 'fail' ? 'pill-fail' : meta.tone === 'warn' ? 'pill-warn' : 'pill-ok'}">${esc(status)}</span></div>
    </div>
    <div class="card-body">
      <div class="callout ${meta.tone === 'fail' ? 'callout-danger' : meta.tone === 'warn' ? 'callout-warn' : 'callout-info'}">${icon(meta.tone === 'fail' ? 'x-circle' : 'info')}<div>${esc(data.message || meta.text)}</div></div>
      ${candidateRows ? `<div class="result-section"><div class="result-title">${icon('activity')}变化量前 5 名</div>${candidateRows}</div>` : ''}
      ${zeroBlock}
      ${valueGrid ? `<details class="result-section"><summary class="small muted" style="cursor:pointer">查看本次读到的 ${values.length} 个关节角</summary>${valueGrid}</details>` : ''}
      ${buttons.length ? `<div class="plan-action-row" style="margin-top:12px">${buttons.join('')}</div>` : ''}
    </div>
    <div class="card-caption">控制读会短暂占用 BodyHub 状态机并立即 reset；每次读取都需要在弹窗中逐次批准。失败时不要继续标定。</div>
  </section>`;
}

export { jointCards };
