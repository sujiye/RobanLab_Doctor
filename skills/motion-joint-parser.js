'use strict';
/**
 * motion-joint-parser —— 运动前自然语言故障关节申报解析器。
 *
 * 将学生口语描述（如“右胳膊平举抬不起来”、“左臂没事，就是右腿分不开”）
 * 映射为精确关节 ID 集合；识别正常排除句、歧义句与未识别片段并给出通俗确认问题。
 * 纯本地规则，离线可用。
 */

const { joints } = require('../motion/joint-map.json');

const JOINT_BY_ID = new Map(joints.map(j => [j.id, j]));

const PLAIN_NAMES = {
  1: '左髋偏航（左脚尖左右拧转）',
  2: '左髋滚转（左腿向外侧分开）',
  3: '左髋俯仰（左大腿前后抬摆）',
  4: '左膝关节（左腿屈伸弯曲）',
  5: '左踝俯仰（左脚掌上下勾脚/压脚）',
  6: '左踝滚转（左脚掌左右侧翻）',
  7: '右髋偏航（右脚尖左右拧转）',
  8: '右髋滚转（右腿向外侧分开）',
  9: '右髋俯仰（右大腿前后抬摆）',
  10: '右膝关节（右腿屈伸弯曲）',
  11: '右踝俯仰（右脚掌上下勾脚/压脚）',
  12: '右踝滚转（右脚掌左右侧翻）',
  13: '右肩前举（右臂向前/后摆动）',
  14: '右肩外展（右臂向体侧平举展开）',
  15: '右肘关节（右小臂弯曲屈肘）',
  16: '左肩前举（左臂向前/后摆动）',
  17: '左肩外展（左臂向体侧平举展开）',
  18: '左肘关节（左小臂弯曲屈肘）',
  19: '右手爪（右手张开/闭合）',
  20: '左手爪（左手张开/闭合）',
  21: '头部水平（左右转头/摇头）',
  22: '头部俯仰（上下抬头/低头/点头）'
};

/** 面向前端与 3D 示意页的通俗动作速选字典（左右均以机器人自身为准）。 */
const SYMPTOM_CATALOG = [
  { key: 'head_pan', region: 'head', label: '左右转头 / 摇头', jointIds: [21], aliases: ['转头', '摇头', '左右看'] },
  { key: 'head_tilt', region: 'head', label: '上下点头 / 抬头低头', jointIds: [22], aliases: ['点头', '抬头', '低头'] },
  { key: 'arm_abduction', region: 'arm', label: '胳膊向身体侧面平举展开', leftJointIds: [17], rightJointIds: [14], aliases: ['侧平举', '平举', '外展', '往外抬'] },
  { key: 'arm_flexion', region: 'arm', label: '胳膊向前平举 / 前后摆动', leftJointIds: [16], rightJointIds: [13], aliases: ['前平举', '前举', '前后摆'] },
  { key: 'arm_elbow', region: 'arm', label: '小臂屈肘弯曲', leftJointIds: [18], rightJointIds: [15], aliases: ['手肘', '胳膊肘', '弯胳膊'] },
  { key: 'gripper', region: 'gripper', label: '手爪张开 / 闭合抓取', leftJointIds: [20], rightJointIds: [19], aliases: ['手爪', '手指', '张不开', '合不上'] },
  { key: 'hip_yaw', region: 'hip', label: '脚尖左右拧转（髋偏航）', leftJointIds: [1], rightJointIds: [7], aliases: ['转脚尖', '内八', '外八', '髋偏航'] },
  { key: 'hip_roll', region: 'hip', label: '腿向身体两侧分开（髋外展）', leftJointIds: [2], rightJointIds: [8], aliases: ['分腿', '分不开', '劈叉', '侧抬腿'] },
  { key: 'hip_pitch', region: 'hip', label: '大腿向前抬起 / 后摆', leftJointIds: [3], rightJointIds: [9], aliases: ['抬大腿', '前踢', '迈步'] },
  { key: 'knee', region: 'knee', label: '膝盖弯曲 / 伸直', leftJointIds: [4], rightJointIds: [10], aliases: ['膝盖', '弯腿', '屈膝'] },
  { key: 'ankle_pitch', region: 'ankle', label: '脚掌上下勾脚 / 压脚', leftJointIds: [5], rightJointIds: [11], aliases: ['勾脚', '压脚', '踮脚'] },
  { key: 'ankle_roll', region: 'ankle', label: '脚掌左右侧翻（踝滚转）', leftJointIds: [6], rightJointIds: [12], aliases: ['翻脚掌', '侧翻', '崴脚'] }
];

