'use strict';

const { readUsageEvents } = require('./events.js');
const { LAYERS, DOMAINS, DOMAIN_MAP } = require('./domains.js');

/**
 * 构建知识库调用热力图统计（对齐《收尾分工与验收基准.md》§3.4.3）：
 *   - axes.rows（知识层 K1–K4）× axes.cols（9 个故障域/部件）
 *   - matrix（层×域完整矩阵，含调用次数、命中率、归一化强度与代表引用）
 *   - itemRows / itemMatrix（细粒度文档/案例/档案 × 故障域，供下钻溯源）
 *   - layerSummary / topItems / recentCitations / totals
 */
function buildHeatmap(opts = {}) {
  const events = readUsageEvents(opts);
  const recentLimit = Math.max(1, Math.min(200, Number(opts.limit) || 50));

  // 1) 层 × 域 聚合
  const cellMap = new Map();
  const layerStats = new Map();
  const itemMap = new Map();

  for (const layer of LAYERS) {
    layerStats.set(layer.id, {
      layer: layer.id,
      label: layer.label,
      shortLabel: layer.shortLabel,
      calls: 0,
      hits: 0,
      targets: new Set()
    });
    for (const dom of DOMAINS) {
      cellMap.set(`${layer.id}::${dom.id}`, {
        rowId: layer.id,
        rowLabel: layer.label,
        layer: layer.id,
        colId: dom.id,
        colLabel: dom.label,
        calls: 0,
        hits: 0,
        targets: new Map()
      });
    }
  }

  let totalCalls = 0;
  let totalHits = 0;
  const uniqueTargets = new Set();

  for (const ev of events) {
    totalCalls += 1;
    if (ev.hit) totalHits += 1;
    const itemKey = `${ev.layer}::${ev.targetId}`;
    uniqueTargets.add(itemKey);

    const ls = layerStats.get(ev.layer);
    if (ls) {
      ls.calls += 1;
      if (ev.hit) ls.hits += 1;
      ls.targets.add(ev.targetId);
    }

    const cell = cellMap.get(`${ev.layer}::${ev.domain}`);
    if (cell) {
      cell.calls += 1;
      if (ev.hit) cell.hits += 1;
      const tEntry = cell.targets.get(ev.targetId) || {
        targetId: ev.targetId,
        targetTitle: ev.targetTitle,
        sourceKind: ev.sourceKind,
        calls: 0,
        hits: 0,
        pages: new Set()
      };
      tEntry.calls += 1;
      if (ev.hit) tEntry.hits += 1;
      if (ev.page != null) tEntry.pages.add(ev.page);
      cell.targets.set(ev.targetId, tEntry);
    }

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
    if (ev.hit) item.hits += 1;
    if (ev.ts && (!item.lastUsedAt || ev.ts > item.lastUsedAt)) item.lastUsedAt = ev.ts;
    if (ev.page != null) item.pages.add(ev.page);
    const dStat = item.domains.get(ev.domain) || { calls: 0, hits: 0, pages: new Set() };
    dStat.calls += 1;
    if (ev.hit) dStat.hits += 1;
    if (ev.page != null) dStat.pages.add(ev.page);
    item.domains.set(ev.domain, dStat);
  }

  let maxCellCalls = 0;
  for (const cell of cellMap.values()) {
    if (cell.calls > maxCellCalls) maxCellCalls = cell.calls;
  }

  const matrix = [];
  for (const layer of LAYERS) {
    for (const dom of DOMAINS) {
      const cell = cellMap.get(`${layer.id}::${dom.id}`);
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
        calls: cell.calls,
        hits: cell.hits,
        hitRate: cell.calls ? Math.round((cell.hits / cell.calls) * 1000) / 10 : null,
        intensity: maxCellCalls > 0 ? Number((cell.calls / maxCellCalls).toFixed(3)) : 0,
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
    return {
      layer: l.id,
      label: l.label,
      shortLabel: l.shortLabel,
      calls: s.calls,
      hits: s.hits,
      hitRate: s.calls ? Math.round((s.hits / s.calls) * 1000) / 10 : null,
      uniqueTargets: s.targets.size
    };
  });

  const recentCitations = events
    .slice(-recentLimit)
    .reverse()
    .map((ev) => ({
      ts: ev.ts,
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
      hitRate: totalCalls ? Math.round((totalHits / totalCalls) * 1000) / 10 : null,
      activeLayers: layerSummary.filter((s) => s.calls > 0).length,
      uniqueTargets: uniqueTargets.size,
      maxCellCalls
    }
  };
}

module.exports = { buildHeatmap };
