'use strict';

const safety = require('../safety.js');
const telemetry = require('../knowledge-telemetry.js');
const { tokenizeQuery, countOccurrences } = require('./tokens.js');
const { loadK3Index, PROJECT_QUERY_HINT_RE, PROJECT_DOC_PREFIXES } = require('./indexer.js');
const { newRequestId } = require('./events.js');

function buildBestSnippet(chunk, tokens, fullQuery) {
  const lines = chunk.rawLines || [];
  if (!lines.length) return { line: chunk.startLine || 1, snippet: '' };

  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const low = lines[i].text.toLowerCase();
    let s = 0;
    if (fullQuery.length >= 2 && low.includes(fullQuery)) s += 10;
    for (const t of tokens.primary) {
      if (low.includes(t)) s += 3;
    }
    for (const t of tokens.secondary) {
      if (low.includes(t)) s += 1;
    }
    // 优先选择正文/具体条目行而非仅章节标题行（i === 0），使片段直接包含实质内容
    if (s > 0 && i > 0) s += 1.5;
    if (s > bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  }

  const lo = Math.max(0, bestIdx - 1);
  const hi = Math.min(lines.length, bestIdx + 3);
  const joined = lines
    .slice(lo, hi)
    .map((l) => l.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 360);

  return {
    line: lines[bestIdx].lineNo,
    snippet: safety.redactIps(joined)
  };
}

