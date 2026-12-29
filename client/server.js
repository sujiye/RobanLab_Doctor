'use strict';
/**
 * RobanLab Console —— 本机客户端服务（零 npm 依赖）。
 *
 * 职责：
 *   1) 托管 client/public 下的单页界面；
 *   2) 通过白名单 API 启动 workflow/ui-adapter.js（不暴露任意命令执行）；
 *   3) 把 adapter 的 NDJSON 事件用 SSE 实时推给浏览器；
 *   4) 读取报告、知识库、标定产物和 ATTENTION 安全规则；
 *   5) 在服务端强制“先计划、再确认”和“控制读逐次批准”等安全门禁。
 *
 * 安全边界：
 *   - 默认只监听 127.0.0.1；
 *   - 机器人 IP 只保存在进程内存，不写磁盘、不写日志、不写入知识库；
 *   - 同一时间只允许一个机器人任务运行；
 *   - 不提供任意 shell / 文件路径执行接口。
 *
 * 运行：node client/server.js
 * 环境变量：CLIENT_PORT（默认 8790）、CLIENT_HOST（默认 127.0.0.1）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const readline = require('readline');
const { createModelService } = require('./model.js');
const sshRun = require('../skills/ssh-run.js');
const codeCommon = require('../skills/code-common.js');
const codeRepairWorkflow = require('../workflow/code-repair-workflow.js');
const robotRead = require('../skills/robot-read.js');
const safetyRules = require('../skills/safety.js');
const activeProbe = require('../skills/active-probe.js');
const knowledgeEngine = require('../skills/knowledge-engine.js');
const knowledgeTelemetry = require('../skills/knowledge-telemetry.js');
const fleetRegistry = require('../skills/fleet-registry.js');
const { createFleetCompare } = require('../workflow/fleet-compare.js');
const { groupLock, operations, fleetMarkdown } = require('../workflow/fleet-operations.js');
const { buildComparison } = require('../workflow/session-compare.js');
const motionDegrade = require('../skills/motion-degrade.js');
const motionJointParser = require('../skills/motion-joint-parser.js');
const motionFaultHybrid = require('../skills/motion-fault-hybrid.js');
const motionGate = require('../skills/motion-gate.js');
const motionEvaluate = require('../skills/motion-evaluate.js');
const acceptanceReport = require('../skills/acceptance-report.js');
const { TASKS: WORKFLOW_TASKS, runTask: runWorkflowTask } = require('../workflow/workflow.js');

const CLIENT_DIR = __dirname;
const REPO = path.resolve(__dirname, '..');
// 打包后的桌面客户端把可写数据放到用户目录；Web 模式仍默认使用仓库目录。
const DATA_ROOT = process.env.ROBAN_DATA_DIR ? path.resolve(process.env.ROBAN_DATA_DIR) : REPO;
const KB_ROOT = process.env.ROBAN_KB_DIR ? path.resolve(process.env.ROBAN_KB_DIR) : path.join(DATA_ROOT, 'kb');
const PUBLIC_DIR = path.join(CLIENT_DIR, 'public');
const ADAPTER = path.join(REPO, 'workflow', 'ui-adapter.js');
const PORT = Number(process.env.CLIENT_PORT || 8790);
const BIND = process.env.CLIENT_HOST || '127.0.0.1';
const VERSION = '1.0.0';
// 默认在用户确认地址时立即做一次只读 SSH 验证；测试/离线演示可显式关闭。
const CONNECT_CHECK = process.env.ROBAN_CONNECT_CHECK !== '0';
// 实验室新机器人通常尚未部署免密公钥：连接时默认以 lemon 账户自动尝试这些口令（先 softdev，再 123456）。
// 口令只保存在本次会话服务进程内存，不写入磁盘、日志、报告，响应中只返回 authMode。
const DEFAULT_SSH_PASSWORDS = Object.freeze(['softdev', '123456']);
const RUN_TIMEOUT_MS = Number(process.env.CLIENT_RUN_TIMEOUT_MS || 20 * 60 * 1000);
const MAX_BODY = 2 * 1024 * 1024;
const MAX_UPLOAD = 16 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const PLAN_TTL_MS = 20 * 60 * 1000;
const MAX_SESSION_ROBOTS = 8;

const sessions = new Map();
const runs = new Map();
const activeRunsByKey = new Map();
const slotWaiters = new Set();
const fleetBatches = new Map();
const MAX_CONCURRENT_RUNS = Math.max(1, Math.min(10, Number(process.env.CLIENT_MAX_CONCURRENT_RUNS || 5)));

function notifyRunSlot() {
  for (const fn of [...slotWaiters]) {
    slotWaiters.delete(fn);
    fn();
  }
}

function waitForRunSlot() {
  return new Promise((resolve) => {
    slotWaiters.add(resolve);
  });
}

function publicRobotRef(robot) {
  if (!robot) return null;
  return {
    id: robot.id || null,
    alias: robot.alias || null,
    host: robot.host,
    user: robot.user,
    port: robot.port,
    proxy: robot.proxy || null
  };
}
const motion = require('../workflow/motion-test-workflow');
let motionBusy = false;
let activeMotion = null;
let activeMotionAbort = null;

const CRITICAL_SELFCHECK_IDS = new Set([
  'ros_master',
  'bodyhub_state',
  'bodyhub_owner',
  'bodyhub_queues',
  'servo_temperature',
  'battery_voltage'
]);

function classifySelfcheckStatus(sshOk, sum = {}, checks = []) {
  if (!sshOk) {
    return { status: 'unreachable', criticalUnknown: false, criticalUnknownIds: [] };
  }
  const criticalUnknownIds = Array.isArray(checks)
    ? checks.filter((c) => c && CRITICAL_SELFCHECK_IDS.has(c.id) && c.status === 'unknown').map((c) => c.id)
    : [];
  const criticalUnknown = criticalUnknownIds.length > 0 || ((sum.ok || 0) === 0 && (sum.unknown || 0) > 0);
  if ((sum.fail || 0) > 0) {
    return { status: 'fail', criticalUnknown, criticalUnknownIds };
  }
  if (criticalUnknown) {
    return { status: 'unknown', criticalUnknown: true, criticalUnknownIds };
  }
  if ((sum.warn || 0) > 0) {
    return { status: 'warn', criticalUnknown: false, criticalUnknownIds: [] };
  }
  return { status: 'ok', criticalUnknown: false, criticalUnknownIds: [] };
}

async function withRemoteDeviceLock(session, label, fn, options = {}) {
  const target = options && options.robot !== undefined ? options.robot : (session && session.robot);
  const host = target && target.host ? target.host : null;
  if (!host) return fn();
  const lockKey = `host:${host}`;
  if (motionBusy || activeRunsByKey.has(lockKey)) {
    const activeLock = runs.get(activeRunsByKey.get(lockKey));
    if (activeLock && (activeLock.fleetCompare || activeLock.reserved)) {
      throw Object.assign(new Error('该设备正在多机对比，请等待任务结束。'), { statusCode: 409 });
    }
    throw Object.assign(new Error('该机器人正在执行运动测试或其他任务，请等待结束后再操作'), {
      statusCode: 409,
      code: 'RUN_IN_PROGRESS'
    });
  }
  const lockId = `op-${crypto.randomBytes(6).toString('hex')}`;
  const pseudoRun = {
    id: lockId,
    lockKey,
    label: label || '远端操作',
    status: 'running',
    isFleetLock: true,
    robot: { host },
    startedAt: Date.now(),
    events: [],
    clients: new Set()
  };
  runs.set(lockId, pseudoRun);
  activeRunsByKey.set(lockKey, lockId);
  try {
    return await fn();
  } finally {
    pseudoRun.status = 'completed';
    if (activeRunsByKey.get(lockKey) === lockId) {
      activeRunsByKey.delete(lockKey);
      notifyRunSlot();
    }
    runs.delete(lockId);
  }
}
const fleetOperations = operations(require('../skills'), KB_ROOT);
const fleetCompare = createFleetCompare({
  list: () => fleetRegistry.list(DATA_ROOT).robots.map(fleetRegistry.validateRobotEntry),
  lock: groupLock({ runs, activeRunsByKey, maxRuns: MAX_CONCURRENT_RUNS,
    motionBusy: () => motionBusy, notifyRunSlot }),
  ...fleetOperations
});
let listenStartedAt = Date.now();

function runLockKey(config, robot) {
  if (config && config.demo === true) return '__demo__';
  if (robot && robot.host) return `host:${robot.host}`;
  return '__offline__';
}

function anyActiveRun() {
  for (const runId of activeRunsByKey.values()) {
    const run = runs.get(runId);
    if (run && run.status === 'running' && run.reserved !== true) return run;
  }
  return null;
}

function listActiveRuns() {
  const out = [];
  for (const [lockKey, runId] of activeRunsByKey.entries()) {
    const run = runs.get(runId);
    if (!run || run.status !== 'running' || run.reserved === true) continue;
    out.push({
      id: run.id,
      label: run.label,
      status: run.status,
      lockKey,
      sessionId: run.sessionId || null,
      host: run.robot ? run.robot.host : null,
      startedAt: run.startedAt
    });
  }
  return out;
}

function activeRunForSession(session) {
  if (!session) return null;
  for (const runId of activeRunsByKey.values()) {
    const run = runs.get(runId);
    if (!run || run.status !== 'running' || run.reserved === true) continue;
    if (run.sessionId === session.id) return run;
    if (run.robot && run.robot.host && (session.robots || []).some((r) => r && r.host === run.robot.host)) return run;
  }
  return null;
}

/** 只看 reserved 占位（compare_robots 只读对比进行中），用于连接/断开互斥。 */
function reservedRunForHosts(hosts) {
  const wanted = new Set((hosts || []).filter(Boolean));
  if (!wanted.size) return null;
  for (const runId of activeRunsByKey.values()) {
    const run = runs.get(runId);
    if (run && run.reserved && run.robot && wanted.has(run.robot.host)) return run;
  }
  return null;
}

/**
 * 多机只读对比期间为每台机器人占位（reserved），阻止运动测试/其它运行并发占用同一设备；
 * 日志与 activeRuns 列表会跳过 reserved 条目，work 拿到允许的 SSH 并发上限。
 */
async function withRobotReservations(group, work) {
  const robots = Array.isArray(group) ? group : [];
  const slots = MAX_CONCURRENT_RUNS - activeRunsByKey.size;
  if (motionBusy || !(slots >= 1) || robots.some((r) => activeRunsByKey.has('host:' + r.host))) {
    throw Object.assign(new Error('运动或其他任务占用设备，请稍后重试。'), { statusCode: 409 });
  }
  const reserved = robots.map((robot) => ({
    id: crypto.randomUUID(),
    reserved: true,
    // 与舰队多机对比共用同一把设备锁：只读对比期间任何 SSH 写操作/代码修复都必须等待。
    fleetCompare: true,
    robot: { host: robot.host, alias: robot.alias || null },
    lockKey: 'host:' + robot.host,
    status: 'running',
    startedAt: Date.now(),
    label: '多机对比 · ' + (robot.alias || robot.host),
    events: [],
    clients: new Set(),
    eventSeq: 0,
    child: null
  }));
  for (const run of reserved) {
    runs.set(run.id, run);
    activeRunsByKey.set(run.lockKey, run.id);
  }
  try {
    return await work(Math.max(1, Math.min(slots, robots.length)));
  } finally {
    for (const run of reserved) {
      if (activeRunsByKey.get(run.lockKey) === run.id) activeRunsByKey.delete(run.lockKey);
      runs.delete(run.id);
    }
    notifyRunSlot();
  }
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.patch': 'text/plain; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8'
};

function nowIso() {
  return new Date().toISOString();
}

function rel(file) {
  return path.relative(REPO, file).split(path.sep).join('/');
}

function dataPath(...parts) {
  return path.join(DATA_ROOT, ...parts);
}

function dataRel(file) {
  return path.relative(DATA_ROOT, file).split(path.sep).join('/');
}

function within(root, target) {
  const base = path.resolve(root);
  const child = path.resolve(target);
  return child === base || child.startsWith(base + path.sep);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function redactIps(value) {
  return String(value == null ? '' : value).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]');
}

function jsonHead(headers = {}) {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  };
}

function sendJson(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, jsonHead({ 'Content-Length': Buffer.byteLength(data) }));
  res.end(data);
}

function sendError(res, code, message, extra = {}) {
  sendJson(res, code, { ok: false, error: message, ...extra });
}

function detectCompleteImageFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;

  // 1) PNG：完整逐块解析，校验 IHDR 宽高、IDAT 存在及完整 IEND（含 4 字节 CRC）
  if (buffer.length >= 33 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    let offset = 8;
    let seenIhdr = false;
    let seenIdat = false;
    let seenIend = false;
    while (offset < buffer.length) {
      if (offset + 12 > buffer.length) return null;
      const chunkLen = buffer.readUInt32BE(offset);
      const chunkType = buffer.subarray(offset + 4, offset + 8).toString('ascii');
      const chunkEnd = offset + 12 + chunkLen;
      if (chunkEnd > buffer.length) return null;
      if (offset === 8) {
        if (chunkType !== 'IHDR' || chunkLen !== 13) return null;
        if (buffer.readUInt32BE(offset + 8) <= 0 || buffer.readUInt32BE(offset + 12) <= 0) return null;
        seenIhdr = true;
      } else if (chunkType === 'IDAT') {
        if (chunkLen > 0) seenIdat = true;
      } else if (chunkType === 'IEND') {
        if (chunkLen !== 0) return null;
        // IEND 空块的固定 IEEE CRC-32 为 AE 42 60 82，防止截断尾部 CRC
        if (!buffer.subarray(offset + 8, offset + 12).equals(Buffer.from([0xae, 0x42, 0x60, 0x82]))) return null;
        seenIend = true;
        offset = chunkEnd;
        break;
      }
      offset = chunkEnd;
    }
    return (seenIhdr && seenIdat && seenIend && offset === buffer.length) ? 'png' : null;
  }

  // 2) JPEG：严格按段/熵流解析，跳过 COM/APP 等元数据段，防止注释内嵌 FF D9 伪造 EOI
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    let seenSof = false;
    let seenSos = false;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
      if (offset >= buffer.length) return null;
      const marker = buffer[offset];
      offset += 1;
      if (marker === 0xd9) {
        return (seenSof && seenSos) ? 'jpg' : null;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) return null;
      const segLen = buffer.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buffer.length) return null;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (segLen < 9) return null;
        const h = buffer.readUInt16BE(offset + 3);
        const w = buffer.readUInt16BE(offset + 5);
        if (w <= 0 || h <= 0) return null;
        seenSof = true;
      }
      offset += segLen;
      if (marker === 0xda) {
        seenSos = true;
        // 扫描熵编码数据，跳过字节填充 FF 00 与复位标记 FF D0..D7，直到真正的下一标记
        while (offset < buffer.length) {
          if (buffer[offset] !== 0xff) {
            offset += 1;
            continue;
          }
          let mPos = offset + 1;
          while (mPos < buffer.length && buffer[mPos] === 0xff) mPos += 1;
          if (mPos >= buffer.length) return null;
          const nextMarker = buffer[mPos];
          if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
            offset = mPos + 1;
            continue;
          }
          // 回退到该真实标记的 FF 起始处交由外层循环处理
          offset = mPos - 1;
          break;
        }
      }
    }
    return null;
  }

  // 3) WebP：校验 RIFF 总长度精确匹配文件大小并逐块校验图像流块
  if (
    buffer.length >= 20 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const riffSize = buffer.readUInt32LE(4);
    if (riffSize < 12 || riffSize + 8 !== buffer.length) return null;
    let offset = 12;
    let seenImageChunk = false;
    while (offset < buffer.length) {
      if (offset + 8 > buffer.length) return null;
      const tag = buffer.subarray(offset, offset + 4).toString('ascii');
      const size = buffer.readUInt32LE(offset + 4);
      const paddedEnd = offset + 8 + size + (size & 1);
      if (offset + 8 + size > buffer.length) return null;
      if (tag === 'VP8 ' || tag === 'VP8L' || tag === 'VP8X') seenImageChunk = true;
      offset = Math.min(buffer.length, paddedEnd);
    }
    return seenImageChunk ? 'webp' : null;
  }

  return null;
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413, expected: true }));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJson(req, limit = MAX_BODY) {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch (_) {
    throw Object.assign(new Error('JSON 格式错误'), { statusCode: 400 });
  }
}

function clearSessionSecrets(session) {
  if (!session) return;
  for (const robot of session.robots || []) {
    if (robot) robot._password = null;
  }
  if (session.robot) session.robot._password = null;
}

/**
 * 会话机器人不变式：robots 按连接顺序保存；robot 永远等于 robots[0] || null；
 * lastPlans 以 host 为键；lastPlan 永远等于 lastPlans 中 at 最大的条目或 null。
 */
function syncSessionRobots(session) {
  if (!session) return session;
  if (!Array.isArray(session.robots)) session.robots = [];
  if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
  session.robot = session.robots[0] || null;
  let latest = null;
  for (const plan of session.lastPlans.values()) {
    if (!plan) continue;
    if (!latest || (Number(plan.at) || 0) >= (Number(latest.at) || 0)) latest = plan;
  }
  session.lastPlan = latest;
  return session;
}

function assignRobotAlias(session, robot) {
  const used = new Set();
  for (const item of (session && Array.isArray(session.robots) ? session.robots : [])) {
    if (!item || item === robot) continue;
    if (item.alias) used.add(item.alias);
  }
  let n = 1;
  while (used.has('robot-' + n)) n += 1;
  return 'robot-' + n;
}

function resolveSessionRobot(session, selector) {
  const list = session && Array.isArray(session.robots) ? session.robots : [];
  if (!list.length) {
    throw Object.assign(new Error('当前会话尚未连接机器人：请先调用 propose_action(connect_robot)，让用户填写当前 IP 并确认连接'), {
      statusCode: 409,
      code: 'ROBOT_NOT_CONNECTED'
    });
  }
  const key = selector == null ? '' : String(selector).trim();
  if (!key || key === 'primary' || key === '主机器人') return list[0];
  const found = list.find((r) => r && (r.alias === key || r.host === key || (r.id && r.id === key)));
  if (!found) {
    throw Object.assign(new Error('未知的机器人：' + key + '（可用：' + list.map((r) => r.alias).join(', ') + '）'), {
      statusCode: 409,
      code: 'ROBOT_NOT_FOUND'
    });
  }
  return found;
}

function robotStillConnected(session, host, connectSeq) {
  if (!host) return false;
  const cur = ((session && session.robots) || []).find((r) => r && r.host === host);
  if (!cur) return false;
  return connectSeq == null || cur.connectSeq == null || cur.connectSeq === connectSeq;
}

function publicRobot(robot) {
  if (!robot) return null;
  return {
    id: robot.id || null,
    alias: robot.alias || null,
    host: robot.host,
    user: robot.user,
    port: robot.port,
    proxy: robot.proxy || null,
    connectedAt: robot.connectedAt,
    authMode: robot._password ? 'password_memory' : 'key',
    sshOk: robot.sshOk === true ? true : robot.sshOk === false ? false : null,
    sshCheckedAt: robot.sshCheckedAt || null,
    sshLatencyMs: robot.sshLatencyMs ?? null
  };
}

function planForRobot(session, robot) {
  if (!session || !robot) return null;
  if (session.lastPlans instanceof Map) {
    const plan = session.lastPlans.get(robot.host);
    if (plan) return plan;
  }
  if (session.lastPlan && session.lastPlan.host === robot.host) return session.lastPlan;
  return null;
}

