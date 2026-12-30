'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { normalizeEvent, normalizeLayer } = require('./domains.js');

const REPO_ROOT = path.resolve(__dirname, '../..');
const USAGE_FILENAME = 'knowledge-usage.jsonl';
const MAX_READ_EVENTS = 5000;
const MAX_TAIL_BYTES = 2 * 1024 * 1024;

function newRequestId(prefix = 'req') {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

function resolveUsageFile(opts = {}) {
  if (opts.usageFile) return path.resolve(opts.usageFile);
  if (opts.kbDir) return path.join(path.resolve(opts.kbDir), USAGE_FILENAME);
  if (process.env.ROBAN_KB_DIR) return path.join(path.resolve(process.env.ROBAN_KB_DIR), USAGE_FILENAME);
  if (process.env.ROBAN_DATA_DIR) return path.join(path.resolve(process.env.ROBAN_DATA_DIR), 'kb', USAGE_FILENAME);
  return path.join(REPO_ROOT, 'kb', USAGE_FILENAME);
}

const DEFAULT_USAGE_FILE = path.join(REPO_ROOT, 'kb', USAGE_FILENAME);

function isDefaultRepoUsageInTestRunner(opts = {}) {
  const inTest = Boolean(process.env.NODE_TEST_CONTEXT) ||
    (Array.isArray(process.execArgv) && process.execArgv.some((a) => a === '--test' || a.startsWith('--test-'))) ||
    (Array.isArray(process.argv) && process.argv.some((a) => /\.test\.js$/i.test(String(a || ''))));
  if (!inTest || opts.force) return false;
  if (process.env.ROBAN_KB_DIR || process.env.ROBAN_DATA_DIR) return false;
  const resolved = resolveUsageFile(opts);
  return path.resolve(resolved) === path.resolve(DEFAULT_USAGE_FILE);
}

function recordUsage(event, opts = {}) {
  if ((process.env.ROBAN_KB_TELEMETRY_DISABLED === '1' && !opts.force) || isDefaultRepoUsageInTestRunner(opts)) {
    return { ok: true, skipped: true };
  }
  try {
    const file = resolveUsageFile(opts);
    const entry = normalizeEvent(event);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
    return { ok: true, file, entry };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function recordBatch(events = [], opts = {}) {
  if ((process.env.ROBAN_KB_TELEMETRY_DISABLED === '1' && !opts.force) || isDefaultRepoUsageInTestRunner(opts)) {
    return { ok: true, skipped: true, written: 0 };
  }
  if (!Array.isArray(events) || !events.length) return { ok: true, written: 0 };
  try {
    const file = resolveUsageFile(opts);
    const lines = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      lines.push(JSON.stringify(normalizeEvent(ev)));
    }
    if (!lines.length) return { ok: true, written: 0 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
    return { ok: true, file, written: lines.length };
  } catch (err) {
    return { ok: false, error: err.message, written: 0 };
  }
}

function readTailUtf8WithMeta(file, maxBytes = MAX_TAIL_BYTES) {
  const stat = fs.statSync(file);
  if (stat.size <= maxBytes) {
    return { text: fs.readFileSync(file, 'utf8'), fileBytes: stat.size, byteTruncated: false };
  }
  const fd = fs.openSync(file, 'r');
  try {
    const start = Math.max(0, stat.size - maxBytes);
    const len = stat.size - start;
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const nl = text.indexOf('\n');
    return { text: nl === -1 ? '' : text.slice(nl + 1), fileBytes: stat.size, byteTruncated: true };
  } finally {
    fs.closeSync(fd);
  }
}

function readUsageEventsMeta(opts = {}) {
  const file = resolveUsageFile(opts);
  if (!fs.existsSync(file)) {
    return { events: [], truncated: false, fileBytes: 0, eventsScanned: 0 };
  }
  let readRes;
  try {
    readRes = readTailUtf8WithMeta(file, MAX_TAIL_BYTES);
  } catch (_) {
    return { events: [], truncated: false, fileBytes: 0, eventsScanned: 0 };
  }
  const lines = readRes.text.split(/\r?\n/).filter(Boolean);
  const lineTruncated = lines.length > MAX_READ_EVENTS;
  const tail = lines.slice(-MAX_READ_EVENTS);
  const nowMs = Date.now();
  const cutoffMs = opts.days && Number(opts.days) > 0
    ? nowMs - Number(opts.days) * 24 * 60 * 60 * 1000
    : null;
  const callerFilter = opts.caller ? String(opts.caller).trim().toLowerCase() : null;
  const callerGroup = opts.callerGroup ? String(opts.callerGroup).trim().toLowerCase() : null;
  const scope = opts.scope ? String(opts.scope).trim().toLowerCase() : null;
  const layerFilter = opts.layer ? normalizeLayer(opts.layer) : null;

  const events = [];
  for (const line of tail) {
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') continue;
      if (cutoffMs) {
        const t = Date.parse(parsed.ts || '');
        if (!Number.isFinite(t) || t < cutoffMs || t > nowMs + 60000) continue;
      }
      const evCaller = String(parsed.caller || '').toLowerCase();
      if (callerFilter && evCaller !== callerFilter) continue;
      if (callerGroup === 'chat' && evCaller !== 'chat_model') continue;
      if (callerGroup === 'diagnostic' && (evCaller === 'chat_model' || evCaller === 'api_search')) continue;
      if (layerFilter && normalizeLayer(parsed.layer) !== layerFilter) continue;
      if (scope === 'course') {
        const sk = String(parsed.sourceKind || '').toLowerCase();
        const tid = String(parsed.targetId || '');
        if (sk === 'project_design' || tid === 'roban_unknown' || tid.startsWith('RobanLab_Doctor_')) continue;
      }
      events.push(normalizeEvent(parsed));
    } catch (_) {
      // 跳过损坏行，不阻断聚合
    }
  }
  return {
    events,
    truncated: Boolean(readRes.byteTruncated || lineTruncated),
    fileBytes: readRes.fileBytes,
    eventsScanned: tail.length
  };
}

function readUsageEvents(opts = {}) {
  return readUsageEventsMeta(opts).events;
}

module.exports = {
  readUsageEvents, readUsageEventsMeta, USAGE_FILENAME, MAX_READ_EVENTS, MAX_TAIL_BYTES,
  resolveUsageFile, recordUsage, recordBatch, newRequestId
};
