'use strict';

const { createFleetCompare } = require('../../../workflow/fleet-compare.js');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const { groupLock, operations, fleetMarkdown } = require('../../../workflow/fleet-operations.js');
const fs = require('fs');
const path = require('path');
const acceptanceReport = require('../../../skills/acceptance-report.js');
const { DATA_ROOT, MAX_CONCURRENT_RUNS, KB_ROOT } = require('../config.js');
const { runs, activeRunsByKey, activity, notifyRunSlot } = require('../runtime.js');
const { sendError, readJson, sendJson } = require('../http/json.js');
const { dataPath, redactIps, dataRel } = require('../paths.js');
const { invalidateStaleRobotAcrossSessions } = require('../sessions.js');
const { clearRemoteCodePlans } = require('../code/plans.js');

const fleetCompare = createFleetCompare({
  list: () => fleetRegistry.list(DATA_ROOT).robots.map(fleetRegistry.validateRobotEntry),
  lock: groupLock({ runs, activeRunsByKey, maxRuns: MAX_CONCURRENT_RUNS,
    motionBusy: () => activity.motionBusy, notifyRunSlot }),
  ...operations(require('../../../skills'), KB_ROOT)
});

async function handleFleet(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && ['/api/fleet/compare', '/api/fleet/compare/repair'].includes(pathname)) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      sendError(res, 415, '请使用 JSON 请求');
      return true;
    }
    const body = await readJson(req, 16384);
    if (!body || (body.password !== undefined &&
        (typeof body.password !== 'string' || body.password.length > 256))) {
      sendError(res, 400, '请求或临时密码格式错误');
      return true;
    }
    const result = pathname.endsWith('/repair')
      ? await fleetCompare.repair(body, () => !res.destroyed)
      : await fleetCompare.preview(body);
    try {
      const dir = dataPath('reports', 'fleet');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, (result.matrix ? 'compare-' : 'repair-') + result.comparisonId + '.md');
      fs.writeFileSync(file, redactIps(fleetMarkdown(result)), { flag: 'wx' });
      result.reportPath = dataRel(file);
    } catch {
      result.reportWarning = '本地报告未保存，请检查数据目录。';
    }
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fleet') {
    sendJson(res, 200, { ok: true, ...fleetRegistry.list(DATA_ROOT) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/robot') {
    const body = await readJson(req);
    const entry = fleetRegistry.validateRobotEntry(body);
    const previous = fleetRegistry.get(DATA_ROOT, entry.id);
    if (body.createOnly && (previous || fleetRegistry.findByHost(DATA_ROOT, entry.host))) {
      sendError(res, 409, '编号或地址已经登记，请刷新台账');
      return true;
    }
    if (activity.motionBusy || [entry.host, previous?.host].some(host => host && activeRunsByKey.has('host:' + host))) {
      sendError(res, 409, '运动测试或任务进行中，不能修改该设备', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    // 普通台账编辑不允许直接改写或清空已验证的主机密钥指纹与核验时间。
    const sanitizedBody = { ...body };
    delete sanitizedBody.hostKeyFingerprint;
    delete sanitizedBody.lastVerifiedAt;
    const robot = fleetRegistry.upsert(DATA_ROOT, sanitizedBody);
    if (previous && previous.host && previous.host !== robot.host) {
      invalidateStaleRobotAcrossSessions(null, robot.id, previous.host, clearRemoteCodePlans);
    }
    const syncedRobot = acceptanceReport.syncRobotMotionSummary(DATA_ROOT, robot.id, {
      refreshReport: Boolean(robot.lastMotion && robot.lastMotion.reportPath)
    }) || robot;
    sendJson(res, 200, { ok: true, robot: syncedRobot, fleet: fleetRegistry.list(DATA_ROOT) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/robot/manual-pass') {
    const body = await readJson(req);
    const robotId = String(body.robotId || body.id || '').trim();
    if (!robotId) {
      sendError(res, 400, '缺少机器人编号 robotId');
      return true;
    }
    const existingRobot = fleetRegistry.get(DATA_ROOT, robotId);
    if (!existingRobot) {
      sendError(res, 404, `台账中不存在机器人编号：${robotId}`, { code: 'ROBOT_NOT_FOUND' });
      return true;
    }
    if (activity.motionBusy || activeRunsByKey.has('host:' + existingRobot.host)) {
      sendError(res, 409, '运动测试或任务进行中，不能调整该设备关节状态', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    if (body.passJointIds !== undefined && !Array.isArray(body.passJointIds)) {
      sendError(res, 400, 'passJointIds 必须是 1–22 整数数组');
      return true;
    }
    if (body.revokeJointIds !== undefined && !Array.isArray(body.revokeJointIds)) {
      sendError(res, 400, 'revokeJointIds 必须是 1–22 整数数组');
      return true;
    }
    const passRaw = Array.isArray(body.passJointIds) ? body.passJointIds : [];
    const revokeRaw = Array.isArray(body.revokeJointIds) ? body.revokeJointIds : [];
    const revokeNumSet = new Set(revokeRaw.map(Number));
    if (passRaw.some((x) => revokeNumSet.has(Number(x)))) {
      sendError(res, 400, '同一关节不能同时人工确认通过和撤销');
      return true;
    }
    const out = acceptanceReport.recordManualJointPass(DATA_ROOT, {
      robotId,
      passJointIds: passRaw,
      revokeJointIds: revokeRaw,
      note: typeof body.note === 'string' ? body.note : ''
    });
    sendJson(res, 200, {
      ok: true,
      robot: out.robot,
      passedJointIds: out.passedJointIds,
      revokedJointIds: out.revokedJointIds,
      fleet: fleetRegistry.list(DATA_ROOT)
    });
    return true;
  }

  if (req.method === 'DELETE' && pathname === '/api/fleet/robot') {
    const id = (url.searchParams.get('id') || '').trim();
    if (!id) {
      sendError(res, 400, '缺少机器人编号 id');
      return true;
    }
    const existingRobot = fleetRegistry.get(DATA_ROOT, id);
    if (activity.motionBusy || (existingRobot && activeRunsByKey.has('host:' + existingRobot.host))) {
      sendError(res, 409, '运动测试或任务进行中，不能删除该设备', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    if (url.searchParams.get('onlyUntouchedConnected') === '1' && existingRobot) {
      const untouchedConnected = existingRobot.source === 'connected'
        && !existingRobot.lastSelfcheck
        && !existingRobot.lastMotion
        && !existingRobot.notes
        && !existingRobot.manualFaultNote
        && !existingRobot.model
        && !(Array.isArray(existingRobot.disabledJointIds) && existingRobot.disabledJointIds.length > 0);
      if (!untouchedConnected) {
        sendJson(res, 200, { ok: true, skipped: true, fleet: fleetRegistry.list(DATA_ROOT) });
        return true;
      }
    }
    const removed = fleetRegistry.remove(DATA_ROOT, id);
    if (!removed) {
      sendError(res, 404, '台账中不存在该机器人编号');
      return true;
    }
    sendJson(res, 200, { ok: true, removedId: id, fleet: fleetRegistry.list(DATA_ROOT) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fleet/report') {
    const robotId = (url.searchParams.get('robotId') || url.searchParams.get('id') || '').trim();
    if (!robotId) {
      sendError(res, 400, '缺少机器人编号 robotId');
      return true;
    }
    const latest = acceptanceReport.getLatestAcceptanceReport(DATA_ROOT, robotId);
    if (!latest) {
      sendError(res, 404, '尚未生成该机器人的单机综合验收报告', { code: 'REPORT_NOT_FOUND' });
      return true;
    }
    sendJson(res, 200, { ok: true, ...latest });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/report') {
    const body = await readJson(req);
    const robotId = String(body.robotId || body.id || '').trim();
    if (!robotId) {
      sendError(res, 400, '缺少机器人编号 robotId');
      return true;
    }
    const generated = acceptanceReport.generateAcceptanceReport(DATA_ROOT, {
      robotId,
      inspectionId: body.inspectionId || null,
      supportMode: body.supportMode || 'ground_then_suspended'
    });
    sendJson(res, 200, {
      ok: true,
      robotId: generated.robotId,
      host: generated.host,
      overallStatus: generated.overallStatus,
      recommendation: generated.recommendation,
      reportPath: generated.reportPath,
      motionSummary: generated.motionSummary,
      markdown: generated.markdown,
      fleet: fleetRegistry.list(DATA_ROOT)
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fleet/export') {
    const format = (url.searchParams.get('format') || 'md').toLowerCase();
    if (format === 'csv') {
      const csv = fleetRegistry.exportLedgerCsv(DATA_ROOT);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="roban-fleet-ledger.csv"',
        'Cache-Control': 'no-store'
      });
      res.end(csv);
      return true;
    }
    const markdown = fleetRegistry.exportLedgerMarkdown(DATA_ROOT);
    sendJson(res, 200, { ok: true, format: 'md', markdown });
    return true;
  }
}

module.exports = { handleFleet };
