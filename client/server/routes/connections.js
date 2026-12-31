'use strict';

const fs = require('fs');
const sshRun = require('../../../skills/ssh-run.js');
const fleetRegistry = require('../../../skills/fleet-registry.js');
const {
  getSession, publicSession, createSession, validateRobot,
  verifyRobotConnection, verifyRobotConnectionWithDefaults, assertFleetHostIdentity,
  invalidateStaleRobotAcrossSessions, isSshAuthFailure
} = require('../sessions.js');
const { sendJson, readJson } = require('../http/json.js');
const { activity, activeRunForSession, activeRunsByKey } = require('../runtime.js');
const { CONNECT_CHECK, DATA_ROOT, MAX_SESSION_ROBOTS } = require('../config.js');
const { clearRemoteCodePlans } = require('../code/plans.js');
const {
  syncSessionRobots, assignRobotAlias, clearSessionSecrets, listSessionRobots, resolveSessionRobot
} = require('../robots.js');
const { reservedRunForHosts, withRemoteDevicesLock } = require('../locks.js');

function assertSessionConnectEditable(session, actionLabel, hostsOverride = null) {
  const hosts = Array.isArray(hostsOverride)
    ? hostsOverride
    : listSessionRobots(session).map((r) => r && r.host);
  if (reservedRunForHosts(hosts)) {
    throw Object.assign(new Error(`有机器人对比任务正在运行，不能${actionLabel}`), {
      statusCode: 409,
      code: 'RUN_IN_PROGRESS'
    });
  }
  if (activity.motionBusy || activeRunForSession(session)) {
    throw Object.assign(new Error(`有机器人任务或运动测试正在运行，不能${actionLabel}`), {
      statusCode: 409,
      code: 'RUN_IN_PROGRESS'
    });
  }
  if (session.connecting) {
    throw Object.assign(new Error('正在验证 SSH 连接，请稍候'), {
      statusCode: 409,
      code: 'CONNECT_IN_PROGRESS'
    });
  }
}

function invalidateSessionMotionPlans(session) {
  for (const id of session.motionPlans.keys()) {
    session.invalidMotionPlans.add(id);
    if (session.invalidMotionPlans.size > 100) {
      session.invalidMotionPlans.delete(session.invalidMotionPlans.values().next().value);
    }
  }
  session.motionPlans.clear();
}

