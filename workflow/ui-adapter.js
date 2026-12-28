'use strict';
/**
 * ui-adapter —— 给本地客户端用的 NDJSON 流式适配层。
 *
 * 它不改变原有 CLI / workflow 的行为，只是复用同一批 skill 与 task，
 * 把每个阶段、日志、快照和最终结果以一行一个 JSON 的形式写到 stdout，
 * 供 client/server.js 通过 SSE 转发给浏览器。
 *
 * 用法：
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js selfcheck
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js plan
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js auto [--confirm] [--motion-approved]
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js calibrate --joint 7 --expected-angle 0 --actual-angle 3.2
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js calibrate-verify --joint 7 --expected-offset 8.2
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js joint-identify --phase baseline --control-approved
 *   [ROBAN_HOST=<IP>] node workflow/ui-adapter.js visual --description "右臂抬不起来" --image a.jpg
 *   node workflow/ui-adapter.js demo --scenario camera
 *
 * 事件类型：hello / rules / phase / log / patch / result / done / fatal
 * stdout 只输出 NDJSON；诊断信息走 stderr。
 */

const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./harness-adapter.example.js');
const { TASKS, stepsForTask } = require('./workflow.js');
const calibrationWorkflow = require('./calibration-workflow.js');
const generalWorkflow = require('./general-diagnosis-workflow.js');
const { summarizeState } = require('./harness-adapter.example.js');
const skills = require('../skills');
const safety = require('../skills/safety.js');
const selfcheck = require('../skills/selfcheck.js');
const diagnose = require('../skills/diagnose.js');
const repairPlanSkill = require('../skills/repair-plan.js');

const VERSION = '1.0.0';
const STARTED_AT = Date.now();
let seq = 0;
let currentPhase = null;

const PHASE_LABELS = {
  safety: '安全审查',
  probe: '只读探测',
  selfcheck: '规则自检',
  active: '现场实测',
  baseline: '官方基线',
  diagnose: '归因分析',
  plan: '修复规划',
  'safety-review': '安全检查',
  repair: '修复执行',
  verify: '复检',
  learn: '经验回写',
  report: '生成报告',
  intake: '症状结构化',
  visual: '视觉证据',
  hypotheses: '多证据归因',
  measure: '测量偏差',
  prepare: '生成补丁',
  'control-read': '控制读'
};

