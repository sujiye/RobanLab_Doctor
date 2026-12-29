'use strict';

const path = require('path');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const { loadRulesInfo, listReports, listKb } = require('../artifacts.js');
const { anyActiveRun, listActiveRuns, activity, sessions } = require('../runtime.js');
const { sendJson } = require('../http/json.js');
const { VERSION, REPO, DATA_ROOT } = require('../config.js');
const { modelService } = require('../agent/service.js');

async function handleStatus(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/status') {
    const rules = loadRulesInfo();
    const reports = listReports();
    let kb = { summary: null };
    try { kb = listKb(); } catch (_) { /* ignore */ }
    const active = anyActiveRun();
    const activeList = listActiveRuns();
    sendJson(res, 200, {
      ok: true,
      version: VERSION,
      repo: path.basename(REPO),
      node: process.version,
      platform: process.platform,
      startedAt: activity.listenStartedAt,
      safety: {
        ok: rules.ok,
        path: rules.path,
        sha256: rules.sha256 || null,
        error: rules.error || null
      },
      counts: {
        reports: reports.length,
        kbCases: kb.summary ? kb.summary.cases : null,
        sessions: sessions.size,
        fleetRobots: fleetRegistry.list(DATA_ROOT).summary.total
      },
      model: modelService.status(),
      activeRun: active
        ? { id: active.id, label: active.label, status: active.status, startedAt: active.startedAt }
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
    });
    return true;
  }

  /* ------------------ SSH 密钥部署与实验室多机台账 API ------------------ */
}

module.exports = { handleStatus };
