'use strict';

const { joints } = require('../../motion/joint-map.json');
const { fail } = require('./validation.js');

// Rotate each local offset through its ancestors, applying visualSign/visualZeroDeg.
function computeSchematicPose(angles22) {
  if (angles22.length !== 22 || !angles22.every(Number.isFinite)) fail('INVALID_ANGLES', 400);
  const origins = [[0, 0, 0]];
  function point(parent, offset) {
    let v = offset;
    for (let id = parent; id; id = joints[id - 1].skeleton.parent) {
      const sk = joints[id - 1].skeleton;
      const axis = sk.axis;
      const sign = sk.visualSign ?? 1;
      const zero = sk.visualZeroDeg ?? 0;
      const rad = sign * (angles22[id - 1] - zero) * Math.PI / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      const dot = axis.reduce((sum, a, i) => sum + a * v[i], 0);
      v = axis.map((a, i) => {
        const j = (i + 1) % 3, k = (i + 2) % 3;
        return c * v[i] + s * (axis[j] * v[k] - axis[k] * v[j]) + (1 - c) * dot * a;
      });
    }
    return v.map((x, i) => x + origins[parent][i]);
  }
  const coords = ([x, y, z]) => ({ x, y, z });
  const endEffectors = {};
  for (const { id, skeleton: { parent, offset, length } } of joints) {
    origins[id] = point(parent, offset);
    if ([6, 12, 19, 20, 22].includes(id)) {
      endEffectors[id] = coords(point(id, [0, id === 22 ? length : -length, 0]));
    }
  }
  return { joints: origins.slice(1).map(coords), endEffectors };
}

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function checkEnvelopeClearance(plan, poseOverrides = {}) {
  const init22 = joints.map(j => j.initPoseDeg);
  if (poseOverrides && typeof poseOverrides === 'object') {
    for (const [k, v] of Object.entries(poseOverrides)) {
      const idx = Number(k) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < 22 && Number.isFinite(v)) init22[idx] = v;
    }
  }
  let minFootDistM = Infinity;
  let minRightHandTorsoXM = Infinity;
  let minLeftHandTorsoXM = Infinity;
  for (const s of plan.samples) {
    const ang = init22.slice();
    for (const [k, v] of Object.entries(s.targets)) ang[Number(k) - 1] = v;
    const pose = computeSchematicPose(ang);
    minFootDistM = Math.min(minFootDistM, dist3(pose.endEffectors[6], pose.endEffectors[12]));
    minRightHandTorsoXM = Math.min(minRightHandTorsoXM, pose.endEffectors[19].x);
    minLeftHandTorsoXM = Math.min(minLeftHandTorsoXM, -pose.endEffectors[20].x);
  }
  return {
    minFootDistM: Number(minFootDistM.toFixed(4)),
    minRightHandSideClearanceM: Number(minRightHandTorsoXM.toFixed(4)),
    minLeftHandSideClearanceM: Number(minLeftHandTorsoXM.toFixed(4))
  };
}

module.exports = { computeSchematicPose, checkEnvelopeClearance };
