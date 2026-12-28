import { icon } from '../../icons.js';
import { esc, fmtNumber, fmtRelative } from '../../util.js';
import { modalShell } from './layout.js';

function renderApprovalModal(state, session, plan) {
  const plans = plan.plans || [];
  const ready = plans.filter((item) => item.status === 'ready');
  const safety = plan.safety || null;
  const motion = (safety && safety.motionActions) || [];
  const violations = (safety && safety.violations) || [];
  const blocked = violations.length > 0 || (safety && safety.approved === false);
  const actions = [];
  for (const item of ready) {
    for (const step of item.playbook || []) {
      if (!step.action) continue;
      if (!actions.some((existing) => existing.action === step.action)) {
        actions.push({ action: step.action, note: step.note || '', component: item.title || item.unitId });
      }
    }
  }
  const kbCases = ready.filter((item) => item.caseId);
  const age = Math.max(0, Date.now() - plan.at);

  const actionRows = actions.length
    ? actions.map((item) => `<div class="approval-action">
        ${icon('zap')}
        <div><div class="name">${esc(item.action)}</div><div class="desc">${esc(item.component || '')}${item.note ? ' · ' + esc(item.note) : ''}</div></div>
      </div>`).join('')
    : `<div class="callout callout-warn">${icon('alert-triangle')}<div>计划中没有可执行动作。</div></div>`;

  const kbHtml = kbCases.length
    ? kbCases.map((item) => `<div class="mini-row"><span class="name">${esc(item.caseTitle || item.caseId)}</span><span class="pill pill-kb">score ${fmtNumber(item.score, 2)}</span></div>`).join('')
    : '<div class="faint small">未命中知识库，将由安全阶梯自行尝试。</div>';

  const body = `
    <div class="approval-robot">
      ${icon('robot')}
      <span>${esc(session && session.robot ? session.robot.host : '未连接')}</span>
      <span class="faint">· BodyHub 前置条件由服务端再次检查</span>
      <span class="spacer"></span>
      <span class="pill pill-muted">计划 ${fmtRelative(plan.at)}</span>
    </div>
    ${motion.length
      ? `<div class="callout callout-danger" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>这一步会真正让机器人运动。</strong> 请确认机器人已支撑、动作范围/速度/时长和现场人员，并按下方要求逐次批准、填写立即停止方式。</div></div>`
      : `<div class="callout callout-warn" style="margin-bottom:12px">${icon('alert-triangle')}<div><strong>这一步会真正接触机器人。</strong> 白名单动作不会让关节运动，但会改变机器人上的进程状态。执行前请确认现场安全。</div></div>`}
    <div class="result-title" style="margin-top:0">${icon('zap')}将执行的动作</div>
    <div class="approval-list">${actionRows}</div>
    <div class="kv">
      <div class="kv-row"><span class="kv-key">知识库依据</span><div class="kv-value">${kbHtml}</div></div>
      <div class="kv-row"><span class="kv-key">安全审查</span><span class="kv-value">${safety && safety.approved ? '通过' : '未通过'}${safety && safety.rules ? ` · rules ${String(safety.rules.sha256 || '').slice(0, 10)}` : ''}</span></div>
      <div class="kv-row"><span class="kv-key">计划年龄</span><span class="kv-value">${Math.floor(age / 60000)} 分钟（20 分钟内有效）</span></div>
      <div class="kv-row"><span class="kv-key">复检</span><span class="kv-value">执行后会重新采集证据；复检通过才记为有效经验</span></div>
    </div>
    ${blocked ? `<div class="callout callout-danger" style="margin-top:12px">${icon('x-circle')}<div><strong>安全审查未通过，不能执行。</strong> ${esc(violations.map((item) => `${item.action}：${item.reason}`).join('；') || '存在未授权动作。')}</div></div>` : ''}
    <label class="check-line">
      <input type="checkbox" data-approval="checked" ${blocked ? 'disabled' : ''}>
      <span class="text"><strong>我已阅读并理解上述动作与影响</strong><small>该批准仅对本次计划有效；参数或机器人状态变化后需要重新确认。</small></span>
    </label>
    ${motion.length ? `
      <div class="callout callout-danger" style="margin-top:8px">${icon('alert-triangle')}<div><strong>该计划包含 ${motion.length} 个运动动作。</strong> 必须在现场确认支撑、风险与停止方式，并单独勾选。</div></div>
      <label class="check-line is-motion">
        <input type="checkbox" data-approval="motionAck" ${blocked ? 'disabled' : ''}>
        <span class="text"><strong>我已确认机器人已支撑，现场有人能执行急停</strong><small>运动批准是逐次有效的，上次批准不算本次批准。</small></span>
      </label>
      <div class="field stop-plan">
        <label>立即停止方式 <span class="req">*</span></label>
        <textarea class="textarea" data-approval="stopPlan" placeholder="例如：操作员站在机器人右侧，手按硬件急停；终端前台保持打开可 Ctrl-C。关闭网页/断开 SSH 不算停止。"></textarea>
      </div>
    ` : ''}
    <div class="callout callout-info" style="margin-top:8px">${icon('shield-check')}<div>服务端会再次校验：计划必须在 20 分钟内、机器人地址一致、没有 blocked/violation、且已勾选确认。任何一项不满足都会拒绝执行；本计划只会被消费一次。</div></div>`;

  const foot = `<span class="hint">${actions.length} 个动作 · ${ready.length} 个单元</span>
    <span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-amber" data-action="confirm-approval" data-blocked="${blocked ? 'true' : 'false'}" disabled>${icon('shield-check')}确认执行</button>`;

  return modalShell({
    title: '确认执行修复？',
    sub: '真实执行 · 不是 dry-run',
    iconName: 'zap',
    tone: 'orange',
    body,
    foot,
    wide: true
  });
}

