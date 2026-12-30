'use strict';

const telemetry = require('./knowledge-telemetry.js');
const safety = require('./safety.js');
const path = require('path');
const fs = require('fs');
const {
  searchK1, searchK2, resolveRobotProfile, getExperimentProfile, listRobotProfiles,
  loadRobotProfilesData, listExperimentProfiles
} = require('./knowledge/profiles.js');
const { searchManuals } = require('./knowledge/manuals.js');
const { searchKbCases } = require('./knowledge/cases.js');
const { loadK3Index } = require('./knowledge/indexer.js');
const { readKnowledgeItem, enrichK3Documents, listK1CatalogDetails } = require('./knowledge/reader.js');
const { resolveKbDir } = require('./knowledge/sources.js');
const { tokenizeQuery } = require('./knowledge/tokens.js');

/**
 * knowledge-engine —— Roban 分层领域知识库检索引擎与 Context Manager（零 npm 依赖）。
 *
 * 覆盖四层结构化与非结构化知识：
 *   - K1：结构化设备档案（robot-profiles.json）、官方基线（official-baseline.json）、ROS 话题/服务表（topics-services.json）
 *   - K2：课程实验档案（experiment-profiles.json）
 *   - K3：官方 PDF 手册正文（manuals/text/*.md）、核心备份源码摘要（source-digests/*.md）与快速索引（INDEX/CHECKMAP/CHEATSHEET）
 *   - K4：本地历史故障经验案例库（kb/cases/*.json）
 *
 * 核心能力：
 *   1) 中英文混合分词（保留精确技术标识符 + Roban 领域词典 + 中文 2-gram）与 BM25-inspired 多词相关性打分；
 *   2) 区分「官方手册 / 源码摘要 / 官方索引 / 本项目方案」，运维查询默认对项目方案降权并显式标注 sourceKind；
 *   3) 搜索覆盖代码块内命令/ROS 话题，并按 pages.json 附带 needsLook 与图示路径提示；
 *   4) 自动调用 knowledge-telemetry 记录 K1–K4 命中埋点，驱动热力图与溯源面板；
 *   5) 提供统一跨层搜索 searchKnowledge 与阶段上下文装配 assembleContext。
 */


/* --------------------- Unified Cross-Layer Search ---------------------- */

function searchKnowledge(query, opts = {}) {
  const rawLayers = Array.isArray(opts.layers)
    ? opts.layers
    : (typeof opts.layers === 'string' && opts.layers.trim()
      ? opts.layers.split(/[\s,]+/).filter(Boolean)
      : ['K1', 'K2', 'K3', 'K4']);
  const requested = new Set(rawLayers.map((l) => String(l).trim().toUpperCase()));
  const limit = Math.max(1, Math.min(25, Number(opts.limit) || 6));
  const domain = telemetry.inferDomain({ domain: opts.domain, query });

  const k1 = requested.has('K1')
    ? searchK1(query, { limit: Math.min(4, limit), caller: opts.caller || 'search_knowledge', recordTelemetry: opts.recordTelemetry, kbDir: opts.kbDir, usageFile: opts.usageFile })
    : [];
  const k2 = requested.has('K2')
    ? searchK2(query, { limit: Math.min(3, limit), caller: opts.caller || 'search_knowledge', recordTelemetry: opts.recordTelemetry, kbDir: opts.kbDir, usageFile: opts.usageFile })
    : [];
  const k3Res = requested.has('K3')
    ? searchManuals(query, {
        doc: opts.doc,
        domain: opts.domain,
        limit,
        includeProjectDocs: opts.includeProjectDocs,
        includeQuickIndex: opts.includeQuickIndex,
        includeSourceDigests: opts.includeSourceDigests,
        caller: opts.caller || 'search_knowledge',
        recordTelemetry: opts.recordTelemetry,
        kbDir: opts.kbDir,
        usageFile: opts.usageFile
      })
    : { hits: [], totalMatched: 0 };
  const k4Res = requested.has('K4')
    ? searchKbCases(query, {
        domain: opts.domain,
        limit: Math.min(5, limit),
        caller: opts.caller || 'search_knowledge',
        recordTelemetry: opts.recordTelemetry,
        kbDir: opts.kbDir,
        usageFile: opts.usageFile
      })
    : { matches: [] };

  const citations = [
    ...k3Res.hits.map((h) => ({
      layer: 'K3',
      sourceKind: h.sourceKind,
      id: h.doc,
      title: h.title,
      page: h.page,
      section: h.section,
      score: h.score,
      needsLook: h.needsLook,
      figure: h.figure
    })),
    ...k4Res.matches.map((m) => ({
      layer: 'K4',
      sourceKind: 'kb_case',
      id: m.id,
      title: m.title,
      page: null,
      section: m.component,
      score: m.score
    })),
    ...k2.map((e) => ({
      layer: 'K2',
      sourceKind: 'experiment_profile',
      id: e.id,
      title: e.title,
      page: null,
      section: (e.courseWeeks || []).join('/'),
      score: e.score
    })),
    ...k1.map((r) => ({
      layer: 'K1',
      sourceKind: r.sourceKind,
      id: r.id,
      title: r.title,
      page: null,
      section: null,
      score: r.score
    }))
  ];

  return {
    query: String(query || '').trim(),
    domain,
    layers: {
      K1: k1,
      K2: k2,
      K3: k3Res.hits,
      K4: k4Res.matches
    },
    citations,
    summary: {
      K1: k1.length,
      K2: k2.length,
      K3: k3Res.hits.length,
      K4: k4Res.matches.length,
      total: k1.length + k2.length + k3Res.hits.length + k4Res.matches.length
    }
  };
}