function emit(event) {
  const payload = { v: 1, seq: (seq += 1), ts: new Date().toISOString(), ...event };
  try {
    process.stdout.write(JSON.stringify(payload) + '\n');
  } catch (_) {
    /* 客户端断开时不必崩溃 */
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dataDir(name) {
  const override = process.env[`ROBAN_${name.toUpperCase()}_DIR`];
  return override ? path.resolve(override) : path.join(__dirname, '..', name);
}

function fatal(message, exitCode = 1) {
  emit({ type: 'fatal', message: String(message || '未知错误') });
  emit({ type: 'done', ok: false, exitCode, durationMs: Date.now() - STARTED_AT });
  process.exitCode = exitCode;
}

function logLevel(text) {
  const value = String(text || '');
  if (/\[(fatal|error|fail|blocked)\]/i.test(value) || /error/i.test(value)) return 'error';
  if (/\[(warn|manual)\]/i.test(value) || /warn/i.test(value)) return 'warn';
  return 'info';
}

function redactHost(text) {
  // 客户端事件不携带机器人地址；如果 skill 日志里意外出现，也统一去掉。
  return String(text || '').replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<robot>');
}

function makeEventCtx() {
  const ctx = makeCtx({ quiet: true });
  ctx.log = (msg, data) => {
    const text = data === undefined ? String(msg) : `${msg} ${JSON.stringify(data)}`;
    emit({
      type: 'log',
      level: logLevel(text),
      phase: currentPhase,
      text: redactHost(text).slice(0, 4000)
    });
  };
  return ctx;
}

function parseArgs(argv) {
  const positionals = [];
  const flags = Object.create(null);
  const repeated = new Set(['image', 'capture']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        i += 1;
        if (repeated.has(name)) {
          if (!Array.isArray(flags[name])) flags[name] = [];
          flags[name].push(next);
        } else {
          flags[name] = next;
        }
      } else {
        flags[name] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function num(value, fallback = undefined) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const MODES = {
  probe: { task: 'roban-selfcheck', until: 'probe' },
  selfcheck: { task: 'roban-selfcheck', until: 'diagnose' },
  diagnose: { task: 'roban-selfcheck', until: 'diagnose' },
  all: { task: 'roban-selfcheck', until: 'report' },
  plan: { task: 'roban-auto-repair', until: 'safety-review' },
  repair: { task: 'roban-auto-repair', until: 'repair' },
  verify: { task: 'roban-auto-repair', until: 'verify' },
  auto: { task: 'roban-auto-repair', until: 'report' }
};

function summarizeProbe(probe) {
  if (!probe) return null;
  return {
    // 客户端需要据此判断 SSH 是否真的可达（连接验证）。
    time: probe.time || null,
    // 机器人主机名（用于实验室 20 台台账发现“镜像同名”撞车）。
    hostname: probe.host || '',
    sshOk: probe.sshOk === true ? true : probe.sshOk === false ? false : null,
    sshExitCode: probe.sshExitCode ?? null,
    stderrTail: probe.stderrTail || [],
    uptime: probe.uptime || null,
    uptimeSeconds: probe.uptimeSeconds ?? null,
    ntpSynced: probe.ntpSynced || null,
    diskUsedPct: probe.diskUsedPct ?? null,
    memAvailMb: probe.memAvailMb ?? null,
    memTotalMb: probe.memTotalMb ?? null,
    usbServo: probe.usbServo || null,
    usbCam: probe.usbCam || null,
    videoNodeCount: probe.videoNodeCount ?? null,
    rosMaster: probe.rosMaster || null,
    nodeCount: probe.nodeCount ?? null,
    nodes: probe.nodes || [],
    robotModel: probe.robotModel || null,
    osRelease: probe.osRelease || null,
    rosDistro: probe.rosDistro || null,
    repo: probe.repo || null,
    boot: probe.boot || null,
    zeroPoint: probe.zeroPoint || null,
    officialCheck: probe.officialCheck || null,
    chinLaunch: probe.chinLaunch || null,
    bodyhubNode: probe.bodyhubNode || null,
    bodyhubState: probe.bodyhubState || null,
    poseQueue: probe.poseQueue ?? null,
    jointQueue: probe.jointQueue ?? null,
    masterId: probe.masterId ?? null,
    jointCount: probe.jointCount ?? null,
    jointAngles: probe.jointAngles || [],
    temperatures: probe.temperatures || [],
    tempZeroIds: probe.tempZeroIds || [],
    servoScanIds: probe.servoScanIds || [],
    rates: probe.rates || null,
    battery: probe.battery || null,
    chinCameraNode: probe.chinCameraNode || null,
    realsenseNode: probe.realsenseNode || null,
    logs: probe.logs || null,
    usb: probe.usb || null,
    topics: probe.topics || null,
    bodyhubServices: probe.bodyhubServices ?? null
  };
}

function compactPlans(plans) {
  return (plans || []).map((plan) => {
    const matched = plan.match || null;
    return {
    unitId: plan.unitId,
    title: plan.title,
    component: plan.component,
    severity: plan.severity,
    status: plan.status,
    source: plan.source,
    caseId: plan.caseId || (matched && matched.caseId) || null,
    caseTitle: plan.caseTitle || (matched && matched.caseTitle) || null,
    score: plan.score == null ? (matched && matched.score != null ? matched.score : null) : plan.score,
    playbook: plan.playbook || [],
    reason: plan.reason || '',
    recurrence: plan.recurrence || null,
    unit: plan.unit
      ? {
          id: plan.unit.id,
          component: plan.unit.component,
          title: plan.unit.title,
          severity: plan.unit.severity,
          checks: plan.unit.checks,
          targets: plan.unit.targets,
          locks: plan.unit.locks,
          autoRepairable: plan.unit.autoRepairable,
          manualReason: plan.unit.manualReason || ''
        }
      : null
    };
  });
}

/** 只把当前阶段产生的新鲜字段推给 UI，避免每个事件都携带整份 state。 */
function extractPatch(phaseId, state, out) {
  const data = {};
  if (state.probe) data.probe = summarizeProbe(state.probe);
  if (state.checks) data.checks = state.checks;
  if (state.summary) data.summary = state.summary;
  if (state.findings) data.findings = state.findings;
  if (state.hypotheses) data.hypotheses = state.hypotheses;
  if (state.repairCandidates) data.repairCandidates = state.repairCandidates;
  if (state.needsUserInput) data.needsUserInput = state.needsUserInput;
  if (state.units) data.units = state.units;
  if (state.plans) data.plans = compactPlans(state.plans);
  if (state.kbLookups) data.kbLookups = state.kbLookups;
  if (state.planSummary) data.planSummary = state.planSummary;
  if (state.recurrences) data.recurrences = state.recurrences;
  if (state.safety) data.safety = state.safety;
  if (state.repairParallel) data.repairParallel = state.repairParallel;
  if (state.repair) data.repair = state.repair;
  if (state.verify) data.verify = state.verify;
  if (state.kbWrite) data.kbWrite = state.kbWrite;
  if (state.baseline) data.baseline = state.baseline;
  if (state.symptom) data.symptom = state.symptom;
  if (state.visualEvidence) data.visualEvidence = state.visualEvidence;
  if (state.generalDiagnosis) data.generalDiagnosis = state.generalDiagnosis;
  if (state.activeTests && Array.isArray(state.activeTests.steps) && state.activeTests.steps.length) {
    data.activeTests = state.activeTests;
  }
  if (state.calibrationPlan) data.calibrationPlan = state.calibrationPlan;
  if (state.calibrationMeasurement) data.calibrationMeasurement = state.calibrationMeasurement;
  if (state.calibrationOffset) data.calibrationOffset = state.calibrationOffset;
  if (state.calibrationVerify) data.calibrationVerify = state.calibrationVerify;
  if (state.jointIdentify) data.jointIdentify = state.jointIdentify;
  if (state.report && state.report.path) data.reportPath = state.report.path;
  if (state.calibrationReport) {
    data.calibrationReport = {
      path: state.calibrationReport.path || null,
      markdown: state.calibrationReport.markdown || null
    };
  }
  if (state.generalReport) {
    data.generalReport = {
      path: state.generalReport.path || null,
      markdown: state.generalReport.markdown || null
    };
  }
  if (data.calibrationReport && data.calibrationReport.markdown && data.calibrationReport.markdown.length > 200000) {
    data.calibrationReport.markdown = null;
  }
  if (data.generalReport && data.generalReport.markdown && data.generalReport.markdown.length > 200000) {
    data.generalReport.markdown = null;
  }
  if (out && out.status) data.status = out.status;
  return data;
}

function finalResult(state, extra = {}) {
  const base = summarizeState(state);
  return {
    ...base,
    probe: summarizeProbe(state.probe),
    calibration: {
      plan: state.calibrationPlan || null,
      measurement: state.calibrationMeasurement || null,
      offset: state.calibrationOffset || null,
      verify: state.calibrationVerify || null,
      reportPath: state.calibrationReport && state.calibrationReport.path
        ? state.calibrationReport.path
        : null,
      reportMarkdown: state.calibrationReport && state.calibrationReport.markdown
        ? state.calibrationReport.markdown
        : null
    },
    general: {
      symptom: state.symptom || null,
      visualEvidence: state.visualEvidence || null,
      generalDiagnosis: state.generalDiagnosis || null,
      activeTests: state.activeTests || null,
      reportPath: state.generalReport && state.generalReport.path
        ? state.generalReport.path
        : null,
      reportMarkdown: state.generalReport && state.generalReport.markdown
        ? state.generalReport.markdown
        : null
    },
    jointIdentify: state.jointIdentify || null,
    ...extra
  };
}

/**
 * 与 workflow.runTask 相同的执行语义，但多了 phase/patch 事件。
 * steps 显式传入，避免 calibration/general 的任务被误当成旧 STEPS。
 */
async function executeSteps({ ctx, task, steps, state, until, onStep }) {
  for (const step of steps) {
    if (step.when && !step.when(task, state)) {
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'skipped'
      });
      if (until === step.id) break;
      continue;
    }
    const skill = skills.get(step.skill);
    if (!skill) {
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'skipped',
        reason: `未注册 skill: ${step.skill}`
      });
      if (until === step.id) break;
      continue;
    }

    currentPhase = step.id;
    emit({
      type: 'phase',
      id: step.id,
      title: step.title,
      label: PHASE_LABELS[step.id] || step.title,
      status: 'start'
    });
    const t0 = Date.now();
    try {
      const input = typeof step.input === 'function' ? step.input(task, state) : step.input || {};
      const out = await skill.run(ctx, input);
      if (out && out.state) Object.assign(state, out.state);
      const ms = Date.now() - t0;
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'done',
        ms
      });
      emit({ type: 'patch', phase: step.id, data: extractPatch(step.id, state, out) });
      if (onStep) await onStep(step, state, out);
    } catch (err) {
      emit({
        type: 'phase',
        id: step.id,
        title: step.title,
        label: PHASE_LABELS[step.id] || step.title,
        status: 'error',
        error: err.message
      });
      currentPhase = null;
      throw err;
    }
    currentPhase = null;
    if (until === step.id) break;
  }
  return state;
}

