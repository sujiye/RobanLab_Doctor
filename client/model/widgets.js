'use strict';

const crypto = require('crypto');
const { httpError, cleanText } = require('./protocol.js');

const WIDGET_KINDS = ['motion_panel', 'fleet_panel', 'choices', 'visual_evidence'];
const SUPPORT_MODES = ['standing', 'suspended', 'ground_then_suspended'];

function clip(value, max) {
  return cleanText(value == null ? '' : value, max).trim();
}

function widgetId() {
  return 'w-' + crypto.randomBytes(6).toString('hex');
}

function normalizeJoints(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 22))].sort((a, b) => a - b);
}

function redactJson(value, redactIps) {
  if (typeof redactIps !== 'function') return value;
  const encoded = JSON.stringify(value == null ? null : value);
  if (encoded == null) return null;
  try {
    return JSON.parse(redactIps(encoded));
  } catch (_) {
    return redactIps(encoded);
  }
}

function buildChoicesWidget(args) {
  if (!Array.isArray(args.options)) {
    throw httpError(400, 'choices 活动窗口需要 options 数组（2–5 个可点击选项）', 'INVALID_WIDGET');
  }
  const options = [];
  const seen = new Set();
  for (const item of args.options) {
    let label;
    let value;
    if (typeof item === 'string') {
      label = item;
      value = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      label = item.label != null ? item.label : item.value;
      value = item.value != null ? item.value : item.label;
    } else {
      continue;
    }
    label = clip(label, 200);
    value = clip(value, 200);
    if (!label) continue;
    if (label.length > 80) {
      throw httpError(400, 'choices 活动窗口的每个选项不能超过 80 字符', 'INVALID_WIDGET');
    }
    if (seen.has(label)) continue;
    seen.add(label);
    options.push({ label, value: value || label });
  }
  if (options.length < 2 || options.length > 5) {
    throw httpError(400, 'choices 活动窗口需要 2–5 个非空且不重复的选项', 'INVALID_WIDGET');
  }
  const widget = {
    id: widgetId(),
    kind: 'choices',
    title: clip(args.title, 60) || '需要你选择',
    options
  };
  const question = clip(args.question, 300);
  if (question) widget.question = question;
  const note = clip(args.note, 200);
  if (note) widget.note = note;
  const result = {
    kind: 'choices',
    options,
    note: '选项已在窗口中展示为可点击按钮；点击后选项内容会作为下一条用户消息发送给你。'
  };
  return { widget, result };
}

