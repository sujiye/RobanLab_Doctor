'use strict';
/**
 * active-probe —— 按用户描述的问题，向机器人发出“特定的只读实测指令”并给出判定。
 *
 * 和 env-probe/selfcheck 的区别：env-probe 采一份固定基线，active-probe 根据描述里的
 * 症状/部位选择针对性的 ROS 查询命令（例如相机首帧元数据、IMU 采样、电池实时值、
 * 节点/日志、关节缓存角与温度、ScanServo 等），把实测结果并入 checks/summary。
 *
 * 安全边界（与 ATTENTION/ATTENTION.md 一致）：
 *   - 只发送只读指令：不运动、不改扭矩、不调用 StateJump、不重启节点、不写机器人文件；
 *   - 出现冒烟/焦味/过热/火花/跌落等红旗描述时，不执行任何远程命令，只提示停止并人工断电；
 *   - 不抓取/保存图片，只读取首帧的 width/height/encoding 等元数据后立即截断。
 */

const fsDefault = require('fs');
const path = require('path');
const sshRun = require('./ssh-run.js');
const envProbe = require('./env-probe.js');
const selfcheck = require('./selfcheck.js');
const symptomIntake = require('./symptom-intake.js');

const id = 'active-probe';
const title = '按症状靶向实测（只读指令）';
const description = '根据问题描述选择并执行针对性的只读 ROS/系统查询命令，返回实测步骤与检查项';
const inputs = {
  description: 'string，用户原话',
  part: 'string|null，部位',
  symptom: 'symptom-intake 输出（可选）',
  probe: 'env-probe 输出（可选）',
  checks: 'selfcheck 输出（可选），会与实测检查合并并重算 summary',
  tests: 'string[]，可选：由模型/调用方显式选择实测项（覆盖按描述关键词的默认选择）'
};

const SERVO_IDS = Array.from({ length: 22 }, (_, i) => i + 1);

const KNOWN_TESTS = [
  'bodyhub', 'joints', 'servo_scan',
  'camera_chin', 'camera_realsense',
  'audio', 'imu', 'sensor_temp', 'battery', 'foot',
  'nodes', 'roslog', 'host'
];

const STATE_LEVEL = {
  init: 'warn',
  preReady: 'ok',
  ready: 'warn',
  running: 'warn',
  pause: 'ok',
  stoping: 'warn',
  error: 'fail',
  directOperate: 'warn',
  walking: 'warn'
};

function selectTests({ description = '', part = '', symptom = null } = {}) {
  const text = `${description || ''} ${part || ''}`;
  const tags = new Set(
    symptom && Array.isArray(symptom.tags) && symptom.tags.length
      ? symptom.tags
      : symptomIntake.classify(text).tags
  );
  const redFlags = Boolean((symptom && symptom.redFlags === true) ||
    symptomIntake.RED_FLAGS.test(text));
  const list = [];
  const add = (...items) => {
    for (const item of items) {
      if (!KNOWN_TESTS.includes(item) || list.includes(item)) continue;
      list.push(item);
    }
  };

  if (redFlags) return { tests: [], redFlags: true };

  const cameraHit = tags.has('camera') || /相机|摄像头|画面|黑屏|花屏|图像|镜头|视觉|视频/.test(text);
  if (cameraHit) {
    const chin = /下巴|usb_cam|chin/i.test(text);
    const rs = /realsense|深度|彩色|头部相机/i.test(text);
    if (chin && !rs) add('camera_chin');
    else if (rs && !chin) add('camera_realsense');
    else add('camera_chin', 'camera_realsense');
  }
  const audioHit = tags.has('audio') || /声音|麦克风|喇叭|语音|听不到|唤醒|音频|录音/.test(text);
  if (audioHit) {
    add('audio');
  }
  const motionText = /手臂|胳膊|手腕|肘|肩|抬不起|下垂|抖动|不动|动不了|卡住|卡顿|异响|无力|没力气|关节|舵机/.test(text) ||
    (/(没反应|不能动|不转|不走)/.test(text) && !audioHit && !cameraHit && !/脚|腿|走路|步态|站不稳/.test(text));
  const jointTags = tags.has('arm') || tags.has('head') || tags.has('zero') ||
    (tags.has('motion') && !audioHit && !cameraHit && !tags.has('gait'));
  if (jointTags || motionText) {
    add('joints', 'servo_scan');
  }
  if (tags.has('gait') || /走路|步态|站不稳|站不住|摔倒|平衡|行走|腿|膝|脚/.test(text)) {
    add('joints', 'imu', 'foot');
  }
  if (tags.has('battery') || /电池|电压|掉电|续航|充不上|断电|电量/.test(text)) {
    add('battery');
  }
  if (/imu|姿态|倾斜|传感器|温度|过热|发烫|sensor/i.test(text)) {
    add('imu', 'sensor_temp');
  }
  if (/过热|发烫|温度|舵机/.test(text)) add('joints');
  if (tags.has('software') || /报错|节点|日志|启动|崩溃|异常|服务|ros|launch|master|进程/i.test(text)) {
    add('nodes', 'roslog', 'bodyhub');
  }
  if (tags.has('network') || /连不上|断网|网络|ssh|wifi|无线|超时/i.test(text)) {
    add('host', 'nodes');
  }
  if (list.includes('joints') || list.includes('servo_scan')) add('bodyhub');
  if (!list.length) add('bodyhub', 'joints', 'battery', 'nodes', 'roslog');
  return { tests: list, redFlags: false };
}

