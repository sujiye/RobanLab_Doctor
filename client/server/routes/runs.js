'use strict';

const { readJson, sendJson, sendError } = require('../http/json.js');
const { getSession } = require('../sessions.js');
const { buildRunConfig } = require('../runs/config.js');
const { startRun, pushEvent, finishRun } = require('../runs/lifecycle.js');
const { runs } = require('../runtime.js');

async function handleRuns(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/runs') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    const config = buildRunConfig(session, body);
    const run = startRun(session, config);
    // 一次确认只消费一次计划；之后必须重新运行只读计划。
    if (body.approval && body.approval.confirmRepair === true) {
      session.lastPlan = null;
    }
    sendJson(res, 202, {
      ok: true,
      runId: run.id,
      label: run.label,
      demo: run.demo
    });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/runs/') && pathname.endsWith('/events')) {
    const id = pathname.split('/')[3];
    const run = runs.get(id);
    if (!run) {
      sendError(res, 404, '运行不存在或已过期');
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 2000\n\n');
    for (const event of run.events) {
      res.write(`id: ${event.__sse}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    if (run.status !== 'running') {
      res.end();
      return true;
    }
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
    if (!run) {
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
    if (!run) {
      sendError(res, 404, '运行不存在');
      return true;
    }
    if (run.status !== 'running') {
      sendError(res, 409, '运行已经结束');
      return true;
    }
    run.error = '用户取消了运行。注意：机器人端已排队的指令可能仍继续执行，请现场确认。';
    pushEvent(run, { type: 'log', level: 'error', text: run.error });
    try { run.child && run.child.kill(); } catch (_) { /* ignore */ }
    finishRun(run, false, { error: run.error });
    sendJson(res, 200, { ok: true });
    return true;
  }
}

module.exports = { handleRuns };
