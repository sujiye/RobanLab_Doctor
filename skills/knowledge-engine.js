'use strict';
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

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const safety = require('./safety.js');
const telemetry = require('./knowledge-telemetry.js');

function newRequestId(prefix = 'req') {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

const REPO_ROOT = path.resolve(__dirname, '..');
const KNOWLEDGE_DIR = path.join(REPO_ROOT, 'knowledge');
const MANUALS_TEXT_DIR = path.join(KNOWLEDGE_DIR, 'manuals', 'text');
const SOURCE_DIGESTS_DIR = path.join(KNOWLEDGE_DIR, 'source-digests');
const MANUALS_MANIFEST_PATH = path.join(KNOWLEDGE_DIR, 'manuals', 'manifest.json');
const MANUALS_PAGES_PATH = path.join(KNOWLEDGE_DIR, 'manuals', 'pages.json');
const TOPICS_SERVICES_PATH = path.join(KNOWLEDGE_DIR, 'manuals', 'topics-services.json');
const BASELINE_PATH = path.join(KNOWLEDGE_DIR, 'official-baseline.json');
const ROBOT_PROFILES_PATH = path.join(KNOWLEDGE_DIR, 'robot-profiles.json');
const EXPERIMENT_PROFILES_PATH = path.join(KNOWLEDGE_DIR, 'experiment-profiles.json');
const DEFAULT_KB_DIR = path.join(REPO_ROOT, 'kb');

const PAGE_RE = /^<!--\s*page\s+(\d+)\s*-->$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;

const PROJECT_DOC_PREFIXES = ['RobanLab_Doctor_'];
const PROJECT_QUERY_HINT_RE = /robanlab|产品设计|技术调研|研发计划|热力图|架构|s[1-9]|s1[0-4]|方案/i;

const ZH_STOPWORDS = new Set([
  '怎么', '什么', '为什么', '如何', '请问', '一下', '这个', '那个', '可以', '是否',
  '哪些', '怎样', '哪里', '时候', '出现', '怎么办', '需要', '应该', '关于'
]);

const DOMAIN_ZH_TERMS = [
  '下巴相机', '下巴摄像头', '深度相机', '头部相机', '摄像头', '相机',
  '颜色识别', '人脸识别', '人脸跟踪', '手势识别', '视觉伺服', '红球', '踢球', '黑屏', '无画面', '花屏', '掉帧',
  '零点调试', '零位标定', '零点备份', '零点', '零位', '标定', '偏移', '备份',
  '舵机温度', '舵机扫描', '舵机总线', '舵机', '关节', '手臂', '左臂', '右臂', '双爪', '头部', '腿部', '脚底压感', '压感',
  '右肩外展', '右肩前举', '左肩外展', '左肩前举', '髋偏航', '膝关节', '踝关节',
  '状态机', '控制权', '占用', '空闲', '队列', '缓存角', '编码器', '力矩', '卸力', '加锁', '解锁', '断电', '急停', '红色按键',
  '自动登录', '开机自启', '开机', '关机', '重启', '镜像刷新', '离线镜像', '镜像', '刷新', '再生龙', '拆机',
  '自检手册', '自检程序', '自检', '版本查询', '版本', '更新', '仓库', '磁盘', '电池', '电压', '供电', '线缆', '接口',
  '麦克风阵列', '麦克风', '语音唤醒', '语音', '唤醒', '喇叭', '音频', '陀螺仪', '姿态', '步态', '行走', '平衡', '楼梯',
  '仿真', '动作编排', '写字', '悬空', '吊挂', '平地', '卡死', '不动', '无力', '下垂', '异响', '过热', '冒烟', '焦味', '跌落',
  '话题', '服务', '节点', '拼写', '语法', '依赖', '脚本', '代码', '补丁', '回滚', '复测', '换机', '红字', '报错', '超时', '连接'
];

/* --------------------------- JSON Helpers ------------------------------ */

function readJsonSafe(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function resolveKbDir(kbDir) {
  if (kbDir) return path.resolve(kbDir);
  if (process.env.ROBAN_KB_DIR) return path.resolve(process.env.ROBAN_KB_DIR);
  if (process.env.ROBAN_DATA_DIR) return path.join(path.resolve(process.env.ROBAN_DATA_DIR), 'kb');
  return DEFAULT_KB_DIR;
}

/* ----------------------------- Tokenizer ------------------------------- */

function stripMarkdown(line) {
  return String(line || '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^>\s*/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\d+\.\s+/, '')
    .trim();
}

/**
 * 提取中英文检索词条：
 *   - primaryTerms：精确 ASCII/技术词、整段中文短语、命中的 Roban 领域词（高权重）
 *   - secondaryTerms：复合标识符拆分子词、中文 2-gram（低权重，保证召回）
 */
function tokenizeQuery(query) {
  const raw = String(query || '').trim();
  const normalized = raw.toLowerCase();
  if (!normalized) {
    return { raw: '', normalized: '', primary: [], secondary: [], all: [] };
  }

  const primarySet = new Set();
  const secondarySet = new Set();

  // 1) ASCII / 标识符 / 路径 / USB ID / 数值
  const asciiMatches = normalized.match(/[a-z0-9_./:-]{2,}/g) || [];
  for (const tok of asciiMatches) {
    const cleaned = tok.replace(/^[:./-]+|[:./-]+$/g, '');
    if (cleaned.length < 2) continue;
    primarySet.add(cleaned);
    // 拆分下划线、斜杠、点号、横杠
    const parts = cleaned.split(/[/_.:-]+/).filter((p) => p.length >= 2);
    if (parts.length > 1) {
      for (const p of parts) secondarySet.add(p);
    }
  }

  // 1b) 原始大小写中的驼峰拆分（例如 GetServoPositionAll -> servo, position）
  const rawCamel = raw.match(/[A-Za-z][A-Za-z0-9_]{2,}/g) || [];
  for (const word of rawCamel) {
    const split = word
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .split(/[\s_]+/)
      .filter((p) => p.length >= 3);
    if (split.length > 1) {
      for (const p of split) secondarySet.add(p);
    }
  }

  // 2) 中文领域词优先抽取
  for (const term of DOMAIN_ZH_TERMS) {
    if (normalized.includes(term)) {
      primarySet.add(term);
    }
  }

  // 3) 按空白/标点拆分的中文词块
  const zhChunks = normalized.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const chunk of zhChunks) {
    if (ZH_STOPWORDS.has(chunk)) continue;
    if (chunk.length <= 6) {
      primarySet.add(chunk);
    } else {
      // 长中文串拆 2-gram；短词典词已在第 2 步提取
      secondarySet.add(chunk);
    }
    if (chunk.length >= 3) {
      for (let i = 0; i <= chunk.length - 2; i += 1) {
        const bg = chunk.slice(i, i + 2);
        if (!ZH_STOPWORDS.has(bg) && !primarySet.has(bg)) {
          secondarySet.add(bg);
        }
      }
    }
  }

  // 兜底：单字或极短查询（如 "检" 或 "v"）
  if (!primarySet.size && !secondarySet.size && normalized.length >= 1) {
    primarySet.add(normalized);
  }

  for (const p of primarySet) secondarySet.delete(p);

  const primary = [...primarySet];
  const secondary = [...secondarySet];
  return {
    raw,
    normalized,
    primary,
    secondary,
    all: [...primary, ...secondary]
  };
}

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
    if (count >= 20) break;
  }
  return count;
}

