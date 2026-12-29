'use strict';

const fs = require('fs');
const telemetry = require('../knowledge-telemetry.js');
const { TOPICS_KNOWLEDGE_PATH } = require('./paths.js');

const EXTRA_KNOWN_ROS = {
  topics: [
    { name: '/camera/color/image_raw', type: 'sensor_msgs/Image', purpose: 'RealSense 头部彩色图像', motion: false },
    { name: '/camera/depth/image_rect_raw', type: 'sensor_msgs/Image', purpose: 'RealSense 头部深度图像', motion: false },
    { name: '/camera/color/camera_info', type: 'sensor_msgs/CameraInfo', purpose: 'RealSense 相机内参', motion: false },
    { name: '/imu/Torso', type: 'sensor_msgs/Imu', purpose: '躯干 IMU 姿态数据', motion: false },
    { name: '/leftFootPR/measure', type: 'std_msgs/Float64MultiArray', purpose: '左脚脚底压感测量', motion: false },
    { name: '/leftFootPR/reference', type: 'std_msgs/Float64MultiArray', purpose: '左脚脚底压感参考', motion: false },
    { name: '/rightFootPR/measure', type: 'std_msgs/Float64MultiArray', purpose: '右脚脚底压感测量', motion: false },
    { name: '/rightFootPR/reference', type: 'std_msgs/Float64MultiArray', purpose: '右脚脚底压感参考', motion: false },
    { name: '/MediumSize/BodyHub/ServoPositions', type: 'bodyhub/ServoPositionAngle', purpose: 'BodyHub 舵机位置话题', motion: false },
    { name: '/MediumSize/BodyHub/Status', type: 'std_msgs/UInt16', purpose: 'BodyHub 状态机状态', motion: false },
    { name: '/rosout', type: 'rosgraph_msgs/Log', purpose: 'ROS 日志话题', motion: false }
  ],
  services: [
    { name: '/MediumSize/BodyHub/GetStatus', type: 'bodyhub/SrvString', purpose: '查询 BodyHub 状态', motion: false },
    { name: '/MediumSize/BodyHub/GetMasterID', type: 'bodyhub/SrvTLSstring', purpose: '查询当前控制权 masterID', motion: false },
    { name: '/MediumSize/BodyHub/GetJointAngle', type: 'bodyhub/SrvServoAllRead', purpose: '读取关节软件缓存角', motion: false },
    { name: '/MediumSize/BodyHub/ScanServo', type: 'bodyhub/SrvServoScan', purpose: '扫描在线舵机', motion: false },
    { name: '/MediumSize/BodyHub/StateJump', type: 'bodyhub/SrvState', purpose: 'BodyHub 状态切换（非只读）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/GetServoPositionAll', type: 'bodyhub/SrvServoAllRead', purpose: '读取舵机位置（可能触发状态变化）', motion: false },
    { name: '/MediumSize/BodyHub/DirectMethod/GetServoLockStateAll', type: 'bodyhub/SrvServoAllRead', purpose: '读取舵机力矩使能状态', motion: false },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoLockState', type: 'bodyhub/SrvServoWrite', purpose: '设置单个舵机力矩（禁止自动调用）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoLockStateAll', type: 'bodyhub/SrvServoAllWrite', purpose: '设置全部舵机力矩（禁止自动调用）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoTarPosition', type: 'bodyhub/SrvServoWrite', purpose: '设置单个舵机目标位置（运动）', motion: true },
    { name: '/MediumSize/BodyHub/DirectMethod/SetServoTarPositionAll', type: 'bodyhub/SrvServoAllWrite', purpose: '设置全部舵机目标位置（运动）', motion: true }
  ]
};

/* --------------------- ROS Knowledge & Typo Checks --------------------- */

let cachedRosCatalog = null;

function loadRosCatalog() {
  if (cachedRosCatalog) return cachedRosCatalog;
  const topics = new Map();
  const services = new Map();

  for (const item of EXTRA_KNOWN_ROS.topics) topics.set(item.name, item);
  for (const item of EXTRA_KNOWN_ROS.services) services.set(item.name, item);

  try {
    const raw = JSON.parse(fs.readFileSync(TOPICS_KNOWLEDGE_PATH, 'utf8'));
    for (const node of raw.nodes || []) {
      for (const pub of node.publications || []) {
        if (pub && pub.topic) {
          topics.set(pub.topic, {
            name: pub.topic,
            type: pub.type || '',
            purpose: pub.purpose || '',
            motion: Boolean(pub.motion),
            node: node.node,
            source: raw.source
          });
        }
      }
      for (const sub of node.subscriptions || []) {
        if (sub && sub.topic) {
          topics.set(sub.topic, {
            name: sub.topic,
            type: sub.type || '',
            purpose: sub.purpose || '',
            motion: Boolean(sub.motion),
            node: node.node,
            source: raw.source
          });
        }
      }
      for (const srv of node.services || []) {
        if (srv && srv.name) {
          services.set(srv.name, {
            name: srv.name,
            type: srv.type || '',
            purpose: srv.purpose || '',
            motion: Boolean(srv.motion),
            node: node.node,
            source: raw.source
          });
        }
      }
    }
  } catch (_) {
    // 知识库文件不存在时退回到基础内置清单，不阻塞代码检查
  }

  cachedRosCatalog = { topics, services };
  return cachedRosCatalog;
}