function extractBlock(stdout, prefix) {
  const start = String(stdout || '').indexOf(`${prefix}_BEGIN`);
  if (start < 0) return '';
  const from = String(stdout).indexOf('\n', start);
  if (from < 0) return '';
  const end = String(stdout).indexOf(`${prefix}_END`, from);
  if (end < 0) return '';
  return String(stdout).slice(from + 1, end).trim();
}

function num(v) {
  if (v === null || v === undefined) return null;
  const text = String(v).trim();
  if (!text || text === 'NO_DATA' || text === 'UNKNOWN' || text === 'NONE') return null;
  const n = Number.parseFloat(text);
  return Number.isFinite(n) ? n : null;
}

function numList(v) {
  return (String(v || '').match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
}

function intList(v) {
  return (String(v || '').match(/-?\d+/g) || []).map(Number);
}

function fmt(n, digits = 1) {
  return n === null || n === undefined || Number.isNaN(n) ? '—' : Number(n).toFixed(digits);
}

function redactIp(text) {
  return String(text || '').replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]');
}

function frameSummary(text) {
  const raw = String(text || '').trim();
  if (!raw || raw === 'NO_DATA') return '';
  const kv = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    kv[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().replace(/^"|"$/g, '');
  }
  if (kv.width && kv.height) {
    const enc = kv.encoding || kv.format || '';
    return `${kv.width}×${kv.height}${enc ? ` ${enc}` : ''}`;
  }
  return Object.keys(kv).length ? raw.replace(/"/g, '') : '';
}

function yamlSection(text, name) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  let inside = false;
  for (const line of lines) {
    if (new RegExp(`^${name}:`).test(line)) { inside = true; continue; }
    if (!inside) continue;
    if (!/^\s+/.test(line)) {
      if (line.trim() !== '') break;
      continue;
    }
    const m = line.match(/^\s+([a-z_]+):\s*"?(-?[0-9.eE+]+)"?/);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

function compactSample(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function recomputeSummary(checks) {
  const summary = { ok: 0, warn: 0, fail: 0, unknown: 0 };
  for (const c of checks || []) {
    if (summary[c.status] !== undefined) summary[c.status] += 1;
    else summary.unknown += 1;
  }
  return summary;
}

function parseRaw(stdout, stderr) {
  return envProbe.parseKv(`${stdout || ''}\n${stderr || ''}`);
}

function evaluate(raw, tests, { probe = null, blocks = {} } = {}) {
  const steps = [];
  const checks = [];
  const readings = {};
  const push = (testId, title, command, status, detail, evidence) => {
    const item = { id: testId, title, command, status, detail };
    if (evidence !== undefined) item.evidence = evidence;
    steps.push(item);
    const check = { id: `live_${testId}`, status, detail };
    if (evidence !== undefined) check.evidence = evidence;
    checks.push(check);
  };

  if (tests.includes('bodyhub')) {
    const state = raw.LIVE_BH_STATE || 'UNKNOWN';
    const master = num(raw.LIVE_BH_MASTER_ID);
    const pq = num(raw.LIVE_BH_POSE_QUEUE);
    const jq = num(raw.LIVE_BH_JOINT_QUEUE);
    let status;
    let detail;
    if (state === 'UNKNOWN') {
      status = 'unknown';
      detail = 'BodyHub 状态读取失败（GetStatus 无返回）';
    } else {
      status = STATE_LEVEL[state] || 'unknown';
      const owner = master === null ? '未知' : (master === 0 ? '无人占用(0)' : `节点 ${master} 占用`);
      detail = `实测 BodyHub 状态 ${state}；控制者 ${owner}；pose 队列 ${fmt(pq, 0)}，joint 队列 ${fmt(jq, 0)}`;
      if (master !== null && master !== 0) status = status === 'fail' ? 'fail' : 'warn';
      if ((pq !== null && pq > 0) || (jq !== null && jq > 0)) status = status === 'ok' ? 'warn' : status;
    }
    readings.bodyhub = { state, masterId: master, poseQueue: pq, jointQueue: jq };
    push('bodyhub', 'BodyHub 状态机与控制者', 'rosservice call /MediumSize/BodyHub/GetStatus + GetMasterID',
      status, detail, { state, masterId: master, poseQueue: pq, jointQueue: jq });
  }

  if (tests.includes('joints')) {
    const angles = numList(raw.LIVE_JOINT_ANGLES);
    const count = raw.LIVE_JOINT_COUNT !== undefined ? Number(raw.LIVE_JOINT_COUNT) : angles.length;
    const temps = numList(raw.LIVE_TEMPS);
    const present = temps.filter((t) => t > 0);
    const peak = present.length ? Math.max(...present) : null;
    const zeroIds = temps.length ? temps.map((t, i) => (t === 0 ? i + 1 : null)).filter(Boolean) : [];
    const parts = [];
    let status = 'ok';

    if (!angles.length || !count) {
      status = 'fail';
      parts.push('GetJointAngle 未返回缓存角');
    } else {
      const min = Math.min(...angles);
      const max = Math.max(...angles);
      if (count < 22) {
        status = 'warn';
        parts.push(`仅返回 ${count} 个缓存角（期望 22）`);
      } else {
        parts.push(`22 个缓存角 ${fmt(min, 1)}°~${fmt(max, 1)}°`);
      }
    }
    if (!temps.length) {
      if (status === 'ok') status = 'unknown';
      parts.push('舵机温度无读数');
    } else if (peak !== null && peak >= 70) {
      status = 'fail';
      parts.push(`舵机最高温度 ${fmt(peak, 0)}°C（≥70°C）`);
    } else if (zeroIds.length) {
      if (status === 'ok') status = 'warn';
      parts.push(`舵机最高温度 ${fmt(peak, 0)}°C；ID ${zeroIds.join(',')} 无温度读数（0 不等于 0°C）`);
    } else {
      parts.push(`舵机最高温度 ${fmt(peak, 0)}°C`);
    }
    const detail = `实测关节：${parts.join('；')}。注意：这是 BodyHub 缓存角，不是电机实时位置。`;
    readings.joints = { count, angles, temperatures: temps, tempZeroIds: zeroIds, peak };
    push('joints', '关节缓存角与舵机温度', 'rosservice call /MediumSize/BodyHub/GetJointAngle + PresentTemperature',
      status, detail, { count, angles, temperatures: temps, tempZeroIds: zeroIds });
  }

  if (tests.includes('servo_scan')) {
    const scanRaw = String(raw.LIVE_SERVO_SCAN || '');
    let status = 'unknown';
    let detail = '未执行 ScanServo';
    let ids = [];
    if (scanRaw.startsWith('SKIPPED')) {
      detail = `ScanServo 已跳过：${scanRaw.replace(/^SKIPPED_?/, '') || 'BodyHub 不在 preReady'}`;
    } else if (!scanRaw || scanRaw === 'NO_DATA') {
      status = 'fail';
      detail = 'ScanServo 无返回';
    } else {
      ids = intList(scanRaw).filter((n) => n >= 1 && n <= 22);
      const missing = SERVO_IDS.filter((n) => !ids.includes(n));
      if (!ids.length) { status = 'fail'; detail = 'ScanServo 无返回'; }
      else if (missing.length) { status = 'fail'; detail = `总线扫描缺少舵机 ID：${missing.join(', ')}（扫描到 ${ids.join(', ')}）`; }
      else { status = 'ok'; detail = `总线扫描到 1–22 全部舵机（${ids.length} 个）`; }
    }
    readings.servoScan = { raw: scanRaw, ids };
    push('servo_scan', '舵机总线扫描', 'rosservice call /MediumSize/BodyHub/ScanServo torso',
      status, detail, { ids, raw: scanRaw.slice(0, 200) });
  }

  if (tests.includes('camera_chin') || tests.includes('camera_realsense')) {
    readings.camera = {
      usbCam: raw.LIVE_USB_CAM || 'UNKNOWN',
      videoNodes: num(raw.LIVE_VIDEO_NODES),
      realsenseUsb: raw.LIVE_REALSENSE_USB || 'UNKNOWN',
      nodes: raw.LIVE_CAM_NODES || ''
    };
  }

  if (tests.includes('camera_chin')) {
    const nodeOk = raw.LIVE_CHIN_NODE === 'OK';
    const usbOk = raw.LIVE_USB_CAM === 'OK';
    const hz = num(raw.LIVE_CHIN_HZ);
    const frame = frameSummary(raw.LIVE_CHIN_FRAME);
    let status;
    let detail;
    if (!nodeOk && hz === null) {
      status = 'fail';
      detail = `下巴相机实测：/chin_camera 节点不可访问且话题无数据；/dev/usb_cam ${usbOk ? '存在' : '不存在'}`;
    } else if (hz === null) {
      status = usbOk ? 'warn' : 'fail';
      detail = `下巴相机实测：节点${nodeOk ? '在线' : '不可访问'}，话题 /chin_camera/image 无数据；/dev/usb_cam ${usbOk ? '存在' : '不存在'}`;
    } else if (hz < 5) {
      status = 'warn';
      detail = `下巴相机实测：/chin_camera/image 仅 ${fmt(hz, 1)} Hz（低于 5 Hz）${frame ? `，首帧 ${frame}` : ''}`;
    } else if (!frame) {
      status = 'warn';
      detail = `下巴相机实测：/chin_camera/image ${fmt(hz, 1)} Hz，但未读到首帧元数据`;
    } else {
      status = 'ok';
      detail = `下巴相机实测：首帧 ${frame}，/chin_camera/image ${fmt(hz, 1)} Hz`;
    }
    readings.camera.chin = { nodeOk, hz, frame };
    push('camera_chin', '下巴相机首帧与频率', 'rosnode ping /chin_camera + rostopic hz /chin_camera/image + 读取首帧元数据',
      status, detail, { node: nodeOk ? 'OK' : 'UNREACHABLE', hz, frame, usbCam: raw.LIVE_USB_CAM || 'UNKNOWN' });
  }

  if (tests.includes('camera_realsense')) {
    const nodeOk = raw.LIVE_REALSENSE_NODE === 'OK';
    const usbOk = raw.LIVE_REALSENSE_USB === 'OK';
    const hz = num(raw.LIVE_REALSENSE_HZ);
    const frame = frameSummary(raw.LIVE_REALSENSE_FRAME);
    let status;
    let detail;
    if (!nodeOk && hz === null) {
      status = 'fail';
      detail = `RealSense 实测：/camera/realsense2_camera 不可访问且 /camera/color/image_raw 无数据；lsusb ${usbOk ? '看到' : '未看到'} RealSense`;
    } else if (hz === null) {
      status = 'warn';
      detail = `RealSense 实测：节点${nodeOk ? '在线' : '不可访问'}，/camera/color/image_raw 无数据；lsusb ${usbOk ? '看到' : '未看到'} RealSense`;
    } else if (hz < 5) {
      status = 'warn';
      detail = `RealSense 实测：/camera/color/image_raw 仅 ${fmt(hz, 1)} Hz（低于 5 Hz）${frame ? `，首帧 ${frame}` : ''}`;
    } else if (!frame) {
      status = 'warn';
      detail = `RealSense 实测：/camera/color/image_raw ${fmt(hz, 1)} Hz，但未读到首帧元数据`;
    } else {
      status = 'ok';
      detail = `RealSense 实测：首帧 ${frame}，/camera/color/image_raw ${fmt(hz, 1)} Hz`;
    }
    readings.camera.realsense = { nodeOk, usbOk, hz, frame };
    push('camera_realsense', 'RealSense 首帧与频率', 'rosnode ping /camera/realsense2_camera + rostopic hz /camera/color/image_raw + 读取首帧元数据',
      status, detail, { node: nodeOk ? 'OK' : 'UNREACHABLE', usb: usbOk ? 'OK' : 'MISSING', hz, frame });
  }

  if (tests.includes('audio')) {
    const nodes = String(raw.LIVE_AUDIO_NODES || '').split(',').filter(Boolean);
    const topics = String(raw.LIVE_AUDIO_TOPICS || '').split(',').filter(Boolean);
    const snd = String(raw.LIVE_SND_DEVICES || '');
    const alsa = String(raw.LIVE_ALSA_CARDS || '');
    const hz = num(raw.LIVE_WAKEUP_HZ);
    const sample = raw.LIVE_WAKEUP_SAMPLE && raw.LIVE_WAKEUP_SAMPLE !== 'NO_DATA' ? compactSample(raw.LIVE_WAKEUP_SAMPLE) : '';
    const hasDevice = Boolean(snd) || Boolean(alsa.trim());
    let status;
    let detail;
    if (!hasDevice && !nodes.length && !topics.length) {
      status = 'fail';
      detail = '音频实测：未发现声卡（/dev/snd、/proc/asound/cards）、音频节点或麦克风相关话题';
    } else if (sample || hz !== null) {
      status = 'ok';
      detail = `音频实测：${sample ? `收到 /micarrays/wakeup 消息（${sample}）` : '有 /micarrays/wakeup 话题'}${hz !== null ? `，${fmt(hz, 1)} Hz` : ''}；音频节点 ${nodes.length} 个，声卡 ${hasDevice ? '存在' : '未见'}`;
    } else if (!hasDevice && !nodes.length) {
      status = 'fail';
      detail = '音频实测：/micarrays/wakeup 无数据，且未发现声卡与音频节点';
    } else {
      status = 'warn';
      detail = `音频实测：发现${hasDevice ? '声卡' : ''}${hasDevice && nodes.length ? '、' : ''}${nodes.length ? `音频节点 ${nodes.join(', ')}` : ''}，但 /micarrays/wakeup 短窗口无数据（该话题为唤醒事件式发布）`;
    }
    readings.audio = { nodes, topics, snd, alsa: alsa.trim(), hz, sample };
    push('audio', '麦克风/语音链路', 'rosnode list + rostopic list + 读取 /micarrays/wakeup 与声卡信息',
      status, detail, { nodes, topics, wakeupHz: hz, sndDevices: snd, alsa: alsa.trim() });
  }

  if (tests.includes('imu')) {
    const hz = num(raw.LIVE_IMU_HZ);
    const text = String(blocks.imu || '');
    let status;
    let detail;
    let evidence = { hz };
    if (!text) {
      if (hz === null) { status = 'unknown'; detail = 'IMU 实测：/imu/Torso 无数据'; }
      else { status = 'ok'; detail = `IMU 实测：/imu/Torso ${fmt(hz, 1)} Hz（未采样到消息）`; }
    } else {
      const orient = yamlSection(text, 'orientation');
      const accel = yamlSection(text, 'linear_acceleration');
      const hasAccel = ['x', 'y', 'z'].every((k) => Number.isFinite(accel[k]));
      const norm = hasAccel ? Math.sqrt(accel.x ** 2 + accel.y ** 2 + accel.z ** 2) : null;
      const hasOrient = ['x', 'y', 'z', 'w'].every((k) => Number.isFinite(orient[k]));
      if (hasAccel && norm < 1) {
        status = 'warn';
        detail = `IMU 实测：/imu/Torso 加速度接近 0（${fmt(norm, 2)} m/s²），数据可能无效${hz !== null ? `；${fmt(hz, 1)} Hz` : ''}`;
      } else if (hasAccel && (norm < 6 || norm > 14)) {
        status = 'warn';
        detail = `IMU 实测：加速度模长 ${fmt(norm, 2)} m/s²（偏离重力约 9.8）${hz !== null ? `；${fmt(hz, 1)} Hz` : ''}`;
      } else {
        status = 'ok';
        detail = `IMU 实测：${hasAccel ? `加速度模长 ${fmt(norm, 2)} m/s²` : '已收到消息'}${hasOrient ? `，姿态 z=${fmt(orient.z, 3)} w=${fmt(orient.w, 3)}` : ''}${hz !== null ? `；${fmt(hz, 1)} Hz` : ''}`;
      }
      evidence = { hz, accel: hasAccel ? accel : null, norm: norm === null ? null : Number(norm.toFixed(3)), orientation: hasOrient ? orient : null };
    }
    readings.imu = evidence;
    push('imu', 'IMU 采样', 'rostopic echo -n1 /imu/Torso（首条消息）+ rostopic hz', status, detail, evidence);
  }

  if (tests.includes('sensor_temp')) {
    const hz = num(raw.LIVE_SENSOR_TEMP_HZ);
    const sample = compactSample(blocks.sensorTemp || '');
    let status;
    let detail;
    if (sample) {
      status = 'ok';
      detail = `SensorHub 温度实测：${sample.slice(0, 140)}${hz !== null ? `（${fmt(hz, 1)} Hz）` : ''}`;
    } else if (hz !== null) {
      status = 'ok';
      detail = `SensorHub 温度话题 ${fmt(hz, 1)} Hz（未采样到消息）`;
    } else {
      status = 'unknown';
      detail = 'SensorHub 温度：/MediumSize/SensorHub/Temperature 无数据';
    }
    readings.sensorTemp = { hz, sample };
    push('sensor_temp', 'SensorHub 温度采样', 'rostopic echo -n1 /MediumSize/SensorHub/Temperature + rostopic hz', status, detail, { hz, sample });
  }

  if (tests.includes('battery')) {
    const voltage = num(raw.LIVE_BAT_VOLTAGE);
    const percentage = num(raw.LIVE_BAT_PERCENTAGE);
    const current = num(raw.LIVE_BAT_CURRENT);
    let status;
    let detail;
    if (voltage === null) {
      status = 'unknown';
      detail = '电池实测：/MediumSize/SensorHub/BatteryState 无电压数据';
    } else if (voltage < 10.8) {
      status = 'fail';
      detail = `电池实测：${fmt(voltage, 2)} V，电压偏低${percentage !== null ? `，电量 ${fmt(percentage, 0)}%` : ''}${current !== null ? `，电流 ${fmt(current, 2)} A` : ''}`;
    } else if (voltage < 11.5) {
      status = 'warn';
      detail = `电池实测：${fmt(voltage, 2)} V，电压偏低${percentage !== null ? `，电量 ${fmt(percentage, 0)}%` : ''}${current !== null ? `，电流 ${fmt(current, 2)} A` : ''}`;
    } else {
      status = 'ok';
      detail = `电池实测：${fmt(voltage, 2)} V${percentage !== null ? `，电量 ${fmt(percentage, 0)}%` : ''}${current !== null ? `，电流 ${fmt(current, 2)} A` : ''}`;
    }
    readings.battery = { voltage, percentage, current };
    push('battery', '电池实时采样', 'rostopic echo -n1 /MediumSize/SensorHub/BatteryState', status, detail, { voltage, percentage, current });
  }

  if (tests.includes('foot')) {
    const topics = String(raw.LIVE_FOOT_TOPICS || '').split(',').filter(Boolean);
    const samples = [];
    for (let i = 0; i < 2; i += 1) {
      const topic = raw[`LIVE_FOOT_${i}_TOPIC`];
      const sample = raw[`LIVE_FOOT_${i}_SAMPLE`];
      if (topic && sample && sample !== 'NO_DATA') samples.push({ topic, sample: compactSample(sample) });
    }
    let status;
    let detail;
    if (!topics.length) {
      status = 'unknown';
      detail = '脚底压感：未发现 foot/pressure/sole/bump 相关话题（官方 check 需人工在 VNC 终端确认）';
    } else if (samples.length) {
      status = 'ok';
      detail = `脚底压感实测：话题 ${topics.join(', ')}；${samples.map((s) => `${s.topic} 首条消息 ${s.sample}`).join('；')}`;
    } else {
      status = 'warn';
      detail = `脚底压感实测：发现话题 ${topics.join(', ')}，但未读到消息`;
    }
    readings.foot = { topics, samples };
    push('foot', '脚底压感话题', 'rostopic list（foot/pressure/sole）+ rostopic echo -n1', status, detail, { topics, samples });
  }

  if (tests.includes('nodes')) {
    const masterOk = raw.LIVE_ROS_MASTER === 'OK';
    const nodes = String(raw.LIVE_NODES || '').split(',').filter(Boolean);
    let status;
    let detail;
    if (!masterOk || !nodes.length) {
      status = 'fail';
      detail = 'ROS 节点实测：rosnode list 失败，ROS Master 可能不可访问';
    } else {
      const expected = selfcheck.EXPECTED_NODES || [];
      const missing = expected.filter((n) => !nodes.includes(n));
      status = missing.length ? 'warn' : 'ok';
      detail = missing.length
        ? `ROS 节点实测：在线 ${nodes.length} 个；缺少 ${missing.length} 个：${missing.join(', ')}`
        : `ROS 节点实测：在线 ${nodes.length} 个，期望节点全部存在`;
      readings.nodes = { count: nodes.length, missing };
    }
    if (!readings.nodes) readings.nodes = { count: 0, missing: [] };
    push('nodes', 'ROS 节点实测', 'rosnode list', status, detail, { count: nodes.length, missing: readings.nodes.missing || [] });
  }

  if (tests.includes('roslog')) {
    const parseNonNegInt = (v) => {
      const s = String(v == null ? '' : v).trim();
      if (!/^\d+$/.test(s)) return null;
      const n = Number(s);
      return Number.isSafeInteger(n) ? n : null;
    };
    const count = parseNonNegInt(raw.LIVE_ROSLOG_ERROR_COUNT);
    const dead = parseNonNegInt(raw.LIVE_ROSLOG_DEAD_COUNT);
    const errors = redactIp(String(raw.LIVE_ROSLOG_ERRORS || '').replace(/\|/g, ' | ')).slice(0, 600);
    const deadText = redactIp(String(raw.LIVE_ROSLOG_DEAD || '').replace(/\|/g, ' | ')).slice(0, 400);
    let status;
    let detail;
    if ((count !== null && count > 0) || (dead !== null && dead > 0)) {
      status = 'warn';
      detail = `日志实测：rosout ERROR ${count === null ? '不可读' : `${count} 条`}，roslaunch 进程退出 ${dead === null ? '不可读' : `${dead} 条`}` +
        (errors && errors !== 'NONE' && errors !== 'UNAVAILABLE' ? `；最近错误：${errors.slice(0, 260)}` : '') +
        (deadText && deadText !== 'NONE' && deadText !== 'UNAVAILABLE' ? `；退出：${deadText.slice(0, 160)}` : '');
    } else if (count === null || dead === null) {
      status = 'unknown';
      detail = `日志实测：日志文件缺失或计数无效（rosout=${count === null ? '无效/不可读' : count}，roslaunch=${dead === null ? '无效/不可读' : dead}）`;
    } else {
      status = 'ok';
      detail = '日志实测：rosout 未发现 ERROR 记录，roslaunch 未记录进程退出';
    }
    readings.roslog = { errorCount: count, deadCount: dead, errors, dead: deadText };
    push('roslog', 'rosout 错误日志', '读取 ~/.ros/log/latest 的 rosout.log / roslaunch-*.log（只读）', status, detail, { errorCount: count, deadCount: dead, errors: errors.slice(0, 300) });
  }

  if (tests.includes('host')) {
    const uptime = raw.LIVE_UPTIME || '';
    const load = raw.LIVE_LOADAVG || '';
    const mem = num(raw.LIVE_MEM_AVAIL_MB);
    const disk = num(raw.LIVE_DISK_PCT);
    const hasAnyHostEvidence = Boolean(uptime || load || mem !== null || disk !== null);
    let status = hasAnyHostEvidence ? 'ok' : 'unknown';
    if (disk !== null && disk >= 95) status = 'fail';
    else if (disk !== null && disk >= 85) status = 'warn';
    const detail = hasAnyHostEvidence
      ? `主机实测：运行 ${uptime || '—'}；负载 ${load || '—'}；可用内存 ${fmt(mem, 0)} MB；根分区 ${disk === null ? '—' : `${fmt(disk, 0)}%`}`
      : '主机实测：未采集到 uptime / load / 内存 / 磁盘数据（可能采集提前中断）';
    readings.host = { uptime, loadavg: load, memAvailMb: mem, diskPct: disk };
    push('host', '主机运行状态', 'uptime / /proc/loadavg / free -m / df -P', status, detail, readings.host);
  }

  return { steps, checks, readings };
}

/**
 * 决定本次要跑的实测项。
 * - 调用方未显式给 tests 时：沿用按描述/部位关键词的固定映射（selectTests）；
 * - 显式给 tests 时（例如诊断 Agent 自主选择）：先校验全部命中 KNOWN_TESTS，再按原顺序去重；
 *   description 仍会做高风险红牌检查，命中时同样不发出任何远程指令。
 */
function resolveTests({ description = '', part = '', symptom = null, tests = null } = {}) {
  const text = `${description || ''} ${part || ''}`;
  const explicit = Array.isArray(tests)
    ? tests.map((item) => String(item == null ? '' : item).trim()).filter(Boolean)
    : [];
  if (!explicit.length) {
    return selectTests({ description, part, symptom });
  }
  const unknown = explicit.filter((item) => !KNOWN_TESTS.includes(item));
  if (unknown.length) {
    const err = new Error(`未知的实测项：${unknown.join(', ')}（可用：${KNOWN_TESTS.join(', ')}）`);
    err.code = 'UNKNOWN_TEST';
    throw err;
  }
  const redFlags = Boolean(
    (symptom && symptom.redFlags === true) ||
    (text.trim() && symptomIntake.RED_FLAGS.test(text))
  );
  if (redFlags) return { tests: [], redFlags: true };
  const list = [];
  for (const item of explicit) {
    if (!list.includes(item)) list.push(item);
  }
  return { tests: list, redFlags: false };
}

async function run(ctx, input = {}) {
  const description = String(input.description || '').trim();
  const part = input.part ? String(input.part) : '';
  const priorChecks = Array.isArray(input.checks) ? input.checks : [];
  const { tests, redFlags } = resolveTests({
    description,
    part,
    symptom: input.symptom || null,
    tests: input.tests
  });

  if (redFlags) {
    const step = {
      id: 'redflag', title: '高风险描述', command: '（未发出远程指令）', status: 'fail',
      detail: '描述包含冒烟/焦味/过热/火花/跌落等高风险信号：按 ATTENTION 规则，先停止机器人并人工断电检查，禁止继续诊断或运行。'
    };
    const check = { id: 'live_redflag_blocked', status: 'fail', detail: step.detail };
    const checks = [...priorChecks, check];
    const activeTests = {
      ranAt: new Date().toISOString(),
      tests: [],
      redFlags: true,
      skipped: true,
      reason: 'red_flags',
      steps: [step],
      readings: null
    };
    ctx.log('[active-probe] red flags in description -> no remote commands sent');
    return {
      state: { activeTests, checks, summary: recomputeSummary(checks) },
      activeTests
    };
  }

  const fs = ctx.fs || fsDefault;
  const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'active-tests.sh'), 'utf8');
  const script = `ACTIVE_TESTS="${tests.join(',')}"\n${template}`;
  ctx.log(`[active-probe] tests=${tests.join(',') || 'none'} (read-only)`);

  let res;
  try {
    res = await sshRun.run(ctx, { command: 'bash -s', input: script, timeoutMs: 180000 });
  } catch (err) {
    const msg = redactIp(err && err.message ? err.message : String(err)).slice(0, 800);
    const failStep = {
      id: 'ssh', title: 'SSH 实测连接', command: 'ssh <robot> bash -s（只读实测脚本）', status: 'fail',
      detail: `现场实测指令执行失败：${msg}`
    };
    const failCheck = { id: 'live_ssh', status: 'fail', detail: failStep.detail };
    const failChecks = [...priorChecks, failCheck];
    const failActive = { ranAt: new Date().toISOString(), tests, steps: [failStep], readings: null, error: msg };
    ctx.log(`[active-probe] failed: ${msg}`);
    return {
      state: { activeTests: failActive, checks: failChecks, summary: recomputeSummary(failChecks) },
      activeTests: failActive
    };
  }
  const stdout = String(res.stdout || '');
  const stderr = String(res.stderr || '');
  const raw = parseRaw(stdout, stderr);
  const blocks = {
    imu: extractBlock(stdout, 'LIVE_IMU'),
    sensorTemp: extractBlock(stdout, 'LIVE_SENSOR_TEMP')
  };

  let steps;
  let activeChecks;
  let readings;
  const incomplete = res.code !== 0 || raw.LIVE_DONE !== 'OK';
  if (!raw.LIVE_HOST && res.code !== 0) {
    const tail = redactIp(stderr.trim().slice(-800));
    steps = [{
      id: 'ssh', title: 'SSH 实测连接', command: 'ssh <robot> bash -s（只读实测脚本）', status: 'fail',
      detail: `现场实测脚本执行失败（exit=${res.code}）${tail ? `：${tail}` : ''}`
    }];
    activeChecks = [{ id: 'live_ssh', status: 'fail', detail: steps[0].detail, evidence: { exitCode: res.code } }];
    readings = null;
  } else {
    const evaluated = evaluate(raw, tests, { probe: input.probe || null, blocks });
    steps = evaluated.steps;
    activeChecks = evaluated.checks;
    readings = evaluated.readings;
    if (incomplete) {
      const tail = redactIp(stderr.trim().slice(-400));
      const reason = res.code !== 0
        ? `现场实测脚本中途异常退出（exit=${res.code}）${tail ? `：${tail}` : ''}`
        : '现场实测脚本缺少结束标记（LIVE_DONE=OK），采集结果可能不完整';
      steps.unshift({
        id: 'ssh_incomplete',
        title: 'SSH 实测完整性',
        command: 'ssh <robot> bash -s（只读实测脚本）',
        status: 'fail',
        detail: reason
      });
      activeChecks.unshift({
        id: 'live_ssh_incomplete',
        status: 'fail',
        detail: reason,
        evidence: { exitCode: res.code, doneMarker: raw.LIVE_DONE || null }
      });
    }
  }

  const checks = [...priorChecks, ...activeChecks];
  const summary = recomputeSummary(checks);
  const activeTests = {
    ranAt: new Date().toISOString(),
    host: raw.LIVE_HOST || '',
    time: raw.LIVE_TIME || '',
    incomplete,
    exitCode: res.code,
    tests,
    steps,
    readings
  };
  ctx.log(
    `[active-probe] ran=${tests.length} steps=${steps.length} ` +
    `ok=${summary.ok} warn=${summary.warn} fail=${summary.fail} unknown=${summary.unknown}`
  );
  return {
    state: { activeTests, checks, summary },
    activeTests
  };
}

module.exports = {
  id, title, description, inputs, run,
  selectTests, resolveTests, evaluate, parseRaw, extractBlock, frameSummary, KNOWN_TESTS
};
