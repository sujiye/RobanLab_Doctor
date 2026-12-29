'use strict';
/**
 * code-common —— 学生实验代码诊断与受控修复共享工具（零 npm 依赖）。
 *
 * 提供：
 *   1) 路径白名单与敏感/系统文件阻断（本地 + 远端 Linux POSIX 双兼容）；
 *   2) 备份路径校验（限定在目标目录的 .roban-doctor-backups/ 下）；
 *   3) 零依赖 LCS 行级 Unified Diff 生成；
 *   4) Roban 官方 ROS topic/service 知识库加载与拼写纠错（编辑距离）；
 *   5) 运动风险与禁止调用静态扫描（识别是否涉及关节/力矩/状态机）；
 *   6) Python Traceback / 日志解析。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const telemetry = require('./knowledge-telemetry.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const TOPICS_KNOWLEDGE_PATH = path.join(REPO_ROOT, 'knowledge', 'manuals', 'topics-services.json');
const BACKUP_DIR_NAME = '.roban-doctor-backups';
const MAX_CODE_BYTES = 256 * 1024;
const MAX_LOG_BYTES = 128 * 1024;

const DEFAULT_REMOTE_ALLOWLIST = [
  '/home/lemon/student_ws',
  '/home/lemon/experiments',
  '/home/lemon/roban_experiments',
  '/home/lemon/workspace',
  '/home/lemon/catkin_ws/src',
  '/home/lemon/robot_ros_application/catkin_ws/src/ros_actions_node/scripts',
  '/home/lemon/robot_ros_application_newest/catkin_ws/src/ros_actions_node/scripts',
  '/tmp/roban_lab'
];

const DEFAULT_LOCAL_ALLOWLIST = [
  path.join(REPO_ROOT, 'sandbox')
];

const INSPECT_EXTENSIONS = new Set([
  '.py', '.yaml', '.yml', '.json', '.launch', '.txt', '.cfg', '.ini', '.sh', '.log'
]);

const PATCH_EXTENSIONS = new Set([
  '.py', '.yaml', '.yml', '.json', '.launch', '.txt', '.cfg', '.ini', '.sh'
]);

const FORBIDDEN_PATH_PATTERNS = [
  { re: /(^|\/)offset\.yaml$/i, reason: '禁止自动修改或覆盖零位配置 offset.yaml（ATTENTION 边界）' },
  { re: /(^|\/)dxlinitpose\.yaml$/i, reason: '禁止自动修改初始姿态配置 dxlInitPose.yaml' },
  { re: /(^|\/)sensornameid\.yaml$/i, reason: '禁止自动修改底层传感器配置 sensorNameID.yaml' },
  { re: /(^|\/)\.lejuconfig(\/|$)/i, reason: '禁止操作机器人底层配置目录 .lejuconfig' },
  { re: /(^|\/)(bodyhub|bodyhub_new|dynamixelsdk|dynamixel-workbench|ikmodule|gaitcommander)(\/|$)/i, reason: '禁止修改厂家底层控制包源码' },
  { re: /(^|\/)attention(\/attention\.md)?$/i, reason: '禁止修改安全规则文件 ATTENTION.md' },
  { re: /^\/(etc|opt\/ros|usr|boot|lib|lib64|sys|proc|dev|root|sbin|bin)(\/|$)/i, reason: '禁止访问或修改系统及 ROS 安装目录' },
  { re: /(^|\/)(\.ssh|id_rsa|id_ed25519|authorized_keys|\.env)(\/|$|\.)/i, reason: '禁止读取或修改凭据与密钥文件' }
];

const REMOTE_UNSAFE_CHARS_RE = /[\u0000\r\n;|&$`<>]/;
const SAFE_PYTHON_BIN_RE = /^[A-Za-z0-9._/\\:-]{1,120}$/;

const EXTRA_KNOWN_ROS = {
  topics: [
    { name: '/camera/color/image_raw', type: 'sensor_msgs/Image', purpose: 'RealSense 头部彩色图像', motion: false },
    { name: '/camera/depth/image_rect_raw', type: 'sensor_msgs/Image', purpose: 'RealSense 头部深度图像', motion: false },
    { name: '/camera/color/camera_info', type: 'sensor_msgs/CameraInfo', purpose: 'RealSense 相机内参', motion: false },
    { name: '/imu/Torso', type: 'sensor_msgs/Imu', purpose: '躯干 IMU 姿态数据', motion: false },
    { name: '/leftFootPR/measure', type: 'std_msgs/Float64MultiArray', purpose: '左脚脚底压感测量', motion: false },
    { name: '/leftFootPR/reference', type: 'std_msgs/Float64MultiArray', purpose: '左脚脚底压感参考', motion: false },
    { name: '/rightFootPR/measure', type: 'std_msgs/Float64MultiArray', purpose: '右脚脚底压感测量', motion: false },
    { name: '/rightFootPR/reference', type: 'std_msgs/Float64MultiArray', purpose: '右脚脚底压感参考', motion: false },
    { name: '/MediumSize/BodyHub/ServoPositions', type: 'bodyhub/ServoPositionAngle', purpose: 'BodyHub 舵机位置话题', motion: false },
    { name: '/MediumSize/BodyHub/Status', type: 'std_msgs/UInt16', purpose: 'BodyHub 状态机状态', motion: false },
    { name: '/rosout', type: 'rosgraph_msgs/Log', purpose: 'ROS 日志话题', motion: false }
  ],
  services: [
    { name: '/MediumSize/BodyHub/GetStatus', type: 'bodyhub/SrvString', purpose: '查询 BodyHub 状态', motion: false },
    { name: '/MediumSize/BodyHub/GetMasterID', type: 'bodyhub/SrvTLSstring', purpose: '查询当前控制权 masterID', motion: false },
    { name: '/MediumSize/BodyHub/GetJointAngle', type: 'bodyhub/SrvServoAllRead', purpose: '读取关节软件缓存角', motion: false },
    { name: '/MediumSize/BodyHub/ScanServo', type: 'bodyhub/SrvServoScan', purpose: '扫描在线舵机', motion: false },
    { name: '/MediumSize/BodyHub/StateJump', type: 'bodyhub/SrvState', purpose: 'BodyHub 状态切换（非只读）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/GetServoPositionAll', type: 'bodyhub/SrvServoAllRead', purpose: '读取舵机位置（可能触发状态变化）', motion: false },
    { name: '/MediumSize/BodyHub/DirectMethod/GetServoLockStateAll', type: 'bodyhub/SrvServoAllRead', purpose: '读取舵机力矩使能状态', motion: false },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoLockState', type: 'bodyhub/SrvServoWrite', purpose: '设置单个舵机力矩（禁止自动调用）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoLockStateAll', type: 'bodyhub/SrvServoAllWrite', purpose: '设置全部舵机力矩（禁止自动调用）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoTarPosition', type: 'bodyhub/SrvServoWrite', purpose: '设置单个舵机目标位置（运动）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoTarPositionAll', type: 'bodyhub/SrvServoAllWrite', purpose: '设置全部舵机目标位置（运动）', motion: true }
  ]
};

const MOTION_API_PATTERNS = [
  { id: 'state_jump', re: /StateJump\b/i, severity: 'high', forbiddenInNewPatch: false, label: 'BodyHub 状态切换 StateJump' },
  { id: 'servo_lock', re: /SetServoLockState|Torque_Enable\s*=\s*0/i, severity: 'critical', forbiddenInNewPatch: true, label: '舵机力矩/卸力控制' },
  { id: 'servo_target', re: /SetServoTarPosition|SyncWrite|InstWrite/i, severity: 'high', forbiddenInNewPatch: false, label: '舵机目标位置/寄存器直写' },
  { id: 'motion_topic', re: /\/MediumSize\/BodyHub\/(jointControl|MotoPosition|HeadPosition)|\/gaitCommand|\/VirtualPanel|\/cmd_vel/i, severity: 'high', forbiddenInNewPatch: false, label: '运动控制话题发布' },
  { id: 'motion_helper', re: /\b(set_joint_position|set_arm_mode|walking_send|bodyhub_walk|ActionPlayer|JointControlPoint)\b/, severity: 'medium', forbiddenInNewPatch: false, label: '课程运动辅助接口' }
];

const PATCH_FORBIDDEN_CONTENT_PATTERNS = [
  { id: 'system_reboot', re: /\b(reboot|shutdown|poweroff)\b/i, reason: '补丁不得引入重启/关机命令' },
  { id: 'kill_ros', re: /killall\s+(roslaunch|roscore|rosmaster)|rosnode\s+kill/i, reason: '补丁不得引入终止 ROS 核心节点命令' },
  { id: 'write_offset', re: /offset\.yaml|dxlInitPose\.yaml/i, reason: '补丁不得触碰零位配置文件 offset.yaml / dxlInitPose.yaml' },
  { id: 'torque_disable', re: /SetServoLockState\w*\s*\([^)]*\b0\b|Torque_Enable\s*[:=]\s*0/i, reason: '补丁不得引入关节卸力/断电调用' }
];

function sha256(text) {
  return crypto.createHash('sha256').update(String(text == null ? '' : text), 'utf8').digest('hex');
}

function makeError(message, code, statusCode = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  if (extra && Object.keys(extra).length) err.extra = extra;
  return err;
}

function parseAllowlistEnv(envValue) {
  if (!envValue) return [];
  return String(envValue)
    .split(path.delimiter === ';' ? /[;]/ : /[:,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function getDefaultRemoteAllowlist(user = 'lemon') {
  const envRoots = String(process.env.ROBAN_CODE_ALLOWLIST || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (envRoots.length) return envRoots;
  const base = DEFAULT_REMOTE_ALLOWLIST.slice();
  if (user && user !== 'lemon' && /^[a-z_][a-z0-9_-]{0,31}$/i.test(user)) {
    base.push(`/home/${user}/student_ws`, `/home/${user}/experiments`, `/home/${user}/workspace`);
  }
  return base;
}

function getDefaultLocalAllowlist() {
  const envRoots = parseAllowlistEnv(process.env.ROBAN_LOCAL_CODE_ROOTS || process.env.CLIENT_CODE_LOCAL_ROOTS);
  const roots = [...DEFAULT_LOCAL_ALLOWLIST, ...envRoots];
  return [...new Set(roots.map((r) => path.resolve(r)))];
}

function normalizeRemotePosixPath(rawPath, user = 'lemon') {
  let text = String(rawPath || '').trim();
  if (!text) throw makeError('targetPath 不能为空', 'INVALID_PATH', 400);
  if (REMOTE_UNSAFE_CHARS_RE.test(text)) {
    throw makeError('远端文件路径包含不安全字符', 'INVALID_PATH', 400);
  }
  if (text.startsWith('~/')) {
    const safeUser = /^[a-z_][a-z0-9_-]{0,31}$/i.test(user || '') ? user : 'lemon';
    text = `/home/${safeUser}/${text.slice(2)}`;
  }
  if (!text.startsWith('/')) {
    throw makeError('远端文件路径必须为绝对路径（或 ~/ 开头）', 'INVALID_PATH', 400);
  }
  const rawSegments = text.split('/');
  if (rawSegments.includes('..')) {
    throw makeError('文件路径禁止包含路径穿越段 ".."', 'PATH_TRAVERSAL', 403);
  }
  const normalized = path.posix.normalize(text);
  if (normalized.includes('/../') || normalized === '/..' || !normalized.startsWith('/')) {
    throw makeError('远端文件路径规范化失败', 'PATH_TRAVERSAL', 403);
  }
  return normalized;
}

function normalizeLocalPath(rawPath) {
  const text = String(rawPath || '').trim();
  if (!text) throw makeError('targetPath 不能为空', 'INVALID_PATH', 400);
  if (/[\u0000\r\n]/.test(text)) {
    throw makeError('本地文件路径包含非法字符', 'INVALID_PATH', 400);
  }
  const rawSegments = text.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    throw makeError('文件路径禁止包含路径穿越段 ".."', 'PATH_TRAVERSAL', 403);
  }
  return path.resolve(text);
}

function isWithinPosixRoot(targetPosix, rootPosix) {
  const normRoot = path.posix.normalize(rootPosix).replace(/\/+$/, '') || '/';
  const normTarget = path.posix.normalize(targetPosix);
  if (normRoot === '/') return false; // 绝不允许把根目录 / 当白名单
  return normTarget === normRoot || normTarget.startsWith(normRoot + '/');
}

/// 解析本地路径的真实位置（处理 macOS /var、/tmp 等符号链接），
/// 文件尚不存在时回退为“真实父目录 + 文件名”，保证白名单比较双方口径一致。
function resolveLocalRealPath(rawPath) {
  const resolved = path.resolve(String(rawPath || ''));
  try {
    return fs.realpathSync(resolved);
  } catch (_) { /* 不存在时继续尝试父目录 */ }
  try {
    return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
  } catch (_) {
    return resolved;
  }
}