/* ---------------------------- K3 Indexer ------------------------------- */

let cachedK3Index = null;

function classifyManualKind(stem) {
  if (PROJECT_DOC_PREFIXES.some((prefix) => stem.startsWith(prefix))) {
    return 'project_design';
  }
  return 'official_manual';
}

function computeIndexSignature() {
  const parts = [];
  const scanDir = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
      try {
        const st = fs.statSync(path.join(dir, name));
        parts.push(`${dir}:${name}:${st.mtimeMs}:${st.size}`);
      } catch (_) { /* ignore */ }
    }
  };
  scanDir(MANUALS_TEXT_DIR);
  scanDir(SOURCE_DIGESTS_DIR);
  for (const quick of ['INDEX.md', 'CHECKMAP.md', 'CHEATSHEET.md']) {
    const full = path.join(KNOWLEDGE_DIR, quick);
    try {
      const st = fs.statSync(full);
      parts.push(`quick:${quick}:${st.mtimeMs}:${st.size}`);
    } catch (_) { /* ignore */ }
  }
  for (const metaFile of [MANUALS_MANIFEST_PATH, MANUALS_PAGES_PATH]) {
    try {
      const st = fs.statSync(metaFile);
      parts.push(`meta:${path.basename(metaFile)}:${st.mtimeMs}:${st.size}`);
    } catch (_) { /* ignore */ }
  }
  return parts.join('|');
}

