'use strict';

const safety = require('../safety.js');

const MAX_QUERY_CHARS = 180;
const MAX_TITLE_CHARS = 160;
const MAX_SECTION_CHARS = 120;

const LAYERS = [
  { id: 'K1', label: 'K1 设备档案与基线', shortLabel: 'K1 设备基线', description: '机型档案、官方规格基线、BodyHub 接口与 ROS 话题清单' },
  { id: 'K2', label: 'K2 课程实验档案', shortLabel: 'K2 实验档案', description: '课程实验必需节点、检查项、常见坑与关联流程' },
  { id: 'K3', label: 'K3 官方手册与源码摘要', shortLabel: 'K3 手册/源码', description: '官方 PDF 手册正文与备份核心源码/接口摘要' },
  { id: 'K4', label: 'K4 历史故障案例库', shortLabel: 'K4 经验案例', description: '故障签名、白名单修复剧本、冷却与人工建议' }
];

const LAYER_MAP = new Map(LAYERS.map((l) => [l.id, l]));

const DOMAINS = [
  { id: 'camera', label: '视觉与相机', keywords: ['camera', 'chin_camera', 'realsense', 'd435', 'usb_cam', '8086:0b07', '相机', '摄像头', '下巴', '黑屏', '画面', '颜色识别', '红球', '人脸', '手势', '视觉', 'opencv', 'hsv', 'image_raw', 'label'] },
  { id: 'servo_joint', label: '舵机与关节', keywords: ['servo', 'joint', 'dynamixel', 'dxl', 'scan', 'torque', 'temperature', '舵机', '关节', '手臂', '左臂', '右臂', '双爪', '头部', '腿部', '温度', '总线', '卡死', '力矩', '卸力', '不动', '运动', '动作编排', 'dance'] },
  { id: 'bodyhub_ros', label: 'BodyHub 与 ROS', keywords: ['bodyhub', 'ros_master', 'roscore', 'rosnode', 'rostopic', 'rosservice', 'statejump', 'masterid', 'preready', 'directoperate', 'jointcontrol', 'motoposition', 'headposition', 'gaitcommand', '状态机', '控制权', '节点', '话题', '服务', 'ros'] },
  { id: 'sensor_imu', label: '传感器与音频', keywords: ['imu', 'jy901', 'sensorhub', 'fsr', 'foot', 'mic', 'audio', 'wakeup', 'aiui', 'bothlent', '陀螺仪', '压感', '脚底', '麦克风', '语音', '唤醒', '音频', '喇叭', '传感器'] },
  { id: 'power_battery', label: '电源与电池', keywords: ['battery', 'voltage', 'power', '急停', '红色按键', '电池', '电压', '供电', '断电', '充电', '电源'] },
  { id: 'boot_system', label: '开机镜像与系统', keywords: ['boot', 'lightdm', 'autologin', 'start.sh', 'disk', 'ssd', 'clonezilla', 'bios', 'ssh', 'git', 'cutover', 'model', '开机', '登录', '自启', '镜像', '刷新', '版本', '磁盘', '系统', '拆机', '自检', 'check'] },
  { id: 'calibration', label: '零位与标定', keywords: ['offset', 'zero', 'calibrat', 'dxlinitpose', '零点', '零位', '标定', '偏移'] },
  { id: 'code_experiment', label: '代码与课程实验', keywords: ['python', 'rospy', 'syntax', 'import', 'traceback', 'script', 'code', 'patch', 'diff', 'coppeliasim', 'sim', 'pen_writer', '代码', '脚本', '语法', '依赖', '拼写', '仿真', '实验', '编程'] },
  { id: 'general', label: '通用综合知识', keywords: [] }
];

const DOMAIN_MAP = new Map(DOMAINS.map((d) => [d.id, d]));

const COMPONENT_TO_DOMAIN = {
  'camera.chin': 'camera',
  'camera.realsense': 'camera',
  'camera.color': 'camera',
  'servo.bus': 'servo_joint',
  'servo.temperature': 'servo_joint',
  'servo.scan': 'servo_joint',
  'bodyhub': 'bodyhub_ros',
  'ros.master': 'bodyhub_ros',
  'ros.nodes': 'bodyhub_ros',
  'sensor.imu': 'sensor_imu',
  'sensor.sensorhub': 'sensor_imu',
  'sensor.fsr': 'sensor_imu',
  'audio.mic-array': 'sensor_imu',
  'power.battery': 'power_battery',
  'system.boot': 'boot_system',
  'system.code': 'boot_system',
  'system.disk': 'boot_system',
  'calibration.zero_point': 'calibration',
  'code.student': 'code_experiment'
};

const CHECK_TO_DOMAIN = {
  camera_chin: 'camera',
  chin_camera_node: 'camera',
  usb_cam_device: 'camera',
  chin_launch_path: 'camera',
  camera_color: 'camera',
  realsense_node: 'camera',
  realsense_usb: 'camera',
  servo_scan: 'servo_joint',
  servo_temperature: 'servo_joint',
  servo_bus_errors: 'servo_joint',
  joint_cache: 'servo_joint',
  ros_master: 'bodyhub_ros',
  expected_nodes: 'bodyhub_ros',
  bodyhub_state: 'bodyhub_ros',
  bodyhub_owner: 'bodyhub_ros',
  bodyhub_queues: 'bodyhub_ros',
  master_unreachable_logs: 'bodyhub_ros',
  mic_array: 'sensor_imu',
  imu: 'sensor_imu',
  sensorhub: 'sensor_imu',
  battery_voltage: 'power_battery',
  battery_topic: 'power_battery',
  boot_window: 'boot_system',
  boot_autologin: 'boot_system',
  boot_autostart: 'boot_system',
  robot_model: 'boot_system',
  ros_env: 'boot_system',
  code_freshness: 'boot_system',
  disk: 'boot_system',
  ssh: 'boot_system',
  zero_point_backup: 'calibration'
};

