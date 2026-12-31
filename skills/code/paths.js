'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const REPO_ROOT = path.resolve(__dirname, '../..');
const TOPICS_KNOWLEDGE_PATH = path.join(REPO_ROOT, 'knowledge', 'manuals', 'topics-services.json');
const BACKUP_DIR_NAME = '.roban-doctor-backups';
const MAX_CODE_BYTES = 256 * 1024;
const MAX_LOG_BYTES = 128 * 1024;

const DEFAULT_REMOTE_USER_SUBDIRS = [
  'student_ws',
  'experiments',
  'roban_experiments',
  'workspace',
  'catkin_ws/src',
  'robot_ros_application/catkin_ws/src/ros_actions_node/scripts',
  'robot_ros_application_newest/catkin_ws/src/ros_actions_node/scripts'
];

const DEFAULT_REMOTE_ALLOWLIST = [
  ...DEFAULT_REMOTE_USER_SUBDIRS.map((sub) => `/home/lemon/${sub}`),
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

function sha256(text) {
  if (Buffer.isBuffer(text)) {
    return crypto.createHash('sha256').update(text).digest('hex');
  }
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
    for (const sub of DEFAULT_REMOTE_USER_SUBDIRS) {
      base.push(`/home/${user}/${sub}`);
    }
  }
  return base;
}

/// 读取 gitignored 本地配置（.env.local / .env，位于数据目录或仓库根）中的单个键，
/// 作为进程环境变量的补充来源，使桌面端从 Finder 启动服务时也能沿用本机白名单配置。
function readLocalConfigValue(key) {
  if (process.env.ROBAN_SKIP_DOTENV === '1') return '';
  const dirs = [process.env.ROBAN_DATA_DIR, REPO_ROOT].filter(Boolean).map((dir) => path.resolve(dir));
  const seen = new Set();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const name of ['.env.local', '.env']) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      let raw = '';
      try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const idx = trimmed.indexOf('=');
        if (idx <= 0) continue;
        const k = trimmed.slice(0, idx).trim().replace(/^export\s+/, '');
        if (k !== key) continue;
        let v = trimmed.slice(idx + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        return v;
      }
    }
  }
  return '';
}

function getDefaultLocalAllowlist() {
  const envValue = process.env.ROBAN_LOCAL_CODE_ROOTS || process.env.CLIENT_CODE_LOCAL_ROOTS
    || readLocalConfigValue('ROBAN_LOCAL_CODE_ROOTS') || readLocalConfigValue('CLIENT_CODE_LOCAL_ROOTS');
  const envRoots = parseAllowlistEnv(envValue);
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

module.exports = {
  TOPICS_KNOWLEDGE_PATH, REPO_ROOT, BACKUP_DIR_NAME, MAX_CODE_BYTES, MAX_LOG_BYTES,
  DEFAULT_REMOTE_ALLOWLIST, DEFAULT_LOCAL_ALLOWLIST, INSPECT_EXTENSIONS,
  PATCH_EXTENSIONS, FORBIDDEN_PATH_PATTERNS, sha256, makeError,
  getDefaultRemoteAllowlist, getDefaultLocalAllowlist, normalizeRemotePosixPath,
  normalizeLocalPath, validateTargetPath, buildBackupPath, validateBackupPath,
  validatePythonBin
};
