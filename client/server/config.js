'use strict';

const path = require('path');

const CLIENT_DIR = path.resolve(__dirname, '..');
const REPO = path.resolve(CLIENT_DIR, '..');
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
const RUN_TIMEOUT_MS = Number(process.env.CLIENT_RUN_TIMEOUT_MS || 20 * 60 * 1000);
const MAX_BODY = 2 * 1024 * 1024;
const MAX_UPLOAD = 16 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const PLAN_TTL_MS = 20 * 60 * 1000;
const MAX_SESSION_ROBOTS = 8;

const MAX_CONCURRENT_RUNS = Math.max(1, Math.min(10, Number(process.env.CLIENT_MAX_CONCURRENT_RUNS || 5)));

module.exports = {
  PUBLIC_DIR, REPO, DATA_ROOT, MAX_BODY, SESSION_TTL_MS, KB_ROOT, ADAPTER, RUN_TIMEOUT_MS,
  MAX_CONCURRENT_RUNS, PLAN_TTL_MS, MAX_SESSION_ROBOTS, VERSION, CONNECT_CHECK, MAX_UPLOAD, PORT, BIND
};
