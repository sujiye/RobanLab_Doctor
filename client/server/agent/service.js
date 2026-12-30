'use strict';

const crypto = require('crypto');
const codeRepairWorkflow = require('../../../workflow/code-repair-workflow.js');
const safetyRules = require('../../../skills/safety.js');
const { createModelService } = require('../../model.js');
const knowledgeEngine = require('../../../skills/knowledge-engine.js');
const motionDegrade = require('../../../skills/motion-degrade.js');
const motionState = require('../motion-state.js');
const fs = require('fs');
const { getSession } = require('../sessions.js');
const { resolveCodeMode, makeCodeCtx, serverAllowedCodeRoots, rememberCodeDiagnosis, pruneCodePlans } = require('../code/plans.js');
const { latestRunForModel } = require('./context.js');
const { clipAgentText, readRepoFileForAgent } = require('./repository.js');
const { redactIps, dataRel } = require('../paths.js');
const { sessions } = require('../runtime.js');
const { loadRulesInfo, listKb, listReports, resolveReport } = require('../artifacts.js');
const fleetRegistry = require('../../../skills/fleet-registry');
const { DATA_ROOT, KB_ROOT, PLAN_TTL_MS } = require('../config.js');
const {
  robotReadForAgent, robotTestsForAgent, runWorkflowForAgent, compareRobotsForAgent
} = require('./tasks.js');
const { resolveSessionRobot, robotStillConnected } = require('../robots.js');
const { withRemoteDeviceLock } = require('../locks.js');

