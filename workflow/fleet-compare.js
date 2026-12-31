'use strict';

// Pure comparison and orchestration. All I/O is injected by the server.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const ACTION = 'restart-chin-camera';
const CAMERA = ['camera_chin', 'chin_camera_node'];
const TTL = 10 * 60 * 1000;
const abnormal = value => value === 'warn' || value === 'fail';

const SUPPORTED_MODELS = (() => {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'knowledge', 'robot-profiles.json'), 'utf8'));
    const models = (data.profiles || []).map(p => p && p.robotModel).filter(m => m && m !== 'UNKNOWN');
    if (models.length) return new Set(models);
  } catch (_) { /* fallback below */ }
  return new Set(['Roban 1.0', 'Roban 2.0']);
})();

function requireTrue(ok, message, statusCode = 409) {
  if (!ok) throw Object.assign(new Error(message), { statusCode });
}

function compare(samples) {
  const ids = new Set(samples.flatMap(s => (s.checks || []).map(c => c.id)));
  const statuses = samples.map(s => new Map((s.checks || []).map(c => [c.id, c.status])));
  const matrix = Array.from(ids, id => {
    const values = statuses.map(map => map.get(id) || 'missing');
    const affected = samples.filter((_, i) => abnormal(values[i])).map(s => s.id);
    const complete = samples.every((s, i) => s.probe?.sshOk === true &&
      (abnormal(values[i]) || values[i] === 'ok'));
    const verdict = !complete ? 'unknown' : affected.length > 1 ? 'common'
      : affected.length === 1 ? 'isolated' : 'ok';
    return { id, values, affected, verdict };
  });
  const robots = samples.map(s => ({ id: s.id, online: s.probe?.sshOk === true,
    model: s.probe?.robotModel || 'UNKNOWN' }));
  const blocked = reason => ({ robots, matrix, reason, candidate: null });
  if (samples.length < 2 || robots.some(r => !r.online))
    return blocked('存在离线或未完成检测的设备，禁止退回单机修复。');
  const uniqueModels = new Set(robots.map(r => r.model));
  if (robots.some(r => !SUPPORTED_MODELS.has(r.model)) || uniqueModels.size !== 1 || samples.some(s => s.modelMismatch))
    return blocked('仅支持已识别为同一已知机型（如 Roban 1.0 / Roban 2.0）的同型组进行相机修复。');
  if (samples.some((s, i) => s.probe.usbCam !== 'OK' || s.probe.chinLaunch !== 'OK' ||
      !(s.probe.uptimeSeconds >= 120) || statuses[i].get('ros_master') !== 'ok' ||
      CAMERA.some(k => !['ok', 'fail', 'warn'].includes(statuses[i].get(k)))))
    return blocked('相机、ROS、启动时间或设备证据不足，请先人工排查。');
  const bad = samples.filter((_, i) => CAMERA.some(k => abnormal(statuses[i].get(k))));
  if (!bad.length) return blocked('未发现可修复的下巴相机差异。');
  if (bad.length !== 1) return blocked('多台相机同时异常，请排查共因。');
  const target = bad[0];
  const p = target.probe;
  const checks = statuses[samples.indexOf(target)];
  if (p.masterId !== 0 || p.bodyhubState !== 'preReady' ||
      checks.get('bodyhub_queues') !== 'ok' ||
      ['servo_temperature', 'battery_voltage'].some(k => checks.get(k) !== 'ok'))
    return blocked('目标控制状态、队列、温度或电量不满足安全条件。');
  const plan = target.plans?.find(x => x.component === 'camera.chin');
  if (plan?.status !== 'ready' || !plan.autoRepairable || !plan.playbook?.length ||
      [...plan.playbook, ...(plan.unit?.generatedPlaybook || [])].some(step => step?.action !== ACTION))
    return blocked('未获得可执行的白名单计划，可能处于冷却期或需要人工检查。');
  const keys = plan.unit?.checks || [];
  const isolated = matrix.filter(r => r.verdict === 'isolated' && r.affected[0] === target.id);
  if (!keys.some(k => CAMERA.includes(k)) ||
      keys.some(k => !isolated.some(r => r.id === k)) ||
      (keys.includes('expected_nodes') &&
       target.checks.find(c => c.id === 'expected_nodes')?.evidence?.missing?.join(',') !== '/chin_camera'))
    return blocked('修复单元含共性故障、其他缺失节点或未知项，请人工复核。');
  return { robots, matrix, reason: '', candidate: { robotId: target.id, action: ACTION,
    differences: isolated.filter(r => keys.includes(r.id) || CAMERA.includes(r.id)).map(r => r.id).sort() } };
}

