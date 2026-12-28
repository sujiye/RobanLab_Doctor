'use strict';

const path = require('path');
const fs = require('fs');
const { REPO } = require('../config.js');
const { within, redactIps } = require('../paths.js');

const AGENT_REPO_ROOTS = ['skills', 'workflow', 'templates', 'motion', 'ATTENTION', 'kb', 'knowledge', 'client', 'agent', '.dsh', 'docs'];
const AGENT_REPO_FILES = new Set(['README.md', 'package.json', '.gitattributes']);
const AGENT_REPO_EXTS = new Set(['.js', '.md', '.json', '.qml', '.py', '.sh', '.css', '.html', '.yml', '.yaml', '.txt', '.swift']);
const AGENT_SENSITIVE_RE = /(\.env(\.|$)|secret|credential|id_rsa|id_ed25519|\.pem$|\.key$|\.pfx$)/i;

function clipAgentText(text, max) {
  const value = String(text == null ? '' : text);
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max)}\n...（已截断，原长度 ${value.length} 字符）`, truncated: true };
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

module.exports = { clipAgentText, readRepoFileForAgent };