function levenshtein(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function findClosestRosName(candidate, allNames) {
  const lower = candidate.toLowerCase();
  let best = null;
  for (const known of allNames) {
    if (known === candidate) return { exact: true, name: known, distance: 0 };
    if (known.toLowerCase() === lower) {
      return { exact: false, name: known, distance: 1, reason: 'case_mismatch' };
    }
    const dist = levenshtein(lower, known.toLowerCase());
    const maxAllowed = Math.max(2, Math.min(5, Math.floor(known.length * 0.28)));
    if (dist <= maxAllowed && (!best || dist < best.distance)) {
      best = { exact: false, name: known, distance: dist, reason: 'near_match' };
    }
  }
  return best;
}

function analyzeRosReferences(source, opts = {}) {
  const catalog = loadRosCatalog();
  const allEntries = new Map([...catalog.topics.entries(), ...catalog.services.entries()]);
  const allNames = [...allEntries.keys()];
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');

  // 匹配 Python 中常见的 ROS Publisher/Subscriber/ServiceProxy/wait_for_service 或引号内 Roban 路径字面量
  const callRe = /rospy\.(Publisher|Subscriber|ServiceProxy|wait_for_service|wait_for_message|Service)\s*\(\s*(['"])(\/[A-Za-z0-9_\/-]+)\2/g;
  const knownPrefixRe = /(['"])(\/(?:MediumSize\/BodyHub|chin_camera|chin_cam|camera|imu|leftFootPR|rightFootPR|micarrays|ros_face_node|ros_gesture_node|ros_color_node|ros_msg_node|gaitCommand|VirtualPanel|color_recognition|chinCamera_color_recognition)[A-Za-z0-9_\/-]*)\1/g;

  const seen = new Set();
  const refs = [];

  lines.forEach((lineText, idx) => {
    const trimmed = lineText.trim();
    if (trimmed.startsWith('#')) return;
    const codePart = lineText.replace(/#.*$/, '');

    const collect = (name, via) => {
      const key = `${idx + 1}:${name}`;
      if (seen.has(key)) return;
      seen.add(key);
      const exact = allEntries.get(name);
      if (exact) {
        refs.push({
          line: idx + 1,
          name,
          via,
          status: 'known',
          motion: Boolean(exact.motion),
          type: exact.type || null,
          purpose: exact.purpose || null,
          suggestion: null
        });
        return;
      }
      const closest = findClosestRosName(name, allNames);
      if (closest && !closest.exact) {
        refs.push({
          line: idx + 1,
          name,
          via,
          status: 'suspected_typo',
          motion: Boolean(allEntries.get(closest.name)?.motion),
          type: allEntries.get(closest.name)?.type || null,
          purpose: allEntries.get(closest.name)?.purpose || null,
          suggestion: closest.name,
          distance: closest.distance
        });
      } else {
        refs.push({
          line: idx + 1,
          name,
          via,
          status: 'unknown',
          motion: false,
          type: null,
          purpose: null,
          suggestion: null
        });
      }
    };

    let m;
    callRe.lastIndex = 0;
    while ((m = callRe.exec(codePart))) collect(m[3], `rospy.${m[1]}`);
    knownPrefixRe.lastIndex = 0;
    while ((m = knownPrefixRe.exec(codePart))) collect(m[2], 'string_literal');
  });

  if (opts && opts.recordTelemetry !== false && opts.caller && refs.length > 0) {
    const matched = refs.filter((r) => r.status === 'known' || r.status === 'suspected_typo');
    if (matched.length > 0) {
      const uniqueTargets = new Map();
      for (const r of matched) {
        const canonical = r.status === 'suspected_typo' && r.suggestion ? r.suggestion : r.name;
        if (uniqueTargets.has(canonical)) continue;
        uniqueTargets.set(canonical, {
          layer: 'K1',
          sourceKind: r.status === 'suspected_typo' ? 'ros_typo_correction' : 'topics_services',
          targetId: `ros:${canonical}`,
          targetTitle: r.status === 'suspected_typo'
            ? `ROS 拼写纠错：${r.name} -> ${canonical}`
            : `ROS 接口核对：${canonical}`,
          section: r.purpose || null,
          domain: telemetry.inferDomain({ query: `${canonical} ${r.purpose || ''}` }),
          caller: opts.caller,
          query: r.name,
          hit: true,
          score: r.status === 'suspected_typo' ? 1 : 0.85
        });
      }
      telemetry.recordBatch([...uniqueTargets.values()].slice(0, 8), { kbDir: opts.kbDir, usageFile: opts.usageFile });
    }
  }

  return refs;
}

module.exports = { loadRosCatalog, analyzeRosReferences };