function pruneSessions() {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, session] of sessions) {
    if (session.lastActiveAt < cutoff) {
      clearSessionSecrets(session);
      sessions.delete(id);
    }
  }
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) throw Object.assign(new Error('会话不存在或已过期'), { statusCode: 404 });
  if (Date.now() - session.lastActiveAt > SESSION_TTL_MS) {
    clearSessionSecrets(session);
    sessions.delete(id);
    throw Object.assign(new Error('会话不存在或已过期'), { statusCode: 404 });
  }
  session.lastActiveAt = Date.now();
  return session;
}

function createSession(title) {
  pruneSessions();
  const id = crypto.randomUUID();
  const session = {
    id,
    title: String(title || '新的诊断会话').slice(0, 80),
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    connectSeq: 0,
    robot: null,
    robots: [],
    lastPlan: null,
    lastPlans: new Map(),
    motionPlans: new Map(),
    invalidMotionPlans: new Set(),
    motionExecutions: new Map(),
    faultDrafts: new Map(),
    activeFaultConfirmation: null,
    codePlans: new Map(),
    expiredCodePlans: new Set(),
    robotChangedCodePlans: new Set(),
    codeBackups: [],
    runIds: []
  };
  sessions.set(id, session);
  return session;
}

function publicSession(session) {
  const active = activeRunForSession(session);
  const robots = Array.isArray(session.robots) ? session.robots : [];
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    robot: publicRobot(robots[0]) || null,
    robots: robots.map(publicRobot),
    lastPlanAt: session.lastPlan ? session.lastPlan.at : null,
    activeRunId: active && active.sessionId === session.id ? active.id : null
  };
}

/**
 * 连接确认即做一次只读 SSH 检查（hostname）。它不改变机器人状态，
 * 也不使用历史地址；失败时不会把地址登记为已连接。
 */
async function verifyRobotConnection(robot) {
  const startedAt = Date.now();
  const ctx = {
    fs,
    log: () => {},
    remote: {
      host: robot.host,
      user: robot.user,
      port: robot.port,
      proxy: robot.proxy,
      password: robot._password || undefined
    }
  };
  let result;
  try {
    result = await sshRun.run(ctx, { command: 'hostname', timeoutMs: 15000 });
  } catch (error) {
    throw Object.assign(new Error(`SSH 连接失败：${error.message}`), {
      statusCode: 502,
      code: 'SSH_CONNECT_FAILED',
      expected: true,
      extra: { sshExitCode: null, stderrTail: [] }
    });
  }
  const stderr = String(result.stderr || '').trim();
  if (result.code !== 0) {
    const hint = sshRun.failureHint(stderr);
    throw Object.assign(
      new Error(`SSH 连接失败${hint ? `：${hint}` : ''}`),
      {
        statusCode: 502,
        code: 'SSH_CONNECT_FAILED',
        expected: true,
        extra: {
          sshExitCode: result.code,
          stderrTail: stderr.split(/\r?\n/).filter(Boolean).slice(-5)
        }
      }
    );
  }
  return { sshLatencyMs: Date.now() - startedAt, checkedAt: nowIso() };
}

function isSshAuthFailure(error) {
  if (!error) return false;
  const extra = error.extra || {};
  const tail = Array.isArray(extra.stderrTail) ? extra.stderrTail.join('\n') : '';
  const text = `${error.message || ''}\n${tail}`;
  return /permission denied|认证失败|no supported authentication|authentication fail|too many authentication failures|publickey/i.test(text);
}

/**
 * 连接验证的默认口令策略：显式提供 password 时只用该密码；未提供时按 DEFAULT_SSH_PASSWORDS
 * 顺序自动尝试（ssh 仍优先公钥，公钥不可用时才走密码）。网络/端口/主机密钥类错误不换密码重试。
 */
async function verifyRobotConnectionWithDefaults(robot) {
  if (robot._password) {
    return verifyRobotConnection(robot);
  }
  const candidates = DEFAULT_SSH_PASSWORDS.length ? DEFAULT_SSH_PASSWORDS : [null];
  let lastError = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const password = candidates[i];
    try {
      const checked = await verifyRobotConnection({ ...robot, _password: password });
      robot._password = password;
      return checked;
    } catch (error) {
      lastError = error;
      if (i === candidates.length - 1 || !isSshAuthFailure(error)) break;
    }
  }
  if (lastError && candidates.length > 1 && candidates[candidates.length - 1] !== null && isSshAuthFailure(lastError)) {
    lastError.message = `${lastError.message}（已自动尝试默认密码）`;
  }
  throw lastError;
}

function validateRobot(body) {
  const host = String(body.host || '').trim();
  if (!host) throw Object.assign(new Error('请填写机器人 IP'), { statusCode: 400 });
  if (host.length > 253) throw Object.assign(new Error('IP/主机名过长'), { statusCode: 400 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) {
    throw Object.assign(new Error('IP/主机名格式不合法'), { statusCode: 400 });
  }
  const user = String(body.user || process.env.ROBAN_USER || 'lemon').trim();
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(user)) {
    throw Object.assign(new Error('SSH 用户名不合法'), { statusCode: 400 });
  }
  const portProvided = body.port !== undefined && body.port !== null && body.port !== '';
  const port = portProvided ? Number(body.port) : 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('SSH 端口不合法'), { statusCode: 400 });
  }
  const proxy = body.proxy ? String(body.proxy).trim() : '';
  if (proxy) {
    // 只接受 SOCKS5 host:port，避免把任意 ProxyCommand 注入 ssh 参数。
    const match = /^([A-Za-z0-9][A-Za-z0-9.-]{0,252}):(\d{1,5})$/.exec(proxy);
    const proxyPort = match ? Number(match[2]) : 0;
    if (!match || proxyPort < 1 || proxyPort > 65535) {
      throw Object.assign(new Error('代理格式必须是 host:port（例如 127.0.0.1:1080）'), { statusCode: 400 });
    }
  }
  const password = body.password !== undefined && body.password !== null && String(body.password) !== ''
    ? String(body.password).slice(0, 256)
    : null;
  const robotId = body.robotId ? String(body.robotId).trim().slice(0, 40) : null;
  return { id: robotId, host, user, port, proxy: proxy || null, _password: password, connectedAt: Date.now() };
}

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

