'use strict';

const path = require('path');
const fs = require('fs');
const { app } = require('electron');

/**
 * 打包版把报告、知识库、标定与诊断产物放到用户数据目录；首次启动时从
 * 安装目录补齐种子文件。必须在 require client/server.js 之前设置环境变量。
 */
/**
 * Windows 内置 OpenSSH 与 Git for Windows 的 OpenSSH 在旧机器人上可能表现不同。
 * 优先使用用户已经验证过 SSH 的 Git OpenSSH；不存在时回退系统 PATH 的 ssh。
 * 可用 ROBAN_SSH_BIN 显式覆盖。
 */
function prepareSshBin() {
  if (process.env.ROBAN_SSH_BIN) return process.env.ROBAN_SSH_BIN;
  if (process.platform !== 'win32') return null;
  const candidates = [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'usr', 'bin', 'ssh.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Git', 'usr', 'bin', 'ssh.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'usr', 'bin', 'ssh.exe')
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found) process.env.ROBAN_SSH_BIN = found;
  return found;
}

function copyDirIfMissing(source, target) {
  // 避免在 Windows + Node 22 中文路径下使用 fs.cpSync 触发原生栈溢出（0xC0000409）。
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const srcPath = path.join(source, entry.name);
    const dstPath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyDirIfMissing(srcPath, dstPath);
    } else if (entry.isFile() && !fs.existsSync(dstPath)) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function prepareDataDir() {
  if (process.env.ROBAN_DATA_DIR) {
    const dataDir = path.resolve(process.env.ROBAN_DATA_DIR);
    fs.mkdirSync(dataDir, { recursive: true });
    return dataDir;
  }
  if (!app.isPackaged) return null;

  const dataDir = path.join(app.getPath('userData'), 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  for (const name of ['reports', 'calibration', 'diagnosis', 'kb']) {
    const source = path.join(__dirname, '..', name);
    const target = path.join(dataDir, name);
    if (!fs.existsSync(source)) continue;
    try {
      copyDirIfMissing(source, target);
    } catch (error) {
      console.warn(`[desktop] 无法初始化 ${name} 数据目录: ${error.message}`);
    }
  }
  process.env.ROBAN_DATA_DIR = dataDir;
  return dataDir;
}

module.exports = { prepareDataDir, prepareSshBin };