function createFleetCompare(io) {
  const tickets = new Map();
  const now = io.now || Date.now;

  function resolve(ids) {
    requireTrue(Array.isArray(ids) && ids.length >= 2 && ids.length <= 20 &&
      new Set(ids).size === ids.length && ids.every(x => typeof x === 'string' && x.trim()),
      '请指定 2 至 20 个不同的台账编号。', 400);
    const registry = io.list();
    const group = ids.map(id => registry.find(robot => robot.id === id));
    requireTrue(group.every(r => r && isIPv4(r.host)) && new Set(group.map(r => r.host)).size === ids.length,
      '设备必须已登记，并使用不同的固定 IPv4 地址。', 400);
    return group.map(({ id, host, user, port, proxy, model, disabledJointIds }) =>
      ({ id, host, user, port, proxy, model, disabledJointIds }));
  }

  async function inspect(group, password, limit) {
    const samples = [];
    let next = 0;
    async function worker() {
      while (next < group.length) {
        const i = next++;
        const robot = group[i];
        try {
          const result = await io.inspect(robot, password);
          samples[i] = { ...result, id: robot.id,
            modelMismatch: Boolean(robot.model && robot.model !== result.probe?.robotModel) };
        } catch {
          // No SSH stderr, credentials or machine addresses in public evidence.
          samples[i] = { id: robot.id, checks: [], probe: { sshOk: false } };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, group.length) }, worker));
    return samples;
  }

  async function preview({ robotIds, password }) {
    const group = resolve(robotIds);
    return io.lock(group, async limit => {
      // A newer inspection of any member supersedes the previous evidence.
      for (const [key, ticket] of tickets) {
        if (ticket.expires <= now() || ticket.group.some(r => robotIds.includes(r.id))) tickets.delete(key);
      }
      const result = compare(await inspect(group, password, limit));
      result.comparisonId = randomUUID();
      if (result.candidate) {
        if (tickets.size >= 40) tickets.delete(tickets.keys().next().value);
        const planId = randomUUID();
        const expires = now() + TTL;
        tickets.set(planId, { group, candidate: structuredClone(result.candidate), expires,
          comparisonId: result.comparisonId, evidence: cameraEvidence(result) });
        Object.assign(result, { planId, expires });
      }
      return result;
    });
  }

  async function repair({ planId, robotId, action, confirm, password }, connected = () => true) {
    const ticket = tickets.get(planId);
    requireTrue(ticket && ticket.expires > now(), '计划不存在、已使用或已过期，请重新对比。', 428);
    requireTrue(confirm === true && action === ACTION && robotId === ticket.candidate.robotId,
      '请单独确认计划中的设备和白名单动作。', 400);
    tickets.delete(planId);
    const { group } = ticket;
    function checkBinding() {
      requireTrue(ticket.expires > now() && connected() &&
        JSON.stringify(resolve(group.map(r => r.id))) === JSON.stringify(group),
        '计划过期、客户端断开或台账变化，请重新对比。');
    }
    checkBinding();
    return io.lock(group, async limit => {
      const target = group.find(r => r.id === robotId);
      const peers = await inspect(group.filter(r => r !== target), password, limit);
      checkBinding();
      requireTrue(peers.every(s => s.probe?.sshOk), '对照设备不可达，已停止。');
      const [fresh] = await inspect([target], password, 1);
      const all = [...peers, fresh];
      const current = compare(group.map(r => all.find(s => s.id === r.id)));
      requireTrue(JSON.stringify(current.candidate) === JSON.stringify(ticket.candidate) &&
        cameraEvidence(current) === ticket.evidence,
        current.reason || '对照结果发生变化，请重新对比。');
      const plan = fresh.plans.find(x => x.component === 'camera.chin');
      checkBinding();
      // One approval, one attempt. Never inherit retries or fallback from the KB.
      const single = { ...plan, playbook: [{ action: ACTION }], unit: { ...plan.unit, generatedPlaybook: [] } };
      const outcome = await io.apply(target, password, single);
      requireTrue(['success', 'failed'].includes(outcome?.status), '安全检查未通过或操作已中止。');
      const targets = [...CAMERA, 'expected_nodes'];
      let verification;
      try {
        verification = await io.verify(target, password, fresh.checks, targets);
      } catch {
        verification = { verified: false, targets: targets.map(id => ({ id, status: 'unknown' })) };
      }
      const verified = outcome.status === 'success' && verification.verified === true &&
        targets.every(id => verification.targets.some(t => t.id === id && t.status === 'ok'));
      let recorded = false;
      try {
        recorded = await io.learn(target, outcome, fresh.probe, verification);
      } catch { /* Preserve verification even if the local KB is unwritable. */ }
      return { robotId, action, status: outcome.status, verified, recorded, comparisonId: ticket.comparisonId,
        targets: verification.targets.map(({ id, status }) => ({ id, status })) };
    });
  }
  return { preview, repair };
}

function cameraEvidence(result) {
  return JSON.stringify(result.matrix.filter(row =>
    CAMERA.includes(row.id) || result.candidate?.differences.includes(row.id)));
}

module.exports = { compare, createFleetCompare };
