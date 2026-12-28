'use strict';

const fs = require('fs');
const path = require('path');
const {
  MANUALS_TEXT_DIR, SOURCE_DIGESTS_DIR, KNOWLEDGE_DIR, MANUALS_MANIFEST_PATH,
  MANUALS_PAGES_PATH, readJsonSafe
} = require('./sources.js');
const { stripMarkdown } = require('./tokens.js');

const PAGE_RE = /^<!--\s*page\s+(\d+)\s*-->$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;

const PROJECT_DOC_PREFIXES = ['RobanLab_Doctor_'];
const PROJECT_QUERY_HINT_RE = /robanlab|产品设计|技术调研|研发计划|热力图|架构|s[1-9]|s1[0-4]|方案/i;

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

module.exports = { loadK3Index, PROJECT_QUERY_HINT_RE, PROJECT_DOC_PREFIXES };
