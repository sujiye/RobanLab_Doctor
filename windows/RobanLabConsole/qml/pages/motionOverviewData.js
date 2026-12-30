// 运动测试通用展示元数据与工具（用例目录、时长与状态统一由后端 /api/motion/registry 下发）
.pragma library

var DEFAULT_CATEGORIES = [
  { "key": "primary", "label": "标准验机", "count": 5 },
  { "key": "degraded_arm", "label": "手臂降级", "count": 8 },
  { "key": "degraded_leg", "label": "腿部降级", "count": 14 },
  { "key": "single_upper", "label": "上肢单轴", "count": 10 }
];

var GROUPS = [
  { "key": "head", "title": "头部（21–22 · 平地可测）", "ids": [21, 22], "color": "#0284c7" },
  { "key": "arms", "title": "双臂与双爪（13–20 · 平地可测）", "ids": [13, 14, 15, 19, 16, 17, 18, 20], "color": "#16a34a" },
  { "key": "left_leg", "title": "左腿（1–6 · 1 号须悬空）", "ids": [1, 2, 3, 4, 5, 6], "color": "#d97706" },
  { "key": "right_leg", "title": "右腿（7–12 · 7 号须悬空）", "ids": [7, 8, 9, 10, 11, 12], "color": "#7c3aed" }
];

var BARS = [
  "CP-HEAD-SWEEP",
  "CP-ARMS-FULL",
  "CP-LEGS-STAND-FULL",
  "CP-LEGS-ROLL-YAW-SUSPENDED",
  "CP-LEGS-PITCH-SUSPENDED",
  "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE",
  "CP-LEG-LEFT-NO-HIP-PITCH",
  "CP-LEG-LEFT-NO-KNEE",
  "CP-LEG-LEFT-NO-ANKLE-PITCH",
  "CP-ARM-RIGHT-NO-ABD",
  "CP-ARM-RIGHT-NO-FLEX",
  "CP-ARM-RIGHT-NO-ELBOW"
];

var EXAMPLES = [
  "右胳膊平举抬不起来",
  "左臂没事，就是右腿分不开",
  "右手抬不起来",
  "左膝盖弯不了，右肩前举正常但侧举扫齿"
];

var PRESETS = [
  { "label": "全健康", "csv": "" },
  { "label": "右肩外展 J14 故障", "csv": "14", "caseId": "CP-ARM-RIGHT-NO-ABD" },
  { "label": "左髋滚转 J2 故障", "csv": "2", "caseId": "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE" },
  { "label": "左膝 J4 故障", "csv": "4", "caseId": "CP-LEG-LEFT-NO-KNEE" },
  { "label": "双髋滚转 J2+J8 故障", "csv": "2,8" }
];

var SHORT_TITLES = {
  "CP-HEAD-SWEEP": "头部左右与俯仰联动",
  "CP-ARMS-FULL": "双臂与双爪全幅联动",
  "CP-LEGS-STAND-FULL": "平地深蹲与侧摆联动",
  "CP-LEGS-ROLL-YAW-SUSPENDED": "悬空分腿偏航与踝滚转",
  "CP-LEGS-PITCH-SUSPENDED": "悬空双腿大行程屈伸（专项）",
  "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE": "右腿让路偏航与踝滚转",
  "CP-LEGS-ROLL-YAW-LEFT-CLEARANCE": "左腿让路偏航与踝滚转",
  "CP-LEGS-ROLL-YAW-NO-LEFT-YAW": "无左髋偏航合并降级",
  "CP-LEGS-ROLL-YAW-NO-RIGHT-YAW": "无右髋偏航合并降级",
  "CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL": "无左踝滚转合并降级",
  "CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL": "无右踝滚转合并降级",
  "CP-ARM-RIGHT-FULL": "右臂单侧联动",
  "CP-ARM-LEFT-FULL": "左臂单侧联动",
  "CP-ARM-RIGHT-NO-ABD": "右臂免外展降级",
  "CP-ARM-LEFT-NO-ABD": "左臂免外展降级",
  "CP-ARM-RIGHT-NO-FLEX": "右臂免前举降级",
  "CP-ARM-LEFT-NO-FLEX": "左臂免前举降级",
  "CP-ARM-RIGHT-NO-ELBOW": "右臂免屈肘降级",
  "CP-ARM-LEFT-NO-ELBOW": "左臂免屈肘降级",
  "CP-GRIPPER-RIGHT-ONLY": "单右爪开合",
  "CP-GRIPPER-LEFT-ONLY": "单左爪开合",
  "CP-LEG-LEFT-PITCH-SUSPENDED": "悬空左腿大屈伸",
  "CP-LEG-RIGHT-PITCH-SUSPENDED": "悬空右腿大屈伸",
  "CP-LEG-LEFT-NO-HIP-PITCH": "左腿免髋俯仰降级",
  "CP-LEG-RIGHT-NO-HIP-PITCH": "右腿免髋俯仰降级",
  "CP-LEG-LEFT-NO-KNEE": "左腿定膝降级",
  "CP-LEG-RIGHT-NO-KNEE": "右腿定膝降级",
  "CP-LEG-LEFT-NO-ANKLE-PITCH": "左腿免踝俯仰降级",
  "CP-LEG-RIGHT-NO-ANKLE-PITCH": "右腿免踝俯仰降级",
  "CP-LEGS-YAW-STAGED": "悬空分腿双髋偏航",
  "CP-LEGS-ROLL-SPREAD": "悬空分腿双踝滚转"
};

