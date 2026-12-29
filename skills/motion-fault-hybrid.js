'use strict';
/**
 * motion-fault-hybrid —— 本地规则优先 + DeepSeek 按需语义补全与交叉复核。
 *
 * 设计原则：
 *   1) 先同步运行本地规则（motion-joint-parser），无 Key / 显式关闭 / 简单明确描述毫秒级返回；
 *   2) 遇到歧义、未识别片段、较长文本或复杂现象词（挥手、蹲下、走路、翘起来、跑偏等）时，
 *      按需调用一次 DeepSeek（10 秒超时、无重试）做语义理解与复核；
 *   3) 服务端按原文分句合并双方结果：双方明确但编号不同，或规则判故障而模型判正常时，
 *      一律标记为 kind='disagreement' 交由用户人工确认；超时或输出非法自动回退规则结果。
 */

const parser = require('./motion-joint-parser.js');
const deepseek = require('./deepseek-client.js');
const safety = require('./safety.js');

const DEFAULT_LLM_TIMEOUT_MS = 15000;
const PHENOMENON_RE = /(挥手|蹲|走路|迈步|站立|拿东西|抓东西|翘起来|翘起|跑偏|往左拐|往右拐|往左偏|往右偏|歪|斜|卡在半空|抬到一半|收不回来|伸不出去|不听使唤|拖地|拖腿|晃|栽)/;
const ID_CONFLICT_RE = /编号.*与部位描述对应的关节不一致/;

function redactSensitiveText(text) {
  return safety.redactIps(String(text || ''))
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/gi, '[REDACTED_KEY]')
    .replace(/(?:密码|password|passwd|token|api[_-]?key)\s*[:：=]\s*\S+/gi, '[REDACTED_SECRET]');
}

function normalizeMode(llmMode, useLlm) {
  if (useLlm === false) return 'off';
  const m = String(llmMode || 'auto').trim().toLowerCase();
  if (m === 'off' || m === 'always' || m === 'auto') return m;
  return 'auto';
}

function shouldInvokeLlm(rawText, rulesResult, { llmMode = 'auto', useLlm, hasKey = false } = {}) {
  const mode = normalizeMode(llmMode, useLlm);
  const text = String(rawText || '').trim();
  if (mode === 'off' || !hasKey || !text) return false;
  if (mode === 'always') return true;
  if (rulesResult && rulesResult.needsClarification) return true;
  if (text.length >= 18) return true;
  if (PHENOMENON_RE.test(text)) return true;
  return false;
}

function buildHybridPrompt(rawText, rulesResult) {
  const jointLines = Object.entries(parser.PLAIN_NAMES)
    .map(([id, name]) => `J${id}: ${name}`)
    .join('\n');
  const catalogLines = parser.SYMPTOM_CATALOG
    .map((item) => {
      const ids = item.jointIds
        ? item.jointIds.map((i) => `J${i}`).join('/')
        : `左:${(item.leftJointIds || []).map((i) => `J${i}`).join('/')} 右:${(item.rightJointIds || []).map((i) => `J${i}`).join('/')}`;
      return `- ${item.label}（${ids}）`;
    })
    .join('\n');

  const system = [
    '你是 Roban 双足机器人实验室的故障关节语义复核助手。',
    '请严格依据以下项目 22 关节映射表（左右均以机器人自身为准），独立理解学生原话并复核本地规则初判。',
    '',
    '【项目 22 关节映射表】',
    jointLines,
    '',
    '【常见部位动作对照】',
    catalogLines,
    '',
    '【输出要求】',
    '1. 只输出一个合法 JSON 对象，不要输出任何额外解释文字或 Markdown 以外的内容。',
    '2. JSON 字段固定为：',
    '   {',
    '     "matches": [{"id": 12, "clause": "原话片段", "reason": "简短依据"}],',
    '     "excluded": ["原话中明确正常/排除/已修复的片段"],',
    '     "ambiguous": [{"clause": "原话片段", "candidateIds": [14, 13], "question": "给学生的通俗追问"}],',
    '     "unmatched": ["无法对应到具体关节的片段"],',
    '     "poseCheckRequired": false,',
    '     "summary": "一句话总结"',
    '   }',
    '3. id 与 candidateIds 必须是 1–22 整数。缺少左右或动作方向信息时放进 ambiguous 追问，不要盲猜。',
    '4. 准确区分否定、转折与排除语（如“左臂没事，就是右腿分不开”只保留右腿相关关节）。',
    '5. 如原话提及装歪、翘起、偏转、卡偏等姿态异常，将 poseCheckRequired 设为 true。'
  ].join('\n');

  const userPayload = {
    text: redactSensitiveText(String(rawText || '').trim()),
    ruleDraft: {
      resolvedJointIds: rulesResult.resolvedJointIds,
      matches: (rulesResult.matches || []).map((m) => ({ id: m.id, clause: redactSensitiveText(m.clause), reason: m.reason })),
      excluded: (rulesResult.excluded || []).map(redactSensitiveText),
      ambiguous: (rulesResult.ambiguous || []).map((a) => ({
        clause: redactSensitiveText(a.clause),
        candidateIds: (a.candidates || []).map((c) => c.id),
        question: redactSensitiveText(a.question)
      })),
      unmatched: (rulesResult.unmatched || []).map(redactSensitiveText),
      poseCheckRequired: Boolean(rulesResult.poseCheckRequired)
    }
  };

  return { system, userContent: JSON.stringify(userPayload) };
}

