'use strict';

const robotRead = require('../../../skills/robot-read.js');
const { readJson, sendError, sendJson } = require('../http/json.js');
const { getSession } = require('../sessions.js');
const { makeCodeCtx } = require('../code/plans.js');

async function handleRobot(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/robot/exec') {
    // 高危 SSH 命令的人工确认入口：只有用户在确认弹窗里勾选并点击后才 confirm=true。
    const body = await readJson(req, 256 * 1024);
    const session = getSession(body.sessionId);
    if (body.confirm !== true) {
      sendError(res, 428, '执行高危命令必须由用户在确认弹窗中明确批准（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const command = String(body.command || '').trim();
    if (!command) {
      sendError(res, 400, '缺少 command', { code: 'INVALID_COMMAND' });
      return true;
    }
    if (!session.robot) {
      sendError(res, 409, '当前会话尚未连接机器人', { code: 'ROBOT_NOT_CONNECTED' });
      return true;
    }
    const ctx = makeCodeCtx(session, 'remote');
    try {
      const out = await robotRead.run(ctx, {
        command,
        timeoutMs: body.timeoutMs,
        approved: true
      });
      if (out && out.blocked) {
        sendError(res, 403, (out.reasons && out.reasons[0]) || 'ATTENTION 规则禁止该操作', {
          code: out.code || 'ATTENTION_FORBIDDEN',
          reasons: out.reasons || []
        });
        return true;
      }
      sendJson(res, 200, { ok: true, exec: out, logs: ctx._logs });
    } catch (error) {
      sendError(res, error.statusCode || 502, error.message || '命令执行失败', { code: error.code || 'SSH_EXEC_FAILED' });
    }
    return true;
  }
}

module.exports = { handleRobot };
