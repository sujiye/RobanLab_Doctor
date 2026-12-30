'use strict';

const safety = require('../safety.js');
const { loadCases } = require('./store.js');

function readPath(obj, dotted) {
  if (obj == null || !dotted) return undefined;
  return String(dotted)
    .split('.')
    .reduce((node, key) => (node == null ? undefined : node[key]), obj);
}

/* ------------------------------------------------------------------ *
 * 匹配
 * ------------------------------------------------------------------ */

function matchPredicates(predicates, probe) {
  const reasons = [];
  for (const predicate of predicates || []) {
    if (/(^|\.)(ip|host|hostname|address|remoteHost|sshHost)$/i.test(String(predicate.path || ''))) {
      return {
        passed: false,
        reasons: ['知识库不得使用 IP/主机地址作为匹配条件（ATTENTION 规则 1）']
      };
    }
    const actual = readPath(probe, predicate.path);
    const expected = predicate.value;
    if (safety.hasIp(expected)) {
      return {
        passed: false,
        reasons: ['知识库谓词值包含 IP（ATTENTION 规则 1）']
      };
    }
    let ok = false;
    switch (predicate.op) {
      case 'eq':
        ok = String(actual) === String(expected);
        break;
      case 'ieq':
        ok = String(actual).toLowerCase() === String(expected).toLowerCase();
        break;
      case 'ne':
        ok = String(actual) !== String(expected);
        break;
      case 'in':
        ok = Array.isArray(expected) && expected.some((v) => String(v) === String(actual));
        break;
      case 'contains':
        ok = String(actual == null ? '' : actual).includes(String(expected));
        break;
      case 'truthy':
        ok = Boolean(actual);
        break;
      case 'gte':
        ok = Number(actual) >= Number(expected);
        break;
      case 'lte':
        ok = Number(actual) <= Number(expected);
        break;
      default:
        ok = false;
        reasons.push(`未知谓词操作符：${predicate.op}`);
    }
    reasons.push(
      `${predicate.path} ${predicate.op} ${JSON.stringify(expected)}` +
        ` -> ${JSON.stringify(actual)} (${ok ? 'ok' : 'no'})`
    );
    if (!ok) return { passed: false, reasons };
  }
  return { passed: true, reasons };
}

function scoring(unit, item, probe) {
  if (item.component !== unit.component) {
    return { applicable: false, score: 0, reasons: [`component 不一致：${item.component}`] };
  }
  const predicates = item.signature && item.signature.predicates;
  const predicateResult = matchPredicates(predicates, probe);
  if (!predicateResult.passed) {
    return { applicable: false, score: 0, reasons: predicateResult.reasons };
  }

  const caseChecks = item.checkIds || [];
  const overlap = caseChecks.filter((checkId) => (unit.checks || []).includes(checkId)).length;
  const checkScore = caseChecks.length ? overlap / caseChecks.length : 0;

  const keywords = (item.signature && item.signature.keywords) || [];
  const text = (unit.findings || []).map((finding) => finding.statement || '').join(' ');
  const hits = keywords.filter((keyword) => text.includes(keyword)).length;
  const keywordScore = keywords.length ? hits / keywords.length : 0;

  const score = 0.5 + 0.3 * checkScore + 0.2 * keywordScore;
  return {
    applicable: true,
    score: Number(score.toFixed(3)),
    reasons: [
      ...predicateResult.reasons,
      `check_overlap=${overlap}/${caseChecks.length}`,
      `keyword_hits=${hits}/${keywords.length}`
    ]
  };
}

function isDegraded(item) {
  const stats = item.stats || {};
  return (
    item.degraded === true ||
    ((stats.failures || 0) >= 2 && (stats.successes || 0) === 0)
  );
}

/**
 * 冷却期检查：同一经验刚成功修复过，若冷却期内同故障再次出现，
 * 说明修复只是临时缓解（例如 USB 重新枚举），不应继续自动重启。
 */
function cooldownState(item) {
  const cooldownMs = Number(item.cooldownMs || 0);
  if (!cooldownMs) return null;
  const stats = item.stats || {};
  if (stats.lastOutcome !== 'success' || !stats.lastAttemptAt) return null;
  const last = Date.parse(stats.lastAttemptAt);
  if (!Number.isFinite(last)) return null;
  const elapsedMs = Date.now() - last;
  if (elapsedMs < 0 || elapsedMs >= cooldownMs) return null;
  return {
    detected: true,
    caseId: item.id,
    cooldownMs,
    elapsedMs,
    previousSuccessAt: stats.lastAttemptAt
  };
}

/**
 * 返回 {caseDef, score, reasons, degraded} 或 null。
 * 只在 component + 谓词都通过时返回候选；分数用于排序。
 */
function findBest(dir, unit, probe) {
  let best = null;
  for (const item of loadCases(dir).cases) {
    const result = scoring(unit, item, probe);
    if (!result.applicable) continue;
    if (!best || result.score > best.score) {
      best = { caseDef: item, score: result.score, reasons: result.reasons };
    }
  }
  if (!best) return null;
  return { ...best, degraded: isDegraded(best.caseDef) };
}

/* ------------------------------------------------------------------ *
 * 前置条件
 * ------------------------------------------------------------------ */

function evaluatePreconditions(preconditions, probe) {
  const reasons = [];
  if (!preconditions) return { ok: true, reasons };
  if (preconditions.bodyhubState) {
    const allowed = preconditions.bodyhubState;
    if (!allowed.includes(probe.bodyhubState)) {
      reasons.push(`BodyHub 状态 ${probe.bodyhubState} 不在允许集合 ${allowed.join('/')}`);
    }
  }
  if (preconditions.masterId !== undefined && probe.masterId !== preconditions.masterId) {
    reasons.push(`masterID=${probe.masterId}，要求 ${preconditions.masterId}`);
  }
  if (preconditions.usbCam && probe.usbCam !== preconditions.usbCam) {
    reasons.push(`/dev/usb_cam=${probe.usbCam}，要求 ${preconditions.usbCam}`);
  }
  if (preconditions.chinLaunch && probe.chinLaunch !== undefined && probe.chinLaunch !== preconditions.chinLaunch) {
    reasons.push(`chin_cam.launch=${probe.chinLaunch}，要求 ${preconditions.chinLaunch}`);
  }
  return { ok: reasons.length === 0, reasons };
}

module.exports = { findBest, evaluatePreconditions, cooldownState, matchPredicates, scoring, isDegraded };