const EXPLICIT_HEALTHY_NEG_SRC = '(?:没有|没|无|不)(?:卡住|卡死|卡顿|卡着|卡|异常|故障|坏掉|坏了|坏|损坏|异响|响声|发响|响|发烫|过热|烫|装歪|歪斜|歪了|歪|偏转|松动|松了|打滑|扫齿|抖动|发抖|抖|毛病|问题)';
const EXPLICIT_HEALTHY_NEG_RE = new RegExp(EXPLICIT_HEALTHY_NEG_SRC, 'g');
const EXPLICIT_HEALTHY_NEG_TEST_RE = new RegExp(EXPLICIT_HEALTHY_NEG_SRC);
const FAULT_SIGNAL_RE = /(不正常|不能正常|无法正常|没法正常|不能顺利|无法顺利|不顺畅|不顺|不太顺|不好使|不灵|不太灵|不听使唤|不能(?:弯|抬|举|转|翻|张|合|分|动|伸|摆|点|摇|勾|压|侧举|前举|平举|外展)|无法(?:弯|抬|举|转|翻|张|合|分|动|伸|摆|点|摇|勾|压|侧举|前举|平举|外展)|不行|不可以|没法|没动|动不了|动不得|抬不起|抬不了|举不起|举不了|弯不了|弯不动|伸不直|伸不了|转不了|转不动|拧不动|摇不了|摇不动|点不了|低不下|仰不起|分不开|打不开|张不开|合不上|合不拢|闭不上|翻不了|翻不动|勾不了|压不了|翘不了|握不住|抓不住|捏不住|没有力气|没力气|无力|卡死|卡住|卡顿|卡了|卡着|扫齿|打滑|滑齿|异响|响声|发响|会响|咔咔|卡卡|咯噔|发烫|过热|很烫|烫手|装歪|歪了|偏了|偏转|歪斜|卡偏|抖动|发抖|颤抖|松动|松了|掉线|坏了|坏掉|损坏|故障|异常|回不去|归不了位|回不来)/;
const HEALTHY_RE = /(没事|正常|好的|很好|好好的|挺顺|很顺|顺畅|可以|修好了|已经好了|恢复了|正常了|没事了)/;
const REPAIRED_RE = /(修好了|已经好了|恢复了|正常了|没事了)/;
const MISALIGNED_RE = /(装歪|歪了|偏了|偏转|歪斜|卡偏)/;

function describeJoint(id) {
  const j = JOINT_BY_ID.get(id);
  return {
    id,
    label: j ? j.label : `J${id}`,
    plainName: PLAIN_NAMES[id] || (j ? j.label : `J${id}`),
    mappingStatus: (j && j.status) || 'pending_hardware_check'
  };
}

function extractSymptom(clause) {
  if (/(扫齿|打滑|滑齿)/.test(clause)) return 'gear_slip';
  if (/(卡死|卡住|卡顿|卡了|卡着)/.test(clause)) return 'jammed';
  if (/(异响|响声|发响|会响|咔咔|卡卡|咯噔)/.test(clause)) return 'noise';
  if (/(发烫|过热|很烫|烫手)/.test(clause)) return 'overheat';
  if (MISALIGNED_RE.test(clause)) return 'misaligned';
  if (/(抖动|发抖|颤抖)/.test(clause)) return 'jitter';
  if (/(无力|没力气|没有力气|松动|松了)/.test(clause)) return 'weak_or_loose';
  if (/(掉线|无响应|通信)/.test(clause)) return 'offline';
  if (/(动不了|抬不起|抬不了|举不起|弯不了|分不开|转不了|翻不了|翻不动|张不开|合不上|打不开|勾不了|压不了|回不去)/.test(clause)) {
    return 'limited_motion';
  }
  return 'fault';
}