async function handleConnections(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/session') {
    const session = getSession(url.searchParams.get('id'));
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sessions') {
    const body = await readJson(req);
    const session = createSession(body.title);
    sendJson(res, 201, { ok: true, session: publicSession(session) });
    return true;
  }

  // 仅用于客户端校验内存会话是否仍有效（服务端重启/空闲过期后返回 404）。
  if (req.method === 'GET' && pathname.startsWith('/api/sessions/')) {
    const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
    const session = getSession(id);
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/connect') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    // 只有严格 append === true 才是多机追加模式；makePrimary === true 时原子追加并置顶为主设备。
    const append = body.append === true;
    const makePrimary = body.makePrimary === true;
    const keyOnly = body.authPolicy === 'key_only';
    const rememberDevice = body.rememberDevice === true && !keyOnly;
    assertSessionConnectEditable(session, '切换连接地址');
    const robot = validateRobot(body);
    const requestedFleet = robot.id ? fleetRegistry.get(DATA_ROOT, robot.id) : null;
    const hostFleet = fleetRegistry.findByHost(DATA_ROOT, robot.host);
    const effectiveRobotId = robot.id || (hostFleet ? hostFleet.id : null);
    const existingSessionMatch = append
      ? session.robots.some((r) => r && (
        r.host === robot.host ||
        (effectiveRobotId && r.id === effectiveRobotId) ||
        (requestedFleet && requestedFleet.host && r.host === requestedFleet.host)
      ))
      : false;
    if (append && !existingSessionMatch && session.robots.length >= MAX_SESSION_ROBOTS) {
      robot._password = null;
      throw Object.assign(new Error('当前会话最多连接 8 台机器人'), {
        statusCode: 400,
        code: 'TOO_MANY_ROBOTS'
      });
    }
    const lockHosts = [robot.host];
    if (requestedFleet && requestedFleet.host && requestedFleet.host !== robot.host) {
      lockHosts.push(requestedFleet.host);
    }
    if (lockHosts.some((h) => activeRunsByKey.has(`host:${h}`)) || reservedRunForHosts(lockHosts)) {
      robot._password = null;
      throw Object.assign(new Error('目标机器人（含原地址）正在执行任务，请等待结束后再连接'), {
        statusCode: 409,
        code: 'RUN_IN_PROGRESS'
      });
    }
    session.connecting = true;
    let committed = false;
    let keyInstallResult = null;
    let fleetSync = null;
    try {
      if (requestedFleet && hostFleet && hostFleet.id !== requestedFleet.id) {
        throw Object.assign(
          new Error(`地址 ${robot.host} 已被台账中的 ${hostFleet.id} 占用，不能直接绑定到 ${requestedFleet.id}`),
          { statusCode: 409, code: 'DUPLICATE_HOST', extra: { conflictRobotId: hostFleet.id, host: robot.host } }
        );
      }
      const targetFleet = requestedFleet || hostFleet;
      const syncId = requestedFleet ? requestedFleet.id : (hostFleet ? hostFleet.id : null);
      if (keyOnly) {
        if (!CONNECT_CHECK) {
          throw Object.assign(new Error('离线模式下不执行自动重连'), {
            statusCode: 409,
            code: 'KEY_ONLY_REQUIRES_LIVE_CHECK'
          });
        }
        if (!targetFleet || !targetFleet.lastVerifiedAt) {
          throw Object.assign(new Error('仅已验证过的本机设备支持免密自动重连'), {
            statusCode: 409,
            code: 'DEVICE_NOT_VERIFIED'
          });
        }
        if (targetFleet.host !== robot.host) {
          throw Object.assign(new Error('自动重连地址与本机已验证设备记录不一致'), {
            statusCode: 409,
            code: 'DEVICE_IDENTITY_MISMATCH'
          });
        }
        robot._password = null;
        robot._keyOnly = true;
      }
      const executeConnectAndSync = async (ownLockIds = null) => {
        const tempPinnedFiles = [];
        try {
          if (CONNECT_CHECK) {
            const resetHostKey = !keyOnly && body.resetHostKey === true;
            const expectedFingerprint = body.expectedFingerprint ? String(body.expectedFingerprint).trim() : null;
            // 前置核实台账主机指纹：未确认刷新时，无法获取指纹或指纹不符均在任何密码尝试与公钥写入前拦截。
            const identityCheck = assertFleetHostIdentity(robot, targetFleet, { resetHostKey });
            if (identityCheck && identityCheck.pinnedFile) tempPinnedFiles.push(identityCheck.pinnedFile);
            let pinnedFingerprint = (identityCheck && identityCheck.verifiedFingerprint) || null;
            if (resetHostKey) {
              const cleared = sshRun.verifyAndClearKnownHost(robot.host, robot.port, {
                expectedFingerprint,
                requireFingerprint: true,
                proxy: robot.proxy || null
              });
              pinnedFingerprint = cleared.pinnedFingerprint || expectedFingerprint;
              robot._strictHostKey = true;
              robot._pinnedFingerprint = pinnedFingerprint;
              if (cleared.pinnedFile) {
                tempPinnedFiles.push(cleared.pinnedFile);
                robot._knownHostsFile = cleared.pinnedFile.file;
              }
            }
            let checked = null;
            if (keyOnly) {
              checked = await verifyRobotConnection({ ...robot, _password: null, _forcePassword: false, _keyOnly: true });
              robot._password = null;
            } else if (body.installKey === true) {
              try {
                checked = await verifyRobotConnection({ ...robot, _password: null, _forcePassword: false, _keyOnly: true });
                robot._password = null;
                keyInstallResult = { ok: true, alreadyInstalled: true, hostname: checked.hostname };
              } catch (keyErr) {
                if (!isSshAuthFailure(keyErr)) throw keyErr;
                const probeTarget = { ...robot };
                const pwdChecked = await verifyRobotConnectionWithDefaults(probeTarget);
                const bootstrapPwd = probeTarget._password;
                probeTarget._password = null;
                const bootCtx = {
                  fs,
                  log: () => {},
                  remote: {
                    host: robot.host,
                    user: robot.user,
                    port: robot.port,
                    proxy: robot.proxy,
                    strictHostKey: robot._strictHostKey === true,
                    ...(robot._knownHostsFile ? { knownHostsFile: robot._knownHostsFile } : {})
                  }
                };
                try {
                  keyInstallResult = await sshRun.bootstrapKey(bootCtx, {
                    password: bootstrapPwd,
                    resetHostKey: false
                  });
                  robot._password = null;
                  checked = await verifyRobotConnection({ ...robot, _password: null, _forcePassword: false, _keyOnly: true });
                } catch (bootErr) {
                  const isHostKeyErr = ['SSH_HOST_KEY_CHANGED', 'SSH_HOST_KEY_MISMATCH', 'SSH_HOST_KEY_UNVERIFIED', 'EXPECTED_FINGERPRINT_REQUIRED'].includes(bootErr && bootErr.code)
                    || sshRun.isHostKeyChangedError(bootErr && bootErr.message);
                  const canDegrade = !isHostKeyErr && (
                    (bootErr && bootErr.degradable === true)
                    || isSshAuthFailure(bootErr)
                  );
                  if (!canDegrade) {
                    throw bootErr;
                  }
                  robot._password = bootstrapPwd || null;
                  checked = { ...pwdChecked, authMode: robot._password ? 'password_memory' : 'key' };
                  keyInstallResult = {
                    ok: false,
                    degraded: true,
                    error: (bootErr && bootErr.message) ? bootErr.message : '公钥写入或免密复核失败'
                  };
                }
              }
            } else {
              checked = await verifyRobotConnectionWithDefaults(robot);
            }
            const verifiedFp = checked.hostKeyFingerprint || pinnedFingerprint || null;
            if (targetFleet && targetFleet.hostKeyFingerprint && !resetHostKey) {
              if (!verifiedFp) {
                throw Object.assign(
                  new Error(`连接后无法确认主机指纹，台账 ${targetFleet.id} 已记录指纹，已拒绝登记`),
                  {
                    statusCode: 409,
                    code: 'SSH_HOST_KEY_UNVERIFIED',
                    extra: {
                      robotId: targetFleet.id,
                      host: robot.host,
                      port: robot.port,
                      oldFingerprints: [{ fingerprint: targetFleet.hostKeyFingerprint, keyType: 'recorded' }],
                      newFingerprints: []
                    }
                  }
                );
              }
              if (targetFleet.hostKeyFingerprint !== verifiedFp) {
                throw Object.assign(
                  new Error(`目标主机密钥指纹与台账 ${targetFleet.id} 记录不一致，请核对指纹后确认刷新`),
                  {
                    statusCode: 409,
                    code: 'SSH_HOST_KEY_CHANGED',
                    extra: {
                      robotId: targetFleet.id,
                      host: robot.host,
                      port: robot.port,
                      oldFingerprints: [{ fingerprint: targetFleet.hostKeyFingerprint, keyType: 'recorded' }],
                      newFingerprints: [{ fingerprint: verifiedFp, keyType: 'verified' }]
                    }
                  }
                );
              }
            }
            robot.sshOk = true;
            robot.sshCheckedAt = checked.checkedAt;
            robot.sshLatencyMs = checked.sshLatencyMs;
            robot.hostname = checked.hostname || null;
            robot.hostKeyFingerprint = verifiedFp;
          } else {
            // 仅供集成测试/离线演示：地址登记但未验证，界面会显示“SSH 待验证”。
            robot.sshOk = null;
            robot.sshCheckedAt = null;
            robot.sshLatencyMs = null;
            robot.hostname = null;
            robot.hostKeyFingerprint = null;
          }
          const activeSessionRun = activeRunForSession(session);
          const otherSessionRun = activeSessionRun && !(ownLockIds && ownLockIds.has(activeSessionRun.id));
          if (activity.motionBusy || reservedRunForHosts((session.robots || []).map((r) => r && r.host)) ||
              otherSessionRun) {
            throw Object.assign(new Error('连接验证期间有机器人任务启动，请稍后重试'), {
              statusCode: 409,
              code: 'RUN_IN_PROGRESS'
            });
          }
          if (!robot.id && hostFleet) {
            robot.id = hostFleet.id;
          }
          if (CONNECT_CHECK && syncId) {
            fleetSync = fleetRegistry.recordVerification(DATA_ROOT, syncId, {
              host: robot.host,
              user: robot.user,
              port: robot.port,
              proxy: robot.proxy,
              hostname: robot.hostname,
              hostKeyFingerprint: robot.hostKeyFingerprint,
              verifiedAt: robot.sshCheckedAt
            });
          } else if (CONNECT_CHECK && rememberDevice) {
            fleetSync = fleetRegistry.rememberConnected(DATA_ROOT, {
              id: robot.id || null,
              host: robot.host,
              user: robot.user,
              port: robot.port,
              proxy: robot.proxy,
              hostname: robot.hostname,
              hostKeyFingerprint: robot.hostKeyFingerprint,
              verifiedAt: robot.sshCheckedAt
            }, { createOnly: true });
            if (fleetSync && fleetSync.robot && fleetSync.robot.id) {
              robot.id = fleetSync.robot.id;
            }
          }
        } finally {
          delete robot._knownHostsFile;
          delete robot._strictHostKey;
          delete robot._pinnedFingerprint;
          delete robot._keyOnly;
          for (const pf of tempPinnedFiles) pf.cleanup();
        }
      };
      if (CONNECT_CHECK) {
        await withRemoteDevicesLock(lockHosts, '验证连接与同步设备身份', executeConnectAndSync);
      } else {
        await executeConnectAndSync();
      }
      const previousHost = (fleetSync && fleetSync.hostChanged && fleetSync.previousHost)
        ? fleetSync.previousHost
        : (requestedFleet && requestedFleet.host && requestedFleet.host !== robot.host ? requestedFleet.host : null);
      const clearedHosts = new Set([robot.host]);
      if (previousHost) clearedHosts.add(previousHost);
      const prevPrimaryHost = session.robot ? session.robot.host : null;
      if (append) {
        const matchedIndices = [];
        for (let i = 0; i < session.robots.length; i += 1) {
          const r = session.robots[i];
          if (r && (r.host === robot.host || (robot.id && r.id === robot.id) || (previousHost && r.host === previousHost))) {
            matchedIndices.push(i);
          }
        }
        if (matchedIndices.length > 0) {
          const primaryIdx = matchedIndices[0];
          const primaryOld = session.robots[primaryIdx];
          robot.alias = primaryOld.alias || 'robot-1';
          robot.id = robot.id || primaryOld.id || null;
          for (const idx of matchedIndices) {
            const old = session.robots[idx];
            if (old && old.host) clearedHosts.add(old.host);
            if (old) old._password = null;
          }
          const matchedSet = new Set(matchedIndices);
          const nextRobots = [];
          if (makePrimary) {
            nextRobots.push(robot);
            for (let i = 0; i < session.robots.length; i += 1) {
              if (!matchedSet.has(i)) nextRobots.push(session.robots[i]);
            }
          } else {
            for (let i = 0; i < session.robots.length; i += 1) {
              if (i === primaryIdx) nextRobots.push(robot);
              else if (!matchedSet.has(i)) nextRobots.push(session.robots[i]);
            }
          }
          session.robots = nextRobots;
          for (const h of clearedHosts) {
            session.lastPlans.delete(h);
            clearRemoteCodePlans(session, h);
          }
        } else {
          robot.alias = assignRobotAlias(session, robot);
          if (makePrimary) session.robots.unshift(robot);
          else session.robots.push(robot);
        }
      } else {
        for (const old of session.robots) {
          if (old) old._password = null;
        }
        if (session.robot && !session.robots.includes(session.robot)) session.robot._password = null;
        robot.alias = 'robot-1';
        session.robots = [robot];
        session.lastPlans.clear();
        clearRemoteCodePlans(session);
      }
      session.connectSeq = (session.connectSeq || 0) + 1;
      robot.connectSeq = session.connectSeq;
      committed = true;
      syncSessionRobots(session);
      if (fleetSync && fleetSync.hostChanged && fleetSync.previousHost) {
        invalidateStaleRobotAcrossSessions(session.id, fleetSync.robot.id, fleetSync.previousHost, clearRemoteCodePlans);
      }
      // 任何连接变更都保守作废进行中的运动计划（旧行为）。
      invalidateSessionMotionPlans(session);
      if (!append) {
        session.faultDrafts.clear();
        session.activeFaultConfirmation = null;
      } else {
        // 追加/替换/换址某台机器人时，清理新旧地址与该编号对应的故障草稿与活动确认。
        for (const [draftId, draft] of session.faultDrafts) {
          if (draft && (clearedHosts.has(draft.host) || (robot.id && draft.robotId === robot.id))) {
            session.faultDrafts.delete(draftId);
          }
        }
        const conf = session.activeFaultConfirmation;
        const nextPrimaryHost = session.robot ? session.robot.host : null;
        if (conf && (clearedHosts.has(conf.host) || (robot.id && conf.robotId === robot.id) || nextPrimaryHost !== prevPrimaryHost)) {
          session.activeFaultConfirmation = null;
        }
      }
      sendJson(res, 200, {
        ok: true,
        session: publicSession(session),
        keyInstallResult,
        fleetSync: fleetSync ? {
          robotId: fleetSync.robot.id,
          hostChanged: fleetSync.hostChanged,
          previousHost: fleetSync.previousHost,
          created: Boolean(fleetSync.created)
        } : null,
        ...(fleetSync ? { fleet: fleetRegistry.list(DATA_ROOT) } : {})
      });
    } finally {
      if (!committed) robot._password = null;
      session.connecting = false;
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/connect/primary') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    const selector = [body.robot, body.robotId, body.host, body.alias]
      .find((v) => typeof v === 'string' && v.trim());
    if (!selector) {
      throw Object.assign(new Error('请指定要设为主设备的已连接机器人'), {
        statusCode: 400,
        code: 'ROBOT_SELECTOR_REQUIRED'
      });
    }
    const target = resolveSessionRobot(session, selector.trim());
    const idx = session.robots.indexOf(target);
    if (idx <= 0) {
      sendJson(res, 200, { ok: true, changed: false, session: publicSession(session) });
      return true;
    }
    assertSessionConnectEditable(session, '切换主设备');
    session.robots.splice(idx, 1);
    session.robots.unshift(target);
    session.connectSeq = (session.connectSeq || 0) + 1;
    syncSessionRobots(session);
    invalidateSessionMotionPlans(session);
    session.activeFaultConfirmation = null;
    sendJson(res, 200, { ok: true, changed: true, session: publicSession(session) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/disconnect') {
    const body = await readJson(req);
    const session = getSession(body.sessionId);
    if (!Array.isArray(session.robots)) session.robots = [];
    if (!(session.lastPlans instanceof Map)) session.lastPlans = new Map();
    syncSessionRobots(session);
    const selector = (typeof body.host === 'string' && body.host.trim())
      || (typeof body.alias === 'string' && body.alias.trim())
      || '';
    const reservedHosts = selector
      ? session.robots.filter((r) => r && (r.host === String(selector).trim() || r.alias === String(selector).trim())).map((r) => r.host)
      : session.robots.map((r) => r && r.host);
    assertSessionConnectEditable(session, '断开连接', reservedHosts);
    session.connectSeq = (session.connectSeq || 0) + 1;
    if (selector) {
      const key = String(selector).trim();
      const idx = session.robots.findIndex((r) => r && (r.host === key || r.alias === key));
      if (idx < 0) {
        throw Object.assign(new Error('未找到要断开的机器人：' + key), {
          statusCode: 404,
          code: 'ROBOT_NOT_FOUND'
        });
      }
      const removed = session.robots[idx];
      removed._password = null;
      session.robots.splice(idx, 1);
      session.lastPlans.delete(removed.host);
      clearRemoteCodePlans(session, removed.host);
      syncSessionRobots(session);
    } else {
      clearSessionSecrets(session);
      session.robots = [];
      session.lastPlans.clear();
      session.lastPlan = null;
      clearRemoteCodePlans(session);
      syncSessionRobots(session);
    }
    invalidateSessionMotionPlans(session);
    if (selector) {
      const remainingHosts = new Set(session.robots.map((r) => r && r.host).filter(Boolean));
      for (const [draftId, draft] of session.faultDrafts) {
        if (!draft || !draft.host || !remainingHosts.has(draft.host)) session.faultDrafts.delete(draftId);
      }
      const conf = session.activeFaultConfirmation;
      const curPrimaryHost = session.robot ? session.robot.host : null;
      if (conf && (!remainingHosts.has(conf.host) || conf.host !== curPrimaryHost)) {
        session.activeFaultConfirmation = null;
      }
    } else {
      session.faultDrafts.clear();
      session.activeFaultConfirmation = null;
    }
    sendJson(res, 200, { ok: true, session: publicSession(session) });
    return true;
  }
}

module.exports = { handleConnections };