function parseMarkdownChunks({ file, doc, title, sourceKind, pageMetaMap }) {
  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split(/\r?\n/);
  const chunks = [];
  const hasPageMarkers = lines.some((l) => PAGE_RE.test(l.trim()));

  let current = null;
  let inFence = false;
  let activeHeading = title;

  const flush = () => {
    if (!current) return;
    const bodyText = current.bodyLines.join('\n').trim();
    const codeText = current.codeLines.join('\n').trim();
    if (!bodyText && !codeText) {
      current = null;
      return;
    }
    const meta = current.page != null && pageMetaMap ? pageMetaMap.get(`${doc}::${current.page}`) : null;
    const rawLines = current.allLines;
    chunks.push({
      id: `${doc}:${current.page != null ? `p${current.page}` : `s${chunks.length + 1}`}`,
      doc,
      title,
      sourceKind,
      page: current.page,
      section: current.section || activeHeading || title,
      startLine: current.startLine,
      needsLook: Boolean(meta && meta.needsLook),
      figure: meta && meta.figure ? meta.figure : null,
      titleLower: `${doc} ${title}`.toLowerCase(),
      headingLower: String(current.section || activeHeading || '').toLowerCase(),
      bodyLower: bodyText.toLowerCase(),
      codeLower: codeText.toLowerCase(),
      rawLines
    });
    current = null;
  };

  const openChunk = ({ page, section, lineNo }) => {
    flush();
    current = {
      page,
      section: section || activeHeading || title,
      startLine: lineNo,
      bodyLines: [],
      codeLines: [],
      allLines: []
    };
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    const pm = trimmed.match(PAGE_RE);
    if (pm) {
      inFence = false;
      openChunk({ page: Number(pm[1]), section: activeHeading, lineNo: i + 1 });
      continue;
    }

    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }

    const hm = !inFence ? trimmed.match(HEADING_RE) : null;
    if (hm) {
      activeHeading = hm[2].trim();
      if (!hasPageMarkers && hm[1].length <= 2) {
        openChunk({ page: null, section: activeHeading, lineNo: i + 1 });
      } else if (!current) {
        openChunk({ page: null, section: activeHeading, lineNo: i + 1 });
      } else if (!current.section || current.section === title) {
        current.section = activeHeading;
      }
    }

    if (!current) {
      openChunk({ page: null, section: activeHeading, lineNo: i + 1 });
    }

    const cleaned = inFence ? trimmed : stripMarkdown(line);
    if (cleaned && cleaned !== '---' && !cleaned.startsWith('<!--')) {
      if (inFence) current.codeLines.push(cleaned);
      else current.bodyLines.push(cleaned);
      current.allLines.push({ lineNo: i + 1, text: cleaned, isCode: inFence });
    }
  }
  flush();
  return chunks;
}

