'use strict';

const {
  REPO_ROOT, BACKUP_DIR_NAME, MAX_CODE_BYTES, MAX_LOG_BYTES, DEFAULT_REMOTE_ALLOWLIST,
  DEFAULT_LOCAL_ALLOWLIST, INSPECT_EXTENSIONS, PATCH_EXTENSIONS, FORBIDDEN_PATH_PATTERNS,
  sha256, makeError, getDefaultRemoteAllowlist, getDefaultLocalAllowlist,
  normalizeRemotePosixPath, normalizeLocalPath, validateTargetPath, buildBackupPath,
  validateBackupPath, validatePythonBin
} = require('./code/paths.js');
const { createUnifiedDiff } = require('./code/diff.js');
const { loadRosCatalog, analyzeRosReferences } = require('./code/ros.js');
const { scanMotionRisk } = require('./code/risk.js');
const { parseTraceback } = require('./code/traceback.js');

/**
 * code-common —— 学生实验代码诊断与受控修复共享工具（零 npm 依赖）。
 *
 * 提供：
 *   1) 路径穿越/敏感/系统文件阻断与扩展名校验（本地 + 远端 Linux POSIX 双兼容；已取消目录白名单）；
 *   2) 备份路径校验（限定在目标目录的 .roban-doctor-backups/ 下）；
 *   3) 零依赖 LCS 行级 Unified Diff 生成；
 *   4) Roban 官方 ROS topic/service 知识库加载与拼写纠错（编辑距离）；
 *   5) 运动风险与禁止调用静态扫描（识别是否涉及关节/力矩/状态机）；
 *   6) Python Traceback / 日志解析。
 */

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
