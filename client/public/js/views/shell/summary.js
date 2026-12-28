import { esc, fmtClock, fmtNumber } from '../../util.js';

function assistantHead(msg) {
  return `<div class="msg-head">
    <div class="avatar"><img src="/assets/logo.svg" alt=""></div>
    <span class="msg-name">Roban Doctor</span>
    <span class="msg-role">diagnostics</span>
    <span class="msg-time">${esc(fmtClock(msg.at))}</span>
  </div>`;
}

function phaseLabelOf(run, id) {
  const phase = (run.phases || []).find((item) => item.id === id);
  return phase ? phase.label || phase.title || id : id;
}

function summarizeResult(result) {
  if (!result) return '';
  const parts = [];
  if (result.summary) {
    const s = result.summary;
    const total = (s.ok || 0) + (s.warn || 0) + (s.fail || 0) + (s.unknown || 0);
    if (s.fail > 0) {
      parts.push(`自检完成：${total} 项检查中发现 ${s.fail} 项故障、${s.warn} 项警告、${s.unknown} 项未知。先看归因与修复计划，暂不直接动机器人。`);
    } else if (s.warn > 0) {
      parts.push(`自检完成：${total} 项检查中 ${s.ok} 项正常、${s.warn} 项警告、${s.unknown} 项未知，没有阻断性故障。`);
    } else if (s.unknown > 0) {
      parts.push(`自检完成：${total} 项检查中 ${s.ok} 项正常、${s.unknown} 项未知，未发现明确故障。未知项多为事件式发布或未接入传感器。`);
    } else {
      parts.push(`自检完成：${total} 项检查全部正常。`);
    }
  }
  if (result.planSummary) {
    const p = result.planSummary;
    if (p.ready > 0) {
      parts.push(`修复计划归并出 ${p.units} 个单元，其中 ${p.ready} 个命中可执行方案、${p.manual} 个需要人工、${p.blocked} 个被阻止。可以先 dry-run，确认后再执行。`);
    } else if (p.units > 0) {
      parts.push(`修复计划归并出 ${p.units} 个单元，当前没有可自动执行的方案；${p.manual} 个单元给了人工建议。`);
    } else {
      parts.push('修复计划没有发现需要处理的故障单元。');
    }
  }
  if (result.repairParallel) {
    const s = result.repairParallel.summary || {};
    const mode = result.repairParallel.mode === 'apply' ? '执行' : 'dry-run';
    if (result.repairParallel.mode === 'apply') {
      parts.push(`${mode}结果：成功 ${s.success || 0}、失败 ${s.failed || 0}、阻止 ${s.blocked || 0}、人工 ${s.manual_required || 0}。${result.verify ? (result.verify.verified ? '复检通过。' : '复检未全部通过，需人工确认。') : ''}`);
    } else {
      parts.push(`dry-run 完成：${s.dry_run || 0} 个单元具备执行条件，${s.manual_required || 0} 个只能人工处理。没有接触机器人。`);
    }
  }
  if (result.calibration) {
    const cal = result.calibration;
    if (cal.offset) {
      parts.push(`零位标定：ID${cal.offset.jointId} 的候选 offset 已生成（${fmtNumber(cal.offset.currentOffset, 2)}° → ${fmtNumber(cal.offset.candidateOffset, 2)}°）。补丁和 apply 脚本都在本地，需由你手动应用并重启 BodyHub。`);
    } else if (cal.verify) {
      parts.push(`offset 复检：当前 ${fmtNumber(cal.verify.currentOffset, 2)}°，期望 ${fmtNumber(cal.verify.expectedOffset, 2)}°，${cal.verify.matches ? '数值匹配。' : '数值不匹配，请检查 apply 是否完成。'}仍需人工复测机械角度。`);
    } else if (cal.plan) {
      parts.push(`标定规划完成：ID${cal.plan.jointId}，偏差 ${fmtNumber(cal.plan.delta, 2)}°。${cal.plan.status === 'blocked' ? '偏差过大，流程已阻止。' : '可以继续生成候选 offset。'}`);
    }
  }
  if (result.general) {
    const g = result.general;
    if (g.generalDiagnosis) {
      const d = g.generalDiagnosis;
      parts.push(`视觉诊断完成：形成 ${(d.hypotheses || []).length} 个候选原因${d.recommendedWorkflow ? `，建议下一步 ${d.recommendedWorkflow}` : ''}。图片与描述只是证据，仍需现场确认。`);
    } else if (g.symptom) {
      parts.push('视觉诊断完成：已结构化症状，但还没有足够的视觉/软件证据形成候选原因。');
    }
  }
  if (result.jointIdentify) {
    const j = result.jointIdentify;
    if (j.status === 'identified') parts.push(`识别到关节 ID${j.jointId}（变化 ${fmtNumber(j.delta, 2)}°）。请确认后把该关节手动放到零点。`);
    else if (j.status === 'zero_captured') parts.push(`读到 ID${j.jointId} 的零点角度 ${fmtNumber(j.zeroAngle, 2)}°，可以生成候选 offset。`);
    else if (j.status === 'baseline_saved') parts.push('基线已保存。现在请手动转动一个关节，再来识别。');
    else if (['ambiguous', 'no_clear_motion'].includes(j.status)) parts.push('本次没有唯一识别到关节。请只转动一个关节，或重新做基线。');
    else if (['blocked', 'release_failed'].includes(j.status)) parts.push(`关节识别被阻止：${j.reason || j.message || '需要人工确认状态机。'}`);
  }
  if (result.reportPath) {
    parts.push('详细报告已写入本地，可在“报告”页查看。');
  }
  if (!parts.length) parts.push('运行完成。');
  return parts.join('');
}

function summaryForRun(run) {
  if (!run) return '';
  if (run.status === 'running') {
    const phase = run.activePhase ? phaseLabelOf(run, run.activePhase) : '建立安全上下文';
    return `正在${run.label || '处理'}… 当前阶段：${phase}。`;
  }
  if (run.status === 'failed') {
    if (/取消|已停止/.test(run.error || '')) {
      return `运行已停止：${run.error || '请现场确认机器人状态。'}`;
    }
    return `运行失败：${run.error || '请查看运行日志。'}`;
  }
  const summary = summarizeResult(run.result);
  return summary || '运行完成，但没有返回结构化结果；请查看运行日志或报告。';
}

export { phaseLabelOf, summarizeResult, summaryForRun };
