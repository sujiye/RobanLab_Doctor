'use strict';

const { ACTIONS } = require('./catalog.js');
const { httpError, cleanText } = require('./protocol.js');

function toolSummary(name, data) {
  if (name === 'get_attention') return '已读取安全规则';
  if (name === 'parse_motion_faults') {
    const ids = (data && data.resolvedJointIds) || [];
    const amb = (data && data.ambiguous && data.ambiguous.length) || 0;
    const unm = (data && data.unmatched && data.unmatched.length) || 0;
    return `命中 ${ids.length} 轴${amb || unm ? ` · 待澄清 ${amb + unm} 项` : ' · 待确认'}`;
  }
  if (name === 'plan_motion_suite') {
    const steps = (data && data.steps && data.steps.length) || 0;
    return `已规划 ${steps} 步（隔离 ${(data && data.disabledJointIds && data.disabledJointIds.length) || 0} 轴）`;
  }
  if (name === 'get_last_run') return data && data.status === 'no_data' ? '没有运行记录' : '已读取最近运行';
  if (name === 'search_kb') return `${(data && data.matches && data.matches.length) || 0} 个案例`;
  if (name === 'search_manuals') return `${(data && data.hits && data.hits.length) || 0} 条手册/源码片段`;
  if (name === 'get_knowledge_profile') return '已查询设备/实验档案';
  if (name === 'list_reports') return `${(data && data.reports && data.reports.length) || 0} 份报告`;
  if (name === 'read_report') return '已读取报告';
  if (name === 'read_repo_file') {
    if (!data) return '已读取';
    return `${data.path}（${data.startLine}–${data.endLine} / 共 ${data.totalLines} 行）`;
  }
  if (name === 'inspect_student_script') return `${(data && data.summary && data.summary.status) || '已检查'}（${(data && data.findings && data.findings.length) || 0} 条发现）`;
  if (name === 'diagnose_student_code') {
    const category = data && data.diagnosis && data.diagnosis.faultCategory;
    return `${category || '已诊断'}${data && data.fix ? ' · 已生成补丁草案' : ''}`;
  }
  if (name === 'modify_student_code') {
    return data && data.fix ? '已按需求生成补丁草案' : '未生成补丁草案';
  }
  if (name === 'robot_exec' || name === 'robot_ssh_read') {
    if (!data) return '完成';
    if (data.approvalRequired) return `需人工批准 · ${String((data.reasons || [])[0] || '').slice(0, 46)}`;
    if (data.blocked) return `ATTENTION 禁止 · ${String((data.reasons || [])[0] || '').slice(0, 40)}`;
    const lines = String(data.stdout || '').split('\n').filter(Boolean).length;
    return `exit=${data.exitCode}${data.timedOut ? ' · 超时采样' : ''} · ${lines} 行${data.note ? ` · ${String(data.note).slice(0, 42)}` : ''}`;
  }
  if (name === 'robot_run_tests') {
    if (!data) return '完成';
    if (data.redFlags) return '高风险描述：未发出远程指令';
    const s = data.summary || {};
    return `${(data.tests || []).length} 项实测 · ok ${s.ok || 0} / warn ${s.warn || 0} / fail ${s.fail || 0} / unknown ${s.unknown || 0}`;
  }
  if (name === 'run_diagnosis_workflow') {
    if (!data) return '完成';
    const s = data.summary || {};
    return `${data.mode || 'workflow'} · ok ${s.ok || 0} / warn ${s.warn || 0} / fail ${s.fail || 0} / unknown ${s.unknown || 0}`;
  }
  if (name === 'compare_robots') {
    if (!data) return '完成';
    return (data.robots ? data.robots.length : 0) + ' 台 · 差异 ' + ((data.isolated && data.isolated.length) || 0) + ' / 共性 ' + ((data.common && data.common.length) || 0) + ' / 证据不足 ' + ((data.unknownIds && data.unknownIds.length) || 0);
  }
  if (name === 'render_widget') {
    const kind = data && data.kind;
    if (kind === 'choices') return `已展示 ${(data.options || []).length} 个可点击选项`;
    if (kind === 'motion_panel') return `已展示运动测试规划窗口（隔离 ${(data.disabledJointIds || []).length} 轴）`;
    if (kind === 'fleet_panel') return '已展示台账总览窗口';
    if (kind === 'visual_evidence') return `已生成视觉分析卡（${Number(data.imageCount || 0)} 张图）`;
    return '已展示活动窗口';
  }
  return '完成';
}

function proposalFromTool(input) {
  const args = input && typeof input === 'object' ? input : {};
  const action = String(args.action || '');
  if (!ACTIONS[action]) throw httpError(400, `模型提议了未授权动作：${action}`, 'INVALID_ACTION');
  const reason = cleanText(args.reason, 500).trim() || '模型建议执行该动作。';
  const params = {};
  if (action === 'visual_diagnosis' && args.description) {
    params.description = cleanText(args.description, 500);
  }
  if (action === 'motion_fault_review') {
    if (args.text) params.text = cleanText(args.text, 500);
    if (Array.isArray(args.resolvedJointIds)) {
      params.resolvedJointIds = [...new Set(
        args.resolvedJointIds.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 22)
      )].sort((a, b) => a - b);
    }
    if (['standing', 'suspended', 'ground_then_suspended'].includes(args.supportMode)) {
      params.supportMode = args.supportMode;
    }
    if (args.draftId) params.draftId = cleanText(args.draftId, 80);
  }
  if (action === 'code_repair') {
    if (args.targetPath) params.targetPath = cleanText(args.targetPath, 400);
    if (args.planId) params.planId = cleanText(args.planId, 80);
    if (['repair', 'modify'].includes(args.taskMode)) params.taskMode = args.taskMode;
    if (args.instruction) params.instruction = cleanText(args.instruction, 2000);
    if (['auto', 'local', 'remote'].includes(args.mode)) params.mode = args.mode;
    if (Array.isArray(args.edits)) {
      params.edits = args.edits.slice(0, 12)
        .filter((e) => e && typeof e.oldText === 'string' && typeof e.newText === 'string')
        .map((e) => ({
          oldText: cleanText(e.oldText, 2000),
          newText: cleanText(e.newText, 2000),
          ...(e.replaceAll === true ? { replaceAll: true } : {})
        }));
    }
  }
  if (action === 'exec_confirm') {
    if (args.command) params.command = cleanText(args.command, 8000);
  }
  if (typeof args.robot === 'string' && args.robot.trim()) {
    params.robot = cleanText(args.robot, 40).trim();
  }
  return {
    action,
    label: ACTIONS[action].label,
    button: ACTIONS[action].button,
    safe: ACTIONS[action].safe,
    reason,
    params
  };
}

module.exports = { proposalFromTool, toolSummary };