function loadK3Index() {
  const sig = computeIndexSignature();
  if (cachedK3Index && cachedK3Index.sig === sig) {
    return cachedK3Index;
  }

  const manifest = readJsonSafe(MANUALS_MANIFEST_PATH, []) || [];
  const titleByStem = new Map();
  for (const m of manifest) {
    if (m && m.mdFile) {
      const stem = path.basename(m.mdFile, '.md');
      titleByStem.set(stem, m.title || stem);
    }
  }

  const pages = readJsonSafe(MANUALS_PAGES_PATH, []) || [];
  const pageMetaMap = new Map();
  for (const p of pages) {
    if (p && p.slug && p.page != null) {
      pageMetaMap.set(`${p.slug}::${p.page}`, p);
    }
  }

  const chunks = [];
  const docsMeta = [];

  // 1) 官方手册 & 项目报告 Markdown（manuals/text/*.md）
  if (fs.existsSync(MANUALS_TEXT_DIR)) {
    const files = fs.readdirSync(MANUALS_TEXT_DIR).filter((f) => f.endsWith('.md')).sort();
    for (const file of files) {
      const stem = file.replace(/\.md$/i, '');
      const full = path.join(MANUALS_TEXT_DIR, file);
      const title = titleByStem.get(stem) || stem;
      const sourceKind = classifyManualKind(stem);
      const docChunks = parseMarkdownChunks({ file: full, doc: stem, title, sourceKind, pageMetaMap });
      chunks.push(...docChunks);
      docsMeta.push({
        doc: stem,
        title,
        sourceKind,
        layer: 'K3',
        chunks: docChunks.length,
        pages: docChunks.filter((c) => c.page != null).length
      });
    }
  }

  // 2) 核心备份源码与课程排查摘要（source-digests/*.md）
  if (fs.existsSync(SOURCE_DIGESTS_DIR)) {
    const files = fs.readdirSync(SOURCE_DIGESTS_DIR).filter((f) => f.endsWith('.md')).sort();
    for (const file of files) {
      const stem = file.replace(/\.md$/i, '');
      const full = path.join(SOURCE_DIGESTS_DIR, file);
      const firstLine = fs.readFileSync(full, 'utf8').split(/\r?\n/)[0] || '';
      const headingMatch = firstLine.match(/^#\s+(.+)$/);
      const title = headingMatch ? headingMatch[1].trim() : stem;
      const docChunks = parseMarkdownChunks({ file: full, doc: stem, title, sourceKind: 'source_digest', pageMetaMap: null });
      chunks.push(...docChunks);
      docsMeta.push({
        doc: stem,
        title,
        sourceKind: 'source_digest',
        layer: 'K3',
        chunks: docChunks.length,
        pages: 0
      });
    }
  }

  // 3) 官方速查索引（INDEX / CHECKMAP / CHEATSHEET）
  for (const quick of [
    { file: 'INDEX.md', doc: 'INDEX', title: '官方文档总索引（问题→文档→页码）' },
    { file: 'CHECKMAP.md', doc: 'CHECKMAP', title: '官方自检项与自动检测对照表' },
    { file: 'CHEATSHEET.md', doc: 'CHEATSHEET', title: 'Roban 命令速查与安全分类' }
  ]) {
    const full = path.join(KNOWLEDGE_DIR, quick.file);
    if (!fs.existsSync(full)) continue;
    const docChunks = parseMarkdownChunks({ file: full, doc: quick.doc, title: quick.title, sourceKind: 'official_index', pageMetaMap: null });
    chunks.push(...docChunks);
    docsMeta.push({
      doc: quick.doc,
      title: quick.title,
      sourceKind: 'official_index',
      layer: 'K3',
      chunks: docChunks.length,
      pages: 0
    });
  }

  cachedK3Index = { sig, chunks, docsMeta };
  return cachedK3Index;
}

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

/* ----------------------------- K1 & K2 --------------------------------- */

function loadRobotProfilesData() {
  return readJsonSafe(ROBOT_PROFILES_PATH, { profiles: [], interfaces: [], stateMachine: { enums: {} }, jointGroups: {} });
}

function listRobotProfiles() {
  const data = loadRobotProfilesData();
  return (data.profiles || []).map((p) => ({
    profileId: p.profileId,
    robotModel: p.robotModel,
    reviewStatus: p.reviewStatus,
    os: p.softwareBaseline && p.softwareBaseline.os,
    rosDistro: p.softwareBaseline && p.softwareBaseline.rosDistro,
    preferredPython: p.softwareBaseline && p.softwareBaseline.preferredPython
  }));
}

function resolveRobotProfile({ robotModel = '', osRelease = '', rosDistro = '', caller = 'resolve_k1', recordTelemetry = false, kbDir, usageFile } = {}) {
  const data = loadRobotProfilesData();
  const profiles = data.profiles || [];
  const modelLow = String(robotModel || '').toLowerCase();
  const osLow = String(osRelease || '').toLowerCase();
  const rosLow = String(rosDistro || '').toLowerCase();

  const matchedCandidates = [];
  for (const p of profiles) {
    if (p.profileId === 'roban_unknown') continue;
    const rules = p.matchRules || {};
    const hitModel = (rules.robotModelIncludes || []).some((k) => modelLow && modelLow.includes(k.toLowerCase()));
    const hitOs = (rules.osReleaseIncludes || []).some((k) => osLow && osLow.includes(k.toLowerCase()));
    const hitRos = (rules.rosDistros || []).some((k) => rosLow && rosLow === k.toLowerCase());
    if (hitModel || hitOs || hitRos) {
      matchedCandidates.push(p);
    }
  }
  const conflict = matchedCandidates.length > 1;
  let matched = null;
  if (matchedCandidates.length === 1) {
    matched = matchedCandidates[0];
  } else {
    matched = profiles.find((p) => p.profileId === 'roban_unknown') || profiles[0] || null;
  }

  if (recordTelemetry && matched) {
    telemetry.recordUsage(
      {
        layer: 'K1',
        sourceKind: 'robot_profile',
        targetId: matched.profileId,
        targetTitle: conflict
          ? `设备档案冲突：${matchedCandidates.map((p) => p.robotModel).join(' vs ')}`
          : `设备档案：${matched.robotModel}`,
        domain: 'boot_system',
        caller,
        query: [robotModel, osRelease, rosDistro].filter(Boolean).join(' ') || 'default',
        hit: matched.profileId !== 'roban_unknown',
        score: matched.profileId !== 'roban_unknown' ? 1 : 0.3
      },
      { kbDir, usageFile }
    );
  }

  return {
    layer: 'K1',
    profile: matched,
    conflict,
    matchedProfiles: matchedCandidates.map((p) => p.profileId),
    stateMachine: data.stateMachine || null,
    interfaces: data.interfaces || [],
    jointGroups: data.jointGroups || {}
  };
}

function loadExperimentProfilesData() {
  return readJsonSafe(EXPERIMENT_PROFILES_PATH, { experiments: [] });
}

function listExperimentProfiles() {
  const data = loadExperimentProfilesData();
  return (data.experiments || []).map((e) => ({
    id: e.id,
    name: e.name,
    courseWeeks: e.courseWeeks || [],
    domain: e.domain || 'general',
    mode: e.mode || 'hardware',
    summary: e.summary || '',
    requiredChecks: e.requiredChecks || [],
    relatedPackages: e.relatedPackages || []
  }));
}

function getExperimentProfile(id, opts = {}) {
  const data = loadExperimentProfilesData();
  const target = String(id || '').trim().toLowerCase();
  const found = (data.experiments || []).find((e) => e.id.toLowerCase() === target) || null;
  if (found && opts.recordTelemetry) {
    telemetry.recordUsage(
      {
        layer: 'K2',
        sourceKind: 'experiment_profile',
        targetId: found.id,
        targetTitle: found.name,
        domain: found.domain || 'code_experiment',
        caller: opts.caller || 'get_experiment_profile',
        query: id,
        hit: true,
        score: 1
      },
      { kbDir: opts.kbDir, usageFile: opts.usageFile }
    );
  }
  return found;
}

function searchK1(query, opts = {}) {
  const tokens = tokenizeQuery(query);
  if (!tokens.normalized) return [];
  const data = loadRobotProfilesData();
  const topicsData = readJsonSafe(TOPICS_SERVICES_PATH, { nodes: [] }) || { nodes: [] };
  const results = [];

  // 1) BodyHub 与控制接口副作用表
  for (const iface of data.interfaces || []) {
    const hay = `${iface.name} ${iface.kind} ${iface.type} ${iface.sideEffectClass} ${iface.riskLevel} ${iface.dataSource} ${iface.note}`.toLowerCase();
    let score = hay.includes(tokens.normalized) ? 10 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 4; matched.push(t); }
    }
    for (const t of tokens.secondary) {
      if (hay.includes(t)) { score += 1; matched.push(t); }
    }
    if (score > 0 && (tokens.primary.length === 0 || matched.length > 0)) {
      results.push({
        layer: 'K1',
        sourceKind: 'robot_interface',
        id: iface.name,
        title: `${iface.name}（${iface.sideEffectClass} / ${iface.riskLevel}）`,
        snippet: `${iface.note}（数据源：${iface.dataSource}，类型：${iface.type}）`,
        domain: telemetry.inferDomain({ targetId: iface.name, query: iface.note }),
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  // 2) BodyHub 状态机枚举
  const enums = (data.stateMachine && data.stateMachine.enums) || {};
  for (const [code, info] of Object.entries(enums)) {
    const hay = `${code} ${info.name} ${info.meaning} bodyhub 状态机 status`.toLowerCase();
    let score = hay.includes(tokens.normalized) ? 8 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 3.5; matched.push(t); }
    }
    if (score >= 3.5) {
      results.push({
        layer: 'K1',
        sourceKind: 'state_machine',
        id: `bodyhub-state-${code}`,
        title: `BodyHub 状态 ${code} = ${info.name}`,
        snippet: info.meaning,
        domain: 'bodyhub_ros',
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  // 3) 机型档案
  for (const p of data.profiles || []) {
    if (p.profileId === 'roban_unknown') continue;
    const hay = JSON.stringify(p).toLowerCase();
    let score = 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 3; matched.push(t); }
    }
    if (score >= 3) {
      const sb = p.softwareBaseline || {};
      results.push({
        layer: 'K1',
        sourceKind: 'robot_profile',
        id: p.profileId,
        title: `设备档案：${p.robotModel}（${sb.os || ''} / ROS ${sb.rosDistro || ''}）`,
        snippet: `${sb.pythonNote || ''} 22 舵机，代码更新阈值 ${sb.codeCutoverDate || '2023-11-29'}。`,
        domain: telemetry.inferDomain({ query: tokens.raw }),
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  // 4) 官方 ROS topic/service 节点表
  for (const node of topicsData.nodes || []) {
    const hay = JSON.stringify(node).toLowerCase();
    let score = hay.includes(tokens.normalized) ? 9 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 3; matched.push(t); }
    }
    if (score >= 3) {
      const pubs = (node.publications || []).map((x) => x.topic).join(', ');
      const srvs = (node.services || []).map((x) => x.name).join(', ');
      results.push({
        layer: 'K1',
        sourceKind: 'topics_services',
        id: `ros-node:${node.node}`,
        title: `官方节点 ${node.node}`,
        snippet: [pubs ? `发布: ${pubs}` : '', srvs ? `服务: ${srvs}` : '', node.selfcheckHint || ''].filter(Boolean).join('；'),
        domain: telemetry.inferDomain({ component: node.kbComponent, query: hay }),
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = results.slice(0, Math.max(1, Math.min(10, Number(opts.limit) || 4)));

  if (opts.recordTelemetry !== false) {
    const requestId = opts.requestId || newRequestId('k1');
    if (top.length) {
      telemetry.recordBatch(
        top.map((r) => ({
          requestId,
          layer: 'K1',
          sourceKind: r.sourceKind,
          targetId: r.id,
          targetTitle: r.title,
          domain: r.domain,
          caller: opts.caller || 'search_k1',
          query: tokens.raw,
          hit: true,
          score: r.score
        })),
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    } else {
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K1',
          sourceKind: 'robot_profile',
          targetId: 'k1:miss',
          targetTitle: '设备档案检索未命中',
          domain: telemetry.inferDomain({ domain: opts.domain, query: tokens.raw }),
          caller: opts.caller || 'search_k1',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    }
  }
  return top;
}

function searchK2(query, opts = {}) {
  const tokens = tokenizeQuery(query);
  if (!tokens.normalized) return [];
  const data = loadExperimentProfilesData();
  const scored = [];

  for (const exp of data.experiments || []) {
    const titleLow = `${exp.id} ${exp.name}`.toLowerCase();
    const kwLow = [
      ...(exp.keywords || []),
      ...(exp.relatedPackages || []),
      ...(exp.keyTopics || []),
      ...(exp.keyServices || [])
    ].join(' ').toLowerCase();
    const bodyLow = `${exp.summary || ''} ${(exp.commonPitfalls || []).join(' ')} ${(exp.courseWeeks || []).join(' ')}`.toLowerCase();

    let score = (titleLow.includes(tokens.normalized) || kwLow.includes(tokens.normalized)) ? 9 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      let hit = false;
      if (titleLow.includes(t)) { score += 4.5; hit = true; }
      if (kwLow.includes(t)) { score += 3.5; hit = true; }
      if (bodyLow.includes(t)) { score += 1.8; hit = true; }
      if (hit) matched.push(t);
    }
    for (const t of tokens.secondary) {
      if (titleLow.includes(t) || kwLow.includes(t)) { score += 1.1; matched.push(t); }
      else if (bodyLow.includes(t)) { score += 0.6; matched.push(t); }
    }

    if (tokens.primary.length > 0 && matched.length === 0) continue;
    if (score <= 0) continue;

    scored.push({
      layer: 'K2',
      sourceKind: 'experiment_profile',
      id: exp.id,
      title: exp.name,
      courseWeeks: exp.courseWeeks || [],
      domain: exp.domain || 'code_experiment',
      mode: exp.mode || 'hardware',
      requiredChecks: exp.requiredChecks || [],
      keyTopics: exp.keyTopics || [],
      keyServices: exp.keyServices || [],
      relatedPackages: exp.relatedPackages || [],
      commonPitfalls: exp.commonPitfalls || [],
      workflows: exp.workflows || [],
      snippet: exp.summary || '',
      score: Number(score.toFixed(3)),
      matchedTerms: [...new Set(matched)].slice(0, 6)
    });
  }

  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = scored.slice(0, Math.max(1, Math.min(8, Number(opts.limit) || 3)));

  if (opts.recordTelemetry !== false) {
    const requestId = opts.requestId || newRequestId('k2');
    if (top.length) {
      telemetry.recordBatch(
        top.map((r) => ({
          requestId,
          layer: 'K2',
          sourceKind: 'experiment_profile',
          targetId: r.id,
          targetTitle: r.title,
          domain: r.domain,
          caller: opts.caller || 'search_k2',
          query: tokens.raw,
          hit: true,
          score: r.score
        })),
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    } else {
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K2',
          sourceKind: 'experiment_profile',
          targetId: 'k2:miss',
          targetTitle: '课程实验档案检索未命中',
          domain: telemetry.inferDomain({ domain: opts.domain, query: tokens.raw }),
          caller: opts.caller || 'search_k2',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    }
  }
  return top;
}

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
  const baseline = readJsonSafe(BASELINE_PATH, null);
  const topics = readJsonSafe(TOPICS_SERVICES_PATH, { nodes: [] }) || { nodes: [] };
  const kbDir = resolveKbDir(opts.kbDir);
  const casesDir = path.join(kbDir, 'cases');
  let caseCount = 0;
  try {
    caseCount = fs.readdirSync(casesDir).filter((f) => f.endsWith('.json')).length;
  } catch (_) { /* ignore */ }

  return {
    layers: telemetry.LAYERS,
    domains: telemetry.DOMAINS,
    K1: {
      robotProfiles: listRobotProfiles(),
      baselineSchemaVersion: baseline ? baseline.schemaVersion : null,
      rosNodesCount: (topics.nodes || []).length,
      interfaceCount: (loadRobotProfilesData().interfaces || []).length
    },
    K2: {
      experiments: listExperimentProfiles()
    },
    K3: {
      documents: index.docsMeta,
      totalChunks: index.chunks.length,
      officialManualsCount: index.docsMeta.filter((d) => d.sourceKind === 'official_manual').length,
      sourceDigestsCount: index.docsMeta.filter((d) => d.sourceKind === 'source_digest').length,
      projectDocsCount: index.docsMeta.filter((d) => d.sourceKind === 'project_design').length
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
  loadK3Index
};