function scrubSecrets(text) {
  let out = String(text == null ? '' : text);
  // 优先脱敏完整 Bearer 凭据（支持中英文引号并在中文标点处停止），防止被后续 IPv4 替换拆出尾段或吞掉后续字段
  out = out.replace(/\b(Bearer\s+)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|“[^”\r\n]*”|‘[^’\r\n]*’|[^\s,，。;；:：、'"`{}“”‘’()（）【】]+)/gi, '$1[REDACTED_TOKEN]');
  out = safety.redactIps(out);
  // 捕获紧邻字母等非数字边界的 IPv4（如 x192.0.2.1x）
  out = out.replace(/(?<![0-9])(?:\d{1,3}\.){3}\d{1,3}(?![0-9])/g, '[REDACTED_IP]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]');
  // 英文凭据键（支持普通引号、转义引号、JSON 键值、无引号键值）
  out = out.replace(
    /((?:["'])?(?:password|passwd|api[_-]?key|token|secret)(?:["'])?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|“[^”\r\n]*”|‘[^’\r\n]*’|[^\s,，;；'"`{}]+)/gi,
    '$1[REDACTED]'
  );
  // 中文凭据字段（支持“密码：alpha:demo123”“密码是： demo123”“密码为 demo123”等写法，不截断值内冒号）
  out = out.replace(
    /((?:["'“‘])?(?:密码|口令|密钥|令牌)(?:["'”’])?\s*(?:(?:是|为)\s*[:：=]?|[:：=])\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|“[^”\r\n]*”|‘[^’\r\n]*’|[^\s,，。;；'"`{}“”‘’]+)/g,
    '$1[REDACTED]'
  );
  return out;
}

function normalizeLayer(raw) {
  const up = String(raw || '').trim().toUpperCase();
  return LAYER_MAP.has(up) ? up : 'K3';
}

function inferDomain(hint = {}) {
  if (typeof hint === 'string') {
    const direct = hint.trim().toLowerCase();
    if (DOMAIN_MAP.has(direct)) return direct;
    return inferDomain({ query: hint });
  }
  const explicit = String(hint.domain || '').trim().toLowerCase();
  if (DOMAIN_MAP.has(explicit) && explicit !== 'general') return explicit;

  const comp = String(hint.component || '').trim().toLowerCase();
  if (COMPONENT_TO_DOMAIN[comp]) return COMPONENT_TO_DOMAIN[comp];
  for (const [prefix, dom] of Object.entries(COMPONENT_TO_DOMAIN)) {
    if (comp && comp.startsWith(prefix.split('.')[0] + '.')) return dom;
  }

  const checkId = String(hint.checkId || '').trim().toLowerCase();
  if (CHECK_TO_DOMAIN[checkId]) return CHECK_TO_DOMAIN[checkId];

  const text = [
    hint.component,
    hint.checkId,
    hint.targetId,
    hint.targetTitle,
    hint.doc,
    hint.query,
    Array.isArray(hint.tags) ? hint.tags.join(' ') : ''
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!text) return explicit && DOMAIN_MAP.has(explicit) ? explicit : 'general';

  let bestDomain = explicit && DOMAIN_MAP.has(explicit) ? explicit : 'general';
  let bestScore = 0;
  for (const dom of DOMAINS) {
    if (dom.id === 'general') continue;
    let score = 0;
    for (const kw of dom.keywords) {
      if (text.includes(kw)) score += kw.length >= 4 ? 2 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestDomain = dom.id;
    }
  }
  return bestDomain;
}

function normalizeEvent(raw = {}) {
  const layer = normalizeLayer(raw.layer);
  const domain = inferDomain({
    domain: raw.domain,
    component: raw.component,
    checkId: raw.checkId,
    targetId: raw.targetId,
    targetTitle: raw.targetTitle,
    doc: raw.doc,
    query: raw.query,
    tags: raw.tags
  });
  const pageNum = raw.page != null && Number.isFinite(Number(raw.page)) ? Number(raw.page) : null;
  const scoreNum = raw.score != null && Number.isFinite(Number(raw.score)) ? Number(Number(raw.score).toFixed(3)) : null;

  const targetId = scrubSecrets(String(raw.targetId || 'unknown')).slice(0, 120);
  const requestId = raw.requestId ? scrubSecrets(String(raw.requestId)).slice(0, 80) : null;
  const isPlaceholder = Boolean(raw.isPlaceholder || /:miss$/i.test(targetId));

  return {
    ts: raw.ts || new Date().toISOString(),
    requestId,
    layer,
    sourceKind: String(raw.sourceKind || (layer === 'K4' ? 'kb_case' : layer === 'K2' ? 'experiment_profile' : layer === 'K1' ? 'robot_profile' : 'official_manual')).slice(0, 40),
    targetId,
    targetTitle: scrubSecrets(String(raw.targetTitle || raw.targetId || '未知条目')).slice(0, MAX_TITLE_CHARS),
    page: pageNum,
    section: raw.section ? scrubSecrets(String(raw.section)).slice(0, MAX_SECTION_CHARS) : null,
    domain,
    caller: scrubSecrets(String(raw.caller || 'unknown')).slice(0, 60),
    query: raw.query ? scrubSecrets(String(raw.query)).slice(0, MAX_QUERY_CHARS) : null,
    hit: raw.hit !== false && !isPlaceholder,
    isPlaceholder,
    score: scoreNum
  };
}

module.exports = { normalizeEvent, normalizeLayer, LAYERS, DOMAINS, DOMAIN_MAP, inferDomain, scrubSecrets };
