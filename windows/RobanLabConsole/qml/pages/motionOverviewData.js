// 运动测试总览数据（22 关节标准用例与降级用例元数据）
.pragma library

var QUICK_IDS = [
  "CP-LEGS-PITCH-SUSPENDED",
  "CP-LEGS-ROLL-YAW-SUSPENDED",
  "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE",
  "CP-LEGS-YAW-STAGED",
  "CP-ARMS-FULL",
  "CP-ARM-RIGHT-NO-ABD",
  "CP-ARM-RIGHT-NO-FLEX",
  "CP-ARM-RIGHT-NO-ELBOW",
  "CP-GRIPPERS-SYNC",
  "CP-HEAD-SWEEP",
  "CP-LEGS-SQUAT-STAND",
  "CP-LEGS-SWAY-STAND",
  "CP-LEG-LEFT-NO-KNEE"
];

var CATEGORIES = [
  {
    "key": "primary",
    "label": "全健康主联动",
    "count": 8
  },
  {
    "key": "degraded_arm",
    "label": "手臂/双爪降级",
    "count": 11
  },
  {
    "key": "degraded_leg",
    "label": "悬空腿部降级",
    "count": 22
  },
  {
    "key": "single",
    "label": "22 单轴 SJ",
    "count": 22
  },
  {
    "key": "legacy_ext",
    "label": "其余兼容/草案",
    "count": 15
  },
  {
    "key": "all",
    "label": "全部",
    "count": 78
  }
];

var GROUPS = [
  {
    "key": "head",
    "title": "头部（21–22 · 平地可测）",
    "ids": [
      21,
      22
    ],
    "color": "#0284c7"
  },
  {
    "key": "arms",
    "title": "双臂与双爪（13–20 · 平地可测）",
    "ids": [
      13,
      14,
      15,
      19,
      16,
      17,
      18,
      20
    ],
    "color": "#16a34a"
  },
  {
    "key": "left_leg",
    "title": "左腿（1–6 · 1 号须悬空）",
    "ids": [
      1,
      2,
      3,
      4,
      5,
      6
    ],
    "color": "#d97706"
  },
  {
    "key": "right_leg",
    "title": "右腿（7–12 · 7 号须悬空）",
    "ids": [
      7,
      8,
      9,
      10,
      11,
      12
    ],
    "color": "#7c3aed"
  }
];

var BARS = [
  "CP-LEGS-PITCH-SUSPENDED",
  "CP-LEGS-ROLL-YAW-SUSPENDED",
  "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE",
  "CP-LEGS-YAW-STAGED",
  "CP-LEG-LEFT-NO-HIP-PITCH",
  "CP-LEG-LEFT-NO-KNEE",
  "CP-LEG-LEFT-NO-ANKLE-PITCH",
  "CP-ARM-RIGHT-FULL",
  "CP-ARM-RIGHT-ALT",
  "CP-ARM-RIGHT-NO-ABD",
  "CP-ARM-RIGHT-NO-FLEX",
  "CP-ARM-RIGHT-NO-ELBOW",
  "CP-GRIPPER-RIGHT-ONLY"
];

var EXAMPLES = ["右胳膊平举抬不起来","左臂没事，就是右腿分不开","右手抬不起来","左膝盖弯不了，右肩前举正常但侧举扫齿"];

var PRESETS = [
  {
    "label": "全健康",
    "csv": ""
  },
  {
    "label": "右肩外展 J14 故障",
    "csv": "14",
    "caseId": "CP-ARM-RIGHT-NO-ABD"
  },
  {
    "label": "左髋滚转 J2 故障",
    "csv": "2",
    "caseId": "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE"
  },
  {
    "label": "左膝 J4 故障",
    "csv": "4",
    "caseId": "CP-LEG-LEFT-NO-KNEE"
  },
  {
    "label": "双髋滚转 J2+J8 故障",
    "csv": "2,8"
  }
];

