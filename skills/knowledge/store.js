'use strict';

const path = require('path');
const repair = require('../repair.js');
const fs = require('fs');
const crypto = require('crypto');
const safety = require('../safety.js');

const DEFAULT_DIR = path.join(__dirname, '../..', 'kb');
const CASE_SUBDIR = 'cases';
const EVENTS_FILE = 'events.jsonl';
const ACTION_IDS = Object.keys(repair.ACTIONS);
const SCHEMA_VERSION = 1;

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

const LOCKS = new Map();

function withFileLock(key, fn) {
  const prev = LOCKS.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  LOCKS.set(key, run.catch(() => {}));
  return run;
}

function resolveDir(input) {
  const dir = input || DEFAULT_DIR;
  return path.isAbsolute(dir) ? dir : path.resolve(dir);
}

function ensureLayout(dir) {
  fs.mkdirSync(path.join(dir, CASE_SUBDIR), { recursive: true });
}

function slug(value) {
  const s = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'case';
}

function shortHash(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 8);
}

function nowIso() {
  return new Date().toISOString();
}

/* ------------------------------------------------------------------ *
 * 加载与校验
 * ------------------------------------------------------------------ */

function listCaseFiles(dir) {
  const caseDir = path.join(dir, CASE_SUBDIR);
  try {
    return fs
      .readdirSync(caseDir)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => path.join(caseDir, name));
  } catch (_) {
    return [];
  }
}

function loadCases(dir) {
  const cases = [];
  const warnings = [];
  for (const file of listCaseFiles(resolveDir(dir))) {
    try {
      let item = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (safety.hasIp(item)) {
        warnings.push(`${path.basename(file)}: 包含 IP/主机地址，已按 ATTENTION 规则脱敏并忽略`);
        item = safety.redactIps(item);
      }
      item.__file = file;
      cases.push(item);
    } catch (err) {
      warnings.push(`${path.basename(file)}: ${err.message}`);
    }
  }
  return { cases, warnings };
}

function loadCaseById(dir, id) {
  return loadCases(dir).cases.find((item) => item.id === id) || null;
}

function validatePlaybook(playbook) {
  const errors = [];
  if (!Array.isArray(playbook) || playbook.length === 0) {
    errors.push('playbook 为空');
    return { ok: false, errors };
  }
  for (const step of playbook) {
    if (!step || typeof step !== 'object' || !step.action) {
      errors.push('步骤缺少 action');
    } else if (!ACTION_IDS.includes(step.action)) {
      errors.push(`未授权动作：${step.action}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function validateCase(item) {
  const errors = [];
  if (!item || typeof item !== 'object') return { ok: false, errors: ['案例不是对象'] };
  if (safety.hasIp(item)) errors.push('案例包含机器人 IP/主机地址，必须删除后重试');
  if (!item.id) errors.push('缺少 id');
  if (!item.component) errors.push('缺少 component');
  if (!Array.isArray(item.checkIds) || item.checkIds.length === 0) errors.push('checkIds 为空');
  if (item.schemaVersion != null && item.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion 不支持：${item.schemaVersion}`);
  }
  if (item.autoRepairable === true) {
    const playbook = validatePlaybook(item.playbook);
    if (!playbook.ok) errors.push(...playbook.errors);
  }
  if (item.signature && item.signature.predicates && !Array.isArray(item.signature.predicates)) {
    errors.push('signature.predicates 必须是数组');
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  loadCases, ensureLayout, EVENTS_FILE, CASE_SUBDIR, slug, shortHash, resolveDir, nowIso,
  loadCaseById, SCHEMA_VERSION, validatePlaybook, DEFAULT_DIR, ACTION_IDS, validateCase
};
