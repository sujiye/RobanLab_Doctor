'use strict';

const fs = require('fs');
const path = require('path');
const safety = require('../safety.js');
const { scrubSecrets } = require('./domains.js');
const {
  KNOWLEDGE_DIR,
  MANUALS_TEXT_DIR,
  SOURCE_DIGESTS_DIR,
  MANUALS_MANIFEST_PATH,
  MANUALS_PAGES_PATH,
  TOPICS_SERVICES_PATH,
  BASELINE_PATH,
  readJsonSafe,
  resolveKbDir
} = require('./sources.js');
const {
  loadRobotProfilesData,
  listRobotProfiles,
  getExperimentProfile
} = require('./profiles.js');
const { loadK3Index } = require('./indexer.js');

const PAGE_RE = /^<!--\s*page\s+(\d+)\s*-->$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const FIGURE_IMG_RE = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/;

const docCache = new Map();

function withinDir(root, target) {
  const base = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
  const resolved = path.resolve(target);
  const real = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
  return real === base || real.startsWith(base + path.sep);
}

function toPosixRel(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

function redactDeep(value) {
  if (typeof value === 'string') return scrubSecrets(safety.redactIps(value));
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDeep(v);
    }
    return out;
  }
  return value;
}

const KNOWN_BASELINE_ITEMS = new Set([
  '机型识别', 'ROS 版本与机型', '代码新鲜度', '关节数量', '深度相机硬件',
  '开机宽限期', '零点备份', '节点自启脚本', '磁盘占用', '电池电压',
  '官方常驻数据流', '官方事件式数据流', '官方 topic 清单'
]);

function loadManifestMap() {
  const manifest = readJsonSafe(MANUALS_MANIFEST_PATH, []) || [];
  const byStem = new Map();
  for (const item of manifest) {
    if (!item || !item.mdFile) continue;
    const stem = path.basename(item.mdFile, '.md');
    const pdfRel = item.file ? String(item.file).replace(/^knowledge[\\/]/i, '').replace(/\\/g, '/') : '';
    const mdRel = item.mdFile ? String(item.mdFile).replace(/^knowledge[\\/]/i, '').replace(/\\/g, '/') : '';
    byStem.set(stem, {
      title: item.title || stem,
      pdfRel,
      mdRel,
      pages: Number(item.pages || 0)
    });
  }
  return byStem;
}

function loadPagesMetaMap() {
  const pages = readJsonSafe(MANUALS_PAGES_PATH, []) || [];
  const map = new Map();
  for (const p of pages) {
    if (p && p.slug && p.page != null) {
      map.set(`${p.slug}::${p.page}`, p);
    }
  }
  return map;
}

function resolveK3Paths(docMeta, manifestMap) {
  const stem = docMeta.doc;
  let mdFull = null;
  if (docMeta.sourceKind === 'official_manual' || docMeta.sourceKind === 'project_design') {
    mdFull = path.join(MANUALS_TEXT_DIR, `${stem}.md`);
  } else if (docMeta.sourceKind === 'source_digest') {
    mdFull = path.join(SOURCE_DIGESTS_DIR, `${stem}.md`);
  } else if (docMeta.sourceKind === 'official_index') {
    mdFull = path.join(KNOWLEDGE_DIR, `${stem}.md`);
  }
  if (!mdFull || !withinDir(KNOWLEDGE_DIR, mdFull) || !fs.existsSync(mdFull)) {
    return { mdFull: null, mdRel: '', pdfFull: null, pdfRel: '', hasPdf: false };
  }
  const mdRel = toPosixRel(KNOWLEDGE_DIR, mdFull);
  let pdfFull = null;
  let pdfRel = '';
  const m = manifestMap.get(stem);
  if (m && m.pdfRel) {
    const candidate = path.resolve(KNOWLEDGE_DIR, m.pdfRel);
    if (withinDir(KNOWLEDGE_DIR, candidate) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      pdfFull = candidate;
      pdfRel = toPosixRel(KNOWLEDGE_DIR, candidate);
    }
  }
  return { mdFull, mdRel, pdfFull, pdfRel, hasPdf: Boolean(pdfFull) };
}

