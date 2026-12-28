'use strict';

const { httpError, cleanText } = require('./protocol.js');

const RED_FLAG_RE = require('../../skills/symptom-intake.js').RED_FLAGS;

function createToolExecutor(deps, getAttention, redactIps) {
  const listKb = deps.listKb || (() => ({ cases: [], events: [], summary: {} }));
  const searchManuals = deps.searchManuals || null;
  const searchKb = deps.searchKb || null;
  const getKnowledgeProfile = deps.getKnowledgeProfile || null;
  const listReports = deps.listReports || (() => []);
  const readReport = deps.readReport || (() => { throw new Error('readReport 未接入'); });
  const getLastRun = deps.getLastRun || (() => null);
  const inspectCode = deps.inspectCode || null;

  function redactJson(value) {
    const encoded = JSON.stringify(value == null ? null : value);
    if (encoded == null) return null;
    try {
      return JSON.parse(redactIps(encoded));
    } catch (_) {
      return redactIps(encoded);
    }
  }

  async function executeTool(name, input, sessionId, opts = {}) {
    const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const remoteTool = ['robot_exec', 'robot_ssh_read', 'robot_run_tests', 'run_diagnosis_workflow'].includes(name);
    if (remoteTool && RED_FLAG_RE.test(String(opts.userText || ''))) {
      throw httpError(409, '用户描述包含冒烟/焦味/过热/火花/跌落等高风险信号：按 ATTENTION 规则不得继续远程诊断或运行，请立即提示用户停止机器人并人工断电检查。', 'RED_FLAG_BLOCKED');
    }
    const needSession = () => {
      if (!sessionId) throw httpError(409, '缺少服务端会话：无法调用该工具', 'SESSION_REQUIRED');
      return sessionId;
    };
    if (name === 'list_motion_tests') {
      const {coverage,cases} = require('../../skills/motion-registry').run({});
      return {coverage,cases:cases.map(({testId,jointIds,lifecycle,supportProfile}) =>
        ({testId,jointIds,lifecycle,supportProfile}))};
    }
    if (name === 'get_motion_result') return deps.motionResult?.(sessionId,args.executionId) || {status:'no_data'};
    if (name === 'get_attention') {
      const attention = getAttention();
      if (!attention || !attention.ok) throw httpError(502, 'ATTENTION 不可读取', 'ATTENTION_MISSING');
      return {
        ok: true,
        path: attention.path,
        sha256: attention.sha256,
        markdown: cleanText(redactIps(attention.markdown || ''), 9000)
      };
    }
    if (name === 'get_last_run') {
      const run = getLastRun(sessionId);
      if (!run) return { status: 'no_data', note: '当前会话还没有已完成的运行记录。' };
      return redactJson(run);
    }
    if (name === 'search_kb') {
      const query = cleanText(args.query, 200).trim();
      if (!query) throw httpError(400, 'search_kb 需要 query');
      if (typeof searchKb === 'function') {
        const res = searchKb({ query, limit: 5, caller: 'chat_model' });
        const matches = (res && res.matches) || [];
        return redactJson({
          query,
          matches,
          note: matches.length ? '来自本地知识库；案例中的动作仍需经过客户端白名单与确认流程。' : '知识库未命中；不要编造案例。'
        });
      }
      const kb = listKb();
      const cases = (kb && kb.cases) || [];
      const tokens = query.toLowerCase().split(/[\s,，。;；/]+/).filter((item) => item.length >= 2);
      const scored = cases.map((item) => {
        const hay = [
          item.title, item.component, item.id, item.notes,
          ...(item.checkIds || []),
          ...(item.caveats || []),
          ...((item.playbook || []).map((step) => `${step.action || ''} ${step.note || ''}`))
        ].join(' ').toLowerCase();
        let score = 0;
        const q = query.toLowerCase();
        if (hay.includes(q)) score += 6;
        for (const token of tokens) {
          if (hay.includes(token)) score += 2;
        }
        return { item, score };
      }).filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || String(b.item.updatedAt || '').localeCompare(String(a.item.updatedAt || '')))
        .slice(0, 5)
        .map((entry) => {
          const item = entry.item;
          return {
            id: item.id,
            title: redactIps(item.title),
            component: item.component,
            autoRepairable: item.autoRepairable,
            degraded: item.degraded,
            checkIds: item.checkIds,
            playbook: item.playbook,
            stats: item.stats,
            notes: cleanText(redactIps(item.notes || ''), 700),
            caveats: (item.caveats || []).slice(0, 4).map((text) => cleanText(redactIps(text), 300))
          };
        });
      return {
        query,
        matches: scored,
        note: scored.length ? '来自本地知识库；案例中的动作仍需经过客户端白名单与确认流程。' : '知识库未命中；不要编造案例。'
      };
    }
    if (name === 'list_reports') {
      const kind = args.kind && ['all', 'selfcheck', 'diagnosis', 'calibration'].includes(args.kind)
        ? args.kind : 'all';
      const reports = listReports()
        .filter((item) => kind === 'all' || item.kind === kind)
        .slice(0, 10)
        .map((item) => ({
          id: item.id,
          title: redactIps(item.title),
          kind: item.kind,
          kindLabel: item.kindLabel,
          mtime: new Date(item.mtime).toISOString(),
          size: item.size
        }));
      return { kind, reports, note: '报告可能包含历史 IP；读取时已脱敏，且不得用于连接机器人。' };
    }
    if (name === 'read_report') {
      const id = cleanText(args.id, 300).trim();
      if (!id) throw httpError(400, 'read_report 需要 id');
      const report = readReport(id);
      const markdown = cleanText(redactIps(report.markdown || ''), 9000);
      return {
        id: report.id || id,
        truncated: (report.markdown || '').length > 9000,
        markdown,
        note: '报告是本地证据；历史 IP 已脱敏，不得用于连接。'
      };
    }
    if (name === 'inspect_student_script') {
      if (typeof inspectCode !== 'function') {
        throw httpError(501, 'inspect_student_script 未接入服务端检查能力', 'TOOL_UNAVAILABLE');
      }
      const targetPath = cleanText(args.targetPath, 400).trim();
      if (!targetPath) throw httpError(400, 'inspect_student_script 需要 targetPath');
      const result = await inspectCode({
        targetPath,
        mode: args.mode || 'auto',
        errorText: args.errorText ? cleanText(args.errorText, 4000) : ''
      }, sessionId);
      return redactJson({
        targetPath: result.targetPath,
        mode: result.mode,
        baseHash: result.baseHash,
        lineCount: result.lineCount,
        pythonEnv: result.pythonEnv,
        syntax: result.syntax,
        imports: (result.imports || []).slice(0, 40),
        rosRefs: (result.rosRefs || []).slice(0, 40),
        motionRisk: result.motionRisk,
        traceback: result.traceback,
        findings: result.findings,
        summary: result.summary,
        content: cleanText(result.content || '', 4500),
        truncated: (result.content || '').length > 4500
      });
    }
    if (name === 'robot_exec' || name === 'robot_ssh_read') {
      const runner = deps.robotExec || deps.robotRead;
      if (typeof runner !== 'function') throw httpError(501, 'robot_exec 未接入服务端 SSH 执行通道', 'TOOL_UNAVAILABLE');
      const command = cleanText(args.command, 8000).trim();
      if (!command) throw httpError(400, 'robot_exec 需要 command');
      return redactJson(await runner({
        command,
        timeoutMs: args.timeoutMs == null ? undefined : Number(args.timeoutMs),
        reason: cleanText(args.reason, 300),
        approved: false
      }, needSession()));
    }
    if (name === 'robot_run_tests') {
      if (typeof deps.robotTests !== 'function') throw httpError(501, 'robot_run_tests 未接入服务端实测通道', 'TOOL_UNAVAILABLE');
      const tests = Array.isArray(args.tests)
        ? args.tests.slice(0, 13).map((item) => cleanText(item, 40).trim()).filter(Boolean)
        : [];
      if (!tests.length) throw httpError(400, 'robot_run_tests 需要 tests 数组（至少一项）');
      return redactJson(await deps.robotTests({ tests, reason: cleanText(args.reason, 300) }, needSession()));
    }
    if (name === 'run_diagnosis_workflow') {
      if (typeof deps.runWorkflow !== 'function') throw httpError(501, 'run_diagnosis_workflow 未接入服务端工作流', 'TOOL_UNAVAILABLE');
      const mode = cleanText(args.mode, 30).trim() || 'selfcheck';
      return redactJson(await deps.runWorkflow({ mode, reason: cleanText(args.reason, 300) }, needSession(), opts.signal));
    }
    if (name === 'search_manuals') {
      const query = cleanText(args.query, 200).trim();
      if (!query) throw httpError(400, 'search_manuals 需要 query');
      const doc = args.doc ? cleanText(args.doc, 100).trim() : '';
      const limit = Math.max(1, Math.min(10, Number(args.limit) || 6));
      const res = typeof searchManuals === 'function'
        ? searchManuals({ query, doc, limit, caller: 'chat_model' })
        : require('../../skills/knowledge-engine.js').searchManuals(query, { doc, limit, caller: 'chat_model' });
      return redactJson({
        query: res.query || query,
        hits: (res.hits || []).slice(0, limit).map((h) => ({
          doc: h.doc,
          title: h.title,
          sourceKind: h.sourceKind,
          page: h.page,
          section: h.section,
          score: h.score,
          needsLook: Boolean(h.needsLook),
          figure: h.figure || null,
          snippet: cleanText(h.snippet || '', 420)
        })),
        note: (res.hits || []).length
          ? '引用时写明文档名与页码，并区分 official_manual、source_digest 与 project_design。'
          : '官方手册与源码摘要未命中。'
      });
    }
    if (name === 'get_knowledge_profile') {
      const params = {
        robotModel: args.robotModel ? cleanText(args.robotModel, 80).trim() : '',
        experimentId: args.experimentId ? cleanText(args.experimentId, 80).trim() : '',
        query: args.query ? cleanText(args.query, 200).trim() : '',
        caller: 'chat_model'
      };
      if (typeof getKnowledgeProfile === 'function') {
        return redactJson(getKnowledgeProfile(params));
      }
      const engine = require('../../skills/knowledge-engine.js');
      const k1 = engine.resolveRobotProfile({ robotModel: params.robotModel, caller: 'chat_model', recordTelemetry: true });
      const k2 = params.experimentId
        ? engine.getExperimentProfile(params.experimentId, { caller: 'chat_model', recordTelemetry: true })
        : (params.query ? engine.searchK2(params.query, { limit: 2, caller: 'chat_model', recordTelemetry: true }) : engine.listExperimentProfiles());
      return redactJson({
        K1: {
          profile: k1.profile,
          stateMachine: k1.stateMachine,
          interfaces: (k1.interfaces || []).slice(0, 12)
        },
        K2: k2
      });
    }
    if (name === 'read_repo_file') {
      if (typeof deps.readRepoFile !== 'function') throw httpError(501, 'read_repo_file 未接入服务端仓库读取', 'TOOL_UNAVAILABLE');
      const file = cleanText(args.path, 300).trim();
      if (!file) throw httpError(400, 'read_repo_file 需要 path');
      return redactJson(await deps.readRepoFile({ path: file, startLine: args.startLine, endLine: args.endLine }));
    }
    if (name === 'diagnose_student_code') {
      if (typeof deps.diagnoseCode !== 'function') throw httpError(501, 'diagnose_student_code 未接入服务端代码诊断 Agent', 'TOOL_UNAVAILABLE');
      const targetPath = cleanText(args.targetPath, 400).trim();
      if (!targetPath) throw httpError(400, 'diagnose_student_code 需要 targetPath');
      return redactJson(await deps.diagnoseCode({
        targetPath,
        symptom: cleanText(args.symptom, 1500),
        errorText: cleanText(args.errorText, 2500),
        mode: ['auto', 'local', 'remote'].includes(args.mode) ? args.mode : 'auto',
        generateFix: args.generateFix !== false
      }, needSession()));
    }
    throw httpError(400, `未知工具：${name}`, 'UNKNOWN_TOOL');
  }

  return executeTool;
}

module.exports = { createToolExecutor };
