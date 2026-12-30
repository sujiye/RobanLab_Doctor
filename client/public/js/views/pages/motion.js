import { icon } from '../../icons.js';
import { esc, fmtDateTime } from '../../util.js';
import { pageHeader, skeletonRows } from './layout.js';

const SUPPORT_MODES = [
  ['ground_then_suspended', '先平地后吊挂（默认）'],
  ['suspended', '全程吊挂悬空'],
  ['standing', '平地站立（双足支撑防跌）']
];

const SUSPENSION_LABELS = {
  dynamicLoadApproved: '动态载荷已评估批准',
  anchorInspected: '吊点/吊带已检查可靠',
  legClearance: '腿部全行程净空确认',
  cablesClear: '线缆无缠绕/拉扯',
  stableSuspension: '悬吊稳定无晃动',
  supervisorAndEmergencyStop: '现场监护人与急停就绪',
  suspendedOnly: '确认全程悬空且不触地'
};

const LIFECYCLE_LABEL = {
  draft: '草案',
  simulation_checked: '仿真已验证',
  hardware_approved: '实机已批准',
  enabled: '已启用'
};

function asList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) return [value];
  return [];
}

function pill(text, tone = 'muted') {
  return `<span class="pill pill-${tone}">${esc(text)}</span>`;
}

function lifecycleTone(lifecycle) {
  if (lifecycle === 'enabled' || lifecycle === 'hardware_approved') return 'ok';
  if (lifecycle === 'simulation_checked') return 'accent';
  return 'warn';
}

function jointList(ids, limit = 22) {
  const list = (ids || []).slice(0, limit);
  return list.length ? list.map((id) => `J${id}`).join('、') : '无';
}

function renderFaultResult(m) {
  const draft = m.faultDraft;
  if (!draft) return '';
  const resolved = draft.resolvedJointIds || [];
  const merged = draft.mergedDisabledJointIds || resolved;
  const excluded = draft.excluded || [];
  const unmatched = draft.unmatched || [];
  const ambiguous = draft.ambiguous || [];
  const disagreements = draft.disagreements || [];
  const candidateIds = [];
  for (const item of [...ambiguous, ...disagreements]) {
    for (const c of (item.candidates || [])) {
      if (c && Number.isInteger(Number(c.id)) && !candidateIds.includes(Number(c.id))) candidateIds.push(Number(c.id));
    }
  }
  const tone = draft.needsClarification ? 'warn' : 'info';
  return `<div class="callout callout-${tone}" style="margin-top:10px">
    <div>
      <strong>解析结果：${esc(draft.status || (draft.needsClarification ? '需人工确认' : '待确认'))}</strong>
      ${draft.source ? ` · 来源 ${esc(draft.source)}${draft.llmUsed ? '（DeepSeek 语义复核）' : ''}` : ''}
      ${draft.llmSummary ? `<div class="small" style="margin-top:4px">语义复核：${esc(draft.llmSummary)}</div>` : ''}
      <div style="margin-top:6px">已识别故障关节：<strong>${esc(jointList(resolved))}</strong> · 合并后台账/会话隔离：<strong>${esc(jointList(merged))}</strong></div>
      ${excluded.length ? `<div class="small" style="margin-top:4px">正常/排除片段：${esc(excluded.join('；'))}</div>` : ''}
      ${ambiguous.length ? `<div class="small" style="margin-top:4px">歧义需澄清：${ambiguous.map((a) => esc(a.question || JSON.stringify(a))).join('；')}</div>` : ''}
      ${disagreements.length ? `<div class="small" style="margin-top:4px">规则与模型分歧：${disagreements.map((d) => esc(`${d.clause || ''}（${(d.candidates || []).map((c) => `J${c.id} ${c.plainName || ''}`).join(' / ')}）`)).join('；')}</div>` : ''}
      ${unmatched.length ? `<div class="small" style="margin-top:4px">未识别片段：${esc(unmatched.join('、'))}</div>` : ''}
      ${draft.poseCheckRequired ? `<div class="small" style="margin-top:4px">动作/姿态现象：建议同时核对相关关节零位或姿态。</div>` : ''}
      ${candidateIds.length ? `<div style="margin-top:6px">候选关节（点击加入隔离清单）：
        ${candidateIds.map((id) => `<button class="btn btn-outline btn-xs" data-action="motion-add-joint" data-joint="${id}" style="margin:2px">+ J${id}</button>`).join('')}
      </div>` : ''}
    </div>
  </div>`;
}