function detectSides(clause) {
  // 剔除表示运动方向和次数的词，避免把“左右翻/两次”误判为双侧
  const probe = clause
    .replace(/左右(?:翻|转|摇|摆|歪|看|晃|动|拧|偏)/g, '')
    .replace(/两(?:次|下|遍|回|秒|分钟|度|天|轮|边抬|边张|边打)/g, '');
  const hasBoth = /(双(?:臂|手|爪|肩|肘|腿|膝|髋|踝|脚|侧|边)?|两(?:只|条|个|侧|边)|两侧|两边|左右(?:臂|胳膊|手臂|肩|肘|手|爪|腿|膝|髋|胯|踝|脚))/.test(probe);
  const hasLeft = /左/.test(probe);
  const hasRight = /右/.test(probe);
  if (hasBoth || (hasLeft && hasRight)) return ['left', 'right'];
  if (hasLeft) return ['left'];
  if (hasRight) return ['right'];
  return [];
}

function splitIntoSegments(input) {
  // 先保护 "14、15号" 或 "J14、J15" 这类顿号并列编号，避免拆断
  const protectedText = input.replace(/((?:[Jj]\s*)?\d{1,2})\s*、\s*(?=(?:[Jj]\s*)?\d{1,2}(?:\s*号)?)/g, '$1§NUMSEP§');
  const rawParts = protectedText
    .split(/[，,。；;！!？?\n、]+|(?:\s*(?:以及|还有|并且|而且|另外|同时)\s*)|(?:和(?=(?:左|右|双|两|头|脖|手|臂|胳膊|肩|肘|腿|膝|踝|脚|髋|胯|[Jj]\s*\d|第\s*\d|\d{1,2}\s*号)))/)
    .map(s => s.replace(/§NUMSEP§/g, '、').trim())
    .filter(Boolean);

  const segments = [];
  for (const part of rawParts) {
    // 识别纠正结构：“不是A而是B” / “不是A是B”
    const corr = part.match(/^(不是.+?)(?:而是|，是|,是|是)(.+)$/);
    if (corr) {
      segments.push({ text: corr[1].trim(), isExcludedPrefix: true, isContrast: false });
      segments.push({ text: corr[2].trim(), isExcludedPrefix: false, isContrast: true });
      continue;
    }
    // 识别转折连接：“A但是B” / “A但B” / “A不过B” / “A就是B”
    const contrastSplit = part.split(/(?=(?:但是|但|不过|可是|然而|只是|就是))/);
    if (contrastSplit.length > 1) {
      contrastSplit.forEach((sub, idx) => {
        const cleaned = sub.trim();
        if (!cleaned) return;
        segments.push({
          text: idx > 0 ? cleaned.replace(/^(?:但是|但|不过|可是|然而|只是|就是)/, '').trim() : cleaned,
          rawText: cleaned,
          isExcludedPrefix: false,
          isContrast: idx > 0
        });
      });
      continue;
    }
    segments.push({ text: part, rawText: part, isExcludedPrefix: /^不是/.test(part), isContrast: false });
  }
  return segments.filter(s => s.text);
}

function extractExplicitIds(clause) {
  const ids = [];
  let stripped = clause;

  // 1) 并列编号：“14、15号关节” / “14、15号”
  const listRe = /(?<![0-9A-Za-z])(\d{1,2}(?:\s*、\s*\d{1,2})+)\s*号(?:关节|舵机|轴)?(?![0-9A-Za-z]|(?:机|机器|机器人|台|实验室|组|桌|位|实验))/g;
  stripped = stripped.replace(listRe, (full, nums) => {
    const parsed = nums.split(/\s*、\s*/).map(Number);
    if (parsed.every(n => Number.isInteger(n) && n >= 1 && n <= 22)) {
      ids.push(...parsed);
      return ' ';
    }
    return full;
  });

  // 2) J14 / j4
  const jRe = /(?<![0-9A-Za-z])[Jj]\s*(\d{1,2})(?![0-9A-Za-z])/g;
  stripped = stripped.replace(jRe, (full, num) => {
    const n = Number(num);
    if (Number.isInteger(n) && n >= 1 && n <= 22) {
      ids.push(n);
      return ' ';
    }
    return full;
  });

  // 3) 第14个关节 / 第14号舵机（必须带 关节/舵机/轴，避免命中“第3次测试”）
  const ordRe = /(?<![0-9A-Za-z])第\s*(\d{1,2})\s*(?:号|个)?(?:关节|舵机|轴)/g;
  stripped = stripped.replace(ordRe, (full, num) => {
    const n = Number(num);
    if (Number.isInteger(n) && n >= 1 && n <= 22) {
      ids.push(n);
      return ' ';
    }
    return full;
  });

  // 4) 14号 / 14号关节 / 14号舵机（拒绝 114号机器 / 14号机）
  const numRe = /(?<![0-9A-Za-z])(\d{1,2})\s*号(?:关节|舵机|轴)?(?![0-9A-Za-z]|(?:机|机器|机器人|台|实验室|组|桌|位|实验))/g;
  stripped = stripped.replace(numRe, (full, num) => {
    const n = Number(num);
    if (Number.isInteger(n) && n >= 1 && n <= 22) {
      ids.push(n);
      return ' ';
    }
    return full;
  });

  return { ids: [...new Set(ids)], stripped: stripped.trim() };
}