function extractJsonText(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) return s.slice(start, end + 1);
  return s;
}

function isValidJointId(n) {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 22;
}

function validateLlmPayload(turnResult, originalText = '') {
  if (!turnResult || !Array.isArray(turnResult.content)) {
    return { ok: false, reason: 'invalid_turn_result' };
  }
  if (turnResult.stopReason === 'max_tokens' || turnResult.stopReason === 'length') {
    return { ok: false, reason: 'truncated_output' };
  }
  if (turnResult.content.some((b) => b && b.type === 'tool_use')) {
    return { ok: false, reason: 'unexpected_tool_use' };
  }
  const text = turnResult.content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
  const jsonStr = extractJsonText(text);
  if (!jsonStr) return { ok: false, reason: 'empty_output' };

  let obj;
  try {
    obj = JSON.parse(jsonStr);
  } catch (_) {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, reason: 'non_object_json' };
  }
  const hasCoreField = ['matches', 'excluded', 'ambiguous', 'unmatched'].some((k) => Array.isArray(obj[k]));
  if (!hasCoreField) {
    return { ok: false, reason: 'missing_required_fields' };
  }

  const normOrig = normClause(redactSensitiveText(originalText));
  const isGrounded = (clause) => {
    const nc = normClause(clause);
    if (!normOrig || nc.length < 2) return false;
    return normOrig.includes(nc);
  };

  const matches = [];
  if (obj.matches !== undefined) {
    if (!Array.isArray(obj.matches) || obj.matches.length > 22) {
      return { ok: false, reason: 'invalid_matches' };
    }
    for (const item of obj.matches) {
      if (!item || typeof item !== 'object' || !isValidJointId(item.id)) {
        return { ok: false, reason: 'invalid_match_id' };
      }
      const clause = typeof item.clause === 'string' ? item.clause.trim().slice(0, 120) : '';
      const reason = typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '';
      if (!clause || !reason) return { ok: false, reason: 'incomplete_match' };
      if (!isGrounded(clause)) return { ok: false, reason: 'ungrounded_clause' };
      matches.push({ id: item.id, clause, reason });
    }
  }

  const excluded = [];
  if (obj.excluded !== undefined) {
    if (!Array.isArray(obj.excluded) || obj.excluded.length > 22) {
      return { ok: false, reason: 'invalid_excluded' };
    }
    for (const item of obj.excluded) {
      if (typeof item !== 'string' || !item.trim()) return { ok: false, reason: 'invalid_excluded_item' };
      excluded.push(item.trim().slice(0, 120));
    }
  }

  const ambiguous = [];
  if (obj.ambiguous !== undefined) {
    if (!Array.isArray(obj.ambiguous) || obj.ambiguous.length > 10) {
      return { ok: false, reason: 'invalid_ambiguous' };
    }
    for (const item of obj.ambiguous) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'invalid_ambiguous_item' };
      const clause = typeof item.clause === 'string' ? item.clause.trim().slice(0, 120) : '';
      const question = typeof item.question === 'string' ? item.question.trim().slice(0, 240) : '';
      if (!clause || !question || !Array.isArray(item.candidateIds) || item.candidateIds.length === 0 || item.candidateIds.length > 12) {
        return { ok: false, reason: 'incomplete_ambiguous_item' };
      }
      if (!item.candidateIds.every(isValidJointId)) {
        return { ok: false, reason: 'invalid_candidate_id' };
      }
      ambiguous.push({
        clause,
        candidateIds: [...new Set(item.candidateIds)],
        question
      });
    }
  }

  const unmatched = [];
  if (obj.unmatched !== undefined) {
    if (!Array.isArray(obj.unmatched) || obj.unmatched.length > 10) {
      return { ok: false, reason: 'invalid_unmatched' };
    }
    for (const item of obj.unmatched) {
      if (typeof item !== 'string' || !item.trim()) return { ok: false, reason: 'invalid_unmatched_item' };
      unmatched.push(item.trim().slice(0, 120));
    }
  }

  const poseCheckRequired = obj.poseCheckRequired === true;
  const summary = typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 300) : '';

  return {
    ok: true,
    data: { matches, excluded, ambiguous, unmatched, poseCheckRequired, summary }
  };
}

