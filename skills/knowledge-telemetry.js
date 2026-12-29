'use strict';
/**
 * knowledge-telemetry —— 领域知识库调用埋点与热力图聚合底座（零 npm 依赖）。
 *
 * 职责：
 *   1) 在 K1（设备档案/官方基线/ROS 话题清单）、K2（课程实验档案）、
 *      K3（官方手册与源码摘要）、K4（历史经验案例库）的真实消费点记录轻量调用事件；
 *   2) 写入前强制按 ATTENTION 规则 1 脱敏（去除任何 IPv4、API Key、密码片段）；
 *   3) 遵守 ROBAN_KB_DIR / ROBAN_DATA_DIR，确保打包桌面端写入用户数据目录而非只读安装目录；
 *   4) 聚合输出面向前端（Windows 原生客户端 / Web）的二维调用热力图矩阵与引用溯源明细。
 */

const fs = require('fs');
const path = require('path');
const safety = require('./safety.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const USAGE_FILENAME = 'knowledge-usage.jsonl';
const MAX_READ_EVENTS = 5000;
const MAX_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_QUERY_CHARS = 180;
const MAX_TITLE_CHARS = 160;
const MAX_SECTION_CHARS = 120;

const LAYERS = [
  { id: 'K1', label: 'K1 设备档案与基线', shortLabel: 'K1 设备基线', description: '机型档案、官方规格基线、BodyHub 接口与 ROS 话题清单' },
  { id: 'K2', label: 'K2 课程实验档案', shortLabel: 'K2 实验档案', description: '课程实验必需节点、检查项、常见坑与关联流程' },
  { id: 'K3', label: 'K3 官方手册与源码摘要', shortLabel: 'K3 手册/源码', description: '官方 PDF 手册正文与备份核心源码/接口摘要' },
  { id: 'K4', label: 'K4 历史故障案例库', shortLabel: 'K4 经验案例', description: '故障签名、白名单修复剧本、冷却与人工建议' }
];

const LAYER_MAP = new Map(LAYERS.map((l) => [l.id, l]));

const DOMAINS = [
  { id: 'camera', label: '视觉与相机', keywords: ['camera', 'chin_camera', 'realsense', 'd435', 'usb_cam', '8086:0b07', '相机', '摄像头', '下巴', '黑屏', '画面', '颜色识别', '红球', '人脸', '手势', '视觉', 'opencv', 'hsv', 'image_raw', 'label'] },
  { id: 'servo_joint', label: '舵机与关节', keywords: ['servo', 'joint', 'dynamixel', 'dxl', 'scan', 'torque', 'temperature', '舵机', '关节', '手臂', '左臂', '右臂', '双爪', '头部', '腿部', '温度', '总线', '卡死', '力矩', '卸力', '不动', '运动', '动作编排', 'dance'] },
  { id: 'bodyhub_ros', label: 'BodyHub 与 ROS', keywords: ['bodyhub', 'ros_master', 'roscore', 'rosnode', 'rostopic', 'rosservice', 'statejump', 'masterid', 'preready', 'directoperate', 'jointcontrol', 'motoposition', 'headposition', 'gaitcommand', '状态机', '控制权', '节点', '话题', '服务', 'ros'] },
  { id: 'sensor_imu', label: '传感器与音频', keywords: ['imu', 'jy901', 'sensorhub', 'fsr', 'foot', 'mic', 'audio', 'wakeup', 'aiui', 'bothlent', '陀螺仪', '压感', '脚底', '麦克风', '语音', '唤醒', '音频', '喇叭', '传感器'] },
  { id: 'power_battery', label: '电源与电池', keywords: ['battery', 'voltage', 'power', '急停', '红色按键', '电池', '电压', '供电', '断电', '充电', '电源'] },
  { id: 'boot_system', label: '开机镜像与系统', keywords: ['boot', 'lightdm', 'autologin', 'start.sh', 'disk', 'ssd', 'clonezilla', 'bios', 'ssh', 'git', 'cutover', 'model', '开机', '登录', '自启', '镜像', '刷新', '版本', '磁盘', '系统', '拆机', '自检', 'check'] },
  { id: 'calibration', label: '零位与标定', keywords: ['offset', 'zero', 'calibrat', 'dxlinitpose', '零点', '零位', '标定', '偏移'] },
  { id: 'code_experiment', label: '代码与课程实验', keywords: ['python', 'rospy', 'syntax', 'import', 'traceback', 'script', 'code', 'patch', 'diff', 'coppeliasim', 'sim', 'pen_writer', '代码', '脚本', '语法', '依赖', '拼写', '仿真', '实验', '编程'] },
  { id: 'general', label: '通用综合知识', keywords: [] }
];

const DOMAIN_MAP = new Map(DOMAINS.map((d) => [d.id, d]));

const COMPONENT_TO_DOMAIN = {
  'camera.chin': 'camera',
  'camera.realsense': 'camera',
  'camera.color': 'camera',
  'servo.bus': 'servo_joint',
  'servo.temperature': 'servo_joint',
  'servo.scan': 'servo_joint',
  'bodyhub': 'bodyhub_ros',
  'ros.master': 'bodyhub_ros',
  'ros.nodes': 'bodyhub_ros',
  'sensor.imu': 'sensor_imu',
  'sensor.sensorhub': 'sensor_imu',
  'sensor.fsr': 'sensor_imu',
  'audio.mic-array': 'sensor_imu',
  'power.battery': 'power_battery',
  'system.boot': 'boot_system',
  'system.code': 'boot_system',
  'system.disk': 'boot_system',
  'calibration.zero_point': 'calibration',
  'code.student': 'code_experiment'
};

const CHECK_TO_DOMAIN = {
  camera_chin: 'camera',
  chin_camera_node: 'camera',
  usb_cam_device: 'camera',
  chin_launch_path: 'camera',
  camera_color: 'camera',
  realsense_node: 'camera',
  realsense_usb: 'camera',
  servo_scan: 'servo_joint',
  servo_temperature: 'servo_joint',
  servo_bus_errors: 'servo_joint',
  joint_cache: 'servo_joint',
  ros_master: 'bodyhub_ros',
  expected_nodes: 'bodyhub_ros',
  bodyhub_state: 'bodyhub_ros',
  bodyhub_owner: 'bodyhub_ros',
  bodyhub_queues: 'bodyhub_ros',
  master_unreachable_logs: 'bodyhub_ros',
  mic_array: 'sensor_imu',
  imu: 'sensor_imu',
  sensorhub: 'sensor_imu',
  battery_voltage: 'power_battery',
  battery_topic: 'power_battery',
  boot_window: 'boot_system',
  boot_autologin: 'boot_system',
  boot_autostart: 'boot_system',
  robot_model: 'boot_system',
  ros_env: 'boot_system',
  code_freshness: 'boot_system',
  disk: 'boot_system',
  ssh: 'boot_system',
  zero_point_backup: 'calibration'
};

function scrubSecrets(text) {
  let out = String(text == null ? '' : text);
  // 优先脱敏完整 Bearer 凭据（支持中英文引号并在中文标点处停止），防止被后续 IPv4 替换拆出尾段或吞掉后续字段
  out = out.replace(/\b(Bearer\s+)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|“[^”\r\n]*”|‘[^’\r\n]*’|[^\s,，。;；:：、'"`{}“”‘’()（）【】]+)/gi, '$1[REDACTED_TOKEN]');
  out = safety.redactIps(out);
  // 捕获紧邻字母等非数字边界的 IPv4（如 x192.0.2.1x）
  out = out.replace(/(?<![0-9])(?:\d{1,3}\.){3}\d{1,3}(?![0-9])/g, '[REDACTED_IP]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]');
  // 英文凭据键（支持普通引号、转义引号、JSON 键值、无引号键值）
  out = out.replace(
    /((?:["'])?(?:password|passwd|api[_-]?key|token|secret)(?:["'])?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|“[^”\r\n]*”|‘[^’\r\n]*’|[^\s,，;；'"`{}]+)/gi,
    '$1[REDACTED]'
  );
  // 中文凭据字段（支持“密码：alpha:demo123”“密码是： demo123”“密码为 demo123”等写法，不截断值内冒号）
  out = out.replace(
    /((?:["'“‘])?(?:密码|口令|密钥|令牌)(?:["'”’])?\s*(?:(?:是|为)\s*[:：=]?|[:：=])\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|“[^”\r\n]*”|‘[^’\r\n]*’|[^\s,，。;；'"`{}“”‘’]+)/g,
    '$1[REDACTED]'
  );
  return out;
}

function resolveUsageFile(opts = {}) {
  if (opts.usageFile) return path.resolve(opts.usageFile);
  if (opts.kbDir) return path.join(path.resolve(opts.kbDir), USAGE_FILENAME);
  if (process.env.ROBAN_KB_DIR) return path.join(path.resolve(process.env.ROBAN_KB_DIR), USAGE_FILENAME);
  if (process.env.ROBAN_DATA_DIR) return path.join(path.resolve(process.env.ROBAN_DATA_DIR), 'kb', USAGE_FILENAME);
  return path.join(REPO_ROOT, 'kb', USAGE_FILENAME);
}

function normalizeLayer(raw) {
  const up = String(raw || '').trim().toUpperCase();
  return LAYER_MAP.has(up) ? up : 'K3';
}

function inferDomain(hint = {}) {
  if (typeof hint === 'string') {
    const direct = hint.trim().toLowerCase();
    if (DOMAIN_MAP.has(direct)) return direct;
    return inferDomain({ query: hint });
  }
  const explicit = String(hint.domain || '').trim().toLowerCase();
  if (DOMAIN_MAP.has(explicit) && explicit !== 'general') return explicit;

  const comp = String(hint.component || '').trim().toLowerCase();
  if (COMPONENT_TO_DOMAIN[comp]) return COMPONENT_TO_DOMAIN[comp];
  for (const [prefix, dom] of Object.entries(COMPONENT_TO_DOMAIN)) {
    if (comp && comp.startsWith(prefix.split('.')[0] + '.')) return dom;
  }

  const checkId = String(hint.checkId || '').trim().toLowerCase();
  if (CHECK_TO_DOMAIN[checkId]) return CHECK_TO_DOMAIN[checkId];

  const text = [
    hint.component,
    hint.checkId,
    hint.targetId,
    hint.targetTitle,
    hint.doc,
    hint.query,
    Array.isArray(hint.tags) ? hint.tags.join(' ') : ''
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!text) return explicit && DOMAIN_MAP.has(explicit) ? explicit : 'general';

  let bestDomain = explicit && DOMAIN_MAP.has(explicit) ? explicit : 'general';
  let bestScore = 0;
  for (const dom of DOMAINS) {
    if (dom.id === 'general') continue;
    let score = 0;
    for (const kw of dom.keywords) {
      if (text.includes(kw)) score += kw.length >= 4 ? 2 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestDomain = dom.id;
    }
  }
  return bestDomain;
}

function normalizeEvent(raw = {}) {
  const layer = normalizeLayer(raw.layer);
  const domain = inferDomain({
    domain: raw.domain,
    component: raw.component,
    checkId: raw.checkId,
    targetId: raw.targetId,
    targetTitle: raw.targetTitle,
    doc: raw.doc,
    query: raw.query,
    tags: raw.tags
  });
  const pageNum = raw.page != null && Number.isFinite(Number(raw.page)) ? Number(raw.page) : null;
  const scoreNum = raw.score != null && Number.isFinite(Number(raw.score)) ? Number(Number(raw.score).toFixed(3)) : null;

  const targetId = scrubSecrets(String(raw.targetId || 'unknown')).slice(0, 120);
  const requestId = raw.requestId ? scrubSecrets(String(raw.requestId)).slice(0, 80) : null;
  const isPlaceholder = Boolean(raw.isPlaceholder || /:miss$/i.test(targetId));

  return {
    ts: raw.ts || new Date().toISOString(),
    requestId,
    layer,
    sourceKind: String(raw.sourceKind || (layer === 'K4' ? 'kb_case' : layer === 'K2' ? 'experiment_profile' : layer === 'K1' ? 'robot_profile' : 'official_manual')).slice(0, 40),
    targetId,
    targetTitle: scrubSecrets(String(raw.targetTitle || raw.targetId || '未知条目')).slice(0, MAX_TITLE_CHARS),
    page: pageNum,
    section: raw.section ? scrubSecrets(String(raw.section)).slice(0, MAX_SECTION_CHARS) : null,
    domain,
    caller: scrubSecrets(String(raw.caller || 'unknown')).slice(0, 60),
    query: raw.query ? scrubSecrets(String(raw.query)).slice(0, MAX_QUERY_CHARS) : null,
    hit: raw.hit !== false && !isPlaceholder,
    isPlaceholder,
    score: scoreNum
  };
}

const DEFAULT_USAGE_FILE = path.join(REPO_ROOT, 'kb', USAGE_FILENAME);

function isDefaultRepoUsageInTestRunner(opts = {}) {
  const inTest = Boolean(process.env.NODE_TEST_CONTEXT) ||
    (Array.isArray(process.execArgv) && process.execArgv.some((a) => a === '--test' || a.startsWith('--test-'))) ||
    (Array.isArray(process.argv) && process.argv.some((a) => /\.test\.js$/i.test(String(a || ''))));
  if (!inTest || opts.force) return false;
  if (process.env.ROBAN_KB_DIR || process.env.ROBAN_DATA_DIR) return false;
  const resolved = resolveUsageFile(opts);
  return path.resolve(resolved) === path.resolve(DEFAULT_USAGE_FILE);
}

function recordUsage(event, opts = {}) {
  if ((process.env.ROBAN_KB_TELEMETRY_DISABLED === '1' && !opts.force) || isDefaultRepoUsageInTestRunner(opts)) {
    return { ok: true, skipped: true };
  }
  try {
    const file = resolveUsageFile(opts);
    const entry = normalizeEvent(event);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
    return { ok: true, file, entry };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function recordBatch(events = [], opts = {}) {
  if ((process.env.ROBAN_KB_TELEMETRY_DISABLED === '1' && !opts.force) || isDefaultRepoUsageInTestRunner(opts)) {
    return { ok: true, skipped: true, written: 0 };
  }
  if (!Array.isArray(events) || !events.length) return { ok: true, written: 0 };
  try {
    const file = resolveUsageFile(opts);
    const lines = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      lines.push(JSON.stringify(normalizeEvent(ev)));
    }
    if (!lines.length) return { ok: true, written: 0 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
    return { ok: true, file, written: lines.length };
  } catch (err) {
    return { ok: false, error: err.message, written: 0 };
  }
}

function readTailUtf8WithMeta(file, maxBytes = MAX_TAIL_BYTES) {
  const stat = fs.statSync(file);
  if (stat.size <= maxBytes) {
    return { text: fs.readFileSync(file, 'utf8'), fileBytes: stat.size, byteTruncated: false };
  }
  const fd = fs.openSync(file, 'r');
  try {
    const start = Math.max(0, stat.size - maxBytes);
    const len = stat.size - start;
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const nl = text.indexOf('\n');
    return { text: nl === -1 ? '' : text.slice(nl + 1), fileBytes: stat.size, byteTruncated: true };
  } finally {
    fs.closeSync(fd);
  }
}

function readUsageEventsMeta(opts = {}) {
  const file = resolveUsageFile(opts);
  if (!fs.existsSync(file)) {
    return { events: [], truncated: false, fileBytes: 0, eventsScanned: 0 };
  }
  let readRes;
  try {
    readRes = readTailUtf8WithMeta(file, MAX_TAIL_BYTES);
  } catch (_) {
    return { events: [], truncated: false, fileBytes: 0, eventsScanned: 0 };
  }
  const lines = readRes.text.split(/\r?\n/).filter(Boolean);
  const lineTruncated = lines.length > MAX_READ_EVENTS;
  const tail = lines.slice(-MAX_READ_EVENTS);
  const nowMs = Date.now();
  const cutoffMs = opts.days && Number(opts.days) > 0
    ? nowMs - Number(opts.days) * 24 * 60 * 60 * 1000
    : null;
  const callerFilter = opts.caller ? String(opts.caller).trim().toLowerCase() : null;
  const layerFilter = opts.layer ? normalizeLayer(opts.layer) : null;

  const events = [];
  for (const line of tail) {
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') continue;
      if (cutoffMs) {
        const t = Date.parse(parsed.ts || '');
        if (!Number.isFinite(t) || t < cutoffMs || t > nowMs + 60000) continue;
      }
      if (callerFilter && String(parsed.caller || '').toLowerCase() !== callerFilter) continue;
      if (layerFilter && normalizeLayer(parsed.layer) !== layerFilter) continue;
      events.push(normalizeEvent(parsed));
    } catch (_) {
      // 跳过损坏行，不阻断聚合
    }
  }
  return {
    events,
    truncated: Boolean(readRes.byteTruncated || lineTruncated),
    fileBytes: readRes.fileBytes,
    eventsScanned: tail.length
  };
}

function readUsageEvents(opts = {}) {
  return readUsageEventsMeta(opts).events;
}

/**
 * 构建知识库调用热力图统计（对齐《收尾分工与验收基准.md》§3.4.3）：
 *   - 按 (layer, requestId) 统计真实检索请求次数与命中率（消除单次多引用导致的重复计数）；
 *   - 单独统计真实文档引用次数（citations），并把 manuals:miss / kb:miss 等未命中占位符排除出条目排行；
 *   - axes.rows（知识层 K1–K4）× axes.cols（9 个故障域/部件）
 *   - matrix / itemRows / itemMatrix / layerSummary / topItems / recentCitations / totals / coverage
 */
function buildHeatmap(opts = {}) {
  const { events, truncated, fileBytes, eventsScanned } = readUsageEventsMeta(opts);
  const recentLimit = Math.max(1, Math.min(200, Number(opts.limit) || 50));

  // 1) 层 × 域 聚合（请求级去重 + 真实引用计数）
  const cellMap = new Map();
  const layerStats = new Map();
  const itemMap = new Map();

  for (const layer of LAYERS) {
    layerStats.set(layer.id, {
      layer: layer.id,
      label: layer.label,
      shortLabel: layer.shortLabel,
      requests: new Map(), // reqKey -> { hit: boolean }
      citations: 0,
      targets: new Set()
    });
    for (const dom of DOMAINS) {
      cellMap.set(`${layer.id}::${dom.id}`, {
        rowId: layer.id,
        rowLabel: layer.label,
        layer: layer.id,
        colId: dom.id,
        colLabel: dom.label,
        requests: new Map(), // reqKey -> { hit: boolean }
        citations: 0,
        targets: new Map()
      });
    }
  }

  const globalRequests = new Map(); // `${layer}::${reqKey}` -> { hit: boolean }
  let totalCitations = 0;
  const uniqueTargets = new Set();

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const reqKey = ev.requestId ? `${ev.layer}::${ev.requestId}` : `legacy::${ev.layer}::${i}`;
    const isRealCitation = Boolean(ev.hit && !ev.isPlaceholder);

    const gPrev = globalRequests.get(reqKey);
    if (!gPrev) globalRequests.set(reqKey, { hit: isRealCitation });
    else if (isRealCitation) gPrev.hit = true;

    const ls = layerStats.get(ev.layer);
    if (ls) {
      const lPrev = ls.requests.get(reqKey);
      if (!lPrev) ls.requests.set(reqKey, { hit: isRealCitation });
      else if (isRealCitation) lPrev.hit = true;
      if (isRealCitation) {
        ls.citations += 1;
        ls.targets.add(ev.targetId);
      }
    }

    const cell = cellMap.get(`${ev.layer}::${ev.domain}`);
    if (cell) {
      const cPrev = cell.requests.get(reqKey);
      if (!cPrev) cell.requests.set(reqKey, { hit: isRealCitation });
      else if (isRealCitation) cPrev.hit = true;

      if (isRealCitation) {
        cell.citations += 1;
        const tEntry = cell.targets.get(ev.targetId) || {
          targetId: ev.targetId,
          targetTitle: ev.targetTitle,
          sourceKind: ev.sourceKind,
          calls: 0,
          hits: 0,
          pages: new Set()
        };
        tEntry.calls += 1;
        tEntry.hits += 1;
        if (ev.page != null) tEntry.pages.add(ev.page);
        cell.targets.set(ev.targetId, tEntry);
      }
    }

    if (!isRealCitation) continue;

    totalCitations += 1;
    const itemKey = `${ev.layer}::${ev.targetId}`;
    uniqueTargets.add(itemKey);

    let item = itemMap.get(itemKey);
    if (!item) {
      item = {
        id: ev.targetId,
        title: ev.targetTitle,
        layer: ev.layer,
        sourceKind: ev.sourceKind,
        calls: 0,
        hits: 0,
        domains: new Map(),
        pages: new Set(),
        lastUsedAt: ev.ts
      };
      itemMap.set(itemKey, item);
    }
    item.calls += 1;
    item.hits += 1;
    if (ev.ts && (!item.lastUsedAt || ev.ts > item.lastUsedAt)) item.lastUsedAt = ev.ts;
    if (ev.page != null) item.pages.add(ev.page);
    const dStat = item.domains.get(ev.domain) || { calls: 0, hits: 0, pages: new Set() };
    dStat.calls += 1;
    dStat.hits += 1;
    if (ev.page != null) dStat.pages.add(ev.page);
    item.domains.set(ev.domain, dStat);
  }

  let totalCalls = 0;
  let totalHits = 0;
  for (const r of globalRequests.values()) {
    totalCalls += 1;
    if (r.hit) totalHits += 1;
  }

  let maxCellCalls = 0;
  for (const cell of cellMap.values()) {
    const reqCount = cell.requests.size;
    if (reqCount > maxCellCalls) maxCellCalls = reqCount;
  }

  const matrix = [];
  for (const layer of LAYERS) {
    for (const dom of DOMAINS) {
      const cell = cellMap.get(`${layer.id}::${dom.id}`);
      let cellCalls = 0;
      let cellHits = 0;
      for (const r of cell.requests.values()) {
        cellCalls += 1;
        if (r.hit) cellHits += 1;
      }
      const topCitations = [...cell.targets.values()]
        .sort((a, b) => b.calls - a.calls || a.targetId.localeCompare(b.targetId))
        .slice(0, 5)
        .map((t) => ({
          targetId: t.targetId,
          targetTitle: t.targetTitle,
          sourceKind: t.sourceKind,
          calls: t.calls,
          hits: t.hits,
          pages: [...t.pages].sort((a, b) => a - b).slice(0, 10)
        }));
      matrix.push({
        rowId: cell.rowId,
        rowLabel: cell.rowLabel,
        layer: cell.layer,
        colId: cell.colId,
        colLabel: cell.colLabel,
        calls: cellCalls,
        hits: cellHits,
        citations: cell.citations,
        hitRate: cellCalls ? Math.round((cellHits / cellCalls) * 1000) / 10 : null,
        intensity: maxCellCalls > 0 ? Number((cellCalls / maxCellCalls).toFixed(3)) : 0,
        topCitations
      });
    }
  }

  const topItems = [...itemMap.values()]
    .sort((a, b) => b.calls - a.calls || String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || '')))
    .slice(0, 20)
    .map((item) => ({
      id: item.id,
      title: item.title,
      layer: item.layer,
      sourceKind: item.sourceKind,
      calls: item.calls,
      hits: item.hits,
      hitRate: item.calls ? Math.round((item.hits / item.calls) * 1000) / 10 : null,
      domains: [...item.domains.entries()]
        .sort((a, b) => b[1].calls - a[1].calls)
        .map(([colId, stat]) => ({ colId, colLabel: DOMAIN_MAP.get(colId)?.label || colId, calls: stat.calls, hits: stat.hits })),
      pages: [...item.pages].sort((a, b) => a - b).slice(0, 12),
      lastUsedAt: item.lastUsedAt
    }));

  const itemRows = topItems.slice(0, 12).map((it) => ({
    id: `${it.layer}::${it.id}`,
    targetId: it.id,
    label: it.title,
    layer: it.layer,
    sourceKind: it.sourceKind,
    calls: it.calls
  }));

  let maxItemCellCalls = 0;
  for (const row of itemRows) {
    const rawItem = itemMap.get(row.id);
    if (!rawItem) continue;
    for (const stat of rawItem.domains.values()) {
      if (stat.calls > maxItemCellCalls) maxItemCellCalls = stat.calls;
    }
  }

  const itemMatrix = [];
  for (const row of itemRows) {
    const rawItem = itemMap.get(row.id);
    if (!rawItem) continue;
    for (const [colId, stat] of rawItem.domains.entries()) {
      itemMatrix.push({
        rowId: row.id,
        targetId: row.targetId,
        targetTitle: row.label,
        layer: row.layer,
        sourceKind: row.sourceKind,
        colId,
        colLabel: DOMAIN_MAP.get(colId)?.label || colId,
        calls: stat.calls,
        hits: stat.hits,
        hitRate: stat.calls ? Math.round((stat.hits / stat.calls) * 1000) / 10 : null,
        intensity: maxItemCellCalls > 0 ? Number((stat.calls / maxItemCellCalls).toFixed(3)) : 0,
        pages: [...stat.pages].sort((a, b) => a - b).slice(0, 10)
      });
    }
  }

  const layerSummary = LAYERS.map((l) => {
    const s = layerStats.get(l.id);
    let calls = 0;
    let hits = 0;
    for (const r of s.requests.values()) {
      calls += 1;
      if (r.hit) hits += 1;
    }
    return {
      layer: l.id,
      label: l.label,
      shortLabel: l.shortLabel,
      calls,
      hits,
      citations: s.citations,
      hitRate: calls ? Math.round((hits / calls) * 1000) / 10 : null,
      uniqueTargets: s.targets.size
    };
  });

  const recentCitations = events
    .filter((ev) => ev.hit && !ev.isPlaceholder)
    .slice(-recentLimit)
    .reverse()
    .map((ev) => ({
      ts: ev.ts,
      requestId: ev.requestId,
      layer: ev.layer,
      sourceKind: ev.sourceKind,
      targetId: ev.targetId,
      targetTitle: ev.targetTitle,
      page: ev.page,
      section: ev.section,
      domain: ev.domain,
      domainLabel: DOMAIN_MAP.get(ev.domain)?.label || ev.domain,
      caller: ev.caller,
      query: ev.query,
      hit: ev.hit,
      score: ev.score
    }));

  return {
    generatedAt: new Date().toISOString(),
    axes: {
      rows: LAYERS.map((l) => ({ id: l.id, label: l.label, shortLabel: l.shortLabel, description: l.description })),
      cols: DOMAINS.map((d) => ({ id: d.id, label: d.label })),
      itemRows
    },
    matrix,
    itemMatrix,
    layerSummary,
    topItems,
    recentCitations,
    totals: {
      totalCalls,
      totalHits,
      totalCitations,
      hitRate: totalCalls ? Math.round((totalHits / totalCalls) * 1000) / 10 : null,
      activeLayers: layerSummary.filter((s) => s.calls > 0).length,
      uniqueTargets: uniqueTargets.size,
      maxCellCalls
    },
    coverage: {
      truncated,
      fileBytes,
      maxBytes: MAX_TAIL_BYTES,
      maxEvents: MAX_READ_EVENTS,
      eventsScanned
    }
  };
}

module.exports = {
  USAGE_FILENAME,
  LAYERS,
  DOMAINS,
  resolveUsageFile,
  inferDomain,
  scrubSecrets,
  normalizeEvent,
  recordUsage,
  recordBatch,
  readUsageEvents,
  buildHeatmap
};
