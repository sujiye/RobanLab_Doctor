'use strict';

const fs = require('fs');
const path = require('path');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const reportSkill = require('../../../skills/report.js');
const acceptanceReport = require('../../../skills/acceptance-report.js');
const { safeId } = require('../../../skills/inspection/history.js');
const { spawn } = require('child_process');
const readline = require('readline');
const crypto = require('crypto');
const { DATA_ROOT, KB_ROOT, ADAPTER, REPO, RUN_TIMEOUT_MS, MAX_CONCURRENT_RUNS } = require('../config.js');
const { dataPath, dataRel, nowIso } = require('../paths.js');
const {
  activeRunsByKey, notifyRunSlot, sessions, runLockKey, activity, runs, anyActiveRun,
  publicRobotRef
} = require('../runtime.js');
const { planForRobot, syncSessionRobots } = require('../robots.js');
const { classifySelfcheckStatus } = require('../locks.js');

function adapterEnv({ robot, settings, approval }) {
  const env = { ...process.env };
  // 绝不继承 shell 里可能存在的默认/历史地址。
  for (const key of Object.keys(env)) {
    if (key.startsWith('ROBAN_')) delete env[key];
  }
  if (robot) {
    env.ROBAN_HOST = robot.host;
    env.ROBAN_USER = robot.user;
    env.ROBAN_PORT = String(robot.port);
    if (robot.proxy) env.ROBAN_PROXY = robot.proxy;
    if (robot.id) env.ROBAN_ROBOT_ID = robot.id;
    // 内存临时密码仅在当次子进程环境变量中传递，不写盘、不进日志
    if (robot._password) env.ROBAN_SSH_PASSWORD_MEM = robot._password;
  }
  if (settings && Number.isInteger(settings.concurrency)) {
    env.ROBAN_REPAIR_CONCURRENCY = String(Math.max(1, Math.min(5, settings.concurrency)));
  }
  if (settings && settings.preserveRobotIdentity === true) {
    env.ROBAN_PRESERVE_ROBOT_IDENTITY = '1';
  }
  if (approval && approval.stopPlan) env.ROBAN_STOP_PLAN = String(approval.stopPlan).slice(0, 600);
  // 桌面客户端把可写数据放在用户目录；Web 模式下 DATA_ROOT 就是仓库根目录。
  env.ROBAN_DATA_DIR = DATA_ROOT;
  env.ROBAN_KB_DIR = KB_ROOT;
  env.ROBAN_REPORT_DIR = dataPath('reports');
  env.ROBAN_CALIBRATION_DIR = dataPath('calibration');
  env.ROBAN_DIAGNOSIS_DIR = dataPath('diagnosis');
  // 允许桌面壳指定兼容的 OpenSSH；该变量不包含机器人地址或密钥。
  if (process.env.ROBAN_SSH_BIN) env.ROBAN_SSH_BIN = process.env.ROBAN_SSH_BIN;
  return env;
}