var SHORT_TITLES = {
  "CP-LEGS-PITCH-SUSPENDED": "悬空双腿大屈伸",
  "CP-LEGS-ROLL-YAW-SUSPENDED": "悬空分腿偏航与踝滚转",
  "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE": "右腿让路偏航与踝滚转",
  "CP-LEGS-ROLL-YAW-LEFT-CLEARANCE": "左腿让路偏航与踝滚转",
  "CP-LEGS-YAW-STAGED": "悬空分腿双髋偏航",
  "CP-ARMS-FULL": "双臂全行程联动",
  "CP-ARM-RIGHT-FULL": "右臂全行程",
  "CP-ARM-LEFT-FULL": "左臂全行程",
  "CP-ARM-RIGHT-ALT": "右臂前举备用路径",
  "CP-ARM-RIGHT-NO-ABD": "右臂免外展降级",
  "CP-ARM-LEFT-NO-ABD": "左臂免外展降级",
  "CP-ARM-RIGHT-NO-FLEX": "右臂免前举降级",
  "CP-ARM-LEFT-NO-FLEX": "左臂免前举降级",
  "CP-ARM-RIGHT-NO-ELBOW": "右臂免屈肘降级",
  "CP-ARM-LEFT-NO-ELBOW": "左臂免屈肘降级",
  "CP-GRIPPERS-SYNC": "双爪同步开合",
  "CP-GRIPPER-RIGHT-ONLY": "单右爪开合",
  "CP-GRIPPER-LEFT-ONLY": "单左爪开合",
  "CP-HEAD-SWEEP": "头部水平与俯仰扫动",
  "CP-LEGS-SQUAT-STAND": "平地闭链深蹲",
  "CP-LEGS-SWAY-STAND": "平地闭链侧摆",
  "CP-LEG-LEFT-NO-HIP-PITCH": "左腿免髋俯仰降级",
  "CP-LEG-LEFT-NO-KNEE": "左腿定膝降级",
  "CP-LEG-LEFT-NO-ANKLE-PITCH": "左腿免踝俯仰降级"
};

var KPI = [
  {
    "value": "78",
    "label": "标准与降级用例总数",
    "sub": "60 项可实机试运行 · 18 项草案"
  },
  {
    "value": "35.6 s",
    "label": "全健康悬空总时长（2 组）",
    "sub": "俯仰大屈伸 14.9s + 分腿偏航/踝滚转 20.7s"
  },
  {
    "value": "19.8 s",
    "label": "单侧髋让路组合时长",
    "sub": "单次让路连测偏航 ±16° 与踝滚转 ±14°"
  },
  {
    "value": "口语报障",
    "label": "自然语言解析 + 歧义追问",
    "sub": "无需记关节号 · 22 单轴故障零遗漏"
  }
];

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

