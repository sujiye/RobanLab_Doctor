'use strict';

const codeRepairWorkflow = require('../../../workflow/code-repair-workflow.js');
const { readJson, sendError, sendJson } = require('../http/json.js');
const { getSession } = require('../sessions.js');
const { resolveCodeMode, makeCodeCtx, serverAllowedCodeRoots, codeReportDir } = require('../code/plans.js');
const { dataRel } = require('../paths.js');
const { codeTarget, resolveSessionRobot } = require('../robots.js');
const { withRemoteDeviceLock } = require('../locks.js');

async function handleBackups(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/code/rollback') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (body.confirm !== true) {
      sendError(res, 428, '执行回滚必须显式确认（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const targetRobotHost = mode === 'remote' && robot ? robot.host : null;
    const reqTargetPath = body.targetPath ? String(body.targetPath).trim() : '';
    const reqBackupPath = body.backupPath ? String(body.backupPath).trim() : '';
    let targetPath = reqTargetPath;
    let backupPath = reqBackupPath;
    let matchedBackup = null;
    if (body.backupId) {
      matchedBackup = session.codeBackups.find((b) => b.id === String(body.backupId).trim()) || null;
      if (!matchedBackup) {
        sendError(res, 404, '未找到对应的备份记录', { code: 'BACKUP_NOT_FOUND' });
        return true;
      }
      if ((reqTargetPath && reqTargetPath !== matchedBackup.targetPath) ||
          (reqBackupPath && reqBackupPath !== matchedBackup.backupPath)) {
        sendError(res, 409, '回滚路径与指定备份记录不匹配，禁止覆盖路径', { code: 'BACKUP_MISMATCH' });
        return true;
      }
      targetPath = matchedBackup.targetPath;
      backupPath = matchedBackup.backupPath;
    } else if (reqBackupPath) {
      matchedBackup = session.codeBackups.find((b) =>
        b.mode === mode &&
        b.backupPath === reqBackupPath &&
        (!reqTargetPath || b.targetPath === reqTargetPath) &&
        (mode !== 'remote' || (b.host && targetRobotHost && b.host === targetRobotHost))
      ) || session.codeBackups.find((b) => b.backupPath === reqBackupPath && (!reqTargetPath || b.targetPath === reqTargetPath)) || null;
    }
    if (mode === 'remote') {
      if (!matchedBackup || matchedBackup.mode !== 'remote' || !matchedBackup.host) {
        sendError(res, 404, '未找到归属当前机器人的有效远端备份记录，拒绝回滚', { code: 'BACKUP_NOT_FOUND' });
        return true;
      }
      if (!robot || matchedBackup.host !== robot.host) {
        sendError(res, 409, '该备份记录属于另一台机器人，禁止在当前连接设备上回滚', { code: 'ROBOT_CHANGED' });
        return true;
      }
      targetPath = matchedBackup.targetPath;
      backupPath = matchedBackup.backupPath;
    }
    const doRollback = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runRollback(ctx, {
        targetPath,
        backupPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        pythonBin: body.pythonBin,
        confirm: true,
        reportDir: codeReportDir()
      });
      return { out, logs: ctx._logs };
    };
    const { out, logs } = mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码回滚', doRollback, { robot })
      : await doRollback();

    const hit = matchedBackup || session.codeBackups.find((b) =>
      b.backupPath === out.rollback.backupPath &&
      b.targetPath === out.rollback.targetPath &&
      (mode !== 'remote' || (b.host && b.host === targetRobotHost))
    );
    if (hit) hit.rolledBackAt = out.rollback.rolledBackAt;

    sendJson(res, 200, {
      ok: true,
      rollback: out.rollback,
      reportPath: out.reportPath ? dataRel(out.reportPath) : null,
      logs
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/code/backups') {
    const session = getSession(url.searchParams.get('sessionId'));
    const targetPath = url.searchParams.get('targetPath') || '';
    const robotSelector = url.searchParams.get('robot') || '';
    const curHost = session.robot ? session.robot.host : null;
    const filterHost = robotSelector ? resolveSessionRobot(session, robotSelector).host : curHost;
    let items = session.codeBackups.filter((b) => {
      if (b.mode === 'remote') return Boolean(filterHost && b.host && b.host === filterHost);
      return true;
    });
    if (targetPath) items = items.filter((b) => b.targetPath === targetPath);
    sendJson(res, 200, { ok: true, backups: items });
    return true;
  }
}

module.exports = { handleBackups };