async function runWorkflow(command, flags) {
  const route = MODES[command];
  if (!route) {
    fatal(`未知命令：${command}`, 2);
    return;
  }
  const ctx = makeEventCtx();
  if (!ctx.remote.host) {
    fatal('缺少机器人 IP。IP 必须来自用户本次输入；客户端不会从历史记录读取。', 2);
    return;
  }
  const confirm = flags.confirm === true;
  const motionApproved = flags['motion-approved'] === true || ctx.motionApproved === true;
  const stopPlan = flags['stop-plan'] || process.env.ROBAN_STOP_PLAN || '';

  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });
  ctx.log(`[ctx] mode=${command} confirm=${confirm} motionApproved=${motionApproved}`);
  ctx.log(`[safety] ATTENTION loaded sha256=${rules.sha256.slice(0, 12)}`);

  const task = TASKS[route.task];
  const state = {
    confirmRepair: confirm,
    motionApproved,
    stopPlan
  };
  emit({
    type: 'hello',
    command,
    task: task.id,
    taskTitle: task.title,
    confirm,
    motionApproved,
    demo: false,
    version: VERSION
  });

  const steps = stepsForTask(task);
  await executeSteps({ ctx, task, steps, state, until: route.until });
  const result = finalResult(state, { command, task: task.id, mode: command });
  emit({ type: 'result', data: result });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
}

