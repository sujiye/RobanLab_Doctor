'use strict';

const path = require('path');
const fs = require('fs');
const safety = require('../safety.js');
const telemetry = require('../knowledge-telemetry.js');
const { tokenizeQuery } = require('./tokens.js');
const { resolveKbDir } = require('./sources.js');
const { newRequestId } = require('./events.js');

/* ----------------------------- K4 Search ------------------------------- */

function searchKbCases(query, opts = {}) {
  const tokens = tokenizeQuery(query);
  if (!tokens.normalized) return { query: '', matches: [] };
  const kbDir = resolveKbDir(opts.kbDir);
  const casesDir = path.join(kbDir, 'cases');
  if (!fs.existsSync(casesDir)) {
    if (opts.recordTelemetry !== false) {
      const requestId = opts.requestId || newRequestId('k4');
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K4',
          sourceKind: 'kb_case',
          targetId: 'kb:miss',
          targetTitle: '历史案例库检索未命中',
          domain: telemetry.inferDomain({ domain: opts.domain, query: tokens.raw }),
          caller: opts.caller || 'search_kb',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir, usageFile: opts.usageFile }
      );
    }
    return { query: tokens.raw, matches: [] };
  }

  const maxHits = Math.max(1, Math.min(15, Number(opts.limit) || 5));
  const files = fs.readdirSync(casesDir).filter((f) => f.endsWith('.json')).sort();
  const scored = [];

  for (const file of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(casesDir, file), 'utf8'));
      const item = safety.redactIps(raw);
      const titleLow = String(item.title || '').toLowerCase();
      const compLow = [item.id, item.component, ...(item.checkIds || [])].join(' ').toLowerCase();
      const kwLow = ((item.signature && item.signature.keywords) || []).join(' ').toLowerCase();
      const bodyLow = [
        item.notes,
        item.manualAdvice,
        item.officialDoc,
        ...(item.caveats || []),
        ...((item.playbook || []).map((s) => `${s.action || ''} ${s.note || ''}`))
      ].join(' ').toLowerCase();

      let score = 0;
      const matchedTerms = [];
      if (titleLow.includes(tokens.normalized) || bodyLow.includes(tokens.normalized) || compLow.includes(tokens.normalized)) {
        score += 10;
      }
      for (const term of tokens.primary) {
        let hit = false;
        if (titleLow.includes(term)) { score += 4.5; hit = true; }
        if (compLow.includes(term)) { score += 3.5; hit = true; }
        if (kwLow.includes(term)) { score += 3.5; hit = true; }
        if (bodyLow.includes(term)) { score += 2.0; hit = true; }
        if (hit) matchedTerms.push(term);
      }
      for (const term of tokens.secondary) {
        let hit = false;
        if (titleLow.includes(term)) { score += 1.4; hit = true; }
        if (compLow.includes(term) || kwLow.includes(term)) { score += 1.2; hit = true; }
        if (bodyLow.includes(term)) { score += 0.7; hit = true; }
        if (hit) matchedTerms.push(term);
      }

      if (tokens.primary.length > 0 && matchedTerms.length === 0) continue;
      if (score <= 0) continue;

      scored.push({
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matchedTerms)].slice(0, 8),
        item: {
          id: item.id,
          layer: 'K4',
          title: item.title,
          component: item.component,
          autoRepairable: Boolean(item.autoRepairable),
          degraded: Boolean(item.degraded),
          checkIds: item.checkIds || [],
          playbook: item.playbook || [],
          stats: item.stats || {},
          officialDoc: item.officialDoc || null,
          manualAdvice: item.manualAdvice ? String(item.manualAdvice).slice(0, 500) : null,
          notes: String(item.notes || '').slice(0, 600),
          caveats: (item.caveats || []).slice(0, 4),
          score: Number(score.toFixed(3)),
          matchedTerms: [...new Set(matchedTerms)].slice(0, 8)
        }
      });
    } catch (_) { /* skip malformed */ }
  }

  scored.sort((a, b) => b.score - a.score || String(a.item.id).localeCompare(String(b.item.id)));
  const matches = scored.slice(0, maxHits).map((s) => s.item);

  if (opts.recordTelemetry !== false) {
    const requestId = opts.requestId || newRequestId('k4');
    if (matches.length) {
      telemetry.recordBatch(
        matches.map((m) => ({
          requestId,
          layer: 'K4',
          sourceKind: 'kb_case',
          targetId: m.id,
          targetTitle: m.title,
          domain: telemetry.inferDomain({ domain: opts.domain, component: m.component, query: tokens.raw }),
          caller: opts.caller || 'search_kb',
          query: tokens.raw,
          hit: true,
          score: m.score
        })),
        { kbDir, usageFile: opts.usageFile }
      );
    } else {
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K4',
          sourceKind: 'kb_case',
          targetId: 'kb:miss',
          targetTitle: '历史案例库检索未命中',
          domain: telemetry.inferDomain({ domain: opts.domain, query: tokens.raw }),
          caller: opts.caller || 'search_kb',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir, usageFile: opts.usageFile }
      );
    }
  }

  return { query: tokens.raw, matches };
}

module.exports = { searchKbCases };