function isWithinLocalRoot(targetPath, rootPath) {
  const base = path.resolve(rootPath);
  const child = path.resolve(targetPath);
  // 拒绝磁盘根路径作为白名单
  if (path.parse(base).root === base) return false;
  if (process.platform === 'win32') {
    const b = base.toLowerCase();
    const c = child.toLowerCase();
    return c === b || c.startsWith(b + path.sep);
  }
  return child === base || child.startsWith(base + path.sep);
}

function checkForbiddenPath(posixLikePath) {
  const normalized = String(posixLikePath || '').replace(/\\/g, '/');
  for (const rule of FORBIDDEN_PATH_PATTERNS) {
    if (rule.re.test(normalized)) {
      throw makeError(rule.reason, 'FORBIDDEN_PATH', 403, { path: posixLikePath });
    }
  }
}

/**
 * 校验目标文件路径是否在白名单内、非敏感文件、扩展名合法。
 *
 * @param {string} rawPath
 * @param {{mode:'local'|'remote', purpose:'inspect'|'patch'|'log', allowedRoots?:string[], user?:string}} opts
 */
function validateTargetPath(rawPath, opts = {}) {
  const mode = opts.mode === 'remote' ? 'remote' : 'local';
  const purpose = opts.purpose || 'inspect';
  const extSet = purpose === 'patch' ? PATCH_EXTENSIONS : INSPECT_EXTENSIONS;

  if (mode === 'remote') {
    const normalized = normalizeRemotePosixPath(rawPath, opts.user || 'lemon');
    checkForbiddenPath(normalized);
    const roots = (Array.isArray(opts.allowedRoots) && opts.allowedRoots.length)
      ? opts.allowedRoots.map((r) => normalizeRemotePosixPath(r, opts.user || 'lemon'))
      : getDefaultRemoteAllowlist(opts.user || 'lemon');
    const allowed = purpose === 'log'
      ? (isWithinPosixRoot(normalized, '/tmp') || roots.some((r) => isWithinPosixRoot(normalized, r)))
      : roots.some((r) => isWithinPosixRoot(normalized, r));
    if (!allowed) {
      throw makeError(
        `路径不在允许的实验目录白名单内：${normalized}`,
        'PATH_NOT_ALLOWED',
        403,
        { allowedRoots: roots }
      );
    }
    const ext = path.posix.extname(normalized).toLowerCase();
    if (purpose !== 'log' && !extSet.has(ext)) {
      throw makeError(`不支持的文件类型：${ext || '(无扩展名)'}`, 'UNSUPPORTED_EXTENSION', 400);
    }
    return { mode, normalized, ext, allowedRoots: roots };
  }

  const normalized = normalizeLocalPath(rawPath);
  checkForbiddenPath(normalized);
  const roots = (Array.isArray(opts.allowedRoots) && opts.allowedRoots.length)
    ? opts.allowedRoots.map((r) => path.resolve(r))
    : getDefaultLocalAllowlist();
  // 白名单比较统一用真实路径，避免 macOS /var → /private/var 等符号链接误判；
  // 对外仍返回原始规范化路径，保持 API 中的 targetPath 与调用方一致。
  const realTarget = resolveLocalRealPath(normalized);
  // 禁止经符号链接绕过敏感文件规则（如 notes.log -> offset.yaml / .env）。
  checkForbiddenPath(realTarget);
  if (purpose === 'patch') {
    try {
      if (fs.lstatSync(normalized).isSymbolicLink()) {
        throw makeError('目标脚本是符号链接，拒绝补丁写入/回滚', 'SYMLINK_TARGET', 403);
      }
    } catch (err) {
      if (err && err.code === 'SYMLINK_TARGET') throw err;
    }
  }
  const allowed = roots.some((r) => isWithinLocalRoot(realTarget, resolveLocalRealPath(r)));
  if (!allowed) {
    throw makeError(
      `本地路径不在允许的实验目录白名单内：${normalized}`,
      'PATH_NOT_ALLOWED',
      403,
      { allowedRoots: roots }
    );
  }
  const ext = path.extname(normalized).toLowerCase();
  if (purpose !== 'log' && !extSet.has(ext)) {
    throw makeError(`不支持的文件类型：${ext || '(无扩展名)'}`, 'UNSUPPORTED_EXTENSION', 400);
  }
  return { mode, normalized, ext, allowedRoots: roots };
}

