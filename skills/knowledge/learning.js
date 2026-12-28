'use strict';

const safety = require('../safety.js');
const fs = require('fs');
const path = require('path');
const {
  ensureLayout, EVENTS_FILE, CASE_SUBDIR, slug, shortHash, resolveDir, nowIso,
  loadCaseById, SCHEMA_VERSION
} = require('./store.js');

/* ------------------------------------------------------------------ *
 * 写入
 * ------------------------------------------------------------------ */

function probeSnapshot(probe) {
  if (!probe) return null;
  return {
    usbCam: probe.usbCam,
    usbServo: probe.usbServo,
    chinCameraNode: probe.chinCameraNode,
    realsenseNode: probe.realsenseNode,
    bodyhubState: probe.bodyhubState,
    masterId: probe.masterId,
    rates: probe.rates,
    tempZeroIds: probe.tempZeroIds,
    dxlBulkReadErrors: probe.logs ? probe.logs.dxlBulkReadErrors : null,
    deadProcessNames: probe.logs ? probe.logs.deadProcessNames : null,
    batteryVoltage: probe.battery ? probe.battery.voltage : null
  };
}

function recordEvent(dir, event) {
  ensureLayout(dir);
  const clean = safety.redactIps(event);
  fs.appendFileSync(path.join(dir, EVENTS_FILE), `${JSON.stringify(clean)}\n`, 'utf8');
}

function writeCaseFile(dir, item) {
  ensureLayout(dir);
  const clean = safety.redactIps({ ...item });
  const target = clean.__file || path.join(dir, CASE_SUBDIR, `${slug(clean.id)}.json`);
  delete clean.__file;
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
}

function learnedCaseId(outcome) {
  const checks = (outcome.unitChecks || []).slice().sort().join('|');
  return `learned-${slug(outcome.component)}-${shortHash(checks)}`;
}

function targetResultsFor(outcome, verify) {
  const after = new Map(
    ((verify && Array.isArray(verify.targets) ? verify.targets : []) || []).map((target) => [
      target.id,
      target.status
    ])
  );
  const ids = outcome.targets || [];
  return ids
    .filter((id) => after.has(id))
    .map((id) => ({ id, status: after.get(id) }));
}

function isEffective(outcome, targetResults) {
  if (outcome.status !== 'success') return false;
  if (!targetResults.length) return true; // 没有复检目标时按动作自报结果
  return targetResults.every((target) => target.status === 'ok');
}

/**
 * 把实际执行结果写入知识库（事件 + 案例统计 + 自动习得）。
 *
 * @returns {{dir, eventsFile, eventsWritten, casesWritten, casesUpdated, skippedOutcomes}}
 */
