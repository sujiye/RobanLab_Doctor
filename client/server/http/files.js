'use strict';

const path = require('path');
const fs = require('fs');
const { PUBLIC_DIR } = require('../config.js');
const { within } = require('../paths.js');
const { sendError } = require('./json.js');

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
  // 随客户端打包的交互式运动总览示意图（含内联脚本/样式）允许同源 iframe 嵌入与内联脚本；
  // 其余页面继续保持严格 CSP。
  const isMotionOverview = decoded === '/motion-overview.html';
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
      isMotionOverview ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      isMotionOverview ? "frame-ancestors 'self'" : "frame-ancestors 'none'"
    ].join('; ')
  });
  res.end(data);
}

module.exports = { CONTENT_TYPES, serveStatic };
