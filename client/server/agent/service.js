'use strict';

const codeRepairWorkflow = require('../../../workflow/code-repair-workflow.js');
const safetyRules = require('../../../skills/safety.js');
const { createModelService } = require('../../model.js');
const knowledgeEngine = require('../../../skills/knowledge-engine.js');
const fs = require('fs');
const { getSession } = require('../sessions.js');
const { resolveCodeMode, makeCodeCtx, serverAllowedCodeRoots, rememberCodeDiagnosis } = require('../code/plans.js');
const { latestRunForModel } = require('./context.js');
const { clipAgentText, readRepoFileForAgent } = require('./repository.js');
const { redactIps, dataRel } = require('../paths.js');
const { sessions } = require('../runtime.js');
const { loadRulesInfo, listKb, listReports, resolveReport } = require('../artifacts.js');
const { KB_ROOT } = require('../config.js');
const { robotReadForAgent, robotTestsForAgent, runWorkflowForAgent } = require('./tasks.js');

/** Agent 调用既有学生代码诊断（多轮）与补丁预演（可选），供其随后 propose_action(code_repair)。 */
async function diagnoseStudentCodeForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const targetPath = String(args.targetPath || '').trim();
  if (!targetPath) throw Object.assign(new Error('diagnose_student_code 需要 targetPath'), { statusCode: 400 });
  const creds = modelService.getRuntimeCredentials();
  if (!creds.apiKey) throw Object.assign(new Error('模型未配置：无法启动学生代码诊断 Agent'), { statusCode: 428, code: 'MODEL_NOT_CONFIGURED' });
  const mode = resolveCodeMode(args.mode || 'auto', session);
  const ctx = makeCodeCtx(session, mode);
  const input = {
    targetPath,
    mode,
    allowedRoots: serverAllowedCodeRoots(mode, session),
    symptom: String(args.symptom || '').slice(0, 1500),
    errorText: String(args.errorText || '').slice(0, 2500),
    lastSelfcheck: latestRunForModel(session.id),
    llm: { apiKey: creds.apiKey, baseUrl: creds.baseUrl, model: creds.model, sessionId: session.id },
    maxRounds: 6,
    writeReport: false
  };
  const diagnosed = await codeRepairWorkflow.runDiagnose(ctx, input);
  const agent = diagnosed.agent;
  rememberCodeDiagnosis(session, agent, targetPath);
  const inspection = agent.inspection || {};
  const diagnosis = agent.diagnosis || null;
  let fix = null;
  let fixError = null;
  if (args.generateFix !== false && diagnosis && diagnosis.shouldRepairCode) {
    try {
      const generated = await codeRepairWorkflow.runGenerateFix(ctx, {
        ...input,
        targetPath: agent.targetPath,
        diagnosis,
        inspection: agent.inspection
      });
      const proposed = generated.fixer && generated.fixer.proposedPatch;
      if (proposed && proposed.preview) {
        const unified = clipAgentText(proposed.preview.diff && proposed.preview.diff.unified, 3500);
        fix = {
          targetPath: proposed.targetPath,
          reason: proposed.reason || '',
          edits: (proposed.edits || []).slice(0, 12).map((e) => ({
            oldText: e.oldText, newText: e.newText,
            ...(e.replaceAll === true ? { replaceAll: true } : {})
          })),
          canApply: proposed.preview.canApply === true,
          status: proposed.preview.status,
          baseHash: proposed.preview.baseHash,
          proposedHash: proposed.preview.proposedHash,
          preflightSyntax: proposed.preview.preflightSyntax || null,
          warnings: (proposed.preview.warnings || []).slice(0, 6),
          added: proposed.preview.diff ? proposed.preview.diff.added : null,
          removed: proposed.preview.diff ? proposed.preview.diff.removed : null,
          unifiedDiff: unified.text,
          unifiedDiffTruncated: unified.truncated
        };
      }
    } catch (err) {
      fixError = { code: err.code || 'PATCH_GENERATION_FAILED', message: redactIps(err.message || '补丁生成失败') };
    }
  }
  return safetyRules.redactIps({
    targetPath: agent.targetPath,
    mode: agent.mode,
    modelRounds: agent.model ? agent.model.roundsUsed : null,
    diagnosis,
    inspection: {
      baseHash: inspection.baseHash,
      lineCount: inspection.lineCount,
      pythonEnv: inspection.pythonEnv || null,
      syntax: inspection.syntax || null,
      summary: inspection.summary || null,
      motionRisk: inspection.motionRisk ? { involvesMotion: inspection.motionRisk.involvesMotion === true } : null,
      findings: (inspection.findings || []).slice(0, 10).map((f) => ({
        ruleId: f.ruleId, severity: f.severity, category: f.category,
        line: f.line == null ? null : f.line,
        message: String(f.message || '').slice(0, 400),
        suggestion: f.suggestion ? String(f.suggestion).slice(0, 300) : null
      }))
    },
    trace: (agent.trace || []).slice(-12).map((t) => ({ tool: t.tool, ok: t.ok, summary: String(t.summary || '').slice(0, 160) })),
    fix,
    fixError,
    note: fix
      ? '补丁仅为预演草案：请调用 propose_action(action="code_repair", targetPath, edits) 交给用户在修复弹窗里查看 Diff 并确认写入。'
      : '未生成可应用补丁；按诊断结论向用户说明下一步。'
  });
}

