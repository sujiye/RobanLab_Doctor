'use strict';

const path = require('path');
const fs = require('fs');
const { REPO, DATA_ROOT, KB_ROOT } = require('./config.js');
const { rel, sha256, nowIso, dataPath, dataRel, within, redactIps } = require('./paths.js');

function loadRulesInfo() {
  const file = path.join(REPO, 'ATTENTION', 'ATTENTION.md');
  try {
    const markdown = fs.readFileSync(file, 'utf8');
    if (!markdown.trim()) {
      return { ok: false, error: 'ATTENTION 文件为空', path: rel(file), markdown: '' };
    }
    return {
      ok: true,
      path: rel(file),
      markdown,
      sha256: sha256(markdown),
      bytes: Buffer.byteLength(markdown),
      loadedAt: nowIso()
    };
  } catch (error) {
    return { ok: false, error: error.message, path: rel(file), markdown: '' };
  }
}

function listReports() {
  const roots = [
    { dir: dataPath('reports'), kind: 'selfcheck', label: '自检与修复' },
    { dir: dataPath('reports', 'fleet'), kind: 'fleet', label: '实验室验机与对比' },
    { dir: dataPath('diagnosis', 'reports'), kind: 'diagnosis', label: '视觉诊断' },
    { dir: dataPath('calibration', 'reports'), kind: 'calibration', label: '零位标定' }
  ];
  const out = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const file = path.join(root.dir, entry.name);
      const stat = fs.statSync(file);
      let title = entry.name;
      try {
        const head = fs.readFileSync(file, 'utf8').slice(0, 3000);
        const match = head.match(/^#\s+(.+)$/m);
        if (match) title = match[1].trim();
      } catch (_) { /* ignore */ }
      out.push({
        id: dataRel(file),
        name: entry.name,
        title,
        kind: root.kind,
        kindLabel: root.label,
        mtime: stat.mtimeMs,
        size: stat.size
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function resolveReport(id) {
  const target = path.resolve(DATA_ROOT, String(id || '').replace(/\//g, path.sep));
  const roots = [
    dataPath('reports'),
    dataPath('diagnosis', 'reports'),
    dataPath('calibration', 'reports')
  ];
  if (!roots.some((root) => within(root, target))) {
    throw Object.assign(new Error('报告路径不合法'), { statusCode: 400 });
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw Object.assign(new Error('报告不存在'), { statusCode: 404 });
  }
  return target;
}

function listCalibration() {
  const base = dataPath('calibration');
  const groups = {
    captures: { dir: path.join(base, 'captures'), label: '手机测量' },
    patches: { dir: path.join(base, 'patches'), label: '候选补丁' },
    scripts: { dir: path.join(base, 'scripts'), label: '人工 apply 脚本' },
    backups: { dir: path.join(base, 'backups'), label: '原始备份' },
    reports: { dir: path.join(base, 'reports'), label: '标定记录' },
    state: { dir: path.join(base, 'state'), label: '识别状态' }
  };
  const out = {};
  for (const [key, meta] of Object.entries(groups)) {
    let files = [];
    try {
      const entries = fs.readdirSync(meta.dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) {
          const file = path.join(meta.dir, entry.name);
          const stat = fs.statSync(file);
          files.push({ id: dataRel(file), name: entry.name, mtime: stat.mtimeMs, size: stat.size });
        } else if (key === 'state' && entry.isDirectory()) {
          const subDir = path.join(meta.dir, entry.name);
          for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
            if (!sub.isFile()) continue;
            const file = path.join(subDir, sub.name);
            const stat = fs.statSync(file);
            files.push({ id: dataRel(file), name: `${entry.name}/${sub.name}`, mtime: stat.mtimeMs, size: stat.size });
          }
        }
      }
      files = files.sort((a, b) => b.mtime - a.mtime).slice(0, 40);
    } catch (_) { /* missing dir is fine */ }
    out[key] = { label: meta.label, files };
  }
  return out;
}

function listKb() {
  const dir = path.join(KB_ROOT, 'cases');
  const cases = [];
  try {
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
    for (const name of files) {
      try {
        const raw = fs.readFileSync(path.join(dir, name), 'utf8');
        const data = JSON.parse(raw);
        cases.push({
          id: data.id || name.replace(/\.json$/, ''),
          file: dataRel(path.join(dir, name)),
          title: redactIps(data.title || ''),
          component: data.component || 'unknown',
          autoRepairable: data.autoRepairable === true,
          checkIds: data.checkIds || [],
          signature: data.signature || null,
          playbook: data.playbook || [],
          preconditions: data.preconditions || null,
          verification: data.verification || null,
          stats: data.stats || {},
          source: data.source || 'seed',
          confidence: data.confidence || null,
          degraded: data.degraded === true,
          cooldownMs: data.cooldownMs || null,
          recurrences: data.recurrences || 0,
          notes: redactIps(data.notes || ''),
          caveats: (data.caveats || []).map(redactIps),
          createdAt: data.createdAt || null,
          updatedAt: data.updatedAt || null,
          containsIp: /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(raw)
        });
      } catch (_) { /* skip malformed */ }
    }
  } catch (_) { /* no kb */ }
  cases.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

  const events = [];
  const eventFile = path.join(KB_ROOT, 'events.jsonl');
  try {
    const lines = fs.readFileSync(eventFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    for (const line of lines.slice(-300)) {
      try {
        const data = JSON.parse(line);
        events.push({
          ts: data.ts || null,
          kind: data.kind || 'event',
          unitId: data.unitId || null,
          component: data.component || null,
          caseId: data.caseId || null,
          status: data.status || null,
          effective: data.effective === true,
          planSource: data.planSource || null,
          executedSource: data.executedSource || null,
          durationMs: data.durationMs || 0,
          note: redactIps(data.note || ''),
          attempts: data.attempts || [],
          targetResults: data.targetResults || []
        });
      } catch (_) { /* skip malformed */ }
    }
  } catch (_) { /* no events */ }
  events.reverse();

  const summary = {
    cases: cases.length,
    autoRepairable: cases.filter((item) => item.autoRepairable).length,
    degraded: cases.filter((item) => item.degraded).length,
    learned: cases.filter((item) => item.source !== 'seed').length,
    attempts: cases.reduce((sum, item) => sum + Number(item.stats.attempts || 0), 0),
    successes: cases.reduce((sum, item) => sum + Number(item.stats.successes || 0), 0),
    events: events.length
  };
  summary.successRate = summary.attempts
    ? Math.round((summary.successes / summary.attempts) * 1000) / 10
    : null;
  return { cases, events, summary };
}

function listImages() {
  const dir = dataPath('diagnosis', 'images');
  try {
    return fs.readdirSync(dir)
      .filter((name) => /\.(png|jpe?g|webp|gif)$/i.test(name))
      .map((name) => {
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        return { path: dataRel(file), name, mtime: stat.mtimeMs, size: stat.size };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 60);
  } catch (_) {
    return [];
  }
}

module.exports = { loadRulesInfo, listKb, listReports, resolveReport, listCalibration, listImages };
