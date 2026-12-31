'use strict';

const crypto = require('crypto');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const motionGate = require('../../../skills/motion-gate.js');
const motionDegrade = require('../../../skills/motion-degrade.js');
const motionJointParser = require('../../../skills/motion-joint-parser.js');
const motion = require('../../../workflow/motion-test-workflow');
const acceptanceReport = require('../../../skills/acceptance-report.js');
const motionEvaluate = require('../../../skills/motion-evaluate.js');
const { sendJson, readJson, sendError } = require('../http/json.js');
const { DATA_ROOT, PLAN_TTL_MS } = require('../config.js');
const { getSession } = require('../sessions.js');
const { makeCodeCtx } = require('../code/plans.js');
const { dataPath, redactIps } = require('../paths.js');
const { activity, activeRunsByKey, notifyRunSlot } = require('../runtime.js');
const { modelService } = require('../agent/service.js');

const modelCredentials = () => (modelService.hasKey() ? modelService.getRuntimeCredentials() : null);
const earlyCancelBySession = new Map();
const EARLY_CANCEL_TTL_MS = 15000;

function recordEarlyCancel(sessionId, planId) {
  if (!sessionId || !planId) return;
  const now = Date.now();
  let map = earlyCancelBySession.get(sessionId);
  if (!map) {
    map = new Map();
    earlyCancelBySession.set(sessionId, map);
  }
  for (const [k, exp] of map.entries()) {
    if (exp <= now) map.delete(k);
  }
  map.set(planId, now + EARLY_CANCEL_TTL_MS);
}

function consumeEarlyCancel(sessionId, planId) {
  if (!sessionId || !planId) return false;
  const map = earlyCancelBySession.get(sessionId);
  if (!map) return false;
  const now = Date.now();
  const exp = map.get(planId);
  map.delete(planId);
  for (const [k, v] of map.entries()) {
    if (v <= now) map.delete(k);
  }
  if (map.size === 0) earlyCancelBySession.delete(sessionId);
  return Boolean(exp && exp > now);
}
const {
  sameJointSet,
  findUnclarifiedFaultDrafts,
  listPendingFaultDraftsForCurrentRobot,
  collectDraftCandidateJointIds,
  discardFaultDraftsForCurrentRobot,
  resolveMotionRobot,
  resolveActiveConfirmation,
  mergeMotionDisabled,
  parseMotionFaultsForSession
} = require('../motion-state.js');

function assertExpectedMotionRobot(session, body, fleetRobot, label = '运动指令') {
  const expHost = body && body.expectedHost ? String(body.expectedHost).trim() : '';
  const expRid = body && body.expectedRobotId ? String(body.expectedRobotId).trim() : '';
  if (!expHost && !expRid) return;
  const curHost = session && session.robot ? String(session.robot.host || '').trim() : '';
  const curRid = String(
    (fleetRobot && fleetRobot.id) ||
    (session && session.robot && (session.robot.robotId || session.robot.id)) ||
    ''
  ).trim();
  if ((expHost && expHost !== curHost) || (expRid && expRid !== curRid)) {
    throw Object.assign(new Error(`目标机器人连接已变更，已拒绝向新设备下发旧${label}`), {
      statusCode: 409,
      code: 'ROBOT_CHANGED'
    });
  }
}