function buildBackupPath(targetNormalized, baseHash, mode = 'local', stamp = null) {
  const ts = stamp || new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const shortHash = String(baseHash || '00000000').slice(0, 8);
  if (mode === 'remote') {
    const dir = path.posix.dirname(targetNormalized);
    const base = path.posix.basename(targetNormalized);
    return path.posix.join(dir, BACKUP_DIR_NAME, `${base}.${ts}.${shortHash}.bak`);
  }
  const dir = path.dirname(targetNormalized);
  const base = path.basename(targetNormalized);
  return path.join(dir, BACKUP_DIR_NAME, `${base}.${ts}.${shortHash}.bak`);
}

function validateBackupPath(targetNormalized, rawBackupPath, mode = 'local', user = 'lemon') {
  if (!rawBackupPath || typeof rawBackupPath !== 'string') {
    throw makeError('backupPath 不能为空', 'INVALID_BACKUP_PATH', 400);
  }
  if (mode === 'remote') {
    const normalized = normalizeRemotePosixPath(rawBackupPath, user);
    const expectedDir = path.posix.join(path.posix.dirname(targetNormalized), BACKUP_DIR_NAME);
    const targetBase = path.posix.basename(targetNormalized);
    const backupBase = path.posix.basename(normalized);
    if (path.posix.dirname(normalized) !== expectedDir || !backupBase.startsWith(`${targetBase}.`) || !backupBase.endsWith('.bak')) {
      throw makeError('backupPath 不是目标文件对应的合法受控备份文件', 'INVALID_BACKUP_PATH', 403);
    }
    return normalized;
  }
  const normalized = normalizeLocalPath(rawBackupPath);
  const expectedDir = path.join(path.dirname(targetNormalized), BACKUP_DIR_NAME);
  const targetBase = path.basename(targetNormalized);
  const backupBase = path.basename(normalized);
  const actualDir = resolveLocalRealPath(path.dirname(normalized));
  const realExpectedDir = resolveLocalRealPath(expectedDir);
  const dirMatches = process.platform === 'win32'
    ? actualDir.toLowerCase() === realExpectedDir.toLowerCase()
    : actualDir === realExpectedDir;
  if (!dirMatches || !backupBase.startsWith(`${targetBase}.`) || !backupBase.endsWith('.bak')) {
    throw makeError('backupPath 不是目标文件对应的合法受控备份文件', 'INVALID_BACKUP_PATH', 403);
  }
  try {
    if (fs.lstatSync(normalized).isSymbolicLink()) {
      throw makeError('备份路径是符号链接，拒绝使用', 'INVALID_BACKUP_PATH', 403);
    }
  } catch (err) {
    if (err && err.code === 'INVALID_BACKUP_PATH') throw err;
  }
  return normalized;
}