/** Agent 调用既有学生代码诊断（多轮）与补丁预演（可选），供其随后 propose_action(code_repair)。 */
async function diagnoseStudentCodeForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const targetPath = String(args.targetPath || '').trim();
  if (!targetPath) throw Object.assign(new Error('diagnose_student_code 需要 targetPath'), { statusCode: 400 });
  const creds = modelService.getRuntimeCredentials();
  if (!creds.apiKey) throw Object.assign(new Error('模型未配置：无法启动学生代码诊断 Agent'), { statusCode: 428, code: 'MODEL_NOT_CONFIGURED' });
  const robot = args.robot ? resolveSessionRobot(session, args.robot) : session.robot;
  const mode = resolveCodeMode(args.mode || 'auto', session, robot);
  const runDiag = async () => {
    const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const input = {
      targetPath,
      mode,
      allowedRoots: serverAllowedCodeRoots(mode, session, robot),
      symptom: String(args.symptom || '').slice(0, 1500),
      errorText: String(args.errorText || '').slice(0, 2500),
      lastSelfcheck: latestRunForModel(session.id, mode === 'remote' ? startHost : null),
      llm: { apiKey: creds.apiKey, baseUrl: creds.baseUrl, model: creds.model, sessionId: session.id },
      maxRounds: 6,
      writeReport: false
    };
    const diagnosed = await codeRepairWorkflow.runDiagnose(ctx, input);
    if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
      throw Object.assign(new Error('诊断期间机器人连接已变更，旧结果已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
    }
    const agent = diagnosed.agent;
    rememberCodeDiagnosis(session, agent, targetPath, robot);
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
          pruneCodePlans(session);
          let planId = null;
          if (proposed.preview.canApply) {
            planId = crypto.randomUUID();
            const createdAt = Date.now();
            session.codePlans.set(planId, {
              id: planId,
              createdAt,
              expiresAt: createdAt + PLAN_TTL_MS,
              mode,
              taskMode: 'repair',
              host: startHost,
              connectSeq: startSeq,
              targetPath: proposed.targetPath,
              baseHash: proposed.preview.baseHash,
              proposedHash: proposed.preview.proposedHash,
              edits: proposed.edits,
              newContent: undefined,
              reason: proposed.reason || 'DeepSeek Agent 自动诊断修复',
              pythonBin: null,
              canApply: true
            });
          }
          const unified = clipAgentText(proposed.preview.diff && proposed.preview.diff.unified, 3500);
          fix = {
            planId,
            mode,
            robot: robot ? (robot.alias || null) : null,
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
    return { agent, inspection, diagnosis, fix, fixError };
  };
  const { agent, inspection, diagnosis, fix, fixError } = mode === 'remote'
    ? await withRemoteDeviceLock(session, 'Agent 学生代码诊断', runDiag, { robot })
    : await runDiag();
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
      actionAnalysis: inspection.actionAnalysis ? {
        hasActionCalls: inspection.actionAnalysis.hasActionCalls,
        totalCalls: inspection.actionAnalysis.totalCalls,
        totalFrames: inspection.actionAnalysis.totalFrames,
        blockingCount: inspection.actionAnalysis.blockingCount,
        warningCount: inspection.actionAnalysis.warningCount
      } : null,
      findings: (inspection.findings || []).slice(0, 12).map((f) => ({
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
      ? '补丁仅为预演草案：请调用 propose_action(action="code_repair", targetPath, edits, taskMode="repair") 交给用户在修复弹窗里查看 Diff 并确认写入。'
      : '未生成可应用补丁；按诊断结论向用户说明下一步。'
  });
}

/** Agent 按用户自然语言需求为正常课程脚本生成受控修改补丁草案（不写文件，随后交由 code_repair 弹窗确认）。 */
async function modifyStudentCodeForAgent(args, sessionId) {
  const session = getSession(sessionId);
  const targetPath = String(args.targetPath || '').trim();
  const instruction = String(args.instruction || '').trim();
  if (!targetPath) throw Object.assign(new Error('modify_student_code 需要 targetPath'), { statusCode: 400 });
  if (!instruction) throw Object.assign(new Error('modify_student_code 需要 instruction'), { statusCode: 400 });
  const creds = modelService.getRuntimeCredentials();
  if (!creds.apiKey) throw Object.assign(new Error('模型未配置：无法生成代码修改补丁'), { statusCode: 428, code: 'MODEL_NOT_CONFIGURED' });
  const robot = args.robot ? resolveSessionRobot(session, args.robot) : session.robot;
  const mode = resolveCodeMode(args.mode || 'auto', session, robot);
  const runModify = async () => {
    const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
    const startHost = mode === 'remote' && robot ? robot.host : null;
    const startSeq = robot ? robot.connectSeq : null;
    const input = {
      targetPath,
      mode,
      taskMode: 'modify',
      instruction: instruction.slice(0, 2000),
      allowedRoots: serverAllowedCodeRoots(mode, session, robot),
      llm: { apiKey: creds.apiKey, baseUrl: creds.baseUrl, model: creds.model, sessionId: session.id },
      maxRounds: 4,
      writeReport: false
    };
    const { inspection } = await codeRepairWorkflow.runInspect(ctx, input);
    const { fixer } = await codeRepairWorkflow.runGenerateFix(ctx, {
      ...input,
      targetPath: inspection.targetPath,
      inspection
    });
    if (mode === 'remote' && !robotStillConnected(session, startHost, startSeq)) {
      throw Object.assign(new Error('补丁生成期间机器人连接已变更，旧结果已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
    }
    const proposed = fixer && fixer.proposedPatch;
    let fix = null;
    if (proposed && proposed.preview) {
      pruneCodePlans(session);
      let planId = null;
      if (proposed.preview.canApply) {
        planId = crypto.randomUUID();
        const createdAt = Date.now();
        session.codePlans.set(planId, {
          id: planId,
          createdAt,
          expiresAt: createdAt + PLAN_TTL_MS,
          mode,
          taskMode: 'modify',
          host: startHost,
          connectSeq: startSeq,
          targetPath: proposed.targetPath,
          baseHash: proposed.preview.baseHash,
          proposedHash: proposed.preview.proposedHash,
          edits: proposed.edits,
          newContent: undefined,
          reason: proposed.reason || '按自然语言需求生成受控修改补丁',
          pythonBin: null,
          canApply: true
        });
      }
      const unified = clipAgentText(proposed.preview.diff && proposed.preview.diff.unified, 3500);
      fix = {
        planId,
        mode,
        robot: robot ? (robot.alias || null) : null,
        targetPath: proposed.targetPath,
        taskMode: 'modify',
        instruction: proposed.instruction || instruction,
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
    return { inspection, fixer, fix };
  };
  const { inspection, fixer, fix } = mode === 'remote'
    ? await withRemoteDeviceLock(session, 'Agent 按需求生成代码补丁', runModify, { robot })
    : await runModify();
  return safetyRules.redactIps({
    targetPath: inspection.targetPath,
    mode: inspection.mode,
    robot: robot ? (robot.alias || null) : null,
    taskMode: 'modify',
    modelRounds: fixer && fixer.model ? fixer.model.roundsUsed : null,
    fix,
    inspection: {
      baseHash: inspection.baseHash,
      lineCount: inspection.lineCount,
      syntax: inspection.syntax || null,
      summary: inspection.summary || null,
      actionAnalysis: inspection.actionAnalysis ? {
        hasActionCalls: inspection.actionAnalysis.hasActionCalls,
        totalCalls: inspection.actionAnalysis.totalCalls,
        totalFrames: inspection.actionAnalysis.totalFrames,
        blockingCount: inspection.actionAnalysis.blockingCount,
        warningCount: inspection.actionAnalysis.warningCount
      } : null
    },
    note: fix
      ? '补丁仅为预演草案：请调用 propose_action(action="code_repair", targetPath, edits, taskMode="modify", mode=..., robot=..., planId=..., instruction=...) 交给用户在弹窗中核对 Diff 并确认写入。'
      : '未生成通过预检的补丁草案。'
  });
}

const modelService = createModelService({
  listFleet: () => fleetRegistry.list(DATA_ROOT),
  motionResult: (sessionId,id) => {
    const records = sessions.get(sessionId)?.motionExecutions;
    const record = id ? records?.get(id) : Array.from(records?.values() || []).at(-1);
    return record ? {executionId:record.executionId, testId:record.testId, mode:record.mode,
      evaluation:record.evaluation, observation:record.observation} : {status:'no_data'};
  },
  parseMotionFaults: async ({ text, supportMode, llmMode, useLlm }, sessionId) => {
    const session = sessionId && sessions.has(sessionId) ? getSession(sessionId) : null;
    const out = await motionState.parseMotionFaultsForSession(
      session,
      { text, supportMode, llmMode, useLlm },
      () => (modelService.hasKey() ? modelService.getRuntimeCredentials() : null)
    );
    return {
      draftId: out.draftId,
      robotId: out.robotId,
      ...out.parsed,
      fleetDisabledJointIds: out.fleetDisabledJointIds,
      mergedDisabledJointIds: out.mergedDisabledJointIds,
      suggestedPlan: out.suggestedPlan
    };
  },
  planMotionSuite: ({ disabledJointIds, supportMode }, sessionId) => {
    const session = sessionId && sessions.has(sessionId) ? getSession(sessionId) : null;
    const fleetRobot = motionState.resolveMotionRobot(session, {});
    const targetId = fleetRobot ? fleetRobot.id : null;
    const conf = motionState.resolveActiveConfirmation(session, fleetRobot, null, targetId);
    const merged = motionState.mergeMotionDisabled(fleetRobot, session, targetId, disabledJointIds);
    return {
      robotId: targetId,
      faultConfirmationId: conf ? conf.faultConfirmationId : null,
      ...motionDegrade.planInspectionSuite({
        disabledJointIds: merged,
        supportMode: supportMode || 'ground_then_suspended'
      })
    };
  },
  getAttention: loadRulesInfo,
  getLastRun: (sessionId, selector) => {
    const s = sessions.get(sessionId);
    let host = null;
    if (selector) {
      // 未知别名按 ROBOT_NOT_FOUND 报错，不再静默当作“没有运行记录”。
      host = resolveSessionRobot(s, selector).host;
    } else if (s && Array.isArray(s.robots) && s.robots.length > 1) {
      // 多机会话：不传 robot 时按 prompt/工具说明读取主机器人最近一次运行。
      host = s.robots[0].host;
    }
    return latestRunForModel(sessionId, host);
  },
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
    const robot = args && args.robot ? resolveSessionRobot(session, args.robot) : ((session && session.robot) || null);
    const mode = resolveCodeMode(args.mode, session, robot);
    const runInspect = async () => {
      const ctx = makeCodeCtx(session, mode, { skipLockCheck: mode === 'remote', robot });
      const out = await codeRepairWorkflow.runInspect(ctx, {
        targetPath: args.targetPath,
        mode,
        allowedRoots: serverAllowedCodeRoots(mode, session, robot),
        errorText: args.errorText || '',
        writeReport: false
      });
      return out.inspection;
    };
    return mode === 'remote'
      ? withRemoteDeviceLock(session, 'Agent 只读检查学生脚本', runInspect, { robot })
      : runInspect();
  },
  robotRead: robotReadForAgent,
  robotTests: robotTestsForAgent,
  runWorkflow: (args, sessionId, signal) => runWorkflowForAgent(sessionId, args && args.mode, signal, args && args.robot),
  compareRobots: (args, sessionId, signal) => compareRobotsForAgent(args, sessionId, signal),
  diagnoseCode: diagnoseStudentCodeForAgent,
  modifyCode: modifyStudentCodeForAgent,
  readRepoFile: readRepoFileForAgent,
  redactIps
});

module.exports = { modelService };