function normClause(s) {
  return String(s || '').normalize('NFKC').replace(/[，,。；;！!？?\s、]+/g, '');
}

function clausesOverlap(a, b) {
  const na = normClause(a);
  const nb = normClause(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 2 && nb.includes(na)) return true;
  if (nb.length >= 2 && na.includes(nb)) return true;
  return false;
}

function mergeRuleAndLlm(rulesResult, llmData) {
  const finalMatches = [];
  const finalAmbiguous = [];
  const finalUnmatched = [];
  const finalExcluded = [...(rulesResult.excluded || [])];
  const consumedLlmMatchIdx = new Set();
  const consumedLlmAmbIdx = new Set();

  // 按分句分组本地规则命中
  const ruleMatchesByClause = new Map();
  for (const m of rulesResult.matches || []) {
    const key = m.clause || '';
    if (!ruleMatchesByClause.has(key)) ruleMatchesByClause.set(key, []);
    ruleMatchesByClause.get(key).push(m);
  }

  const ruleExcludedList = rulesResult.excluded || [];
  // 0) 优先拦截模型对正常/排除分句的跨分句覆盖，避免在后续步骤中被提前消费
  llmData.matches.forEach((lm, idx) => {
    if (ruleExcludedList.some((ex) => clausesOverlap(ex, lm.clause))) {
      consumedLlmMatchIdx.add(idx);
      finalAmbiguous.push({
        kind: 'disagreement',
        disagreementType: 'normal_vs_fault',
        clause: lm.clause,
        ruleIds: [],
        llmIds: [lm.id],
        candidates: [parser.describeJoint(lm.id)],
        question: `「${lm.clause}」包含本地规则判为正常的排除片段，模型复核认为是异常（J${lm.id}：${lm.reason}），请确认是否隔离 J${lm.id}。`
      });
    }
  });

  // 1) 处理本地规则已命中的分句（核对一致、分歧、或规则判故障而模型判正常）
  for (const [clause, rList] of ruleMatchesByClause.entries()) {
    const ruleIds = [...new Set(rList.map((m) => m.id))].sort((a, b) => a - b);
    const overlappingLlmMatches = [];
    llmData.matches.forEach((lm, idx) => {
      if (!consumedLlmMatchIdx.has(idx) && clausesOverlap(clause, lm.clause)) {
        overlappingLlmMatches.push({ ...lm, _idx: idx });
      }
    });
    const llmExcludedThis = llmData.excluded.some((ex) => clausesOverlap(clause, ex));

    if (overlappingLlmMatches.length > 0) {
      overlappingLlmMatches.forEach((lm) => consumedLlmMatchIdx.add(lm._idx));
      const llmIds = [...new Set(overlappingLlmMatches.map((m) => m.id))].sort((a, b) => a - b);
      const exactSame = ruleIds.length === llmIds.length && ruleIds.every((v, i) => v === llmIds[i]);
      if (exactSame) {
        for (const rm of rList) {
          const lm = overlappingLlmMatches.find((x) => x.id === rm.id);
          finalMatches.push({
            ...rm,
            source: 'agreed',
            ...(lm && lm.reason ? { llmReason: lm.reason } : {})
          });
        }
      } else {
        // 场景 C：规则和模型对同一分句给出不同编号 -> 标为分歧，人工选择
        const unionIds = [...new Set([...ruleIds, ...llmIds])].sort((a, b) => a - b);
        const rDesc = ruleIds.map((id) => `J${id}`).join('、');
        const lDesc = llmIds.map((id) => `J${id}`).join('、');
        finalAmbiguous.push({
          kind: 'disagreement',
          disagreementType: 'joint_mismatch',
          clause,
          ruleIds,
          llmIds,
          candidates: unionIds.map(parser.describeJoint),
          question: `「${clause}」本地规则识别为 ${rDesc}，模型复核认为是 ${lDesc}（${overlappingLlmMatches.map((x) => x.reason).join('；')}），请勾选实际需要隔离的关节。`
        });
      }
    } else if (llmExcludedThis) {
      // 场景 D：规则判故障而模型判正常 -> 保留规则证据并标为分歧，禁止静默放行
      const rDesc = ruleIds.map((id) => `J${id}`).join('、');
      finalAmbiguous.push({
        kind: 'disagreement',
        disagreementType: 'fault_vs_normal',
        clause,
        ruleIds,
        llmIds: [],
        candidates: ruleIds.map(parser.describeJoint),
        question: `「${clause}」本地规则识别为异常（${rDesc}），模型复核认为是正常描述，请确认是否隔离 ${rDesc}。`
      });
    } else {
      // 模型遗漏规则命中：遗漏不等于排除，保留规则结果
      for (const rm of rList) {
        finalMatches.push({ ...rm, source: 'rules' });
      }
    }
  }

  // 2) 处理本地规则歧义项（场景 B：模型在原候选范围内消歧；显式编号冲突永不自动覆盖）
  for (const rAmb of rulesResult.ambiguous || []) {
    const isIdConflict = ID_CONFLICT_RE.test(rAmb.question || '');
    const origIds = (rAmb.candidates || []).map((c) => c.id);
    const origSet = new Set(origIds);

    const overlappingLlmMatches = [];
    llmData.matches.forEach((lm, idx) => {
      if (!consumedLlmMatchIdx.has(idx) && clausesOverlap(rAmb.clause, lm.clause)) {
        overlappingLlmMatches.push({ ...lm, _idx: idx });
      }
    });
    const overlappingLlmAmbs = [];
    llmData.ambiguous.forEach((la, idx) => {
      if (!consumedLlmAmbIdx.has(idx) && clausesOverlap(rAmb.clause, la.clause)) {
        overlappingLlmAmbs.push({ ...la, _idx: idx });
      }
    });

    if (isIdConflict) {
      overlappingLlmMatches.forEach((lm) => consumedLlmMatchIdx.add(lm._idx));
      overlappingLlmAmbs.forEach((la) => consumedLlmAmbIdx.add(la._idx));
      finalAmbiguous.push(rAmb);
      continue;
    }

    if (overlappingLlmMatches.length > 0 && overlappingLlmAmbs.length === 0) {
      overlappingLlmMatches.forEach((lm) => consumedLlmMatchIdx.add(lm._idx));
      const llmIds = [...new Set(overlappingLlmMatches.map((m) => m.id))].sort((a, b) => a - b);
      const withinOrig = llmIds.every((id) => origSet.has(id));
      if (withinOrig) {
        for (const lm of overlappingLlmMatches) {
          finalMatches.push({
            id: lm.id,
            ...parser.describeJoint(lm.id),
            clause: lm.clause,
            symptom: rAmb.symptom || 'fault',
            reason: `模型结合上下文消歧：${lm.reason}`,
            source: 'llm_disambiguated'
          });
        }
      } else {
        const unionIds = [...new Set([...origIds, ...llmIds])].sort((a, b) => a - b);
        finalAmbiguous.push({
          kind: 'disagreement',
          disagreementType: 'ambiguous_mismatch',
          clause: rAmb.clause,
          ruleIds: origIds,
          llmIds,
          candidates: unionIds.map(parser.describeJoint),
          question: `「${rAmb.clause}」规则候选为 ${origIds.map((i) => 'J' + i).join('、')}，模型建议 ${llmIds.map((i) => 'J' + i).join('、')}，请人工确认具体关节。`
        });
      }
    } else if (overlappingLlmAmbs.length > 0) {
      overlappingLlmAmbs.forEach((la) => consumedLlmAmbIdx.add(la._idx));
      const la = overlappingLlmAmbs[0];
      const mergedCands = [...new Set([...la.candidateIds, ...origIds])].sort((a, b) => a - b);
      finalAmbiguous.push({
        clause: rAmb.clause,
        symptom: rAmb.symptom || 'fault',
        candidates: mergedCands.map(parser.describeJoint),
        question: la.question
      });
    } else {
      finalAmbiguous.push(rAmb);
    }
  }

  // 3) 处理本地规则未识别片段（场景 A：模型听懂则补入候选，或给出通俗追问）
  for (const unm of rulesResult.unmatched || []) {
    const overlappingLlmMatches = [];
    llmData.matches.forEach((lm, idx) => {
      if (!consumedLlmMatchIdx.has(idx) && clausesOverlap(unm, lm.clause)) {
        overlappingLlmMatches.push({ ...lm, _idx: idx });
      }
    });
    const overlappingLlmAmbs = [];
    llmData.ambiguous.forEach((la, idx) => {
      if (!consumedLlmAmbIdx.has(idx) && clausesOverlap(unm, la.clause)) {
        overlappingLlmAmbs.push({ ...la, _idx: idx });
      }
    });
    const llmExcludedThis = llmData.excluded.some((ex) => clausesOverlap(unm, ex));

    if (overlappingLlmMatches.length > 0) {
      overlappingLlmMatches.forEach((lm) => consumedLlmMatchIdx.add(lm._idx));
      for (const lm of overlappingLlmMatches) {
        finalMatches.push({
          id: lm.id,
          ...parser.describeJoint(lm.id),
          clause: lm.clause,
          symptom: 'fault',
          reason: `模型语义识别：${lm.reason}`,
          source: 'llm'
        });
      }
    } else if (overlappingLlmAmbs.length > 0) {
      overlappingLlmAmbs.forEach((la) => consumedLlmAmbIdx.add(la._idx));
      for (const la of overlappingLlmAmbs) {
        finalAmbiguous.push({
          clause: la.clause,
          candidates: la.candidateIds.map(parser.describeJoint),
          question: la.question,
          source: 'llm'
        });
      }
    } else if (llmExcludedThis) {
      if (!finalExcluded.some((e) => clausesOverlap(e, unm))) finalExcluded.push(unm);
    } else {
      finalUnmatched.push(unm);
    }
  }

  // 4) 补入模型对其他未被规则消费分句的新发现
  llmData.matches.forEach((lm, idx) => {
    if (consumedLlmMatchIdx.has(idx)) return;
    if (finalMatches.some((m) => m.id === lm.id && clausesOverlap(m.clause, lm.clause))) return;
    finalMatches.push({
      id: lm.id,
      ...parser.describeJoint(lm.id),
      clause: lm.clause,
      symptom: 'fault',
      reason: `模型语义识别：${lm.reason}`,
      source: 'llm'
    });
  });
  llmData.ambiguous.forEach((la, idx) => {
    if (consumedLlmAmbIdx.has(idx)) return;
    if (finalAmbiguous.some((a) => clausesOverlap(a.clause, la.clause))) return;
    finalAmbiguous.push({
      clause: la.clause,
      candidates: la.candidateIds.map(parser.describeJoint),
      question: la.question,
      source: 'llm'
    });
  });
  for (const unm of llmData.unmatched) {
    const nu = normClause(unm);
    const alreadyCovered =
      finalMatches.some((m) => normClause(m.clause) === nu) ||
      finalAmbiguous.some((a) => clausesOverlap(a.clause, unm)) ||
      finalExcluded.some((e) => normClause(e) === nu) ||
      finalUnmatched.some((u) => clausesOverlap(u, unm));
    if (!alreadyCovered) finalUnmatched.push(unm);
  }
  for (const ex of llmData.excluded) {
    if (!finalExcluded.some((e) => clausesOverlap(e, ex)) && !finalMatches.some((m) => clausesOverlap(m.clause, ex))) {
      finalExcluded.push(ex);
    }
  }

  const resolvedJointIds = [...new Set(finalMatches.map((m) => m.id))].sort((a, b) => a - b);
  const disagreements = finalAmbiguous.filter((a) => a.kind === 'disagreement');
  const needsClarification = finalAmbiguous.length > 0 || finalUnmatched.length > 0;
  const poseCheckRequired = Boolean(rulesResult.poseCheckRequired || llmData.poseCheckRequired);

  return {
    text: rulesResult.text,
    status: needsClarification ? 'needs_clarification' : 'pending_confirmation',
    source: 'hybrid',
    llmUsed: true,
    ...(llmData.summary ? { llmSummary: llmData.summary } : {}),
    resolvedJointIds,
    matches: finalMatches,
    excluded: finalExcluded,
    repairedSuggestions: rulesResult.repairedSuggestions || [],
    ambiguous: finalAmbiguous,
    disagreements,
    unmatched: finalUnmatched,
    needsClarification,
    poseCheckRequired
  };
}