async function runCalibration(command, flags) {
  const ctx = makeEventCtx();
  if (!ctx.remote.host) {
    fatal('缺少机器人 IP。IP 必须来自用户本次输入；客户端不会从历史记录读取。', 2);
    return;
  }
  ctx.calibrationDir = dataDir('calibration');
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });

  const jointId = num(flags.joint);
  if (!Number.isFinite(jointId) || jointId < 1 || jointId > 22) {
    fatal('关节 ID 必须是 1–22 的整数。', 2);
    return;
  }

  emit({
    type: 'hello',
    command,
    task: 'roban-zero-calibration',
    taskTitle: 'Roban 零位标定（人工在环）',
    demo: false,
    version: VERSION
  });

  if (command === 'calibrate-verify') {
    const expectedOffset = num(flags['expected-offset']);
    if (!Number.isFinite(expectedOffset)) {
      fatal('复检需要 --expected-offset。', 2);
      return;
    }
    currentPhase = 'verify';
    emit({ type: 'phase', id: 'verify', title: '复检 offset', label: '复检', status: 'start' });
    const t0 = Date.now();
    const out = await skills.get('calibration-verify').run(ctx, {
      jointId,
      layer: flags.layer || 'pose',
      expectedOffset
    });
    emit({ type: 'phase', id: 'verify', title: '复检 offset', label: '复检', status: 'done', ms: Date.now() - t0 });
    const state = { calibrationVerify: out, jointId };
    emit({ type: 'patch', phase: 'verify', data: extractPatch('verify', state, out) });
    emit({ type: 'result', data: finalResult(state, { command, mode: command }) });
    emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
    currentPhase = null;
    return;
  }

  const task = calibrationWorkflow.TASKS['roban-zero-calibration'];
  const state = {
    jointId,
    layer: flags.layer || 'pose',
    expectedAngle: num(flags['expected-angle']),
    actualAngle: num(flags['actual-angle']),
    captureFile: flags.capture || undefined,
    sign: num(flags.sign, 1),
    note: flags.note || '',
    calibrationDir: ctx.calibrationDir
  };
  if (!Number.isFinite(state.expectedAngle)) {
    fatal('标定需要 --expected-angle（期望角度）。', 2);
    return;
  }
  if (!Number.isFinite(state.actualAngle) && !state.captureFile) {
    fatal('标定需要实际角度：--actual-angle 或 --capture。<capture>', 2);
    return;
  }

  await executeSteps({
    ctx,
    task,
    steps: calibrationWorkflow.STEPS,
    state,
    until: 'report'
  });
  emit({ type: 'result', data: finalResult(state, { command, mode: command }) });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
}