function renderPlan(m) {
  const plan = m.plan;
  if (m.planning) return `<div class="small faint" style="margin-top:8px">${icon('loader', 'spin')} 正在生成标准/降级验机队列…</div>`;
  if (m.planError) return `<div class="callout callout-danger" style="margin-top:8px"><div>${esc(m.planError)}</div></div>`;
  if (!plan) return '';
  const steps = plan.steps || [];
  const manual = plan.manualOrRepair || [];
  const blocked = plan.blockedInCurrentMode || [];
  return `<div style="margin-top:10px">
    <div class="small" style="margin-bottom:6px">
      ${pill(`队列 ${steps.length} 步`, 'accent')}
      ${pill(`隔离 ${(plan.disabledJointIds || []).length} 关节`, (plan.disabledJointIds || []).length ? 'warn' : 'muted')}
      ${pill(`支撑模式 ${plan.supportMode || m.supportMode}`, 'muted')}
      ${plan.inspectionId ? `<span class="mono faint">inspection ${esc(plan.inspectionId)}</span>` : ''}
    </div>
    ${steps.length ? `<div class="motion-step-list">${steps.map((step) => `<div class="motion-step-row" style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--line)">
      <div class="motion-step-no" style="min-width:22px;font-family:var(--mono);font-weight:700;color:var(--muted)">${esc(step.stepNo)}</div>
      <div style="flex:1;min-width:0">
        <div><strong>${esc(step.testId)}</strong> ${step.title ? esc(step.title) : ''} ${step.requiresSuspension ? pill('需吊挂', 'warn') : ''} ${step.clearanceNotice ? pill('注意净空', 'warn') : ''}</div>
        <div class="small faint">关节 ${esc(jointList(step.jointIds || step.testedJointIds || []))}${step.reason ? ` · ${esc(step.reason)}` : ''}${step.clearanceNotice ? ` · ${esc(step.clearanceNotice)}` : ''}</div>
      </div>
      <button class="btn btn-secondary btn-sm" data-action="motion-select-case" data-case="${esc(step.testId)}">预演</button>
    </div>`).join('')}</div>` : `<div class="callout callout-warn"><div>当前条件下没有可自动执行的验机步骤，请人工处理或报修换机。</div></div>`}
    ${blocked.length ? `<div class="small" style="margin-top:8px"><strong>需先切换支撑模式：</strong>${blocked.map((b) => esc(b.testId || b)).join('、')}</div>` : ''}
    ${manual.length ? `<div class="small" style="margin-top:6px"><strong>人工/报修建议 ${manual.length} 项：</strong>${manual.slice(0, 8).map((item) => esc(`${item.jointId ? `J${item.jointId} ` : ''}${item.reason || item.title || ''}`)).join('；')}</div>` : ''}
  </div>`;
}

const DEFAULT_CATALOG_GROUPS = [
  { key: 'primary', label: '标准验机', count: 5 },
  { key: 'degraded_arm', label: '手臂降级', count: 8 },
  { key: 'degraded_leg', label: '腿部降级', count: 14 },
  { key: 'single_upper', label: '上肢单轴', count: 10 }
];

