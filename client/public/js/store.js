import { uid, truncate } from './util.js';

const SETTINGS_KEY = 'robanlab.console.settings.v1';

const DEFAULT_SETTINGS = {
  theme: 'light',
  sshUser: 'lemon',
  sshPort: 22,
  concurrency: 3
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      // 安全边界：绝不在本地存储里保存机器人地址。
      host: undefined
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

export const state = {
  booted: false,
  route: 'chat',
  routeQuery: new URLSearchParams(),
  sessions: [],
  activeSessionId: null,
  runs: new Map(),
  run: null,
  status: null,
  attention: null,
  model: null,
  modelTest: null,
  chat: {
    streaming: false,
    controller: null,
    messageId: null,
    sessionId: null,
    startedAt: 0,
    model: null
  },
  pendingChatText: null,
  settings: loadSettings(),
  pendingIntent: null,
  pendingApproval: false,
  approval: null,
  pendingControl: null,
  attachments: [],
  composerValue: '',
  slash: { open: false, index: 0, items: [] },
  inspectorTab: 'run',
  inspectorOpen: false,
  sidebarOpen: false,
  modal: null,
  drawer: null,
  toasts: [],
  kb: null,
  kbFilter: { query: '', segment: 'all' },
  kbCaseId: null,
  kbHeatmap: null,
  kbHeatmapLoading: false,
  kbHeatmapDays: '',
  kbSearch: { query: '', loading: false, result: null },
  fleet: {
    robots: [],
    loading: false,
    selected: [],
    busy: false,
    message: '',
    batch: null,
    report: null,
    result: null,
    password: '',
    approval: false,
    newId: '',
    newHost: ''
  },
  motion: {
    registry: null,
    loading: false,
    error: null,
    catalogGroup: 'primary',
    selectedCaseId: 'CP-HEAD-SWEEP',
    casePreview: null,
    caseLoading: false,
    faultText: '',
    faultLlmMode: 'auto',
    supportMode: 'ground_then_suspended',
    includeHead: true,
    includeArms: true,
    includeLegs: true,
    faultDraft: null,
    faultParsing: false,
    faultError: null,
    selectedJoints: [],
    confirming: false,
    confirmation: null,
    plan: null,
    planning: false,
    planError: null,
    prepared: null,
    preparing: false,
    prepareError: null,
    mode: 'simulate',
    debug: false,
    approval: {
      confirm: false,
      motionApproved: false,
      previewConfirmed: false,
      operatorPresent: false,
      workspaceClear: false,
      supportConfirmed: false,
      commissioningApproved: false,
      stopPlan: '',
      suspension: {}
    },
    executing: false,
    executeError: null,
    record: null,
    executions: [],
    persistedExecutions: [],
    observing: false,
    observeError: null,
    observation: {
      physicalMotionMatchesPreview: null,
      directionCorrect: null,
      visiblePoseOffset: null,
      unusualNoiseOrSlip: null,
      inabilityToHold: null,
      notes: ''
    }
  },
  reports: null,
  reportId: null,
  reportContent: null,
  reportFilter: 'all',
  reportQuery: '',
  calibrationData: null,
  calTab: 'calibrate',
  calResult: null,
  calResultRunId: null,
  calSelectedJoint: 7,
  calCapture: '',
  calRunning: false,
  calVerify: { offset: '' },
  calForm: {
    jointId: 7,
    layer: 'pose',
    expectedAngle: 0,
    actualAngle: '',
    sign: 1,
    note: ''
  },
  identify: {
    phase: null,
    result: null,
    runId: null,
    baseline: null,
    diff: null,
    zero: null,
    jointId: null
  },
  diagnosis: {
    description: '',
    part: 'arm',
    since: '',
    recent: '',
    error: '',
    images: [],
    result: null,
    runId: null,
    submitting: false,
    obsOpen: true,
    useJson: false,
    jsonText: '',
    observations: {
      scene: '',
      robotPose: '',
      affectedPart: '',
      cables: '',
      connectors: '',
      leds: '',
      screenText: '',
      damage: '',
      visibleFacts: '',
      uncertainties: ''
    }
  },
  loadingKb: false,
  loadingReports: false,
  loadingCalibration: false,
  settingsOpen: false,
  runFocusMessageId: null,
  // 学生代码受控修复（模型动作 code_repair）：只读预览 Diff → 明确确认后备份写入 → 可选回滚
  codeRepair: {
    targetPath: '',
    resolvedMode: '',
    edits: [],
    reason: '',
    planId: null,
    preview: null,
    apply: null,
    rollback: null,
    backups: [],
    pendingRollback: null,
    busy: false,
    error: null,
    generation: 0
  }
};

export function applyTheme() {
  const theme = state.settings.theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function saveSettings(patch = {}) {
  const next = { ...state.settings, ...patch };
  if (!['dark', 'light'].includes(next.theme)) next.theme = 'dark';
  next.sshPort = Math.min(65535, Math.max(1, Number(next.sshPort) || 22));
  next.concurrency = Math.min(5, Math.max(1, Number(next.concurrency) || 3));
  next.sshUser = String(next.sshUser || 'lemon').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'lemon';
  delete next.host;
  state.settings = next;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch (_) { /* private mode */ }
  applyTheme();
}

export function resetSettings() {
  state.settings = { ...DEFAULT_SETTINGS };
  try {
    localStorage.removeItem(SETTINGS_KEY);
  } catch (_) { /* ignore */ }
  applyTheme();
}

export function createSession(title) {
  const session = {
    id: uid('session'),
    serverId: null,
    title: title || '新的诊断会话',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    robot: null,
    status: 'idle',
    messages: [],
    runIds: [],
    lastPlan: null,
    lastResult: null,
    approvedRepair: null
  };
  state.sessions.unshift(session);
  state.activeSessionId = session.id;
  return session;
}

export function ensureSession() {
  const active = activeSession();
  if (active) return active;
  return createSession();
}

export function activeSession() {
  if (!state.activeSessionId) return null;
  return state.sessions.find((item) => item.id === state.activeSessionId) || null;
}

export function findSession(id) {
  return state.sessions.find((item) => item.id === id) || null;
}

export function selectSession(id) {
  const session = findSession(id);
  if (!session) return null;
  state.activeSessionId = id;
  session.updatedAt = Date.now();
  return session;
}

export function deleteSession(id) {
  const index = state.sessions.findIndex((item) => item.id === id);
  if (index < 0) return;
  state.sessions.splice(index, 1);
  if (state.activeSessionId === id) {
    state.activeSessionId = state.sessions[0] ? state.sessions[0].id : null;
  }
}

export function touchSession(session) {
  if (!session) return;
  session.updatedAt = Date.now();
  if (session.title === '新的诊断会话') {
    // 标题在收到第一条用户消息时再生成，这里保持默认。
  }
}

export function addMessage(session, message) {
  const msg = {
    id: uid('msg'),
    at: Date.now(),
    role: 'assistant',
    ...message
  };
  session.messages.push(msg);
  touchSession(session);
  return msg;
}

export function setSessionTitleFromText(session, text) {
  if (!session) return;
  if (session.messages.some((msg) => msg.role === 'user' && msg.id !== session.messages[session.messages.length - 1]?.id)) {
    return;
  }
  const clean = String(text || '')
    .replace(/^\/\S+\s*/, '')
    .replace(/^请|^帮我|^麻烦/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean) session.title = truncate(clean, 26);
}

export function setRobot(session, robot) {
  if (!session) return;
  session.robot = robot ? { ...robot, connectedAt: Date.now() } : null;
  session.lastPlan = null;
  session.approvedRepair = null;
  touchSession(session);
}

export function getRun(id) {
  return state.runs.get(id) || null;
}

export function createRun({ id, label, demo, action, command, mode, sessionId }) {
  const run = {
    id,
    label,
    demo: demo === true,
    action,
    command,
    mode,
    sessionId,
    status: 'running',
    startedAt: Date.now(),
    endedAt: null,
    phases: [],
    activePhase: null,
    logs: [],
    patch: {},
    result: null,
    error: null,
    fatal: false,
    rules: null,
    commandInfo: null,
    done: false
  };
  state.runs.set(id, run);
  state.run = run;
  return run;
}

export function appendLog(run, log) {
  if (!run) return;
  run.logs.push({
    ts: log.ts || new Date().toISOString(),
    level: log.level || 'info',
    text: String(log.text || '').slice(0, 4000),
    phase: log.phase || null
  });
  if (run.logs.length > 900) run.logs.splice(0, run.logs.length - 900);
}

export function applyRunEvent(run, event) {
  if (!run || !event) return;
  switch (event.type) {
    case 'hello': {
      run.commandInfo = event;
      run.demo = event.demo === true || run.demo;
      run.command = event.command || run.command;
      run.taskTitle = event.taskTitle || run.taskTitle;
      if (event.demo) run.demo = true;
      break;
    }
    case 'rules': {
      run.rules = {
        path: event.path,
        sha256: event.sha256,
        loadedAt: event.loadedAt
      };
      break;
    }
    case 'phase': {
      const phase = {
        id: event.id,
        title: event.title || event.id,
        label: event.label || event.title || event.id,
        status: event.status,
        ms: event.ms,
        error: event.error || null
      };
      const existing = run.phases.find((item) => item.id === event.id);
      if (existing) {
        Object.assign(existing, phase);
      } else {
        run.phases.push(phase);
      }
      if (event.status === 'start') run.activePhase = event.id;
      if (['done', 'skipped', 'error'].includes(event.status) && run.activePhase === event.id) {
        run.activePhase = null;
      }
      break;
    }
    case 'log':
      appendLog(run, event);
      break;
    case 'patch':
      Object.assign(run.patch, event.data || {});
      break;
    case 'result':
      run.result = event.data || null;
      if (run.result && run.result.probe) run.patch.probe = run.result.probe;
      if (run.result && run.result.checks) run.patch.checks = run.result.checks;
      if (run.result && run.result.summary) run.patch.summary = run.result.summary;
      if (run.result && run.result.plans) run.patch.plans = run.result.plans;
      if (run.result && run.result.kbLookups) run.patch.kbLookups = run.result.kbLookups;
      if (run.result && run.result.planSummary) run.patch.planSummary = run.result.planSummary;
      if (run.result && run.result.safety) run.patch.safety = run.result.safety;
      break;
    case 'fatal':
      run.error = event.message || '运行失败';
      run.fatal = true;
      break;
    case 'run-end':
      run.status = event.ok === false ? 'failed' : 'completed';
      run.done = true;
      run.endedAt = Date.now();
      run.error = event.error || run.error;
      run.exitCode = event.exitCode;
      for (const phase of run.phases) {
        if (phase.status === 'start') phase.status = 'stopped';
      }
      run.activePhase = null;
      break;
    default:
      break;
  }
}

export function registerPlanFromRun(session, run) {
  if (!session || !run || run.demo) return;
  const patch = run.patch || {};
  if (Array.isArray(patch.plans) && patch.planSummary) {
    session.lastPlan = {
      at: Date.now(),
      host: session.robot ? session.robot.host : null,
      runId: run.id,
      plans: patch.plans,
      planSummary: patch.planSummary,
      recurrences: patch.recurrences || [],
      safety: patch.safety || null
    };
  }
  if (patch.safety && session.lastPlan) {
    session.lastPlan.safety = patch.safety;
  }
  if (run.result && run.result.safety && session.lastPlan) {
    session.lastPlan.safety = run.result.safety;
  }
}

export function planIsFresh(session) {
  if (!session || !session.lastPlan) return false;
  return Date.now() - session.lastPlan.at < 20 * 60 * 1000;
}

export function routePage() {
  return state.route;
}

export function parseHash() {
  const raw = (location.hash || '#/').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  const page = segments[0] || 'chat';
  return { page, segments, query: new URLSearchParams(queryPart || '') };
}

export function navigate(page, params = {}) {
  const query = new URLSearchParams(params).toString();
  const target = page === 'chat' || !page ? '#/' : `#/${page}${query ? `?${query}` : ''}`;
  if (location.hash === target) {
    state.routeQuery = new URLSearchParams(query);
    state.route = page || 'chat';
    return;
  }
  location.hash = target;
}

export function setRouteFromHash() {
  const parsed = parseHash();
  state.route = parsed.page;
  state.routeQuery = parsed.query;
}

export function suggestionText() {
  return [
    '我可以做这些事：',
    '· 只读自检：检查 22 个关节、BodyHub、相机、电池与日志',
    '· 修复计划：分组故障并查知识库，不动机器人',
    '· 自动修复 dry-run：完整演练，真正执行前需要二次确认',
    '· 零位标定 / 关节 ID 识别 / 视觉诊断',
    '',
    '也可以直接用 /selfcheck、/plan、/auto、/calibrate、/diagnose。'
  ].join('\n');
}
