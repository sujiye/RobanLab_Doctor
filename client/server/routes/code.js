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
const { codeTarget, robotStillConnected, resolveSessionRobot } = require('../robots.js');
const { withRemoteDeviceLock } = require('../locks.js');

async function handleCode(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/code/inspect') {
    const body = await readJson(req);
    const session = body.sessionId ? getSession(body.sessionId) : null;
    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const doInspect = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runInspect(ctx, {
        targetPath: body.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        pythonBin: body.pythonBin,
        logPath: body.logPath,
        errorText: body.errorText,
        writeReport: false
      });
      return { out, logs: ctx._logs };
    };
    const { out, logs } = mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码检查', doInspect, { robot })
      : await doInspect();
    sendJson(res, 200, {
      ok: true,
      inspection: out.inspection,
      logs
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

    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const doDiagOrFix = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const lastSelfcheck = latestRunForModel(session.id, mode === 'remote' ? startHost : null);

      const input = {
        targetPath: body.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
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
        if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
          throw Object.assign(new Error('机器人连接已变更，旧诊断结果已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
        }
        rememberCodeDiagnosis(session, agent, body.targetPath, robot);
        return { kind: 'diagnose', payload: { ok: true, agent, logs: ctx._logs } };
      }

      const taskMode = body.taskMode === undefined || body.taskMode === null || body.taskMode === ''
        ? 'repair'
        : String(body.taskMode).trim();
      if (!['repair', 'modify'].includes(taskMode)) {
        throw Object.assign(new Error(`不支持的 taskMode：${taskMode}（仅支持 repair 或 modify）`), {
          statusCode: 400,
          code: 'INVALID_TASK_MODE'
        });
      }

      let fixer;
      if (taskMode === 'modify') {
        const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
        if (!instruction) {
          throw Object.assign(new Error('按需求修改代码必须填写自然语言修改需求（instruction）'), {
            statusCode: 400,
            code: 'INSTRUCTION_REQUIRED'
          });
        }
        if (instruction.length > 2000) {
          throw Object.assign(new Error('修改需求长度不能超过 2000 字符'), {
            statusCode: 400,
            code: 'INVALID_INSTRUCTION'
          });
        }
        const { inspection } = await codeRepairWorkflow.runInspect(ctx, input);
        ({ fixer } = await codeRepairWorkflow.runGenerateFix(ctx, {
          ...input,
          taskMode: 'modify',
          instruction,
          targetPath: inspection.targetPath,
          inspection
        }));
      } else {
        // repair 模式：只认同一会话、同一机器人和同一版本的诊断，客户端不能改写故障分类。
        const saved = session.lastCodeDiagnosis;
        if (!saved || saved.mode !== mode || ![saved.requestedPath, saved.targetPath].includes(body.targetPath) ||
            saved.host !== (mode === 'remote' ? startHost : null)) {
          throw Object.assign(new Error('请先对当前文件执行诊断'), { statusCode: 428, code: 'DIAGNOSIS_REQUIRED' });
        }
        const { inspection } = await codeRepairWorkflow.runInspect(ctx, input);
        if (inspection.baseHash !== saved.baseHash || inspection.targetPath !== saved.targetPath) {
          throw Object.assign(new Error('文件已变化，请重新诊断'), { statusCode: 409, code: 'HASH_MISMATCH' });
        }
        ({ fixer } = await codeRepairWorkflow.runGenerateFix(ctx, {
          ...input,
          taskMode: 'repair',
          targetPath: saved.targetPath,
          diagnosis: saved.diagnosis,
          inspection
        }));
      }
      if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
        throw Object.assign(new Error('机器人连接已变更，旧补丁计划已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      }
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
          taskMode,
          host: startHost,
          connectSeq: startSeq,
          targetPath: proposed.targetPath,
          baseHash: proposed.preview.baseHash,
          proposedHash: proposed.preview.proposedHash,
          edits: proposed.edits,
          newContent: undefined,
          reason: proposed.reason || (taskMode === 'modify' ? '按自然语言需求生成受控修改补丁' : 'DeepSeek Agent 自动诊断修复'),
          pythonBin: body.pythonBin || null,
          canApply: true
        });
      }
      return { kind: 'fix', payload: { ok: true, taskMode, planId, expiresAt, fixer, logs: ctx._logs } };
    };
    const resObj = mode === 'remote'
      ? await withRemoteDeviceLock(session, pathname === '/api/code/diagnose' ? '远端代码诊断' : '远端补丁生成', doDiagOrFix, { robot })
      : await doDiagOrFix();
    sendJson(res, 200, resObj.payload);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/code/preview') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    pruneCodePlans(session);
    const robot = codeTarget(session, body);
    const mode = resolveCodeMode(body.mode, session, robot);
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const doPreview = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runPreview(ctx, {
        targetPath: body.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        expectedBaseHash: body.expectedBaseHash,
        edits: body.edits,
        newContent: body.newContent,
        reason: body.reason,
        pythonBin: body.pythonBin,
        logPath: body.logPath,
        errorText: body.errorText
      });
      if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
        throw Object.assign(new Error('预览期间机器人连接已变更，旧预览结果已作废，请重新预览'), {
          statusCode: 409,
          code: 'ROBOT_CHANGED'
        });
      }
      return { out, logs: ctx._logs };
    };
    const { out, logs } = mode === 'remote'
      ? await withRemoteDeviceLock(session, '远端代码补丁预览', doPreview, { robot })
      : await doPreview();

    const planId = crypto.randomUUID();
    const createdAt = Date.now();
    session.codePlans.set(planId, {
      id: planId,
      createdAt,
      expiresAt: createdAt + PLAN_TTL_MS,
      mode,
      host: startHost,
      connectSeq: startSeq,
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
      logs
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
    const robot = plan.mode === 'remote'
      ? ((session.robots || []).find((r) => r && r.host === plan.host) || null)
      : null;
    if (plan.mode === 'remote' && (!robot || (plan.connectSeq != null && robot.connectSeq != null && plan.connectSeq !== robot.connectSeq))) {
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
    const applyHost = plan.mode === 'remote' ? plan.host : null;
    const applyConnectSeq = robot ? robot.connectSeq : null;
    const doApply = async () => {
      const ctx = makeCodeCtx(session, plan.mode, { skipLockCheck: plan.mode === 'remote', robot });
      const recheck = body.recheckAfterApply === true && modelService.hasKey();
      const out = await codeRepairWorkflow.runApply(ctx, {
        recheckWithDiagnose: recheck,
        llm: recheck ? modelService.getRuntimeCredentials() : undefined,
        lastSelfcheck: recheck ? latestRunForModel(session.id, applyHost) : undefined,
        targetPath: plan.targetPath,
        mode: plan.mode,
        allowedRoots: serverAllowedCodeRoots(plan.mode, session, robot),
        expectedBaseHash: plan.baseHash,
        edits: plan.edits,
        newContent: plan.newContent,
        reason: plan.reason,
        pythonBin: plan.pythonBin,
        confirm: true,
        autoRollbackOnVerifyFail: body.autoRollbackOnVerifyFail === true,
        reportDir: codeReportDir()
      });
      return { out, logs: ctx._logs };
    };
    let appliedResult;
    try {
      appliedResult = plan.mode === 'remote'
        ? await withRemoteDeviceLock(session, '远端代码补丁写入', doApply, { robot })
        : await doApply();
    } catch (err) {
      const extra = err && (err.extra || err.details);
      if (err && extra && extra.backupPath && (err.code === 'POST_WRITE_HASH_MISMATCH' || extra.committed === true)) {
        const failedBackupRecord = {
          id: crypto.randomUUID(),
          appliedAt: new Date().toISOString(),
          mode: plan.mode,
          host: plan.mode === 'remote' ? (plan.host || null) : null,
          robotAlias: robot ? (robot.alias || null) : null,
          connectSeq: plan.mode === 'remote' ? applyConnectSeq : null,
          targetPath: extra.targetPath || plan.targetPath,
          baseHash: extra.baseHash || plan.baseHash,
          newHash: extra.actualHash || null,
          backupPath: extra.backupPath,
          reason: plan.reason,
          verificationStatus: err.code === 'POST_WRITE_HASH_MISMATCH' ? 'post_write_hash_mismatch' : 'post_write_verify_failed',
          rolledBackAt: null
        };
        session.codeBackups.unshift(failedBackupRecord);
        if (session.codeBackups.length > 50) session.codeBackups.length = 50;
      }
      throw err;
    }
    const { out, logs } = appliedResult;

    if (out.postFixDiagnosis) rememberCodeDiagnosis(session, out.postFixDiagnosis, plan.targetPath, robot);
    const backupRecord = {
      id: crypto.randomUUID(),
      appliedAt: out.apply.appliedAt,
      mode: plan.mode,
      host: plan.mode === 'remote' ? (plan.host || null) : null,
      robotAlias: robot ? (robot.alias || null) : null,
      connectSeq: plan.mode === 'remote' ? applyConnectSeq : null,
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
      logs
    });
    return true;
  }
}

module.exports = { handleCode };
