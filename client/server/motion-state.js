'use strict';

/**
 * 运动测试共享状态逻辑：解析当前会话/请求对应的台账设备、维护故障关节确认记录与
 * 自然语言申报草稿，并统一合并「台账 + 会话临时确认 + 请求」的隔离关节集合。
 */

const crypto = require('crypto');
const fleetRegistry = require('../../skills/fleet-registry.js');
const motionGate = require('../../skills/motion-gate.js');
const motionDegrade = require('../../skills/motion-degrade.js');
const motionFaultHybrid = require('../../skills/motion-fault-hybrid.js');
const { DATA_ROOT, PLAN_TTL_MS } = require('./config.js');

function sameJointSet(a = [], b = []) {
  const sa = [...new Set(a.map(Number))].sort((x, y) => x - y);
  const sb = [...new Set(b.map(Number))].sort((x, y) => x - y);
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

function resolveMotionRobot(session, body = {}, { strictSessionHost = false } = {}) {
  const requestedId = body && body.robotId ? String(body.robotId).trim() : '';
  const sessionHost = session && session.robot && session.robot.host ? session.robot.host : null;
  const byHost = sessionHost ? fleetRegistry.findByHost(DATA_ROOT, sessionHost) : null;
  const byId = requestedId ? fleetRegistry.get(DATA_ROOT, requestedId) : null;
  if (strictSessionHost && sessionHost) {
    if (requestedId && (!byId || byId.host !== sessionHost)) {
      throw Object.assign(new Error('请求中的 robotId 与当前已连接机器人地址不一致'), {
        statusCode: 409,
        code: 'ROBOT_CHANGED'
      });
    }
    return byHost;
  }
  if (requestedId && sessionHost && byId && byId.host !== sessionHost) {
    throw Object.assign(new Error('请求中的 robotId 与当前已连接机器人地址不一致'), {
      statusCode: 409,
      code: 'ROBOT_CHANGED'
    });
  }
  return byHost || byId || null;
}

function resolveActiveConfirmation(session, fleetRobot, requestedConfId = null, targetRobotId = null) {
  const conf = session && session.activeFaultConfirmation ? session.activeFaultConfirmation : null;
  const sessionHost = session && session.robot && session.robot.host ? session.robot.host : null;
  const resolvedRobotId = fleetRobot ? fleetRobot.id : (targetRobotId ? String(targetRobotId).trim() : null);
  const fleetDisabled = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : [];
  const hostMatch = Boolean(conf && conf.host === sessionHost);
  const robotMatch = Boolean(conf && (
    sessionHost
      ? (!resolvedRobotId || !conf.robotId || conf.robotId === resolvedRobotId)
      : ((conf.robotId || null) === (resolvedRobotId || null))
  ));
  const valid = Boolean(
    conf &&
    conf.expiresAt > Date.now() &&
    hostMatch &&
    robotMatch &&
    sameJointSet(conf.fleetSnapshot || [], fleetDisabled)
  );
  if (requestedConfId) {
    if (!conf || conf.faultConfirmationId !== requestedConfId) {
      throw Object.assign(new Error('故障关节确认记录不存在或已失效，请重新核对确认'), {
        statusCode: 428,
        code: 'CONFIRMATION_REQUIRED'
      });
    }
    if (!hostMatch || !robotMatch) {
      throw Object.assign(new Error('机器人连接或编号已变更，旧故障关节确认已作废，请重新确认'), {
        statusCode: 409,
        code: 'ROBOT_CHANGED'
      });
    }
    if (!valid) {
      throw Object.assign(new Error('故障关节确认已过期或台账已变更，请重新确认'), {
        statusCode: 428,
        code: 'CONFIRMATION_REQUIRED'
      });
    }
  }
  return valid ? conf : null;
}

function mergeMotionDisabled(fleetRobot, session, targetRobotId, ...sources) {
  const conf = resolveActiveConfirmation(session, fleetRobot, null, targetRobotId);
  const fleetBase = conf
    ? conf.effectiveDisabledJointIds
    : (fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : undefined);
  return motionGate.collectDisabled(fleetBase, ...sources);
}

function findUnclarifiedFaultDrafts(session, targetRobotId = null, { excludeDraftId = null } = {}) {
  if (!session || !session.faultDrafts) return [];
  const now = Date.now();
  const sessionHost = session.robot ? session.robot.host : null;
  const out = [];
  for (const [id, d] of session.faultDrafts.entries()) {
    if (d.expiresAt <= now) {
      session.faultDrafts.delete(id);
      continue;
    }
    if (excludeDraftId && id === excludeDraftId) continue;
    if (d.host !== sessionHost) continue;
    const sameRobot = sessionHost
      ? (!targetRobotId || !d.robotId || d.robotId === targetRobotId)
      : ((d.robotId || null) === (targetRobotId || null));
    if (!sameRobot) continue;
    if (d.parsed && d.parsed.needsClarification) out.push(d);
  }
  return out;
}

function listPendingFaultDraftsForCurrentRobot(session, targetRobotId = null) {
  if (!session || !session.faultDrafts) return [];
  const now = Date.now();
  const sessionHost = session.robot ? session.robot.host : null;
  const out = [];
  for (const [id, d] of session.faultDrafts.entries()) {
    if (d.expiresAt <= now) {
      session.faultDrafts.delete(id);
      continue;
    }
    if (d.host !== sessionHost) continue;
    const sameRobot = sessionHost
      ? (!targetRobotId || !d.robotId || d.robotId === targetRobotId)
      : ((d.robotId || null) === (targetRobotId || null));
    if (!sameRobot) continue;
    out.push(d);
  }
  return out;
}

function collectDraftCandidateJointIds(drafts = []) {
  const ids = new Set();
  for (const d of drafts || []) {
    const parsed = d && d.parsed ? d.parsed : d;
    if (!parsed || typeof parsed !== 'object') continue;
    for (const id of (parsed.resolvedJointIds || [])) {
      const n = Number(id);
      if (Number.isInteger(n) && n >= 1 && n <= 22) ids.add(n);
    }
    for (const grp of [...(parsed.ambiguous || []), ...(parsed.disagreements || [])]) {
      for (const c of (grp && Array.isArray(grp.candidates) ? grp.candidates : [])) {
        const n = Number(c && c.id);
        if (Number.isInteger(n) && n >= 1 && n <= 22) ids.add(n);
      }
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function discardFaultDraftsForCurrentRobot(session, targetRobotId = null, draftIds = null) {
  if (!session || !session.faultDrafts) return [];
  const now = Date.now();
  const sessionHost = session.robot ? session.robot.host : null;
  const filterSet = Array.isArray(draftIds) && draftIds.length > 0
    ? new Set(draftIds.map((x) => String(x || '').trim()).filter(Boolean))
    : null;
  const removed = [];
  for (const [id, d] of session.faultDrafts.entries()) {
    if (d.expiresAt <= now) {
      session.faultDrafts.delete(id);
      continue;
    }
    if (d.host !== sessionHost) continue;
    const sameRobot = sessionHost
      ? (!targetRobotId || !d.robotId || d.robotId === targetRobotId)
      : ((d.robotId || null) === (targetRobotId || null));
    if (!sameRobot) continue;
    if (filterSet && !filterSet.has(id)) continue;
    session.faultDrafts.delete(id);
    removed.push(id);
  }
  return removed;
}

function createFaultDraft(session, fleetRobot, parsed, fallbackRobotId = null) {
  if (!session) return null;
  const now = Date.now();
  for (const [k, d] of session.faultDrafts) if (d.expiresAt <= now) session.faultDrafts.delete(k);
  if (session.faultDrafts.size >= 20) {
    let evictKey = null;
    for (const [k, d] of session.faultDrafts) {
      if (!(d.parsed && d.parsed.needsClarification)) {
        evictKey = k;
        break;
      }
    }
    if (evictKey) {
      session.faultDrafts.delete(evictKey);
    } else {
      throw Object.assign(new Error('当前存在过多未澄清的故障关节草稿（已达上限 20 条），请先逐项确认后再新增申报'), {
        statusCode: 409,
        code: 'TOO_MANY_UNCLARIFIED_DRAFTS'
      });
    }
  }
  const draftId = `fd-${crypto.randomBytes(6).toString('hex')}`;
  const fleetDisabled = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? [...fleetRobot.disabledJointIds] : [];
  session.faultDrafts.set(draftId, {
    draftId,
    host: session.robot ? session.robot.host : null,
    robotId: fleetRobot ? fleetRobot.id : (fallbackRobotId ? String(fallbackRobotId).trim() : null),
    fleetDisabledJointIds: fleetDisabled,
    parsed,
    createdAt: now,
    expiresAt: now + PLAN_TTL_MS
  });
  return draftId;
}

async function parseMotionFaultsForSession(session, {
  text = '',
  robotId = null,
  disabledJointIds = undefined,
  disabledPoseOverrides = null,
  supportMode = 'ground_then_suspended',
  includeHead = true,
  includeArms = true,
  includeLegs = true,
  llmMode = 'auto',
  useLlm = undefined
} = {}, getModelCredentials = null) {
  const startHost = session && session.robot ? session.robot.host : null;
  const startSeq = session ? session.connectSeq : 0;
  const fleetRobot = resolveMotionRobot(session, { robotId });
  const targetRobotId = fleetRobot ? fleetRobot.id : (robotId ? String(robotId).trim() : null);
  const creds = typeof getModelCredentials === 'function' ? getModelCredentials() : null;
  const parsed = await motionFaultHybrid.parseJointFaultsHybrid(text, {
    llmMode,
    useLlm,
    llmConfig: creds ? { ...creds, sessionId: session ? session.id : '' } : null
  });
  if (session && (session.connectSeq !== startSeq || (session.robot ? session.robot.host : null) !== startHost)) {
    throw Object.assign(new Error('故障解析期间机器人连接已变更，旧解析结果已作废，请重新申报'), {
      statusCode: 409,
      code: 'ROBOT_CHANGED'
    });
  }
  const fleetDisabled = fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? [...fleetRobot.disabledJointIds] : [];
  const mergedDisabled = mergeMotionDisabled(fleetRobot, session, targetRobotId, disabledJointIds, parsed.resolvedJointIds);
  const disagreementCandidateIds = (parsed.disagreements || []).flatMap((d) => (d.candidates || []).map((c) => c.id));
  const previewDisabled = motionGate.collectDisabled(mergedDisabled, disagreementCandidateIds);
  const draftId = createFaultDraft(session, fleetRobot, parsed, targetRobotId);
  const suggestedPlan = motionDegrade.planInspectionSuite({
    disabledJointIds: previewDisabled,
    disabledPoseOverrides,
    supportMode,
    includeHead,
    includeArms,
    includeLegs
  });
  return {
    draftId,
    robotId: targetRobotId,
    fleetRobot,
    parsed,
    fleetDisabledJointIds: fleetDisabled,
    mergedDisabledJointIds: mergedDisabled,
    previewDisabledJointIds: previewDisabled,
    suggestedPlan
  };
}

module.exports = {
  sameJointSet,
  findUnclarifiedFaultDrafts,
  listPendingFaultDraftsForCurrentRobot,
  collectDraftCandidateJointIds,
  discardFaultDraftsForCurrentRobot,
  resolveMotionRobot,
  resolveActiveConfirmation,
  mergeMotionDisabled,
  createFaultDraft,
  parseMotionFaultsForSession
};
