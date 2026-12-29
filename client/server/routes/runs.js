'use strict';

const { readJson, sendJson, sendError } = require('../http/json.js');
const { getSession } = require('../sessions.js');
const { buildRunConfig } = require('../runs/config.js');
const { startRun, pushEvent, finishRun } = require('../runs/lifecycle.js');
const { runs } = require('../runtime.js');
const { resolveSessionRobot, syncSessionRobots } = require('../robots.js');

async function handleRuns(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/runs') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    const target = body.robot ? resolveSessionRobot(session, body.robot) : (session.robot || null);
    const config = buildRunConfig(session, body, target);
    const run = startRun(session, config, target);
    // 一次确认只消费一次计划；之后必须重新运行只读计划（只消费目标机器人的计划）。
    if (body.approval && body.approval.confirmRepair === true && target) {
      session.lastPlans.delete(target.host);
      syncSessionRobots(session);
    }
    sendJson(res, 202, {
      ok: true,
      runId: run.id,
      label: run.label,
      demo: run.demo,
      robot: target ? { alias: target.alias || null, host: target.host } : null
    });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/runs/') && pathname.endsWith('/events')) {
    const id = pathname.split('/')[3];
    const run = runs.get(id);
    if (!run || run.reserved) {
      sendError(res, 404, '运行不存在或已过期');
      return true;
    }
    if (run.isFleetLock || run.fleetCompare) {
      sendError(res, 409, '该任务属于多机批量/对比占用记录，请通过对应批量接口查询进度', { code: 'NOT_STREAMABLE' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 2000\n\n');
    for (const event of (run.events || [])) {
      res.write(`id: ${event.__sse}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    if (run.status !== 'running') {
      res.end();
      return true;
    }
    if (!run.clients) run.clients = new Set();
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
    if (!run || run.reserved) {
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
    if (run && run.reserved) {
      sendError(res, 409, '该运行是内部只读占位任务，不能手动取消');
      return true;
    }
    if (!run) {
      sendError(res, 404, '运行不存在');
      return true;
    }
    if (run.status !== 'running') {
      sendError(res, 409, '运行已经结束');
      return true;
    }
    if (run.isFleetLock || run.fleetCompare) {
      sendError(res, 409, '多机批量/对比占用锁不支持通过单机取消接口中断，请等待当前批次结束', { code: 'NOT_CANCELABLE' });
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
