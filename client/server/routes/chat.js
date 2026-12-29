'use strict';

const { sendJson, readJson, sendError } = require('../http/json.js');
const { modelService } = require('../agent/service.js');
const { activity, sessions } = require('../runtime.js');
const { redactIps } = require('../paths.js');

async function handleChat(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/model') {
    sendJson(res, 200, { ok: true, model: modelService.status() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/model/config') {
    const body = await readJson(req);
    const model = modelService.configure(body);
    sendJson(res, 200, { ok: true, model });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/model/clear') {
    const model = modelService.clearKey();
    sendJson(res, 200, { ok: true, model });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/model/test') {
    try {
      const test = await modelService.testConnection();
      sendJson(res, 200, { ok: true, test, model: modelService.status() });
    } catch (error) {
      sendError(res, error.status || 502, error.message || '模型测试失败', { code: error.code });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/chat') {
    let body = await readJson(req, 512 * 1024);
    const modelStatus = modelService.status();
    if (!modelStatus.configured) {
      sendError(res, 428, '模型未配置：请先在客户端填写 API Key', { code: 'MODEL_NOT_CONFIGURED' });
      return true;
    }
    if (activity.activeModelChats >= 2) {
      sendError(res, 429, '同时进行的模型对话过多，请等上一轮结束', { code: 'MODEL_BUSY' });
      return true;
    }
    activity.activeModelChats += 1;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders?.();

    let closed = false;
    let heartbeat = null;
    const sendEvent = (event) => {
      if (closed || res.writableEnded) return;
      try {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch (_) {
        closed = true;
      }
    };
    const controller = new AbortController();
    const closeUpstream = () => {
      if (!finished) {
        try { controller.abort(); } catch (_) { /* ignore */ }
      }
    };
    let finished = false;
    res.on('close', () => {
      closed = true;
      if (!finished) closeUpstream();
    });
    heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      try { res.write(': ping\n\n'); } catch (_) { closed = true; }
    }, 15000);
    heartbeat.unref?.();

    // 服务端注入会话已连接机器人别名（不含地址），供模型按别名分机排查；
    // 用户消息 IP 做脱敏纵深防御（与 Web/Windows 客户端一致）。
    const chatSession = body.sessionId ? sessions.get(body.sessionId) : null;
    if (chatSession) {
      const baseContext = body.context && typeof body.context === 'object' && !Array.isArray(body.context)
        ? body.context
        : {};
      body = {
        ...body,
        context: {
          ...baseContext,
          connected: (chatSession.robots || []).length > 0,
          robots: (chatSession.robots || []).map((r, i) => ({
            alias: r.alias || ('robot-' + (i + 1)),
            primary: i === 0,
            sshOk: r.sshOk === true
          }))
        }
      };
    }
    if (Array.isArray(body.messages)) {
      body = {
        ...body,
        messages: body.messages.map((message) => (
          message && typeof message === 'object' && !Array.isArray(message)
            ? { ...message, content: redactIps(message.content) }
            : message
        ))
      };
    }

    let result = null;
    let failure = null;
    try {
      result = await modelService.streamChat({ body, send: sendEvent, signal: controller.signal });
    } catch (error) {
      failure = error;
      if (!closed && !controller.signal.aborted) {
        sendEvent({
          type: 'error',
          message: error && error.message ? error.message : '模型调用失败',
          code: (error && error.code) || 'MODEL_ERROR'
        });
      }
    } finally {
      finished = true;
      clearInterval(heartbeat);
      activity.activeModelChats = Math.max(0, activity.activeModelChats - 1);
      if (!closed && !res.writableEnded) {
        if (failure) {
          sendEvent({ type: 'done', ok: false, error: true, model: modelStatus.model });
        } else {
          sendEvent({
            type: 'done',
            ok: !result || result.ok !== false,
            model: modelStatus.model,
            stopReason: result ? result.stopReason : null,
            usage: result ? result.usage : null,
            durationMs: result ? result.durationMs : null
          });
        }
        try { res.end(); } catch (_) { /* ignore */ }
      }
    }
    return true;
  }
}

module.exports = { handleChat };