function validatePythonBin(pythonBin) {
  if (!pythonBin) return null;
  const text = String(pythonBin).trim();
  if (!SAFE_PYTHON_BIN_RE.test(text)) {
    throw makeError('pythonBin 参数格式不合法', 'INVALID_PYTHON_BIN', 400);
  }
  return text;
}

/* ----------------------------- Unified Diff ---------------------------- */

function splitLines(text) {
  if (!text) return [];
  const normalized = String(text).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function computeLineOps(oldLines, newLines) {
  const m = oldLines.length;
  const n = newLines.length;

  // 裁剪前后相同行，加速常规小改动的 Diff 计算
  let start = 0;
  while (start < m && start < n && oldLines[start] === newLines[start]) start += 1;
  let endOld = m - 1;
  let endNew = n - 1;
  while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) {
    endOld -= 1;
    endNew -= 1;
  }

  const ops = [];
  for (let i = 0; i < start; i += 1) ops.push({ type: 'equal', line: oldLines[i] });

  const midOld = oldLines.slice(start, endOld + 1);
  const midNew = newLines.slice(start, endNew + 1);
  const mo = midOld.length;
  const mn = midNew.length;

  if (mo * mn <= 400000) {
    // 经典 LCS 动态规划
    const dp = Array.from({ length: mo + 1 }, () => new Int32Array(mn + 1));
    for (let i = mo - 1; i >= 0; i -= 1) {
      for (let j = mn - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    let i = 0;
    let j = 0;
    while (i < mo && j < mn) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'equal', line: midOld[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', line: midOld[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: midNew[j] });
        j += 1;
      }
    }
    while (i < mo) { ops.push({ type: 'del', line: midOld[i] }); i += 1; }
    while (j < mn) { ops.push({ type: 'add', line: midNew[j] }); j += 1; }
  } else {
    // 超大块退化为块替换，防止内存爆炸
    for (const line of midOld) ops.push({ type: 'del', line });
    for (const line of midNew) ops.push({ type: 'add', line });
  }

  for (let i = endOld + 1; i < m; i += 1) ops.push({ type: 'equal', line: oldLines[i] });
  return ops;
}

function createUnifiedDiff(oldText, newText, fileLabel = 'script.py', contextLines = 3) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const ops = computeLineOps(oldLines, newLines);

  let added = 0;
  let removed = 0;
  let oldLineNo = 1;
  let newLineNo = 1;
  const annotated = ops.map((op) => {
    const entry = { ...op, oldNo: oldLineNo, newNo: newLineNo };
    if (op.type === 'equal') { oldLineNo += 1; newLineNo += 1; }
    else if (op.type === 'del') { removed += 1; oldLineNo += 1; }
    else if (op.type === 'add') { added += 1; newLineNo += 1; }
    return entry;
  });

  const changeIndices = [];
  for (let idx = 0; idx < annotated.length; idx += 1) {
    if (annotated[idx].type !== 'equal') changeIndices.push(idx);
  }
  if (!changeIndices.length) {
    return { unified: '', added: 0, removed: 0, hunks: 0 };
  }

  // 将临近的改动合并为标准 hunk
  const ranges = [];
  for (const idx of changeIndices) {
    const from = Math.max(0, idx - contextLines);
    const to = Math.min(annotated.length - 1, idx + contextLines);
    if (!ranges.length || from > ranges[ranges.length - 1].to + 1) {
      ranges.push({ from, to });
    } else {
      ranges[ranges.length - 1].to = Math.max(ranges[ranges.length - 1].to, to);
    }
  }

  const out = [`--- a/${fileLabel}`, `+++ b/${fileLabel}`];
  for (const range of ranges) {
    const slice = annotated.slice(range.from, range.to + 1);
    const oldStart = slice[0].oldNo;
    const newStart = slice[0].newNo;
    const oldCount = slice.filter((item) => item.type !== 'add').length;
    const newCount = slice.filter((item) => item.type !== 'del').length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const item of slice) {
      if (item.type === 'equal') out.push(` ${item.line}`);
      else if (item.type === 'del') out.push(`-${item.line}`);
      else out.push(`+${item.line}`);
    }
  }

  return {
    unified: out.join('\n') + '\n',
    added,
    removed,
    hunks: ranges.length
  };
}