function enrichK3Documents(docsMeta, { courseOnly = false } = {}) {
  const manifestMap = loadManifestMap();
  const out = [];
  for (const d of docsMeta || []) {
    if (courseOnly && d.sourceKind === 'project_design') continue;
    const paths = resolveK3Paths(d, manifestMap);
    out.push({
      ...d,
      mdRelPath: paths.mdRel,
      pdfRelPath: paths.pdfRel,
      hasPdf: paths.hasPdf
    });
  }
  return out;
}

function listK1CatalogDetails({ courseOnly = false } = {}) {
  const profilesData = loadRobotProfilesData();
  const topicsData = readJsonSafe(TOPICS_SERVICES_PATH, { nodes: [] }) || { nodes: [] };
  const baseline = readJsonSafe(BASELINE_PATH, null);

  const robotProfiles = listRobotProfiles().filter((p) => !(courseOnly && p.profileId === 'roban_unknown'));
  const rosNodes = (topicsData.nodes || []).map((n) => ({
    id: `ros-node:${n.node}`,
    node: n.node,
    kbComponent: n.kbComponent || '',
    publicationsCount: (n.publications || []).length,
    servicesCount: (n.services || []).length,
    selfcheckHint: n.selfcheckHint || ''
  }));
  const interfaces = (profilesData.interfaces || []).map((iface) => ({
    id: iface.name,
    name: iface.name,
    kind: iface.kind || 'service',
    type: iface.type || '',
    sideEffectClass: iface.sideEffectClass || '',
    riskLevel: iface.riskLevel || '',
    dataSource: iface.dataSource || '',
    note: iface.note || ''
  }));
  const enums = (profilesData.stateMachine && profilesData.stateMachine.enums) || {};
  const stateEntries = Object.entries(enums)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([code, info]) => ({
      id: `bodyhub-state-${code}`,
      code,
      name: info.name || '',
      meaning: info.meaning || ''
    }));

  return {
    robotProfiles,
    rosNodes,
    interfaces,
    stateMachine: {
      id: 'bodyhub_state_machine',
      title: 'BodyHub 状态机（10 态枚举与流转规则）',
      statusTopic: (profilesData.stateMachine && profilesData.stateMachine.statusTopic) || '/MediumSize/BodyHub/Status',
      states: stateEntries,
      transitions: (profilesData.stateMachine && profilesData.stateMachine.transitions) || {},
      safeRepairStates: (profilesData.stateMachine && profilesData.stateMachine.safeRepairStates) || []
    },
    baseline: {
      id: 'official_baseline',
      title: 'Roban 官方硬件与开机基线规格',
      schemaVersion: baseline ? baseline.schemaVersion : null
    },
    baselineSchemaVersion: baseline ? baseline.schemaVersion : null,
    rosNodesCount: rosNodes.length,
    interfaceCount: interfaces.length
  };
}

function sanitizeMarkdownImages(text, mdFullPath) {
  const dir = path.dirname(mdFullPath);
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let missingFigures = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    const m = trimmed.match(FIGURE_IMG_RE);
    if (m) {
      const target = m[2].trim();
      if (/^https?:\/\//i.test(target)) {
        out.push(`> [外链图片已省略：${m[1] || target}]`);
        continue;
      }
      const resolved = path.resolve(dir, target);
      if (!withinDir(KNOWLEDGE_DIR, resolved) || !fs.existsSync(resolved)) {
        missingFigures += 1;
        continue;
      }
    }
    out.push(line);
  }
  const cleaned = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown: cleaned, missingFigures };
}