const CONTROL_PHASE = {
  baseline: { title: '批准这次控制读（基线）', desc: '读取 22 个关节的软件缓存角，保存为后续比较基线。' },
  diff: { title: '批准这次控制读（识别）', desc: '再次刷新并读取 22 个关节，比较变化量识别你刚转动的关节。' },
  zero: { title: '批准这次控制读（零点）', desc: '刷新并读取指定关节的软件角度，作为候选 offset 的实际角度。' }
};

function renderControlModal(state, session, pending) {
  const phase = pending && pending.phase ? pending.phase : 'baseline';
  const meta = CONTROL_PHASE[phase] || CONTROL_PHASE.baseline;
  const joint = pending && pending.jointId ? `ID${pending.jointId}` : '指定关节';
  const body = `
    <div class="approval-robot">${icon('robot')}<span>${esc(session && session.robot ? session.robot.host : '未连接')}</span><span class="spacer"></span><span class="pill pill-orange">${esc(phase)}</span></div>
    <div class="callout callout-warn">${icon('alert-triangle')}<div><strong>控制读会短暂占用 BodyHub 状态机。</strong> 只执行 <code>StateJump setStatus → reset</code> 触发 ReadJointValue 刷新，不发布运动、不改扭矩、不写 offset、不重启节点。</div></div>
    <div class="kv" style="margin-top:12px">
      <div class="kv-row"><span class="kv-key">本次阶段</span><span class="kv-value">${esc(meta.desc)}</span></div>
      <div class="kv-row"><span class="kv-key">目标关节</span><span class="kv-value mono">${esc(joint)}</span></div>
      <div class="kv-row"><span class="kv-key">前置条件</span><span class="kv-value">机器人已支撑 · BodyHub <code>preReady</code> · <code>masterID=0</code></span></div>
      <div class="kv-row"><span class="kv-key">退出保护</span><span class="kv-value">脚本 trap 确保 reset；结束后检查状态回到 preReady、masterID=0</span></div>
      <div class="kv-row"><span class="kv-key">立即停止</span><span class="kv-value">硬件急停/断电优先；前台终端 Ctrl-C。关闭网页或断开 SSH <strong>不算</strong>停止。</span></div>
    </div>
    <div class="callout callout-danger" style="margin-top:12px">${icon('x-circle')}<div>如果读取失败、状态机未释放，或机器人不在 preReady，立即停止，不要继续标定。本次批准只对这一个阶段有效。</div></div>
    <label class="check-line is-motion" style="margin-top:4px">
      <input type="checkbox" data-control="checked">
      <span class="text"><strong>我确认机器人已支撑、现场安全，并批准这一次控制读</strong><small>不运动、不改扭矩；只是刷新并读取关节角。</small></span>
    </label>`;
  const foot = `<span class="hint">只读刷新，不是运动</span><span class="spacer"></span>
    <button class="btn btn-secondary" data-action="close-overlay">取消</button>
    <button class="btn btn-amber" data-action="confirm-control" disabled>${icon('lock')}批准并读取</button>`;
  return modalShell({
    title: meta.title,
    sub: '逐次批准 · 仅本次有效',
    iconName: 'lock',
    tone: 'orange',
    body,
    foot
  });
}

export { renderApprovalModal, renderControlModal };
