'use strict';

const telemetry = require('../knowledge-telemetry.js');
const { readJsonSafe, ROBOT_PROFILES_PATH, EXPERIMENT_PROFILES_PATH, TOPICS_SERVICES_PATH } = require('./sources.js');
const { tokenizeQuery } = require('./tokens.js');
const { newRequestId } = require('./events.js');

/* ----------------------------- K1 & K2 --------------------------------- */

function loadRobotProfilesData() {
  return readJsonSafe(ROBOT_PROFILES_PATH, { profiles: [], interfaces: [], stateMachine: { enums: {} }, jointGroups: {} });
}

function listRobotProfiles() {
  const data = loadRobotProfilesData();
  return (data.profiles || []).map((p) => ({
    profileId: p.profileId,
    robotModel: p.robotModel,
    reviewStatus: p.reviewStatus,
    os: p.softwareBaseline && p.softwareBaseline.os,
    rosDistro: p.softwareBaseline && p.softwareBaseline.rosDistro,
    preferredPython: p.softwareBaseline && p.softwareBaseline.preferredPython
  }));
}

function resolveRobotProfile({ robotModel = '', osRelease = '', rosDistro = '', caller = 'resolve_k1', recordTelemetry = false, kbDir, usageFile } = {}) {
  const data = loadRobotProfilesData();
  const profiles = data.profiles || [];
  const modelLow = String(robotModel || '').toLowerCase();
  const osLow = String(osRelease || '').toLowerCase();
  const rosLow = String(rosDistro || '').toLowerCase();

  const matchedCandidates = [];
  for (const p of profiles) {
    if (p.profileId === 'roban_unknown') continue;
    const rules = p.matchRules || {};
    const hitModel = (rules.robotModelIncludes || []).some((k) => modelLow && modelLow.includes(k.toLowerCase()));
    const hitOs = (rules.osReleaseIncludes || []).some((k) => osLow && osLow.includes(k.toLowerCase()));
    const hitRos = (rules.rosDistros || []).some((k) => rosLow && rosLow === k.toLowerCase());
    if (hitModel || hitOs || hitRos) {
      matchedCandidates.push(p);
    }
  }
  const conflict = matchedCandidates.length > 1;
  let matched = null;
  if (matchedCandidates.length === 1) {
    matched = matchedCandidates[0];
  } else {
    matched = profiles.find((p) => p.profileId === 'roban_unknown') || profiles[0] || null;
  }

  if (recordTelemetry && matched) {
    telemetry.recordUsage(
      {
        layer: 'K1',
        sourceKind: 'robot_profile',
        targetId: matched.profileId,
        targetTitle: conflict
          ? `设备档案冲突：${matchedCandidates.map((p) => p.robotModel).join(' vs ')}`
          : `设备档案：${matched.robotModel}`,
        domain: 'boot_system',
        caller,
        query: [robotModel, osRelease, rosDistro].filter(Boolean).join(' ') || 'default',
        hit: matched.profileId !== 'roban_unknown',
        score: matched.profileId !== 'roban_unknown' ? 1 : 0.3
      },
      { kbDir, usageFile }
    );
  }

  return {
    layer: 'K1',
    profile: matched,
    conflict,
    matchedProfiles: matchedCandidates.map((p) => p.profileId),
    stateMachine: data.stateMachine || null,
    interfaces: data.interfaces || [],
    jointGroups: data.jointGroups || {}
  };
}

function loadExperimentProfilesData() {
  return readJsonSafe(EXPERIMENT_PROFILES_PATH, { experiments: [] });
}

function listExperimentProfiles() {
  const data = loadExperimentProfilesData();
  return (data.experiments || []).map((e) => ({
    id: e.id,
    name: e.name,
    courseWeeks: e.courseWeeks || [],
    domain: e.domain || 'general',
    mode: e.mode || 'hardware',
    summary: e.summary || '',
    requiredChecks: e.requiredChecks || [],
    relatedPackages: e.relatedPackages || []
  }));
}