async function parseJointFaultsHybrid(rawText, {
  llmMode = 'auto',
  useLlm,
  llmConfig = null,
  llmClient = null,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS
} = {}) {
  const rulesResult = parser.parseJointFaults(rawText);
  const hasKey = Boolean((llmConfig && llmConfig.apiKey) || typeof llmClient === 'function');
  const invoke = shouldInvokeLlm(rawText, rulesResult, { llmMode, useLlm, hasKey });

  if (!invoke) {
    return {
      ...rulesResult,
      source: 'rules',
      llmUsed: false,
      disagreements: []
    };
  }

  const { system, userContent } = buildHybridPrompt(rawText, rulesResult);
  const config = llmConfig && llmConfig.apiKey
    ? deepseek.resolveLlmConfig({ ...llmConfig, timeoutMs: Number(timeoutMs) || DEFAULT_LLM_TIMEOUT_MS })
    : { timeoutMs: Number(timeoutMs) || DEFAULT_LLM_TIMEOUT_MS };

  const runner = typeof llmClient === 'function' ? llmClient : deepseek.callDeepSeekTurn;
  try {
    const turnResult = await runner({
      config,
      system,
      conversation: [{ role: 'user', content: userContent }],
      tools: []
    });
    const validated = validateLlmPayload(turnResult, rawText);
    if (!validated.ok) {
      return {
        ...rulesResult,
        source: 'rules',
        llmUsed: false,
        disagreements: [],
        fallbackReason: `llm_${validated.reason}`
      };
    }
    return mergeRuleAndLlm(rulesResult, validated.data);
  } catch (err) {
    return {
      ...rulesResult,
      source: 'rules',
      llmUsed: false,
      disagreements: [],
      fallbackReason: (err && err.code) || 'MODEL_CALL_FAILED'
    };
  }
}

module.exports = {
  id: 'motion-fault-hybrid',
  title: '自然语言故障关节混合解析器',
  description: '本地规则优先 + DeepSeek 按需语义补全与交叉复核',
  DEFAULT_LLM_TIMEOUT_MS,
  PHENOMENON_RE,
  shouldInvokeLlm,
  buildHybridPrompt,
  validateLlmPayload,
  mergeRuleAndLlm,
  parseJointFaultsHybrid
};