function buildMotionWidget(args, deps, sessionId) {
  const disabledInput = normalizeJoints(args.disabledJointIds);
  const supportMode = SUPPORT_MODES.includes(args.supportMode) ? args.supportMode : 'ground_then_suspended';
  let plan;
  if (typeof deps.planMotionSuite === 'function') {
    plan = deps.planMotionSuite({ disabledJointIds: disabledInput, supportMode }, sessionId);
  } else {
    const degrade = require('../../skills/motion-degrade');
    plan = degrade.planInspectionSuite({ disabledJointIds: disabledInput, supportMode });
  }
  plan = plan && typeof plan === 'object' ? plan : {};

  const motionRegistry = require('../../skills/motion-registry');
  const registry = motionRegistry.run({});
  const cases = Array.isArray(registry && registry.cases) ? registry.cases : [];
  const executable = typeof motionRegistry.allExecutableCases === 'function'
    ? motionRegistry.allExecutableCases()
    : cases;
  const byId = new Map(executable.map((item) => [item && item.testId, item]).filter(([key]) => Boolean(key)));

  let testId = clip(args.testId, 40);
  if (testId) {
    if (!byId.has(testId)) {
      throw httpError(400, `未知运动用例编号：${testId}`, 'INVALID_WIDGET');
    }
  } else {
    const firstStep = Array.isArray(plan.steps) ? plan.steps[0] : null;
    const stepTestId = firstStep && firstStep.testId ? String(firstStep.testId).trim() : '';
    testId = stepTestId && byId.has(stepTestId) ? stepTestId : 'CP-ARMS-FULL';
    if (!byId.has(testId) && cases[0]) testId = cases[0].testId;
  }

  const planDisabled = Array.isArray(plan.disabledJointIds) ? normalizeJoints(plan.disabledJointIds) : disabledInput;
  const disabledJointIds = planDisabled.length ? planDisabled : disabledInput;
  const faultText = clip(args.faultText, 1000);

  const widget = {
    id: widgetId(),
    kind: 'motion_panel',
    title: clip(args.title, 60) || '运动测试规划',
    testId,
    disabledJointIds,
    supportMode: plan.supportMode && SUPPORT_MODES.includes(plan.supportMode) ? plan.supportMode : supportMode
  };
  if (faultText) widget.faultText = faultText;
  const note = clip(args.note, 200);
  if (note) widget.note = note;

  const steps = (Array.isArray(plan.steps) ? plan.steps : []).slice(0, 30).map((step) => ({
    stepNo: step && step.stepNo != null ? step.stepNo : null,
    testId: step && step.testId ? String(step.testId) : null,
    title: cleanText(step && step.title ? step.title : '', 100),
    group: step && step.group ? String(step.group) : null,
    jointIds: Array.isArray(step && step.jointIds) ? step.jointIds : [],
    testedJointIds: Array.isArray(step && step.testedJointIds) ? step.testedJointIds : [],
    requiresSuspension: Boolean(step && step.requiresSuspension === true),
    degraded: Boolean(step && step.degraded === true),
    decisionReason: cleanText(step && step.decisionReason ? step.decisionReason : '', 160)
  }));
  const manualOrRepair = (Array.isArray(plan.manualOrRepair) ? plan.manualOrRepair : [])
    .slice(0, 10)
    .map((item) => (item && typeof item === 'object'
      ? {
          jointId: item.jointId == null ? null : item.jointId,
          title: cleanText(item.title || '', 120),
          reason: cleanText(item.reason || '', 200)
        }
      : { reason: cleanText(item || '', 200) }));

  const caseMetaRaw = byId.get(testId) || {};
  const caseMeta = {
    testId,
    jointIds: Array.isArray(caseMetaRaw.jointIds) ? caseMetaRaw.jointIds : [],
    lifecycle: caseMetaRaw.lifecycle || null,
    requiresSuspension: caseMetaRaw.requiresSuspension === true,
    supportProfile: caseMetaRaw.supportProfile || null,
    mode: caseMetaRaw.mode || null
  };

  const result = {
    kind: 'motion_panel',
    testId,
    disabledJointIds,
    supportMode: widget.supportMode,
    robotId: plan.robotId || null,
    steps,
    manualOrRepair,
    needsSuspension: plan.needsSuspension === true,
    caseMeta,
    note: '运动测试规划窗口已展示在回答下方；仅只读规划，不执行运动。真实运动仍需在客户端运动测试页完成预演、逐次审批与立即停止确认，不要声称已经执行。'
  };
  return { widget, result };
}

function buildFleetWidget(args, deps) {
  const fleet = typeof deps.listFleet === 'function' ? deps.listFleet() : { robots: [], summary: {} };
  const robots = Array.isArray(fleet && fleet.robots) ? fleet.robots.filter((item) => item && typeof item === 'object') : [];
  const wanted = clip(args.robotId, 40);
  let focusRobotId = null;
  if (wanted) {
    if (!robots.some((robot) => String(robot.id) === wanted)) {
      throw httpError(400, `台账中不存在机器人编号：${wanted}`, 'WIDGET_UNKNOWN_ROBOT');
    }
    focusRobotId = wanted;
  }

  const widget = {
    id: widgetId(),
    kind: 'fleet_panel',
    title: clip(args.title, 60) || '实验室台账',
    robotId: focusRobotId
  };
  const note = clip(args.note, 200);
  if (note) widget.note = note;

  const result = {
    kind: 'fleet_panel',
    summary: fleet && fleet.summary && typeof fleet.summary === 'object' ? fleet.summary : {},
    robots: robots.map((robot) => {
      const selfcheck = robot.lastSelfcheck || robot.selfcheck || null;
      const lastMotion = robot.lastMotion && typeof robot.lastMotion === 'object' ? robot.lastMotion : null;
      return {
        id: robot.id,
        name: robot.name || null,
        model: robot.model || null,
        disabledJointIds: Array.isArray(robot.disabledJointIds) ? normalizeJoints(robot.disabledJointIds) : [],
        status: selfcheck && selfcheck.status
          ? selfcheck.status
          : (lastMotion && (lastMotion.verdictLabel || lastMotion.verdict)) || 'unknown',
        lastMotion: lastMotion ? {
          verdict: lastMotion.verdict || null,
          verdictLabel: lastMotion.verdictLabel || null,
          testedCount: lastMotion.testedCount == null ? null : lastMotion.testedCount,
          healthyCount: lastMotion.healthyCount == null ? null : lastMotion.healthyCount,
          passedCount: lastMotion.passedCount == null ? null : lastMotion.passedCount,
          abnormalJointIds: Array.isArray(lastMotion.abnormalJointIds) ? lastMotion.abnormalJointIds : [],
          pendingJointIds: Array.isArray(lastMotion.pendingJointIds) ? lastMotion.pendingJointIds : []
        } : null,
        lastSelfcheck: selfcheck ? {
          status: selfcheck.status || null,
          at: selfcheck.at || null
        } : null,
        notes: cleanText(robot.notes || '', 200),
        lastVerifiedAt: robot.lastVerifiedAt || null
      };
    }),
    focusRobotId,
    note: '台账总览窗口已展示在回答下方；修改台账、连接机器人、批量体检、多机对比与修复必须在客户端台账页按流程确认，你不得声称已修改台账。'
  };
  return { widget, result };
}

