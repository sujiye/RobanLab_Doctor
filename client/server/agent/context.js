'use strict';

const { runs } = require('../runtime.js');

function compactProbeForModel(probe) {
  if (!probe) return null;
  return {
    robotModel: probe.robotModel || null,
    bodyhubState: probe.bodyhubState || null,
    masterId: probe.masterId == null ? null : probe.masterId,
    poseQueue: probe.poseQueue == null ? null : probe.poseQueue,
    jointQueue: probe.jointQueue == null ? null : probe.jointQueue,
    batteryVoltage: probe.battery && Number.isFinite(Number(probe.battery.voltage))
      ? Number(probe.battery.voltage) : null,
    nodeCount: probe.nodeCount == null ? null : probe.nodeCount,
    jointCount: probe.jointCount == null ? null : probe.jointCount,
    servoScanCount: Array.isArray(probe.servoScanIds) ? probe.servoScanIds.length : null,
    rates: probe.rates || null,
    tempZeroIds: probe.tempZeroIds || [],
    dxlBulkReadErrors: probe.logs ? probe.logs.dxlBulkReadErrors : null,
    chinCameraNode: probe.chinCameraNode || null,
    realsenseNode: probe.realsenseNode || null
  };
}

function compactRunForModel(run) {
  const result = run.result || {};
  return {
    label: run.label || null,
    robotAlias: (run.robot && run.robot.alias) || null,
    action: run.action || null,
    demo: run.demo === true,
    status: run.status || null,
    finishedAt: run.finishedAt ? new Date(run.finishedAt).toISOString() : null,
    durationMs: run.finishedAt && run.startedAt ? run.finishedAt - run.startedAt : null,
    summary: result.summary || null,
    probe: compactProbeForModel(result.probe),
    checks: (result.checks || [])
      .filter((item) => item.status !== 'ok')
      .slice(0, 20)
      .map((item) => ({ id: item.id, status: item.status, detail: String(item.detail || '').slice(0, 300) })),
    checksTotal: (result.checks || []).length,
    findings: (result.findings || []).slice(0, 8).map((item) => ({
      id: item.id, severity: item.severity, category: item.category,
      statement: String(item.statement || '').slice(0, 400), confidence: item.confidence
    })),
    hypotheses: (result.hypotheses || []).slice(0, 6).map((item) => ({
      id: item.id, statement: String(item.statement || '').slice(0, 500),
      confidence: item.confidence, evidence: (item.evidence || []).slice(0, 8)
    })),
    needsUserInput: (result.needsUserInput || []).slice(0, 8),
    plans: (result.plans || []).slice(0, 10).map((plan) => ({
      unitId: plan.unitId, title: plan.title, status: plan.status, source: plan.source,
      severity: plan.severity, caseId: plan.caseId || null, caseTitle: plan.caseTitle || null,
      score: plan.score == null ? null : plan.score, playbook: plan.playbook || [],
      reason: String(plan.reason || '').slice(0, 600)
    })),
    planSummary: result.planSummary || null,
    kbLookups: (result.kbLookups || []).filter((item) => item.matched).slice(0, 10).map((item) => ({
      unitId: item.unitId, caseId: item.matchedCaseId, title: item.matchedTitle,
      score: item.score, degraded: item.degraded, status: item.status, source: item.source
    })),
    repairParallel: result.repairParallel ? {
      mode: result.repairParallel.mode,
      summary: result.repairParallel.summary,
      outcomes: (result.repairParallel.outcomes || []).slice(0, 12).map((outcome) => ({
        unitId: outcome.unitId, component: outcome.component, status: outcome.status,
        planSource: outcome.planSource, executedSource: outcome.executedSource || null,
        caseId: outcome.caseId || null, durationMs: outcome.durationMs || 0,
        attempts: outcome.attempts || [], failureNote: outcome.failureNote || null
      }))
    } : null,
    repair: result.repair ? {
      action: result.repair.action, status: result.repair.status,
      verification: result.repair.verification || null
    } : null,
    verify: result.verify ? {
      verified: result.verify.verified,
      before_summary: result.verify.before_summary,
      after_summary: result.verify.after_summary,
      changes: result.verify.changes || []
    } : null,
    safety: result.safety ? {
      approved: result.safety.approved,
      violations: result.safety.violations || [],
      motionActions: result.safety.motionActions || [],
      execute: result.safety.execute,
      rules: result.safety.rules ? { sha256: result.safety.rules.sha256 } : null
    } : null,
    kbWrite: result.kbWrite || null,
    reportPath: result.reportPath || null,
    calibration: result.calibration ? {
      plan: result.calibration.plan ? {
        jointId: result.calibration.plan.jointId,
        layer: result.calibration.plan.layer,
        expectedAngle: result.calibration.plan.expectedAngle,
        actualAngle: result.calibration.plan.actualAngle,
        delta: result.calibration.plan.delta,
        sign: result.calibration.plan.sign,
        status: result.calibration.plan.status,
        warnings: result.calibration.plan.warnings || []
      } : null,
      measurement: result.calibration.measurement,
      offset: result.calibration.offset ? {
        jointId: result.calibration.offset.jointId,
        layer: result.calibration.offset.layer,
        currentOffset: result.calibration.offset.currentOffset,
        candidateOffset: result.calibration.offset.candidateOffset,
        delta: result.calibration.offset.delta,
        sign: result.calibration.offset.sign,
        warnings: result.calibration.offset.warnings || []
      } : null,
      verify: result.calibration.verify,
      reportPath: result.calibration.reportPath
    } : null,
    general: result.general ? {
      symptom: result.general.symptom,
      visualEvidence: result.general.visualEvidence ? {
        images: (result.general.visualEvidence.images || []).length,
        hasObservations: result.general.visualEvidence.hasObservations,
        missing: result.general.visualEvidence.missing || [],
        observations: result.general.visualEvidence.visionObservations || null
      } : null,
      generalDiagnosis: result.general.generalDiagnosis ? {
        hypotheses: (result.general.generalDiagnosis.hypotheses || []).slice(0, 6).map((item) => ({
          id: item.id, category: item.category, cause: String(item.cause || '').slice(0, 500),
          confidence: item.confidence, evidence: item.evidence || [],
          nextChecks: item.nextChecks || [], manualActions: item.manualActions || []
        })),
        needsUserInput: result.general.generalDiagnosis.needsUserInput || [],
        recommendedWorkflow: result.general.generalDiagnosis.recommendedWorkflow || null
      } : null,
      activeTests: result.general.activeTests ? {
        tests: result.general.activeTests.tests || [],
        steps: (result.general.activeTests.steps || []).slice(0, 14).map((step) => ({
          id: step.id, status: step.status, detail: String(step.detail || '').slice(0, 320)
        }))
      } : null,
      reportPath: result.general.reportPath
    } : null,
    jointIdentify: result.jointIdentify ? {
      phase: result.jointIdentify.phase,
      status: result.jointIdentify.status,
      jointId: result.jointIdentify.jointId,
      zeroAngle: result.jointIdentify.zeroAngle,
      candidates: (result.jointIdentify.candidates || []).slice(0, 5)
    } : null
  };
}

function latestRunForModel(sessionId, host) {
  if (host === '__none__') return null;
  const hostFilter = typeof host === 'string' ? host : null;
  let latest = null;
  for (const run of runs.values()) {
    if (!sessionId || run.sessionId !== sessionId) continue;
    if (run.status !== 'completed' || !run.result) continue;
    if (hostFilter !== null && !(run.robot && run.robot.host === hostFilter)) continue;
    if (!latest || (run.startedAt || 0) > (latest.startedAt || 0)) latest = run;
  }
  return latest ? compactRunForModel(latest) : null;
}

module.exports = { compactRunForModel, latestRunForModel };
