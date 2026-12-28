'use strict';

const fleetRegistry = require('../../../skills/fleet-registry.js');
const motionGate = require('../../../skills/motion-gate.js');
const motionDegrade = require('../../../skills/motion-degrade.js');
const motion = require('../../../workflow/motion-test-workflow');
const acceptanceReport = require('../../../skills/acceptance-report.js');
const motionEvaluate = require('../../../skills/motion-evaluate.js');
const { sendJson, readJson } = require('../http/json.js');
const { DATA_ROOT } = require('../config.js');
const { getSession } = require('../sessions.js');
const { makeCodeCtx } = require('../code/plans.js');
const { dataPath, redactIps } = require('../paths.js');
const { activity, activeRunsByKey, notifyRunSlot } = require('../runtime.js');

async function handleMotion(req, res, url) {
  const { pathname } = url;
  if (pathname.startsWith('/api/motion/')) {
    const action = pathname.slice('/api/motion/'.length);
    const reply = data => { sendJson(res, 200, { ok: true, ...data }); return true; };
    const resolveMotionRobot = (session, body = {}, { strictSessionHost = false } = {}) => {
      const requestedId = body.robotId ? String(body.robotId).trim() : '';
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
    };
    const mergeDisabled = (fleetRobot, ...sources) => motionGate.collectDisabled(
      fleetRobot && Array.isArray(fleetRobot.disabledJointIds) ? fleetRobot.disabledJointIds : undefined,
      ...sources
    );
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
      if (action === 'registry') return reply(motion.list({}));
      if (action === 'case') return reply(motion.prepare({}, { testId: url.searchParams.get('id') }));
      if (action === 'executions') {
        const session = getSession(url.searchParams.get('sessionId'));
        const fleetRobot = resolveMotionRobot(session, { robotId: url.searchParams.get('robotId') });
        const persisted = fleetRobot ? acceptanceReport.readHistory(DATA_ROOT, fleetRobot.id).executions : [];
        return reply({ executions: [...session.motionExecutions.values()], persistedExecutions: persisted });
      }
    }
    if (req.method === 'POST' && action === 'plan-suite') {
      const body = await readJson(req);
      const session = body.sessionId ? getSession(body.sessionId) : null;
      const fleetRobot = resolveMotionRobot(session, body);
      const mergedDisabled = mergeDisabled(fleetRobot, body.disabledJointIds);
      const supportMode = body.supportMode || 'ground_then_suspended';
      const plan = motionDegrade.planInspectionSuite({
        disabledJointIds: mergedDisabled,
        disabledPoseOverrides: body.disabledPoseOverrides || null,
        supportMode,
        includeHead: body.includeHead !== false,
        includeArms: body.includeArms !== false,
        includeLegs: body.includeLegs !== false
      });
      const inspectionId = body.inspectionId
        ? String(body.inspectionId).trim().slice(0, 64)
        : (fleetRobot ? (acceptanceReport.readHistory(DATA_ROOT, fleetRobot.id).activeInspectionId || `insp-${Date.now().toString(36)}`) : `insp-${Date.now().toString(36)}`);
      if (fleetRobot && body.newInspection === true) {
        const freshId = `insp-${Date.now().toString(36)}`;
        acceptanceReport.setActiveInspectionId(DATA_ROOT, fleetRobot.id, freshId);
        return reply({ robotId: fleetRobot.id, inspectionId: freshId, ...plan });
      }
      if (fleetRobot) {
        acceptanceReport.setActiveInspectionId(DATA_ROOT, fleetRobot.id, inspectionId);
      }
      return reply({ robotId: fleetRobot ? fleetRobot.id : (body.robotId || null), inspectionId, ...plan });
    }
    if (req.method === 'POST' && ['prepare', 'execute', 'observe'].includes(action)) {
      const body = await readJson(req);
      const session = getSession(body.sessionId);
      const strictHost = action === 'prepare' || action === 'execute';
      const fleetRobot = resolveMotionRobot(session, body, { strictSessionHost: strictHost });
      const mergedDisabled = mergeDisabled(fleetRobot, body.disabledJointIds);
      const ctx = {
        ...makeCodeCtx(session, 'remote'),
        debug: body.debug === true,
        debugDir: dataPath('reports', 'motion-debug'),
        disabledJointIds: mergedDisabled
      };
      const plans = session.motionPlans;
      for (const [id, p] of plans) if (p.expiresAt <= Date.now()) plans.delete(id);
      if (action === 'prepare') {
        try {
          const p = motion.prepare(ctx, { ...body, disabledJointIds: mergedDisabled });
          if (plans.size >= 20) plans.delete(plans.keys().next().value);
          plans.set(p.motionPlanId, p);
          return reply(p);
        } catch (err) {
          attachDegradeHint(err, body.testId, mergedDisabled, body.supportMode || 'standing');
        }
      }
      const records = session.motionExecutions;
      if (action === 'observe') {
        const obsInput = body.observation || body;
        let rec = records.get(body.executionId);
        if (rec) {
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
        const obs = {};
        for (const key of ['physicalMotionMatchesPreview', 'directionCorrect', 'visiblePoseOffset', 'unusualNoiseOrSlip', 'inabilityToHold']) {
          if (obsInput[key] == null) continue;
          if (typeof obsInput[key] !== 'boolean') {
            throw Object.assign(new Error('INVALID_OBSERVATION'), { statusCode: 400, code: 'INVALID_OBSERVATION' });
          }
          obs[key] = obsInput[key];
        }
        obs.notes = redactIps(String(obsInput.notes || '').slice(0, 2000));
        const softwareStatus = entry.softwareStatus || (
          (!entry.stoppedSafely || (entry.errors && entry.errors.length)) ? 'aborted' :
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
      if (session.invalidMotionPlans.has(body.motionPlanId))
        throw Object.assign(Error('ROBOT_CHANGED'), { statusCode: 409, code: 'ROBOT_CHANGED' });
      if (activity.motionBusy || activeRunsByKey.size > 0)
        throw Object.assign(Error('RUN_IN_PROGRESS'), { statusCode: 409, code: 'RUN_IN_PROGRESS' });
      const targetPlan = plans.get(body.motionPlanId);
      const execDisabled = mergeDisabled(fleetRobot, targetPlan && targetPlan.disabledJointIds, body.disabledJointIds);
      ctx.disabledJointIds = execDisabled;
      activity.motionBusy = true;
      activity.activeMotion = {
        motionPlanId: body.motionPlanId || null,
        testId: targetPlan?.testCase?.testId || body.testId || null,
        mode: body.mode || targetPlan?.mode || null,
        sessionId: session.id,
        startedAt: Date.now()
      };
      try {
        let record;
        try {
          record = await motion.execute(ctx, targetPlan, { ...body, disabledJointIds: execDisabled }, () => plans.delete(body.motionPlanId));
        } catch (err) {
          attachDegradeHint(err, targetPlan?.testCase?.testId || body.testId, execDisabled, body.supportMode || 'standing');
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
        notifyRunSlot();
      }
    }
  }
}

module.exports = { handleMotion };
