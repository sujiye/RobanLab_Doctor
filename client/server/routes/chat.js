'use strict';

const fs = require('fs');
const path = require('path');
const { sendJson, readJson, sendError } = require('../http/json.js');
const { MAX_UPLOAD } = require('../config.js');
const { detectCompleteImageFormat } = require('../http/images.js');
const { modelService } = require('../agent/service.js');
const { activity, sessions } = require('../runtime.js');
const { dataPath, dataRel, within, redactIps } = require('../paths.js');

const EXT_TO_MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function resolveChatAttachments(rawAttachments) {
  if (!Array.isArray(rawAttachments) || !rawAttachments.length) return [];
  const uploadsDir = dataPath('diagnosis', 'images');
  let realUploadsDir;
  try {
    realUploadsDir = fs.realpathSync(uploadsDir);
  } catch (_) {
    throw Object.assign(new Error('附件图片目录尚未初始化'), { statusCode: 404, code: 'ATTACHMENT_NOT_FOUND' });
  }
  const resolved = [];
  const seen = new Set();
  for (const item of rawAttachments.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = String(item.path || '').trim();
    if (!rawPath || rawPath.includes('\0')) continue;
    const full = path.resolve(dataPath(), rawPath);
    if (!within(uploadsDir, full)) {
      throw Object.assign(new Error('附件路径超出允许的图片目录'), { statusCode: 400, code: 'INVALID_ATTACHMENT_PATH' });
    }
    let realFull;
    try {
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        throw Object.assign(new Error('附件路径不允许使用符号链接'), { statusCode: 400, code: 'INVALID_ATTACHMENT_PATH' });
      }
      realFull = fs.realpathSync(full);
    } catch (err) {
      if (err && err.code === 'INVALID_ATTACHMENT_PATH') throw err;
      throw Object.assign(new Error(`附件图片不存在：${path.basename(full)}`), { statusCode: 404, code: 'ATTACHMENT_NOT_FOUND' });
    }
    if (!within(realUploadsDir, realFull)) {
      throw Object.assign(new Error('附件真实路径超出允许的图片目录'), { statusCode: 400, code: 'INVALID_ATTACHMENT_PATH' });
    }
    const relPath = dataRel(realFull);
    if (seen.has(relPath)) continue;
    seen.add(relPath);
    let stat;
    try {
      stat = fs.statSync(realFull);
    } catch (_) {
      throw Object.assign(new Error(`附件图片不存在：${path.basename(realFull)}`), { statusCode: 404, code: 'ATTACHMENT_NOT_FOUND' });
    }
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_UPLOAD) {
      throw Object.assign(new Error('附件图片大小不合法'), { statusCode: 400, code: 'INVALID_ATTACHMENT_SIZE' });
    }
    const buffer = fs.readFileSync(realFull);
    const ext = detectCompleteImageFormat(buffer);
    if (!ext || !EXT_TO_MIME[ext]) {
      throw Object.assign(new Error('附件不是有效的 PNG / JPEG / WebP 图片'), { statusCode: 400, code: 'INVALID_ATTACHMENT_FORMAT' });
    }
    resolved.push({
      path: relPath,
      name: String(item.name || path.basename(realFull)).slice(0, 120),
      mediaType: EXT_TO_MIME[ext],
      dataBase64: buffer.toString('base64')
    });
  }
  return resolved;
}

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
    let resolvedAttachments = [];
    if (Array.isArray(body.attachments) && body.attachments.length > 0) {
      try {
        resolvedAttachments = resolveChatAttachments(body.attachments);
      } catch (err) {
        sendError(res, err.statusCode || 400, err.message || '附件校验失败', { code: err.code || 'INVALID_ATTACHMENT' });
        return true;
      }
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
    const baseCtx = body.context && typeof body.context === 'object' && !Array.isArray(body.context)
      ? body.context
      : {};
    const nextCtx = {
      ...baseCtx,
      ...(resolvedAttachments.length ? {
        turnImageCount: resolvedAttachments.length,
        turnImages: resolvedAttachments.map((a) => ({ path: a.path, name: a.name }))
      } : {})
    };
    if (chatSession) {
      body = {
        ...body,
        resolvedAttachments,
        context: {
          ...nextCtx,
          connected: (chatSession.robots || []).length > 0,
          robots: (chatSession.robots || []).map((r, i) => ({
            alias: r.alias || ('robot-' + (i + 1)),
            primary: i === 0,
            sshOk: r.sshOk === true
          }))
        }
      };
    } else {
      body = { ...body, resolvedAttachments, context: nextCtx };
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
