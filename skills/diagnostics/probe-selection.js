'use strict';

const symptomIntake = require('../symptom-intake.js');

const KNOWN_TESTS = [
  'bodyhub', 'joints', 'servo_scan',
  'camera_chin', 'camera_realsense',
  'audio', 'imu', 'sensor_temp', 'battery', 'foot',
  'nodes', 'roslog', 'host'
];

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

module.exports = { resolveTests, selectTests, KNOWN_TESTS };
