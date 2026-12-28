'use strict';

const { cases } = require('./cases.js');
const { approved } = require('./validation.js');

/* --------------------------- 备用用例推荐（避开坏损关节） --------------------------- */

const CASE_TITLES = {
  'SJ-01': '1 号关节单轴', 'SJ-02': '2 号关节单轴', 'SJ-03': '3 号关节单轴', 'SJ-04': '4 号关节单轴',
  'SJ-05': '5 号关节单轴', 'SJ-06': '6 号关节单轴', 'SJ-07': '7 号关节单轴', 'SJ-08': '8 号关节单轴',
  'SJ-09': '9 号关节单轴', 'SJ-10': '10 号关节单轴', 'SJ-11': '11 号关节单轴', 'SJ-12': '12 号关节单轴',
  'SJ-13': '13 号关节单轴', 'SJ-14': '14 号关节单轴', 'SJ-15': '15 号关节单轴', 'SJ-16': '16 号关节单轴',
  'SJ-17': '17 号关节单轴', 'SJ-18': '18 号关节单轴', 'SJ-19': '19 号关节单轴', 'SJ-20': '20 号关节单轴',
  'SJ-21': '21 号关节单轴', 'SJ-22': '22 号关节单轴',
  'AX-HEAD-PAN': '头部水平单轴', 'AX-HEAD-TILT': '头部俯仰单轴',
  'AX-R-SHOULDER-FLEX': '右肩前举单轴', 'AX-R-SHOULDER-ABD': '右肩外展单轴', 'AX-R-ELBOW': '右肘单轴',
  'AX-L-SHOULDER-FLEX': '左肩前举单轴', 'AX-L-SHOULDER-ABD': '左肩外展单轴', 'AX-L-ELBOW': '左肘单轴',
  'CP-HEAD-SWEEP': '头部左右+俯仰联动', 'CP-ARMS-FULL': '双臂全幅联动',
  'CP-ARM-LEFT-FULL': '左臂联动（16/17/18）', 'CP-ARM-RIGHT-FULL': '右臂联动（13/14/15）',
  'CP-ARM-RIGHT-ALT': '右臂备用路线（13/15/19）', 'CP-GRIPPERS-SYNC': '双爪同步开合',
  'CP-LEGS-SQUAT-STAND': '平地闭链深蹲起立', 'CP-LEGS-SWAY-STAND': '平地闭链侧摆',
  'CP-LEGS-ROLL-SPREAD': '悬空分腿+双踝滚转', 'CP-LEGS-YAW-STAGED': '悬空分腿+双髋偏航',
  'CP-LEGS-PITCH-SUSPENDED': '悬空双腿矢状面', 'CP-LEGS-SUSPENDED-FULL': '悬空双腿大幅度联动（草案）',
  'RP-ARMS-REFERENCE': '双臂参考姿态', 'CP-LR-SYMMETRY': '左右对称联动',
  'LG-HIP-SUSPENDED': '悬空髋关节', 'LG-KNEE-SUSPENDED': '悬空膝关节', 'LG-ANKLE-SUSPENDED': '悬空踝关节'
};

/** 按关节编号划分部位：head / arms / legs / other。 */
function caseRegion(c) {
  const ids = (c && c.jointIds) || [];
  if (!ids.length) return 'other';
  if (ids.every((id) => id >= 21 && id <= 22)) return 'head';
  if (ids.every((id) => id >= 13 && id <= 20)) return 'arms';
  if (ids.every((id) => id >= 1 && id <= 12)) return 'legs';
  return 'other';
}

function caseTitle(c) {
  return (c && (c.title || CASE_TITLES[c.testId])) || (c && c.testId) || '';
}

function recommendAlternatives(testCase, disabledIds = [], { limit = 4 } = {}) {
  const disabled = new Set((Array.isArray(disabledIds) ? disabledIds : []).map(Number)
    .filter((id) => Number.isInteger(id) && id >= 1 && id <= 22));
  if (!disabled.size) return [];
  const original = testCase || {};
  const originalIds = new Set(original.jointIds || []);
  const region = caseRegion(original);
  const candidates = [];
  for (const c of cases) {
    if (c.testId === original.testId) continue;
    if (!approved(c) && c.lifecycle !== 'simulation_checked') continue;
    const ids = c.jointIds || [];
    const sup = c.supportJointIds || [];
    if (!ids.length || ids.some((id) => disabled.has(id)) || sup.some((id) => disabled.has(id))) continue;
    let score = 0;
    const reasons = [];
    if (Array.isArray(c.alternativeFor) && c.alternativeFor.includes(original.testId)) {
      score += 80;
      reasons.push('专用备用路线');
    }
    if (approved(c)) score += 100;
    else score += 40;
    if (caseRegion(c) === region) {
      score += 25;
      reasons.push('同部位');
    }
    const overlap = ids.filter((id) => originalIds.has(id) && !disabled.has(id)).length;
    if (overlap) {
      score += 12 * overlap;
      reasons.push(`覆盖原用例健康关节 ${overlap} 个`);
    }
    if (ids.length > 1) score += 6;
    if (c.allowCommissioning) score += 4;
    score += ids.length * 2;
    candidates.push({
      score,
      entry: {
        testId: c.testId,
        title: caseTitle(c),
        jointIds: ids.slice(),
        lifecycle: c.lifecycle,
        mode: c.mode,
        allowCommissioning: c.allowCommissioning === true,
        reason: reasons.join('；') || '避开全部禁用关节的可用用例'
      }
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.entry.testId.localeCompare(b.entry.testId));
  const max = Math.max(1, Math.min(8, Number(limit) || 4));
  return candidates.slice(0, max).map((item) => item.entry);
}

module.exports = { caseRegion, caseTitle, CASE_TITLES, recommendAlternatives };