var CASES = {
  "SJ-01": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-02": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-03": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-04": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-05": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.22,
    "note": "单轴 ±8°"
  },
  "SJ-06": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-07": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-08": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-09": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-10": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-11": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.22,
    "note": "单轴 ±8°"
  },
  "SJ-12": {
    "category": "single",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "SJ-13": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "SJ-14": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 5.8,
    "note": "单轴 ±25°"
  },
  "SJ-15": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±20°"
  },
  "SJ-16": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "SJ-17": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 5.8,
    "note": "单轴 ±25°"
  },
  "SJ-18": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±20°"
  },
  "SJ-19": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 4.8,
    "note": "单轴 ±20°"
  },
  "SJ-20": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 4.8,
    "note": "单轴 ±20°"
  },
  "SJ-21": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "SJ-22": {
    "category": "single",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 6,
    "note": "单轴 ±12°"
  },
  "AX-HEAD-PAN": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "AX-HEAD-TILT": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 6,
    "note": "单轴 ±12°"
  },
  "AX-R-SHOULDER-FLEX": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "AX-R-SHOULDER-ABD": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 5.8,
    "note": "单轴 ±25°"
  },
  "AX-R-ELBOW": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±20°"
  },
  "AX-L-SHOULDER-FLEX": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "AX-L-SHOULDER-ABD": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 5.8,
    "note": "单轴 ±25°"
  },
  "AX-L-ELBOW": {
    "category": "legacy_ext",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±20°"
  },
  "CP-LR-SYMMETRY": {
    "category": "legacy_ext",
    "hwStatus": "draft",
    "speed": 15,
    "durationSec": 7.2,
    "note": "单轴 ±15°"
  },
  "RP-ARMS-REFERENCE": {
    "category": "legacy_ext",
    "hwStatus": "draft",
    "speed": 15,
    "durationSec": 3.8,
    "note": "单轴 ±15°"
  },
  "LG-HIP-SUSPENDED": {
    "category": "legacy_ext",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "LG-KNEE-SUSPENDED": {
    "category": "legacy_ext",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.2,
    "note": "单轴 ±8°"
  },
  "LG-ANKLE-SUSPENDED": {
    "category": "legacy_ext",
    "hwStatus": "draft",
    "speed": 8,
    "durationSec": 7.22,
    "note": "单轴 ±8°"
  },
  "CP-HEAD-SWEEP": {
    "category": "primary",
    "hwStatus": "both",
    "speed": 20,
    "durationSec": 22.54,
    "note": "水平 ±45° 回中 → 俯仰 +30°/−14°"
  },
  "CP-ARMS-FULL": {
    "category": "primary",
    "hwStatus": "both",
    "speed": 22,
    "durationSec": 39.3,
    "note": "双肩侧展 ±45° 预备 → 前摆75°/后摆30° → 屈肘75° → 外展±10°"
  },
  "CP-ARM-LEFT-FULL": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 22,
    "durationSec": 39.3,
    "note": "左肩侧展 45° → 前后摆 → 屈肘 75° → 外展 10°"
  },
  "CP-GRIPPERS-SYNC": {
    "category": "primary",
    "hwStatus": "both",
    "speed": 18,
    "durationSec": 17.2,
    "note": "双肩前抬 ±25° 避腿 → 双爪开合 30° ×2"
  },
  "CP-LEGS-SQUAT-STAND": {
    "category": "primary",
    "hwStatus": "both",
    "speed": 18,
    "durationSec": 11.56,
    "note": "平地闭链起身→下蹲（q3+q4−q5=0，双脚水平）"
  },
  "CP-LEGS-SWAY-STAND": {
    "category": "primary",
    "hwStatus": "both",
    "speed": 6,
    "durationSec": 10.82,
    "note": "平地闭链平行四边形侧摆 ±9°（Δ2=Δ6=Δ8=Δ12）"
  },
  "CP-LEGS-ROLL-SPREAD": {
    "category": "legacy_ext",
    "hwStatus": "r2",
    "speed": 16,
    "durationSec": 11.06,
    "note": "兼容保留：悬空分腿 ±20° → 双踝滚转 ±16°（16°/s）"
  },
  "CP-LEGS-YAW-STAGED": {
    "category": "primary",
    "hwStatus": "both",
    "speed": 16,
    "durationSec": 14.04,
    "note": "平地后补测：16°/s · 悬空分腿 ±16° → 双髋偏航 ±26°，14.0s"
  },
  "CP-ARM-RIGHT-ALT": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 20,
    "durationSec": 38.22,
    "note": "坏 J14 备用路线：前摆 −75°/后摆 30° → 屈肘 −75° → 开爪 −30°"
  },
  "CP-LEGS-SUSPENDED-FULL": {
    "category": "legacy_ext",
    "hwStatus": "draft",
    "speed": 12,
    "durationSec": 52.3,
    "note": "悬空 12 轴大行程草案（1/7 ±30°、膝 ±95°、分腿 ±28°，未开放实机）"
  },
  "CP-ARM-RIGHT-FULL": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 22,
    "durationSec": 39.3,
    "note": "右肩侧展 −45° → 前后摆 → 屈肘 −75° → 外展 −10°"
  },
  "CP-ARM-RIGHT-NO-ABD": {
    "category": "degraded_arm",
    "hwStatus": "r2",
    "speed": 10,
    "durationSec": 27.64,
    "note": "坏 J14 降级：先前举 −25° 避躯干 → 前举 −35° → 屈肘 −40° → 开爪 −20°"
  },
  "CP-ARM-LEFT-NO-ABD": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 10,
    "durationSec": 27.64,
    "note": "坏 J17 降级：先前举 +25° 避躯干 → 前举 +35° → 屈肘 +40° → 开爪 +20°"
  },
  "CP-ARM-RIGHT-NO-FLEX": {
    "category": "degraded_arm",
    "hwStatus": "r2",
    "speed": 10,
    "durationSec": 30.24,
    "note": "坏 J13 降级：先侧展 −45° 避大腿 → 屈肘 −40° → 开爪 −20° → 外展 −25°"
  },
  "CP-ARM-LEFT-NO-FLEX": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 10,
    "durationSec": 30.24,
    "note": "坏 J16 降级：先侧展 +45° 避大腿 → 屈肘 +40° → 开爪 +20° → 外展 +25°"
  },
  "CP-ARM-RIGHT-NO-ELBOW": {
    "category": "degraded_arm",
    "hwStatus": "r2",
    "speed": 10,
    "durationSec": 36.64,
    "note": "坏 J15 降级：侧展 −45° → 肩前摆 −35°/后摆 +10° → 开爪 −20° → 外展 −25°"
  },
  "CP-ARM-LEFT-NO-ELBOW": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 10,
    "durationSec": 36.64,
    "note": "坏 J18 降级：侧展 +45° → 肩前摆 +35°/后摆 −10° → 开爪 +20° → 外展 +25°"
  },
  "CP-GRIPPER-RIGHT-ONLY": {
    "category": "degraded_arm",
    "hwStatus": "r2",
    "speed": 15,
    "durationSec": 20,
    "note": "坏左爪/左肩降级：右肩前抬 −25° → 右爪开合 −30° ×2"
  },
  "CP-GRIPPER-LEFT-ONLY": {
    "category": "degraded_arm",
    "hwStatus": "sim",
    "speed": 15,
    "durationSec": 20,
    "note": "坏右爪/右肩降级：左肩前抬 +25° → 左爪开合 +30° ×2"
  },
  "CP-LEGS-PITCH-SUSPENDED": {
    "category": "primary",
    "hwStatus": "r2",
    "speed": 22,
    "durationSec": 14.9,
    "note": "悬空大行程：22°/s · 接近伸直(3,−6,−3) → 大屈(55,−90,−37) → 屈曲位踝反转(−6)，14.9s"
  },
  "CP-LEG-LEFT-PITCH-SUSPENDED": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 22,
    "durationSec": 14.9,
    "note": "右腿坏损时左腿大行程：22°/s · 伸直(3,−6,−3) → 大屈(55,−90,−37) → 踝反转(−6)"
  },
  "CP-LEG-RIGHT-PITCH-SUSPENDED": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 22,
    "durationSec": 14.9,
    "note": "左腿坏损时右腿大行程：22°/s · 镜像伸直 → 大屈 → 踝反转"
  },
  "CP-LEG-LEFT-NO-HIP-PITCH": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 22,
    "durationSec": 14.9,
    "note": "坏 J3：22°/s · 左膝 −6°↔−90° + 左踝 −3°↔−37°→−6°"
  },
  "CP-LEG-RIGHT-NO-HIP-PITCH": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 22,
    "durationSec": 14.9,
    "note": "坏 J9：22°/s · 右膝 +6°↔+90° + 右踝 +3°↔+37°→+6°"
  },
  "CP-LEG-LEFT-NO-KNEE": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 20,
    "durationSec": 12.02,
    "note": "坏 J4：20°/s · 定膝左髋 5°↔38° + 左踝 −3°↔−37°（12.0s）"
  },
  "CP-LEG-RIGHT-NO-KNEE": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 20,
    "durationSec": 12.02,
    "note": "坏 J10：20°/s · 定膝右髋 −5°↔−38° + 右踝 +3°↔+37°（12.0s）"
  },
  "CP-LEG-LEFT-NO-ANKLE-PITCH": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 20,
    "durationSec": 13.58,
    "note": "坏 J5：20°/s · 左髋膝同步伸展(3,−6) → 大屈(55,−90)（13.6s）"
  },
  "CP-LEG-RIGHT-NO-ANKLE-PITCH": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 20,
    "durationSec": 13.58,
    "note": "坏 J11：20°/s · 右髋膝同步伸展 → 大屈（13.6s）"
  },
  "CP-LEGS-ROLL-YAW-SUSPENDED": {
    "category": "primary",
    "hwStatus": "sim",
    "speed": 17,
    "durationSec": 20.68,
    "note": "【合并主用例】17°/s · 一次分腿 ±20° 连测双髋偏航 ±26° → 归零 → 双踝滚转 ±16°，仅 20.7s"
  },
  "CP-LEGS-ROLL-YAW-NO-LEFT-YAW": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 17,
    "durationSec": 20.68,
    "note": "坏 J1 合并：一次分腿 ±20° 连测右髋偏航 J7(±26°) + 双踝滚转(±16°)"
  },
  "CP-LEGS-ROLL-YAW-NO-RIGHT-YAW": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 17,
    "durationSec": 20.68,
    "note": "坏 J7 合并：一次分腿 ±20° 连测左髋偏航 J1(±26°) + 双踝滚转(±16°)"
  },
  "CP-LEGS-ROLL-YAW-NO-LEFT-ANKLE-ROLL": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 17,
    "durationSec": 20.68,
    "note": "坏 J6 合并：一次分腿 ±20° 连测双髋偏航(±26°) + 右踝滚转 J12(±16°)"
  },
  "CP-LEGS-ROLL-YAW-NO-RIGHT-ANKLE-ROLL": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 17,
    "durationSec": 20.68,
    "note": "坏 J12 合并：一次分腿 ±20° 连测双髋偏航(±26°) + 左踝滚转 J6(±16°)"
  },
  "CP-LEGS-ROLL-YAW-RIGHT-CLEARANCE": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 14,
    "durationSec": 19.82,
    "note": "坏 J2 单侧让路：借右腿 J8=+22° 单次让路连测偏航 ±16° + 踝滚转 ±14°，19.8s"
  },
  "CP-LEGS-ROLL-YAW-LEFT-CLEARANCE": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 14,
    "durationSec": 19.82,
    "note": "坏 J8 单侧让路：借左腿 J2=−22° 单次让路连测偏航 ±16° + 踝滚转 ±14°，19.8s"
  },
  "CP-LEG-LEFT-YAW-STAGED": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 16,
    "durationSec": 14.04,
    "note": "多轴回退：双髋分腿 ±16° → 单测左髋偏航 J1 ±26°"
  },
  "CP-LEG-RIGHT-YAW-STAGED": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 16,
    "durationSec": 14.04,
    "note": "多轴回退：双髋分腿 ±16° → 单测右髋偏航 J7 ±26°"
  },
  "CP-LEG-LEFT-ROLL-SPREAD": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 16,
    "durationSec": 11.06,
    "note": "多轴回退：双髋分腿 ±20° → 单测左踝滚转 J6 ±16°"
  },
  "CP-LEG-RIGHT-ROLL-SPREAD": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 16,
    "durationSec": 11.06,
    "note": "多轴回退：双髋分腿 ±20° → 单测右踝滚转 J12 ±16°"
  },
  "CP-LEGS-YAW-RIGHT-CLEARANCE": {
    "category": "degraded_leg",
    "hwStatus": "r2",
    "speed": 14,
    "durationSec": 12.84,
    "note": "多轴回退：坏 J2 借 J8=+22° 让路测 1/7 偏航 ±16°（14°/s）"
  },
  "CP-LEGS-YAW-LEFT-CLEARANCE": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 14,
    "durationSec": 12.84,
    "note": "多轴回退：坏 J8 借 J2=−22° 让路测 1/7 偏航 ±16°（14°/s）"
  },
  "CP-LEGS-ANKLE-ROLL-RIGHT-CLEARANCE": {
    "category": "degraded_leg",
    "hwStatus": "r2",
    "speed": 14,
    "durationSec": 11.98,
    "note": "多轴回退：坏 J2 借 J8=+22° 让路测 6/12 踝滚转 ±14°（14°/s）"
  },
  "CP-LEGS-ANKLE-ROLL-LEFT-CLEARANCE": {
    "category": "degraded_leg",
    "hwStatus": "sim",
    "speed": 14,
    "durationSec": 11.98,
    "note": "多轴回退：坏 J8 借 J2=−22° 让路测 6/12 踝滚转 ±14°（14°/s）"
  }
};

function caseMeta(testId) {
  return CASES[testId] || null;
}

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
  if (status === 'both') return '两代机实测✓';
  if (status === 'r2') return '二代机实测✓';
  if (status === 'draft') return '草案(仅仿真)';
  return '可实机试运行';
}

function hwTone(status) {
  if (status === 'both' || status === 'r2') return 'ok';
  if (status === 'draft') return 'muted';
  return 'blue';
}

function hwShort(status) {
  if (status === 'both' || status === 'r2') return '实测✓';
  return '预演';
}

function barBadge(status) {
  if (status === 'both') return '✓两代机';
  if (status === 'r2') return '✓二代机';
  return '仿真通过';
}