const modelService = createModelService({
  motionResult: (sessionId,id) => {
    const records = sessions.get(sessionId)?.motionExecutions;
    const record = id ? records?.get(id) : Array.from(records?.values() || []).at(-1);
    return record ? {executionId:record.executionId, testId:record.testId, mode:record.mode,
      evaluation:record.evaluation, observation:record.observation} : {status:'no_data'};
  },
  getAttention: loadRulesInfo,
  getLastRun: latestRunForModel,
  listKb,
  searchManuals: ({ query, doc, limit, caller }) =>
    knowledgeEngine.searchManuals(query, {
      doc,
      limit,
      caller: caller || 'chat_model',
      kbDir: KB_ROOT
    }),
  searchKb: ({ query, limit, caller }) =>
    knowledgeEngine.searchKbCases(query, {
      limit,
      caller: caller || 'chat_model',
      kbDir: KB_ROOT
    }),
  getKnowledgeProfile: ({ robotModel, experimentId, query, caller }) => {
    const kbDir = KB_ROOT;
    const k1 = knowledgeEngine.resolveRobotProfile({
      robotModel,
      caller: caller || 'chat_model',
      recordTelemetry: true,
      kbDir
    });
    const k2 = experimentId
      ? knowledgeEngine.getExperimentProfile(experimentId, {
          caller: caller || 'chat_model',
          recordTelemetry: true,
          kbDir
        })
      : (query
          ? knowledgeEngine.searchK2(query, {
              limit: 2,
              caller: caller || 'chat_model',
              recordTelemetry: true,
              kbDir
            })
          : knowledgeEngine.listExperimentProfiles());
    const k1Matches = query
      ? knowledgeEngine.searchK1(query, {
          limit: 4,
          caller: caller || 'chat_model',
          recordTelemetry: true,
          kbDir
        })
      : [];
    return {
      K1: {
        profile: k1.profile,
        conflict: k1.conflict,
        stateMachine: k1.stateMachine,
        interfaces: k1Matches.length ? k1Matches : (k1.interfaces || []).slice(0, 12)
      },
      K2: k2
    };
  },
  listReports,
  readReport: (id) => {
    const file = resolveReport(id);
    return { id: dataRel(file), markdown: fs.readFileSync(file, 'utf8') };
  },
  inspectCode: async (args, sessionId) => {
    const session = sessionId && sessions.has(sessionId) ? getSession(sessionId) : null;
    const mode = resolveCodeMode(args.mode, session);
    const ctx = makeCodeCtx(session, mode);
    const out = await codeRepairWorkflow.runInspect(ctx, {
      targetPath: args.targetPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session),
      errorText: args.errorText || '',
      writeReport: false
    });
    return out.inspection;
  },
  robotRead: robotReadForAgent,
  robotTests: robotTestsForAgent,
  runWorkflow: (args, sessionId, signal) => runWorkflowForAgent(sessionId, args && args.mode, signal),
  diagnoseCode: diagnoseStudentCodeForAgent,
  readRepoFile: readRepoFileForAgent,
  redactIps
});

module.exports = { modelService };
