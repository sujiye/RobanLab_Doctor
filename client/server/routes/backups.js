'use strict';

const codeRepairWorkflow = require('../../../workflow/code-repair-workflow.js');
const { readJson, sendError, sendJson } = require('../http/json.js');
const { getSession } = require('../sessions.js');
const { resolveCodeMode, makeCodeCtx, serverAllowedCodeRoots, codeReportDir } = require('../code/plans.js');
const { dataRel } = require('../paths.js');

async function handleBackups(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/code/rollback') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (body.confirm !== true) {
      sendError(res, 428, '执行回滚必须显式确认（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const mode = resolveCodeMode(body.mode, session);
    const ctx = makeCodeCtx(session, mode);
    const out = await codeRepairWorkflow.runRollback(ctx, {
      targetPath: body.targetPath,
      backupPath: body.backupPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session),
      pythonBin: body.pythonBin,
      confirm: true,
      reportDir: codeReportDir()
    });

    const hit = session.codeBackups.find((b) => b.backupPath === out.rollback.backupPath && b.targetPath === out.rollback.targetPath);
    if (hit) hit.rolledBackAt = out.rollback.rolledBackAt;

    sendJson(res, 200, {
      ok: true,
      rollback: out.rollback,
      reportPath: out.reportPath ? dataRel(out.reportPath) : null,
      logs: ctx._logs
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/code/backups') {
    const session = getSession(url.searchParams.get('sessionId'));
    const targetPath = url.searchParams.get('targetPath') || '';
    const items = targetPath
      ? session.codeBackups.filter((b) => b.targetPath === targetPath)
      : session.codeBackups;
    sendJson(res, 200, { ok: true, backups: items });
    return true;
  }
}

module.exports = { handleBackups };