function parseRawMarkdownDocument(mdFullPath) {
  const stat = fs.statSync(mdFullPath);
  const sig = `${stat.mtimeMs}:${stat.size}`;
  const cached = docCache.get(mdFullPath);
  if (cached && cached.sig === sig) return cached.parsed;

  const raw = fs.readFileSync(mdFullPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const hasPageMarkers = lines.some((l) => PAGE_RE.test(l.trim()));
  const sections = [];
  const pages = new Map();
  let pageOrder = [];
  let currentPage = null;
  let pageLines = [];
  let pageStartLine = 1;
  let inFence = false;

  const flushPage = () => {
    if (currentPage == null) return;
    const rawPageText = pageLines.join('\n').trim();
    const sanitized = sanitizeMarkdownImages(rawPageText, mdFullPath);
    pages.set(currentPage, {
      page: currentPage,
      startLine: pageStartLine,
      rawText: rawPageText,
      markdown: sanitized.markdown,
      missingFigures: sanitized.missingFigures
    });
    pageOrder.push(currentPage);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    const pm = trimmed.match(PAGE_RE);
    if (pm) {
      inFence = false;
      flushPage();
      currentPage = Number(pm[1]);
      pageLines = [];
      pageStartLine = i + 2;
      continue;
    }
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
    }
    if (!inFence) {
      const hm = trimmed.match(HEADING_RE);
      if (hm && hm[1].length <= 3) {
        sections.push({
          title: hm[2].trim(),
          level: hm[1].length,
          page: currentPage,
          line: i + 1
        });
      }
    }
    if (hasPageMarkers) {
      if (currentPage != null) pageLines.push(line);
    }
  }
  flushPage();

  const fullSanitized = sanitizeMarkdownImages(raw, mdFullPath);
  const parsed = {
    hasPages: hasPageMarkers && pageOrder.length > 0,
    pageOrder,
    pageCount: pageOrder.length,
    pages,
    sections: sections.slice(0, 80),
    rawText: raw,
    fullMarkdown: fullSanitized.markdown,
    fullMissingFigures: fullSanitized.missingFigures
  };
  docCache.set(mdFullPath, { sig, parsed });
  return parsed;
}

