'use strict';

const codeRepairWorkflow = require('../../../workflow/code-repair-workflow.js');
const crypto = require('crypto');
const { readJson, sendJson, sendError } = require('../http/json.js');
const { getSession } = require('../sessions.js');
const {
  resolveCodeMode, makeCodeCtx, serverAllowedCodeRoots, pruneCodePlans,
  rememberCodeDiagnosis, codeReportDir
} = require('../code/plans.js');
const { modelService } = require('../agent/service.js');
const { latestRunForModel } = require('../agent/context.js');
const { PLAN_TTL_MS } = require('../config.js');
const { dataRel } = require('../paths.js');

async function handleCode(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/code/inspect') {
    const body = await readJson(req);
    const session = body.sessionId ? getSession(body.sessionId) : null;
    const mode = resolveCodeMode(body.mode, session);
    const ctx = makeCodeCtx(session, mode);
    const out = await codeRepairWorkflow.runInspect(ctx, {
      targetPath: body.targetPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session),
      pythonBin: body.pythonBin,
      logPath: body.logPath,
      errorText: body.errorText,
      writeReport: false
    });
    sendJson(res, 200, {
      ok: true,
      inspection: out.inspection,
      logs: ctx._logs
    });
    return true;
  }

  if (req.method === 'POST' && ['/api/code/diagnose', '/api/code/generate-fix'].includes(pathname)) {
    const body = await readJson(req, 512 * 1024);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);

    const creds = modelService.getRuntimeCredentials();
    if (!creds.apiKey) {
      sendError(res, 428, '模型未配置：请先通过 /api/model/config 填写 DeepSeek API Key', { code: 'MODEL_NOT_CONFIGURED' });
      return true;
    }

    const mode = resolveCodeMode(body.mode, session);
    const ctx = makeCodeCtx(session, mode);
    const lastSelfcheck = latestRunForModel(session.id);

    const input = {
      targetPath: body.targetPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session),
      symptom: body.symptom || '',
      errorText: body.errorText || '',
      logPath: body.logPath || '',
      pythonBin: body.pythonBin,
      lastSelfcheck,
      llm: {
        apiKey: creds.apiKey,
        baseUrl: creds.baseUrl,
        model: creds.model,
        protocol: body.protocol,
        sessionId: session.id
      },
      maxRounds: body.maxRounds,
      writeReport: false
    };
    if (pathname === '/api/code/diagnose') {
      const { agent } = await codeRepairWorkflow.runDiagnose(ctx, input);
      rememberCodeDiagnosis(session, agent, body.targetPath);
      sendJson(res, 200, { ok: true, agent, logs: ctx._logs });
      return true;
    }

    // 只认同一会话、同一机器人和同一版本的诊断，客户端不能改写故障分类。
    const saved = session.lastCodeDiagnosis;
    if (!saved || saved.mode !== mode || ![saved.requestedPath, saved.targetPath].includes(body.targetPath) ||
        saved.host !== (mode === 'remote' ? session.robot.host : null)) {
      sendError(res, 428, '请先对当前文件执行诊断', { code: 'DIAGNOSIS_REQUIRED' });
      return true;
    }
    const { inspection } = await codeRepairWorkflow.runInspect(ctx, input);
    if (inspection.baseHash !== saved.baseHash || inspection.targetPath !== saved.targetPath) {
      sendError(res, 409, '文件已变化，请重新诊断', { code: 'HASH_MISMATCH' });
      return true;
    }
    const { fixer } = await codeRepairWorkflow.runGenerateFix(ctx, {
      ...input, targetPath: saved.targetPath, diagnosis: saved.diagnosis, inspection
    });
    let planId = null;
    let expiresAt = null;
    const proposed = fixer.proposedPatch;
    if (proposed && proposed.preview && proposed.preview.canApply) {
      planId = crypto.randomUUID();
      const createdAt = Date.now();
      expiresAt = createdAt + PLAN_TTL_MS;
      session.codePlans.set(planId, {
        id: planId,
        createdAt,
        expiresAt,
        mode,
        host: mode === 'remote' && session.robot ? session.robot.host : null,
        targetPath: proposed.targetPath,
        baseHash: proposed.preview.baseHash,
        proposedHash: proposed.preview.proposedHash,
        edits: proposed.edits,
        newContent: undefined,
        reason: proposed.reason || 'DeepSeek Agent 自动诊断修复',
        pythonBin: body.pythonBin || null,
        canApply: true
      });
    }

    sendJson(res, 200, {
      ok: true,
      planId,
      expiresAt,
      fixer,
      logs: ctx._logs
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/code/preview') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);
    const mode = resolveCodeMode(body.mode, session);
    const ctx = makeCodeCtx(session, mode);
    const out = await codeRepairWorkflow.runPreview(ctx, {
      targetPath: body.targetPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session),
      expectedBaseHash: body.expectedBaseHash,
      edits: body.edits,
      newContent: body.newContent,
      reason: body.reason,
      pythonBin: body.pythonBin,
      logPath: body.logPath,
      errorText: body.errorText
    });

    const planId = crypto.randomUUID();
    const createdAt = Date.now();
    session.codePlans.set(planId, {
      id: planId,
      createdAt,
      expiresAt: createdAt + PLAN_TTL_MS,
      mode,
      host: mode === 'remote' && session.robot ? session.robot.host : null,
      targetPath: out.preview.targetPath,
      baseHash: out.preview.baseHash,
      proposedHash: out.preview.proposedHash,
      edits: body.edits,
      newContent: body.newContent,
      reason: String(body.reason || '').trim(),
      pythonBin: body.pythonBin || null,
      canApply: out.preview.canApply
    });

    sendJson(res, 200, {
      ok: true,
      planId,
      expiresAt: createdAt + PLAN_TTL_MS,
      preview: out.preview,
      logs: ctx._logs
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/code/apply') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);

    if (body.confirm !== true) {
      sendError(res, 428, '写入补丁必须显式确认（confirm=true）', { code: 'CONFIRM_REQUIRED' });
      return true;
    }
    const planId = String(body.planId || '').trim();
    const plan = planId ? session.codePlans.get(planId) : null;
    if (!plan) {
      if (planId && session.robotChangedCodePlans && session.robotChangedCodePlans.has(planId)) {
        sendError(res, 409, '机器人连接已变更，旧补丁计划已作废，请重新检查与预览', { code: 'ROBOT_CHANGED' });
        return true;
      }
      if (planId && session.expiredCodePlans && session.expiredCodePlans.has(planId)) {
        sendError(res, 428, '补丁预览计划已过期，请重新预览 Diff 后再应用', { code: 'PLAN_EXPIRED' });
        return true;
      }
      sendError(res, 428, '必须先调用 /api/code/preview 或 /api/code/generate-fix 生成有效补丁预览计划后再应用', { code: 'PLAN_REQUIRED' });
      return true;
    }
    if (Date.now() > plan.expiresAt) {
      session.codePlans.delete(planId);
      sendError(res, 428, '补丁预览计划已过期，请重新预览 Diff 后再应用', { code: 'PLAN_EXPIRED' });
      return true;
    }
    if (plan.mode === 'remote' && (!session.robot || session.robot.host !== plan.host)) {
      session.codePlans.delete(planId);
      sendError(res, 409, '机器人连接已变更，旧补丁计划已作废，请重新检查与预览', { code: 'ROBOT_CHANGED' });
      return true;
    }
    if (body.expectedBaseHash && body.expectedBaseHash !== plan.baseHash) {
      sendError(res, 409, 'expectedBaseHash 与预览计划记录的哈希不一致', { code: 'HASH_MISMATCH' });
      return true;
    }

    // 计划一次性消费，避免重复提交
    session.codePlans.delete(planId);
    const ctx = makeCodeCtx(session, plan.mode);
    const recheck = body.recheckAfterApply === true && modelService.hasKey();
    const out = await codeRepairWorkflow.runApply(ctx, {
      recheckWithDiagnose: recheck,
      llm: recheck ? modelService.getRuntimeCredentials() : undefined,
      lastSelfcheck: recheck ? latestRunForModel(session.id) : undefined,
      targetPath: plan.targetPath,
      mode: plan.mode,
      allowedRoots: serverAllowedCodeRoots(plan.mode, session),
      expectedBaseHash: plan.baseHash,
      edits: plan.edits,
      newContent: plan.newContent,
      reason: plan.reason,
      pythonBin: plan.pythonBin,
      confirm: true,
      autoRollbackOnVerifyFail: body.autoRollbackOnVerifyFail === true,
      reportDir: codeReportDir()
    });

    if (out.postFixDiagnosis) rememberCodeDiagnosis(session, out.postFixDiagnosis, plan.targetPath);
    const backupRecord = {
      id: crypto.randomUUID(),
      appliedAt: out.apply.appliedAt,
      mode: plan.mode,
      targetPath: out.apply.targetPath,
      baseHash: out.apply.baseHash,
      newHash: out.apply.newHash,
      backupPath: out.apply.backupPath,
      reason: out.apply.reason,
      verificationStatus: out.apply.verificationStatus,
      rolledBackAt: out.apply.autoRolledBack ? out.apply.appliedAt : null
    };
    session.codeBackups.unshift(backupRecord);
    if (session.codeBackups.length > 50) session.codeBackups.length = 50;

    sendJson(res, 200, {
      ok: true,
      apply: out.apply,
      postFixDiagnosis: out.postFixDiagnosis,
      recheckError: out.recheckError,
      reportPath: out.reportPath ? dataRel(out.reportPath) : null,
      backup: backupRecord,
      logs: ctx._logs
    });
    return true;
  }
}

module.exports = { handleCode };