function cleanStringList(raw, maxItems, maxChars) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const text = clip(item, maxChars);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function buildVisualEvidenceWidget(args, ctx) {
  const allowed = Array.isArray(ctx && ctx.turnAttachments) ? ctx.turnAttachments : [];
  if (!allowed.length) {
    throw httpError(400, 'visual_evidence 活动窗口仅在本轮消息附带真实图片时可用', 'INVALID_WIDGET');
  }
  const byPath = new Map(allowed.map((item) => [String(item.path || ''), item]));
  let images = [];
  if (Array.isArray(args.imagePaths) && args.imagePaths.length) {
    for (const p of args.imagePaths) {
      const key = String(p || '').trim();
      if (byPath.has(key)) images.push({ path: key, name: byPath.get(key).name });
    }
  }
  if (!images.length) {
    images = allowed.map((item) => ({ path: item.path, name: item.name }));
  }
  const observations = cleanStringList(args.observations, 6, 220);
  const hypotheses = cleanStringList(args.hypotheses, 5, 220);
  const nextChecks = cleanStringList(args.nextChecks, 5, 220);
  if (!observations.length && !hypotheses.length) {
    throw httpError(400, 'visual_evidence 至少需要提供 observations 或 hypotheses', 'INVALID_WIDGET');
  }
  const testId = clip(args.testId, 40);
  const widget = {
    id: widgetId(),
    kind: 'visual_evidence',
    title: clip(args.title, 60) || `视觉分析 · 已分析 ${images.length} 张现场图`,
    images,
    observations,
    hypotheses,
    nextChecks
  };
  if (testId) widget.testId = testId;
  const note = clip(args.note, 200);
  if (note) widget.note = note;
  const result = {
    kind: 'visual_evidence',
    imageCount: images.length,
    observations,
    hypotheses,
    nextChecks,
    note: '视觉分析卡片已展示在回答下方；请在正文补充清晰结论与软硬件处理建议。'
  };
  return { widget, result };
}

/**
 * 构建内联活动窗口（generative UI widget）。
 * 返回 { widget, result }：widget 通过 SSE `widget` 事件发给客户端，result 作为工具结果交回模型。
 * 注意：模型工具结果中绝不包含机器人 host/user/port/IP；窗口数据由客户端本地读取。
 */
function buildWidget(input, deps, sessionId, ctx = {}) {
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const kind = String(args.kind || '').trim();
  let built;
  if (kind === 'choices') built = buildChoicesWidget(args);
  else if (kind === 'motion_panel') built = buildMotionWidget(args, deps || {}, sessionId);
  else if (kind === 'fleet_panel') built = buildFleetWidget(args, deps || {});
  else if (kind === 'visual_evidence') built = buildVisualEvidenceWidget(args, ctx);
  else throw httpError(400, `未知活动窗口类型：${kind || '（空）'}`, 'INVALID_WIDGET');
  built.result = redactJson(built.result, ctx.redactIps);
  return built;
}

module.exports = { buildWidget, WIDGET_KINDS, SUPPORT_MODES };
