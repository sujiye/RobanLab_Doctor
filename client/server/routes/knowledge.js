'use strict';

const knowledgeTelemetry = require('../../../skills/knowledge-telemetry.js');
const knowledgeEngine = require('../../../skills/knowledge-engine.js');
const { loadRulesInfo, listKb } = require('../artifacts.js');
const { sendJson, sendError } = require('../http/json.js');
const { KB_ROOT } = require('../config.js');

async function handleKnowledge(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/attention') {
    const rules = loadRulesInfo();
    sendJson(res, rules.ok ? 200 : 500, rules);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/kb') {
    sendJson(res, 200, { ok: true, ...listKb() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/heatmap') {
    const daysRaw = url.searchParams.get('days');
    const limitRaw = url.searchParams.get('limit');
    const callerRaw = url.searchParams.get('caller') || '';
    const callerGroupRaw = String(url.searchParams.get('callerGroup') || '').trim().toLowerCase();
    const scopeRaw = String(url.searchParams.get('scope') || '').trim().toLowerCase();
    const layerRaw = String(url.searchParams.get('layer') || '').trim().toUpperCase();
    const days = daysRaw != null && daysRaw !== '' ? Number(daysRaw) : null;
    const limit = limitRaw != null && limitRaw !== '' ? Number(limitRaw) : 50;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      sendError(res, 400, 'days 参数必须为 1–3650 之间的正整数');
      return true;
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      sendError(res, 400, 'limit 参数必须为 1–200 之间的正整数');
      return true;
    }
    if (layerRaw && !['K1', 'K2', 'K3', 'K4'].includes(layerRaw)) {
      sendError(res, 400, 'layer 参数仅支持 K1、K2、K3 或 K4');
      return true;
    }
    if (callerGroupRaw && !['all', 'chat', 'diagnostic'].includes(callerGroupRaw)) {
      sendError(res, 400, 'callerGroup 参数仅支持 all、chat 或 diagnostic');
      return true;
    }
    if (scopeRaw && !['all', 'course'].includes(scopeRaw)) {
      sendError(res, 400, 'scope 参数仅支持 all 或 course');
      return true;
    }
    const heatmap = knowledgeTelemetry.buildHeatmap({
      kbDir: KB_ROOT,
      days,
      caller: callerRaw || undefined,
      callerGroup: callerGroupRaw && callerGroupRaw !== 'all' ? callerGroupRaw : undefined,
      scope: scopeRaw || undefined,
      layer: layerRaw || undefined,
      limit
    });
    sendJson(res, 200, { ok: true, ...heatmap });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/search') {
    const q = String(url.searchParams.get('q') || url.searchParams.get('query') || '').trim();
    if (!q) {
      sendError(res, 400, '缺少检索关键词参数 q');
      return true;
    }
    if (q.length > 500) {
      sendError(res, 400, '检索关键词长度不能超过 500 字符');
      return true;
    }
    const layersRaw = String(url.searchParams.get('layers') || '').trim();
    let layersList;
    if (layersRaw) {
      layersList = layersRaw.split(/[\s,]+/).filter(Boolean).map((s) => s.toUpperCase());
      if (!layersList.length || layersList.some((l) => !['K1', 'K2', 'K3', 'K4'].includes(l))) {
        sendError(res, 400, 'layers 参数仅支持 K1、K2、K3、K4 的逗号组合');
        return true;
      }
    }
    const doc = url.searchParams.get('doc') || '';
    const domain = url.searchParams.get('domain') || '';
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw != null && limitRaw !== '' ? Number(limitRaw) : 6;
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
      sendError(res, 400, 'limit 参数必须为 1–25 之间的正整数');
      return true;
    }
    const includeProjectDocs = url.searchParams.get('includeProjectDocs') !== '0';
    const recordTelemetry = url.searchParams.get('recordTelemetry') !== '0';
    const result = knowledgeEngine.searchKnowledge(q, {
      layers: layersList,
      doc,
      domain: domain || undefined,
      limit,
      includeProjectDocs,
      recordTelemetry,
      caller: 'api_search',
      kbDir: KB_ROOT
    });
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/catalog') {
    const scopeRaw = String(url.searchParams.get('scope') || '').trim().toLowerCase();
    if (scopeRaw && !['all', 'course'].includes(scopeRaw)) {
      sendError(res, 400, 'scope 参数仅支持 all 或 course');
      return true;
    }
    sendJson(res, 200, { ok: true, ...knowledgeEngine.getCatalog({ kbDir: KB_ROOT, scope: scopeRaw || undefined }) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge/item') {
    const layer = String(url.searchParams.get('layer') || '').trim().toUpperCase();
    const id = String(url.searchParams.get('id') || '').trim();
    const sourceKind = String(url.searchParams.get('sourceKind') || '').trim();
    const pageRaw = url.searchParams.get('page');
    const courseOnly = url.searchParams.get('courseOnly') === '1' || url.searchParams.get('scope') === 'course';
    let page = null;
    if (pageRaw != null && pageRaw !== '') {
      if (String(pageRaw).toLowerCase() === 'all') {
        page = 'all';
      } else {
        const p = Number(pageRaw);
        if (!Number.isInteger(p) || p < 1 || p > 2000) {
          sendError(res, 400, 'page 参数必须为正整数或 all');
          return true;
        }
        page = p;
      }
    }
    const item = knowledgeEngine.readKnowledgeItem({
      layer,
      id,
      sourceKind,
      page,
      kbDir: KB_ROOT,
      courseOnly
    });
    if (!item.ok) {
      sendError(res, item.statusCode || 404, item.error || '未找到知识条目');
      return true;
    }
    sendJson(res, 200, item);
    return true;
  }
}

module.exports = { handleKnowledge };