function getExperimentProfile(id, opts = {}) {
  const data = loadExperimentProfilesData();
  const target = String(id || '').trim().toLowerCase();
  const found = (data.experiments || []).find((e) => e.id.toLowerCase() === target) || null;
  if (found && opts.recordTelemetry) {
    telemetry.recordUsage(
      {
        layer: 'K2',
        sourceKind: 'experiment_profile',
        targetId: found.id,
        targetTitle: found.name,
        domain: found.domain || 'code_experiment',
        caller: opts.caller || 'get_experiment_profile',
        query: id,
        hit: true,
        score: 1
      },
      { kbDir: opts.kbDir, usageFile: opts.usageFile }
    );
  }
  return found;
}

function searchK1(query, opts = {}) {
  const tokens = tokenizeQuery(query);
  if (!tokens.normalized) return [];
  const data = loadRobotProfilesData();
  const topicsData = readJsonSafe(TOPICS_SERVICES_PATH, { nodes: [] }) || { nodes: [] };
  const results = [];

  // 1) BodyHub 与控制接口副作用表
  for (const iface of data.interfaces || []) {
    const hay = `${iface.name} ${iface.kind} ${iface.type} ${iface.sideEffectClass} ${iface.riskLevel} ${iface.dataSource} ${iface.note}`.toLowerCase();
    let score = hay.includes(tokens.normalized) ? 10 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 4; matched.push(t); }
    }
    for (const t of tokens.secondary) {
      if (hay.includes(t)) { score += 1; matched.push(t); }
    }
    if (score > 0 && (tokens.primary.length === 0 || matched.length > 0)) {
      results.push({
        layer: 'K1',
        sourceKind: 'robot_interface',
        id: iface.name,
        title: `${iface.name}（${iface.sideEffectClass} / ${iface.riskLevel}）`,
        snippet: `${iface.note}（数据源：${iface.dataSource}，类型：${iface.type}）`,
        domain: telemetry.inferDomain({ targetId: iface.name, query: iface.note }),
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  // 2) BodyHub 状态机枚举
  const enums = (data.stateMachine && data.stateMachine.enums) || {};
  for (const [code, info] of Object.entries(enums)) {
    const hay = `${code} ${info.name} ${info.meaning} bodyhub 状态机 status`.toLowerCase();
    let score = hay.includes(tokens.normalized) ? 8 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 3.5; matched.push(t); }
    }
    if (score >= 3.5) {
      results.push({
        layer: 'K1',
        sourceKind: 'state_machine',
        id: `bodyhub-state-${code}`,
        title: `BodyHub 状态 ${code} = ${info.name}`,
        snippet: info.meaning,
        domain: 'bodyhub_ros',
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  // 3) 机型档案
  for (const p of data.profiles || []) {
    if (p.profileId === 'roban_unknown') continue;
    const hay = JSON.stringify(p).toLowerCase();
    let score = 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 3; matched.push(t); }
    }
    if (score >= 3) {
      const sb = p.softwareBaseline || {};
      results.push({
        layer: 'K1',
        sourceKind: 'robot_profile',
        id: p.profileId,
        title: `设备档案：${p.robotModel}（${sb.os || ''} / ROS ${sb.rosDistro || ''}）`,
        snippet: `${sb.pythonNote || ''} 22 舵机，代码更新阈值 ${sb.codeCutoverDate || '2023-11-29'}。`,
        domain: telemetry.inferDomain({ query: tokens.raw }),
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  // 4) 官方 ROS topic/service 节点表
  for (const node of topicsData.nodes || []) {
    const hay = JSON.stringify(node).toLowerCase();
    let score = hay.includes(tokens.normalized) ? 9 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      if (hay.includes(t)) { score += 3; matched.push(t); }
    }
    if (score >= 3) {
      const pubs = (node.publications || []).map((x) => x.topic).join(', ');
      const srvs = (node.services || []).map((x) => x.name).join(', ');
      results.push({
        layer: 'K1',
        sourceKind: 'topics_services',
        id: `ros-node:${node.node}`,
        title: `官方节点 ${node.node}`,
        snippet: [pubs ? `发布: ${pubs}` : '', srvs ? `服务: ${srvs}` : '', node.selfcheckHint || ''].filter(Boolean).join('；'),
        domain: telemetry.inferDomain({ component: node.kbComponent, query: hay }),
        score: Number(score.toFixed(3)),
        matchedTerms: [...new Set(matched)].slice(0, 6)
      });
    }
  }

  results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = results.slice(0, Math.max(1, Math.min(10, Number(opts.limit) || 4)));

  if (opts.recordTelemetry !== false) {
    const requestId = opts.requestId || newRequestId('k1');
    if (top.length) {
      telemetry.recordBatch(
        top.map((r) => ({
          requestId,
          layer: 'K1',
          sourceKind: r.sourceKind,
          targetId: r.id,
          targetTitle: r.title,
          domain: r.domain,
          caller: opts.caller || 'search_k1',
          query: tokens.raw,
          hit: true,
          score: r.score
        })),
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    } else {
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K1',
          sourceKind: 'robot_profile',
          targetId: 'k1:miss',
          targetTitle: '设备档案检索未命中',
          domain: telemetry.inferDomain({ domain: opts.domain, query: tokens.raw }),
          caller: opts.caller || 'search_k1',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    }
  }
  return top;
}

function searchK2(query, opts = {}) {
  const tokens = tokenizeQuery(query);
  if (!tokens.normalized) return [];
  const data = loadExperimentProfilesData();
  const scored = [];

  for (const exp of data.experiments || []) {
    const titleLow = `${exp.id} ${exp.name}`.toLowerCase();
    const kwLow = [
      ...(exp.keywords || []),
      ...(exp.relatedPackages || []),
      ...(exp.keyTopics || []),
      ...(exp.keyServices || [])
    ].join(' ').toLowerCase();
    const bodyLow = `${exp.summary || ''} ${(exp.commonPitfalls || []).join(' ')} ${(exp.courseWeeks || []).join(' ')}`.toLowerCase();

    let score = (titleLow.includes(tokens.normalized) || kwLow.includes(tokens.normalized)) ? 9 : 0;
    const matched = [];
    for (const t of tokens.primary) {
      let hit = false;
      if (titleLow.includes(t)) { score += 4.5; hit = true; }
      if (kwLow.includes(t)) { score += 3.5; hit = true; }
      if (bodyLow.includes(t)) { score += 1.8; hit = true; }
      if (hit) matched.push(t);
    }
    for (const t of tokens.secondary) {
      if (titleLow.includes(t) || kwLow.includes(t)) { score += 1.1; matched.push(t); }
      else if (bodyLow.includes(t)) { score += 0.6; matched.push(t); }
    }

    if (tokens.primary.length > 0 && matched.length === 0) continue;
    if (score <= 0) continue;

    scored.push({
      layer: 'K2',
      sourceKind: 'experiment_profile',
      id: exp.id,
      title: exp.name,
      courseWeeks: exp.courseWeeks || [],
      domain: exp.domain || 'code_experiment',
      mode: exp.mode || 'hardware',
      requiredChecks: exp.requiredChecks || [],
      keyTopics: exp.keyTopics || [],
      keyServices: exp.keyServices || [],
      relatedPackages: exp.relatedPackages || [],
      commonPitfalls: exp.commonPitfalls || [],
      workflows: exp.workflows || [],
      snippet: exp.summary || '',
      score: Number(score.toFixed(3)),
      matchedTerms: [...new Set(matched)].slice(0, 6)
    });
  }

  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = scored.slice(0, Math.max(1, Math.min(8, Number(opts.limit) || 3)));

  if (opts.recordTelemetry !== false) {
    const requestId = opts.requestId || newRequestId('k2');
    if (top.length) {
      telemetry.recordBatch(
        top.map((r) => ({
          requestId,
          layer: 'K2',
          sourceKind: 'experiment_profile',
          targetId: r.id,
          targetTitle: r.title,
          domain: r.domain,
          caller: opts.caller || 'search_k2',
          query: tokens.raw,
          hit: true,
          score: r.score
        })),
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    } else {
      telemetry.recordUsage(
        {
          requestId,
          layer: 'K2',
          sourceKind: 'experiment_profile',
          targetId: 'k2:miss',
          targetTitle: '课程实验档案检索未命中',
          domain: telemetry.inferDomain({ domain: opts.domain, query: tokens.raw }),
          caller: opts.caller || 'search_k2',
          query: tokens.raw,
          hit: false,
          isPlaceholder: true,
          score: 0
        },
        { kbDir: opts.kbDir, usageFile: opts.usageFile }
      );
    }
  }
  return top;
}

module.exports = {
  searchK1, searchK2, resolveRobotProfile, getExperimentProfile, listRobotProfiles,
  loadRobotProfilesData, listExperimentProfiles
};
