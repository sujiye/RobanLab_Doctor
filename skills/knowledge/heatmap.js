'use strict';

const { readUsageEventsMeta, MAX_TAIL_BYTES, MAX_READ_EVENTS } = require('./events.js');
const { LAYERS, DOMAINS, DOMAIN_MAP } = require('./domains.js');

/**
 * 构建知识库调用热力图统计（对齐《收尾分工与验收基准.md》§3.4.3）：
 *   - 按 (layer, requestId) 统计真实检索请求次数与命中率（消除单次多引用导致的重复计数）；
 *   - 单独统计真实文档引用次数（citations），并把 manuals:miss / kb:miss 等未命中占位符排除出条目排行；
 *   - axes.rows（知识层 K1–K4）× axes.cols（9 个故障域/部件）
 *   - matrix / itemRows / itemMatrix / layerSummary / topItems / recentCitations / totals / coverage
 */
function buildHeatmap(opts = {}) {
  const { events, truncated, fileBytes, eventsScanned } = readUsageEventsMeta(opts);
  const recentLimit = Math.max(1, Math.min(200, Number(opts.limit) || 50));

  // 1) 层 × 域 聚合（请求级去重 + 真实引用计数）
  const cellMap = new Map();
  const layerStats = new Map();
  const itemMap = new Map();

  for (const layer of LAYERS) {
    layerStats.set(layer.id, {
      layer: layer.id,
      label: layer.label,
      shortLabel: layer.shortLabel,
      requests: new Map(), // reqKey -> { hit: boolean }
      citations: 0,
      targets: new Set()
    });
    for (const dom of DOMAINS) {
      cellMap.set(`${layer.id}::${dom.id}`, {
        rowId: layer.id,
        rowLabel: layer.label,
        layer: layer.id,
        colId: dom.id,
        colLabel: dom.label,
        requests: new Map(), // reqKey -> { hit: boolean }
        citations: 0,
        targets: new Map()
      });
    }
  }

  const globalRequests = new Map(); // `${layer}::${reqKey}` -> { hit: boolean }
  let totalCitations = 0;
  const uniqueTargets = new Set();

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const reqKey = ev.requestId ? `${ev.layer}::${ev.requestId}` : `legacy::${ev.layer}::${i}`;
    const isRealCitation = Boolean(ev.hit && !ev.isPlaceholder);

    const gPrev = globalRequests.get(reqKey);
    if (!gPrev) globalRequests.set(reqKey, { hit: isRealCitation });
    else if (isRealCitation) gPrev.hit = true;

    const ls = layerStats.get(ev.layer);
    if (ls) {
      const lPrev = ls.requests.get(reqKey);
      if (!lPrev) ls.requests.set(reqKey, { hit: isRealCitation });
      else if (isRealCitation) lPrev.hit = true;
      if (isRealCitation) {
        ls.citations += 1;
        ls.targets.add(ev.targetId);
      }
    }

    const cell = cellMap.get(`${ev.layer}::${ev.domain}`);
    if (cell) {
      const cPrev = cell.requests.get(reqKey);
      if (!cPrev) cell.requests.set(reqKey, { hit: isRealCitation });
      else if (isRealCitation) cPrev.hit = true;

      if (isRealCitation) {
        cell.citations += 1;
        const tEntry = cell.targets.get(ev.targetId) || {
          targetId: ev.targetId,
          targetTitle: ev.targetTitle,
          sourceKind: ev.sourceKind,
          calls: 0,
          hits: 0,
          pages: new Set()
        };
        tEntry.calls += 1;
        tEntry.hits += 1;
        if (ev.page != null) tEntry.pages.add(ev.page);
        cell.targets.set(ev.targetId, tEntry);
      }
    }

    if (!isRealCitation) continue;

    totalCitations += 1;
    const itemKey = `${ev.layer}::${ev.targetId}`;
    uniqueTargets.add(itemKey);

    let item = itemMap.get(itemKey);
    if (!item) {
      item = {
        id: ev.targetId,
        title: ev.targetTitle,
        layer: ev.layer,
        sourceKind: ev.sourceKind,
        calls: 0,
        hits: 0,
        domains: new Map(),
        pages: new Set(),
        lastUsedAt: ev.ts
      };
      itemMap.set(itemKey, item);
    }
    item.calls += 1;
    item.hits += 1;
    if (ev.ts && (!item.lastUsedAt || ev.ts > item.lastUsedAt)) item.lastUsedAt = ev.ts;
    if (ev.page != null) item.pages.add(ev.page);
    const dStat = item.domains.get(ev.domain) || { calls: 0, hits: 0, pages: new Set() };
    dStat.calls += 1;
    dStat.hits += 1;
    if (ev.page != null) dStat.pages.add(ev.page);
    item.domains.set(ev.domain, dStat);
  }

  let totalCalls = 0;
  let totalHits = 0;
  for (const r of globalRequests.values()) {
    totalCalls += 1;
    if (r.hit) totalHits += 1;
  }

  let maxCellCalls = 0;
  for (const cell of cellMap.values()) {
    const reqCount = cell.requests.size;
    if (reqCount > maxCellCalls) maxCellCalls = reqCount;
  }

  const matrix = [];
  for (const layer of LAYERS) {
    for (const dom of DOMAINS) {
      const cell = cellMap.get(`${layer.id}::${dom.id}`);
      let cellCalls = 0;
      let cellHits = 0;
      for (const r of cell.requests.values()) {
        cellCalls += 1;
        if (r.hit) cellHits += 1;
      }
      const topCitations = [...cell.targets.values()]
        .sort((a, b) => b.calls - a.calls || a.targetId.localeCompare(b.targetId))
        .slice(0, 5)
        .map((t) => ({
          targetId: t.targetId,
          targetTitle: t.targetTitle,
          sourceKind: t.sourceKind,
          calls: t.calls,
          hits: t.hits,
          pages: [...t.pages].sort((a, b) => a - b).slice(0, 10)
        }));
      matrix.push({
        rowId: cell.rowId,
        rowLabel: cell.rowLabel,
        layer: cell.layer,
        colId: cell.colId,
        colLabel: cell.colLabel,
        calls: cellCalls,
        hits: cellHits,
        citations: cell.citations,
        hitRate: cellCalls ? Math.round((cellHits / cellCalls) * 1000) / 10 : null,
        intensity: maxCellCalls > 0 ? Number((cellCalls / maxCellCalls).toFixed(3)) : 0,
        topCitations
      });
    }
  }

  const topItems = [...itemMap.values()]
    .sort((a, b) => b.calls - a.calls || String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || '')))
    .slice(0, 20)
    .map((item) => ({
      id: item.id,
      title: item.title,
      layer: item.layer,
      sourceKind: item.sourceKind,
      calls: item.calls,
      hits: item.hits,
      hitRate: item.calls ? Math.round((item.hits / item.calls) * 1000) / 10 : null,
      domains: [...item.domains.entries()]
        .sort((a, b) => b[1].calls - a[1].calls)
        .map(([colId, stat]) => ({ colId, colLabel: DOMAIN_MAP.get(colId)?.label || colId, calls: stat.calls, hits: stat.hits })),
      pages: [...item.pages].sort((a, b) => a - b).slice(0, 12),
      lastUsedAt: item.lastUsedAt
    }));

  const itemRows = topItems.slice(0, 12).map((it) => ({
    id: `${it.layer}::${it.id}`,
    targetId: it.id,
    label: it.title,
    layer: it.layer,
    sourceKind: it.sourceKind,
    calls: it.calls
  }));

  let maxItemCellCalls = 0;
  for (const row of itemRows) {
    const rawItem = itemMap.get(row.id);
    if (!rawItem) continue;
    for (const stat of rawItem.domains.values()) {
      if (stat.calls > maxItemCellCalls) maxItemCellCalls = stat.calls;
    }
  }

  const itemMatrix = [];
  for (const row of itemRows) {
    const rawItem = itemMap.get(row.id);
    if (!rawItem) continue;
    for (const [colId, stat] of rawItem.domains.entries()) {
      itemMatrix.push({
        rowId: row.id,
        targetId: row.targetId,
        targetTitle: row.label,
        layer: row.layer,
        sourceKind: row.sourceKind,
        colId,
        colLabel: DOMAIN_MAP.get(colId)?.label || colId,
        calls: stat.calls,
        hits: stat.hits,
        hitRate: stat.calls ? Math.round((stat.hits / stat.calls) * 1000) / 10 : null,
        intensity: maxItemCellCalls > 0 ? Number((stat.calls / maxItemCellCalls).toFixed(3)) : 0,
        pages: [...stat.pages].sort((a, b) => a - b).slice(0, 10)
      });
    }
  }

  const layerSummary = LAYERS.map((l) => {
    const s = layerStats.get(l.id);
    let calls = 0;
    let hits = 0;
    for (const r of s.requests.values()) {
      calls += 1;
      if (r.hit) hits += 1;
    }
    return {
      layer: l.id,
      label: l.label,
      shortLabel: l.shortLabel,
      calls,
      hits,
      citations: s.citations,
      hitRate: calls ? Math.round((hits / calls) * 1000) / 10 : null,
      uniqueTargets: s.targets.size
    };
  });

  const recentCitations = events
    .filter((ev) => ev.hit && !ev.isPlaceholder)
    .slice(-recentLimit)
    .reverse()
    .map((ev) => ({
      ts: ev.ts,
      requestId: ev.requestId,
      layer: ev.layer,
      sourceKind: ev.sourceKind,
      targetId: ev.targetId,
      targetTitle: ev.targetTitle,
      page: ev.page,
      section: ev.section,
      domain: ev.domain,
      domainLabel: DOMAIN_MAP.get(ev.domain)?.label || ev.domain,
      caller: ev.caller,
      query: ev.query,
      hit: ev.hit,
      score: ev.score
    }));

  return {
    generatedAt: new Date().toISOString(),
    axes: {
      rows: LAYERS.map((l) => ({ id: l.id, label: l.label, shortLabel: l.shortLabel, description: l.description })),
      cols: DOMAINS.map((d) => ({ id: d.id, label: d.label })),
      itemRows
    },
    matrix,
    itemMatrix,
    layerSummary,
    topItems,
    recentCitations,
    totals: {
      totalCalls,
      totalHits,
      totalCitations,
      hitRate: totalCalls ? Math.round((totalHits / totalCalls) * 1000) / 10 : null,
      activeLayers: layerSummary.filter((s) => s.calls > 0).length,
      uniqueTargets: uniqueTargets.size,
      maxCellCalls
    },
    coverage: {
      truncated,
      fileBytes,
      maxBytes: MAX_TAIL_BYTES,
      maxEvents: MAX_READ_EVENTS,
      eventsScanned
    }
  };
}

module.exports = { buildHeatmap };