function readK1Item(id, sourceKind, { courseOnly = false } = {}) {
  const data = loadRobotProfilesData();
  const topicsData = readJsonSafe(TOPICS_SERVICES_PATH, { nodes: [] }) || { nodes: [] };
  const baseline = readJsonSafe(BASELINE_PATH, null);
  const target = String(id || '').trim();
  const sk = String(sourceKind || '').trim();

  const robotProfilesSource = [{
    kind: 'json',
    root: 'knowledge',
    relativePath: 'robot-profiles.json',
    available: fs.existsSync(path.join(KNOWLEDGE_DIR, 'robot-profiles.json'))
  }];
  const topicsSource = [{
    kind: 'json',
    root: 'knowledge',
    relativePath: 'manuals/topics-services.json',
    available: fs.existsSync(TOPICS_SERVICES_PATH)
  }];
  const baselineSource = [{
    kind: 'json',
    root: 'knowledge',
    relativePath: 'official-baseline.json',
    available: fs.existsSync(BASELINE_PATH)
  }];

  // 1) 机型档案
  const profileMatch = (data.profiles || []).find((p) =>
    p.profileId === target || String(p.robotModel || '').toLowerCase() === target.toLowerCase()
  );
  if (sk === 'robot_profile' || profileMatch) {
    if (!profileMatch) return { ok: false, statusCode: 404, error: `未找到设备档案：${target}` };
    if (courseOnly && profileMatch.profileId === 'roban_unknown') {
      return { ok: false, statusCode: 404, error: '该内部兜底档案不在课程阅读目录中' };
    }
    const cleanProfile = { ...profileMatch };
    delete cleanProfile.reviewStatus;
    return {
      ok: true,
      layer: 'K1',
      id: profileMatch.profileId,
      sourceKind: 'robot_profile',
      title: profileMatch.robotModel || profileMatch.profileId,
      subtitle: `${(profileMatch.softwareBaseline && profileMatch.softwareBaseline.os) || ''} · ROS ${(profileMatch.softwareBaseline && profileMatch.softwareBaseline.rosDistro) || ''}`,
      content: {
        format: 'k1_profile',
        data: cleanProfile,
        rawText: JSON.stringify(cleanProfile, null, 2)
      },
      navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
      sources: robotProfilesSource
    };
  }

  // 2) BodyHub 状态机
  if (sk === 'state_machine' || target === 'bodyhub_state_machine' || target.startsWith('bodyhub-state-')) {
    const focusCode = target.startsWith('bodyhub-state-') ? target.slice('bodyhub-state-'.length) : '';
    const sm = data.stateMachine || { enums: {}, transitions: {}, safeRepairStates: [] };
    if (focusCode && !Object.prototype.hasOwnProperty.call(sm.enums || {}, focusCode)) {
      return { ok: false, statusCode: 404, error: `未找到 BodyHub 状态码：${focusCode}` };
    }
    const states = Object.entries(sm.enums || {})
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([code, info]) => ({ code, name: info.name, meaning: info.meaning, focused: code === focusCode }));
    const smPayload = {
      statusTopic: sm.statusTopic || '/MediumSize/BodyHub/Status',
      statusTopicType: sm.statusTopicType || 'std_msgs/UInt16',
      source: sm.source || '',
      safeRepairStates: sm.safeRepairStates || [],
      requiredFreeMasterId: sm.requiredFreeMasterId ?? 0,
      transitions: sm.transitions || {},
      states,
      focusCode
    };
    return {
      ok: true,
      layer: 'K1',
      id: focusCode ? `bodyhub-state-${focusCode}` : 'bodyhub_state_machine',
      sourceKind: 'state_machine',
      title: focusCode && sm.enums && sm.enums[focusCode]
        ? `BodyHub 状态 ${focusCode}（${sm.enums[focusCode].name}）`
        : 'BodyHub 状态机（10 态枚举与流转规则）',
      subtitle: `${smPayload.statusTopic} · ${smPayload.statusTopicType}`,
      content: {
        format: 'k1_state_machine',
        data: smPayload,
        rawText: JSON.stringify(sm, null, 2)
      },
      navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
      sources: robotProfilesSource
    };
  }

  // 3) 官方基线规格（含 baseline:机型识别 等引用 ID）
  if (sk === 'official_baseline' || target === 'official_baseline' || target.startsWith('baseline:')) {
    const focusItem = target.startsWith('baseline:') ? target.slice('baseline:'.length) : '';
    const checkMap = (baseline && baseline.checkMap) || {};
    if (focusItem && !KNOWN_BASELINE_ITEMS.has(focusItem) && !Object.prototype.hasOwnProperty.call(checkMap, focusItem)) {
      return { ok: false, statusCode: 404, error: `未找到官方基线条目：${focusItem}` };
    }
    return {
      ok: true,
      layer: 'K1',
      id: target || 'official_baseline',
      sourceKind: 'official_baseline',
      title: focusItem ? `官方基线：${focusItem}` : 'Roban 官方硬件与开机基线规格',
      subtitle: baseline && baseline.name ? baseline.name : 'official-baseline.json',
      content: {
        format: 'k1_baseline',
        data: { focusItem, baseline: baseline || {} },
        rawText: JSON.stringify(baseline || {}, null, 2)
      },
      navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
      sources: baselineSource
    };
  }

  // 4) ROS 节点与话题清单（含 ros-node:/chin_camera 与 ros:/chin_camera/image）
  if (sk === 'topics_services' || target.startsWith('ros-node:') || target.startsWith('ros:')) {
    const rawName = target.startsWith('ros-node:')
      ? target.slice('ros-node:'.length)
      : (target.startsWith('ros:') ? target.slice('ros:'.length) : target);
    const low = rawName.toLowerCase();
    let matchedNode = (topicsData.nodes || []).find((n) => String(n.node || '').toLowerCase() === low);
    let focusTopic = '';
    if (!matchedNode) {
      matchedNode = (topicsData.nodes || []).find((n) =>
        (n.publications || []).some((p) => String(p.topic || '').toLowerCase() === low) ||
        (n.services || []).some((s) => String(s.name || '').toLowerCase() === low)
      );
      if (matchedNode) focusTopic = rawName;
    }
    if (matchedNode) {
      return {
        ok: true,
        layer: 'K1',
        id: `ros-node:${matchedNode.node}`,
        sourceKind: 'topics_services',
        title: `ROS 节点 ${matchedNode.node}`,
        subtitle: matchedNode.kbComponent ? `组件分类：${matchedNode.kbComponent}` : '官方节点与话题清单',
        content: {
          format: 'k1_ros_node',
          data: { ...matchedNode, focusTopic },
          rawText: JSON.stringify(matchedNode, null, 2)
        },
        navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
        sources: topicsSource
      };
    }
    // 若 ros:/MediumSize/BodyHub/... 在 interfaces 表中，则回落到接口详情
    const ifaceFallback = (data.interfaces || []).find((x) => String(x.name || '').toLowerCase() === low);
    if (ifaceFallback) {
      return {
        ok: true,
        layer: 'K1',
        id: ifaceFallback.name,
        sourceKind: 'robot_interface',
        title: ifaceFallback.name,
        subtitle: `${ifaceFallback.kind} · ${ifaceFallback.riskLevel} · ${ifaceFallback.type}`,
        content: {
          format: 'k1_interface',
          data: ifaceFallback,
          rawText: JSON.stringify(ifaceFallback, null, 2)
        },
        navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
        sources: robotProfilesSource
      };
    }
    return { ok: false, statusCode: 404, error: `未找到 ROS 节点或话题：${rawName}` };
  }

  // 5) 控制接口（精确匹配）
  const iface = (data.interfaces || []).find((x) => String(x.name || '').toLowerCase() === target.toLowerCase());
  if (sk === 'robot_interface' || iface) {
    if (!iface) return { ok: false, statusCode: 404, error: `未找到控制接口：${target}` };
    return {
      ok: true,
      layer: 'K1',
      id: iface.name,
      sourceKind: 'robot_interface',
      title: iface.name,
      subtitle: `${iface.kind} · ${iface.riskLevel} · ${iface.type}`,
      content: {
        format: 'k1_interface',
        data: iface,
        rawText: JSON.stringify(iface, null, 2)
      },
      navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
      sources: robotProfilesSource
    };
  }

  return { ok: false, statusCode: 404, error: `未找到 K1 知识条目：${target}` };
}