/* -------------------------- Context Manager ---------------------------- */

function assembleContext(opts = {}) {
  const stage = String(opts.stage || 'S0');
  const symptom = safety.redactIps(String(opts.symptom || '').trim());
  const probe = opts.probe || null;

  const k1 = resolveRobotProfile({
    robotModel: opts.robotModel || (probe && probe.robotModel) || '',
    osRelease: opts.osRelease || (probe && probe.osRelease) || '',
    rosDistro: opts.rosDistro || (probe && probe.rosDistro) || '',
    caller: opts.caller || `context:${stage}`,
    recordTelemetry: opts.recordTelemetry !== false,
    kbDir: opts.kbDir,
    usageFile: opts.usageFile
  });

  let k2 = null;
  if (opts.experimentId) {
    k2 = getExperimentProfile(opts.experimentId, {
      recordTelemetry: opts.recordTelemetry !== false,
      caller: opts.caller || `context:${stage}`,
      kbDir: opts.kbDir,
      usageFile: opts.usageFile
    });
  } else if (symptom) {
    const matched = searchK2(symptom, {
      limit: 1,
      caller: opts.caller || `context:${stage}`,
      recordTelemetry: opts.recordTelemetry !== false,
      kbDir: opts.kbDir,
      usageFile: opts.usageFile
    });
    k2 = matched.length ? getExperimentProfile(matched[0].id) : getExperimentProfile('general_check');
  } else {
    k2 = getExperimentProfile('general_check');
  }

  const k3 = symptom
    ? searchManuals(symptom, {
        limit: Math.max(1, Math.min(6, Number(opts.manualLimit) || 4)),
        caller: opts.caller || `context:${stage}`,
        recordTelemetry: opts.recordTelemetry !== false,
        kbDir: opts.kbDir,
        usageFile: opts.usageFile
      }).hits
    : [];

  const k4 = symptom
    ? searchKbCases(symptom, {
        limit: Math.max(1, Math.min(4, Number(opts.caseLimit) || 3)),
        caller: opts.caller || `context:${stage}`,
        recordTelemetry: opts.recordTelemetry !== false,
        kbDir: opts.kbDir,
        usageFile: opts.usageFile
      }).matches
    : [];

  return {
    stage,
    assembledAt: new Date().toISOString(),
    robotProfile: k1.profile,
    robotProfileConflict: k1.conflict,
    stateMachine: k1.stateMachine,
    experimentProfile: k2,
    manualExcerpts: k3,
    relatedCases: k4
  };
}

/* ----------------------------- Catalog --------------------------------- */

function getCatalog(opts = {}) {
  const index = loadK3Index();
  const courseOnly = String(opts.scope || '').trim().toLowerCase() === 'course';
  const kbDir = resolveKbDir(opts.kbDir);
  const casesDir = path.join(kbDir, 'cases');
  let caseCount = 0;
  try {
    caseCount = fs.readdirSync(casesDir).filter((f) => f.endsWith('.json')).length;
  } catch (_) { /* ignore */ }

  const k1Details = listK1CatalogDetails({ courseOnly });
  const docs = enrichK3Documents(index.docsMeta, { courseOnly });
  const visibleChunks = courseOnly
    ? index.chunks.filter((c) => c.sourceKind !== 'project_design')
    : index.chunks;

  return {
    scope: courseOnly ? 'course' : 'all',
    layers: telemetry.LAYERS,
    domains: telemetry.DOMAINS,
    K1: k1Details,
    K2: {
      experiments: listExperimentProfiles()
    },
    K3: {
      documents: docs,
      totalChunks: visibleChunks.length,
      officialManualsCount: docs.filter((d) => d.sourceKind === 'official_manual').length,
      sourceDigestsCount: docs.filter((d) => d.sourceKind === 'source_digest').length,
      projectDocsCount: docs.filter((d) => d.sourceKind === 'project_design').length
    },
    K4: {
      casesCount: caseCount
    }
  };
}

module.exports = {
  tokenizeQuery,
  searchManuals,
  searchKbCases,
  searchK1,
  searchK2,
  searchKnowledge,
  resolveRobotProfile,
  listRobotProfiles,
  listExperimentProfiles,
  getExperimentProfile,
  assembleContext,
  getCatalog,
  readKnowledgeItem,
  loadK3Index
};
