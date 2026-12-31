'use strict';

const fleetRegistry = require('../../../skills/fleet-registry.js');
const acceptanceReport = require('../../../skills/acceptance-report.js');
const { safeId } = require('../../../skills/inspection/history.js');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { TASKS: WORKFLOW_TASKS, runTask: runWorkflowTask } = require('../../../workflow/workflow.js');
const { fleetBatches, activity, activeRunsByKey, waitForRunSlot, runs, notifyRunSlot } = require('../runtime.js');
const { sendError, sendJson, readJson } = require('../http/json.js');
const { DATA_ROOT, MAX_CONCURRENT_RUNS, KB_ROOT } = require('../config.js');
const { nowIso, dataPath, dataRel } = require('../paths.js');
const { classifySelfcheckStatus } = require('../locks.js');

async function handleBatch(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname.startsWith('/api/fleet/batch/')) {
    const batchId = decodeURIComponent(pathname.slice('/api/fleet/batch/'.length));
    const batch = fleetBatches.get(batchId);
    if (!batch) {
      sendError(res, 404, '批量体检任务不存在或已过期');
      return true;
    }
    sendJson(res, 200, { ok: true, batch });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fleet/selfcheck') {
    const body = await readJson(req);
    if (activity.motionBusy) {
      sendError(res, 409, '正在执行物理运动测试，暂不启动批量体检', { code: 'RUN_IN_PROGRESS' });
      return true;
    }
    const allRobots = fleetRegistry.list(DATA_ROOT).robots;
    let requestedIds = null;
    if (body.robotIds !== undefined) {
      if (!Array.isArray(body.robotIds) || !body.robotIds.length ||
          body.robotIds.some((id) => typeof id !== 'string' || !id.trim())) {
        sendError(res, 400, 'robotIds 必须是非空字符串数组；不传该字段则体检全部台账设备');
        return true;
      }
      requestedIds = new Set(body.robotIds.map((id) => id.trim()));
    }
    const targets = requestedIds ? allRobots.filter((r) => requestedIds.has(r.id)) : allRobots;
    if (!targets.length) {
      sendError(res, 400, '没有可体检的目标机器人，请先在实验室台账中登记设备');
      return true;
    }
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENT_RUNS, Number(body.concurrency) || 4));
    const preserveRobotIdentity = body.preserveRobotIdentity !== false;
    let batchPassword = body.password ? String(body.password).slice(0, 256) : null;
    const batchId = crypto.randomUUID();
    const batch = {
      id: batchId,
      status: 'running',
      startedAt: nowIso(),
      finishedAt: null,
      concurrency,
      total: targets.length,
      completed: 0,
      items: targets.map((t) => ({
        id: t.id,
        name: t.name,
        host: t.host,
        status: 'pending',
        summary: null,
        reportPath: null,
        error: null
      }))
    };
    fleetBatches.set(batchId, batch);
    if (fleetBatches.size > 20) fleetBatches.delete(fleetBatches.keys().next().value);

    // 异步按 IP 分锁并严格受全局并发上限约束，跑只读自检 + 官方基线 + 单机报告
    (async () => {
      let cursor = 0;
      async function worker() {
        while (cursor < targets.length) {
          const idx = cursor++;
          const target = targets[idx];
          const item = batch.items[idx];
          const latestBefore = fleetRegistry.get(DATA_ROOT, target.id);
          if (!latestBefore || latestBefore.host !== target.host) {
            item.status = 'skipped_changed';
            item.error = '设备台账在排队期间已删除或地址已变更，本次跳过';
            batch.completed += 1;
            continue;
          }
          const lockKey = `host:${target.host}`;
          while (!activity.motionBusy && !activeRunsByKey.has(lockKey) && activeRunsByKey.size >= MAX_CONCURRENT_RUNS) {
            await waitForRunSlot();
          }
          const latestAfterWait = fleetRegistry.get(DATA_ROOT, target.id);
          if (!latestAfterWait || latestAfterWait.host !== target.host) {
            item.status = 'skipped_changed';
            item.error = '设备台账在等待槽位期间已删除或地址已变更，本次跳过';
            batch.completed += 1;
            continue;
          }
          if (activity.motionBusy || activeRunsByKey.has(lockKey)) {
            item.status = 'skipped_busy';
            item.error = activity.motionBusy ? '正在执行物理运动测试，本次跳过' : '该机器人正在执行其他任务，本次跳过';
            batch.completed += 1;
            continue;
          }
          const runId = `fleet-${batchId.slice(0, 8)}-${idx}`;
          const pseudoRun = { id: runId, lockKey, label: `批量体检 · ${target.id}`, status: 'running', isFleetLock: true, robot: { host: target.host }, startedAt: Date.now(), events: [], clients: new Set() };
          runs.set(runId, pseudoRun);
          activeRunsByKey.set(lockKey, runId);
          item.status = 'running';
          try {
            const ctx = {
              log: () => {},
              fs,
              remote: {
                host: target.host,
                user: latestAfterWait.user || 'lemon',
                port: latestAfterWait.port || 22,
                proxy: latestAfterWait.proxy || undefined,
                password: batchPassword || undefined
              },
              robotId: target.id,
              preserveRobotIdentity,
              reportDir: dataPath('reports', 'fleet', 'selfcheck'),
              kbDir: KB_ROOT
            };
            const out = await runWorkflowTask(ctx, WORKFLOW_TASKS['roban-selfcheck'], { until: 'report' });
            const st = out.state || {};
            const sum = st.summary || { ok: 0, warn: 0, fail: 0, unknown: 0 };
            const sshOk = st.probe && st.probe.sshOk === true;
            const cls = classifySelfcheckStatus(sshOk, sum, st.checks || []);
            const status = cls.status;
            let rawSelfcheckPath = st.report && st.report.path ? st.report.path : null;
            let repPath = rawSelfcheckPath ? dataRel(rawSelfcheckPath) : null;
            const latestNow = fleetRegistry.get(DATA_ROOT, target.id);
            if (!latestNow || latestNow.host !== target.host) {
              if (rawSelfcheckPath) {
                try { fs.unlinkSync(rawSelfcheckPath); } catch (_) { /* ignore */ }
              }
              item.status = 'skipped_changed';
              item.summary = null;
              item.reportPath = null;
              item.error = '设备台账在执行期间已删除或地址已变更，结果已作废';
            } else {
              if (rawSelfcheckPath && fs.existsSync(rawSelfcheckPath)) {
                const selfcheckDir = dataPath('reports', 'fleet', 'selfcheck');
                fs.mkdirSync(selfcheckDir, { recursive: true });
                const fixedSelfcheck = path.join(selfcheckDir, `${safeId(target.id)}.md`);
                try {
                  if (path.resolve(rawSelfcheckPath) !== path.resolve(fixedSelfcheck)) {
                    fs.renameSync(rawSelfcheckPath, fixedSelfcheck);
                  }
                  repPath = dataRel(fixedSelfcheck);
                } catch (_) {
                  repPath = dataRel(rawSelfcheckPath);
                }
              }
              fleetRegistry.updateSelfcheck(DATA_ROOT, target.id, {
                status,
                criticalUnknown: cls.criticalUnknown,
                criticalUnknownIds: cls.criticalUnknownIds,
                hostname: (st.probe && st.probe.host) || null,
                robotModel: (st.probe && st.probe.robotModel) || null,
                summary: sum,
                reportPath: repPath,
                error: sshOk ? null : 'SSH 不可达'
              });
              let acceptancePath = repPath;
              try {
                const generated = acceptanceReport.generateAcceptanceReport(DATA_ROOT, { robotId: target.id, preserveRobotIdentity });
                if (generated && generated.reportPath) acceptancePath = generated.reportPath;
              } catch (_) { /* keep selfcheck reportPath fallback */ }
              item.status = status;
              item.summary = sum;
              item.reportPath = acceptancePath;
            }
          } catch (err) {
            const latestNow = fleetRegistry.get(DATA_ROOT, target.id);
            if (!latestNow || latestNow.host !== target.host) {
              item.status = 'skipped_changed';
              item.summary = null;
              item.reportPath = null;
              item.error = '设备台账在执行期间已删除或地址已变更，结果已作废';
            } else {
              item.status = 'error';
              item.error = err.message;
              fleetRegistry.updateSelfcheck(DATA_ROOT, target.id, {
                status: 'unreachable',
                error: err.message
              });
              try {
                const generated = acceptanceReport.generateAcceptanceReport(DATA_ROOT, { robotId: target.id, preserveRobotIdentity });
                if (generated && generated.reportPath) item.reportPath = generated.reportPath;
              } catch (_) { /* ignore */ }
            }
          } finally {
            pseudoRun.status = 'completed';
            if (activeRunsByKey.get(lockKey) === runId) {
              activeRunsByKey.delete(lockKey);
              notifyRunSlot();
            }
            runs.delete(runId);
            batch.completed += 1;
          }
        }
      }
      try {
        await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
        batch.status = 'completed';
        batch.finishedAt = nowIso();
      } finally {
        batchPassword = null;
      }
    })().catch((err) => {
      batchPassword = null;
      batch.status = 'failed';
      batch.error = err.message;
      batch.finishedAt = nowIso();
    });

    sendJson(res, 202, { ok: true, batchId, batch });
    return true;
  }
}

module.exports = { handleBatch };