function readK2Item(id, { courseOnly = false } = {}) {
  const target = String(id || '').trim();
  const exp = getExperimentProfile(target, { recordTelemetry: false });
  if (!exp) return { ok: false, statusCode: 404, error: `未找到课程实验档案：${target}` };

  const k3Docs = enrichK3Documents(loadK3Index().docsMeta, { courseOnly });
  const k3ByDoc = new Map(k3Docs.map((d) => [d.doc.toLowerCase(), d]));
  const relatedDocsResolved = (exp.relatedManualDocs || []).map((docName) => {
    const found = k3ByDoc.get(String(docName || '').toLowerCase());
    return {
      doc: found ? found.doc : docName,
      title: found ? found.title : docName,
      sourceKind: found ? found.sourceKind : '',
      available: Boolean(found)
    };
  });

  return {
    ok: true,
    layer: 'K2',
    id: exp.id,
    sourceKind: 'experiment_profile',
    title: exp.name || exp.id,
    subtitle: `${(exp.courseWeeks || []).join(' / ') || '课程实验'} · ${exp.mode === 'hardware' ? '实机实验' : '仿真实验'}`,
    content: {
      format: 'k2_experiment',
      data: { ...exp, relatedManualDocsResolved: relatedDocsResolved },
      rawText: JSON.stringify(exp, null, 2)
    },
    navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
    sources: [{
      kind: 'json',
      root: 'knowledge',
      relativePath: 'experiment-profiles.json',
      available: fs.existsSync(path.join(KNOWLEDGE_DIR, 'experiment-profiles.json'))
    }]
  };
}

function readK3Item(id, pageParam, { courseOnly = false } = {}) {
  const target = String(id || '').trim();
  const index = loadK3Index();
  const low = target.toLowerCase();
  const docMeta = (index.docsMeta || []).find((d) => d.doc === target)
    || (index.docsMeta || []).find((d) => d.doc.toLowerCase() === low || String(d.title || '').toLowerCase() === low);

  if (!docMeta) return { ok: false, statusCode: 404, error: `未找到文档：${target}` };
  if (courseOnly && docMeta.sourceKind === 'project_design') {
    return { ok: false, statusCode: 404, error: '项目设计文档不在课程阅读目录中' };
  }

  const manifestMap = loadManifestMap();
  const paths = resolveK3Paths(docMeta, manifestMap);
  if (!paths.mdFull) {
    return { ok: false, statusCode: 404, error: `源文件不可读：${docMeta.doc}` };
  }

  const parsed = parseRawMarkdownDocument(paths.mdFull);
  const pagesMetaMap = loadPagesMetaMap();
  const sources = [{
    kind: 'markdown',
    root: 'knowledge',
    relativePath: paths.mdRel,
    available: true
  }];
  if (paths.hasPdf) {
    sources.push({
      kind: 'pdf',
      root: 'knowledge',
      relativePath: paths.pdfRel,
      available: true
    });
  }

  let markdown = parsed.fullMarkdown;
  let rawText = parsed.rawText;
  let activePage = null;
  let startLine = 1;
  let needsLook = false;
  let missingFigures = parsed.fullMissingFigures;

  if (parsed.hasPages && String(pageParam || '').toLowerCase() !== 'all') {
    const reqNum = Number(pageParam);
    if (Number.isInteger(reqNum) && parsed.pages.has(reqNum)) {
      activePage = reqNum;
    } else if (Number.isInteger(reqNum) && reqNum > 0) {
      const clamped = Math.max(1, Math.min(parsed.pageOrder.length, reqNum));
      activePage = parsed.pageOrder[clamped - 1];
    } else {
      activePage = parsed.pageOrder[0];
    }
    const pageObj = parsed.pages.get(activePage);
    if (pageObj) {
      markdown = pageObj.markdown;
      rawText = pageObj.rawText;
      startLine = pageObj.startLine;
      missingFigures = pageObj.missingFigures;
    }
    const pMeta = pagesMetaMap.get(`${docMeta.doc}::${activePage}`);
    needsLook = Boolean(pMeta && pMeta.needsLook);
  }

  const safeMarkdown = scrubSecrets(markdown);
  const safeRawText = scrubSecrets(rawText);

  return {
    ok: true,
    layer: 'K3',
    id: docMeta.doc,
    sourceKind: docMeta.sourceKind,
    title: docMeta.title || docMeta.doc,
    subtitle: parsed.hasPages && activePage != null
      ? `第 ${activePage} / ${parsed.pageCount} 页`
      : (parsed.hasPages ? `全文（共 ${parsed.pageCount} 页）` : '完整文档'),
    content: {
      format: 'markdown',
      markdown: safeMarkdown,
      rawText: safeRawText,
      data: null
    },
    navigation: {
      page: activePage,
      pageCount: parsed.pageCount,
      hasPages: parsed.hasPages,
      startLine,
      needsLook,
      missingFigures,
      sections: parsed.sections
    },
    sources
  };
}