/* --------------------- ROS Knowledge & Typo Checks --------------------- */

let cachedRosCatalog = null;

function loadRosCatalog() {
  if (cachedRosCatalog) return cachedRosCatalog;
  const topics = new Map();
  const services = new Map();

  for (const item of EXTRA_KNOWN_ROS.topics) topics.set(item.name, item);
  for (const item of EXTRA_KNOWN_ROS.services) services.set(item.name, item);

  try {
    const raw = JSON.parse(fs.readFileSync(TOPICS_KNOWLEDGE_PATH, 'utf8'));
    for (const node of raw.nodes || []) {
      for (const pub of node.publications || []) {
        if (pub && pub.topic) {
          topics.set(pub.topic, {
            name: pub.topic,
            type: pub.type || '',
            purpose: pub.purpose || '',
            motion: Boolean(pub.motion),
            node: node.node,
            source: raw.source
          });
        }
      }
      for (const sub of node.subscriptions || []) {
        if (sub && sub.topic) {
          topics.set(sub.topic, {
            name: sub.topic,
            type: sub.type || '',
            purpose: sub.purpose || '',
            motion: Boolean(sub.motion),
            node: node.node,
            source: raw.source
          });
        }
      }
      for (const srv of node.services || []) {
        if (srv && srv.name) {
          services.set(srv.name, {
            name: srv.name,
            type: srv.type || '',
            purpose: srv.purpose || '',
            motion: Boolean(srv.motion),
            node: node.node,
            source: raw.source
          });
        }
      }
    }
  } catch (_) {
    // 知识库文件不存在时退回到基础内置清单，不阻塞代码检查
  }

  cachedRosCatalog = { topics, services };
  return cachedRosCatalog;
}