function matchBodyJoints(clause, context) {
  const symptom = extractSymptom(clause);
  let sides = detectSides(clause);
  const resolved = [];
  const matches = [];
  const ambiguous = [];

  const addExact = (id, reason) => {
    resolved.push(id);
    matches.push({ id, ...describeJoint(id), clause, symptom, reason });
  };
  const addAmbig = (candidateIds, question) => {
    ambiguous.push({
      clause,
      symptom,
      candidates: candidateIds.map(describeJoint),
      question
    });
  };

  // 先识别各部位特征
  const headProbe = clause.replace(/(手指头|脚指头|脚趾头|指头|骨头|木头|拳头|镜头|摄像头|插头|接头|线头)/g, '');
  const isHead = /(头|脑袋|脖子|颈|视野)/.test(headProbe);
  const headPan = /(转头|摇头|左右转|左右看|水平|横转)/.test(clause) || (isHead && /(偏航|转不了|转不动|摇不了|摇不动)/.test(clause));
  const headTilt = /(点头|抬头|低头|仰头|俯仰|上下看|上下点|垂头|抬不起头|低不下头|点不了头)/.test(clause) || (isHead && /(抬不起|低不下|点不了|仰不起|上下)/.test(clause));

  const hasLegWord = /(腿|髋|胯|脚|膝|踝)/.test(clause);
  const hasHandArmLift = /(右手|左手|双手)/.test(clause) && /(抬|举|摆|甩|屈|伸|弯|平举|外展|前举|侧举)/.test(clause) && !/(爪|指|张|合|握|抓|捏|夹|开|闭)/.test(clause);
  const isGripper = !hasHandArmLift && !/(胳膊|手臂|臂|肩|肘)/.test(clause) &&
    /(手爪|夹爪|抓手|手指头|手指|爪子|手张不开|手打不开|手合不上|手闭不上|握不住|抓不住|捏不住|手握|张爪|开爪|合爪|右手(?!臂|肘|肩)|左手(?!臂|肘|肩))/.test(clause);

  const isElbow = /(胳膊肘|手肘|肘|小臂|前臂|屈肘|弯胳膊|弯手臂|弯不了胳膊|胳膊弯不了)/.test(clause);
  const isArmWord = /(胳膊|手臂|大臂|臂|肩|肩膀)/.test(clause) || hasHandArmLift;
  const isFlex = /(前平举|前举|前摆|往前抬|向前抬|往前举|向前举|后摆|往后摆|前后摆|前后甩|举高|上举)/.test(clause);
  const abdProbe = clause.replace(/前平举/g, '');
  const isAbd = /(侧平举|侧举|平举|外展|侧展|往外抬|向外抬|往旁边|向旁边|往两边|向两边|往外张|向外张|侧抬|张开臂|展臂|侧摆)/.test(abdProbe);

  const isKnee = /(膝盖|膝|跪|弯腿|小腿弯|腿弯不了|腿伸不直|屈膝|伸膝)/.test(clause);
  const isAnkle = /(脚踝|脚腕|踝|脚掌|脚背|脚板|勾脚|踮脚|压脚|翻脚|崴脚)/.test(clause);
  const anklePitch = /(勾脚|踮脚|压脚|脚背|上下|俯仰|翘脚|勾不了|压不了|翘不了)/.test(clause);
  const ankleRoll = /(翻脚|崴脚|侧翻|左右翻|左右歪|滚转|外翻|内翻|横摆|翻不了|翻不动|左右摆)/.test(clause);

  const isLegHip = /(髋|胯|大腿|腿|脚尖|分腿|分不开|劈叉|内八|外八|拧脚|转脚|迈步|前踢|侧踢)/.test(clause);
  const hipYaw = /(偏航|内八|外八|转脚|拧脚|脚尖转|髋旋转|旋腿|转不了|转不动|拧不动)/.test(clause);
  const hipRoll = /(分腿|分不开|往两边打不开|向两边打不开|劈叉|外展|侧踢|往外撇|向外撇|往外抬|向外抬|侧抬|往外张|向外张|侧展|侧摆|滚转|合不拢腿)/.test(clause);
  const hipPitch = /(抬大腿|大腿抬|大腿前抬|前踢|迈步|前后摆腿|髋俯仰|抬不起腿|腿抬不起来|往前抬|向前抬)/.test(clause);

  // 仅在转折延续且当前分句未显式给出侧别时，继承同部位侧别（如“右肩前举正常，但侧举扫齿”）
  if (!sides.length && context && context.canInherit && context.sides.length) {
    const armActionOnly = !hasLegWord && (isAbd || isFlex || isElbow);
    const legActionOnly = hasLegWord || isKnee || isAnkle || isLegHip;
    if ((context.region === 'arm' && armActionOnly) || (context.region === 'leg' && legActionOnly)) {
      sides = [...context.sides];
    }
  }

  // 1) 手爪（优先于头，防止“手指头”误判头部）
  if (isGripper) {
    if (sides.length) {
      for (const s of sides) addExact(s === 'right' ? 19 : 20, `${s === 'right' ? '右' : '左'}手爪`);
    } else {
      addAmbig([19, 20], `「${clause}」是指右手爪（J19）、左手爪（J20），还是双爪都异常？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'arm', sides };
  }

  // 2) 头部（21 水平 / 22 俯仰）
  if (isHead || ((headPan || headTilt) && !hasLegWord && !isArmWord && !isElbow)) {
    if (headPan) addExact(21, '头部水平转头');
    if (headTilt) addExact(22, '头部上下俯仰');
    if (!headPan && !headTilt) {
      addAmbig([21, 22], `「${clause}」是指左右转头（J21）、上下抬头低头（J22），还是头部两个轴都异常？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'head', sides };
  }

  // 3) 肘关节（15 右 / 18 左）
  if (isElbow) {
    if (sides.length) {
      for (const s of sides) addExact(s === 'right' ? 15 : 18, `${s === 'right' ? '右' : '左'}肘关节`);
    } else {
      addAmbig([15, 18], `「${clause}」是指右肘（J15）还是左肘（J18）？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'arm', sides };
  }

  // 4) 肩部与手臂（外展 14/17 vs 前举 13/16）
  if (isArmWord || (!hasLegWord && (isAbd || isFlex))) {
    if (isAbd && !isFlex) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'right' ? 14 : 17, `${s === 'right' ? '右' : '左'}肩外展（向体侧平举）`);
      } else {
        addAmbig([14, 17], `「${clause}」是指右肩侧平举（J14）还是左肩侧平举（J17）？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'arm', sides };
    }
    if (isFlex && !isAbd) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'right' ? 13 : 16, `${s === 'right' ? '右' : '左'}肩前举（向前/后摆动）`);
      } else {
        addAmbig([13, 16], `「${clause}」是指右肩前举（J13）还是左肩前举（J16）？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'arm', sides };
    }
    if (isAbd && isFlex) {
      if (sides.length) {
        for (const s of sides) {
          addExact(s === 'right' ? 13 : 16, `${s === 'right' ? '右' : '左'}肩前举`);
          addExact(s === 'right' ? 14 : 17, `${s === 'right' ? '右' : '左'}肩外展`);
        }
      } else {
        addAmbig([13, 14, 16, 17], `「${clause}」请确认是左肩还是右肩异常？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'arm', sides };
    }
    if (sides.length === 1) {
      const s = sides[0];
      const flexId = s === 'right' ? 13 : 16;
      const abdId = s === 'right' ? 14 : 17;
      const sideZh = s === 'right' ? '右' : '左';
      addAmbig([abdId, flexId], `「${clause}」是指${sideZh}胳膊向身体侧面平举（J${abdId}），还是往前举（J${flexId}）异常？也可同时隔离整个${sideZh}肩。`);
    } else {
      addAmbig([13, 14, 16, 17], `「${clause}」请明确是哪一侧手臂，以及是向体侧平举还是向前举异常？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'arm', sides };
  }

  // 5) 膝关节（4 左 / 10 右）
  if (isKnee) {
    if (sides.length) {
      for (const s of sides) addExact(s === 'left' ? 4 : 10, `${s === 'left' ? '左' : '右'}膝关节`);
    } else {
      addAmbig([4, 10], `「${clause}」是指左膝（J4）还是右膝（J10）？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
  }

  // 6) 脚踝（5/11 俯仰 vs 6/12 滚转）
  if (isAnkle) {
    if (anklePitch && !ankleRoll) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'left' ? 5 : 11, `${s === 'left' ? '左' : '右'}踝俯仰（上下勾脚/压脚）`);
      } else {
        addAmbig([5, 11], `「${clause}」是指左脚踝上下勾脚（J5）还是右脚踝（J11）？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
    }
    if (ankleRoll && !anklePitch) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'left' ? 6 : 12, `${s === 'left' ? '左' : '右'}踝滚转（左右翻脚掌）`);
      } else {
        addAmbig([6, 12], `「${clause}」是指左脚掌左右侧翻（J6）还是右脚掌（J12）？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
    }
    if (sides.length === 1) {
      const s = sides[0];
      const pId = s === 'left' ? 5 : 11;
      const rId = s === 'left' ? 6 : 12;
      const sideZh = s === 'left' ? '左' : '右';
      addAmbig([pId, rId], `「${clause}」是指${sideZh}脚腕上下勾脚动不了（J${pId}），还是左右翻脚掌动不了（J${rId}）？`);
    } else {
      addAmbig([5, 6, 11, 12], `「${clause}」请确认是哪只脚腕，以及是上下勾脚还是左右翻脚掌异常？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
  }

  // 7) 髋与大腿（1/7 偏航 vs 2/8 滚转 vs 3/9 俯仰）
  if (isLegHip) {
    if (hipYaw && !hipRoll && !hipPitch) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'left' ? 1 : 7, `${s === 'left' ? '左' : '右'}髋偏航（转脚尖）`);
      } else {
        addAmbig([1, 7], `「${clause}」是指左髋偏航（J1）、右髋偏航（J7），还是双侧都转不了？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
    }
    if (hipRoll && !hipYaw && !hipPitch) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'left' ? 2 : 8, `${s === 'left' ? '左' : '右'}髋外展（向外分腿）`);
      } else {
        addAmbig([2, 8], `「${clause}」是指左腿向外分开（J2）还是右腿向外分开（J8）？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
    }
    if (hipPitch && !hipYaw && !hipRoll) {
      if (sides.length) {
        for (const s of sides) addExact(s === 'left' ? 3 : 9, `${s === 'left' ? '左' : '右'}髋俯仰（抬大腿）`);
      } else {
        addAmbig([3, 9], `「${clause}」是指左大腿前抬（J3）还是右大腿前抬（J9）？`);
      }
      return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
    }
    if (sides.length === 1) {
      const s = sides[0];
      const ids = s === 'left' ? [1, 2, 3] : [7, 8, 9];
      const sideZh = s === 'left' ? '左' : '右';
      addAmbig(ids, `「${clause}」是指${sideZh}腿前后抬大腿（J${ids[2]}）、向外分腿（J${ids[1]}），还是转脚尖（J${ids[0]}）？`);
    } else {
      addAmbig([2, 3, 4, 8, 9, 10], `「${clause}」请补充是左腿还是右腿，以及具体哪个动作（抬大腿/弯膝盖/分腿/转脚尖）异常？`);
    }
    return { resolved, matches, ambiguous, matched: true, region: 'leg', sides };
  }

  return { resolved: [], matches: [], ambiguous: [], matched: false, region: null, sides };
}

function parseJointFaults(rawText) {
  const input = String(rawText || '').normalize('NFKC').trim();
  if (!input) {
    return {
      text: '',
      status: 'pending_confirmation',
      resolvedJointIds: [],
      matches: [],
      excluded: [],
      repairedSuggestions: [],
      ambiguous: [],
      unmatched: [],
      needsClarification: false,
      poseCheckRequired: false
    };
  }

  if (/^(无|没有|都没坏|没坏|没有坏(?:的|的关节)?|没有损坏(?:的关节)?|全正常|全部正常|都正常|关节都正常|一切正常|无故障|没有问题|正常)$/.test(input.replace(/[。！!.，,\s]/g, ''))) {
    return {
      text: input,
      status: 'pending_confirmation',
      resolvedJointIds: [],
      matches: [],
      excluded: [input],
      repairedSuggestions: [],
      ambiguous: [],
      unmatched: [],
      needsClarification: false,
      poseCheckRequired: false
    };
  }

  const segments = splitIntoSegments(input);
  const resolvedSet = new Set();
  const matches = [];
  const excluded = [];
  const repairedSet = new Set();
  const ambiguous = [];
  const unmatched = [];
  let poseCheckRequired = false;

  const context = { region: null, sides: [], canInherit: false };

  for (const seg of segments) {
    const clause = seg.text;
    const faultProbe = clause.replace(EXPLICIT_HEALTHY_NEG_RE, '');
    const hasFault = FAULT_SIGNAL_RE.test(faultProbe);
    const hasHealthy = HEALTHY_RE.test(clause) || EXPLICIT_HEALTHY_NEG_TEST_RE.test(clause);
    const isNormalOrExcluded = seg.isExcludedPrefix || (!hasFault && hasHealthy);

    if (isNormalOrExcluded) {
      excluded.push(seg.rawText || clause);
      // 记录正常分句的部位和侧别，供紧随其后的转折分句继承（如“右肩前举正常，但侧举扫齿”）
      const probe = matchBodyJoints(clause, { region: null, sides: [], canInherit: false });
      if (probe.region) {
        context.region = probe.region;
        context.sides = probe.sides;
        context.canInherit = true;
      }
      if (REPAIRED_RE.test(clause)) {
        const exp = extractExplicitIds(clause);
        for (const id of [...exp.ids, ...probe.resolved]) repairedSet.add(id);
      }
      continue;
    }

    if (MISALIGNED_RE.test(clause)) poseCheckRequired = true;

    const symptom = extractSymptom(clause);
    const exp = extractExplicitIds(clause);
    const bodyRes = matchBodyJoints(exp.stripped || clause, {
      ...context,
      canInherit: seg.isContrast && context.canInherit
    });

    if (exp.ids.length > 0) {
      // 同句同时出现编号与部位描述时，校验是否冲突（如“J14 左膝卡死”）
      if (bodyRes.matched) {
        const bodyIds = new Set([
          ...bodyRes.resolved,
          ...bodyRes.ambiguous.flatMap(a => a.candidates.map(c => c.id))
        ]);
        const conflict = bodyIds.size > 0 && exp.ids.some(id => !bodyIds.has(id));
        if (conflict) {
          const allCandidates = [...new Set([...exp.ids, ...bodyIds])].sort((a, b) => a - b);
          ambiguous.push({
            clause,
            symptom,
            candidates: allCandidates.map(describeJoint),
            question: `「${clause}」中提到的编号（${exp.ids.map(id => 'J' + id).join('、')}）与部位描述对应的关节不一致，请确认实际要隔离哪一个？`
          });
          context.canInherit = false;
          continue;
        }
      }
      for (const id of exp.ids) {
        resolvedSet.add(id);
        matches.push({ id, ...describeJoint(id), clause, symptom, reason: '显式关节编号' });
      }
      context.canInherit = false;
      continue;
    }

    if (!bodyRes.matched) {
      unmatched.push(clause);
      context.canInherit = false;
      continue;
    }

    for (const id of bodyRes.resolved) resolvedSet.add(id);
    matches.push(...bodyRes.matches);
    ambiguous.push(...bodyRes.ambiguous);
    context.region = bodyRes.region;
    context.sides = bodyRes.sides;
    context.canInherit = true;
  }

  const resolvedJointIds = [...resolvedSet].sort((a, b) => a - b);
  const repairedSuggestions = [...repairedSet].sort((a, b) => a - b).map(describeJoint);
  const needsClarification = ambiguous.length > 0 || unmatched.length > 0;

  return {
    text: input,
    status: needsClarification ? 'needs_clarification' : 'pending_confirmation',
    resolvedJointIds,
    matches,
    excluded,
    repairedSuggestions,
    ambiguous,
    unmatched,
    needsClarification,
    poseCheckRequired
  };
}

module.exports = {
  id: 'motion-joint-parser',
  title: '自然语言故障关节解析器',
  description: '将中文口语部位与动作描述映射为 1–22 关节编号并识别正常排除、歧义与未匹配片段',
  PLAIN_NAMES,
  SYMPTOM_CATALOG,
  describeJoint,
  parseJointFaults
};
