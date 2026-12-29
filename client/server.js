'use strict';

const http = require('http');
const { sendError } = require('./server/http/json.js');
const { handleApi } = require('./server/router.js');
const { serveStatic } = require('./server/http/files.js');
const { loadRulesInfo } = require('./server/artifacts.js');
const { modelService } = require('./server/agent/service.js');
const { REPO, PORT, BIND } = require('./server/config.js');
const { activity, runs, anyActiveRun, listActiveRuns } = require('./server/runtime.js');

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
 *   - 实验室台账和本地验机报告可保留设备地址，共享知识库必须脱敏；
 *   - 工作流按设备地址互斥，运动任务独占；
 *   - 远端命令的风险分级和批准要求由 skills/robot-read.js 处理。
 *
 * 运行：node client/server.js
 * 环境变量：CLIENT_PORT（默认 8790）、CLIENT_HOST（默认 127.0.0.1）
 */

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
      activity.listenStartedAt = Date.now();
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
    activeMotion: activity.activeMotion
      ? {
        testId: activity.activeMotion.testId || null,
        mode: activity.activeMotion.mode || null,
        startedAt: activity.activeMotion.startedAt || null,
        cancelRequested: Boolean(activity.activeMotion.cancelRequestedAt)
      }
      : null,
    busy: Boolean(activeList.length || activity.activeMotion)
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