async function runJointIdentify(flags) {
  const ctx = makeEventCtx();
  if (!ctx.remote.host) {
    fatal('缺少机器人 IP。IP 必须来自用户本次输入；客户端不会从历史记录读取。', 2);
    return;
  }
  ctx.calibrationDir = dataDir('calibration');
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });

  const phase = flags.phase || 'baseline';
  if (!['baseline', 'diff', 'zero'].includes(phase)) {
    fatal('阶段必须是 baseline / diff / zero。', 2);
    return;
  }
  if (flags['control-approved'] !== true) {
    fatal('控制读需要用户逐次批准：缺少 --control-approved。', 3);
    return;
  }
  ctx.controlApproved = true;

  emit({
    type: 'hello',
    command: 'joint-identify',
    task: 'joint-identify',
    taskTitle: `关节 ID 识别 · ${phase}`,
    demo: false,
    version: VERSION
  });

  const jointId = num(flags.joint, null);
  currentPhase = 'control-read';
  emit({
    type: 'phase',
    id: 'control-read',
    title: '刷新并读取关节角（StateJump setStatus → reset）',
    label: '控制读',
    status: 'start'
  });
  const out = await skills.get('joint-identify').run(ctx, {
    phase,
    controlApproved: true,
    jointId,
    expectedZero: num(flags['expected-zero'], 0),
    stateDir: path.join(ctx.calibrationDir, 'state')
  });
  const nonFailureStatuses = new Set([
    'baseline_saved',
    'identified',
    'zero_captured',
    'need_baseline',
    'need_identification',
    'no_clear_motion',
    'ambiguous'
  ]);
  const failedStatuses = new Set(['failed', 'blocked', 'release_failed', 'refresh_failed', 'read_failed']);
  const statusVal = out && out.status;
  const isFailure = !statusVal || failedStatuses.has(statusVal) || !nonFailureStatuses.has(statusVal);
  emit({
    type: 'phase',
    id: 'control-read',
    title: '刷新并读取关节角（StateJump setStatus → reset）',
    label: '控制读',
    status: isFailure ? 'error' : 'done'
  });
  const state = { jointIdentify: out };
  emit({ type: 'patch', phase: 'control-read', data: extractPatch('control-read', state, out) });
  emit({ type: 'result', data: finalResult(state, { command: 'joint-identify', mode: phase }) });
  if (isFailure) {
    const message = (out && (out.error || out.reason)) || `控制读未成功（status=${out && out.status}），已阻断后续标定。`;
    emit({ type: 'done', ok: false, exitCode: 1, message, durationMs: Date.now() - STARTED_AT });
    process.exitCode = 1;
  } else {
    emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
  }
  currentPhase = null;
}

