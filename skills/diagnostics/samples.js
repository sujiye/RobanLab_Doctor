'use strict';

const envProbe = require('../env-probe.js');

function extractBlock(stdout, prefix) {
  const start = String(stdout || '').indexOf(`${prefix}_BEGIN`);
  if (start < 0) return '';
  const from = String(stdout).indexOf('\n', start);
  if (from < 0) return '';
  const end = String(stdout).indexOf(`${prefix}_END`, from);
  if (end < 0) return '';
  return String(stdout).slice(from + 1, end).trim();
}

function num(v) {
  if (v === null || v === undefined) return null;
  const text = String(v).trim();
  if (!text || text === 'NO_DATA' || text === 'UNKNOWN' || text === 'NONE') return null;
  const n = Number.parseFloat(text);
  return Number.isFinite(n) ? n : null;
}

function numList(v) {
  return (String(v || '').match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
}

function intList(v) {
  return (String(v || '').match(/-?\d+/g) || []).map(Number);
}

function fmt(n, digits = 1) {
  return n === null || n === undefined || Number.isNaN(n) ? '—' : Number(n).toFixed(digits);
}

function redactIp(text) {
  return String(text || '').replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]');
}

function frameSummary(text) {
  const raw = String(text || '').trim();
  if (!raw || raw === 'NO_DATA') return '';
  const kv = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    kv[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().replace(/^"|"$/g, '');
  }
  if (kv.width && kv.height) {
    const enc = kv.encoding || kv.format || '';
    return `${kv.width}×${kv.height}${enc ? ` ${enc}` : ''}`;
  }
  return Object.keys(kv).length ? raw.replace(/"/g, '') : '';
}

function yamlSection(text, name) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  let inside = false;
  for (const line of lines) {
    if (new RegExp(`^${name}:`).test(line)) { inside = true; continue; }
    if (!inside) continue;
    if (!/^\s+/.test(line)) {
      if (line.trim() !== '') break;
      continue;
    }
    const m = line.match(/^\s+([a-z_]+):\s*"?(-?[0-9.eE+]+)"?/);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

function compactSample(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function recomputeSummary(checks) {
  const summary = { ok: 0, warn: 0, fail: 0, unknown: 0 };
  for (const c of checks || []) {
    if (summary[c.status] !== undefined) summary[c.status] += 1;
    else summary.unknown += 1;
  }
  return summary;
}

function parseRaw(stdout, stderr) {
  return envProbe.parseKv(`${stdout || ''}\n${stderr || ''}`);
}

module.exports = {
  num, fmt, numList, intList, frameSummary, compactSample, yamlSection, redactIp,
  recomputeSummary, parseRaw, extractBlock
};