function handleAdapterEvent(run, event) {
  if (!event || typeof event !== 'object' || !event.type) return;
  if (event.type === 'result') {
    run.result = event.data || null;
    if (!run.demo && run.robot && run.robot.host && event.data && event.data.summary) {
      try {
        const matched = fleetRegistry.findByHost(DATA_ROOT, run.robot.host);
        if (matched) {
          const sum = event.data.summary;
          const sshOk = event.data.probe ? event.data.probe.sshOk !== false : true;
          const cls = classifySelfcheckStatus(sshOk, sum, event.data.checks || []);
          fleetRegistry.updateSelfcheck(DATA_ROOT, matched.id, {
            status: cls.status,
            criticalUnknown: cls.criticalUnknown,
            criticalUnknownIds: cls.criticalUnknownIds,
            hostname: (event.data.probe && event.data.probe.host) || null,
            robotModel: (event.data.probe && event.data.probe.robotModel) || null,
            summary: sum,
            reportPath: event.data.reportPath || null,
            error: sshOk ? null : 'SSH 不可达'
          });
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
  if (motionBusy || conflictId || activeRunsByKey.size >= MAX_CONCURRENT_RUNS) {
    const active = conflictId ? runs.get(conflictId) : anyActiveRun();
    throw Object.assign(new Error(motionBusy ? '已有运动测试在运行' : conflictId ? '该机器人已有一个任务在运行' : `并行任务已达上限（${MAX_CONCURRENT_RUNS}）`), {
      statusCode: 409,
      code: 'RUN_IN_PROGRESS',
      activeRunId: active && !active.reserved ? active.id : null,
      activeLabel: active && !active.reserved ? active.label : (activeMotion ? `运动测试 ${activeMotion.testId}` : null)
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

function assertPlanFresh(session, robot) {
  const plan = planForRobot(session, robot);
  if (!plan || !plan.planSummary) {
    throw Object.assign(new Error('执行前必须先完成一次只读修复计划（dry-run）'), {
      statusCode: 428,
      code: 'PLAN_REQUIRED'
    });
  }
  if (Date.now() - plan.at > PLAN_TTL_MS) {
    throw Object.assign(new Error('上次修复计划已超过 20 分钟，请重新运行计划'), {
      statusCode: 428,
      code: 'PLAN_EXPIRED'
    });
  }
  if (!robot || plan.host !== robot.host) {
    throw Object.assign(new Error('修复计划与当前机器人地址不一致，请重新计划'), {
      statusCode: 409,
      code: 'PLAN_HOST_MISMATCH'
    });
  }
  if (!plan.planSummary.ready) {
    throw Object.assign(new Error('当前计划没有可自动执行的修复单元'), {
      statusCode: 409,
      code: 'NO_READY_PLAN'
    });
  }
  if (plan.safety && plan.safety.violations && plan.safety.violations.length) {
    throw Object.assign(new Error('安全审查存在违规，不能执行修复'), {
      statusCode: 409,
      code: 'SAFETY_BLOCKED'
    });
  }
}

function parseWorkflowMode(body) {
  const allowed = ['probe', 'selfcheck', 'diagnose', 'all', 'plan', 'repair', 'verify', 'auto'];
  const mode = String(body.mode || 'selfcheck');
  if (!allowed.includes(mode)) throw Object.assign(new Error('不支持的模式'), { statusCode: 400 });
  return mode;
}

function normalizePathInput(value, roots) {
  let text = String(value || '').trim().replace(/\\/g, '/');
  if (!text) return null;
  if (path.isAbsolute(text)) {
    const resolved = path.resolve(text);
    if (!roots.some((root) => within(root, resolved))) {
      throw Object.assign(new Error('文件路径不在允许的目录内'), { statusCode: 400 });
    }
    return resolved;
  }
  const resolved = path.resolve(DATA_ROOT, text);
  if (!roots.some((root) => within(root, resolved))) {
    throw Object.assign(new Error('文件路径不在允许的目录内'), { statusCode: 400 });
  }
  return resolved;
}

function buildRunConfig(session, body, robot) {
  const action = String(body.action || 'workflow');
  if (robot === undefined) robot = session.robot;
  const settings = body.settings || {};
  const approval = body.approval || {};

  if (action === 'demo') {
    const scenario = body.scenario === 'healthy' ? 'healthy' : 'camera';
    return {
      action,
      command: 'demo',
      label: scenario === 'healthy' ? '演示 · 健康基线' : '演示 · 下巴相机故障',
      demo: true,
      args: ['demo', '--scenario', scenario],
      settings,
      approval: {}
    };
  }

  if (action === 'workflow') {
    if (!robot) throw Object.assign(new Error('请先连接机器人'), { statusCode: 400, code: 'NO_ROBOT' });
    const mode = parseWorkflowMode(body);
    const wantsConfirm = mode === 'auto' && approval.confirmRepair === true;
    const args = [mode];
    if (wantsConfirm) {
      if (approval.checked !== true) {
        throw Object.assign(new Error('执行修复需要用户明确勾选确认'), { statusCode: 428, code: 'CONFIRM_REQUIRED' });
      }
      assertPlanFresh(session, robot);
      const motion = (planForRobot(session, robot)?.safety?.motionActions) || [];
      if (motion.length > 0) {
        if (approval.motionAck !== true) {
          throw Object.assign(new Error('该计划包含运动动作，需要逐次运动批准'), {
            statusCode: 428,
            code: 'MOTION_APPROVAL_REQUIRED'
          });
        }
        if (!String(approval.stopPlan || '').trim()) {
          throw Object.assign(new Error('运动执行前必须填写立即停止方式'), {
            statusCode: 428,
            code: 'STOP_PLAN_REQUIRED'
          });
        }
      }
      args.push('--confirm');
      if (approval.motionApproved === true) args.push('--motion-approved');
    }
    const labels = {
      probe: '只读探测',
      selfcheck: '只读自检',
      diagnose: '只读诊断',
      all: '完整自检报告',
      plan: '修复计划',
      repair: '修复阶段（dry-run）',
      verify: '修复与复检',
      auto: wantsConfirm ? '执行修复（已确认）' : '自动修复（dry-run）'
    };
    return {
      action,
      command: mode,
      label: labels[mode] || mode,
      demo: false,
      args,
      settings,
      approval
    };
  }

  if (action === 'calibration' || action === 'calibration-verify') {
    if (!robot) throw Object.assign(new Error('请先连接机器人'), { statusCode: 400, code: 'NO_ROBOT' });
    const jointId = Number(body.params && body.params.jointId);
    if (!Number.isInteger(jointId) || jointId < 1 || jointId > 22) {
      throw Object.assign(new Error('关节 ID 必须是 1–22'), { statusCode: 400 });
    }
    const layer = body.params.layer === 'pack' ? 'pack' : 'pose';
    // ui-adapter.js 的标定子命令名为 calibrate / calibrate-verify，此处显式映射。
    const cliCommand = action === 'calibration' ? 'calibrate' : 'calibrate-verify';
    const args = [cliCommand, '--joint', String(jointId), '--layer', layer];
    if (action === 'calibration-verify') {
      const expectedOffset = Number(body.params.expectedOffset);
      if (!Number.isFinite(expectedOffset)) {
        throw Object.assign(new Error('复检需要候选 offset'), { statusCode: 400 });
      }
      args.push('--expected-offset', String(expectedOffset));
      return {
        action,
        command: action,
        label: `复检 ID${jointId} offset`,
        demo: false,
        args,
        settings,
        approval
      };
    }
    const expected = Number(body.params.expectedAngle);
    if (!Number.isFinite(expected)) {
      throw Object.assign(new Error('请填写期望角度'), { statusCode: 400 });
    }
    args.push('--expected-angle', String(expected));
    const capture = body.params.capture ? String(body.params.capture) : '';
    if (capture) {
      const capturePath = normalizePathInput(capture, [dataPath('calibration', 'captures')]);
      if (!capturePath || !fs.existsSync(capturePath)) {
        throw Object.assign(new Error('capture JSON 不存在'), { statusCode: 400 });
      }
      args.push('--capture', capturePath);
    } else {
      const actual = Number(body.params.actualAngle);
      if (!Number.isFinite(actual)) {
        throw Object.assign(new Error('请填写实际角度或选择 capture JSON'), { statusCode: 400 });
      }
      args.push('--actual-angle', String(actual));
    }
    const sign = Number(body.params.sign) === -1 ? -1 : 1;
    args.push('--sign', String(sign));
    if (body.params.note) args.push('--note', String(body.params.note).slice(0, 500));
    return {
      action,
      command: action,
      label: `零位标定 · ID${jointId}`,
      demo: false,
      args,
      settings,
      approval
    };
  }

  if (action === 'joint-identify') {
    if (!robot) throw Object.assign(new Error('请先连接机器人'), { statusCode: 400, code: 'NO_ROBOT' });
    const phase = String(body.params && body.params.phase);
    if (!['baseline', 'diff', 'zero'].includes(phase)) {
      throw Object.assign(new Error('阶段不合法'), { statusCode: 400 });
    }
    if (approval.controlApproved !== true) {
      throw Object.assign(new Error('控制读必须由用户逐次批准'), {
        statusCode: 428,
        code: 'CONTROL_APPROVAL_REQUIRED'
      });
    }
    const args = ['joint-identify', '--phase', phase, '--control-approved'];
    const jointId = Number(body.params.jointId);
    if (phase === 'zero' && Number.isInteger(jointId) && jointId >= 1 && jointId <= 22) {
      args.push('--joint', String(jointId));
    }
    if (body.params.expectedZero != null && Number.isFinite(Number(body.params.expectedZero))) {
      args.push('--expected-zero', String(Number(body.params.expectedZero)));
    }
    return {
      action,
      command: 'joint-identify',
      label: `关节 ID 识别 · ${phase}`,
      demo: false,
      args,
      settings,
      approval
    };
  }

  if (action === 'visual') {
    const params = body.params || {};
    const description = String(params.description || '').trim().slice(0, 3000);
    const images = Array.isArray(params.images) ? params.images : [];
    const captures = Array.isArray(params.captures) ? params.captures : [];
    if (!description && !images.length && !captures.length) {
      throw Object.assign(new Error('至少填写描述或添加一张图片'), { statusCode: 400 });
    }
    const args = ['visual'];
    if (description) args.push('--description', description);
    if (params.part) args.push('--part', String(params.part).slice(0, 60));
    if (params.since) args.push('--since', String(params.since).slice(0, 120));
    if (params.recent) args.push('--recent', String(params.recent).slice(0, 500));
    if (params.error) args.push('--error', String(params.error).slice(0, 1000));
    for (const item of images.slice(0, 6)) {
      const imagePath = normalizePathInput(item, [dataPath('diagnosis', 'images')]);
      if (imagePath && fs.existsSync(imagePath)) args.push('--image', imagePath);
    }
    for (const item of captures.slice(0, 6)) {
      const capturePath = normalizePathInput(item, [dataPath('calibration', 'captures')]);
      if (capturePath && fs.existsSync(capturePath)) args.push('--capture', capturePath);
    }
    if (params.observations) {
      const obs = normalizePathInput(params.observations, [dataPath('diagnosis')]);
      if (obs && fs.existsSync(obs)) args.push('--observations', obs);
    }
    return {
      action,
      command: 'visual',
      label: '现场实测诊断',
      demo: false,
      args,
      settings,
      approval
    };
  }

  throw Object.assign(new Error('未知操作'), { statusCode: 400 });
}

/* ------------------------------- API ---------------------------------- */

function loadRulesInfo() {
  const file = path.join(REPO, 'ATTENTION', 'ATTENTION.md');
  try {
    const markdown = fs.readFileSync(file, 'utf8');
    if (!markdown.trim()) {
      return { ok: false, error: 'ATTENTION 文件为空', path: rel(file), markdown: '' };
    }
    return {
      ok: true,
      path: rel(file),
      markdown,
      sha256: sha256(markdown),
      bytes: Buffer.byteLength(markdown),
      loadedAt: nowIso()
    };
  } catch (error) {
    return { ok: false, error: error.message, path: rel(file), markdown: '' };
  }
}

function listReports() {
  const roots = [
    { dir: dataPath('reports'), kind: 'selfcheck', label: '自检与修复' },
    { dir: dataPath('reports', 'fleet'), kind: 'fleet', label: '实验室验机与对比' },
    { dir: dataPath('diagnosis', 'reports'), kind: 'diagnosis', label: '视觉诊断' },
    { dir: dataPath('calibration', 'reports'), kind: 'calibration', label: '零位标定' }
  ];
  const out = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const file = path.join(root.dir, entry.name);
      const stat = fs.statSync(file);
      let title = entry.name;
      try {
        const head = fs.readFileSync(file, 'utf8').slice(0, 3000);
        const match = head.match(/^#\s+(.+)$/m);
        if (match) title = match[1].trim();
      } catch (_) { /* ignore */ }
      out.push({
        id: dataRel(file),
        name: entry.name,
        title,
        kind: root.kind,
        kindLabel: root.label,
        mtime: stat.mtimeMs,
        size: stat.size
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function resolveReport(id) {
  const target = path.resolve(DATA_ROOT, String(id || '').replace(/\//g, path.sep));
  const roots = [
    dataPath('reports'),
    dataPath('diagnosis', 'reports'),
    dataPath('calibration', 'reports')
  ];
  if (!roots.some((root) => within(root, target))) {
    throw Object.assign(new Error('报告路径不合法'), { statusCode: 400 });
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw Object.assign(new Error('报告不存在'), { statusCode: 404 });
  }
  return target;
}

function listCalibration() {
  const base = dataPath('calibration');
  const groups = {
    captures: { dir: path.join(base, 'captures'), label: '手机测量' },
    patches: { dir: path.join(base, 'patches'), label: '候选补丁' },
    scripts: { dir: path.join(base, 'scripts'), label: '人工 apply 脚本' },
    backups: { dir: path.join(base, 'backups'), label: '原始备份' },
    reports: { dir: path.join(base, 'reports'), label: '标定记录' },
    state: { dir: path.join(base, 'state'), label: '识别状态' }
  };
  const out = {};
  for (const [key, meta] of Object.entries(groups)) {
    let files = [];
    try {
      const entries = fs.readdirSync(meta.dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) {
          const file = path.join(meta.dir, entry.name);
          const stat = fs.statSync(file);
          files.push({ id: dataRel(file), name: entry.name, mtime: stat.mtimeMs, size: stat.size });
        } else if (key === 'state' && entry.isDirectory()) {
          const subDir = path.join(meta.dir, entry.name);
          for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
            if (!sub.isFile()) continue;
            const file = path.join(subDir, sub.name);
            const stat = fs.statSync(file);
            files.push({ id: dataRel(file), name: `${entry.name}/${sub.name}`, mtime: stat.mtimeMs, size: stat.size });
          }
        }
      }
      files = files.sort((a, b) => b.mtime - a.mtime).slice(0, 40);
    } catch (_) { /* missing dir is fine */ }
    out[key] = { label: meta.label, files };
  }
  return out;
}

function listKb() {
  const dir = path.join(KB_ROOT, 'cases');
  const cases = [];
  try {
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
    for (const name of files) {
      try {
        const raw = fs.readFileSync(path.join(dir, name), 'utf8');
        const data = JSON.parse(raw);
        cases.push({
          id: data.id || name.replace(/\.json$/, ''),
          file: dataRel(path.join(dir, name)),
          title: redactIps(data.title || ''),
          component: data.component || 'unknown',
          autoRepairable: data.autoRepairable === true,
          checkIds: data.checkIds || [],
          signature: data.signature || null,
          playbook: data.playbook || [],
          preconditions: data.preconditions || null,
          verification: data.verification || null,
          stats: data.stats || {},
          source: data.source || 'seed',
          confidence: data.confidence || null,
          degraded: data.degraded === true,
          cooldownMs: data.cooldownMs || null,
          recurrences: data.recurrences || 0,
          notes: redactIps(data.notes || ''),
          caveats: (data.caveats || []).map(redactIps),
          createdAt: data.createdAt || null,
          updatedAt: data.updatedAt || null,
          containsIp: /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(raw)
        });
      } catch (_) { /* skip malformed */ }
    }
  } catch (_) { /* no kb */ }
  cases.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

  const events = [];
  const eventFile = path.join(KB_ROOT, 'events.jsonl');
  try {
    const lines = fs.readFileSync(eventFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    for (const line of lines.slice(-300)) {
      try {
        const data = JSON.parse(line);
        events.push({
          ts: data.ts || null,
          kind: data.kind || 'event',
          unitId: data.unitId || null,
          component: data.component || null,
          caseId: data.caseId || null,
          status: data.status || null,
          effective: data.effective === true,
          planSource: data.planSource || null,
          executedSource: data.executedSource || null,
          durationMs: data.durationMs || 0,
          note: redactIps(data.note || ''),
          attempts: data.attempts || [],
          targetResults: data.targetResults || []
        });
      } catch (_) { /* skip malformed */ }
    }
  } catch (_) { /* no events */ }
  events.reverse();

  const summary = {
    cases: cases.length,
    autoRepairable: cases.filter((item) => item.autoRepairable).length,
    degraded: cases.filter((item) => item.degraded).length,
    learned: cases.filter((item) => item.source !== 'seed').length,
    attempts: cases.reduce((sum, item) => sum + Number(item.stats.attempts || 0), 0),
    successes: cases.reduce((sum, item) => sum + Number(item.stats.successes || 0), 0),
    events: events.length
  };
  summary.successRate = summary.attempts
    ? Math.round((summary.successes / summary.attempts) * 1000) / 10
    : null;
  return { cases, events, summary };
}

function listImages() {
  const dir = dataPath('diagnosis', 'images');
  try {
    return fs.readdirSync(dir)
      .filter((name) => /\.(png|jpe?g|webp|gif)$/i.test(name))
      .map((name) => {
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        return { path: dataRel(file), name, mtime: stat.mtimeMs, size: stat.size };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 60);
  } catch (_) {
    return [];
  }
}

function compactProbeForModel(probe) {
  if (!probe) return null;
  return {
    robotModel: probe.robotModel || null,
    bodyhubState: probe.bodyhubState || null,
    masterId: probe.masterId == null ? null : probe.masterId,
    poseQueue: probe.poseQueue == null ? null : probe.poseQueue,
    jointQueue: probe.jointQueue == null ? null : probe.jointQueue,
    batteryVoltage: probe.battery && Number.isFinite(Number(probe.battery.voltage))
      ? Number(probe.battery.voltage) : null,
    nodeCount: probe.nodeCount == null ? null : probe.nodeCount,
    jointCount: probe.jointCount == null ? null : probe.jointCount,
    servoScanCount: Array.isArray(probe.servoScanIds) ? probe.servoScanIds.length : null,
    rates: probe.rates || null,
    tempZeroIds: probe.tempZeroIds || [],
    dxlBulkReadErrors: probe.logs ? probe.logs.dxlBulkReadErrors : null,
    chinCameraNode: probe.chinCameraNode || null,
    realsenseNode: probe.realsenseNode || null
  };
}

function compactRunForModel(run) {
  const result = run.result || {};
  return {
    label: run.label || null,
    robotAlias: (run.robot && run.robot.alias) || null,
    action: run.action || null,
    demo: run.demo === true,
    status: run.status || null,
    finishedAt: run.finishedAt ? new Date(run.finishedAt).toISOString() : null,
    durationMs: run.finishedAt && run.startedAt ? run.finishedAt - run.startedAt : null,
    summary: result.summary || null,
    probe: compactProbeForModel(result.probe),
    checks: (result.checks || [])
      .filter((item) => item.status !== 'ok')
      .slice(0, 20)
      .map((item) => ({ id: item.id, status: item.status, detail: String(item.detail || '').slice(0, 300) })),
    checksTotal: (result.checks || []).length,
    findings: (result.findings || []).slice(0, 8).map((item) => ({
      id: item.id, severity: item.severity, category: item.category,
      statement: String(item.statement || '').slice(0, 400), confidence: item.confidence
    })),
    hypotheses: (result.hypotheses || []).slice(0, 6).map((item) => ({
      id: item.id, statement: String(item.statement || '').slice(0, 500),
      confidence: item.confidence, evidence: (item.evidence || []).slice(0, 8)
    })),
    needsUserInput: (result.needsUserInput || []).slice(0, 8),
    plans: (result.plans || []).slice(0, 10).map((plan) => ({
      unitId: plan.unitId, title: plan.title, status: plan.status, source: plan.source,
      severity: plan.severity, caseId: plan.caseId || null, caseTitle: plan.caseTitle || null,
      score: plan.score == null ? null : plan.score, playbook: plan.playbook || [],
      reason: String(plan.reason || '').slice(0, 600)
    })),
    planSummary: result.planSummary || null,
    kbLookups: (result.kbLookups || []).filter((item) => item.matched).slice(0, 10).map((item) => ({
      unitId: item.unitId, caseId: item.matchedCaseId, title: item.matchedTitle,
      score: item.score, degraded: item.degraded, status: item.status, source: item.source
    })),
    repairParallel: result.repairParallel ? {
      mode: result.repairParallel.mode,
      summary: result.repairParallel.summary,
      outcomes: (result.repairParallel.outcomes || []).slice(0, 12).map((outcome) => ({
        unitId: outcome.unitId, component: outcome.component, status: outcome.status,
        planSource: outcome.planSource, executedSource: outcome.executedSource || null,
        caseId: outcome.caseId || null, durationMs: outcome.durationMs || 0,
        attempts: outcome.attempts || [], failureNote: outcome.failureNote || null
      }))
    } : null,
    repair: result.repair ? {
      action: result.repair.action, status: result.repair.status,
      verification: result.repair.verification || null
    } : null,
    verify: result.verify ? {
      verified: result.verify.verified,
      before_summary: result.verify.before_summary,
      after_summary: result.verify.after_summary,
      changes: result.verify.changes || []
    } : null,
    safety: result.safety ? {
      approved: result.safety.approved,
      violations: result.safety.violations || [],
      motionActions: result.safety.motionActions || [],
      execute: result.safety.execute,
      rules: result.safety.rules ? { sha256: result.safety.rules.sha256 } : null
    } : null,
    kbWrite: result.kbWrite || null,
    reportPath: result.reportPath || null,
    calibration: result.calibration ? {
      plan: result.calibration.plan ? {
        jointId: result.calibration.plan.jointId,
        layer: result.calibration.plan.layer,
        expectedAngle: result.calibration.plan.expectedAngle,
        actualAngle: result.calibration.plan.actualAngle,
        delta: result.calibration.plan.delta,
        sign: result.calibration.plan.sign,
        status: result.calibration.plan.status,
        warnings: result.calibration.plan.warnings || []
      } : null,
      measurement: result.calibration.measurement,
      offset: result.calibration.offset ? {
        jointId: result.calibration.offset.jointId,
        layer: result.calibration.offset.layer,
        currentOffset: result.calibration.offset.currentOffset,
        candidateOffset: result.calibration.offset.candidateOffset,
        delta: result.calibration.offset.delta,
        sign: result.calibration.offset.sign,
        warnings: result.calibration.offset.warnings || []
      } : null,
      verify: result.calibration.verify,
      reportPath: result.calibration.reportPath
    } : null,
    general: result.general ? {
      symptom: result.general.symptom,
      visualEvidence: result.general.visualEvidence ? {
        images: (result.general.visualEvidence.images || []).length,
        hasObservations: result.general.visualEvidence.hasObservations,
        missing: result.general.visualEvidence.missing || [],
        observations: result.general.visualEvidence.visionObservations || null
      } : null,
      generalDiagnosis: result.general.generalDiagnosis ? {
        hypotheses: (result.general.generalDiagnosis.hypotheses || []).slice(0, 6).map((item) => ({
          id: item.id, category: item.category, cause: String(item.cause || '').slice(0, 500),
          confidence: item.confidence, evidence: item.evidence || [],
          nextChecks: item.nextChecks || [], manualActions: item.manualActions || []
        })),
        needsUserInput: result.general.generalDiagnosis.needsUserInput || [],
        recommendedWorkflow: result.general.generalDiagnosis.recommendedWorkflow || null
      } : null,
      activeTests: result.general.activeTests ? {
        tests: result.general.activeTests.tests || [],
        steps: (result.general.activeTests.steps || []).slice(0, 14).map((step) => ({
          id: step.id, status: step.status, detail: String(step.detail || '').slice(0, 320)
        }))
      } : null,
      reportPath: result.general.reportPath
    } : null,
    jointIdentify: result.jointIdentify ? {
      phase: result.jointIdentify.phase,
      status: result.jointIdentify.status,
      jointId: result.jointIdentify.jointId,
      zeroAngle: result.jointIdentify.zeroAngle,
      candidates: (result.jointIdentify.candidates || []).slice(0, 5)
    } : null
  };
}

function latestRunForModel(sessionId, host) {
  if (host === '__none__') return null;
  const hostFilter = typeof host === 'string' ? host : null;
  let latest = null;
  for (const run of runs.values()) {
    if (!sessionId || run.sessionId !== sessionId) continue;
    if (run.status !== 'completed' || !run.result) continue;
    if (hostFilter !== null && !(run.robot && run.robot.host === hostFilter)) continue;
    if (!latest || (run.startedAt || 0) > (latest.startedAt || 0)) latest = run;
  }
  return latest ? compactRunForModel(latest) : null;
}

function rememberCodeDiagnosis(session, agent, requestedPath, robot) {
  session.lastCodeDiagnosis = {
    requestedPath, targetPath: agent.targetPath, baseHash: agent.inspection.baseHash,
    mode: agent.mode, host: agent.mode === 'remote' ? ((robot && robot.host) || null) : null,
    diagnosis: agent.diagnosis
  };
}

function rememberCodeInvalid(set, id) {
  if (!set || !id) return;
  set.add(id);
  if (set.size > 50) set.delete(set.values().next().value);
}

function clearRemoteCodePlans(session, host) {
  if (!session) return;
  if (host === undefined) {
    if (session?.lastCodeDiagnosis?.mode === 'remote') session.lastCodeDiagnosis = null;
  } else if (session.lastCodeDiagnosis && session.lastCodeDiagnosis.host === host) {
    session.lastCodeDiagnosis = null;
  }
  if (!session.codePlans) return;
  for (const [id, plan] of session.codePlans) {
    if (plan.mode !== 'remote') continue;
    if (host !== undefined && plan.host !== host) continue;
    session.codePlans.delete(id);
    rememberCodeInvalid(session.robotChangedCodePlans, id);
  }
}

function pruneCodePlans(session) {
  if (!session || !session.codePlans) return;
  const now = Date.now();
  for (const [id, plan] of session.codePlans) {
    if (now > plan.expiresAt || plan.createdAt < now - PLAN_TTL_MS) {
      session.codePlans.delete(id);
      rememberCodeInvalid(session.expiredCodePlans, id);
    }
  }
}

function resolveCodeMode(requestedMode, session, robot) {
  const mode = requestedMode || 'auto';
  if (!['auto', 'local', 'remote'].includes(mode)) {
    throw Object.assign(new Error(`不支持的 mode：${mode}`), { statusCode: 400, code: 'INVALID_MODE' });
  }
  const targetRobot = robot === undefined ? (session && session.robot) : robot;
  const actual = mode === 'auto' ? (targetRobot ? 'remote' : 'local') : mode;
  if (actual === 'remote' && !targetRobot) {
    throw Object.assign(new Error('远端代码检查/修复需要先在当前会话连接机器人'), { statusCode: 400, code: 'ROBOT_NOT_CONNECTED' });
  }
  return actual;
}

function codeTarget(session, body) {
  return body && body.robot ? resolveSessionRobot(session, body.robot) : ((session && session.robot) || null);
}

function makeCodeCtx(session, mode, options = {}) {
  const { skipLockCheck = false, robot } = options || {};
  const targetRobot = robot === undefined ? (session && session.robot) : robot;
  const activeLock = mode === 'remote' && targetRobot
    ? runs.get(activeRunsByKey.get('host:' + targetRobot.host))
    : null;
  if (activeLock && (activeLock.fleetCompare || activeLock.reserved)) {
    throw Object.assign(new Error('该设备正在多机对比，请等待任务结束。'), { statusCode: 409 });
  }
  if (mode === 'remote' && targetRobot && !skipLockCheck) {
    if (motionBusy || activeRunsByKey.has('host:' + targetRobot.host)) {
      throw Object.assign(new Error('该机器人正在执行运动测试或其他任务，请等待结束后再操作'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
  }
  const logs = [];
  const remote = mode === 'remote' && targetRobot
    ? {
        host: targetRobot.host,
        user: targetRobot.user,
        port: targetRobot.port,
        proxy: targetRobot.proxy || undefined,
        password: targetRobot._password || undefined
      }
    : {};
  return {
    log: (msg) => { logs.push(redactIps(msg)); },
    fs,
    remote,
    kbDir: KB_ROOT,
    _logs: logs
  };
}

function serverAllowedCodeRoots(mode, session, robot) {
  // 绝不接受浏览器请求体传入任意 allowedRoots，目录白名单严格由服务端配置控制。
  if (mode === 'remote') {
    const user = (robot || (session && session.robot) || {}).user || 'lemon';
    return codeCommon.getDefaultRemoteAllowlist(user);
  }
  return codeCommon.getDefaultLocalAllowlist();
}

function codeReportDir() {
  return process.env.CLIENT_CODE_NO_REPORT === '1' ? null : dataPath('reports');
}

/* --------------------- Agent 自主诊断工具（服务端实现） ---------------------
 * 这些工具让对话模型像 DSH 里的 coding agent 一样自己收集证据（只读 SSH 查询、
 * 自主选择靶向实测项、运行只读工作流、查官方手册/仓库源码、调用学生代码诊断 Agent），
 * 但每一步都在服务端白名单 / 安全规则 / 互斥锁内执行，写操作仍然只能走动作卡与确认门禁。
 */
const AGENT_WORKFLOW_MODES = ['probe', 'selfcheck', 'baseline', 'diagnose', 'plan', 'auto'];
const AGENT_REPO_ROOTS = ['skills', 'workflow', 'templates', 'motion', 'ATTENTION', 'kb', 'knowledge', 'client', 'agent', '.dsh', 'docs'];
const AGENT_REPO_FILES = new Set(['README.md', 'package.json', '.gitattributes']);
const AGENT_REPO_EXTS = new Set(['.js', '.md', '.json', '.qml', '.py', '.sh', '.css', '.html', '.yml', '.yaml', '.txt', '.swift']);
const AGENT_SENSITIVE_RE = /(\.env(\.|$)|secret|credential|id_rsa|id_ed25519|\.pem$|\.key$|\.pfx$)/i;

function clipAgentText(text, max) {
  const value = String(text == null ? '' : text);
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max)}\n...（已截断，原长度 ${value.length} 字符）`, truncated: true };
}

function waitForRunEnd(run, timeoutMs) {
  return new Promise((resolve) => {
    if (run.status !== 'running') return resolve();
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (run.status !== 'running') {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        run.error = 'Agent 只读工作流等待超时，已终止本地进程。机器人端已开始执行的只读命令可能短暂继续。';
        try { run.child && run.child.kill(); } catch (_) { /* ignore */ }
        finishRun(run, false, { error: run.error });
        resolve();
      }
    }, 120);
    timer.unref?.();
  });
}

/** 运行一次只读 workflow（永远不会带 --confirm），供 Agent 自主取证；返回紧凑结果。 */
async function runWorkflowForAgent(sessionId, mode, signal, robotSelector) {
  const session = getSession(sessionId);
  const m = String(mode || 'selfcheck');
  if (!AGENT_WORKFLOW_MODES.includes(m)) {
    throw Object.assign(new Error(`不支持的只读工作流模式：${m}（允许：${AGENT_WORKFLOW_MODES.join(', ')}；真正修复请调用 propose_action 的 repair_confirm 动作卡走用户确认门禁）`), {
      statusCode: 400, code: 'INVALID_WORKFLOW_MODE'
    });
  }
  const robot = robotSelector ? resolveSessionRobot(session, robotSelector) : (session.robot || resolveSessionRobot(session, null));
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，未启动工作流'), { statusCode: 499, code: 'ABORTED' });
  }
  const config = buildRunConfig(session, { action: 'workflow', mode: m, settings: {} }, robot);
  const run = startRun(session, config, robot);
  const onAbort = () => {
    if (run.status !== 'running') return;
    run.error = '模型对话已停止，已取消由 Agent 启动的只读工作流。机器人端已开始的远端只读命令可能短暂继续。';
    pushEvent(run, { type: 'log', level: 'error', text: run.error });
    try { run.child && run.child.kill(); } catch (_) { /* ignore */ }
    finishRun(run, false, { error: run.error });
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    await waitForRunEnd(run, Number(process.env.CLIENT_AGENT_WORKFLOW_TIMEOUT_MS || 4 * 60 * 1000));
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已停止，由 Agent 启动的只读工作流已取消'), { statusCode: 499, code: 'ABORTED' });
  }
  if (run.status !== 'completed' || !run.result) {
    throw Object.assign(new Error(`只读工作流未完成：${redactIps(run.error || '适配器未返回结果')}`), {
      statusCode: 502, code: 'WORKFLOW_FAILED'
    });
  }
  return {
    mode: m,
    robot: robot.alias || null,
    ...compactRunForModel(run)
  };
}

/** 机器人 SSH 执行（模型工具入口：永不携带人工批准；高危命令返回 APPROVAL_REQUIRED 由模型转动作卡）。 */
async function robotReadForAgent(args, sessionId) {
  const session = getSession(sessionId);
  let robot;
  if (args && args.robot) {
    robot = resolveSessionRobot(session, args.robot);
  } else {
    try {
      robot = resolveSessionRobot(session, null);
    } catch (error) {
      // 未连接机器人时仍让 robot-read 先做 ATTENTION/风险分级（禁止与需批准的命令优先拦截），
      // 其余命令再由 robot-read 抛出 ROBOT_NOT_CONNECTED。
      if (error && error.code === 'ROBOT_NOT_CONNECTED') robot = null;
      else throw error;
    }
  }
  return withRemoteDeviceLock(session, 'Agent SSH 执行', async () => {
    const ctx = makeCodeCtx(session, 'remote', { skipLockCheck: true, robot });
    return robotRead.run(ctx, {
      command: args.command,
      timeoutMs: args.timeoutMs,
      approved: args.approved === true
    });
  });
}

/** 让 Agent 自主选择并执行靶向只读实测项（active-probe）。 */
async function robotTestsForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const robot = resolveSessionRobot(session, args && args.robot);
  const out = await withRemoteDeviceLock(session, 'Agent 靶向实测', async () => {
    const ctx = makeCodeCtx(session, 'remote', { skipLockCheck: true, robot });
    return activeProbe.run(ctx, {
      description: String(args.description || '').slice(0, 500),
      tests: args.tests
    });
  });
  const at = out.activeTests || {};
  return safetyRules.redactIps({
    ranAt: at.ranAt || null,
    tests: at.tests || [],
    redFlags: at.redFlags === true,
    skipped: at.skipped === true,
    reason: at.reason || '',
    steps: (at.steps || []).slice(0, 14).map((step) => ({
      id: step.id, title: step.title, status: step.status,
      detail: String(step.detail || '').slice(0, 420)
    })),
    readings: at.readings || null,
    summary: (out.state && out.state.summary) || null,
    error: at.error || null
  });
}

/** Agent 调用既有学生代码诊断（多轮）与补丁预演（可选），供其随后 propose_action(code_repair)。 */
async function diagnoseStudentCodeForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const targetPath = String(args.targetPath || '').trim();
  if (!targetPath) throw Object.assign(new Error('diagnose_student_code 需要 targetPath'), { statusCode: 400 });
  const creds = modelService.getRuntimeCredentials();
  if (!creds.apiKey) throw Object.assign(new Error('模型未配置：无法启动学生代码诊断 Agent'), { statusCode: 428, code: 'MODEL_NOT_CONFIGURED' });
  const robot = args.robot ? resolveSessionRobot(session, args.robot) : session.robot;
  const mode = resolveCodeMode(args.mode || 'auto', session, robot);
  const runDiag = async () => {
    const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const input = {
      targetPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session, robot),
      symptom: String(args.symptom || '').slice(0, 1500),
      errorText: String(args.errorText || '').slice(0, 2500),
      lastSelfcheck: latestRunForModel(session.id, mode === 'remote' ? startHost : null),
      llm: { apiKey: creds.apiKey, baseUrl: creds.baseUrl, model: creds.model, sessionId: session.id },
      maxRounds: 6,
      writeReport: false
    };
    const diagnosed = await codeRepairWorkflow.runDiagnose(ctx, input);
    if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
      throw Object.assign(new Error('诊断期间机器人连接已变更，旧结果已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
    }
    const agent = diagnosed.agent;
    rememberCodeDiagnosis(session, agent, targetPath, robot);
    const inspection = agent.inspection || {};
    const diagnosis = agent.diagnosis || null;
    let fix = null;
    let fixError = null;
    if (args.generateFix !== false && diagnosis && diagnosis.shouldRepairCode) {
      try {
        const generated = await codeRepairWorkflow.runGenerateFix(ctx, {
          ...input,
          targetPath: agent.targetPath,
          diagnosis,
          inspection: agent.inspection
        });
        const proposed = generated.fixer && generated.fixer.proposedPatch;
        if (proposed && proposed.preview) {
          const unified = clipAgentText(proposed.preview.diff && proposed.preview.diff.unified, 3500);
          fix = {
            targetPath: proposed.targetPath,
            reason: proposed.reason || '',
            edits: (proposed.edits || []).slice(0, 12).map((e) => ({
              oldText: e.oldText, newText: e.newText,
              ...(e.replaceAll === true ? { replaceAll: true } : {})
            })),
            canApply: proposed.preview.canApply === true,
            status: proposed.preview.status,
            baseHash: proposed.preview.baseHash,
            proposedHash: proposed.preview.proposedHash,
            preflightSyntax: proposed.preview.preflightSyntax || null,
            warnings: (proposed.preview.warnings || []).slice(0, 6),
            added: proposed.preview.diff ? proposed.preview.diff.added : null,
            removed: proposed.preview.diff ? proposed.preview.diff.removed : null,
            unifiedDiff: unified.text,
            unifiedDiffTruncated: unified.truncated
          };
        }
      } catch (err) {
        fixError = { code: err.code || 'PATCH_GENERATION_FAILED', message: redactIps(err.message || '补丁生成失败') };
      }
    }
    return { agent, inspection, diagnosis, fix, fixError };
  };
  const { agent, inspection, diagnosis, fix, fixError } = mode === 'remote'
    ? await withRemoteDeviceLock(session, 'Agent 学生代码诊断', runDiag, { robot })
    : await runDiag();
  return safetyRules.redactIps({
    targetPath: agent.targetPath,
    mode: agent.mode,
    modelRounds: agent.model ? agent.model.roundsUsed : null,
    diagnosis,
    inspection: {
      baseHash: inspection.baseHash,
      lineCount: inspection.lineCount,
      pythonEnv: inspection.pythonEnv || null,
      syntax: inspection.syntax || null,
      summary: inspection.summary || null,
      motionRisk: inspection.motionRisk ? { involvesMotion: inspection.motionRisk.involvesMotion === true } : null,
      findings: (inspection.findings || []).slice(0, 10).map((f) => ({
        ruleId: f.ruleId, severity: f.severity, category: f.category,
        line: f.line == null ? null : f.line,
        message: String(f.message || '').slice(0, 400),
        suggestion: f.suggestion ? String(f.suggestion).slice(0, 300) : null
      }))
    },
    trace: (agent.trace || []).slice(-12).map((t) => ({ tool: t.tool, ok: t.ok, summary: String(t.summary || '').slice(0, 160) })),
    fix,
    fixError,
    note: fix
      ? '补丁仅为预演草案：请调用 propose_action(action="code_repair", targetPath, edits) 交给用户在修复弹窗里查看 Diff 并确认写入。'
      : '未生成可应用补丁；按诊断结论向用户说明下一步。'
  });
}

/**
 * 多机只读横向对比：逐台运行只读探测/自检/计划（与实验室多机对比同一套 skill 管线），
 * 用纯函数 buildComparison 汇总成判定矩阵；不修改/不重启任何设备，结果不含 host/IP 或原始 SSH 输出。
 */
async function compareRobotsForAgent(args, sessionId, signal) {
  const session = getSession(sessionId);
  const requested = args && Array.isArray(args.robots) ? args.robots : [];
  let group = [];
  if (requested.length) {
    const seen = new Set();
    for (const selector of requested) {
      const robot = resolveSessionRobot(session, selector);
      if (!robot || seen.has(robot.host)) continue;
      seen.add(robot.host);
      group.push(robot);
    }
  } else {
    group = (session.robots || []).slice();
  }
  if (!group.length) resolveSessionRobot(session, null);
  group = group.slice(0, MAX_SESSION_ROBOTS);
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，未启动多机对比'), { statusCode: 499, code: 'ABORTED' });
  }
  const samples = new Array(group.length);
  await withRobotReservations(group, async (limit) => {
    let cursor = 0;
    async function worker() {
      while (cursor < group.length) {
        if (signal && signal.aborted) return;
        const i = cursor++;
        const robot = group[i];
        try {
          const out = await fleetOperations.inspect(
            { id: robot.alias, host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy },
            robot._password || undefined
          );
          if (signal && signal.aborted) return;
          samples[i] = {
            id: robot.alias,
            probe: (out && out.probe) || { sshOk: false },
            checks: Array.isArray(out && out.checks) ? out.checks : [],
            plans: Array.isArray(out && out.plans) ? out.plans : []
          };
        } catch (_) {
          samples[i] = { id: robot.alias, probe: { sshOk: false }, checks: [], plans: [], error: '检测失败' };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, group.length)) }, worker));
  });
  if (signal && signal.aborted) {
    throw Object.assign(new Error('模型对话已取消，多机对比已中止'), { statusCode: 499, code: 'ABORTED' });
  }
  const filled = samples.map((sample, i) => sample || {
    id: group[i].alias, probe: { sshOk: false }, checks: [], plans: [], error: '检测失败'
  });
  const focus = args && typeof args.focus === 'string'
    ? args.focus.replace(/\u0000/g, '').trim().slice(0, 80)
    : '';
  const comparison = buildComparison({ samples: filled, focus });
  return JSON.parse(redactIps(JSON.stringify(comparison)));
}

/** 只读读取仓库内的源码 / 文档（Agent 自主查阅技能、工作流与客户端实现）。 */
function readRepoFileForAgent(args) {
  const raw = String(args.path || '').trim().replace(/\\/g, '/');
  if (!raw) throw Object.assign(new Error('read_repo_file 需要 path（相对仓库根目录）'), { statusCode: 400 });
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.split('/').includes('..') || AGENT_SENSITIVE_RE.test(raw)) {
    throw Object.assign(new Error('路径不合法或不允许读取'), { statusCode: 403 });
  }
  const relPath = raw.replace(/^\.\//, '');
  const allowed = AGENT_REPO_FILES.has(relPath) || AGENT_REPO_ROOTS.some((root) => relPath === root || relPath.startsWith(`${root}/`));
  if (!allowed) {
    throw Object.assign(new Error(`只允许读取仓库内的文档/源码目录：${AGENT_REPO_ROOTS.join(', ')} 或 ${[...AGENT_REPO_FILES].join(', ')}`), { statusCode: 403 });
  }
  if (!AGENT_REPO_EXTS.has(path.extname(relPath).toLowerCase())) {
    throw Object.assign(new Error('只允许读取文本源码/文档（.js/.md/.json/.qml/.py/.sh 等）'), { statusCode: 403 });
  }
  const abs = path.resolve(REPO, relPath);
  if (!within(REPO, abs)) throw Object.assign(new Error('路径越界'), { statusCode: 403 });
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (_) {
    throw Object.assign(new Error(`文件不存在：${relPath}`), { statusCode: 404 });
  }
  if (!stat.isFile()) throw Object.assign(new Error('不是文件'), { statusCode: 400 });
  if (stat.size > 300 * 1024) throw Object.assign(new Error('文件过大（最多 300KB）'), { statusCode: 413 });
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  let start = Number.parseInt(args.startLine, 10);
  if (!Number.isFinite(start) || start < 1) start = 1;
  let end = Number.parseInt(args.endLine, 10);
  if (!Number.isFinite(end) || end < start) end = Math.min(totalLines, start + 219);
  end = Math.min(totalLines, end, start + 299);
  const numbered = lines.slice(start - 1, end)
    .map((line, i) => `${String(start + i).padStart(4, ' ')} | ${line}`)
    .join('\n');
  const clipped = clipAgentText(safetyRedact(numbered), 9000);
  return {
    path: relPath,
    totalLines,
    startLine: start,
    endLine: end,
    nextStartLine: end < totalLines ? end + 1 : null,
    content: clipped.text,
    truncated: clipped.truncated
  };
}

function safetyRedact(text) {
  return redactIps(String(text == null ? '' : text));
}

function sameJointSet(a = [], b = []) {
  const sa = [...new Set(a.map(Number))].sort((x, y) => x - y);
  const sb = [...new Set(b.map(Number))].sort((x, y) => x - y);
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

function resolveMotionRobot(session, body = {}, { strictSessionHost = false } = {}) {
  const requestedId = body && body.robotId ? String(body.robotId).trim() : '';
  const sessionHost = session && session.robot && session.robot.host ? session.robot.host : null;
  const byHost = sessionHost ? fleetRegistry.findByHost(DATA_ROOT, sessionHost) : null;
  const byId = requestedId ? fleetRegistry.get(DATA_ROOT, requestedId) : null;
  if (strictSessionHost && sessionHost) {
    if (requestedId && (!byId || byId.host !== sessionHost)) {
      throw Object.assign(new Error('请求中的 robotId 与当前已连接机器人地址不一致'), {
        statusCode: 409,
        code: 'ROBOT_CHANGED'
      });
    }
    return byHost;
  }
  if (requestedId && sessionHost && byId && byId.host !== sessionHost) {
    throw Object.assign(new Error('请求中的 robotId 与当前已连接机器人地址不一致'), {
      statusCode: 409,
      code: 'ROBOT_CHANGED'
    });
  }
  return byHost || byId || null;
}

function resolveActiveConfirmation(session, fleetRobot, requestedConfId = null, targetRobotId = null) {
  const conf = session && session.activeFaultConfirmation ? session.activeFaultConfirmation : null;
  const sessionHost = session && session.robot && session.robot.host ? session.robot.host : null;
  const resolvedRobotId = fleetRobot ? fleetRobot.id : (targetRobotId ? String(targetRobotId).trim() : null);
  const fleetDisabled = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : [];
  const hostMatch = Boolean(conf && conf.host === sessionHost);
  const robotMatch = Boolean(conf && (
    sessionHost
      ? (!resolvedRobotId || !conf.robotId || conf.robotId === resolvedRobotId)
      : ((conf.robotId || null) === (resolvedRobotId || null))
  ));
  const valid = Boolean(
    conf &&
    conf.expiresAt > Date.now() &&
    hostMatch &&
    robotMatch &&
    sameJointSet(conf.fleetSnapshot || [], fleetDisabled)
  );
  if (requestedConfId) {
    if (!conf || conf.faultConfirmationId !== requestedConfId) {
      throw Object.assign(new Error('故障关节确认记录不存在或已失效，请重新核对确认'), {
        statusCode: 428,
        code: 'CONFIRMATION_REQUIRED'
      });
    }
    if (!hostMatch || !robotMatch) {
      throw Object.assign(new Error('机器人连接或编号已变更，旧故障关节确认已作废，请重新确认'), {
        statusCode: 409,
        code: 'ROBOT_CHANGED'
      });
    }
    if (!valid) {
      throw Object.assign(new Error('故障关节确认已过期或台账已变更，请重新确认'), {
        statusCode: 428,
        code: 'CONFIRMATION_REQUIRED'
      });
    }
  }
  return valid ? conf : null;
}

function mergeMotionDisabled(fleetRobot, session, targetRobotId, ...sources) {
  const conf = resolveActiveConfirmation(session, fleetRobot, null, targetRobotId);
  const fleetBase = conf
    ? conf.effectiveDisabledJointIds
    : (fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : undefined);
  return motionGate.collectDisabled(fleetBase, ...sources);
}

function findUnclarifiedFaultDrafts(session, targetRobotId = null, { excludeDraftId = null } = {}) {
  if (!session || !session.faultDrafts) return [];
  const now = Date.now();
  const sessionHost = session.robot ? session.robot.host : null;
  const out = [];
  for (const [id, d] of session.faultDrafts.entries()) {
    if (d.expiresAt <= now) {
      session.faultDrafts.delete(id);
      continue;
    }
    if (excludeDraftId && id === excludeDraftId) continue;
    if (d.host !== sessionHost) continue;
    const sameRobot = sessionHost
      ? (!targetRobotId || !d.robotId || d.robotId === targetRobotId)
      : ((d.robotId || null) === (targetRobotId || null));
    if (!sameRobot) continue;
    if (d.parsed && d.parsed.needsClarification) out.push(d);
  }
  return out;
}

function createFaultDraft(session, fleetRobot, parsed, fallbackRobotId = null) {
  if (!session) return null;
  const now = Date.now();
  for (const [k, d] of session.faultDrafts) if (d.expiresAt <= now) session.faultDrafts.delete(k);
  if (session.faultDrafts.size >= 20) {
    let evictKey = null;
    for (const [k, d] of session.faultDrafts) {
      if (!(d.parsed && d.parsed.needsClarification)) {
        evictKey = k;
        break;
      }
    }
    if (evictKey) {
      session.faultDrafts.delete(evictKey);
    } else {
      throw Object.assign(new Error('当前存在过多未澄清的故障关节草稿（已达上限 20 条），请先逐项确认后再新增申报'), {
        statusCode: 409,
        code: 'TOO_MANY_UNCLARIFIED_DRAFTS'
      });
    }
  }
  const draftId = `fd-${crypto.randomBytes(6).toString('hex')}`;
  const fleetDisabled = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? [...fleetRobot.disabledJointIds] : [];
  session.faultDrafts.set(draftId, {
    draftId,
    host: session.robot ? session.robot.host : null,
    robotId: fleetRobot ? fleetRobot.id : (fallbackRobotId ? String(fallbackRobotId).trim() : null),
    fleetDisabledJointIds: fleetDisabled,
    parsed,
    createdAt: now,
    expiresAt: now + PLAN_TTL_MS
  });
  return draftId;
}

async function parseMotionFaultsForSession(session, {
  text = '',
  robotId = null,
  disabledJointIds = undefined,
  disabledPoseOverrides = null,
  supportMode = 'ground_then_suspended',
  includeHead = true,
  includeArms = true,
  includeLegs = true,
  llmMode = 'auto',
  useLlm = undefined
} = {}) {
  const startHost = session && session.robot ? session.robot.host : null;
  const startSeq = session ? session.connectSeq : 0;
  const fleetRobot = resolveMotionRobot(session, { robotId });
  const targetRobotId = fleetRobot ? fleetRobot.id : (robotId ? String(robotId).trim() : null);
  const creds = modelService.hasKey() ? modelService.getRuntimeCredentials() : null;
  const parsed = await motionFaultHybrid.parseJointFaultsHybrid(text, {
    llmMode,
    useLlm,
    llmConfig: creds ? { ...creds, sessionId: session ? session.id : '' } : null
  });
  if (session && (session.connectSeq !== startSeq || (session.robot ? session.robot.host : null) !== startHost)) {
    throw Object.assign(new Error('故障解析期间机器人连接已变更，旧解析结果已作废，请重新申报'), {
      statusCode: 409,
      code: 'ROBOT_CHANGED'
    });
  }
  const fleetDisabled = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? [...fleetRobot.disabledJointIds] : [];
  const mergedDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, disabledJointIds, parsed.resolvedJointIds);
  const disagreementCandidateIds = (parsed.disagreements || []).flatMap((d) => (d.candidates || []).map((c) => c.id));
  const previewDisabled = motionGate.collectDisabled(mergedDisabled, disagreementCandidateIds);
  const draftId = createFaultDraft(session, fleetRobot, parsed, targetRobotId);
  const suggestedPlan = motionDegrade.planInspectionSuite({
    disabledJointIds: previewDisabled,
    disabledPoseOverrides,
    supportMode,
    includeHead,
    includeArms,
    includeLegs
  });
  return {
    draftId,
    robotId: targetRobotId,
    fleetRobot,
    parsed,
    fleetDisabledJointIds: fleetDisabled,
    mergedDisabledJointIds: mergedDisabled,
    previewDisabledJointIds: previewDisabled,
    suggestedPlan
  };
}

const modelService = createModelService({
  motionResult: (sessionId,id) => {
    const records = sessions.get(sessionId)?.motionExecutions;
    const record = id ? records?.get(id) : Array.from(records?.values() || []).at(-1);
    return record ? {executionId:record.executionId, testId:record.testId, mode:record.mode,
      evaluation:record.evaluation, observation:record.observation} : {status:'no_data'};
  },
  parseMotionFaults: async ({ text, supportMode, llmMode, useLlm }, sessionId) => {
    const session = sessionId && sessions.has(sessionId) ? sessions.get(sessionId) : null;
    const out = await parseMotionFaultsForSession(session, { text, supportMode, llmMode, useLlm });
    return {
      draftId: out.draftId,
      robotId: out.robotId,
      ...out.parsed,
      fleetDisabledJointIds: out.fleetDisabledJointIds,
      mergedDisabledJointIds: out.mergedDisabledJointIds,
      suggestedPlan: out.suggestedPlan
    };
  },
  planMotionSuite: ({ disabledJointIds, supportMode }, sessionId) => {
    const session = sessionId && sessions.has(sessionId) ? sessions.get(sessionId) : null;
    const fleetRobot = resolveMotionRobot(session, {});
    const targetId = fleetRobot ? fleetRobot.id : null;
    const conf = resolveActiveConfirmation(session, fleetRobot, null, targetId);
    const merged = mergeMotionDisabled(fleetRobot, session, targetId, disabledJointIds);
    return {
      robotId: targetId,
      faultConfirmationId: conf ? conf.faultConfirmationId : null,
      ...motionDegrade.planInspectionSuite({
        disabledJointIds: merged,
        supportMode: supportMode || 'ground_then_suspended'
      })
    };
  },
  getAttention: loadRulesInfo,
  getLastRun: (sessionId, selector) => {
    const s = sessions.get(sessionId);
    let host = null;
    if (selector) {
      // 未知别名按 ROBOT_NOT_FOUND 报错，不再静默当作“没有运行记录”。
      host = resolveSessionRobot(s, selector).host;
    } else if (s && Array.isArray(s.robots) && s.robots.length > 1) {
      // 多机会话：不传 robot 时按 prompt/工具说明读取主机器人最近一次运行。
      host = s.robots[0].host;
    }
    return latestRunForModel(sessionId, host);
  },
  listKb,
  searchManuals: ({ query, doc, limit, caller }) =>
    knowledgeEngine.searchManuals(query, {
      doc,
      limit,
      caller: caller || 'chat_model',
      kbDir: KB_ROOT
    }),
  searchKb: ({ query, limit, caller }) =>
    knowledgeEngine.searchKbCases(query, {
      limit,
      caller: caller || 'chat_model',
      kbDir: KB_ROOT
    }),
  getKnowledgeProfile: ({ robotModel, experimentId, query, caller }) => {
    const kbDir = KB_ROOT;
    const k1 = knowledgeEngine.resolveRobotProfile({
      robotModel,
      caller: caller || 'chat_model',
      recordTelemetry: true,
      kbDir
    });
    const k2 = experimentId
      ? knowledgeEngine.getExperimentProfile(experimentId, {
          caller: caller || 'chat_model',
          recordTelemetry: true,
          kbDir
        })
      : (query
          ? knowledgeEngine.searchK2(query, {
              limit: 2,
              caller: caller || 'chat_model',
              recordTelemetry: true,
              kbDir
            })
          : knowledgeEngine.listExperimentProfiles());
    const k1Matches = query
      ? knowledgeEngine.searchK1(query, {
          limit: 4,
          caller: caller || 'chat_model',
          recordTelemetry: true,
          kbDir
        })
      : [];
    return {
      K1: {
        profile: k1.profile,
        conflict: k1.conflict,
        stateMachine: k1.stateMachine,
        interfaces: k1Matches.length ? k1Matches : (k1.interfaces || []).slice(0, 12)
      },
      K2: k2
    };
  },
  listReports,
  readReport: (id) => {
    const file = resolveReport(id);
    return { id: dataRel(file), markdown: fs.readFileSync(file, 'utf8') };
  },
  inspectCode: async (args, sessionId) => {
    const session = sessionId && sessions.has(sessionId) ? getSession(sessionId) : null;
    const robot = args && args.robot ? resolveSessionRobot(session, args.robot) : ((session && session.robot) || null);
    const mode = resolveCodeMode(args.mode, session, robot);
    const runInspect = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runInspect(ctx, {
        targetPath: args.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        errorText: args.errorText || '',
        writeReport: false
      });
      return out.inspection;
    };
    return mode === 'remote'
      ? withRemoteDeviceLock(session, 'Agent 只读检查学生脚本', runInspect, { robot })
      : runInspect();
  },
  robotRead: robotReadForAgent,
  robotTests: robotTestsForAgent,
  runWorkflow: (args, sessionId, signal) => runWorkflowForAgent(sessionId, args && args.mode, signal, args && args.robot),
  compareRobots: (args, sessionId, signal) => compareRobotsForAgent(args, sessionId, signal),
  diagnoseCode: diagnoseStudentCodeForAgent,
  readRepoFile: readRepoFileForAgent,
  redactIps
});

let activeModelChats = 0;

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (pathname.startsWith('/api/motion/')) {
    const action = pathname.slice('/api/motion/'.length);
    const reply = data => { sendJson(res, 200, { ok: true, ...data }); return true; };
    const attachDegradeHint = (err, testId, disabledJointIds, supportMode = 'standing') => {
      if (err && err.code === 'JOINT_DISABLED') {
        const alt = motionDegrade.recommendAlternatives({ testId, disabledJointIds, supportMode });
        err.extra = {
          ...(err.extra || {}),
          disabledJointIds,
          blockedJointIds: alt.blockedJointIds,
          recommendedAlternatives: alt.recommendedAlternatives,
          decisionReason: alt.decisionReason,
          needsSuspension: alt.needsSuspension
        };
      }
      throw err;
    };

    if (req.method === 'GET') {
      if (action === 'registry') {
        return reply({ ...motion.list({}), symptomCatalog: motionJointParser.SYMPTOM_CATALOG });
      }
      if (action === 'case') return reply(motion.prepare({}, { testId: url.searchParams.get('id') }));
      if (action === 'executions') {
        const session = getSession(url.searchParams.get('sessionId'));
        const fleetRobot = resolveMotionRobot(session, { robotId: url.searchParams.get('robotId') });
        const persisted = fleetRobot ? acceptanceReport.readHistory(DATA_ROOT, fleetRobot.id).executions : [];
        return reply({ executions: [...session.motionExecutions.values()], persistedExecutions: persisted });
      }
      if (action === 'fault-draft') {
        const session = getSession(url.searchParams.get('sessionId'));
        const draftId = String(url.searchParams.get('draftId') || '').trim();
        const draft = draftId ? session.faultDrafts.get(draftId) : null;
        if (!draft || draft.expiresAt <= Date.now()) {
          if (draftId) session.faultDrafts.delete(draftId);
          throw Object.assign(new Error('故障申报草稿不存在或已过期，请重新解析'), { statusCode: 404, code: 'DRAFT_NOT_FOUND' });
        }
        const sessionHost = session.robot ? session.robot.host : null;
        if (draft.host !== sessionHost) {
          session.faultDrafts.delete(draftId);
          throw Object.assign(new Error('机器人连接已变更，旧故障申报草稿已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
        }
        const fleetRobot = resolveMotionRobot(session, { robotId: draft.robotId });
        const mergedDisabled = mergeMotionDisabled(fleetRobot, session, draft.robotId, draft.parsed.resolvedJointIds);
        return reply({
          draftId: draft.draftId,
          robotId: draft.robotId,
          ...draft.parsed,
          fleetDisabledJointIds: [...draft.fleetDisabledJointIds],
          mergedDisabledJointIds: mergedDisabled
        });
      }
    }
    if (req.method === 'POST' && action === 'parse-faults') {
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (text.length > 1000) {
        sendError(res, 400, '故障描述长度不能超过 1000 字符');
        return true;
      }
      const session = body.sessionId ? getSession(body.sessionId) : null;
      const out = await parseMotionFaultsForSession(session, {
        text,
        robotId: body.robotId,
        disabledJointIds: body.disabledJointIds,
        disabledPoseOverrides: body.disabledPoseOverrides || null,
        supportMode: body.supportMode || 'ground_then_suspended',
        includeHead: body.includeHead !== false,
        includeArms: body.includeArms !== false,
        includeLegs: body.includeLegs !== false,
        llmMode: body.llmMode,
        useLlm: body.useLlm
      });
      return reply({
        draftId: out.draftId,
        robotId: out.robotId,
        ...out.parsed,
        fleetDisabledJointIds: out.fleetDisabledJointIds,
        mergedDisabledJointIds: out.mergedDisabledJointIds,
        suggestedPlan: out.suggestedPlan
      });
    }
    if (req.method === 'POST' && action === 'confirm-faults') {
      const body = await readJson(req);
      const session = body.sessionId ? getSession(body.sessionId) : null;
      const fleetRobot = resolveMotionRobot(session, body, { strictSessionHost: true });
      const sessionHost = session && session.robot ? session.robot.host : null;
      const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
      let draft = null;
      if (body.draftId) {
        const id = String(body.draftId).trim();
        if (!session) {
          throw Object.assign(new Error('校验 draftId 需要提供 sessionId'), { statusCode: 400, code: 'SESSION_REQUIRED' });
        }
        draft = session.faultDrafts.get(id) || null;
        if (!draft || draft.expiresAt <= Date.now()) {
          session.faultDrafts.delete(id);
          throw Object.assign(new Error('故障申报草稿不存在或已过期，请重新解析'), { statusCode: 404, code: 'DRAFT_NOT_FOUND' });
        }
        const draftRobotMismatch = Boolean(
          (draft.robotId || targetRobotId) && (draft.robotId || null) !== (targetRobotId || null)
        );
        if (draft.host !== sessionHost || draftRobotMismatch) {
          session.faultDrafts.delete(id);
          throw Object.assign(new Error('机器人连接或编号已变更，旧故障申报草稿已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
        }
      }

      // 校验未澄清草稿：只删除本次显式解决的草稿，绝不静默清空其他无关待澄清草稿
      const otherPending = findUnclarifiedFaultDrafts(session, targetRobotId, {
        excludeDraftId: draft ? draft.draftId : null
      });
      let draftsToDelete = [];
      if (draft) {
        if (draft.parsed && draft.parsed.needsClarification) {
          if (body.clarificationResolved !== true || !Array.isArray(body.confirmedJointIds)) {
            throw Object.assign(new Error('草稿仍存在未澄清的歧义、分歧或未识别描述，必须由用户逐项选择并显式提交 clarificationResolved=true 与合法 confirmedJointIds 数组'), {
              statusCode: 400,
              code: 'CLARIFICATION_REQUIRED'
            });
          }
        }
        draftsToDelete = [draft.draftId];
      } else if (otherPending.length > 0) {
        if (body.clarificationResolved !== true || !Array.isArray(body.confirmedJointIds)) {
          throw Object.assign(new Error('当前设备存在未澄清的故障关节申报草稿，请逐项澄清并显式提交 clarificationResolved=true 与合法 confirmedJointIds 数组'), {
            statusCode: 400,
            code: 'CLARIFICATION_REQUIRED',
            extra: { pendingDraftIds: otherPending.map((d) => d.draftId) }
          });
        }
        if (Array.isArray(body.resolvedDraftIds) && body.resolvedDraftIds.length > 0) {
          const validIds = new Set(otherPending.map((d) => d.draftId));
          draftsToDelete = body.resolvedDraftIds.map((x) => String(x || '').trim()).filter((id) => validIds.has(id));
        } else if (otherPending.length === 1) {
          draftsToDelete = [otherPending[0].draftId];
        } else {
          throw Object.assign(new Error('存在多条未澄清草稿，请指定具体 draftId 或 resolvedDraftIds 逐条确认'), {
            statusCode: 400,
            code: 'CLARIFICATION_REQUIRED',
            extra: { pendingDraftIds: otherPending.map((d) => d.draftId) }
          });
        }
      }

      if (body.confirmedJointIds !== undefined && !Array.isArray(body.confirmedJointIds)) {
        throw Object.assign(new Error('confirmedJointIds 必须为 1–22 整数数组'), {
          statusCode: 400,
          code: 'INVALID_DISABLED_JOINTS'
        });
      }

      let confirmedJointIds;
      if (body.confirmedJointIds !== undefined) {
        confirmedJointIds = motionDegrade.normalizeDisabledJoints(body.confirmedJointIds);
      } else if (draft) {
        confirmedJointIds = [...draft.parsed.resolvedJointIds];
      } else {
        confirmedJointIds = [];
      }

      const clearJointIds = body.clearJointIds !== undefined
        ? motionDegrade.normalizeDisabledJoints(body.clearJointIds)
        : [];
      const clearSet = new Set(clearJointIds);
      const prevConf = resolveActiveConfirmation(session, fleetRobot, null, targetRobotId);
      const currentBase = prevConf
        ? prevConf.effectiveDisabledJointIds
        : (fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : []);
      const keptBase = currentBase.filter(id => !clearSet.has(id));
      const effectiveDisabledJointIds = motionGate.collectDisabled(keptBase, confirmedJointIds);

      let savedToFleet = false;
      if (body.saveToFleet === true) {
        if (!fleetRobot) {
          throw Object.assign(new Error('写入台账前需先登记机器人编号'), { statusCode: 404, code: 'ROBOT_NOT_FOUND' });
        }
        if (motionBusy || activeRunsByKey.has(`host:${fleetRobot.host}`)) {
          throw Object.assign(new Error('目标机器人正在执行任务，暂不能更新故障关节台账'), {
            statusCode: 409,
            code: 'RUN_IN_PROGRESS'
          });
        }
        fleetRegistry.upsert(DATA_ROOT, {
          id: fleetRobot.id,
          name: fleetRobot.name,
          host: fleetRobot.host,
          user: fleetRobot.user,
          port: fleetRobot.port,
          proxy: fleetRobot.proxy,
          model: fleetRobot.model,
          notes: fleetRobot.notes,
          disabledJointIds: effectiveDisabledJointIds
        });
        savedToFleet = true;
      }

      const now = Date.now();
      const expiresAt = now + PLAN_TTL_MS;
      const faultConfirmationId = `fc-${crypto.randomBytes(6).toString('hex')}`;
      if (session) {
        for (const delId of draftsToDelete) session.faultDrafts.delete(delId);
        session.activeFaultConfirmation = {
          faultConfirmationId,
          host: sessionHost,
          robotId: targetRobotId,
          confirmedJointIds,
          clearJointIds,
          effectiveDisabledJointIds,
          fleetSnapshot: savedToFleet ? [...effectiveDisabledJointIds] : [...(fleetRobot?.disabledJointIds || [])],
          createdAt: now,
          expiresAt
        };
      }

      return reply({
        status: 'confirmed',
        faultConfirmationId,
        robotId: targetRobotId,
        confirmedJointIds,
        clearJointIds,
        effectiveDisabledJointIds,
        savedToFleet,
        expiresAt
      });
    }
    if (req.method === 'POST' && action === 'plan-suite') {
      const body = await readJson(req);
      const session = body.sessionId ? getSession(body.sessionId) : null;
      const fleetRobot = resolveMotionRobot(session, body);
      const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
      if (body.faultConfirmationId) {
        resolveActiveConfirmation(session, fleetRobot, String(body.faultConfirmationId).trim(), targetRobotId);
      }
      const faultText = typeof body.faultDescription === 'string' ? body.faultDescription.trim() : '';
      if (faultText.length > 1000) {
        sendError(res, 400, 'faultDescription 长度不能超过 1000 字符');
        return true;
      }
      // 带未确认的自然语言首次申报时走共享混合解析并保持完全只读，不修改台账也不刷新活跃批次
      if (faultText) {
        const out = await parseMotionFaultsForSession(session, {
          text: faultText,
          robotId: body.robotId,
          disabledJointIds: body.disabledJointIds,
          disabledPoseOverrides: body.disabledPoseOverrides || null,
          supportMode: body.supportMode || 'ground_then_suspended',
          includeHead: body.includeHead !== false,
          includeArms: body.includeArms !== false,
          includeLegs: body.includeLegs !== false,
          llmMode: body.llmMode,
          useLlm: body.useLlm
        });
        return reply({
          status: out.parsed.status,
          draftId: out.draftId,
          robotId: out.robotId,
          faultParse: out.parsed,
          ...out.suggestedPlan
        });
      }

      const mergedDisabled = mergeMotionDisabled(
        fleetRobot,
        session,
        targetRobotId,
        body.disabledJointIds
      );
      const supportMode = body.supportMode || 'ground_then_suspended';
      const plan = motionDegrade.planInspectionSuite({
        disabledJointIds: mergedDisabled,
        disabledPoseOverrides: body.disabledPoseOverrides || null,
        supportMode,
        includeHead: body.includeHead !== false,
        includeArms: body.includeArms !== false,
        includeLegs: body.includeLegs !== false
      });

      const inspectionId = body.inspectionId
        ? String(body.inspectionId).trim().slice(0, 64)
        : (fleetRobot ? (acceptanceReport.readHistory(DATA_ROOT, fleetRobot.id).activeInspectionId || `insp-${Date.now().toString(36)}`) : `insp-${Date.now().toString(36)}`);
      const activeConf = resolveActiveConfirmation(session, fleetRobot, null, targetRobotId);
      if (fleetRobot && body.newInspection === true) {
        const freshId = `insp-${Date.now().toString(36)}`;
        acceptanceReport.setActiveInspectionId(DATA_ROOT, fleetRobot.id, freshId);
        return reply({
          status: 'confirmed',
          faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
          robotId: fleetRobot.id,
          inspectionId: freshId,
          ...plan
        });
      }
      if (fleetRobot) {
        acceptanceReport.setActiveInspectionId(DATA_ROOT, fleetRobot.id, inspectionId);
      }
      return reply({
        status: 'confirmed',
        faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
        robotId: targetRobotId,
        inspectionId,
        ...plan
      });
    }
    if (req.method === 'POST' && action === 'cancel') {
      if (!motionBusy || !activeMotionAbort) {
        throw Object.assign(new Error('当前没有正在执行的标准运动测试'), {
          statusCode: 409,
          code: 'NO_ACTIVE_MOTION'
        });
      }
      const testId = activeMotion ? activeMotion.testId : null;
      try { activeMotionAbort.abort(); } catch (_) { /* ignore */ }
      return reply({ cancelled: true, testId });
    }
    if (req.method === 'POST' && ['prepare', 'execute', 'observe'].includes(action)) {
      const body = await readJson(req);
      const session = getSession(body.sessionId);
      const strictHost = action === 'prepare' || action === 'execute';
      const fleetRobot = resolveMotionRobot(session, body, { strictSessionHost: strictHost });
      const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
      const activeConf = strictHost
        ? resolveActiveConfirmation(session, fleetRobot, body.faultConfirmationId ? String(body.faultConfirmationId).trim() : null, targetRobotId)
        : null;
      const mergedDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, body.disabledJointIds);
      const ctx = {
        ...makeCodeCtx(session, 'remote', { skipLockCheck: true }),
        debug: body.debug === true,
        debugDir: dataPath('reports', 'motion-debug'),
        disabledJointIds: mergedDisabled
      };
      const plans = session.motionPlans;
      for (const [id, p] of plans) if (p.expiresAt <= Date.now()) plans.delete(id);
      if (action === 'prepare') {
        const unclarified = findUnclarifiedFaultDrafts(session, targetRobotId);
        if (unclarified.length > 0 && body.mode !== 'simulate') {
          throw Object.assign(new Error('当前设备存在未澄清的故障关节申报草稿，请先核对确认后再准备运动计划'), {
            statusCode: 400,
            code: 'CLARIFICATION_REQUIRED',
            extra: { pendingDraftIds: unclarified.map((d) => d.draftId) }
          });
        }
        try {
          const p = motion.prepare(ctx, { ...body, disabledJointIds: mergedDisabled });
          if (plans.size >= 20) plans.delete(plans.keys().next().value);
          p._binding = {
            host: session.robot ? session.robot.host : null,
            connectSeq: session.connectSeq,
            robotId: targetRobotId,
            faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
            fleetDisabledSnapshot: [...(fleetRobot?.disabledJointIds || [])],
            effectiveDisabledSnapshot: [...mergedDisabled]
          };
          plans.set(p.motionPlanId, p);
          return reply(p);
        } catch (err) {
          attachDegradeHint(err, body.testId, mergedDisabled, body.supportMode || 'standing');
        }
      }
      const records = session.motionExecutions;
      if (action === 'observe') {
        const obsInput = body.observation || body;
        let rec = records.get(body.executionId);
        if (rec) {
          rec = motion.observe(ctx, rec, obsInput);
          acceptanceReport.updatePersistedObservation(DATA_ROOT, {
            executionId: rec.executionId,
            observation: rec.observation,
            evaluation: rec.evaluation
          });
          return reply(rec);
        }
        // 服务重启后从持久化运动历史恢复补录观察
        const persisted = acceptanceReport.findPersistedExecution(DATA_ROOT, body.executionId);
        if (!persisted) {
          throw Object.assign(new Error('EXECUTION_NOT_FOUND'), { statusCode: 404, code: 'EXECUTION_NOT_FOUND' });
        }
        const entry = persisted.entry;
        const obs = {};
        for (const key of ['physicalMotionMatchesPreview', 'directionCorrect', 'visiblePoseOffset', 'unusualNoiseOrSlip', 'inabilityToHold']) {
          if (obsInput[key] == null) continue;
          if (typeof obsInput[key] !== 'boolean') {
            throw Object.assign(new Error('INVALID_OBSERVATION'), { statusCode: 400, code: 'INVALID_OBSERVATION' });
          }
          obs[key] = obsInput[key];
        }
        obs.notes = redactIps(String(obsInput.notes || '').slice(0, 2000));
        const softwareStatus = entry.softwareStatus || (
          (!entry.stoppedSafely || (entry.errors && entry.errors.length)) ? 'aborted' :
          (entry.verdict === 'abnormal' && entry.triage === 'suspected_device') ? 'abnormal' :
          'insufficient_evidence'
        );
        const decision = motionEvaluate.evaluateWithObservation(softwareStatus, obs);
        const reasons = [...(entry.reasons || [])];
        const updated = acceptanceReport.updatePersistedObservation(DATA_ROOT, {
          executionId: entry.executionId,
          observation: obs,
          evaluation: { verdict: decision.verdict, triage: decision.triage, reasons }
        });
        return reply({ ...updated, observation: obs, evaluation: { verdict: decision.verdict, triage: decision.triage, softwareStatus, reasons } });
      }
      if (session.invalidMotionPlans.has(body.motionPlanId))
        throw Object.assign(Error('ROBOT_CHANGED'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      const targetPlan = plans.get(body.motionPlanId);
      const effectiveMode = body.mode || targetPlan?.mode || null;
      if (effectiveMode !== 'simulate') {
        const unclarified = findUnclarifiedFaultDrafts(session, targetRobotId);
        if (unclarified.length > 0) {
          throw Object.assign(new Error('当前设备存在未澄清的故障关节申报草稿，禁止执行实机运动，请先核对确认'), {
            statusCode: 400,
            code: 'CLARIFICATION_REQUIRED',
            extra: { pendingDraftIds: unclarified.map((d) => d.draftId) }
          });
        }
      }
      if (targetPlan && targetPlan._binding) {
        const b = targetPlan._binding;
        const curHost = session.robot ? session.robot.host : null;
        const curConfId = activeConf ? activeConf.faultConfirmationId : null;
        const curFleetDisabled = fleetRobot?.disabledJointIds || [];
        if (b.host !== curHost || b.connectSeq !== session.connectSeq || (b.robotId || null) !== (targetRobotId || null)) {
          plans.delete(body.motionPlanId);
          throw Object.assign(new Error('机器人连接已变更，旧运动计划已作废，请重新预演'), {
            statusCode: 409,
            code: 'ROBOT_CHANGED'
          });
        }
        if (b.faultConfirmationId !== curConfId || !sameJointSet(b.fleetDisabledSnapshot, curFleetDisabled)) {
          plans.delete(body.motionPlanId);
          throw Object.assign(new Error('故障关节确认状态或台账已变更，旧运动计划已作废，请重新预演'), {
            statusCode: 409,
            code: 'PLAN_STALE'
          });
        }
      }
      if (motionBusy || activeRunsByKey.size > 0)
        throw Object.assign(Error('RUN_IN_PROGRESS'), { statusCode: 409, code: 'RUN_IN_PROGRESS' });
      const execDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, targetPlan && targetPlan.disabledJointIds, body.disabledJointIds);
      ctx.disabledJointIds = execDisabled;
      const abortController = new AbortController();
      ctx.signal = abortController.signal;
      motionBusy = true;
      activeMotionAbort = abortController;
      activeMotion = {
        motionPlanId: body.motionPlanId || null,
        testId: targetPlan?.testCase?.testId || body.testId || null,
        mode: effectiveMode,
        sessionId: session.id,
        startedAt: Date.now()
      };
      try {
        let record;
        try {
          record = await motion.execute(ctx, targetPlan, { ...body, disabledJointIds: execDisabled, signal: abortController.signal }, () => plans.delete(body.motionPlanId));
        } catch (err) {
          attachDegradeHint(err, targetPlan?.testCase?.testId || body.testId, execDisabled, body.supportMode || 'standing');
        }
        if (records.size >= 20) records.delete(records.keys().next().value);
        records.set(record.executionId, record);
        if (record.mode === 'remote' && fleetRobot) {
          acceptanceReport.recordExecution(DATA_ROOT, {
            robotId: fleetRobot.id,
            host: session.robot ? session.robot.host : fleetRobot.host,
            model: fleetRobot.model || null,
            inspectionId: body.inspectionId || null,
            record
          });
        }
        return reply(record);
      } finally {
        motionBusy = false;
        activeMotion = null;
        activeMotionAbort = null;
        notifyRunSlot();
      }
    }
  }

  if (req.method === 'GET' && pathname === '/api/model') {
    sendJson(res, 200, { ok: true, model: modelService.status() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/model/config') {
    const body = await readJson(req);
    const model = modelService.configure(body);
    sendJson(res, 200, { ok: true, model });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/model/clear') {
    const model = modelService.clearKey();
    sendJson(res, 200, { ok: true, model });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/model/test') {
    try {
      const test = await modelService.testConnection();
      sendJson(res, 200, { ok: true, test, model: modelService.status() });
    } catch (error) {
      sendError(res, error.status || 502, error.message || '模型测试失败', { code: error.code });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/chat') {
    let body = await readJson(req, 512 * 1024);
    const modelStatus = modelService.status();
    if (!modelStatus.configured) {
      sendError(res, 428, '模型未配置：请先在客户端填写 API Key', { code: 'MODEL_NOT_CONFIGURED' });
      return true;
    }
    if (activeModelChats >= 2) {
      sendError(res, 429, '同时进行的模型对话过多，请等上一轮结束', { code: 'MODEL_BUSY' });
      return true;
    }
    activeModelChats += 1;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders?.();

    let closed = false;
    let heartbeat = null;
    const sendEvent = (event) => {
      if (closed || res.writableEnded) return;
      try {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch (_) {
        closed = true;
      }
    };
    const controller = new AbortController();
    const closeUpstream = () => {
      if (!finished) {
        try { controller.abort(); } catch (_) { /* ignore */ }
      }
    };
    let finished = false;
    res.on('close', () => {
      closed = true;
      if (!finished) closeUpstream();
    });
    heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      try { res.write(': ping\n\n'); } catch (_) { closed = true; }
    }, 15000);
    heartbeat.unref?.();

    // 服务端注入会话已连接机器人别名（不含地址），供模型按别名分机排查；
    // 用户消息 IP 做脱敏纵深防御（与 Web/Windows 客户端一致）。
    const chatSession = body.sessionId ? sessions.get(body.sessionId) : null;
    if (chatSession) {
      const baseContext = body.context && typeof body.context === 'object' && !Array.isArray(body.context)
        ? body.context
        : {};
      body = {
        ...body,
        context: {
          ...baseContext,
          connected: (chatSession.robots || []).length > 0,
          robots: (chatSession.robots || []).map((r, i) => ({
            alias: r.alias || ('robot-' + (i + 1)),
            primary: i === 0,
            sshOk: r.sshOk === true
          }))
        }
      };
    }
    if (Array.isArray(body.messages)) {
      body = {
        ...body,
        messages: body.messages.map((message) => (
          message && typeof message === 'object' && !Array.isArray(message)
            ? { ...message, content: redactIps(message.content) }
            : message
        ))
      };
    }

    let result = null;
    let failure = null;
    try {
      result = await modelService.streamChat({ body, send: sendEvent, signal: controller.signal });
    } catch (error) {
      failure = error;
      if (!closed && !controller.signal.aborted) {
        sendEvent({
          type: 'error',
          message: error && error.message ? error.message : '模型调用失败',
          code: (error && error.code) || 'MODEL_ERROR'
        });
      }
    } finally {
      finished = true;
      clearInterval(heartbeat);
      activeModelChats = Math.max(0, activeModelChats - 1);
      if (!closed && !res.writableEnded) {
        if (failure) {
          sendEvent({ type: 'done', ok: false, error: true, model: modelStatus.model });
        } else {
          sendEvent({
            type: 'done',
            ok: !result || result.ok !== false,
            model: modelStatus.model,
            stopReason: result ? result.stopReason : null,
            usage: result ? result.usage : null,
            durationMs: result ? result.durationMs : null
          });
        }
        try { res.end(); } catch (_) { /* ignore */ }
      }
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    const rules = loadRulesInfo();
    const reports = listReports();
    let kb = { summary: null };
    try { kb = listKb(); } catch (_) { /* ignore */ }
    const active = anyActiveRun();
    const activeList = listActiveRuns();
    sendJson(res, 200, {
      ok: true,
      version: VERSION,
      repo: path.basename(REPO),
      node: process.version,
      platform: process.platform,
      startedAt: listenStartedAt,
      safety: {
        ok: rules.ok,
        path: rules.path,
        sha256: rules.sha256 || null,
        error: rules.error || null
      },
      counts: {
        reports: reports.length,
        kbCases: kb.summary ? kb.summary.cases : null,
        sessions: sessions.size,
        fleetRobots: fleetRegistry.list(DATA_ROOT).summary.total
      },
      model: modelService.status(),
      activeRun: active
        ? { id: active.id, label: active.label, status: active.status, startedAt: active.startedAt }
        : null,
      activeRuns: activeList,
      activeMotion: activeMotion ? { ...activeMotion } : null,
      busy: Boolean(activeList.length || activeMotion)
    });
    return true;
  }

  /* ------------------ SSH 密钥部署与实验室多机台账 API ------------------ */

  if (req.method === 'POST' && pathname === '/api/ssh/bootstrap') {
    const body = await readJson(req);
    const robot = validateRobot(body);
    if (motionBusy || activeRunsByKey.has(`host:${robot.host}`)) {
      robot._password = null;
      sendError(res, 409, '该机器人正在执行任务或运动测试，暂不能安装 SSH 公钥', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    const ctx = {
      fs,
      log: () => {},
      remote: { host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy }
    };
    try {
      const out = await sshRun.bootstrapKey(ctx, {
        password: robot._password,
        resetHostKey: body.resetHostKey === true
      });
      sendJson(res, 200, { ok: true, ...out });
    } catch (error) {
      sendError(res, 502, error.message, { code: 'SSH_BOOTSTRAP_FAILED' });
    } finally {
      robot._password = null;
    }
    return true;
  }

  if (req.method === 'POST' && ['/api/fleet/compare', '/api/fleet/compare/repair'].includes(pathname)) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      sendError(res, 415, '请使用 JSON 请求');
      return true;
    }
    const body = await readJson(req, 16384);
    if (!body || (body.password !== undefined &&
        (typeof body.password !== 'string' || body.password.length > 256))) {
      sendError(res, 400, '请求或临时密码格式错误');
      return true;
    }
    const result = pathname.endsWith('/repair')
      ? await fleetCompare.repair(body, () => !res.destroyed)
      : await fleetCompare.preview(body);
    try {
      const dir = dataPath('reports', 'fleet');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, (result.matrix ? 'compare-' : 'repair-') + result.comparisonId + '.md');
      fs.writeFileSync(file, redactIps(fleetMarkdown(result)), { flag: 'wx' });
      result.reportPath = dataRel(file);
    } catch {
      result.reportWarning = '本地报告未保存，请检查数据目录。';
    }
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fleet') {
    sendJson(res, 200, { ok: true, ...fleetRegistry.list(DATA_ROOT) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/robot') {
    const body = await readJson(req);
    const entry = fleetRegistry.validateRobotEntry(body);
    const previous = fleetRegistry.get(DATA_ROOT, entry.id);
    if (body.createOnly && (previous || fleetRegistry.findByHost(DATA_ROOT, entry.host))) {
      sendError(res, 409, '编号或地址已经登记，请刷新台账');
      return true;
    }
    if (motionBusy || [entry.host, previous?.host].some(host => host && activeRunsByKey.has('host:' + host))) {
      sendError(res, 409, '运动测试或任务进行中，不能修改该设备', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    const robot = fleetRegistry.upsert(DATA_ROOT, body);
    sendJson(res, 200, { ok: true, robot, fleet: fleetRegistry.list(DATA_ROOT) });
    return true;
  }

  if (req.method === 'DELETE' && pathname === '/api/fleet/robot') {
    const id = (url.searchParams.get('id') || '').trim();
    if (!id) {
      sendError(res, 400, '缺少机器人编号 id');
      return true;
    }
    const existingRobot = fleetRegistry.get(DATA_ROOT, id);
    if (motionBusy || (existingRobot && activeRunsByKey.has('host:' + existingRobot.host))) {
      sendError(res, 409, '运动测试或任务进行中，不能删除该设备', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    const removed = fleetRegistry.remove(DATA_ROOT, id);
    if (!removed) {
      sendError(res, 404, '台账中不存在该机器人编号');
      return true;
    }
    sendJson(res, 200, { ok: true, removedId: id, fleet: fleetRegistry.list(DATA_ROOT) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fleet/report') {
    const robotId = (url.searchParams.get('robotId') || url.searchParams.get('id') || '').trim();
    if (!robotId) {
      sendError(res, 400, '缺少机器人编号 robotId');
      return true;
    }
    const latest = acceptanceReport.getLatestAcceptanceReport(DATA_ROOT, robotId);
    if (!latest) {
      sendError(res, 404, '尚未生成该机器人的单机综合验收报告', { code: 'REPORT_NOT_FOUND' });
      return true;
    }
    sendJson(res, 200, { ok: true, ...latest });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/report') {
    const body = await readJson(req);
    const robotId = String(body.robotId || body.id || '').trim();
    if (!robotId) {
      sendError(res, 400, '缺少机器人编号 robotId');
      return true;
    }
    const generated = acceptanceReport.generateAcceptanceReport(DATA_ROOT, {
      robotId,
      inspectionId: body.inspectionId || null,
      supportMode: body.supportMode || 'ground_then_suspended'
    });
    sendJson(res, 200, {
      ok: true,
      robotId: generated.robotId,
      host: generated.host,
      overallStatus: generated.overallStatus,
      recommendation: generated.recommendation,
      reportPath: generated.reportPath,
      motionSummary: generated.motionSummary,
      markdown: generated.markdown
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fleet/export') {
    const format = (url.searchParams.get('format') || 'md').toLowerCase();
    if (format === 'csv') {
      const csv = fleetRegistry.exportLedgerCsv(DATA_ROOT);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="roban-fleet-ledger.csv"',
        'Cache-Control': 'no-store'
      });
      res.end(csv);
      return true;
    }
    const markdown = fleetRegistry.exportLedgerMarkdown(DATA_ROOT);
    sendJson(res, 200, { ok: true, format: 'md', markdown });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/fleet/batch/')) {
    const batchId = decodeURIComponent(pathname.slice('/api/fleet/batch/'.length));
    const batch = fleetBatches.get(batchId);
    if (!batch) {
      sendError(res, 404, '批量体检任务不存在或已过期');
      return true;
    }
    sendJson(res, 200, { ok: true, batch });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/selfcheck') {
    const body = await readJson(req);
    if (motionBusy) {
      sendError(res, 409, '正在执行物理运动测试，暂不启动批量体检', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    const allRobots = fleetRegistry.list(DATA_ROOT).robots;
    let requestedIds = null;
    if (body.robotIds !== undefined) {
      if (!Array.isArray(body.robotIds) || !body.robotIds.length ||
          body.robotIds.some((id) => typeof id !== 'string' || !id.trim())) {
        sendError(res, 400, 'robotIds 必须是非空字符串数组；不传该字段则体检全部台账设备');
        return true;
      }
      requestedIds = new Set(body.robotIds.map((id) => id.trim()));
    }
    const targets = requestedIds ? allRobots.filter((r) => requestedIds.has(r.id)) : allRobots;
    if (!targets.length) {
      sendError(res, 400, '没有可体检的目标机器人，请先在实验室台账中登记设备');
      return true;
    }
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENT_RUNS, Number(body.concurrency) || 4));
    const preserveRobotIdentity = body.preserveRobotIdentity !== false;
    let batchPassword = body.password ? String(body.password).slice(0, 256) : null;
    const batchId = crypto.randomUUID();
    const batch = {
      id: batchId,
      status: 'running',
      startedAt: nowIso(),
      finishedAt: null,
      concurrency,
      total: targets.length,
      completed: 0,
      items: targets.map((t) => ({
        id: t.id,
        name: t.name,
        host: t.host,
        status: 'pending',
        summary: null,
        reportPath: null,
        error: null
      }))
    };
    fleetBatches.set(batchId, batch);
    if (fleetBatches.size > 20) fleetBatches.delete(fleetBatches.keys().next().value);

    // 异步按 IP 分锁并严格受全局并发上限约束，跑只读自检 + 官方基线 + 单机报告
    (async () => {
      let cursor = 0;
      async function worker() {
        while (cursor < targets.length) {
          const idx = cursor++;
          const target = targets[idx];
          const item = batch.items[idx];
          const latestBefore = fleetRegistry.get(DATA_ROOT, target.id);
          if (!latestBefore || latestBefore.host !== target.host) {
            item.status = 'skipped_changed';
            item.error = '设备台账在排队期间已删除或地址已变更，本次跳过';
            batch.completed += 1;
            continue;
          }
          const lockKey = `host:${target.host}`;
          while (!motionBusy && !activeRunsByKey.has(lockKey) && activeRunsByKey.size >= MAX_CONCURRENT_RUNS) {
            await waitForRunSlot();
          }
          const latestAfterWait = fleetRegistry.get(DATA_ROOT, target.id);
          if (!latestAfterWait || latestAfterWait.host !== target.host) {
            item.status = 'skipped_changed';
            item.error = '设备台账在等待槽位期间已删除或地址已变更，本次跳过';
            batch.completed += 1;
            continue;
          }
          if (motionBusy || activeRunsByKey.has(lockKey)) {
            item.status = 'skipped_busy';
            item.error = motionBusy ? '正在执行物理运动测试，本次跳过' : '该机器人正在执行其他任务，本次跳过';
            batch.completed += 1;
            continue;
          }
          const runId = `fleet-${batchId.slice(0, 8)}-${idx}`;
          const pseudoRun = { id: runId, lockKey, label: `批量体检 · ${target.id}`, status: 'running', isFleetLock: true, robot: { host: target.host }, startedAt: Date.now(), events: [], clients: new Set() };
          runs.set(runId, pseudoRun);
          activeRunsByKey.set(lockKey, runId);
          item.status = 'running';
          try {
            const ctx = {
              log: () => {},
              fs,
              remote: {
                host: target.host,
                user: latestAfterWait.user || 'lemon',
                port: latestAfterWait.port || 22,
                proxy: latestAfterWait.proxy || undefined,
                password: batchPassword || undefined
              },
              robotId: target.id,
              preserveRobotIdentity,
              reportDir: dataPath('reports', 'fleet'),
              kbDir: KB_ROOT
            };
            const out = await runWorkflowTask(ctx, WORKFLOW_TASKS['roban-selfcheck'], { until: 'report' });
            const st = out.state || {};
            const sum = st.summary || { ok: 0, warn: 0, fail: 0, unknown: 0 };
            const sshOk = st.probe && st.probe.sshOk === true;
            const cls = classifySelfcheckStatus(sshOk, sum, st.checks || []);
            const status = cls.status;
            const repPath = st.report && st.report.path ? dataRel(st.report.path) : null;
            const latestNow = fleetRegistry.get(DATA_ROOT, target.id);
            if (!latestNow || latestNow.host !== target.host) {
              item.status = 'skipped_changed';
              item.summary = null;
              item.reportPath = null;
              item.error = '设备台账在执行期间已删除或地址已变更，结果已作废';
            } else {
              item.status = status;
              item.summary = sum;
              item.reportPath = repPath;
              fleetRegistry.updateSelfcheck(DATA_ROOT, target.id, {
                status,
                criticalUnknown: cls.criticalUnknown,
                criticalUnknownIds: cls.criticalUnknownIds,
                hostname: (st.probe && st.probe.host) || null,
                robotModel: (st.probe && st.probe.robotModel) || null,
                summary: sum,
                reportPath: repPath,
                error: sshOk ? null : 'SSH 不可达'
              });
            }
          } catch (err) {
            const latestNow = fleetRegistry.get(DATA_ROOT, target.id);
            if (!latestNow || latestNow.host !== target.host) {
              item.status = 'skipped_changed';
              item.summary = null;
              item.reportPath = null;
              item.error = '设备台账在执行期间已删除或地址已变更，结果已作废';
            } else {
              item.status = 'error';
              item.error = err.message;
              fleetRegistry.updateSelfcheck(DATA_ROOT, target.id, {
                status: 'unreachable',
                error: err.message
              });
            }
          } finally {
            pseudoRun.status = 'completed';
            if (activeRunsByKey.get(lockKey) === runId) {
              activeRunsByKey.delete(lockKey);
              notifyRunSlot();
            }
            runs.delete(runId);
            batch.completed += 1;
          }
        }
      }
      try {
        await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
        batch.status = 'completed';
        batch.finishedAt = nowIso();
      } finally {
        batchPassword = null;
      }
    })().catch((err) => {
      batchPassword = null;
      batch.status = 'failed';
      batch.error = err.message;
      batch.finishedAt = nowIso();
    });

    sendJson(res, 202, { ok: true, batchId, batch });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/attention') {
    const rules = loadRulesInfo();
    sendJson(res, rules.ok ? 200 : 500, rules);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/kb') {
    sendJson(res, 200, { ok: true, ...listKb() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/heatmap') {
    const daysRaw = url.searchParams.get('days');
    const limitRaw = url.searchParams.get('limit');
    const callerRaw = url.searchParams.get('caller') || '';
    const layerRaw = String(url.searchParams.get('layer') || '').trim().toUpperCase();
    const days = daysRaw != null && daysRaw !== '' ? Number(daysRaw) : null;
    const limit = limitRaw != null && limitRaw !== '' ? Number(limitRaw) : 50;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      sendError(res, 400, 'days 参数必须为 1–3650 之间的正整数');
      return true;
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      sendError(res, 400, 'limit 参数必须为 1–200 之间的正整数');
      return true;
    }
    if (layerRaw && !['K1', 'K2', 'K3', 'K4'].includes(layerRaw)) {
      sendError(res, 400, 'layer 参数仅支持 K1、K2、K3 或 K4');
      return true;
    }
    const heatmap = knowledgeTelemetry.buildHeatmap({
      kbDir: KB_ROOT,
      days,
      caller: callerRaw || undefined,
      layer: layerRaw || undefined,
      limit
    });
    sendJson(res, 200, { ok: true, ...heatmap });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/search') {
    const q = String(url.searchParams.get('q') || url.searchParams.get('query') || '').trim();
    if (!q) {
      sendError(res, 400, '缺少检索关键词参数 q');
      return true;
    }
    if (q.length > 500) {
      sendError(res, 400, '检索关键词长度不能超过 500 字符');
      return true;
    }
    const layersRaw = String(url.searchParams.get('layers') || '').trim();
    let layersList;
    if (layersRaw) {
      layersList = layersRaw.split(/[\s,]+/).filter(Boolean).map((s) => s.toUpperCase());
      if (!layersList.length || layersList.some((l) => !['K1', 'K2', 'K3', 'K4'].includes(l))) {
        sendError(res, 400, 'layers 参数仅支持 K1、K2、K3、K4 的逗号组合');
        return true;
      }
    }
    const doc = url.searchParams.get('doc') || '';
    const domain = url.searchParams.get('domain') || '';
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw != null && limitRaw !== '' ? Number(limitRaw) : 6;
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
      sendError(res, 400, 'limit 参数必须为 1–25 之间的正整数');
      return true;
    }
    const includeProjectDocs = url.searchParams.get('includeProjectDocs') !== '0';
    const recordTelemetry = url.searchParams.get('recordTelemetry') !== '0';
    const result = knowledgeEngine.searchKnowledge(q, {
      layers: layersList,
      doc,
      domain: domain || undefined,
      limit,
      includeProjectDocs,
      recordTelemetry,
      caller: 'api_search',
      kbDir: KB_ROOT
    });
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/catalog') {
    sendJson(res, 200, { ok: true, ...knowledgeEngine.getCatalog({ kbDir: KB_ROOT }) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/reports') {
    const reports = listReports();
    sendJson(res, 200, { ok: true, reports });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/report') {
    const id = url.searchParams.get('id') || '';
    const target = resolveReport(id);
    const markdown = fs.readFileSync(target, 'utf8');
    const stat = fs.statSync(target);
    sendJson(res, 200, {
      ok: true,
      id: dataRel(target),
      markdown,
      mtime: stat.mtimeMs,
      size: stat.size
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/calibration') {
    sendJson(res, 200, {
      ok: true,
      groups: listCalibration(),
      images: listImages()
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/image') {
    const target = normalizePathInput(url.searchParams.get('path'), [
      dataPath('diagnosis', 'images'),
      dataPath('calibration', 'captures')
    ]);
    if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      sendError(res, 404, '图片不存在');
      return true;
    }
    const ext = path.extname(target).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
      sendError(res, 400, '不是图片文件');
      return true;
    }
    const data = fs.readFileSync(target);
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(data);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/artifact') {
    const target = normalizePathInput(url.searchParams.get('path'), [
      dataPath('calibration'),
      dataPath('diagnosis')
    ]);
    if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      sendError(res, 404, '文件不存在');
      return true;
    }
    const stat = fs.statSync(target);
    if (stat.size > 512 * 1024) {
      sendError(res, 413, '文件过大，请在本地查看');
      return true;
    }
    const text = fs.readFileSync(target, 'utf8');
    sendJson(res, 200, { ok: true, path: dataRel(target), text, size: stat.size, mtime: stat.mtimeMs });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/session') {
    const session = getSession(url.searchParams.get('id'));
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sessions') {
    const body = await readJson(req);
    const session = createSession(body.title);
    sendJson(res, 201, { ok: true, session: publicSession(session) });
    return true;
  }

  // 仅用于客户端校验内存会话是否仍有效（服务端重启/空闲过期后返回 404）。
  if (req.method === 'GET' && pathname.startsWith('/api/sessions/')) {
    const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
    const session = getSession(id);
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/connect') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    // 只有严格 append === true 才是多机追加模式；单机器人客户端不传该字段，保持替换语义。
    const append = body.append === true;
    if (reservedRunForHosts(session.robots.map((r) => r && r.host))) {
      throw Object.assign(new Error('有机器人对比任务正在运行，不能切换连接地址'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (motionBusy || activeRunForSession(session)) {
      throw Object.assign(new Error('有机器人任务或运动测试正在运行，不能切换连接地址'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (session.connecting) {
      throw Object.assign(new Error('正在验证 SSH 连接，请稍候'), {
        statusCode: 409,
        code: 'CONNECT_IN_PROGRESS'
      });
    }
    const robot = validateRobot(body);
    if (append && !session.robots.some((r) => r && r.host === robot.host) &&
        session.robots.length >= MAX_SESSION_ROBOTS) {
      robot._password = null;
      throw Object.assign(new Error('当前会话最多连接 8 台机器人'), {
        statusCode: 400,
        code: 'TOO_MANY_ROBOTS'
      });
    }
    if (activeRunsByKey.has(`host:${robot.host}`)) {
      robot._password = null;
      throw Object.assign(new Error('目标机器人正在执行任务，请等待结束后再连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    session.connecting = true;
    let committed = false;
    try {
      if (CONNECT_CHECK) {
        if (body.installKey === true && robot._password) {
          const bootCtx = {
            fs,
            log: () => {},
            remote: { host: robot.host, user: robot.user, port: robot.port, proxy: robot.proxy }
          };
          await sshRun.bootstrapKey(bootCtx, { password: robot._password, resetHostKey: body.resetHostKey === true });
          // 公钥安装并验证成功后，立刻丢弃内存中的临时密码
          robot._password = null;
        }
        const checked = await verifyRobotConnectionWithDefaults(robot);
        robot.sshOk = true;
        robot.sshCheckedAt = checked.checkedAt;
        robot.sshLatencyMs = checked.sshLatencyMs;
      } else {
        // 仅供集成测试/离线演示：地址登记但未验证，界面会显示“SSH 待验证”。
        robot.sshOk = null;
        robot.sshCheckedAt = null;
        robot.sshLatencyMs = null;
      }
      if (motionBusy || activeRunForSession(session) || activeRunsByKey.has(`host:${robot.host}`)) {
        throw Object.assign(new Error('连接验证期间有机器人任务启动，请稍后重试'), {
          statusCode: 409,
          code: 'RUN_IN_PROGRESS'
        });
      }
      if (!robot.id) {
        const known = fleetRegistry.findByHost(DATA_ROOT, robot.host);
        if (known) robot.id = known.id;
      }
      if (append) {
        const existingIdx = session.robots.findIndex((r) => r && r.host === robot.host);
        if (existingIdx >= 0) {
          const old = session.robots[existingIdx];
          robot.alias = old.alias || 'robot-1';
          robot.id = robot.id || old.id || null;
          old._password = null;
          session.robots[existingIdx] = robot;
          // 只清理该 host 的修复计划与代码计划，不影响其它机器人。
          session.lastPlans.delete(robot.host);
          clearRemoteCodePlans(session, robot.host);
        } else {
          robot.alias = assignRobotAlias(session, robot);
          session.robots.push(robot);
        }
      } else {
        for (const old of session.robots) {
          if (old) old._password = null;
        }
        if (session.robot && !session.robots.includes(session.robot)) session.robot._password = null;
        robot.alias = 'robot-1';
        session.robots = [robot];
        session.lastPlans.clear();
        clearRemoteCodePlans(session);
      }
      session.connectSeq = (session.connectSeq || 0) + 1;
      robot.connectSeq = session.connectSeq;
      committed = true;
      syncSessionRobots(session);
      // 任何连接变更都保守作废进行中的运动计划（旧行为）。
      for (const id of session.motionPlans.keys()) {
        session.invalidMotionPlans.add(id);
        if (session.invalidMotionPlans.size > 100) {
          session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
        }
      }
      session.motionPlans.clear();
      if (!append) {
        session.faultDrafts.clear();
        session.activeFaultConfirmation = null;
      } else {
        // 追加/替换某台机器人时，只清理该机器人对应的故障草稿与活动确认。
        for (const [draftId, draft] of session.faultDrafts) {
          if (draft && draft.host === robot.host) session.faultDrafts.delete(draftId);
        }
        const conf = session.activeFaultConfirmation;
        if (conf && conf.host === robot.host) session.activeFaultConfirmation = null;
      }
      sendJson(res, 200, { ok: true, session: publicSession(session) });
    } finally {
      if (!committed) robot._password = null;
      session.connecting = false;
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/disconnect') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    const selector = (typeof body.host === 'string' && body.host.trim())
      || (typeof body.alias === 'string' && body.alias.trim())
      || '';
    const reservedHosts = selector
      ? session.robots.filter((r) => r && (r.host === String(selector).trim() || r.alias === String(selector).trim())).map((r) => r.host)
      : session.robots.map((r) => r && r.host);
    if (reservedRunForHosts(reservedHosts)) {
      throw Object.assign(new Error('有机器人对比任务正在运行，请等待结束后再断开连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    if (motionBusy || activeRunForSession(session)) {
      throw Object.assign(new Error('有机器人任务或运动测试正在运行，请先取消或等待结束后再断开连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    session.connectSeq = (session.connectSeq || 0) + 1;
    if (selector) {
      const key = String(selector).trim();
      const idx = session.robots.findIndex((r) => r && (r.host === key || r.alias === key));
      if (idx < 0) {
        throw Object.assign(new Error('未找到要断开的机器人：' + key), {
          statusCode: 404,
          code: 'ROBOT_NOT_FOUND'
        });
      }
      const removed = session.robots[idx];
      removed._password = null;
      session.robots.splice(idx, 1);
      session.lastPlans.delete(removed.host);
      clearRemoteCodePlans(session, removed.host);
      syncSessionRobots(session);
    } else {
      clearSessionSecrets(session);
      session.robots = [];
      session.lastPlans.clear();
      session.lastPlan = null;
      clearRemoteCodePlans(session);
      syncSessionRobots(session);
    }
    for (const id of session.motionPlans.keys()) {
      session.invalidMotionPlans.add(id);
      if (session.invalidMotionPlans.size > 100) {
        session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
      }
    }
    session.motionPlans.clear();
    if (selector) {
      const remainingHosts = new Set(session.robots.map((r) => r && r.host).filter(Boolean));
      for (const [draftId, draft] of session.faultDrafts) {
        if (!draft || !draft.host || !remainingHosts.has(draft.host)) session.faultDrafts.delete(draftId);
      }
      const conf = session.activeFaultConfirmation;
      if (conf && !remainingHosts.has(conf.host)) session.activeFaultConfirmation = null;
    } else {
      session.faultDrafts.clear();
      session.activeFaultConfirmation = null;
    }
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/runs') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    const target = body.robot ? resolveSessionRobot(session, body.robot) : (session.robot || null);
    const config = buildRunConfig(session, body, target);
    const run = startRun(session, config, target);
    // 一次确认只消费一次计划；之后必须重新运行只读计划（只消费目标机器人的计划）。
    if (body.approval && body.approval.confirmRepair === true && target) {
      session.lastPlans.delete(target.host);
      syncSessionRobots(session);
    }
    sendJson(res, 202, {
      ok: true,
      runId: run.id,
      label: run.label,
      demo: run.demo,
      robot: target ? { alias: target.alias || null, host: target.host } : null
    });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/runs/') && pathname.endsWith('/events')) {
    const id = pathname.split('/')[3];
    const run = runs.get(id);
    if (!run || run.reserved) {
      sendError(res, 404, '运行不存在或已过期');
      return true;
    }
    if (run.isFleetLock || run.fleetCompare) {
      sendError(res, 409, '该任务属于多机批量/对比占用记录，请通过对应批量接口查询进度', { code: 'NOT_STREAMABLE' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 2000\n\n');
    for (const event of (run.events || [])) {
      res.write(`id: ${event.__sse}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    if (run.status !== 'running') {
      res.end();
      return true;
    }
    if (!run.clients) run.clients = new Set();
    run.clients.add(res);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (_) { /* ignore */ }
    }, 15000);
    heartbeat.unref?.();
    req.on('close', () => {
      clearInterval(heartbeat);
      run.clients.delete(res);
    });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/runs/') && !pathname.endsWith('/events')) {
    const id = pathname.split('/')[3];
    const run = runs.get(id);
    if (!run || run.reserved) {
      sendError(res, 404, '运行不存在或已过期');
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      id: run.id,
      status: run.status,
      label: run.label,
      demo: run.demo,
      result: run.result,
      error: run.error,
      events: run.events,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt
    });
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/runs/') && pathname.endsWith('/cancel')) {
    const id = pathname.split('/')[3];
    const run = runs.get(id);
    if (run && run.reserved) {
      sendError(res, 409, '该运行是内部只读占位任务，不能手动取消');
      return true;
    }
    if (!run) {
      sendError(res, 404, '运行不存在');
      return true;
    }
    if (run.status !== 'running') {
      sendError(res, 409, '运行已经结束');
      return true;
    }
    if (run.isFleetLock || run.fleetCompare) {
      sendError(res, 409, '多机批量/对比占用锁不支持通过单机取消接口中断，请等待当前批次结束', { code: 'NOT_CANCELABLE' });
      return true;
    }
    run.error = '用户取消了运行。注意：机器人端已排队的指令可能仍继续执行，请现场确认。';
    pushEvent(run, { type: 'log', level: 'error', text: run.error });
    try { run.child && run.child.kill(); } catch (_) { /* ignore */ }
    finishRun(run, false, { error: run.error });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/uploads') {
    const body = await readJson(req, MAX_UPLOAD + 1024);
    const mime = String(body.mime || '');
    const match = mime.match(/^image\/(png|jpeg|jpg|webp)$/i);
    if (!match) {
      sendError(res, 400, '只支持 PNG / JPEG / WebP 图片');
      return true;
    }
    const raw = String(body.data || '').replace(/^data:image\/[^;]+;base64,/, '').replace(/\s+/g, '');
    if (!raw || raw.length > MAX_UPLOAD * 1.4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
      sendError(res, 400, '图片 Base64 数据不合法或过大');
      return true;
    }
    const buffer = Buffer.from(raw, 'base64');
    if (!buffer.length || buffer.length > MAX_UPLOAD) {
      sendError(res, 413, '图片为空或过大');
      return true;
    }
    const declaredExt = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const detectedExt = detectCompleteImageFormat(buffer);
    if (!detectedExt || detectedExt !== declaredExt) {
      sendError(res, 400, '文件内容不是完整有效的 PNG / JPEG / WebP 图片，或与声明的 MIME 类型不符');
      return true;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const nonce = crypto.randomBytes(3).toString('hex');
    const base = String(body.name || 'image').replace(/\.[^.]+$/, '').replace(/[^\w一-龥-]+/g, '-').slice(0, 40) || 'image';
    const dir = dataPath('diagnosis', 'images');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `ui-${stamp}-${nonce}-${base}.${detectedExt}`);
    fs.writeFileSync(file, buffer, { flag: 'wx' });
    sendJson(res, 200, {
      ok: true,
      path: dataRel(file),
      name: path.basename(file),
      bytes: buffer.length
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/observations') {
    const body = await readJson(req);
    const observations = body.observations;
    if (!observations || typeof observations !== 'object' || Array.isArray(observations)) {
      sendError(res, 400, 'observations 必须是 JSON 对象');
      return true;
    }
    const dir = dataPath('diagnosis');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const nonce = crypto.randomBytes(3).toString('hex');
    const file = path.join(dir, `vision-observations.ui-${stamp}-${nonce}.json`);
    fs.writeFileSync(file, JSON.stringify(observations, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    sendJson(res, 200, { ok: true, path: dataRel(file) });
    return true;
  }

  /* ------------------ 学生实验代码诊断与受控修复 API ------------------ */

  if (req.method === 'POST' && pathname === '/api/code/inspect') {
    const body = await readJson(req);
    const session = body.sessionId ? getSession(body.sessionId) : null;
    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const doInspect = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runInspect(ctx, {
        targetPath: body.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        pythonBin: body.pythonBin,
        logPath: body.logPath,
        errorText: body.errorText,
        writeReport: false
      });
      return { out, logs: ctx._logs };
    };
    const { out, logs } = mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码检查', doInspect, { robot })
      : await doInspect();
    sendJson(res, 200, {
      ok: true,
      inspection: out.inspection,
      logs
    });
    return true;
  }

  if (req.method === 'POST' && ['/api/code/diagnose', '/api/code/generate-fix'].includes(pathname)) {
    const body = await readJson(req, 512 * 1024);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);

    const creds = modelService.getRuntimeCredentials();
    if (!creds.apiKey) {
      sendError(res, 428, '模型未配置：请先通过 /api/model/config 填写 DeepSeek API Key', { code: 'MODEL_NOT_CONFIGURED' });
      return true;
    }

    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const doDiagOrFix = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const lastSelfcheck = latestRunForModel(session.id, mode === 'remote' ? startHost : null);

      const input = {
        targetPath: body.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        symptom: body.symptom || '',
        errorText: body.errorText || '',
        logPath: body.logPath || '',
        pythonBin: body.pythonBin,
        lastSelfcheck,
        llm: {
          apiKey: creds.apiKey,
          baseUrl: creds.baseUrl,
          model: creds.model,
          protocol: body.protocol,
          sessionId: session.id
        },
        maxRounds: body.maxRounds,
        writeReport: false
      };
      if (pathname === '/api/code/diagnose') {
        const { agent } = await codeRepairWorkflow.runDiagnose(ctx, input);
        if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
          throw Object.assign(new Error('机器人连接已变更，旧诊断结果已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
        }
        rememberCodeDiagnosis(session, agent, body.targetPath, robot);
        return { kind: 'diagnose', payload: { ok: true, agent, logs: ctx._logs } };
      }

      // 只认同一会话、同一机器人和同一版本的诊断，客户端不能改写故障分类。
      const saved = session.lastCodeDiagnosis;
      if (!saved || saved.mode !== mode || ![saved.requestedPath, saved.targetPath].includes(body.targetPath) ||
          saved.host !== (mode === 'remote' ? startHost : null)) {
        throw Object.assign(new Error('请先对当前文件执行诊断'), { statusCode: 428, code: 'DIAGNOSIS_REQUIRED' });
      }
      const { inspection } = await codeRepairWorkflow.runInspect(ctx, input);
      if (inspection.baseHash !== saved.baseHash || inspection.targetPath !== saved.targetPath) {
        throw Object.assign(new Error('文件已变化，请重新诊断'), { statusCode: 409, code: 'HASH_MISMATCH' });
      }
      const { fixer } = await codeRepairWorkflow.runGenerateFix(ctx, {
        ...input, targetPath: saved.targetPath, diagnosis: saved.diagnosis, inspection
      });
      if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
        throw Object.assign(new Error('机器人连接已变更，旧补丁计划已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      }
      let planId = null;
      let expiresAt = null;
      const proposed = fixer.proposedPatch;
      if (proposed && proposed.preview && proposed.preview.canApply) {
        planId = crypto.randomUUID();
        const createdAt = Date.now();
        expiresAt = createdAt + PLAN_TTL_MS;
        session.codePlans.set(planId, {
          id: planId,
          createdAt,
          expiresAt,
          mode,
          host: startHost,
          connectSeq: startSeq,
          targetPath: proposed.targetPath,
          baseHash: proposed.preview.baseHash,
          proposedHash: proposed.preview.proposedHash,
          edits: proposed.edits,
          newContent: undefined,
          reason: proposed.reason || 'DeepSeek Agent 自动诊断修复',
          pythonBin: body.pythonBin || null,
          canApply: true
        });
      }
      return { kind: 'fix', payload: { ok: true, planId, expiresAt, fixer, logs: ctx._logs } };
    };
    const resObj = mode === 'remote'
      ? await withRemoteDeviceLock(session, pathname === '/api/code/diagnose' ? '远端代码诊断' : '远端补丁生成', doDiagOrFix, { robot })
      : await doDiagOrFix();
    sendJson(res, 200, resObj.payload);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/code/preview') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);
    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const doPreview = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runPreview(ctx, {
        targetPath: body.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        expectedBaseHash: body.expectedBaseHash,
        edits: body.edits,
        newContent: body.newContent,
        reason: body.reason,
        pythonBin: body.pythonBin,
        logPath: body.logPath,
        errorText: body.errorText
      });
      if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
        throw Object.assign(new Error('预览期间机器人连接已变更，旧预览结果已作废，请重新预览'), {
          statusCode: 409,
          code: 'ROBOT_CHANGED'
        });
      }
      return { out, logs: ctx._logs };
    };
    const { out, logs } = mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码补丁预览', doPreview, { robot })
      : await doPreview();

    const planId = crypto.randomUUID();
    const createdAt = Date.now();
    session.codePlans.set(planId, {
      id: planId,
      createdAt,
      expiresAt: createdAt + PLAN_TTL_MS,
      mode,
      host: startHost,
      connectSeq: startSeq,
      targetPath: out.preview.targetPath,
      baseHash: out.preview.baseHash,
      proposedHash: out.preview.proposedHash,
      edits: body.edits,
      newContent: body.newContent,
      reason: String(body.reason || '').trim(),
      pythonBin: body.pythonBin || null,
      canApply: out.preview.canApply
    });

    sendJson(res, 200, {
      ok: true,
      planId,
      expiresAt: createdAt + PLAN_TTL_MS,
      preview: out.preview,
      logs
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/code/apply') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);

    if (body.confirm !== true) {
      sendError(res, 428, '写入补丁必须显式确认（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const planId = String(body.planId || '').trim();
    const plan = planId ? session.codePlans.get(planId) : null;
    if (!plan) {
      if (planId && session.robotChangedCodePlans && session.robotChangedCodePlans.has(planId)) {
        sendError(res, 409, '机器人连接已变更，旧补丁计划已作废，请重新检查与预览', { code: 'ROBOT_CHANGED' });
        return true;
      }
      if (planId && session.expiredCodePlans && session.expiredCodePlans.has(planId)) {
        sendError(res, 428, '补丁预览计划已过期，请重新预览 Diff 后再应用', { code: 'PLAN_EXPIRED' });
        return true;
      }
      sendError(res, 428, '必须先调用 /api/code/preview 或 /api/code/generate-fix 生成有效补丁预览计划后再应用', { code: 'PLAN_REQUIRED' });
      return true;
    }
    if (Date.now() > plan.expiresAt) {
      session.codePlans.delete(planId);
      sendError(res, 428, '补丁预览计划已过期，请重新预览 Diff 后再应用', { code: 'PLAN_EXPIRED' });
      return true;
    }
    const robot = plan.mode === 'remote'
      ? ((session.robots || []).find((r) => r && r.host === plan.host) || null)
      : null;
    if (plan.mode === 'remote' && (!robot || (plan.connectSeq != null && robot.connectSeq != null && plan.connectSeq !== robot.connectSeq))) {
      session.codePlans.delete(planId);
      sendError(res, 409, '机器人连接已变更，旧补丁计划已作废，请重新检查与预览', { code: 'ROBOT_CHANGED' });
      return true;
    }
    if (body.expectedBaseHash && body.expectedBaseHash !== plan.baseHash) {
      sendError(res, 409, 'expectedBaseHash 与预览计划记录的哈希不一致', { code: 'HASH_MISMATCH' });
      return true;
    }

    // 计划一次性消费，避免重复提交
    session.codePlans.delete(planId);
    const applyHost = plan.mode === 'remote' ? plan.host : null;
    const applyConnectSeq = robot ? robot.connectSeq : null;
    const doApply = async () => {
      const ctx = makeCodeCtx(session, plan.mode, { skipLockCheck: plan.mode === 'remote', robot });
      const recheck = body.recheckAfterApply === true && modelService.hasKey();
      const out = await codeRepairWorkflow.runApply(ctx, {
        recheckWithDiagnose: recheck,
        llm: recheck ? modelService.getRuntimeCredentials() : undefined,
        lastSelfcheck: recheck ? latestRunForModel(session.id, applyHost) : undefined,
        targetPath: plan.targetPath,
        mode: plan.mode,
        allowedRoots: serverAllowedCodeRoots(plan.mode, session, robot),
        expectedBaseHash: plan.baseHash,
        edits: plan.edits,
        newContent: plan.newContent,
        reason: plan.reason,
        pythonBin: plan.pythonBin,
        confirm: true,
        autoRollbackOnVerifyFail: body.autoRollbackOnVerifyFail === true,
        reportDir: codeReportDir()
      });
      return { out, logs: ctx._logs };
    };
    const { out, logs } = plan.mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码补丁写入', doApply, { robot })
      : await doApply();

    if (out.postFixDiagnosis) rememberCodeDiagnosis(session, out.postFixDiagnosis, plan.targetPath, robot);
    const backupRecord = {
      id: crypto.randomUUID(),
      appliedAt: out.apply.appliedAt,
      mode: plan.mode,
      host: plan.mode === 'remote' ? (plan.host || null) : null,
      robotAlias: robot ? (robot.alias || null) : null,
      connectSeq: plan.mode === 'remote' ? applyConnectSeq : null,
      targetPath: out.apply.targetPath,
      baseHash: out.apply.baseHash,
      newHash: out.apply.newHash,
      backupPath: out.apply.backupPath,
      reason: out.apply.reason,
      verificationStatus: out.apply.verificationStatus,
      rolledBackAt: out.apply.autoRolledBack ? out.apply.appliedAt : null
    };
    session.codeBackups.unshift(backupRecord);
    if (session.codeBackups.length > 50) session.codeBackups.length = 50;

    sendJson(res, 200, {
      ok: true,
      apply: out.apply,
      postFixDiagnosis: out.postFixDiagnosis,
      recheckError: out.recheckError,
      reportPath: out.reportPath ? dataRel(out.reportPath) : null,
      backup: backupRecord,
      logs
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/robot/exec') {
    // 高危 SSH 命令的人工确认入口：只有用户在确认弹窗里勾选并点击后才 confirm=true。
    const body = await readJson(req, 256 * 1024);
    const session = getSession(body.sessionId);
    if (body.confirm !== true) {
      sendError(res, 428, '执行高危命令必须由用户在确认弹窗中明确批准（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const command = String(body.command || '').trim();
    if (!command) {
      sendError(res, 400, '缺少 command', { code: 'INVALID_COMMAND' });
      return true;
    }
    const robot = body.robot ? resolveSessionRobot(session, body.robot) : session.robot;
    if (!robot) {
      sendError(res, 409, '当前会话尚未连接机器人', { code: 'ROBOT_NOT_CONNECTED' });
      return true;
    }
    try {
      const { out, logs } = await withRemoteDeviceLock(session, '人工批准 SSH 命令', async () => {
        const ctx = makeCodeCtx(session, 'remote', { skipLockCheck: true, robot });
        const execOut = await robotRead.run(ctx, {
          command,
          timeoutMs: body.timeoutMs,
          approved: true
        });
        return { out: execOut, logs: ctx._logs };
      }, { robot });
      if (out && out.blocked) {
        sendError(res, 403, (out.reasons && out.reasons[0]) || 'ATTENTION 规则禁止该操作', {
          code: out.code || 'ATTENTION_FORBIDDEN',
          reasons: out.reasons || []
        });
        return true;
      }
      sendJson(res, 200, { ok: true, exec: out, logs });
    } catch (error) {
      sendError(res, error.statusCode || 502, error.message || '命令执行失败', { code: error.code || 'SSH_EXEC_FAILED' });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/code/rollback') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (body.confirm !== true) {
      sendError(res, 428, '执行回滚必须显式确认（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const targetRobotHost = mode === 'remote' && robot ? robot.host : null;
    const reqTargetPath = body.targetPath ? String(body.targetPath).trim() : '';
    const reqBackupPath = body.backupPath ? String(body.backupPath).trim() : '';
    let targetPath = reqTargetPath;
    let backupPath = reqBackupPath;
    let matchedBackup = null;
    if (body.backupId) {
      matchedBackup = session.codeBackups.find((b) => b.id === String(body.backupId).trim()) || null;
      if (!matchedBackup) {
        sendError(res, 404, '未找到对应的备份记录', { code: 'BACKUP_NOT_FOUND' });
        return true;
      }
      if ((reqTargetPath && reqTargetPath !== matchedBackup.targetPath) ||
          (reqBackupPath && reqBackupPath !== matchedBackup.backupPath)) {
        sendError(res, 409, '回滚路径与指定备份记录不匹配，禁止覆盖路径', { code: 'BACKUP_MISMATCH' });
        return true;
      }
      targetPath = matchedBackup.targetPath;
      backupPath = matchedBackup.backupPath;
    } else if (reqBackupPath) {
      matchedBackup = session.codeBackups.find((b) =>
        b.mode === mode &&
        b.backupPath === reqBackupPath &&
        (!reqTargetPath || b.targetPath === reqTargetPath) &&
        (mode !== 'remote' || (b.host && targetRobotHost && b.host === targetRobotHost))
      ) || session.codeBackups.find((b) => b.backupPath === reqBackupPath && (!reqTargetPath || b.targetPath === reqTargetPath)) || null;
    }
    if (mode === 'remote') {
      if (!matchedBackup || matchedBackup.mode !== 'remote' || !matchedBackup.host) {
        sendError(res, 404, '未找到归属当前机器人的有效远端备份记录，拒绝回滚', { code: 'BACKUP_NOT_FOUND' });
        return true;
      }
      if (!robot || matchedBackup.host !== robot.host) {
        sendError(res, 409, '该备份记录属于另一台机器人，禁止在当前连接设备上回滚', { code: 'ROBOT_CHANGED' });
        return true;
      }
      targetPath = matchedBackup.targetPath;
      backupPath = matchedBackup.backupPath;
    }
    const doRollback = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runRollback(ctx, {
        targetPath,
        backupPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        pythonBin: body.pythonBin,
        confirm: true,
        reportDir: codeReportDir()
      });
      return { out, logs: ctx._logs };
    };
    const { out, logs } = mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码回滚', doRollback, { robot })
      : await doRollback();

    const hit = matchedBackup || session.codeBackups.find((b) =>
      b.backupPath === out.rollback.backupPath &&
      b.targetPath === out.rollback.targetPath &&
      (mode !== 'remote' || (b.host && b.host === targetRobotHost))
    );
    if (hit) hit.rolledBackAt = out.rollback.rolledBackAt;

    sendJson(res, 200, {
      ok: true,
      rollback: out.rollback,
      reportPath: out.reportPath ? dataRel(out.reportPath) : null,
      logs
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/code/backups') {
    const session = getSession(url.searchParams.get('sessionId'));
    const targetPath = url.searchParams.get('targetPath') || '';
    const robotSelector = url.searchParams.get('robot') || '';
    const curHost = session.robot ? session.robot.host : null;
    const filterHost = robotSelector ? resolveSessionRobot(session, robotSelector).host : curHost;
    let items = session.codeBackups.filter((b) => {
      if (b.mode === 'remote') return Boolean(filterHost && b.host && b.host === filterHost);
      return true;
    });
    if (targetPath) items = items.filter((b) => b.targetPath === targetPath);
    sendJson(res, 200, { ok: true, backups: items });
    return true;
  }

  sendError(res, 404, 'API 不存在');
  return true;
}

/* ---------------------------- static files ----------------------------- */

function serveStatic(req, res, pathname) {
  let decoded = decodeURIComponent(pathname);
  if (decoded === '/' || decoded === '') decoded = '/index.html';
  const target = path.resolve(PUBLIC_DIR, '.' + decoded);
  if (!within(PUBLIC_DIR, target)) {
    sendError(res, 403, '禁止访问');
    return;
  }
  let file = target;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    file = path.join(file, 'index.html');
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    // SPA 兜底（hash 路由不会用到，保留给直接访问）
    file = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(file).toLowerCase();
  const data = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join('; ')
  });
  res.end(data);
}

/* -------------------------------- server ------------------------------- */

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / node / 同源导航
  try {
    return new URL(origin).host === String(req.headers.host || '');
  } catch (_) {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && !originAllowed(req)) {
        sendError(res, 403, '跨站请求被拒绝');
        return;
      }
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (error) {
    // model.js 的 httpError 使用 status，历史服务端代码使用 statusCode；两者都要尊重。
    const status = Number(error.statusCode || error.status) || 500;
    if (status >= 500 && !error.expected) {
      console.error('[client]', error.stack || error.message);
    }
    if (!res.headersSent) {
      sendError(res, status, error.message, error.code ? { code: error.code, ...error.extra } : {});
    } else {
      try { res.end(); } catch (_) { /* ignore */ }
    }
  }
});

let serverStarted = false;
let startPromise = null;

function logStartup(actualPort, host) {
  const info = loadRulesInfo();
  const model = modelService.status();
  const shownHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  console.log('');
  console.log('  RobanLab Console');
  console.log(`  http://${shownHost}:${actualPort}`);
  console.log(`  repo: ${REPO}`);
  console.log(`  safety: ${info.ok ? 'ATTENTION 已加载 ' + String(info.sha256 || '').slice(0, 12) : 'ATTENTION 不可读取，执行将被阻止'}`);
  console.log(`  model: ${model.configured ? `${model.provider} · ${model.model} (${model.source})` : '未配置（客户端可输入 API Key）'}`);
  if (host === '0.0.0.0') {
    console.log('  警告：正在监听所有网卡。客户端没有登录鉴权，只应在可信局域网使用。');
  }
  console.log('  提示：机器人 IP 只保存在本次进程内存，不会写入磁盘或知识库。');
  console.log('');
}

function serverInfo() {
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : PORT;
  const host = BIND;
  return {
    server,
    host,
    port: actualPort,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    close: stopServer
  };
}

function startServer({ port = PORT, host = BIND, quiet = false } = {}) {
  if (serverStarted) return Promise.resolve(serverInfo());
  if (startPromise) return startPromise;
  startPromise = new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      startPromise = null;
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      serverStarted = true;
      listenStartedAt = Date.now();
      const address = server.address();
      const actualPort = address && typeof address === 'object' ? address.port : port;
      if (!quiet) logStartup(actualPort, host);
      resolve({
        server,
        host,
        port: actualPort,
        url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
        close: stopServer
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
  return startPromise;
}

function stopServer() {
  return new Promise((resolve) => {
    try {
      for (const run of runs.values()) {
        if (run.child && !run.child.killed) {
          try { run.child.kill(); } catch (_) { /* ignore */ }
        }
      }
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    } catch (_) { /* ignore */ }
    if (!server.listening) {
      serverStarted = false;
      startPromise = null;
      resolve();
      return;
    }
    server.close(() => {
      serverStarted = false;
      startPromise = null;
      resolve();
    });
    setTimeout(resolve, 1200).unref?.();
  });
}

function runtimeStatus() {
  const run = anyActiveRun();
  const activeList = listActiveRuns();
  return {
    activeRun: run
      ? { id: run.id, label: run.label, status: run.status, startedAt: run.startedAt }
      : null,
    activeRuns: activeList,
    activeMotion: activeMotion ? { ...activeMotion } : null,
    busy: Boolean(activeList.length || activeMotion)
  };
}

module.exports = { startServer, stopServer, runtimeStatus, server };

if (require.main === module) {
  startServer().catch((error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[fatal] 端口 ${PORT} 已被占用。可用 CLIENT_PORT=8791 node client/server.js 指定其他端口。`);
    } else {
      console.error('[fatal]', error.message);
    }
    process.exit(1);
  });
}