function pushEvent(run, event) {
  const payload = { ...event };
  run.eventSeq = (run.eventSeq || 0) + 1;
  payload.__sse = run.eventSeq;
  run.events.push(payload);
  if (run.events.length > 8000) run.events.splice(0, run.events.length - 8000);
  const frame = `id: ${payload.__sse}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of run.clients) {
    try {
      client.write(frame);
    } catch (_) {
      run.clients.delete(client);
    }
  }
}

function finishRun(run, ok, extra = {}) {
  if (run.status !== 'running') return;
  run.status = ok ? 'completed' : 'failed';
  run.finishedAt = Date.now();
  run.exitCode = extra.exitCode == null ? run.exitCode : extra.exitCode;
  run.error = extra.error || run.error || null;
  pushEvent(run, {
    type: 'run-end',
    ok,
    status: run.status,
    error: run.error,
    exitCode: run.exitCode,
    durationMs: run.finishedAt - run.startedAt
  });
  if (run.lockKey && activeRunsByKey.get(run.lockKey) === run.id) {
    activeRunsByKey.delete(run.lockKey);
    notifyRunSlot();
  }
  if (run.timeoutTimer) {
    clearTimeout(run.timeoutTimer);
    run.timeoutTimer = null;
  }
  setTimeout(() => {
    for (const client of run.clients) {
      try { client.end(); } catch (_) { /* ignore */ }
    }
    run.clients.clear();
  }, 250);
}

function applyPlanSafety(session, robot, safety) {
  if (!session || !safety) return;
  const plan = planForRobot(session, robot);
  if (plan) plan.safety = safety;
  if (robot && robot.host && session.lastPlans instanceof Map) {
    const entry = session.lastPlans.get(robot.host);
    if (entry && entry !== plan) entry.safety = safety;
  }
}

function rememberPlan(run, event) {
  if (run.demo) return;
  // 真实执行计划只消费一次：执行运行自身产生的 plan patch 不再回填，
  // 避免同一次执行之后还能用旧计划再次确认。
  if (run.approval && run.approval.confirmRepair === true) return;
  if (event.type === 'patch' && event.data && Array.isArray(event.data.plans) && event.data.planSummary) {
    const session = sessions.get(run.sessionId);
    if (!session) return;
    const host = run.robot && run.robot.host ? run.robot.host : '';
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    const plan = {
      at: Date.now(),
      host,
      runId: run.id,
      plans: event.data.plans,
      planSummary: event.data.planSummary,
      recurrences: event.data.recurrences || [],
      safety: null
    };
    session.lastPlans.set(host, plan);
    syncSessionRobots(session);
  }
  if (event.type === 'patch' && event.data && event.data.safety) {
    const session = sessions.get(run.sessionId);
    if (session) applyPlanSafety(session, run.robot, event.data.safety);
  }
  if (event.type === 'result' && event.data) {
    const session = sessions.get(run.sessionId);
    if (session && event.data.safety) applyPlanSafety(session, run.robot, event.data.safety);
  }
}

function writeSelfcheckLedgerReport(robotId, eventData, robotHost, preserveRobotIdentity) {
  if (!eventData || !eventData.probe || !Array.isArray(eventData.checks) || !eventData.summary) {
    return null;
  }
  const rawProbe = eventData.probe;
  const normalizedProbe = {
    ...rawProbe,
    host: rawProbe.host || rawProbe.hostname || 'unknown',
    ip: rawProbe.ip || robotHost || ''
  };
  const markdown = reportSkill.buildMarkdown({
    probe: normalizedProbe,
    checks: eventData.checks,
    summary: eventData.summary,
    diagnosis: eventData.diagnosis || null,
    repair: eventData.repair || null,
    verify: eventData.verify || null,
    safety: eventData.safety || null,
    auto: eventData.auto || null,
    robotId,
    preserveRobotIdentity
  });
  const selfcheckDir = dataPath('reports', 'fleet', 'selfcheck');
  fs.mkdirSync(selfcheckDir, { recursive: true });
  const target = path.join(selfcheckDir, `${safeId(robotId)}.md`);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, markdown, 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    throw err;
  }
  return dataRel(target);
}

function handleAdapterEvent(run, event) {
  if (!event || typeof event !== 'object' || !event.type) return;
  if (event.type === 'result') {
    run.result = event.data || null;
    if (!run.demo && run.robot && run.robot.host && event.data && event.data.summary) {
      try {
        const probeHostname = (event.data.probe && (event.data.probe.hostname || event.data.probe.host)) || null;
        let matched = fleetRegistry.findByHost(DATA_ROOT, run.robot.host);
        if (!matched) {
          const requestedId = (run.robot.id && !fleetRegistry.get(DATA_ROOT, run.robot.id))
            ? run.robot.id
            : undefined;
          const reg = fleetRegistry.rememberConnected(DATA_ROOT, {
            id: requestedId,
            host: run.robot.host,
            user: run.robot.user || 'lemon',
            port: run.robot.port || 22,
            proxy: run.robot.proxy || null,
            hostname: probeHostname
          });
          matched = (reg && reg.robot) || fleetRegistry.findByHost(DATA_ROOT, run.robot.host);
        }
        if (matched) {
          if (!run.robot.id) run.robot.id = matched.id;
          const sum = event.data.summary;
          const sshOk = event.data.probe ? event.data.probe.sshOk !== false : true;
          const cls = classifySelfcheckStatus(sshOk, sum, event.data.checks || []);
          const preserveRobotIdentity = (run.settings && run.settings.preserveRobotIdentity !== undefined)
            ? run.settings.preserveRobotIdentity !== false
            : true;
          let selfcheckReportPath = null;
          try {
            selfcheckReportPath = writeSelfcheckLedgerReport(matched.id, event.data, run.robot.host, preserveRobotIdentity);
          } catch (_) { /* keep fallback below */ }
          if (!selfcheckReportPath) {
            selfcheckReportPath = event.data.reportPath
              || (matched.lastSelfcheck && matched.lastSelfcheck.reportPath)
              || null;
          }
          fleetRegistry.updateSelfcheck(DATA_ROOT, matched.id, {
            status: cls.status,
            criticalUnknown: cls.criticalUnknown,
            criticalUnknownIds: cls.criticalUnknownIds,
            hostname: probeHostname,
            robotModel: (event.data.probe && event.data.probe.robotModel) || null,
            summary: sum,
            reportPath: selfcheckReportPath,
            error: sshOk ? null : 'SSH 不可达'
          });
          let generated = null;
          try {
            generated = acceptanceReport.generateAcceptanceReport(DATA_ROOT, {
              robotId: matched.id,
              preserveRobotIdentity
            });
          } catch (_) { /* keep run flow intact */ }
          if (generated && generated.reportPath) {
            const rawMd = typeof generated.markdown === 'string' ? generated.markdown : '';
            const safeMd = rawMd.length > 200 * 1024 ? `${rawMd.slice(0, 200 * 1024)}\n\n…（内容过长，请打开完整报告文件查看）` : rawMd;
            event.data = {
              ...event.data,
              fleetRobotId: matched.id,
              acceptanceReport: {
                robotId: generated.robotId,
                host: preserveRobotIdentity ? generated.host : null,
                overallStatus: generated.overallStatus,
                recommendation: generated.recommendation,
                reportPath: generated.reportPath,
                motionSummary: generated.motionSummary,
                markdown: safeMd
              }
            };
            run.result = event.data;
          }
        }
      } catch (_) { /* keep run flow intact */ }
    }
  }
  if (event.type === 'done') {
    run.exitCode = event.exitCode == null ? 0 : event.exitCode;
    if (event.ok === false) {
      run.error = run.error || event.message || '运行未完成';
    }
    finishRun(run, event.ok !== false);
    return;
  }
  rememberPlan(run, event);
  pushEvent(run, event);
}

function spawnRun(run, rawRobot) {
  const env = adapterEnv({
    robot: rawRobot || run.robot,
    settings: run.settings,
    approval: run.approval
  });
  // 在 Electron 主进程里 process.execPath 是 electron.exe；用
  // ELECTRON_RUN_AS_NODE=1 让 adapter 以 Node 方式启动，而不是再开一个窗口。
  const childEnv = process.versions.electron
    ? { ...env, ELECTRON_RUN_AS_NODE: '1' }
    : env;
  const child = spawn(process.execPath, [ADAPTER, ...run.args], {
    cwd: REPO,
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  run.child = child;

  const out = readline.createInterface({ input: child.stdout });
  out.on('line', (line) => {
    const text = String(line || '').trim();
    if (!text) return;
    let event;
    try {
      event = JSON.parse(text);
    } catch (_) {
      event = { type: 'log', level: 'info', text: text.slice(0, 4000) };
    }
    handleAdapterEvent(run, event);
  });

  const err = readline.createInterface({ input: child.stderr });
  err.on('line', (line) => {
    const text = String(line || '').trim();
    if (!text) return;
    pushEvent(run, { type: 'log', level: 'error', text: text.slice(0, 4000) });
  });

  child.on('error', (error) => {
    run.error = `无法启动本地适配器：${error.message}`;
    pushEvent(run, { type: 'fatal', message: run.error });
    finishRun(run, false, { error: run.error });
  });

  child.on('close', (code, signal) => {
    if (run.status === 'running') {
      const ok = code === 0;
      if (!ok && !run.error) {
        run.error = signal ? `适配器被信号 ${signal} 终止` : `适配器退出码 ${code}`;
        pushEvent(run, { type: 'fatal', message: run.error });
      }
      finishRun(run, ok, { exitCode: code });
    }
  });

  run.timeoutTimer = setTimeout(() => {
    if (run.status !== 'running') return;
    run.error = '运行超时，已终止本地进程。机器人端已排队的指令可能仍会继续，请现场确认。';
    pushEvent(run, {
      type: 'log',
      level: 'error',
      text: run.error
    });
    try { child.kill(); } catch (_) { /* ignore */ }
    finishRun(run, false, { error: run.error });
  }, RUN_TIMEOUT_MS);
  run.timeoutTimer.unref?.();
}

function startRun(session, config, robot) {
  if (robot === undefined) robot = session.robot;
  const lockKey = runLockKey(config, robot);
  const conflictId = activeRunsByKey.get(lockKey);
  if (activity.motionBusy || conflictId || activeRunsByKey.size >= MAX_CONCURRENT_RUNS) {
    const active = conflictId ? runs.get(conflictId) : anyActiveRun();
    throw Object.assign(new Error(activity.motionBusy ? '已有运动测试在运行' : conflictId ? '该机器人已有一个任务在运行' : `并行任务已达上限（${MAX_CONCURRENT_RUNS}）`), {
      statusCode: 409,
      code: 'RUN_IN_PROGRESS',
      activeRunId: active && !active.reserved ? active.id : null,
      activeLabel: active && !active.reserved ? active.label : (activity.activeMotion ? `运动测试 ${activity.activeMotion.testId}` : null)
    });
  }
  const id = crypto.randomUUID();
  const run = {
    id,
    lockKey,
    sessionId: session.id,
    action: config.action,
    command: config.command,
    label: config.label,
    demo: config.demo === true,
    args: config.args,
    robot: publicRobotRef(robot),
    settings: config.settings || {},
    approval: config.approval || {},
    status: 'running',
    createdAt: Date.now(),
    startedAt: Date.now(),
    finishedAt: null,
    exitCode: null,
    error: null,
    events: [],
    clients: new Set(),
    result: null,
    child: null
  };
  runs.set(id, run);
  activeRunsByKey.set(lockKey, id);
  session.runIds.push(id);
  pushEvent(run, {
    type: 'run-start',
    runId: id,
    action: run.action,
    command: run.command,
    label: run.label,
    demo: run.demo,
    robotAlias: (robot && robot.alias) || null,
    at: nowIso()
  });
  spawnRun(run, robot);
  return run;
}

module.exports = { finishRun, startRun, pushEvent, handleAdapterEvent };