async function handleMotion(req, res, url) {
  const { pathname } = url;
  if (!pathname.startsWith('/api/motion/')) return false;
  const action = pathname.slice('/api/motion/'.length);
  const reply = data => { sendJson(res, 200, { ok: true, ...data }); return true; };
  const attachDegradeHint = (err, testId, disabledJointIds, supportMode = 'standing') => {
    if (err && err.code === 'JOINT_DISABLED') {
      const alt = motionDegrade.recommendAlternatives({ testId, disabledJointIds, supportMode });
      err.extra = {
        ...(err.extra || {}),
        disabledJointIds,
        blockedJointIds: alt.blockedJointIds,
        recommendedAlternatives: alt.recommendedAlternatives,
        decisionReason: alt.decisionReason,
        needsSuspension: alt.needsSuspension
      };
    }
    throw err;
  };

  if (req.method === 'GET') {
    if (action === 'registry') {
      return reply({ ...motion.list({}), symptomCatalog: motionJointParser.SYMPTOM_CATALOG });
    }
    if (action === 'case') {
      const params = {};
      for (const k of ['scale', 'amplitudeDeg', 'speedDegPerSec']) {
        const raw = url.searchParams.get(k);
        if (raw !== null && raw !== '') {
          const num = Number(raw);
          if (!Number.isFinite(num)) {
            sendError(res, 400, `参数 ${k} 必须是有效数字`);
            return true;
          }
          params[k] = num;
        }
      }
      return reply(motion.prepare({}, {
        testId: url.searchParams.get('id'),
        ...(Object.keys(params).length ? { params } : {})
      }));
    }
    if (action === 'executions') {
      const session = getSession(url.searchParams.get('sessionId'));
      const fleetRobot = resolveMotionRobot(session, { robotId: url.searchParams.get('robotId') });
      const curHost = session.robot ? String(session.robot.host || '').trim() : '';
      const curRid = fleetRobot ? String(fleetRobot.id || '').trim() : '';
      const rawExecs = [...session.motionExecutions.values()].filter((rec) => {
        if (!rec || rec.mode !== 'remote') return true;
        if (!curHost) return false;
        const recHost = rec._robotHost || (rec.prepared && rec.prepared._binding && rec.prepared._binding.host) || '';
        const recRid = rec._robotId || (rec.prepared && rec.prepared._binding && rec.prepared._binding.robotId) || '';
        if (recHost && recHost !== curHost) return false;
        if (recRid && curRid && recRid !== curRid) return false;
        return true;
      });
      const persisted = fleetRobot ? acceptanceReport.readHistory(DATA_ROOT, fleetRobot.id).executions : [];
      const pendingFaultDrafts = listPendingFaultDraftsForCurrentRobot(session, curRid || null).map((d) => ({
        draftId: d.draftId,
        robotId: d.robotId,
        ...d.parsed,
        fleetDisabledJointIds: [...(d.fleetDisabledJointIds || [])],
        mergedDisabledJointIds: mergeMotionDisabled(fleetRobot, session, d.robotId, d.parsed && d.parsed.resolvedJointIds)
      }));
      return reply({ executions: rawExecs, persistedExecutions: persisted, pendingFaultDrafts });
    }
    if (action === 'fault-draft') {
      const session = getSession(url.searchParams.get('sessionId'));
      const draftId = String(url.searchParams.get('draftId') || '').trim();
      const draft = draftId ? session.faultDrafts.get(draftId) : null;
      if (!draft || draft.expiresAt <= Date.now()) {
        if (draftId) session.faultDrafts.delete(draftId);
        throw Object.assign(new Error('故障申报草稿不存在或已过期，请重新解析'), { statusCode: 404, code: 'DRAFT_NOT_FOUND' });
      }
      const sessionHost = session.robot ? session.robot.host : null;
      if (draft.host !== sessionHost) {
        const draftStillConnected = Boolean(draft.host && Array.isArray(session.robots) && session.robots.some((r) => r && r.host === draft.host));
        if (!draftStillConnected) session.faultDrafts.delete(draftId);
        throw Object.assign(new Error(draftStillConnected ? '该草稿属于其他已连接机器人，请先切回对应主设备' : '机器人连接已变更，旧故障申报草稿已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      }
      const fleetRobot = resolveMotionRobot(session, { robotId: draft.robotId });
      const mergedDisabled = mergeMotionDisabled(fleetRobot, session, draft.robotId, draft.parsed.resolvedJointIds);
      return reply({
        draftId: draft.draftId,
        robotId: draft.robotId,
        ...draft.parsed,
        fleetDisabledJointIds: [...draft.fleetDisabledJointIds],
        mergedDisabledJointIds: mergedDisabled
      });
    }
  }

  if (req.method === 'POST' && action === 'parse-faults') {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (text.length > 1000) {
      sendError(res, 400, '故障描述长度不能超过 1000 字符');
      return true;
    }
    const session = body.sessionId ? getSession(body.sessionId) : null;
    const out = await parseMotionFaultsForSession(session, {
      text,
      robotId: body.robotId,
      disabledJointIds: body.disabledJointIds,
      disabledPoseOverrides: body.disabledPoseOverrides || null,
      supportMode: body.supportMode || 'ground_then_suspended',
      includeHead: body.includeHead !== false,
      includeArms: body.includeArms !== false,
      includeLegs: body.includeLegs !== false,
      llmMode: body.llmMode,
      useLlm: body.useLlm
    }, modelCredentials);
    return reply({
      draftId: out.draftId,
      robotId: out.robotId,
      ...out.parsed,
      fleetDisabledJointIds: out.fleetDisabledJointIds,
      mergedDisabledJointIds: out.mergedDisabledJointIds,
      suggestedPlan: out.suggestedPlan
    });
  }

  if (req.method === 'POST' && action === 'confirm-faults') {
    const body = await readJson(req);
    const session = body.sessionId ? getSession(body.sessionId) : null;
    const fleetRobot = resolveMotionRobot(session, body, { strictSessionHost: true });
    const sessionHost = session && session.robot ? session.robot.host : null;
    const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
    let draft = null;
    if (body.draftId) {
      const id = String(body.draftId).trim();
      if (!session) {
        throw Object.assign(new Error('校验 draftId 需要提供 sessionId'), { statusCode: 400, code: 'SESSION_REQUIRED' });
      }
      draft = session.faultDrafts.get(id) || null;
      if (!draft || draft.expiresAt <= Date.now()) {
        session.faultDrafts.delete(id);
        throw Object.assign(new Error('故障申报草稿不存在或已过期，请重新解析'), { statusCode: 404, code: 'DRAFT_NOT_FOUND' });
      }
      const draftRobotMismatch = Boolean(
        (draft.robotId || targetRobotId) && (draft.robotId || null) !== (targetRobotId || null)
      );
      if (draft.host !== sessionHost || draftRobotMismatch) {
        const draftStillConnected = Boolean(draft.host && Array.isArray(session.robots) && session.robots.some((r) => r && r.host === draft.host));
        if (!draftStillConnected) session.faultDrafts.delete(id);
        throw Object.assign(new Error(draftStillConnected ? '该草稿属于其他已连接机器人，请先切回对应主设备后再确认' : '机器人连接或编号已变更，旧故障申报草稿已作废'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      }
    }

    // 校验未澄清草稿：只删除本次显式解决的草稿，绝不静默清空其他无关待澄清草稿；
    // 显式「清除本次隔离」路径（discardPendingDrafts=true 且 saveToFleet!==true 且 clearJointIds 非空）在校验通过后原子撤销对应草稿。
    const explicitClearDiscard = Boolean(
      body.discardPendingDrafts === true
      && body.saveToFleet !== true
      && Array.isArray(body.clearJointIds)
      && body.clearJointIds.length > 0
      && !draft
    );
    const otherPending = findUnclarifiedFaultDrafts(session, targetRobotId, {
      excludeDraftId: draft ? draft.draftId : null
    });
    let draftsToDelete = [];
    if (explicitClearDiscard) {
      const discardFilter = Array.isArray(body.discardDraftIds) && body.discardDraftIds.length > 0
        ? new Set(body.discardDraftIds.map((x) => String(x || '').trim()).filter(Boolean))
        : null;
      const curDrafts = listPendingFaultDraftsForCurrentRobot(session, targetRobotId);
      draftsToDelete = curDrafts
        .map((d) => d.draftId)
        .filter((id) => !discardFilter || discardFilter.has(id));
    } else if (draft) {
      if (draft.parsed && draft.parsed.needsClarification) {
        if (body.clarificationResolved !== true || !Array.isArray(body.confirmedJointIds)) {
          throw Object.assign(new Error('草稿仍存在未澄清的歧义、分歧或未识别描述，必须由用户逐项选择并显式提交 clarificationResolved=true 与合法 confirmedJointIds 数组'), {
            statusCode: 400,
            code: 'CLARIFICATION_REQUIRED'
          });
        }
      }
      draftsToDelete = [draft.draftId];
    } else if (otherPending.length > 0) {
      if (body.clarificationResolved !== true || !Array.isArray(body.confirmedJointIds)) {
        throw Object.assign(new Error('当前设备存在未澄清的故障关节申报草稿，请逐项澄清并显式提交 clarificationResolved=true 与合法 confirmedJointIds 数组'), {
          statusCode: 400,
          code: 'CLARIFICATION_REQUIRED',
          extra: { pendingDraftIds: otherPending.map((d) => d.draftId) }
        });
      }
      if (Array.isArray(body.resolvedDraftIds) && body.resolvedDraftIds.length > 0) {
        const validIds = new Set(otherPending.map((d) => d.draftId));
        draftsToDelete = body.resolvedDraftIds.map((x) => String(x || '').trim()).filter((id) => validIds.has(id));
      } else if (otherPending.length === 1) {
        draftsToDelete = [otherPending[0].draftId];
      } else {
        throw Object.assign(new Error('存在多条未澄清草稿，请指定具体 draftId 或 resolvedDraftIds 逐条确认'), {
          statusCode: 400,
          code: 'CLARIFICATION_REQUIRED',
          extra: { pendingDraftIds: otherPending.map((d) => d.draftId) }
        });
      }
    }

    if (body.confirmedJointIds !== undefined && !Array.isArray(body.confirmedJointIds)) {
      throw Object.assign(new Error('confirmedJointIds 必须为 1–22 整数数组'), {
        statusCode: 400,
        code: 'INVALID_DISABLED_JOINTS'
      });
    }

    let confirmedJointIds;
    if (body.confirmedJointIds !== undefined) {
      confirmedJointIds = motionDegrade.normalizeDisabledJoints(body.confirmedJointIds);
    } else if (draft) {
      confirmedJointIds = [...draft.parsed.resolvedJointIds];
    } else {
      confirmedJointIds = [];
    }

    // 对包含候选组的待澄清草稿，校验每组歧义/分歧至少命中一个已确认关节（显式清除撤销走 explicitClearDiscard 或 /discard-fault-drafts）
    const confirmedSet = new Set(confirmedJointIds);
    const resolvingDrafts = explicitClearDiscard ? [] : draftsToDelete
      .map((id) => (session && session.faultDrafts ? session.faultDrafts.get(id) : null))
      .filter((d) => d && d.parsed && d.parsed.needsClarification);
    for (const rd of resolvingDrafts) {
      const groups = [...(rd.parsed.ambiguous || []), ...(rd.parsed.disagreements || [])]
        .map((g) => (g && Array.isArray(g.candidates)
          ? g.candidates.map((c) => Number(c && c.id)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 22)
          : []))
        .filter((ids) => ids.length > 0);
      if (groups.length > 0 && !groups.every((g) => g.some((id) => confirmedSet.has(id)))) {
        throw Object.assign(new Error('草稿仍存在未点选具体候选关节的歧义项，请逐项点选后再确认，或先清空故障描述放弃该草稿'), {
          statusCode: 400,
          code: 'CLARIFICATION_REQUIRED',
          extra: { pendingDraftIds: resolvingDrafts.map((x) => x.draftId) }
        });
      }
    }

    const clearJointIds = body.clearJointIds !== undefined
      ? motionDegrade.normalizeDisabledJoints(body.clearJointIds)
      : [];
    const clearSet = new Set(clearJointIds);
    const prevConf = resolveActiveConfirmation(session, fleetRobot, null, targetRobotId);
    const fleetPermanent = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : [];
    const currentBase = prevConf ? prevConf.effectiveDisabledJointIds : fleetPermanent;
    const keptBase = currentBase.filter(id => !clearSet.has(id));
    // 非写台账的普通确认严禁借 clearJointIds 解除设备台账已登记的固有故障关节
    const effectiveDisabledJointIds = body.saveToFleet === true
      ? motionGate.collectDisabled(keptBase, confirmedJointIds)
      : motionGate.collectDisabled(fleetPermanent, keptBase, confirmedJointIds);

    let savedToFleet = false;
    if (body.saveToFleet === true) {
      if (!fleetRobot) {
        throw Object.assign(new Error('写入台账前需先登记机器人编号'), { statusCode: 404, code: 'ROBOT_NOT_FOUND' });
      }
      if (activity.motionBusy || activeRunsByKey.has(`host:${fleetRobot.host}`)) {
        throw Object.assign(new Error('目标机器人正在执行任务，暂不能更新故障关节台账'), {
          statusCode: 409,
          code: 'RUN_IN_PROGRESS'
        });
      }
      fleetRegistry.upsert(DATA_ROOT, {
        id: fleetRobot.id,
        name: fleetRobot.name,
        host: fleetRobot.host,
        user: fleetRobot.user,
        port: fleetRobot.port,
        proxy: fleetRobot.proxy,
        model: fleetRobot.model,
        notes: fleetRobot.notes,
        disabledJointIds: effectiveDisabledJointIds
      });
      acceptanceReport.syncRobotMotionSummary(DATA_ROOT, fleetRobot.id, { refreshReport: true });
      savedToFleet = true;
    }

    const now = Date.now();
    const expiresAt = now + PLAN_TTL_MS;
    const faultConfirmationId = `fc-${crypto.randomBytes(6).toString('hex')}`;
    if (session) {
      for (const delId of draftsToDelete) session.faultDrafts.delete(delId);
      session.activeFaultConfirmation = {
        faultConfirmationId,
        host: sessionHost,
        robotId: targetRobotId,
        confirmedJointIds,
        clearJointIds,
        effectiveDisabledJointIds,
        fleetSnapshot: savedToFleet ? [...effectiveDisabledJointIds] : [...(fleetRobot?.disabledJointIds || [])],
        createdAt: now,
        expiresAt
      };
    }

    return reply({
      status: 'confirmed',
      faultConfirmationId,
      robotId: targetRobotId,
      confirmedJointIds,
      clearJointIds,
      effectiveDisabledJointIds,
      savedToFleet,
      expiresAt
    });
  }

  if (req.method === 'POST' && action === 'discard-fault-drafts') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    const fleetRobot = resolveMotionRobot(session, body);
    const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
    const discardedDraftIds = discardFaultDraftsForCurrentRobot(
      session,
      targetRobotId,
      Array.isArray(body.draftIds) ? body.draftIds : null
    );
    return reply({
      discardedDraftIds,
      remainingCount: listPendingFaultDraftsForCurrentRobot(session, targetRobotId).length
    });
  }

  if (req.method === 'POST' && action === 'plan-suite') {
    const body = await readJson(req);
    const session = body.sessionId ? getSession(body.sessionId) : null;
    const fleetRobot = resolveMotionRobot(session, body);
    const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
    if (body.faultConfirmationId) {
      resolveActiveConfirmation(session, fleetRobot, String(body.faultConfirmationId).trim(), targetRobotId);
    }
    const faultText = typeof body.faultDescription === 'string' ? body.faultDescription.trim() : '';
    if (faultText.length > 1000) {
      sendError(res, 400, 'faultDescription 长度不能超过 1000 字符');
      return true;
    }
    // 带未确认的自然语言首次申报时走共享混合解析并保持完全只读，不修改台账也不刷新活跃批次
    if (faultText) {
      const out = await parseMotionFaultsForSession(session, {
        text: faultText,
        robotId: body.robotId,
        disabledJointIds: body.disabledJointIds,
        disabledPoseOverrides: body.disabledPoseOverrides || null,
        supportMode: body.supportMode || 'ground_then_suspended',
        includeHead: body.includeHead !== false,
        includeArms: body.includeArms !== false,
        includeLegs: body.includeLegs !== false,
        llmMode: body.llmMode,
        useLlm: body.useLlm
      }, modelCredentials);
      return reply({
        status: out.parsed.status,
        draftId: out.draftId,
        robotId: out.robotId,
        faultParse: out.parsed,
        ...out.suggestedPlan
      });
    }

    const mergedDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, body.disabledJointIds);
    const supportMode = body.supportMode || 'ground_then_suspended';
    const plan = motionDegrade.planInspectionSuite({
      disabledJointIds: mergedDisabled,
      disabledPoseOverrides: body.disabledPoseOverrides || null,
      supportMode,
      includeHead: body.includeHead !== false,
      includeArms: body.includeArms !== false,
      includeLegs: body.includeLegs !== false
    });

    const readOnlyPlan = body.readOnly === true || body.persistInspection === false;
    const inspectionId = readOnlyPlan
      ? null
      : (body.inspectionId
          ? String(body.inspectionId).trim().slice(0, 64)
          : (fleetRobot ? (acceptanceReport.readHistory(DATA_ROOT, fleetRobot.id).activeInspectionId || `insp-${Date.now().toString(36)}`) : `insp-${Date.now().toString(36)}`));
    const activeConf = resolveActiveConfirmation(session, fleetRobot, null, targetRobotId);
    if (readOnlyPlan) {
      return reply({
        status: 'confirmed',
        readOnly: true,
        faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
        robotId: targetRobotId,
        inspectionId: null,
        ...plan
      });
    }
    if (fleetRobot && body.newInspection === true) {
      const freshId = `insp-${Date.now().toString(36)}`;
      acceptanceReport.setActiveInspectionId(DATA_ROOT, fleetRobot.id, freshId);
      return reply({
        status: 'confirmed',
        faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
        robotId: fleetRobot.id,
        inspectionId: freshId,
        ...plan
      });
    }
    if (fleetRobot) {
      acceptanceReport.setActiveInspectionId(DATA_ROOT, fleetRobot.id, inspectionId);
    }
    return reply({
      status: 'confirmed',
      faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
      robotId: targetRobotId,
      inspectionId,
      ...plan
    });
  }

  if (req.method === 'POST' && action === 'cancel') {
    const body = await readJson(req);
    const sessionId = String(body.sessionId || '').trim();
    const motionPlanId = String(body.motionPlanId || '').trim();
    if (!sessionId || !motionPlanId) {
      throw Object.assign(new Error('取消运动测试需要提供 sessionId 和 motionPlanId'), {
        statusCode: 400,
        code: 'CANCEL_PARAMS_REQUIRED'
      });
    }
    const session = getSession(sessionId);
    if (!activity.motionBusy || !activity.activeMotionAbort || !activity.activeMotion) {
      // 短期锁存提前到达的取消意图，防止紧随其后登记的同 planId /execute 或 /reset 仍下发到真机
      recordEarlyCancel(session.id, motionPlanId);
      throw Object.assign(new Error('当前没有正在执行的标准运动测试'), {
        statusCode: 409,
        code: 'NO_ACTIVE_MOTION'
      });
    }
    if (activity.activeMotion.sessionId !== session.id) {
      throw Object.assign(new Error('只能由发起该运动测试的会话取消当前运动'), {
        statusCode: 403,
        code: 'FORBIDDEN_CANCEL'
      });
    }
    if (activity.activeMotion.motionPlanId !== motionPlanId) {
      throw Object.assign(new Error('运动计划编号与当前运行中的运动不匹配，已拒绝取消'), {
        statusCode: 409,
        code: 'MOTION_PLAN_MISMATCH'
      });
    }
    const alreadyRequested = Boolean(activity.activeMotion.cancelRequestedAt);
    if (!alreadyRequested) {
      activity.activeMotion.cancelRequestedAt = Date.now();
      try { activity.activeMotionAbort.abort(); } catch (_) { /* ignore */ }
    }
    return reply({
      cancelled: true,
      alreadyRequested,
      cancelState: 'cancel_requested',
      sessionId: session.id,
      motionPlanId: activity.activeMotion.motionPlanId,
      testId: activity.activeMotion.testId,
      mode: activity.activeMotion.mode
    });
  }

  if (req.method === 'POST' && action === 'reset') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    const mode = body.mode || 'remote';
    if (!['remote', 'simulate'].includes(mode)) {
      throw Object.assign(new Error('INVALID_MODE'), { statusCode: 400, code: 'INVALID_MODE' });
    }
    const fleetRobot = resolveMotionRobot(session, body, { strictSessionHost: mode === 'remote' });
    const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
    if (body.faultConfirmationId) {
      resolveActiveConfirmation(session, fleetRobot, String(body.faultConfirmationId).trim(), targetRobotId);
    }
    if (mode === 'remote' && !(session.robot && session.robot.host)) {
      throw Object.assign(new Error('尚未连接机器人，无法执行实机复位'), {
        statusCode: 409,
        code: 'ROBOT_NOT_CONNECTED'
      });
    }
    if (mode === 'remote' && session.connecting) {
      throw Object.assign(new Error('正在验证或切换机器人连接，请稍候再执行复位'), {
        statusCode: 409,
        code: 'CONNECT_IN_PROGRESS'
      });
    }
    if (mode === 'remote') {
      assertExpectedMotionRobot(session, body, fleetRobot, '复位指令');
    }
    if (body.confirm !== true || body.safetyConfirmed !== true) {
      throw Object.assign(new Error('执行安全复位前必须确认机器人已停止且现场安全'), {
        statusCode: 428,
        code: 'RESET_CONFIRM_REQUIRED'
      });
    }
    if (activity.motionBusy || activeRunsByKey.size > 0) {
      throw Object.assign(Error('RUN_IN_PROGRESS'), { statusCode: 409, code: 'RUN_IN_PROGRESS' });
    }
    const rawPlanId = String(body.motionPlanId || '').trim();
    const resetPlanId = /^[A-Za-z0-9_-]{4,80}$/.test(rawPlanId)
      ? rawPlanId
      : `reset-${crypto.randomBytes(6).toString('hex')}`;
    if (consumeEarlyCancel(session.id, resetPlanId)) {
      return reply({
        executionId: resetPlanId,
        mode,
        stoppedSafely: true,
        alreadyAtInit: false,
        cancelled: true,
        cancelState: 'control_released',
        controlReleased: true,
        movedJointIds: [],
        result: {
          errors: ['CANCELLED'],
          stoppedSafely: true,
          cancelled: true,
          cancelState: 'control_released',
          controlReleased: true,
          movedJointIds: [],
          postState: {}
        }
      });
    }
    const mergedDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, body.disabledJointIds);
    const unclarifiedDrafts = findUnclarifiedFaultDrafts(session, targetRobotId);
    const unclarifiedCandidates = collectDraftCandidateJointIds(unclarifiedDrafts);
    const mergedSet = new Set(mergedDisabled);
    const skippedCandidateJointIds = unclarifiedCandidates.filter((id) => !mergedSet.has(id));
    const resetDisabled = motionGate.collectDisabled(mergedDisabled, unclarifiedCandidates);
    const ctx = {
      ...makeCodeCtx(session, 'remote', { skipLockCheck: true }),
      disabledJointIds: resetDisabled
    };
    const abortController = new AbortController();
    ctx.signal = abortController.signal;
    activity.motionBusy = true;
    activity.activeMotionAbort = abortController;
    activity.activeMotion = {
      motionPlanId: resetPlanId,
      testId: 'MOTION-RESET',
      mode,
      sessionId: session.id,
      startedAt: Date.now(),
      isReset: true
    };
    try {
      const record = await motion.reset(ctx, {
        mode,
        confirm: true,
        safetyConfirmed: true,
        maxSpeedDegPerSec: body.maxSpeedDegPerSec,
        disabledJointIds: resetDisabled,
        executionId: resetPlanId,
        startAngles: body.startAngles,
        signal: abortController.signal
      });
      return reply({
        ...record,
        motionPlanId: resetPlanId,
        skippedCandidateJointIds,
        effectiveDisabledJointIds: resetDisabled
      });
    } finally {
      activity.motionBusy = false;
      activity.activeMotion = null;
      activity.activeMotionAbort = null;
      notifyRunSlot();
    }
  }

  if (req.method === 'POST' && ['prepare', 'execute', 'observe'].includes(action)) {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    const strictHost = action === 'prepare' || action === 'execute';
    const fleetRobot = resolveMotionRobot(session, body, { strictSessionHost: strictHost });
    const targetRobotId = fleetRobot ? fleetRobot.id : (body.robotId ? String(body.robotId).trim() : null);
    const activeConf = strictHost
      ? resolveActiveConfirmation(session, fleetRobot, body.faultConfirmationId ? String(body.faultConfirmationId).trim() : null, targetRobotId)
      : null;
    const mergedDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, body.disabledJointIds);
    const ctx = {
      ...makeCodeCtx(session, 'remote', { skipLockCheck: true }),
      debug: body.debug === true,
      debugDir: dataPath('reports', 'motion-debug'),
      disabledJointIds: mergedDisabled
    };
    const plans = session.motionPlans;
    for (const [id, p] of plans) if (p.expiresAt <= Date.now()) plans.delete(id);
    if (action === 'prepare') {
      if (body.mode === 'remote') {
        if (session.connecting) {
          throw Object.assign(new Error('正在验证或切换机器人连接，请稍候再准备实机运动'), {
            statusCode: 409,
            code: 'CONNECT_IN_PROGRESS'
          });
        }
        assertExpectedMotionRobot(session, body, fleetRobot, '实机运动计划');
      }
      const unclarified = findUnclarifiedFaultDrafts(session, targetRobotId);
      if (unclarified.length > 0 && body.mode !== 'simulate') {
        throw Object.assign(new Error('当前设备存在未澄清的故障关节申报草稿，请先核对确认后再准备运动计划'), {
          statusCode: 400,
          code: 'CLARIFICATION_REQUIRED',
          extra: { pendingDraftIds: unclarified.map((d) => d.draftId) }
        });
      }
      try {
        const p = motion.prepare(ctx, { ...body, disabledJointIds: mergedDisabled });
        if (plans.size >= 20) plans.delete(plans.keys().next().value);
        p._binding = {
          host: session.robot ? session.robot.host : null,
          connectSeq: session.connectSeq,
          robotId: targetRobotId,
          faultConfirmationId: activeConf ? activeConf.faultConfirmationId : null,
          fleetDisabledSnapshot: [...(fleetRobot?.disabledJointIds || [])],
          effectiveDisabledSnapshot: [...mergedDisabled]
        };
        plans.set(p.motionPlanId, p);
        return reply(p);
      } catch (err) {
        attachDegradeHint(err, body.testId, mergedDisabled, body.supportMode || 'standing');
      }
    }
    const records = session.motionExecutions;
    if (action === 'observe') {
      const obsInput = body.observation || body;
      const curHost = session.robot ? String(session.robot.host || '').trim() : '';
      const curRid = fleetRobot ? String(fleetRobot.id || '').trim() : '';
      let rec = records.get(body.executionId);
      if (rec) {
        if (rec.kind === 'manual_pass') {
          throw Object.assign(new Error('人工确认记录不支持补录运动观察，请在实验室台账调整'), {
            statusCode: 409,
            code: 'MANUAL_PASS_IMMUTABLE'
          });
        }
        if (rec.mode === 'remote') {
          const recHost = rec._robotHost || (rec.prepared && rec.prepared._binding && rec.prepared._binding.host) || '';
          const recRid = rec._robotId || (rec.prepared && rec.prepared._binding && rec.prepared._binding.robotId) || '';
          if (!curHost || (recHost && recHost !== curHost) || (recRid && curRid && recRid !== curRid)) {
            throw Object.assign(new Error(!curHost ? '机器人连接已断开，请重新连接对应设备后再提交现场观察' : '该运动记录属于其他机器人，请先切回对应主设备后再提交现场观察'), { statusCode: 409, code: 'ROBOT_CHANGED' });
          }
        }
        rec = motion.observe(ctx, rec, obsInput);
        acceptanceReport.updatePersistedObservation(DATA_ROOT, {
          executionId: rec.executionId,
          observation: rec.observation,
          evaluation: rec.evaluation
        });
        return reply(rec);
      }
      // 服务重启后从持久化运动历史恢复补录观察
      const persisted = acceptanceReport.findPersistedExecution(DATA_ROOT, body.executionId);
      if (!persisted) {
        throw Object.assign(new Error('EXECUTION_NOT_FOUND'), { statusCode: 404, code: 'EXECUTION_NOT_FOUND' });
      }
      const entry = persisted.entry;
      if (entry && entry.kind === 'manual_pass') {
        throw Object.assign(new Error('人工确认记录不支持补录运动观察，请在实验室台账调整'), {
          statusCode: 409,
          code: 'MANUAL_PASS_IMMUTABLE'
        });
      }
      const persistedHost = String((entry && entry.host) || '').trim();
      if (!curHost || (persistedHost && persistedHost !== curHost) || (persisted.robotId && curRid && String(persisted.robotId) !== curRid)) {
        throw Object.assign(new Error(!curHost ? '机器人连接已断开，请重新连接对应设备后再提交现场观察' : '该历史运动记录属于其他机器人，请先切回对应主设备后再提交现场观察'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      }
      const obs = {};
      for (const key of ['physicalMotionMatchesPreview', 'directionCorrect', 'visiblePoseOffset', 'unusualNoiseOrSlip', 'inabilityToHold']) {
        if (obsInput[key] == null) continue;
        if (typeof obsInput[key] !== 'boolean') {
          throw Object.assign(new Error('INVALID_OBSERVATION'), { statusCode: 400, code: 'INVALID_OBSERVATION' });
        }
        obs[key] = obsInput[key];
      }
      obs.notes = redactIps(String(obsInput.notes || '').slice(0, 2000));
      const entryErrs = Array.isArray(entry.errors) ? entry.errors : [];
      const entryPureCancel = (entry.verdict === 'cancelled' || entry.cancelled === true) &&
        entry.stoppedSafely === true &&
        entry.controlReleased === true &&
        entryErrs.every(e => e === 'CANCELLED');
      const softwareStatus = entry.softwareStatus || (
        entryPureCancel ? 'cancelled' :
        (!entry.stoppedSafely || entryErrs.length) ? 'aborted' :
        (entry.verdict === 'abnormal' && entry.triage === 'suspected_device') ? 'abnormal' :
        'insufficient_evidence'
      );
      const decision = motionEvaluate.evaluateWithObservation(softwareStatus, obs);
      const reasons = [...(entry.reasons || [])];
      const updated = acceptanceReport.updatePersistedObservation(DATA_ROOT, {
        executionId: entry.executionId,
        observation: obs,
        evaluation: { verdict: decision.verdict, triage: decision.triage, reasons }
      });
      return reply({ ...updated, observation: obs, evaluation: { verdict: decision.verdict, triage: decision.triage, softwareStatus, reasons } });
    }
    if (session.invalidMotionPlans.has(body.motionPlanId)) {
      throw Object.assign(Error('ROBOT_CHANGED'), { statusCode: 409, code: 'ROBOT_CHANGED' });
    }
    const targetPlan = plans.get(body.motionPlanId);
    const effectiveMode = body.mode || targetPlan?.mode || null;
    if (effectiveMode === 'remote') {
      if (session.connecting) {
        throw Object.assign(new Error('正在验证或切换机器人连接，请稍候再执行实机运动'), {
          statusCode: 409,
          code: 'CONNECT_IN_PROGRESS'
        });
      }
      assertExpectedMotionRobot(session, body, fleetRobot, '实机运动指令');
    }
    if (effectiveMode !== 'simulate') {
      const unclarified = findUnclarifiedFaultDrafts(session, targetRobotId);
      if (unclarified.length > 0) {
        throw Object.assign(new Error('当前设备存在未澄清的故障关节申报草稿，禁止执行实机运动，请先核对确认'), {
          statusCode: 400,
          code: 'CLARIFICATION_REQUIRED',
          extra: { pendingDraftIds: unclarified.map((d) => d.draftId) }
        });
      }
    }
    if (targetPlan && targetPlan._binding) {
      const b = targetPlan._binding;
      const curHost = session.robot ? session.robot.host : null;
      const curConfId = activeConf ? activeConf.faultConfirmationId : null;
      const curFleetDisabled = fleetRobot?.disabledJointIds || [];
      if (b.host !== curHost || b.connectSeq !== session.connectSeq || (b.robotId || null) !== (targetRobotId || null)) {
        plans.delete(body.motionPlanId);
        throw Object.assign(new Error('机器人连接已变更，旧运动计划已作废，请重新预演'), {
          statusCode: 409,
          code: 'ROBOT_CHANGED'
        });
      }
      if (b.faultConfirmationId !== curConfId || !sameJointSet(b.fleetDisabledSnapshot, curFleetDisabled)) {
        plans.delete(body.motionPlanId);
        throw Object.assign(new Error('故障关节确认状态或台账已变更，旧运动计划已作废，请重新预演'), {
          statusCode: 409,
          code: 'PLAN_STALE'
        });
      }
    }
    if (activity.motionBusy || activeRunsByKey.size > 0) {
      throw Object.assign(Error('RUN_IN_PROGRESS'), { statusCode: 409, code: 'RUN_IN_PROGRESS' });
    }
    if (body.motionPlanId && consumeEarlyCancel(session.id, String(body.motionPlanId).trim())) {
      plans.delete(body.motionPlanId);
      const earlyRecord = {
        executionId: `exec-cancelled-${crypto.randomBytes(4).toString('hex')}`,
        testId: targetPlan?.testCase?.testId || body.testId || null,
        mode: effectiveMode,
        startedAt: new Date().toISOString(),
        verdict: 'cancelled',
        triage: 'insufficient_evidence',
        evaluation: { verdict: 'cancelled', triage: 'insufficient_evidence', softwareStatus: 'cancelled', joints: [] },
        result: {
          errors: ['CANCELLED'],
          stoppedSafely: true,
          cancelled: true,
          cancelState: 'control_released',
          controlReleased: true,
          postState: {}
        }
      };
      return reply(earlyRecord);
    }
    const execDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, targetPlan && targetPlan.disabledJointIds, body.disabledJointIds);
    ctx.disabledJointIds = execDisabled;
    const abortController = new AbortController();
    ctx.signal = abortController.signal;
    activity.motionBusy = true;
    activity.activeMotionAbort = abortController;
    activity.activeMotion = {
      motionPlanId: body.motionPlanId || null,
      testId: targetPlan?.testCase?.testId || body.testId || null,
      mode: effectiveMode,
      sessionId: session.id,
      startedAt: Date.now()
    };
    try {
      let record;
      try {
        record = await motion.execute(ctx, targetPlan, { ...body, disabledJointIds: execDisabled, signal: abortController.signal }, () => plans.delete(body.motionPlanId));
      } catch (err) {
        attachDegradeHint(err, targetPlan?.testCase?.testId || body.testId, execDisabled, body.supportMode || 'standing');
      }
      if (record && record.mode === 'remote') {
        record._robotHost = session.robot ? String(session.robot.host || '').trim() : '';
        record._robotId = fleetRobot ? String(fleetRobot.id || '').trim() : '';
      }
      if (records.size >= 20) records.delete(records.keys().next().value);
      records.set(record.executionId, record);
      if (record.mode === 'remote' && fleetRobot) {
        acceptanceReport.recordExecution(DATA_ROOT, {
          robotId: fleetRobot.id,
          host: session.robot ? session.robot.host : fleetRobot.host,
          model: fleetRobot.model || null,
          inspectionId: body.inspectionId || null,
          record
        });
      }
      return reply(record);
    } finally {
      activity.motionBusy = false;
      activity.activeMotion = null;
      activity.activeMotionAbort = null;
      notifyRunSlot();
    }
  }

  return false;
}

module.exports = { handleMotion };