async function runVisual(flags) {
  const ctx = makeEventCtx();
  ctx.diagnosisDir = dataDir('diagnosis');
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });

  const description = typeof flags.description === 'string' ? flags.description : '';
  const images = Array.isArray(flags.image) ? flags.image : flags.image ? [flags.image] : [];
  const captures = Array.isArray(flags.capture) ? flags.capture : flags.capture ? [flags.capture] : [];
  if (!description && !images.length && !captures.length) {
    fatal('视觉诊断至少需要描述或一张图片。', 2);
    return;
  }

  let visionObservations = null;
  if (flags.observations) {
    const file = path.isAbsolute(flags.observations)
      ? flags.observations
      : path.resolve(process.cwd(), flags.observations);
    visionObservations = JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  emit({
    type: 'hello',
    command: 'visual',
    task: 'roban-general-diagnosis',
    taskTitle: '泛用视觉诊断',
    demo: false,
    requiresHost: false,
    version: VERSION
  });

  const task = generalWorkflow.TASKS['roban-general-diagnosis'];
  const state = {
    description,
    part: flags.part || null,
    since: flags.since || null,
    recentChanges: flags.recent || null,
    errorText: flags.error || null,
    images,
    captures,
    visionObservations,
    diagnosisDir: ctx.diagnosisDir,
    confirmRepair: flags.confirm === true,
    skipProbe: !ctx.remote.host
  };
  if (ctx.remote.host) {
    ctx.log('[visual] 检测到机器人地址，将追加只读 probe/selfcheck');
  } else {
    ctx.log('[visual] 没有机器人地址，只基于描述/图片/视觉观察诊断');
  }
  await executeSteps({
    ctx,
    task,
    steps: generalWorkflow.STEPS,
    state,
    until: 'report'
  });
  emit({ type: 'result', data: finalResult(state, { command: 'visual', mode: 'visual' }) });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
}

/* ------------------------------------------------------------------ */
/* 演示模式：用真实规则 + 真实知识库跑一份合成证据，不连接、不执行修复。 */
/* ------------------------------------------------------------------ */

function demoProbe(scenario) {
  const healthy = scenario === 'healthy';
  const missingNodes = healthy
    ? selfcheck.EXPECTED_NODES.slice()
    : selfcheck.EXPECTED_NODES.filter((node) => node !== '/chin_camera');
  const probe = {
    time: '2026-11-26 10:24:00 +0800',
    uptime: '2 days, 4:12',
    uptimeSeconds: 187920,
    sshOk: true,
    sshExitCode: 0,
    ntpSynced: 'yes',
    diskUsedPct: 37,
    memAvailMb: 2140,
    memTotalMb: 7844,
    usbServo: 'OK',
    usbCam: 'OK',
    videoNodeCount: 3,
    rosMaster: 'OK',
    nodeCount: missingNodes.length,
    nodes: missingNodes,
    osRelease: 'Ubuntu 16.04.7 LTS',
    robotModel: 'Roban 1.0',
    rosDistro: 'kinetic',
    repo: { dir: 'OK', commitDate: '2024-03-18', commit: 'demo-2024-03' },
    boot: {
      lightdm: 'OK',
      autologinUser: 'lemon',
      autologinTimeout: '0',
      startScript: 'OK',
      roscoreProcs: 2
    },
    zeroPoint: { officialOffset: 'OK', officialOffsetLines: 22, stairOffset: 'OK' },
    chinLaunch: 'OK',
    officialCheck: { path: 'OK', size: 2408, items: ['joint', 'camera', 'battery'] },
    usb: { realsense: 'OK', deviceCount: 9 },
    topics: {
      count: 64,
      footPressure: ['/foot_pressure/left', '/foot_pressure/right'],
      sensorHub: ['/sensor_hub/imu', '/sensor_hub/temperature']
    },
    bodyhubServices: 5,
    bodyhubNode: 'OK',
    bodyhubState: 'preReady',
    poseQueue: 0,
    jointQueue: 0,
    masterId: 0,
    jointAngles: [
      0, 0, 0, 0, -12.4, 0, 2.1, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    ],
    jointCount: 22,
    temperatures: [41, 38, 40, 39, 43, 37, 42, 40, 38, 41, 39,
      40, 42, 0, 0, 38, 41, 39, 0, 40, 0, 0],
    tempZeroIds: [14, 15, 19, 21, 22],
    servoScanIds: Array.from({ length: 22 }, (_, i) => i + 1),
    servoScanRaw: '1..22',
    rates: {
      cameraColor: 16.6,
      chinCamera: healthy ? 12.8 : null,
      battery: 20,
      imuTorso: null,
      sensorTemperature: null,
      micWakeup: null
    },
    battery: { voltage: 12.2, percentage: 0, present: 'True' },
    chinCameraNode: healthy ? 'OK' : 'UNREACHABLE',
    realsenseNode: 'OK',
    logs: {
      dxlBulkReadErrors: healthy ? 0 : 2,
      timerTimeouts: 0,
      roslogErrors: healthy ? 0 : 1,
      deadProcesses: healthy ? 0 : 1,
      deadProcessNames: healthy ? '' : 'chin_camera-3',
      masterUnreachableLogs: 0
    }
  };
  return probe;
}