function renderCaseList(m, cases, catalogGroups) {
  const selected = m.selectedCaseId;
  const legacy = !(catalogGroups && catalogGroups.length) && cases.length > 0;
  const groups = legacy
    ? [{ key: 'all', label: '全部用例', count: cases.length }]
    : ((catalogGroups && catalogGroups.length) ? catalogGroups : DEFAULT_CATALOG_GROUPS);
  const currentGroup = legacy
    ? 'all'
    : (groups.some((g) => g.key === m.catalogGroup) ? m.catalogGroup : groups[0].key);
  const visibleCases = legacy || currentGroup === 'all'
    ? cases
    : cases.filter((item) => (item.catalogGroup || 'primary') === currentGroup);
  return `<div>
    ${legacy ? '<div class="callout callout-warn" style="margin-bottom:8px"><div>当前连接的本地后端仍是旧版目录，请重启 <code>node client/server.js</code> 后刷新页面。</div></div>' : ''}
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
      ${groups.map((g) => `<button class="btn ${currentGroup === g.key ? 'btn-primary' : 'btn-outline'} btn-xs" data-action="motion-filter-group" data-group="${esc(g.key)}">${esc(g.label)} (${esc(g.count)})</button>`).join('')}
    </div>
    ${!legacy && currentGroup === 'primary' ? '<div class="small faint" style="margin-bottom:6px">日常全检仅需前 4 项（约 115s，覆盖 22/22 轴）；第 5 项悬空大行程屈伸为专项用例，平时一般不用跑。</div>' : ''}
    <div class="motion-case-list" style="max-height:290px;overflow:auto;border:1px solid var(--line)">
      ${visibleCases.map((item) => {
        const active = item.testId === selected;
        return `<button class="motion-case-row ${active ? 'is-active' : ''}" data-action="motion-select-case" data-case="${esc(item.testId)}" style="display:flex;width:100%;gap:8px;align-items:flex-start;text-align:left;padding:8px 9px;border:0;border-bottom:1px solid var(--line);background:${active ? 'var(--surface-2)' : 'transparent'};cursor:pointer">
          <div style="min-width:170px">
            <div class="mono" style="font-weight:700">${esc(item.testId)}</div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px">
              ${item.requiresSuspension ? pill('悬空', 'warn') : pill('平地', 'ok')}
              ${item.isSuspendedSpecial ? pill('悬空专项', 'muted') : ''}
            </div>
          </div>
          <div style="flex:1;min-width:0">
            <div class="small">${esc(item.note || item.title || '')}</div>
            ${item.usageHint ? `<div class="small" style="color:var(--amber, #b45309);margin-top:2px">${esc(item.usageHint)}</div>` : ''}
            <div class="small faint mono" style="margin-top:2px">J${(item.testedJointIds || item.jointIds || []).join(', J')}${item.speedSummary ? ' · ' + esc(item.speedSummary) : ''}${item.durationSec != null ? ' · ' + esc(item.durationSec) + 's' : ''}</div>
          </div>
          ${pill(LIFECYCLE_LABEL[item.lifecycle] || item.lifecycle || '未知', lifecycleTone(item.lifecycle))}
        </button>`;
      }).join('')}
    </div>
  </div>`;
}