var PLAIN_NAMES = {
  "1": "左髋偏航（左脚尖左右拧转）",
  "2": "左髋滚转（左腿向外侧分开）",
  "3": "左髋俯仰（左大腿前后抬摆）",
  "4": "左膝关节（左腿屈伸弯曲）",
  "5": "左踝俯仰（左脚掌上下勾脚/压脚）",
  "6": "左踝滚转（左脚掌左右侧翻）",
  "7": "右髋偏航（右脚尖左右拧转）",
  "8": "右髋滚转（右腿向外侧分开）",
  "9": "右髋俯仰（右大腿前后抬摆）",
  "10": "右膝关节（右腿屈伸弯曲）",
  "11": "右踝俯仰（右脚掌上下勾脚/压脚）",
  "12": "右踝滚转（右脚掌左右侧翻）",
  "13": "右肩前举（右臂向前/后摆动）",
  "14": "右肩外展（右臂向体侧平举展开）",
  "15": "右肘关节（右小臂弯曲屈肘）",
  "16": "左肩前举（左臂向前/后摆动）",
  "17": "左肩外展（左臂向体侧平举展开）",
  "18": "左肘关节（左小臂弯曲屈肘）",
  "19": "右手爪（右手张开/闭合）",
  "20": "左手爪（左手张开/闭合）",
  "21": "头部水平（左右转头/摇头）",
  "22": "头部俯仰（上下抬头/低头/点头）"
};

function caseShortTitle(testId) {
  if (SHORT_TITLES[testId]) return SHORT_TITLES[testId];
  if (testId && testId.indexOf("SJ-") === 0) {
    var num = Number(testId.slice(3));
    if (num >= 1 && num <= 22) return "单轴 J" + num + " " + jointShort(num);
  }
  return testId || "";
}

function plainName(id) {
  return PLAIN_NAMES[id] || ('J' + id);
}

function jointShort(id) {
  var n = plainName(id);
  var i = n.indexOf('（');
  return i >= 0 ? n.slice(0, i) : n;
}

function hwLabel(status) {
  if (status === 'dual_hw' || status === 'both') return '两代机实测✓';
  if (status === 'gen2_hw' || status === 'r2') return '二代机实测✓';
  if (status === 'draft') return '草案(仅仿真)';
  return '可实机试运行';
}

function hwTone(status) {
  if (status === 'dual_hw' || status === 'both' || status === 'gen2_hw' || status === 'r2') return 'ok';
  if (status === 'draft') return 'muted';
  return 'blue';
}

function hwShort(status) {
  if (status === 'dual_hw' || status === 'both' || status === 'gen2_hw' || status === 'r2') return '实测✓';
  return '预演';
}

function barBadge(status) {
  if (status === 'dual_hw' || status === 'both') return '✓两代机';
  if (status === 'gen2_hw' || status === 'r2') return '✓二代机';
  return '仿真通过';
}