function searchManuals(query, opts = {}) {
  const tokens = tokenizeQuery(query);
  if (!tokens.normalized) return { query: '', hits: [], totalMatched: 0 };

  const index = loadK3Index();
  const docFilter = String(opts.doc || '').trim().toLowerCase();
  const includeProjectDocs = opts.includeProjectDocs !== false;
  const includeQuickIndex = opts.includeQuickIndex !== false;
  const includeSourceDigests = opts.includeSourceDigests !== false;
  const maxHits = Math.max(1, Math.min(25, Number(opts.limit) || 6));
  const wantsProjectDocs = PROJECT_QUERY_HINT_RE.test(tokens.raw) ||
    (docFilter && PROJECT_DOC_PREFIXES.some((p) => docFilter.includes(p.toLowerCase())));

  const candidates = index.chunks.filter((c) => {
    if (!includeProjectDocs && c.sourceKind === 'project_design') return false;
    if (!includeQuickIndex && c.sourceKind === 'official_index') return false;
    if (!includeSourceDigests && c.sourceKind === 'source_digest') return false;
    if (docFilter) {
      if (!c.doc.toLowerCase().includes(docFilter) && !c.titleLower.includes(docFilter)) return false;
    }
    return true;
  });

  // 统计文档频率（用于 BM25/IDF 风格加权）
  const N = Math.max(1, candidates.length);
  const df = new Map();
  for (const term of tokens.all) {
    let count = 0;
    for (const c of candidates) {
      if (
        c.titleLower.includes(term) ||
        c.headingLower.includes(term) ||
        c.bodyLower.includes(term) ||
        c.codeLower.includes(term)
      ) {
        count += 1;
      }
    }
    df.set(term, count);
  }

  const scored = [];
  for (const chunk of candidates) {
    let score = 0;
    const matchedPrimary = [];
    const matchedSecondary = [];

    // 完整查询短语精确命中加成
    if (tokens.normalized.length >= 2) {
      if (chunk.titleLower.includes(tokens.normalized)) score += 10;
      if (chunk.headingLower.includes(tokens.normalized)) score += 8;
      if (chunk.bodyLower.includes(tokens.normalized)) score += 12;
      if (chunk.codeLower.includes(tokens.normalized)) score += 9;
    }

    for (const term of tokens.primary) {
      const idf = Math.log(1 + (N - (df.get(term) || 0) + 0.5) / ((df.get(term) || 0) + 0.5));
      const tfTitle = countOccurrences(chunk.titleLower, term);
      const tfHeading = countOccurrences(chunk.headingLower, term);
      const tfBody = countOccurrences(chunk.bodyLower, term);
      const tfCode = countOccurrences(chunk.codeLower, term);
      const tf = tfTitle * 3.2 + tfHeading * 2.4 + tfBody * 1.6 + tfCode * 1.25;
      if (tf > 0) {
        matchedPrimary.push(term);
        const bm25Tf = (tf * 2.2) / (tf + 1.2);
        score += bm25Tf * (1 + idf) * 3.0;
      }
    }

    for (const term of tokens.secondary) {
      const idf = Math.log(1 + (N - (df.get(term) || 0) + 0.5) / ((df.get(term) || 0) + 0.5));
      const tfTitle = countOccurrences(chunk.titleLower, term);
      const tfHeading = countOccurrences(chunk.headingLower, term);
      const tfBody = countOccurrences(chunk.bodyLower, term);
      const tfCode = countOccurrences(chunk.codeLower, term);
      const tf = tfTitle * 1.5 + tfHeading * 1.2 + tfBody * 0.9 + tfCode * 0.7;
      if (tf > 0) {
        matchedSecondary.push(term);
        const bm25Tf = (tf * 2.0) / (tf + 1.4);
        score += bm25Tf * (1 + idf) * 0.9;
      }
    }

    if (score <= 0) continue;
    // 如果主词条非空且一个主词条也没中、仅命中 1 个孤立 2-gram，过滤噪声
    if (tokens.primary.length > 0 && matchedPrimary.length === 0 && matchedSecondary.length < 2) {
      continue;
    }

    // 多词覆盖率加成：同时命中多个关键词时显著提权
    if (tokens.primary.length >= 2) {
      const coverage = matchedPrimary.length / tokens.primary.length;
      score *= (0.65 + 0.85 * coverage);
      if (matchedPrimary.length === tokens.primary.length) score += 6;
    }

    // 来源可信度与角色权重
    if (chunk.sourceKind === 'project_design' && !wantsProjectDocs) {
      score *= 0.42;
    } else if (chunk.sourceKind === 'official_index') {
      score *= 0.88;
    }

    scored.push({
      chunk,
      score: Number(score.toFixed(3)),
      matchedTerms: [...matchedPrimary, ...matchedSecondary].slice(0, 8)
    });
  }

  scored.sort((a, b) =>
    b.score - a.score ||
    (a.chunk.sourceKind === 'project_design' ? 1 : 0) - (b.chunk.sourceKind === 'project_design' ? 1 : 0) ||
    a.chunk.doc.localeCompare(b.chunk.doc) ||
    Number(a.chunk.page || 0) - Number(b.chunk.page || 0)
  );

  // 同文档同页去重，避免多段重复占满 Top-K
  const seen = new Set();
  const hits = [];
  for (const entry of scored) {
    const key = entry.chunk.page != null
      ? `${entry.chunk.doc}::p${entry.chunk.page}`
      : `${entry.chunk.doc}::${entry.chunk.section}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const best = buildBestSnippet(entry.chunk, tokens, tokens.normalized);
    hits.push({
      doc: entry.chunk.doc,
      title: entry.chunk.title,
      layer: 'K3',
      sourceKind: entry.chunk.sourceKind,
      page: entry.chunk.page,
      section: entry.chunk.section,
      line: best.line,
      score: entry.score,
      matchedTerms: entry.matchedTerms,
      needsLook: entry.chunk.needsLook,
      figure: entry.chunk.figure,
      snippet: best.snippet
    });
    if (hits.length >= maxHits) break;
  }

  if (opts.recordTelemetry !== false) {
    const requestId = opts.requestId || newRequestId('k3');
    const inferredDomain = telemetry.inferDomain({ domain: opts.domain, query: tokens.raw });
    if (hits.length) {
      telemetry.recordBatch(
        hits.map((h) => ({
          requestId,
          layer: 'K3',
          sourceKind: h.sourceKind,
          targetId: h.doc,
          targetTitle: h.title,
          page: h.page,
          section: h.section,
          domain: telemetry.inferDomain({ domain: opts.domain, doc: h.doc, targetTitle: h.title, query: tokens.raw }),
          caller: opts.caller || 'search_manuals',
          query: tokens.raw,
          hit: true,
          score: h.score
        })),
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    } else {
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K3',
          sourceKind: 'official_manual',
          targetId: docFilter ? `manuals:${docFilter}:miss` : 'manuals:miss',
          targetTitle: docFilter ? `手册筛选未命中：${docFilter}` : '手册检索未命中',
          domain: inferredDomain,
          caller: opts.caller || 'search_manuals',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    }
  }

  return {
    query: tokens.raw,
    hits,
    totalMatched: scored.length
  };
}

module.exports = { searchManuals };