function renderCasePreview(m) {
  if (m.caseLoading) return `<div class="small faint">${icon('loader', 'spin')} 正在加载用例预演轨迹…</div>`;
  const c = m.casePreview;
  if (!c) return `<div class="small faint">选择左侧用例查看预演参数、轨迹帧与观察清单。</div>`;
  const tc = c.testCase || {};
  const frames = c.schematicFrames || [];
  const phases = c.phaseTimeline || [];
  return `<div class="motion-case-preview">
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <strong class="mono" style="font-size:16px">${esc(tc.testId)}</strong>
      ${pill(LIFECYCLE_LABEL[tc.lifecycle] || tc.lifecycle || '未知', lifecycleTone(tc.lifecycle))}
      ${tc.requiresSuspension ? pill('需要悬吊/吊挂', 'warn') : pill('平地/站立可测', 'info')}
      ${tc.allowCommissioning ? pill('允许调试验证', 'accent') : ''}
      ${pill(`模式 ${tc.mode || '—'}`, 'muted')}
    </div>
    <div class="small" style="line-height:1.9">
      ${tc.usageHint ? `<div class="callout callout-warn" style="margin-bottom:6px"><div>${esc(tc.usageHint)}</div></div>` : ''}
      <div>目标关节：<strong>${esc(jointList(tc.jointIds || c.testedJointIds || []))}</strong>${(c.supportJointIds || []).length ? ` · 支撑/关联关节 ${esc(jointList(c.supportJointIds))}` : ''}</div>
      <div>支撑条件：${esc(tc.supportProfile || '—')} · 轨迹帧 ${frames.length} · 计划采样 ${((c.plan && c.plan.samples) || []).length} · 超时 ${esc((c.plan && c.plan.timeoutSec) || '—')}s</div>
      ${tc.trajectorySpec ? `<div>默认幅度 ${esc(tc.trajectorySpec.amplitudeDeg ?? '—')}° · 最高速度 ${esc(tc.trajectorySpec.maxSpeedDegPerSec ?? '—')}°/s${tc.trajectorySpec.scale ? ` · 默认缩放 ${esc(tc.trajectorySpec.scale)}` : ''}</div>` : ''}
      ${c.trajectoryHash ? `<div class="mono faint">hash ${esc(String(c.trajectoryHash).slice(0, 24))}…</div>` : ''}
      ${phases.length ? `<div style="margin-top:4px">阶段：${phases.map((p) => esc(p.label || p.id || p[0] || JSON.stringify(p))).join(' → ')}</div>` : ''}
    </div>
    ${c.warning ? `<div class="callout callout-warn" style="margin-top:8px"><div>${esc(c.warning)}</div></div>` : ''}
    ${asList(c.stopInstructions).length ? `<div class="callout callout-info" style="margin-top:8px"><div><strong>立即停止方式：</strong>${esc(asList(c.stopInstructions).join('；'))}</div></div>` : ''}
    ${(tc.observationChecklist || []).length ? `<div class="small" style="margin-top:8px"><strong>现场肉眼观察清单：</strong><ul style="margin:4px 0 0 18px">${tc.observationChecklist.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${(c.recommendedAlternatives || []).length ? `<div class="small" style="margin-top:6px">命中隔离关节时的替代用例：${c.recommendedAlternatives.map((a) => esc(a.testId || a)).join('、')}</div>` : ''}
  </div>`;
}

function renderPrepared(m) {
  const p = m.prepared;
  if (m.preparing) return `<div class="small faint">${icon('loader', 'spin')} 正在生成预演计划…</div>`;
  if (m.prepareError) return `<div class="callout callout-danger" style="margin-top:8px"><div>${esc(m.prepareError)}</div></div>`;
  if (!p) return '';
  const a = m.approval || {};
  const tc = p.testCase || {};
  const suspensionKeys = p.suspensionKeys || (m.registry && m.registry.suspensionKeys) || [];
  const needsSuspension = tc.requiresSuspension === true || (tc.jointIds || []).some((id) => id <= 12) || tc.supportProfile === 'approved_dynamic_suspension';
  const ready = MOTION_READY(a);
  return `<div class="panel" style="margin-top:12px">
    <div class="panel-head">${icon('sliders')}<div><div class="panel-title">预演计划已就绪 · ${esc(tc.testId)}</div><div class="panel-sub">一次性计划（20 分钟内有效）· 执行前必须完成逐次人工审批</div></div></div>
    <div class="panel-body">
      <div class="small" style="line-height:1.85">
        <div>计划 ID：<span class="mono">${esc(p.motionPlanId)}</span> · 模式 <strong>${esc(p.mode)}</strong> ${p.mode === 'simulate' ? '（仿真，不动机器人）' : '（远端真机）'}</div>
        <div>轨迹哈希：<span class="mono">${esc(p.trajectoryHash)}</span></div>
        <div>隔离关节：${esc(jointList(m.selectedJoints))} · 采样 ${((p.plan && p.plan.samples) || []).length} · 轨迹帧 ${(p.schematicFrames || []).length}</div>
        ${p.warning ? `<div class="callout callout-warn" style="margin-top:6px"><div>${esc(p.warning)}</div></div>` : ''}
        ${asList(p.stopInstructions).length ? `<div class="callout callout-info" style="margin-top:6px"><div><strong>立即停止方式：</strong>${esc(asList(p.stopInstructions).join('；'))}</div></div>` : ''}
      </div>
      <div style="margin-top:10px;display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:6px 14px">
        ${[
          ['confirm', '确认执行本用例'],
          ['motionApproved', '批准本次运动（逐次审批）'],
          ['previewConfirmed', '已核对预演轨迹与现场净空'],
          ['operatorPresent', '现场操作员在场监护'],
          ['workspaceClear', '工作区清空、人员远离运动范围'],
          ['supportConfirmed', '支撑/防跌/吊挂条件已确认']
        ].map(([key, label]) => `<label class="check-line"><input type="checkbox" data-motion-approval="${key}" ${a[key] ? 'checked' : ''}><span class="text"><strong>${label}</strong></span></label>`).join('')}
        ${m.mode === 'remote' && tc.lifecycle !== 'hardware_approved' && tc.lifecycle !== 'enabled' ? `<label class="check-line"><input type="checkbox" data-motion-approval="commissioningApproved" ${a.commissioningApproved ? 'checked' : ''}><span class="text"><strong>调试/验证批准（commissioningApproved）</strong><small>仅 simulation_checked 且允许调试的用例需要</small></span></label>` : ''}
      </div>
      <div class="field" style="margin-top:10px">
        <label>立即停止方式（必填，例如：松开急停并断开电源 / 现场人员扶稳后停止脚本）</label>
        <textarea class="textarea" rows="2" data-motion-field="stopPlan" placeholder="写出本现场可立即执行的停止方式">${esc(a.stopPlan || '')}</textarea>
      </div>
      ${needsSuspension ? `<details style="margin-top:10px" ${suspensionKeys.some((k) => a.suspension && a.suspension[k]) ? 'open' : ''}>
        <summary class="small"><strong>吊挂/悬空安全清单（本用例涉及吊挂或腿部，需逐项勾选）</strong></summary>
        <div style="margin-top:6px;display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:4px 12px">
          ${suspensionKeys.map((key) => `<label class="check-line"><input type="checkbox" data-motion-suspension="${key}" ${a.suspension && a.suspension[key] ? 'checked' : ''}><span class="text"><strong>${esc(SUSPENSION_LABELS[key] || key)}</strong></span></label>`).join('')}
        </div>
      </details>` : ''}
      <div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-primary btn-sm" data-action="motion-execute" ${!ready || m.executing ? 'disabled' : ''}>${m.executing ? '执行中…' : icon('play') + '执行运动测试'}</button>
        <span class="small faint">${ready ? '审批信息完整。' : '请先勾选全部审批项并填写立即停止方式。'}</span>
      </div>
      ${m.executeError ? `<div class="callout callout-danger" style="margin-top:8px"><div>${esc(m.executeError)}</div></div>` : ''}
    </div>
  </div>`;
}

function MOTION_READY(a) {
  return Boolean(a && a.confirm && a.motionApproved && a.previewConfirmed && a.operatorPresent
    && a.workspaceClear && a.supportConfirmed && String(a.stopPlan || '').trim().length > 0);
}

function renderRecord(m) {
  const rec = m.record;
  if (!rec) return '';
  const ev = rec.evaluation || {};
  const o = m.observation || {};
  const obsSelect = (key, label) => {
    const value = o[key];
    return `<div class="field"><label>${esc(label)}</label>
      <select class="select" data-motion-obs="${key}">
        <option value="" ${value === null || value === undefined ? 'selected' : ''}>未确认</option>
        <option value="true" ${value === true ? 'selected' : ''}>是 / 符合</option>
        <option value="false" ${value === false ? 'selected' : ''}>否 / 不符合</option>
      </select>
    </div>`;
  };
  const joints = ev.joints || [];
  return `<div class="panel" style="margin-top:12px">
    <div class="panel-head">${icon('activity')}<div><div class="panel-title">运动测试结果与人工观察</div><div class="panel-sub">${esc(rec.testId || '')} · ${esc(rec.mode || '')} · ${esc(rec.executionId || '')}</div></div></div>
    <div class="panel-body">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        ${pill(`verdict ${ev.verdict || 'inconclusive'}`, ev.verdict === 'pass' ? 'ok' : ev.verdict === 'abnormal' ? 'fail' : 'warn')}
        ${pill(`triage ${ev.triage || 'insufficient_evidence'}`, 'muted')}
        ${ev.softwareStatus ? pill(`software ${ev.softwareStatus}`, 'info') : ''}
        ${rec.stoppedSafely === false ? pill('未安全停止', 'fail') : ''}
      </div>
      ${(ev.reasons || []).length ? `<div class="small" style="margin-top:6px">${esc(ev.reasons.join('；'))}</div>` : ''}
      ${(rec.result && rec.result.errors && rec.result.errors.length) ? `<div class="callout callout-danger" style="margin-top:8px"><div>执行错误：${esc(rec.result.errors.map((e) => e.code || e.message || JSON.stringify(e)).join('；'))}</div></div>` : ''}
      ${joints.length ? `<div class="table-wrap" style="margin-top:10px"><table class="table"><thead><tr><th>关节</th><th>质量</th><th>跟踪误差</th><th>端点/保持/回位</th><th>响应延迟</th><th>判定</th></tr></thead><tbody>
        ${joints.map((j) => `<tr><td>J${esc(j.id)}</td><td>${esc(j.dataQuality || '—')}</td><td>${j.maxAbsErrorDeg != null ? esc(Number(j.maxAbsErrorDeg).toFixed(2) + '°') : '—'}</td><td>${[j.endpointErrorDeg, j.holdDriftDeg, j.returnErrorDeg].map((v) => v != null ? esc(Number(v).toFixed(2) + '°') : '—').join(' / ')}</td><td>${j.responseDelayMs != null ? esc(Math.round(j.responseDelayMs) + 'ms') : '—'}</td><td>${j.withinThresholds === true ? pill('正常', 'ok') : j.withinThresholds === false ? pill('超限', 'fail') : pill('不足', 'warn')}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
      <div style="margin-top:12px;border-top:1px solid var(--line);padding-top:10px">
        <div class="small" style="margin-bottom:6px"><strong>现场肉眼观察回填</strong>（仿真/软件缓存不能独立证明机械状态；观察后重新评估）</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px 12px">
          ${obsSelect('physicalMotionMatchesPreview', '实际运动符合预演')}
          ${obsSelect('directionCorrect', '运动方向正确')}
          ${obsSelect('visiblePoseOffset', '可见姿态偏移/回零偏差')}
          ${obsSelect('unusualNoiseOrSlip', '异响、打滑或抖动')}
          ${obsSelect('inabilityToHold', '无法保持姿态/下垂')}
        </div>
        <div class="field" style="margin-top:8px"><label>观察备注</label>
          <textarea class="textarea" rows="2" data-motion-field="obsNotes" placeholder="现场观察补充说明（最多 2000 字）">${esc(o.notes || '')}</textarea>
        </div>
        <div style="margin-top:8px;display:flex;gap:8px;align-items:center">
          <button class="btn btn-primary btn-sm" data-action="motion-observe" ${m.observing ? 'disabled' : ''}>${m.observing ? '提交中…' : '提交人工观察并评估'}</button>
          ${m.observeError ? `<span class="small" style="color:var(--red)">${esc(m.observeError)}</span>` : ''}
        </div>
      </div>
    </div>
  </div>`;
}

function renderExecutions(m) {
  const list = m.executions || [];
  const persisted = m.persistedExecutions || [];
  if (!list.length && !persisted.length) return '';
  return `<div class="panel" style="margin-top:12px">
    <div class="panel-head">${icon('clock')}<div><div class="panel-title">本会话运动记录</div><div class="panel-sub">会话记录 ${list.length} 条 · 台账持久化历史 ${persisted.length} 条</div></div></div>
    <div class="panel-body">
      ${list.map((rec) => `<button class="motion-exec-row" data-action="motion-load-execution" data-id="${esc(rec.executionId)}" style="display:flex;width:100%;gap:8px;align-items:center;text-align:left;padding:6px 0;border:0;border-bottom:1px solid var(--line);background:transparent;cursor:pointer">
        <span class="mono small">${esc(String(rec.executionId || '').slice(0, 8))}</span>
        <strong class="mono small">${esc(rec.testId || '')}</strong>
        <span class="small faint">${esc(rec.mode || '')}</span>
        <span class="spacer" style="flex:1"></span>
        ${pill(`${(rec.evaluation && rec.evaluation.verdict) || '—'} / ${(rec.evaluation && rec.evaluation.triage) || '—'}`, (rec.evaluation && rec.evaluation.verdict) === 'pass' ? 'ok' : 'warn')}
      </button>`).join('') || '<div class="small faint">本会话暂无运动记录</div>'}
      ${persisted.length ? `<div class="small faint" style="margin-top:8px">另有过往持久化记录 ${persisted.length} 条（可在单机验收报告中查看）。</div>` : ''}
    </div>
  </div>`;
}

function renderMotionPage(state) {
  const m = state.motion;
  const reg = m.registry;
  const header = pageHeader({
    kicker: 'MOTION TEST',
    title: '运动测试',
    desc: '22 关节标准运动用例、自然语言故障关节申报、降级验机队列、预演与逐次审批执行。仿真和软件缓存不能独立证明机械状态。',
    actions: `<button class="btn btn-secondary btn-sm" data-action="motion-refresh">${icon('refresh')}刷新目录</button>`
  });
  if (!reg) {
    return `<div class="page">${header}
      ${m.loading ? skeletonRows(6) : `<div class="empty"><div class="empty-icon">${icon('activity')}</div><div class="empty-title">运动测试目录未能加载</div><div class="empty-text">${esc(m.error || '请确认本地服务已启动，然后刷新。')}</div></div>`}
    </div>`;
  }
  const cases = reg.cases || [];
  const joints = reg.joints || [];
  const selectedJoints = new Set(m.selectedJoints || []);
  const counts = {
    approved: cases.filter((c) => ['hardware_approved', 'enabled'].includes(c.lifecycle)).length,
    sim: cases.filter((c) => c.lifecycle === 'simulation_checked').length,
    draft: cases.filter((c) => c.lifecycle === 'draft').length
  };
  const symptomCatalog = reg.symptomCatalog || [];
  const selectedCase = cases.find((c) => c.testId === m.selectedCaseId);
  return `<div class="page">
    ${header}
    <div class="kb-stats" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
      <div class="stat-tile"><div class="label">关节</div><div class="value">${joints.length}</div><div class="sub">J1–J22 映射</div></div>
      <div class="stat-tile"><div class="label">公开目录用例</div><div class="value">${cases.length}</div><div class="sub">5 项标准验机 · 其余按需降级</div></div>
      <div class="stat-tile"><div class="label">隔离关节</div><div class="value">${selectedJoints.size}</div><div class="sub">${selectedJoints.size ? esc(jointList([...selectedJoints].sort((a, b) => a - b))) : '全健康'}</div></div>
      <div class="stat-tile"><div class="label">支撑模式</div><div class="value">${(SUPPORT_MODES || []).length}</div><div class="sub">${esc(SUPPORT_MODES.find(([k]) => k === m.supportMode)?.[1] || m.supportMode)}</div></div>
    </div>

    <div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('message')}<div><div class="panel-title">自然语言故障申报</div><div class="panel-sub">本地规则优先 + DeepSeek 按需语义复核 · 只读解析，不修改台账</div></div></div>
      <div class="panel-body">
        ${symptomCatalog.length ? `<div class="small faint" style="margin-bottom:8px">通俗动作速选：
          ${symptomCatalog.slice(0, 12).map((sym) => `<button class="btn btn-outline btn-xs" data-action="motion-fill-symptom" data-text="${esc(sym.text || sym.label || '')}" style="margin:2px">${esc(sym.label || sym.text || '')}</button>`).join('')}
        </div>` : ''}
        <div class="field">
          <label>学生/用户描述（例如：右胳膊平举抬不起来，左膝盖弯不了）</label>
          <textarea class="textarea" rows="2" data-motion-field="faultText" placeholder="用自然语言描述哪个部位、做什么动作时异常…">${esc(m.faultText || '')}</textarea>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-top:8px">
          <div class="field" style="min-width:170px"><label>语义复核</label>
            <select class="select" data-motion-field="faultLlmMode">
              ${[['auto', '自动（规则优先，必要时 DeepSeek）'], ['always', '总是使用 DeepSeek 复核'], ['off', '仅本地规则']].map(([v, t]) => `<option value="${v}" ${m.faultLlmMode === v ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>
          <div class="field" style="min-width:190px"><label>支撑模式</label>
            <select class="select" data-motion-field="supportMode">
              ${SUPPORT_MODES.map(([v, t]) => `<option value="${v}" ${m.supportMode === v ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" data-action="motion-parse" ${m.faultParsing ? 'disabled' : ''}>${m.faultParsing ? '解析中…' : icon('search') + '解析故障关节'}</button>
          <button class="btn btn-secondary btn-sm" data-action="motion-confirm" ${m.confirming ? 'disabled' : ''}>${m.confirming ? '确认中…' : '确认隔离清单并生成方案'}</button>
        </div>
        ${m.faultError ? `<div class="callout callout-danger" style="margin-top:8px"><div>${esc(m.faultError)}</div></div>` : ''}
        ${renderFaultResult(m)}
      </div>
    </div>

    <div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('sliders')}<div><div class="panel-title">故障关节隔离与验机方案</div><div class="panel-sub">点击关节切换隔离状态；确认后在当前会话临时生效（可选写入台账）</div></div></div>
      <div class="panel-body">
        <div class="motion-joint-grid" style="display:grid;grid-template-columns:repeat(11,minmax(0,1fr));gap:5px">
          ${(joints.length ? joints : Array.from({ length: 22 }, (_, i) => ({ id: i + 1 }))).map((j) => {
            const id = Number(j.id);
            const active = selectedJoints.has(id);
            return `<button class="joint-btn ${active ? 'is-active' : ''}" data-action="motion-toggle-joint" data-joint="${id}" title="${esc(j.name || ('J' + id))}" style="padding:5px 0;font-family:var(--mono);font-size:11px;border:1px solid ${active ? 'var(--red)' : 'var(--line)'};background:${active ? 'var(--red-soft, #fee)' : 'transparent'};color:${active ? 'var(--red)' : 'inherit'};cursor:pointer">J${id}</button>`;
          }).join('')}
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
          <label class="check-line"><input type="checkbox" data-motion-check="includeHead" ${m.includeHead !== false ? 'checked' : ''}><span class="text"><strong>包含头部用例</strong></span></label>
          <label class="check-line"><input type="checkbox" data-motion-check="includeArms" ${m.includeArms !== false ? 'checked' : ''}><span class="text"><strong>包含双臂用例</strong></span></label>
          <label class="check-line"><input type="checkbox" data-motion-check="includeLegs" ${m.includeLegs !== false ? 'checked' : ''}><span class="text"><strong>包含腿部用例</strong></span></label>
          <label class="check-line"><input type="checkbox" data-motion-check="saveToFleet" ${m.saveToFleet === true ? 'checked' : ''}><span class="text"><strong>确认时写入台账</strong><small>需已登记机器人编号</small></span></label>
        </div>
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <button class="btn btn-secondary btn-sm" data-action="motion-plan" ${m.planning ? 'disabled' : ''}>${m.planning ? '生成中…' : icon('activity') + '生成标准/降级验机队列'}</button>
          <button class="btn btn-ghost btn-sm" data-action="motion-clear-confirm">清除临时隔离</button>
          ${m.confirmation ? pill(`临时确认 ${m.confirmation.faultConfirmationId} · ${jointList(m.confirmation.effectiveDisabledJointIds)}`, 'ok') : pill('尚未确认临时隔离', 'muted')}
        </div>
        ${renderPlan(m)}
      </div>
    </div>

    <div class="panel" style="margin-top:14px">
      <div class="panel-head">${icon('activity')}<div><div class="panel-title">用例预演与执行</div><div class="panel-sub">先选用例生成一次性预演计划，再经现场逐次审批后执行；仿真模式不接触机器人</div></div></div>
      <div class="panel-body">
        <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:12px" class="motion-two-col">
          <div>${renderCaseList(m, cases, reg.catalogGroups)}</div>
          <div>${renderCasePreview(m)}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-top:12px">
          <div class="field" style="min-width:150px"><label>执行模式</label>
            <select class="select" data-motion-field="mode">
              <option value="simulate" ${m.mode !== 'remote' ? 'selected' : ''}>仿真（不动机器人）</option>
              <option value="remote" ${m.mode === 'remote' ? 'selected' : ''}>远端真机（需已连接）</option>
            </select>
          </div>
          <div class="field" style="width:120px"><label>幅度/缩放参数（可选）</label><input class="input mono" data-motion-field="paramAmplitude" placeholder="amplitudeDeg" value="${esc((m.params && m.params.amplitudeDeg) || '')}"></div>
          <div class="field" style="width:120px"><label>速度 °/s（可选）</label><input class="input mono" data-motion-field="paramSpeed" placeholder="speedDegPerSec" value="${esc((m.params && m.params.speedDegPerSec) || '')}"></div>
          <div class="field" style="width:100px"><label>scale（可选）</label><input class="input mono" data-motion-field="paramScale" placeholder="0.25–1" value="${esc((m.params && m.params.scale) || '')}"></div>
          <label class="check-line"><input type="checkbox" data-motion-check="debug" ${m.debug === true ? 'checked' : ''}><span class="text"><strong>记录 Debug 产物</strong></span></label>
          <button class="btn btn-primary btn-sm" data-action="motion-prepare" ${m.preparing || !m.selectedCaseId ? 'disabled' : ''}>${m.preparing ? '生成中…' : icon('play') + '生成预演计划 (prepare)'}</button>
        </div>
        ${m.prepareError ? `<div class="callout callout-danger" style="margin-top:8px"><div>${esc(m.prepareError)}</div></div>` : ''}
        ${renderPrepared(m)}
        ${renderRecord(m)}
      </div>
    </div>

    ${renderExecutions(m)}

    <details class="panel" style="margin-top:14px">
      <summary class="panel-head" style="cursor:pointer;list-style:none">${icon('cpu')}<div><div class="panel-title">3D 运动示意与降级决策树总览（点击展开）</div><div class="panel-sub">可交互 3D 预演 / 通俗动作速查 / 决策树</div></div></summary>
      <div class="panel-body" style="padding:0">
        <iframe src="/motion-overview.html" loading="lazy" title="运动用例与降级决策树总览" style="display:block;width:100%;height:760px;border:0;background:#fff"></iframe>
      </div>
    </details>
  </div>`;
}

export { renderMotionPage, SUPPORT_MODES, SUSPENSION_LABELS, LIFECYCLE_LABEL };