function levenshtein(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function findClosestRosName(candidate, allNames) {
  const lower = candidate.toLowerCase();
  let best = null;
  for (const known of allNames) {
    if (known === candidate) return { exact: true, name: known, distance: 0 };
    if (known.toLowerCase() === lower) {
      return { exact: false, name: known, distance: 1, reason: 'case_mismatch' };
    }
    const dist = levenshtein(lower, known.toLowerCase());
    const maxAllowed = Math.max(2, Math.min(5, Math.floor(known.length * 0.28)));
    if (dist <= maxAllowed && (!best || dist < best.distance)) {
      best = { exact: false, name: known, distance: dist, reason: 'near_match' };
    }
  }
  return best;
}

function analyzeRosReferences(source, opts = {}) {
  const catalog = loadRosCatalog();
  const allEntries = new Map([...catalog.topics.entries(), ...catalog.services.entries()]);
  const allNames = [...allEntries.keys()];
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');

  // 匹配 Python 中常见的 ROS Publisher/Subscriber/ServiceProxy/wait_for_service 或引号内 Roban 路径字面量
  const callRe = /rospy\.(Publisher|Subscriber|ServiceProxy|wait_for_service|wait_for_message|Service)\s*\(\s*(['"])(\/[A-Za-z0-9_\/-]+)\2/g;
  const knownPrefixRe = /(['"])(\/(?:MediumSize\/BodyHub|chin_camera|chin_cam|camera|imu|leftFootPR|rightFootPR|micarrays|ros_face_node|ros_gesture_node|ros_color_node|ros_msg_node|gaitCommand|VirtualPanel|color_recognition|chinCamera_color_recognition)[A-Za-z0-9_\/-]*)\1/g;

  const seen = new Set();
  const refs = [];

  lines.forEach((lineText, idx) => {
    const trimmed = lineText.trim();
    if (trimmed.startsWith('#')) return;
    const codePart = lineText.replace(/#.*$/, '');

    const collect = (name, via) => {
      const key = `${idx + 1}:${name}`;
      if (seen.has(key)) return;
      seen.add(key);
      const exact = allEntries.get(name);
      if (exact) {
        refs.push({
          line: idx + 1,
          name,
          via,
          status: 'known',
          motion: Boolean(exact.motion),
          type: exact.type || null,
          purpose: exact.purpose || null,
          suggestion: null
        });
        return;
      }
      const closest = findClosestRosName(name, allNames);
      if (closest && !closest.exact) {
        refs.push({
          line: idx + 1,
          name,
          via,
          status: 'suspected_typo',
          motion: Boolean(allEntries.get(closest.name)?.motion),
          type: allEntries.get(closest.name)?.type || null,
          purpose: allEntries.get(closest.name)?.purpose || null,
          suggestion: closest.name,
          distance: closest.distance
        });
      } else {
        refs.push({
          line: idx + 1,
          name,
          via,
          status: 'unknown',
          motion: false,
          type: null,
          purpose: null,
          suggestion: null
        });
      }
    };

    let m;
    callRe.lastIndex = 0;
    while ((m = callRe.exec(codePart))) collect(m[3], `rospy.${m[1]}`);
    knownPrefixRe.lastIndex = 0;
    while ((m = knownPrefixRe.exec(codePart))) collect(m[2], 'string_literal');
  });

  if (opts && opts.recordTelemetry !== false && opts.caller && refs.length > 0) {
    const matched = refs.filter((r) => r.status === 'known' || r.status === 'suspected_typo');
    if (matched.length > 0) {
      const uniqueTargets = new Map();
      for (const r of matched) {
        const canonical = r.status === 'suspected_typo' && r.suggestion ? r.suggestion : r.name;
        if (uniqueTargets.has(canonical)) continue;
        uniqueTargets.set(canonical, {
          layer: 'K1',
          sourceKind: r.status === 'suspected_typo' ? 'ros_typo_correction' : 'topics_services',
          targetId: `ros:${canonical}`,
          targetTitle: r.status === 'suspected_typo'
            ? `ROS 拼写纠错：${r.name} -> ${canonical}`
            : `ROS 接口核对：${canonical}`,
          section: r.purpose || null,
          domain: telemetry.inferDomain({ query: `${canonical} ${r.purpose || ''}` }),
          caller: opts.caller,
          query: r.name,
          hit: true,
          score: r.status === 'suspected_typo' ? 1 : 0.85
        });
      }
      telemetry.recordBatch([...uniqueTargets.values()].slice(0, 8), { kbDir: opts.kbDir, usageFile: opts.usageFile });
    }
  }

  return refs;
}

/* --------------------- Motion & Safety Code Scanner -------------------- */

function scanMotionRisk(source) {
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  const hits = [];
  const forbiddenHits = [];

  lines.forEach((lineText, idx) => {
    const codePart = lineText.replace(/#.*$/, '');
    if (!codePart.trim()) return;
    for (const rule of MOTION_API_PATTERNS) {
      if (rule.re.test(codePart)) {
        hits.push({
          line: idx + 1,
          id: rule.id,
          severity: rule.severity,
          label: rule.label,
          snippet: codePart.trim().slice(0, 140)
        });
      }
    }
    for (const rule of PATCH_FORBIDDEN_CONTENT_PATTERNS) {
      if (rule.re.test(codePart)) {
        forbiddenHits.push({
          line: idx + 1,
          id: rule.id,
          reason: rule.reason,
          snippet: codePart.trim().slice(0, 140)
        });
      }
    }
  });

  return {
    involvesMotion: hits.length > 0,
    hits,
    forbiddenHits
  };
}

/* -------------------------- Traceback Parser --------------------------- */

function parseTraceback(rawText, targetBasename = '') {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const frames = [];
  const frameRe = /^\s*File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?$/;

  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(frameRe);
    if (m) {
      const codeLine = lines[i + 1] && !lines[i + 1].trim().startsWith('File ') ? lines[i + 1].trim() : '';
      frames.push({
        file: m[1],
        line: Number(m[2]),
        func: m[3] ? m[3].trim() : null,
        code: codeLine,
        matchesTarget: Boolean(targetBasename && m[1].replace(/\\/g, '/').endsWith(`/${targetBasename}`) || m[1] === targetBasename)
      });
    }
  }

  let errorType = null;
  let errorMessage = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const errMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning))(?::\s*(.*))?$/);
    if (errMatch) {
      errorType = errMatch[1];
      errorMessage = errMatch[2] || '';
      break;
    }
  }

  return {
    hasTraceback: frames.length > 0 || Boolean(errorType),
    errorType,
    errorMessage,
    frames,
    tail: lines.slice(-20).join('\n')
  };
}

module.exports = {
  REPO_ROOT,
  BACKUP_DIR_NAME,
  MAX_CODE_BYTES,
  MAX_LOG_BYTES,
  DEFAULT_REMOTE_ALLOWLIST,
  DEFAULT_LOCAL_ALLOWLIST,
  INSPECT_EXTENSIONS,
  PATCH_EXTENSIONS,
  FORBIDDEN_PATH_PATTERNS,
  sha256,
  makeError,
  getDefaultRemoteAllowlist,
  getDefaultLocalAllowlist,
  normalizeRemotePosixPath,
  normalizeLocalPath,
  validateTargetPath,
  buildBackupPath,
  validateBackupPath,
  validatePythonBin,
  createUnifiedDiff,
  loadRosCatalog,
  analyzeRosReferences,
  scanMotionRisk,
  parseTraceback
};