async function applyOutcomes(dirInput, { outcomes = [], verify = null, probe = null, timestamp } = {}) {
  const dir = resolveDir(dirInput);
  const ts = timestamp || nowIso();
  const result = {
    dir,
    eventsFile: path.join(dir, EVENTS_FILE),
    eventsWritten: 0,
    casesWritten: [],
    casesUpdated: [],
    skippedOutcomes: []
  };
  ensureLayout(dir);

  for (const outcome of outcomes) {
    if (!outcome || (outcome.status !== 'success' && outcome.status !== 'failed')) {
      result.skippedOutcomes.push(outcome && outcome.unitId ? outcome.unitId : 'unknown');
      continue;
    }

    const targetResults = targetResultsFor(outcome, verify);
    const effective = isEffective(outcome, targetResults);
    const event = {
      ts,
      kind: 'repair-attempt',
      unitId: outcome.unitId,
      component: outcome.component,
      planSource: outcome.planSource,
      executedSource: outcome.executedSource,
      caseId: outcome.caseId || null,
      kbPlaybookStatus: outcome.kbPlaybookStatus || null,
      status: outcome.status,
      effective,
      targetResults,
      playbook: outcome.usedPlaybook || [],
      attempts: (outcome.attempts || []).map((attempt) => ({
        action: attempt.action,
        attempt: attempt.attempt,
        status: attempt.status
      })),
      durationMs: outcome.durationMs,
      evidence: probeSnapshot(probe),
      note: outcome.failureNote || undefined
    };
    recordEvent(dir, event);
    result.eventsWritten += 1;

    // 命中知识库的经验 → 更新统计
    if (outcome.caseId) {
      const existing = loadCaseById(dir, outcome.caseId);
      if (existing) {
        const updated = { ...existing };
        updated.stats = {
          attempts: 0,
          successes: 0,
          failures: 0,
          lastOutcome: null,
          lastAttemptAt: null,
          ...(updated.stats || {})
        };
        updated.stats.attempts += 1;
        const kbSuccess = outcome.kbPlaybookStatus === 'success' && effective;
        if (kbSuccess) updated.stats.successes += 1;
        else updated.stats.failures += 1;
        updated.stats.lastOutcome = kbSuccess ? 'success' : 'failed';
        updated.stats.lastAttemptAt = ts;
        updated.updatedAt = ts;
        updated.lastEvidence = probeSnapshot(probe);
        if (kbSuccess) {
          updated.degraded = false;
          delete updated.lastFailure;
        } else {
          updated.degraded =
            updated.stats.failures >= 2 && updated.stats.successes === 0;
          updated.lastFailure = {
            at: ts,
            status: outcome.status,
            note: outcome.failureNote || ''
          };
        }
        writeCaseFile(dir, updated);
        result.casesUpdated.push(updated.id);
      } else {
        result.skippedOutcomes.push(`missing-case:${outcome.caseId}`);
      }
    }

    // 自行尝试（或知识库失败后的回退）成功 → 自动习得新案例
    const selfAttempted =
      outcome.executedSource === 'generated' || outcome.executedSource === 'kb+fallback';
    if (selfAttempted && effective) {
      const caseId = learnedCaseId(outcome);
      const existing = loadCaseById(dir, caseId);
      let learned;
      if (existing) {
        learned = { ...existing };
        learned.stats = {
          attempts: 0,
          successes: 0,
          failures: 0,
          lastOutcome: null,
          lastAttemptAt: null,
          ...(learned.stats || {})
        };
        learned.updatedAt = ts;
      } else {
        learned = {
          schemaVersion: SCHEMA_VERSION,
          id: caseId,
          title: `自动习得：${outcome.title || outcome.component}`,
          component: outcome.component,
          checkIds: (outcome.unitChecks || []).slice(),
          signature: {
            predicates: (outcome.unitPredicates || []).slice(),
            keywords: (outcome.unitKeywords || []).slice()
          },
          autoRepairable: true,
          preconditions: outcome.unitPreconditions || null,
          verification: outcome.verification || null,
          stats: {
            attempts: 0,
            successes: 0,
            failures: 0,
            lastOutcome: null,
            lastAttemptAt: null
          },
          source: 'learned',
          notes: '由自动修复成功路径写入：知识库未命中或命中经验失败后自行尝试成功。',
          createdAt: ts,
          updatedAt: ts
        };
        result.casesWritten.push(caseId);
      }
      learned.playbook = outcome.usedPlaybook && outcome.usedPlaybook.length
        ? outcome.usedPlaybook
        : learned.playbook;
      learned.stats.attempts += 1;
      learned.stats.successes += 1;
      learned.stats.lastOutcome = 'success';
      learned.stats.lastAttemptAt = ts;
      learned.updatedAt = ts;
      if (outcome.caseId) learned.replaces = outcome.caseId;
      learned.lastEvidence = probeSnapshot(probe);
      writeCaseFile(dir, learned);
      if (!result.casesWritten.includes(caseId)) result.casesUpdated.push(caseId);
    }
  }

  return result;
}

/**
 * 记录「修复成功后短时复发」：追加 recurrence 事件，并更新案例复发统计。
 * 这不是一次修复尝试，因此不增加 attempts/successes/failures。
 */
function recordRecurrence(dirInput, recurrence = {}) {
  const dir = resolveDir(dirInput);
  const ts = recurrence.timestamp || nowIso();
  const result = { dir, eventsFile: path.join(dir, EVENTS_FILE), recorded: false, caseId: recurrence.caseId || null };
  ensureLayout(dir);

  recordEvent(dir, {
    ts,
    kind: 'recurrence',
    unitId: recurrence.unitId || null,
    component: recurrence.component || null,
    caseId: recurrence.caseId || null,
    elapsedMs: recurrence.elapsedMs || null,
    evidence: probeSnapshot(recurrence.probe),
    note: recurrence.note || '修复成功后同故障在冷却期内复发'
  });
  result.recorded = true;

  if (recurrence.caseId) {
    const existing = loadCaseById(dir, recurrence.caseId);
    if (existing) {
      const updated = { ...existing };
      updated.recurrences = (updated.recurrences || 0) + 1;
      updated.lastRecurrence = {
        at: ts,
        elapsedMs: recurrence.elapsedMs || null,
        previousSuccessAt: recurrence.previousSuccessAt || null,
        note: recurrence.note || ''
      };
      updated.updatedAt = ts;
      writeCaseFile(dir, updated);
      result.caseUpdated = true;
    }
  }
  return result;
}

module.exports = { recordEvent, recordRecurrence, applyOutcomes, learnedCaseId, probeSnapshot };