async function runDemo(flags) {
  const scenario = flags.scenario === 'healthy' ? 'healthy' : 'camera';
  const ctx = makeEventCtx();
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });
  emit({
    type: 'hello',
    command: 'demo',
    task: 'roban-demo',
    taskTitle: scenario === 'healthy' ? '演示 · 健康基线' : '演示 · 下巴相机故障',
    demo: true,
    scenario,
    version: VERSION
  });
  ctx.log('[demo] 演示模式：合成证据 + 真实规则与知识库；不连接机器人，不执行任何修复。');

  const probe = demoProbe(scenario);
  const state = {};

  currentPhase = 'safety';
  emit({ type: 'phase', id: 'safety', title: '执行前安全审查', label: '安全审查', status: 'start' });
  await sleep(450);
  emit({ type: 'phase', id: 'safety', title: '执行前安全审查', label: '安全审查', status: 'done', ms: 12 });
  emit({ type: 'patch', phase: 'safety', data: { rules: { path: path.basename(rules.path), sha256: rules.sha256, loadedAt: rules.loadedAt } } });

  currentPhase = 'probe';
  emit({ type: 'phase', id: 'probe', title: '只读基线探测', label: '只读探测', status: 'start' });
  ctx.log('[probe] 连接 lemon-NUC8i3BEH（演示合成，不发送 SSH）');
  await sleep(900);
  state.probe = probe;
  emit({ type: 'phase', id: 'probe', title: '只读基线探测', label: '只读探测', status: 'done', ms: 812 });
  emit({ type: 'patch', phase: 'probe', data: extractPatch('probe', state) });

  currentPhase = 'selfcheck';
  emit({ type: 'phase', id: 'selfcheck', title: '规则化自检判定', label: '规则自检', status: 'start' });
  await sleep(700);
  const evaluated = selfcheck.evaluate(probe);
  state.checks = evaluated.checks;
  state.summary = evaluated.summary;
  ctx.log(`[selfcheck] ok=${evaluated.summary.ok} warn=${evaluated.summary.warn} fail=${evaluated.summary.fail} unknown=${evaluated.summary.unknown}`);
  emit({ type: 'phase', id: 'selfcheck', title: '规则化自检判定', label: '规则自检', status: 'done', ms: 486 });
  emit({ type: 'patch', phase: 'selfcheck', data: extractPatch('selfcheck', state) });

  emit({ type: 'phase', id: 'baseline', title: '官方基线对照', label: '官方基线', status: 'skipped' });

  currentPhase = 'diagnose';
  emit({ type: 'phase', id: 'diagnose', title: '归因与候选原因', label: '归因分析', status: 'start' });
  await sleep(700);
  const diagnosis = diagnose.build(probe, state.checks);
  state.findings = diagnosis.findings;
  state.hypotheses = diagnosis.hypotheses;
  state.repairCandidates = diagnosis.repairCandidates;
  state.needsUserInput = diagnosis.needsUserInput;
  emit({ type: 'phase', id: 'diagnose', title: '归因与候选原因', label: '归因分析', status: 'done', ms: 12 });
  emit({ type: 'patch', phase: 'diagnose', data: extractPatch('diagnose', state) });

  currentPhase = 'plan';
  emit({ type: 'phase', id: 'plan', title: '故障分组 + 知识库检索 + 修复计划', label: '修复规划', status: 'start' });
  await sleep(800);
  const plan = await repairPlanSkill.run({ ...ctx, demo: true, recordTelemetry: false }, {
    probe,
    checks: state.checks,
    findings: state.findings,
    repairCandidates: state.repairCandidates,
    kbDir: ctx.kbDir
  });
  Object.assign(state, plan.state);
  ctx.log(
    `[plan] units=${plan.summary.units} ready=${plan.summary.ready} manual=${plan.summary.manual} ` +
    `kb_hits=${plan.summary.kbHits}`
  );
  emit({ type: 'phase', id: 'plan', title: '故障分组 + 知识库检索 + 修复计划', label: '修复规划', status: 'done', ms: 41 });
  emit({ type: 'patch', phase: 'plan', data: extractPatch('plan', state) });

  currentPhase = 'safety-review';
  emit({ type: 'phase', id: 'safety-review', title: '修复前安全审查', label: '安全检查', status: 'start' });
  await sleep(500);
  const actions = [];
  for (const item of state.plans || []) {
    for (const step of item.playbook || []) if (step.action) actions.push(step.action);
  }
  const review = await skills.get('safety').run(ctx, {
    actions: [...new Set(actions)],
    motionApproved: false,
    stopPlan: '',
    execute: false
  });
  state.safety = review;
  emit({ type: 'phase', id: 'safety-review', title: '修复前安全审查', label: '安全检查', status: 'done', ms: 18 });
  emit({ type: 'patch', phase: 'safety-review', data: extractPatch('safety-review', state) });

  currentPhase = 'repair';
  emit({ type: 'phase', id: 'repair', title: '并行修复（演示 dry-run）', label: '修复执行', status: 'start' });
  ctx.log('[repair] 演示模式：只生成 dry-run 结果，不连接机器人、不重启节点');
  await sleep(900);
  const outcomes = (state.plans || []).map((item) => ({
    unitId: item.unitId,
    component: item.component,
    status: item.status === 'ready' ? 'dry_run' : item.status === 'blocked' ? 'blocked' : 'manual_required',
    planSource: item.source,
    executedSource: null,
    caseId: item.caseId || null,
    durationMs: 0,
    attempts: [],
    failureNote: null,
    targets: item.unit ? item.unit.targets : []
  }));
  state.repairParallel = {
    mode: 'dry_run',
    executed: 0,
    concurrency: 3,
    maxConcurrency: 0,
    durationMs: 0,
    summary: {
      total: outcomes.length,
      success: 0,
      failed: 0,
      blocked: outcomes.filter((item) => item.status === 'blocked').length,
      manual_required: outcomes.filter((item) => item.status === 'manual_required').length,
      dry_run: outcomes.filter((item) => item.status === 'dry_run').length,
      mode: 'dry_run'
    },
    outcomes
  };
  emit({ type: 'phase', id: 'repair', title: '并行修复（演示 dry-run）', label: '修复执行', status: 'done', ms: 26 });
  emit({ type: 'patch', phase: 'repair', data: extractPatch('repair', state) });

  emit({ type: 'phase', id: 'verify', title: '复检', label: '复检', status: 'skipped' });
  emit({ type: 'phase', id: 'learn', title: '经验写回知识库', label: '经验回写', status: 'skipped' });
  emit({ type: 'phase', id: 'report', title: '生成报告', label: '生成报告', status: 'skipped' });

  const result = finalResult(state, {
    command: 'demo',
    mode: 'demo',
    demo: true,
    scenario,
    demoNote: '演示使用合成证据与真实规则/知识库；未连接机器人，未执行修复，未写入知识库或报告。'
  });
  emit({ type: 'result', data: result });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
  currentPhase = null;
}

async function main() {
  const argv = process.argv.slice(2);
  const { positionals, flags } = parseArgs(argv);
  const command = positionals[0] || 'selfcheck';

  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
  });

  if (['selfcheck', 'probe', 'diagnose', 'all', 'plan', 'repair', 'verify', 'auto'].includes(command)) {
    await runWorkflow(command, flags);
    return;
  }
  if (command === 'calibrate' || command === 'calibrate-verify') {
    await runCalibration(command, flags);
    return;
  }
  if (command === 'joint-identify') {
    await runJointIdentify(flags);
    return;
  }
  if (command === 'visual') {
    await runVisual(flags);
    return;
  }
  if (command === 'demo') {
    await runDemo(flags);
    return;
  }
  fatal(`未知命令：${command}`, 2);
}

main().catch((err) => {
  fatal(err && err.message ? err.message : err);
  process.exitCode = 1;
});