function readK4Item(id, { kbDir } = {}) {
  const target = String(id || '').trim();
  const root = resolveKbDir(kbDir);
  const casesDir = path.join(root, 'cases');
  if (!fs.existsSync(casesDir)) {
    return { ok: false, statusCode: 404, error: `案例目录不存在：${target}` };
  }
  let matchedFile = null;
  let matchedData = null;
  let containsIp = false;
  const files = fs.readdirSync(casesDir).filter((f) => f.endsWith('.json')).sort();
  for (const name of files) {
    const full = path.join(casesDir, name);
    if (!withinDir(casesDir, full)) continue;
    try {
      const raw = fs.readFileSync(full, 'utf8');
      const data = JSON.parse(raw);
      const cid = String(data.id || name.replace(/\.json$/i, ''));
      if (cid === target || name.replace(/\.json$/i, '') === target) {
        matchedFile = name;
        matchedData = redactDeep(data);
        containsIp = /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(raw);
        break;
      }
    } catch (_) { /* skip malformed */ }
  }
  if (!matchedData || !matchedFile) {
    return { ok: false, statusCode: 404, error: `未找到故障案例：${target}` };
  }
  matchedData.containsIp = containsIp;
  matchedData.id = matchedData.id || matchedFile.replace(/\.json$/i, '');

  return {
    ok: true,
    layer: 'K4',
    id: matchedData.id,
    sourceKind: 'kb_case',
    title: matchedData.title || matchedData.id,
    subtitle: `${matchedData.component || '通用'} · ${matchedData.source === 'seed' ? '预置案例' : '现场习得'}`,
    content: {
      format: 'k4_case',
      data: matchedData,
      rawText: JSON.stringify(matchedData, null, 2)
    },
    navigation: { page: null, pageCount: 0, hasPages: false, sections: [] },
    sources: [{
      kind: 'json',
      root: 'kb',
      relativePath: `cases/${matchedFile}`,
      available: true
    }]
  };
}

function readKnowledgeItem(opts = {}) {
  const layer = String(opts.layer || '').trim().toUpperCase();
  const id = String(opts.id || '').trim();
  if (!['K1', 'K2', 'K3', 'K4'].includes(layer)) {
    return { ok: false, statusCode: 400, error: 'layer 参数仅支持 K1、K2、K3 或 K4' };
  }
  if (!id || id.length > 260) {
    return { ok: false, statusCode: 400, error: '缺少有效的条目 id 参数' };
  }
  const courseOnly = Boolean(opts.courseOnly);
  if (layer === 'K1') return readK1Item(id, opts.sourceKind, { courseOnly });
  if (layer === 'K2') return readK2Item(id, { courseOnly });
  if (layer === 'K3') return readK3Item(id, opts.page, { courseOnly });
  return readK4Item(id, { kbDir: opts.kbDir });
}

module.exports = {
  readKnowledgeItem,
  enrichK3Documents,
  listK1CatalogDetails
};
