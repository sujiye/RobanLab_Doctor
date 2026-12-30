// Roban 3D 运动预演纯函数渲染与几何计算模块（零外部依赖，兼容软件 Canvas 后端）
.pragma library

var EPS = 1e-6;
var DEG2RAD = Math.PI / 180.0;
var RAD2DEG = 180.0 / Math.PI;

// 与 motion/joint-map.json 保持一致的 22 关节运动学定义（仅用于姿态朝向与旋转轴推导，位置始终以 frames.j/e 为准）
var JOINT_SPECS = {
    1:  { parent: 0,  group: "left_leg",  axis: [0, 1, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },
    2:  { parent: 1,  group: "left_leg",  axis: [0, 0, 1], visualSign:  1, visualZeroDeg:   0, initPoseDeg:  -1.81067, length: 0.03 },
    3:  { parent: 2,  group: "left_leg",  axis: [1, 0, 0], visualSign: -1, visualZeroDeg:   0, initPoseDeg:  19.2848,  length: 0.15 },
    4:  { parent: 3,  group: "left_leg",  axis: [1, 0, 0], visualSign: -1, visualZeroDeg:   0, initPoseDeg: -34.5006,  length: 0.15 },
    5:  { parent: 4,  group: "left_leg",  axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg: -15.2158,  length: 0.03 },
    6:  { parent: 5,  group: "left_leg",  axis: [0, 0, 1], visualSign: -1, visualZeroDeg:   0, initPoseDeg:  -1.81067, length: 0.03 },

    7:  { parent: 0,  group: "right_leg", axis: [0, 1, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },
    8:  { parent: 7,  group: "right_leg", axis: [0, 0, 1], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   1.81067, length: 0.03 },
    9:  { parent: 8,  group: "right_leg", axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg: -19.2848,  length: 0.15 },
    10: { parent: 9,  group: "right_leg", axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:  34.5006,  length: 0.15 },
    11: { parent: 10, group: "right_leg", axis: [1, 0, 0], visualSign: -1, visualZeroDeg:   0, initPoseDeg:  15.2158,  length: 0.03 },
    12: { parent: 11, group: "right_leg", axis: [0, 0, 1], visualSign: -1, visualZeroDeg:   0, initPoseDeg:   1.81067, length: 0.03 },

    13: { parent: 0,  group: "right_arm", axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },
    14: { parent: 13, group: "right_arm", axis: [0, 0, 1], visualSign:  1, visualZeroDeg: -90, initPoseDeg: -70.0,     length: 0.15 },
    15: { parent: 14, group: "right_arm", axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg: -15.0,     length: 0.15 },

    16: { parent: 0,  group: "left_arm",  axis: [1, 0, 0], visualSign: -1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },
    17: { parent: 16, group: "left_arm",  axis: [0, 0, 1], visualSign:  1, visualZeroDeg:  90, initPoseDeg:  70.0,     length: 0.15 },
    18: { parent: 17, group: "left_arm",  axis: [1, 0, 0], visualSign: -1, visualZeroDeg:   0, initPoseDeg:  15.0,     length: 0.15 },

    19: { parent: 15, group: "gripper",   axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },
    20: { parent: 18, group: "gripper",   axis: [1, 0, 0], visualSign: -1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },

    21: { parent: 0,  group: "head",      axis: [0, 1, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 },
    22: { parent: 21, group: "head",      axis: [1, 0, 0], visualSign:  1, visualZeroDeg:   0, initPoseDeg:   0.0,     length: 0.03 }
};

// 模型视觉关键尺寸（单位与骨架米制一致，供渲染及几何断言复用）
var MODEL_DIMS = {
    headWidth: 0.184,
    headHeight: 0.088,
    headDepth: 0.132,
    torsoMaxWidth: 0.250,
    torsoHeight: 0.306,
    torsoMaxDepth: 0.154,
    shoulderWidth: 0.066,
    shoulderHeight: 0.092,
    thighWidth: 0.084,
    shinWidth: 0.076,
    footWidth: 0.098,
    footLength: 0.172,
    footHeight: 0.019,
    footHeel: 0.056,
    footToe: 0.116
};

var VIEW_PRESETS = {
    iso:   { yaw: 0.52, pitch: 0.22 },
    front: { yaw: 0.0,  pitch: 0.07 },
    side:  { yaw: Math.PI / 2, pitch: 0.07 },
    top:   { yaw: 0.0,  pitch: 1.18 }
};

var MIRROR_PAIR = {
    1: 7, 7: 1, 2: 8, 8: 2, 3: 9, 9: 3, 4: 10, 10: 4, 5: 11, 11: 5, 6: 12, 12: 6,
    13: 16, 16: 13, 14: 17, 17: 14, 15: 18, 18: 15, 19: 20, 20: 19
};

var ROLE_LAYER = { neutral: 0, clearance: 1, tested: 2, disabled: 3 };

// 左上偏前相机空间固定主光源
var LIGHT_DIR = (function () {
    var l = [-0.45, 0.78, 0.55];
    var len = Math.sqrt(l[0] * l[0] + l[1] * l[1] + l[2] * l[2]);
    return [l[0] / len, l[1] / len, l[2] / len];
})();

function _makeRamp(c0, c1, c2, steps) {
    var out = [];
    for (var i = 0; i < steps; i++) {
        var t = i / (steps - 1);
        var a, b, u;
        if (t < 0.55) {
            a = c0; b = c1; u = t / 0.55;
        } else {
            a = c1; b = c2; u = (t - 0.55) / 0.45;
        }
        var r = Math.round(a[0] + (b[0] - a[0]) * u);
        var g = Math.round(a[1] + (b[1] - a[1]) * u);
        var bl = Math.round(a[2] + (b[2] - a[2]) * u);
        out.push("rgb(" + r + "," + g + "," + bl + ")");
    }
    return out;
}

var RAMPS = {
    whiteLight: _makeRamp([168, 181, 194], [234, 240, 245], [255, 255, 255], 24),
    whiteDark:  _makeRamp([158, 174, 190], [232, 239, 246], [255, 255, 255], 24),
    recess:     _makeRamp([132, 147, 163], [186, 198, 210], [216, 226, 235], 16),
    darkMech:   _makeRamp([22, 30, 38],    [42, 54, 66],    [72, 88, 104],   16),
    visor:      _makeRamp([10, 15, 22],    [20, 30, 42],    [56, 76, 94],    16),
    soleRim:    _makeRamp([68, 80, 92],    [104, 118, 132], [142, 156, 168], 12)
};

function getThemePalette(mode) {
    var dark = (mode === "dark");
    if (dark) {
        return {
            dark: true,
            stageTop: "#202C37",
            stageMid: "#17222C",
            stageBottom: "#101820",
            stageGlow: "rgba(125, 211, 252, 0.08)",
            gridLine: "rgba(140, 165, 187, 0.16)",
            gridSusp: "rgba(224, 179, 65, 0.22)",
            floorPlate: "rgba(140, 165, 187, 0.06)",
            shadowCore: "rgba(4, 8, 12, 0.36)",
            shadowOuter: "rgba(4, 8, 12, 0.16)",
            gantryBar: "#768B9E",
            gantryStrap: "rgba(156, 176, 196, 0.70)",
            gantryClamp: "#9CB0C4",
            text: "#E8F0F7",
            textMuted: "rgba(216, 228, 240, 0.78)",
            tested: "#42D9A2",
            clearance: "#57BFFF",
            disabled: "#FF7474",
            neutral: "#8FA2B6",
            trail: "#F4AD55",
            trailClearance: "#67B7F7",
            trailFuture: "#94A3B8",
            forward: "#7DD3FC",
            dimLine: "rgba(186, 206, 224, 0.65)",
            shellEdge: "rgba(102, 120, 138, 0.44)",
            seamLine: "rgba(86, 104, 122, 0.56)",
            visorSheen: "rgba(138, 178, 210, 0.30)",
            lensRing: "#2A3846",
            lensCore: "#0B1117",
            lensGlint: "rgba(168, 214, 248, 0.75)",
            xrayFill: "rgba(224, 236, 246, 0.15)",
            xrayStroke: "rgba(156, 182, 206, 0.46)",
            xrayBone: "rgba(168, 194, 216, 0.62)",
            ringOuter: "#0D151D",
            ringInner: "#F8FAFC",
            labelBg: "rgba(24, 35, 48, 0.80)",
            labelBorder: "rgba(148, 163, 184, 0.34)",
            labelText: "#E2E8F0",
            leaderAlpha: 0.35,
            badgeBg: "rgba(14, 22, 30, 0.78)",
            badgeBorder: "rgba(140, 165, 187, 0.28)",
            whiteRamp: RAMPS.whiteDark
        };
    }
    return {
        dark: false,
        stageTop: "#E7EDF2",
        stageMid: "#DAE3EB",
        stageBottom: "#CCD8E2",
        stageGlow: "rgba(255, 255, 255, 0.46)",
        gridLine: "rgba(116, 134, 152, 0.22)",
        gridSusp: "rgba(185, 96, 0, 0.22)",
        floorPlate: "rgba(128, 146, 164, 0.09)",
        shadowCore: "rgba(42, 58, 74, 0.22)",
        shadowOuter: "rgba(42, 58, 74, 0.09)",
        gantryBar: "#5E7286",
        gantryStrap: "rgba(96, 114, 132, 0.70)",
        gantryClamp: "#4A5E72",
        text: "#263747",
        textMuted: "rgba(38, 55, 71, 0.78)",
        tested: "#087653",
        clearance: "#1766B0",
        disabled: "#C52F35",
        neutral: "#64748B",
        trail: "#C86813",
        trailClearance: "#2B78B8",
        trailFuture: "#64748B",
        forward: "#286986",
        dimLine: "rgba(56, 78, 98, 0.62)",
        shellEdge: "rgba(118, 134, 150, 0.50)",
        seamLine: "rgba(104, 120, 136, 0.60)",
        visorSheen: "rgba(154, 186, 212, 0.34)",
        lensRing: "#2A3846",
        lensCore: "#0B1117",
        lensGlint: "rgba(182, 224, 255, 0.78)",
        xrayFill: "rgba(255, 255, 255, 0.24)",
        xrayStroke: "rgba(86, 108, 128, 0.48)",
        xrayBone: "rgba(74, 96, 118, 0.62)",
        ringOuter: "#FFFFFF",
        ringInner: "#14202C",
        labelBg: "rgba(255, 255, 255, 0.85)",
        labelBorder: "rgba(100, 116, 139, 0.38)",
        labelText: "#1E293B",
        leaderAlpha: 0.35,
        badgeBg: "rgba(247, 250, 253, 0.88)",
        badgeBorder: "rgba(120, 138, 156, 0.36)",
        whiteRamp: RAMPS.whiteLight
    };
}

// ============================================================================
// 基础三维向量与旋转工具
// ============================================================================
function vAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function vCross(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0]
    ];
}
function vLen(a) { return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]); }
function vDist(a, b) { return vLen(vSub(a, b)); }
function isFiniteVec(v) {
    return v && v.length >= 3 && isFinite(v[0]) && isFinite(v[1]) && isFinite(v[2]);
}
function vNorm(a, fallback) {
    var l = vLen(a);
    if (!isFinite(l) || l <= EPS) {
        return fallback ? [fallback[0], fallback[1], fallback[2]] : [0, 1, 0];
    }
    return [a[0] / l, a[1] / l, a[2] / l];
}

// Rodrigues 绕单位轴 axis 旋转向量 v（与 skills/motion-registry.js 一致）
function rotAxis(v, axis, rad) {
    var c = Math.cos(rad);
    var s = Math.sin(rad);
    var ax = axis[0], ay = axis[1], az = axis[2];
    var vx = v[0], vy = v[1], vz = v[2];
    var d = ax * vx + ay * vy + az * vz;
    var omc = 1.0 - c;
    return [
        c * vx + s * (ay * vz - az * vy) + omc * d * ax,
        c * vy + s * (az * vx - ax * vz) + omc * d * ay,
        c * vz + s * (ax * vy - ay * vx) + omc * d * az
    ];
}

function rotateThroughChain(v, startJointId, angles22) {
    var out = [v[0], v[1], v[2]];
    var id = startJointId;
    var guard = 0;
    while (id && JOINT_SPECS[id] && guard < 12) {
        var sp = JOINT_SPECS[id];
        var deg = angles22[id - 1];
        if (!isFinite(deg)) deg = sp.initPoseDeg;
        var rad = sp.visualSign * (deg - sp.visualZeroDeg) * DEG2RAD;
        if (Math.abs(rad) > 1e-8) {
            out = rotAxis(out, sp.axis, rad);
        }
        id = sp.parent;
        guard++;
    }
    return out;
}

function makeBasisFromUpForward(upHint, forwardHint) {
    var up = vNorm(upHint, [0, 1, 0]);
    var f = forwardHint ? [forwardHint[0], forwardHint[1], forwardHint[2]] : [0, 0, 1];
    var d = vDot(f, up);
    var fProj = [f[0] - up[0] * d, f[1] - up[1] * d, f[2] - up[2] * d];
    if (vLen(fProj) <= 1e-4) {
        var cands = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
        var best = cands[0];
        var bestAbs = Math.abs(vDot(best, up));
        for (var i = 1; i < cands.length; i++) {
            var ab = Math.abs(vDot(cands[i], up));
            if (ab < bestAbs) { bestAbs = ab; best = cands[i]; }
        }
        d = vDot(best, up);
        fProj = [best[0] - up[0] * d, best[1] - up[1] * d, best[2] - up[2] * d];
    }
    var forward = vNorm(fProj, [0, 0, 1]);
    var right = vNorm(vCross(up, forward), [1, 0, 0]);
    forward = vNorm(vCross(right, up), [0, 0, 1]);
    return { right: right, up: up, forward: forward };
}

function localToWorld(origin, basis, p) {
    return [
        origin[0] + basis.right[0] * p[0] + basis.up[0] * p[1] + basis.forward[0] * p[2],
        origin[1] + basis.right[1] * p[0] + basis.up[1] * p[1] + basis.forward[1] * p[2],
        origin[2] + basis.right[2] * p[0] + basis.up[2] * p[1] + basis.forward[2] * p[2]
    ];
}

// ============================================================================
// 状态判定与统一末端取点（腕心去夹爪钩子）
// ============================================================================
function hasJoint(list, id) {
    if (!list) return false;
    var n = Number(id);
    for (var i = 0; i < list.length; i++) {
        if (Number(list[i]) === n) return true;
    }
    return false;
}

function jointRole(id, testedIds, clearanceIds, disabledIds) {
    if (hasJoint(disabledIds, id)) return "disabled";
    if (hasJoint(testedIds, id)) return "tested";
    if (hasJoint(clearanceIds, id)) return "clearance";
    return "neutral";
}

function roleColor(role, pal) {
    if (role === "disabled") return pal.disabled;
    if (role === "tested") return pal.tested;
    if (role === "clearance") return pal.clearance;
    return pal.neutral;
}

// 手部空间轨迹统一取腕心（frame.j[18]/[19]），平地整体运动取骨盆质心（frame.root）
function trailPoint(frame, key) {
    if (!frame) return null;
    var k = String(key);
    if (k === "root") return frame.root || [0, 0, 0];
    if (k === "19") return (frame.j && frame.j[18]) ? frame.j[18] : (frame.e ? frame.e["19"] : null);
    if (k === "20") return (frame.j && frame.j[19]) ? frame.j[19] : (frame.e ? frame.e["20"] : null);
    return frame.e ? frame.e[k] : null;
}

function _limbEndKeyForJoint(jid) {
    if (jid >= 1 && jid <= 6) return "6";
    if (jid >= 7 && jid <= 12) return "12";
    if (jid === 13 || jid === 14 || jid === 15 || jid === 19) return "19";
    if (jid === 16 || jid === 17 || jid === 18 || jid === 20) return "20";
    if (jid >= 21) return "22";
    return null;
}

// ============================================================================
// 场景构建（仅在 preview 变更时执行一次）
// ============================================================================
function _uniqueIds(arr) {
    var out = [];
    if (!arr) return out;
    for (var i = 0; i < arr.length; i++) {
        var n = Number(arr[i]);
        if (isFinite(n) && n >= 1 && n <= 22 && out.indexOf(n) < 0) out.push(n);
    }
    return out;
}

function _hashStr(h, s) {
    var h1 = h[0], h2 = h[1];
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        h1 = (((h1 ^ c) * 16777619) >>> 0);
        h2 = (((h2 ^ (c + i)) * 2246822519) >>> 0);
    }
    h[0] = h1;
    h[1] = h2;
}

function previewKey(preview) {
    if (!preview || !preview.frames || preview.frames.length === 0) return "";
    var h = [2166136261, 374761393];
    function feed(v) { _hashStr(h, String(v) + "|"); }
    feed(preview.caseId || "");
    feed(preview.prepared === true ? 1 : 0);
    feed(preview.requiresSuspension === true ? 1 : 0);
    feed(Number(preview.durationSec || 0).toFixed(4));
    feed(Number(preview.maxSpeedDegPerSec || 0).toFixed(4));
    feed((preview.jointIds || []).join(","));
    feed((preview.testedJointIds || []).join(","));
    feed((preview.clearanceJointIds || []).join(","));
    feed((preview.supportJointIds || []).join(","));

    var jm = preview.joints || [];
    feed("J" + jm.length);
    for (var jmi = 0; jmi < jm.length; jmi++) {
        var jmo = jm[jmi] || {};
        feed((jmo.id || "") + ":" + (jmo.parent !== undefined ? jmo.parent : "") + ":" + (jmo.group || "") + ":" + (jmo.label || "") + ":" + Number(jmo.length || 0).toFixed(4));
    }

    var ps = preview.phases || [];
    feed("P" + ps.length);
    for (var pi = 0; pi < ps.length; pi++) {
        var ph = ps[pi] || {};
        feed((ph.phase || "") + ":" + (ph.label || "") + ":" + Number(ph.startSec || 0).toFixed(3) + ":" + Number(ph.reachSec || 0).toFixed(3) + ":" + Number(ph.holdEndSec || 0).toFixed(3));
    }

    var fs = preview.frames;
    feed("F" + fs.length);
    for (var fi = 0; fi < fs.length; fi++) {
        var f = fs[fi] || {};
        feed(Number(f.t || 0).toFixed(4));
        var js = f.j || [];
        for (var ji = 0; ji < js.length; ji++) {
            var p = js[ji];
            if (p && p.length >= 3) {
                feed(Number(p[0]).toFixed(4) + "," + Number(p[1]).toFixed(4) + "," + Number(p[2]).toFixed(4));
            }
        }
        var ee = f.e || {};
        var eKeys = [];
        for (var ek in ee) eKeys.push(ek);
        eKeys.sort();
        for (var ei = 0; ei < eKeys.length; ei++) {
            var ep = ee[eKeys[ei]];
            if (ep && ep.length >= 3) {
                feed("e" + eKeys[ei] + ":" + Number(ep[0]).toFixed(4) + "," + Number(ep[1]).toFixed(4) + "," + Number(ep[2]).toFixed(4));
            }
        }
        var aa = f.a || {};
        var aKeys = [];
        for (var ak in aa) aKeys.push(ak);
        aKeys.sort();
        for (var ai = 0; ai < aKeys.length; ai++) {
            feed("a" + aKeys[ai] + ":" + Number(aa[aKeys[ai]]).toFixed(3));
        }
    }
    return String(preview.caseId || "") + "#" + fs.length + "#" + h[0].toString(16) + "_" + h[1].toString(16);
}

function buildScene(preview) {
    if (!preview || !preview.frames || preview.frames.length === 0) return null;
    var rawFrames = preview.frames;
    var frames = [];
    for (var fi = 0; fi < rawFrames.length; fi++) {
        var rf = rawFrames[fi] || {};
        var t = Number(rf.t);
        if (!isFinite(t)) t = fi * 0.1;
        var jArr = [];
        var rj = rf.j || [];
        for (var k = 0; k < rj.length; k++) {
            var p = rj[k];
            if (isFiniteVec(p)) jArr.push([Number(p[0]), Number(p[1]), Number(p[2])]);
            else jArr.push([0, 0, 0]);
        }
        var eObj = {};
        var re = rf.e || {};
        for (var ek in re) {
            if (isFiniteVec(re[ek])) {
                eObj[String(ek)] = [Number(re[ek][0]), Number(re[ek][1]), Number(re[ek][2])];
            }
        }
        var aObj = {};
        var ra = rf.a || {};
        for (var ak in ra) {
            var av = Number(ra[ak]);
            if (isFinite(av)) aObj[String(ak)] = av;
        }
        frames.push({ t: t, j: jArr, e: eObj, a: aObj });
    }
    var durationSec = Number(preview.durationSec);
    if (!isFinite(durationSec) || durationSec < 0.1) {
        durationSec = frames.length > 0 ? Math.max(0.1, frames[frames.length - 1].t) : 0.1;
    }

    var testedIds = _uniqueIds(preview.testedJointIds);
    var clearanceIds = _uniqueIds(preview.clearanceJointIds);
    var supportIds = _uniqueIds(preview.supportJointIds);
    var jointIds = _uniqueIds(preview.jointIds);
    if (!jointIds.length) jointIds = _uniqueIds(testedIds.concat(clearanceIds));
    var requiresSuspension = preview.requiresSuspension === true;

    // 平地站立（非悬空）运动学落地锚定：双足保持贴地，将相对足底的骨盆位移施加到整机，
    // 使深蹲起立、左右侧摆等平地下肢动作表现为双脚稳站地面、上半身自然下蹲/起身/横移。
    var groundAnchored = !!(!requiresSuspension && frames.length > 0 && frames[0].e["6"] && frames[0].e["12"]);
    var anchorMidX = 0, anchorMinY = 0, anchorMidZ = 0;
    if (groundAnchored) {
        var f0L = frames[0].e["6"], f0R = frames[0].e["12"];
        anchorMidX = 0.5 * (f0L[0] + f0R[0]);
        anchorMinY = Math.min(f0L[1], f0R[1]);
        anchorMidZ = 0.5 * (f0L[2] + f0R[2]);
    }
    var pelvisMaxDisp = 0;
    for (var fiOff = 0; fiOff < frames.length; fiOff++) {
        var rootOff = [0, 0, 0];
        var fOff = frames[fiOff];
        if (groundAnchored && fOff.e["6"] && fOff.e["12"]) {
            var cL = fOff.e["6"], cR = fOff.e["12"];
            rootOff = [
                anchorMidX - 0.5 * (cL[0] + cR[0]),
                anchorMinY - Math.min(cL[1], cR[1]),
                anchorMidZ - 0.5 * (cL[2] + cR[2])
            ];
            var rDisp = vLen(rootOff);
            if (rDisp > pelvisMaxDisp) pelvisMaxDisp = rDisp;
            if (rDisp > 1e-8) {
                for (var jk = 0; jk < fOff.j.length; jk++) {
                    var jp = fOff.j[jk];
                    fOff.j[jk] = [jp[0] + rootOff[0], jp[1] + rootOff[1], jp[2] + rootOff[2]];
                }
                for (var ekOff in fOff.e) {
                    var epOff = fOff.e[ekOff];
                    fOff.e[ekOff] = [epOff[0] + rootOff[0], epOff[1] + rootOff[1], epOff[2] + rootOff[2]];
                }
            }
        }
        fOff.root = rootOff;
    }
    var groundBodyMotion = groundAnchored && pelvisMaxDisp >= 0.015;

    // 末端轨迹归属表
    var activeTrailMap = {};
    var allActive = _uniqueIds(jointIds.concat(testedIds).concat(clearanceIds));
    for (var ai = 0; ai < allActive.length; ai++) {
        var ekMap = _limbEndKeyForJoint(allActive[ai]);
        if (ekMap) activeTrailMap[ekMap] = true;
    }
    if (groundBodyMotion) activeTrailMap["root"] = true;

    // 统计各末端空间最大位移与全程轨迹（腕部统一使用腕心 trailPoint；平地整体动作追加骨盆质心轨迹 root）
    var trailMeta = {};
    var endKeys = ["6", "12", "19", "20", "22", "root"];
    for (var ei = 0; ei < endKeys.length; ei++) {
        var ek2 = endKeys[ei];
        var pts = [];
        var ts = [];
        for (var fi2 = 0; fi2 < frames.length; fi2++) {
            var ep = trailPoint(frames[fi2], ek2);
            if (ep) {
                pts.push(ep);
                ts.push(frames[fi2].t);
            }
        }
        var maxDisp = 0;
        var totalLen = 0;
        if (pts.length > 1) {
            var p0 = pts[0];
            for (var pi = 1; pi < pts.length; pi++) {
                var d0 = vDist(pts[pi], p0);
                if (d0 > maxDisp) maxDisp = d0;
                totalLen += vDist(pts[pi], pts[pi - 1]);
            }
        }
        // 判断该腕部是否仅由避碰辅助轴驱动（如双爪用例的准备与回位阶段）
        var isClearanceOnly = false;
        if (ek2 === "19") {
            isClearanceOnly = !hasJoint(testedIds, 13) && !hasJoint(testedIds, 14) && !hasJoint(testedIds, 15) &&
                (hasJoint(clearanceIds, 13) || hasJoint(clearanceIds, 14) || hasJoint(clearanceIds, 15));
        } else if (ek2 === "20") {
            isClearanceOnly = !hasJoint(testedIds, 16) && !hasJoint(testedIds, 17) && !hasJoint(testedIds, 18) &&
                (hasJoint(clearanceIds, 16) || hasJoint(clearanceIds, 17) || hasJoint(clearanceIds, 18));
        }
        trailMeta[ek2] = {
            id: ek2,
            active: !!activeTrailMap[ek2],
            isClearanceOnly: isClearanceOnly,
            isOverlayTrail: (ek2 === "root"),
            pts: pts,
            ts: ts,
            maxDisp: maxDisp,
            totalLen: totalLen,
            closedLoop: pts.length > 2 && vDist(pts[0], pts[pts.length - 1]) < 0.012
        };
    }

    var angleStats = {};
    for (var jid = 1; jid <= 22; jid++) {
        var sk = String(jid);
        var minA = Infinity, maxA = -Infinity, count = 0;
        for (var fi3 = 0; fi3 < frames.length; fi3++) {
            var val = frames[fi3].a[sk];
            if (val !== undefined && isFinite(val)) {
                if (val < minA) minA = val;
                if (val > maxA) maxA = val;
                count++;
            }
        }
        if (count > 0) {
            angleStats[jid] = {
                id: jid,
                hasAngles: true,
                minDeg: minA,
                maxDeg: maxA,
                spanDeg: maxA - minA
            };
        } else {
            angleStats[jid] = { id: jid, hasAngles: false, minDeg: 0, maxDeg: 0, spanDeg: 0 };
        }
    }

    // 地面高度按整段轨迹最低足底确定
    var minFootY = Infinity;
    for (var fi4 = 0; fi4 < frames.length; fi4++) {
        var f4 = frames[fi4];
        var lf = f4.e["6"] || (f4.j[5] ? [f4.j[5][0], f4.j[5][1] - 0.03, f4.j[5][2]] : null);
        var rf2 = f4.e["12"] || (f4.j[11] ? [f4.j[11][0], f4.j[11][1] - 0.03, f4.j[11][2]] : null);
        if (lf && lf[1] < minFootY) minFootY = lf[1];
        if (rf2 && rf2[1] < minFootY) minFootY = rf2[1];
    }
    if (!isFinite(minFootY)) minFootY = -0.40;
    var groundY = minFootY - MODEL_DIMS.footHeight - (requiresSuspension ? 0.072 : 0.004);

    // 预构建全程包围采样云（用于恒定自动取景）
    var boundPts = [
        [-0.145, 0.31,  0.085], [ 0.145, 0.31,  0.085],
        [-0.145, 0.31, -0.085], [ 0.145, 0.31, -0.085],
        [-0.11,  0.475,  0.075], [ 0.11,  0.475,  0.075],
        [-0.11,  0.475, -0.075], [ 0.11,  0.475, -0.075],
        [-0.13,  groundY,  0.14], [ 0.13, groundY,  0.14],
        [-0.13,  groundY, -0.10], [ 0.13, groundY, -0.10]
    ];
    if (requiresSuspension) {
        boundPts.push([-0.15, 0.50, 0], [0.15, 0.50, 0]);
    }
    var step = Math.max(1, Math.floor(frames.length / 24));
    for (var bf = 0; bf < frames.length; bf += step) {
        _collectFrameBoundPts(frames[bf], boundPts);
    }
    if (frames.length > 1) _collectFrameBoundPts(frames[frames.length - 1], boundPts);

    // 阶段时间点与每阶段精确活跃关节/末端位移分析（严格采用阶段自身时间区间，杜绝跨阶段渗漏）
    var phases = [];
    var rawPhases = preview.phases || [];
    for (var phi = 0; phi < rawPhases.length; phi++) {
        var ph = rawPhases[phi] || {};
        var pStart = Number(ph.startSec || 0);
        var pReach = Number(ph.reachSec || pStart);
        var pHold = Number(ph.holdEndSec || pReach);
        var activeJoints = {};
        var movingEnds = { "6": 0, "12": 0, "19": 0, "20": 0, "22": 0, "root": 0 };

        // 构造严格位于 [pStart, pHold] 内的采样时刻（含起止/到达点插值与区间内原始帧）
        var sampleTs = [pStart, pReach, pHold];
        for (var pfi = 0; pfi < frames.length; pfi++) {
            var ft = frames[pfi].t;
            if (ft > pStart + 1e-6 && ft < pHold - 1e-6) sampleTs.push(ft);
        }
        var pMinA = {}, pMaxA = {};
        var pFirstEnd = {};
        var tmpScene = { frames: frames, durationSec: durationSec };
        for (var si = 0; si < sampleTs.length; si++) {
            var sfr = interpolateFrame(tmpScene, sampleTs[si]);
            if (!sfr) continue;
            var fa = sfr.a || {};
            for (var fak in fa) {
                var fv = fa[fak];
                if (pMinA[fak] === undefined || fv < pMinA[fak]) pMinA[fak] = fv;
                if (pMaxA[fak] === undefined || fv > pMaxA[fak]) pMaxA[fak] = fv;
            }
            for (var ek3 = 0; ek3 < endKeys.length; ek3++) {
                var k3 = endKeys[ek3];
                var pt3 = trailPoint(sfr, k3);
                if (!pt3) continue;
                if (!pFirstEnd[k3]) pFirstEnd[k3] = pt3;
                else {
                    var dd = vDist(pt3, pFirstEnd[k3]);
                    if (dd > movingEnds[k3]) movingEnds[k3] = dd;
                }
            }
        }
        for (var ak2 in pMinA) {
            if ((pMaxA[ak2] - pMinA[ak2]) >= 0.5) activeJoints[Number(ak2)] = true;
        }

        phases.push({
            label: String(ph.label || ph.phase || ""),
            phase: String(ph.phase || ""),
            startSec: pStart,
            reachSec: pReach,
            holdEndSec: pHold,
            activeJoints: activeJoints,
            movingEnds: movingEnds
        });
    }

    var jointsMeta = [];
    var rawMeta = preview.joints || [];
    for (var mi = 0; mi < rawMeta.length; mi++) {
        var jm = rawMeta[mi] || {};
        var mid = Number(jm.id || (mi + 1));
        var spm = JOINT_SPECS[mid] || { parent: 0, length: 0.03, group: "" };
        jointsMeta.push({
            id: mid,
            label: String(jm.label || ("J" + mid)),
            group: String(jm.group || spm.group || ""),
            parent: (jm.parent !== undefined) ? Number(jm.parent) : spm.parent,
            length: (jm.length !== undefined) ? Number(jm.length) : spm.length
        });
    }
    if (!jointsMeta.length) {
        for (var dmi = 1; dmi <= 22; dmi++) {
            jointsMeta.push({
                id: dmi,
                label: "J" + dmi,
                group: JOINT_SPECS[dmi].group,
                parent: JOINT_SPECS[dmi].parent,
                length: JOINT_SPECS[dmi].length
            });
        }
    }

    return {
        caseId: String(preview.caseId || ""),
        prepared: preview.prepared === true,
        durationSec: durationSec,
        frames: frames,
        jointsMeta: jointsMeta,
        phases: phases,
        jointIds: jointIds,
        testedIds: testedIds,
        clearanceIds: clearanceIds,
        supportIds: supportIds,
        requiresSuspension: requiresSuspension,
        groundAnchored: groundAnchored,
        groundBodyMotion: groundBodyMotion,
        pelvisMaxDisp: pelvisMaxDisp,
        maxSpeedDegPerSec: Number(preview.maxSpeedDegPerSec || 0),
        trailMeta: trailMeta,
        angleStats: angleStats,
        groundY: groundY,
        boundPts: boundPts
    };
}

function _collectFrameBoundPts(frame, out) {
    var ro = frame.root || [0, 0, 0];
    if (ro[0] !== 0 || ro[1] !== 0 || ro[2] !== 0) {
        out.push([ro[0] - 0.145, ro[1] + 0.31, ro[2] + 0.085], [ro[0] + 0.145, ro[1] + 0.31, ro[2] + 0.085]);
        out.push([ro[0] - 0.11,  ro[1] + 0.475, ro[2] + 0.075], [ro[0] + 0.11,  ro[1] + 0.475, ro[2] - 0.075]);
    }
    var js = frame.j || [];
    for (var i = 0; i < js.length; i++) {
        var p = js[i];
        if (!p) continue;
        var pad = (i >= 12 && i <= 19) ? 0.042 : (i >= 20 ? 0.095 : 0.055);
        out.push([p[0] + pad, p[1] + pad, p[2] + pad]);
        out.push([p[0] - pad, p[1] - pad, p[2] - pad]);
    }
    var ee = frame.e || {};
    for (var k in ee) {
        var ep = ee[k];
        if (!ep) continue;
        var epad = (k === "6" || k === "12") ? 0.075 : (k === "22" ? 0.095 : 0.040);
        out.push([ep[0] + epad, ep[1] + epad, ep[2] + epad]);
        out.push([ep[0] - epad, ep[1] - epad, ep[2] - epad]);
    }
}

// ============================================================================
// 共享当前帧插值与精确阶段查询（左闭右开区间 + 分离总进度与本阶段进度）
// ============================================================================
function interpolateFrame(scene, time) {
    if (!scene || !scene.frames || scene.frames.length === 0) return null;
    var fs = scene.frames;
    var t = Number(time);
    if (!isFinite(t)) t = 0;
    t = Math.max(0, Math.min(scene.durationSec, t));

    if (fs.length === 1) {
        return {
            t: fs[0].t,
            frameIndex: 0,
            u: 0,
            root: fs[0].root || [0, 0, 0],
            j: fs[0].j,
            e: fs[0].e,
            a: fs[0].a,
            velA: {}
        };
    }

    var lo = 0, hi = fs.length - 2;
    while (lo < hi) {
        var mid = (lo + hi + 1) >> 1;
        if (fs[mid].t <= t) lo = mid;
        else hi = mid - 1;
    }
    var idx = lo;
    var a = fs[idx];
    var b = fs[idx + 1] || a;
    var span = b.t - a.t;
    var u = span > 1e-5 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0;

    var ja = a.j, jb = b.j;
    var pts = [];
    for (var k = 0; k < ja.length; k++) {
        var pa = ja[k] || [0, 0, 0];
        var pb = jb[k] || pa;
        pts.push([
            pa[0] + (pb[0] - pa[0]) * u,
            pa[1] + (pb[1] - pa[1]) * u,
            pa[2] + (pb[2] - pa[2]) * u
        ]);
    }

    var ends = {};
    var eKeys = {};
    for (var ek1 in a.e) eKeys[ek1] = true;
    for (var ek2 in b.e) eKeys[ek2] = true;
    for (var ek in eKeys) {
        var xa = a.e[ek] || b.e[ek];
        var xb = b.e[ek] || a.e[ek];
        if (!xa || !xb) continue;
        ends[ek] = [
            xa[0] + (xb[0] - xa[0]) * u,
            xa[1] + (xb[1] - xa[1]) * u,
            xa[2] + (xb[2] - xa[2]) * u
        ];
    }

    var angs = {};
    var velA = {};
    var aKeys = {};
    for (var ak1 in a.a) aKeys[ak1] = true;
    for (var ak2 in b.a) aKeys[ak2] = true;
    for (var ak in aKeys) {
        var va = a.a[ak];
        var vb = b.a[ak];
        if (isFinite(va) && isFinite(vb)) {
            angs[ak] = va + (vb - va) * u;
            velA[ak] = span > 1e-5 ? (vb - va) / span : 0;
        } else if (isFinite(va)) {
            angs[ak] = va;
            velA[ak] = 0;
        } else if (isFinite(vb)) {
            angs[ak] = vb;
            velA[ak] = 0;
        }
    }

    var raRoot = a.root || [0, 0, 0];
    var rbRoot = b.root || raRoot;
    var rootPos = [
        raRoot[0] + (rbRoot[0] - raRoot[0]) * u,
        raRoot[1] + (rbRoot[1] - raRoot[1]) * u,
        raRoot[2] + (rbRoot[2] - raRoot[2]) * u
    ];

    return {
        t: t,
        frameIndex: idx,
        u: u,
        root: rootPos,
        j: pts,
        e: ends,
        a: angs,
        velA: velA
    };
}

function phaseInfoAt(scene, time) {
    var dur = (scene && scene.durationSec > 0) ? scene.durationSec : 0.1;
    var t = Math.max(0, Math.min(dur, Number(time || 0)));
    var overallPct = Math.round(Math.max(0, Math.min(100, (t / dur) * 100)));
    if (!scene || !scene.phases || !scene.phases.length) {
        return {
            index: -1,
            total: 0,
            label: "",
            phase: "",
            isHolding: false,
            startSec: 0,
            reachSec: 0,
            holdEndSec: dur,
            phasePct: overallPct,
            overallPct: overallPct,
            progressPct: overallPct,
            activeJoints: null,
            movingEnds: null
        };
    }
    var ps = scene.phases;
    var pickedIdx = ps.length - 1;
    for (var i = 0; i < ps.length; i++) {
        var p = ps[i];
        var isLast = (i === ps.length - 1);
        if (t >= p.startSec && (isLast ? (t <= p.holdEndSec + 1e-9) : (t < p.holdEndSec))) {
            pickedIdx = i;
            break;
        }
        if (t < p.startSec) {
            pickedIdx = i;
            break;
        }
    }
    var cur = ps[pickedIdx];
    var moveSpan = Math.max(0.001, cur.reachSec - cur.startSec);
    var holding = (cur.holdEndSec > cur.reachSec + 0.02) && (t >= cur.reachSec);
    var phasePct = holding ? 100 : Math.round(Math.max(0, Math.min(1, (t - cur.startSec) / moveSpan)) * 100);
    return {
        index: pickedIdx,
        total: ps.length,
        label: cur.label || cur.phase || "",
        phase: cur.phase || "",
        isHolding: holding,
        startSec: cur.startSec,
        reachSec: cur.reachSec,
        holdEndSec: cur.holdEndSec,
        phasePct: phasePct,
        overallPct: overallPct,
        progressPct: overallPct,
        activeJoints: cur.activeJoints || null,
        movingEnds: cur.movingEnds || null
    };
}

function phaseAt(scene, time) {
    return phaseInfoAt(scene, time).label;
}

// ============================================================================
// 局部坐标系、姿态推导与共享夹爪几何计算
// ============================================================================
// 统一计算夹爪双指铰点、旋转局部基与指尖坐标（供 3D 实体、透视骨架与横向开合弧共用）
function resolveGripper(hand, openingDeg) {
    if (!hand || !hand.origin || !hand.basis) return null;
    var s = hand.side >= 0 ? 1 : -1;
    var hb = hand.basis;
    var ho = hand.origin;
    var deg = (openingDeg !== undefined && isFinite(openingDeg))
        ? Math.abs(Number(openingDeg))
        : Math.abs(Number(hand.openingDeg || 0));
    var theta = Math.min(0.85, deg * DEG2RAD * 1.45);
    var outerAngle = s * theta;
    var innerAngle = -s * theta * 0.55;

    var outerPivot = localToWorld(ho, hb, [s * 0.008, -0.014, 0]);
    var innerPivot = localToWorld(ho, hb, [-s * 0.007, -0.014, 0]);

    var outerBasis = {
        right: vNorm(rotAxis(hb.right, hb.forward, outerAngle), hb.right),
        up: vNorm(rotAxis(hb.up, hb.forward, outerAngle), hb.up),
        forward: hb.forward
    };
    var innerBasis = {
        right: vNorm(rotAxis(hb.right, hb.forward, innerAngle), hb.right),
        up: vNorm(rotAxis(hb.up, hb.forward, innerAngle), hb.up),
        forward: hb.forward
    };

    var outerLen = 0.048;
    var innerLen = 0.043;
    var outerTip = localToWorld(outerPivot, outerBasis, [s * 0.003, -outerLen, 0]);
    var outerArcPt = localToWorld(outerPivot, outerBasis, [s * 0.003, -(outerLen + 0.004), 0]);
    var innerTip = localToWorld(innerPivot, innerBasis, [-s * 0.002, -innerLen, 0]);

    return {
        side: s,
        openingDeg: deg,
        theta: theta,
        outerAngle: outerAngle,
        innerAngle: innerAngle,
        outerPivot: outerPivot,
        innerPivot: innerPivot,
        outerBasis: outerBasis,
        innerBasis: innerBasis,
        outerTip: outerTip,
        outerArcPt: outerArcPt,
        innerTip: innerTip,
        tipGap: vDist(outerTip, innerTip)
    };
}

function resolvePose(scene, frame) {
    if (!frame) return null;
    var pts = frame.j || [];
    var ends = frame.e || {};
    var angMap = frame.a || {};

    var angles22 = [];
    for (var id = 1; id <= 22; id++) {
        var v = angMap[String(id)];
        angles22.push(isFinite(v) ? v : JOINT_SPECS[id].initPoseDeg);
    }

    // 预计算 1..22 关节正向运动学局部正交基
    var jointBases = {};
    jointBases[0] = { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] };
    for (var jid = 1; jid <= 22; jid++) {
        var rx = vNorm(rotateThroughChain([1, 0, 0], jid, angles22), [1, 0, 0]);
        var ry = vNorm(rotateThroughChain([0, 1, 0], jid, angles22), [0, 1, 0]);
        var rz = vNorm(vCross(rx, ry), [0, 0, 1]);
        ry = vNorm(vCross(rz, rx), [0, 1, 0]);
        jointBases[jid] = { right: rx, up: ry, forward: rz };
    }

    var rootPos = frame.root || [0, 0, 0];
    var headOrigin = pts[21] || vAdd(rootPos, [0, 0.40, 0]);
    var headTip = ends["22"] || vAdd(headOrigin, [0, 0.03, 0]);
    var headBase = jointBases[22];
    if (angMap["22"] === undefined && isFiniteVec(ends["22"]) && pts[21]) {
        var upGeom = vSub(headTip, headOrigin);
        if (vLen(upGeom) > 1e-4) {
            headBase = makeBasisFromUpForward(upGeom, headBase.forward);
        }
    }

    function _footFrame(ankleIdx, endKey, fkId) {
        var ankle = pts[ankleIdx];
        var sole = ends[endKey];
        var fk = jointBases[fkId];
        if (!ankle && !sole) return null;
        var origin = sole || vAdd(ankle, vScale(fk.up, -0.03));
        var upVec = (ankle && sole && vDist(ankle, sole) > 1e-4) ? vSub(ankle, sole) : fk.up;
        var basis = makeBasisFromUpForward(upVec, fk.forward);
        return { origin: origin, ankle: ankle || vAdd(origin, vScale(basis.up, 0.03)), basis: basis };
    }

    var leftFoot = _footFrame(5, "6", 6);
    var rightFoot = _footFrame(11, "12", 12);

    // 手掌基严格沿用父关节（J15 右肘 / J18 左肘）的局部正交基，绝不随 J19/J20 X 轴偏转歪斜
    var rightHand = pts[18] ? {
        origin: pts[18],
        basis: jointBases[15],
        side: 1,
        openingDeg: Math.abs(angles22[18] || 0)
    } : null;
    var leftHand = pts[19] ? {
        origin: pts[19],
        basis: jointBases[18],
        side: -1,
        openingDeg: Math.abs(angles22[19] || 0)
    } : null;

    return {
        root: rootPos,
        pts: pts,
        ends: ends,
        angles22: angles22,
        angMap: angMap,
        velA: frame.velA || {},
        jointBases: jointBases,
        head: { origin: headOrigin, tip: headTip, basis: headBase },
        leftFoot: leftFoot,
        rightFoot: rightFoot,
        rightHand: rightHand,
        leftHand: leftHand
    };
}

// ============================================================================
// 相机与恒定自动取景
// ============================================================================
function buildCamera(scene, width, height, yaw, pitch, zoom) {
    var w = Math.max(1, Number(width) || 1);
    var h = Math.max(1, Number(height) || 1);
    var z = Math.max(0.60, Math.min(2.50, Number(zoom) || 1.0));
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cp = Math.cos(pitch), sp = Math.sin(pitch);

    var rx = [cy, 0, -sy];
    var ry = [-sy * sp, cp, -cy * sp];
    var rz = [sy * cp, sp, cy * cp];
    var dist = 1.62;
    var pivotY = 0.015;

    function toCam(pt) {
        var x = pt[0], y = pt[1] + pivotY, z0 = pt[2];
        return [
            rx[0] * x + rx[2] * z0,
            ry[0] * x + ry[1] * y + ry[2] * z0,
            rz[0] * x + rz[1] * y + rz[2] * z0
        ];
    }
    function normToCam(n) {
        return [
            rx[0] * n[0] + rx[2] * n[2],
            ry[0] * n[0] + ry[1] * n[1] + ry[2] * n[2],
            rz[0] * n[0] + rz[1] * n[1] + rz[2] * n[2]
        ];
    }

    var minU = Infinity, maxU = -Infinity;
    var minV = Infinity, maxV = -Infinity;
    var bpts = (scene && scene.boundPts) ? scene.boundPts : [[-0.25, -0.45, -0.15], [0.25, 0.48, 0.15]];
    for (var i = 0; i < bpts.length; i++) {
        var c = toCam(bpts[i]);
        var denom = Math.max(0.25, dist - c[2]);
        var u = c[0] / denom;
        var v = -c[1] / denom;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
    }

    var spanU = Math.max(0.18, maxU - minU);
    var spanV = Math.max(0.24, maxV - minV);
    var padX = Math.max(14, Math.min(34, w * 0.08));
    var padTop = Math.max(12, Math.min(24, h * 0.07));
    var padBot = Math.max(16, Math.min(30, h * 0.09));
    var availW = Math.max(40, w - padX * 2);
    var availH = Math.max(40, h - padTop - padBot);
    var fitFocal = Math.min(availW / spanU, availH / spanV);
    var focal = fitFocal * z;

    var midU = (minU + maxU) * 0.5;
    var midV = (minV + maxV) * 0.5;
    var cx = w * 0.5 - midU * focal;
    var cyScreen = padTop + availH * 0.5 - midV * focal;

    return {
        w: w,
        h: h,
        yaw: yaw,
        pitch: pitch,
        zoom: z,
        dist: dist,
        pivotY: pivotY,
        focal: focal,
        fitFocal: fitFocal,
        cx: cx,
        cy: cyScreen,
        rx: rx,
        ry: ry,
        rz: rz,
        toCam: toCam,
        normToCam: normToCam,
        project: function (pt) {
            var c = toCam(pt);
            var denom = Math.max(0.22, dist - c[2]);
            var s = focal / denom;
            return {
                x: cx + c[0] * s,
                y: cyScreen - c[1] * s,
                z: c[2],
                s: s,
                cam: c
            };
        }
    };
}

// ============================================================================
// 实体 Roban 几何体构建（低面数凸面片 + 方向光照 + 画家算法排序）
// ============================================================================
function _shadeColor(ramp, nCam, darkBoost) {
    var d = 0.5 + 0.5 * vDot(nCam, LIGHT_DIR);
    var rim = darkBoost ? Math.pow(Math.max(0, 1.0 - Math.abs(nCam[2])), 2.0) * 0.14 : 0;
    var b = Math.max(0, Math.min(1, d * 0.92 + 0.06 + rim));
    var idx = Math.min(ramp.length - 1, Math.max(0, Math.round(b * (ramp.length - 1))));
    return ramp[idx];
}

function _superEllipseRing(rx, rz, exp, nSeg) {
    var pts = [];
    for (var i = 0; i < nSeg; i++) {
        var th = (i / nSeg) * Math.PI * 2;
        var s = Math.sin(th);
        var c = Math.cos(th);
        var sx = (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), exp);
        var cz = (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), exp);
        pts.push([rx * sx, rz * cz]);
    }
    return pts;
}

function _addFace(faces, camera, worldPts, fill, stroke, lineW, partId, faceId, doubleSided, depthBias, alpha, forcedDepth) {
    if (!worldPts || worldPts.length < 3) return null;
    var c0 = camera.toCam(worldPts[0]);
    var c1 = camera.toCam(worldPts[1]);
    var c2 = camera.toCam(worldPts[2]);
    var e1 = vSub(c1, c0);
    var e2 = vSub(c2, c0);
    var nCam = vCross(e1, e2);
    var nLen = vLen(nCam);
    if (nLen <= EPS) return null;
    nCam = [nCam[0] / nLen, nCam[1] / nLen, nCam[2] / nLen];

    var avgX = 0, avgY = 0, avgZ = 0;
    var wAvgX = 0, wAvgY = 0, wAvgZ = 0;
    var pts2d = [];
    for (var i = 0; i < worldPts.length; i++) {
        var pr = camera.project(worldPts[i]);
        pts2d.push([pr.x, pr.y]);
        avgX += pr.cam[0];
        avgY += pr.cam[1];
        avgZ += pr.cam[2];
        wAvgX += worldPts[i][0];
        wAvgY += worldPts[i][1];
        wAvgZ += worldPts[i][2];
    }
    var inv = 1.0 / worldPts.length;
    avgX *= inv; avgY *= inv; avgZ *= inv;
    wAvgX *= inv; wAvgY *= inv; wAvgZ *= inv;

    var viewDot = nCam[0] * (-avgX) + nCam[1] * (-avgY) + nCam[2] * (camera.dist - avgZ);
    if (!doubleSided && viewDot <= -0.004) return null;
    if (doubleSided && viewDot < 0) nCam = [-nCam[0], -nCam[1], -nCam[2]];

    var resolvedFill = (typeof fill === "function") ? fill(nCam) : fill;
    var depthVal = (forcedDepth !== undefined && forcedDepth !== null) ? forcedDepth : (avgZ + (depthBias || 0));
    var item = {
        kind: "face",
        pts: pts2d,
        depth: depthVal,
        partId: partId,
        faceId: faceId,
        fill: resolvedFill,
        stroke: stroke || null,
        lineW: lineW || 0.8,
        alpha: (alpha !== undefined) ? alpha : 1.0,
        wCenter: [wAvgX, wAvgY, wAvgZ]
    };
    faces.push(item);
    return item;
}

function _addLoft(faces, camera, origin, basis, rings, nSeg, partId, pal, xray, options) {
    var opts = options || {};
    var capTop = opts.capTop !== false;
    var capBottom = opts.capBottom !== false;
    var worldRings = [];
    for (var r = 0; r < rings.length; r++) {
        var rg = rings[r];
        var profile = _superEllipseRing(rg.rx, rg.rz, rg.exp || 0.72, nSeg);
        var wr = [];
        var xo = rg.xOff || 0;
        var zo = rg.zOff || 0;
        for (var i = 0; i < nSeg; i++) {
            wr.push(localToWorld(origin, basis, [profile[i][0] + xo, rg.y, profile[i][1] + zo]));
        }
        worldRings.push(wr);
    }

    var fid = 0;
    for (var r2 = 0; r2 < rings.length - 1; r2++) {
        var lower = worldRings[r2];
        var upper = worldRings[r2 + 1];
        var ramp = rings[r2].ramp || pal.whiteRamp;
        var isWhite = (ramp === pal.whiteRamp);
        var strokeCol = xray ? pal.xrayStroke : (rings[r2].stroke || null);
        for (var k = 0; k < nSeg; k++) {
            var kn = (k + 1) % nSeg;
            var quad = [lower[k], lower[kn], upper[kn], upper[k]];
            var fillFn = xray
                ? (isWhite ? pal.xrayFill : "rgba(52, 68, 84, 0.22)")
                : (function (rmp, db) {
                    return function (nCam) { return _shadeColor(rmp, nCam, db); };
                })(ramp, pal.dark && isWhite);
            var edgeCol = strokeCol;
            if (!xray && isWhite && rings[r2].seam) edgeCol = pal.seamLine;
            _addFace(faces, camera, quad, fillFn, edgeCol, xray ? 0.7 : 0.75, partId, fid++, false, rings[r2].depthBias || 0);
        }
    }

    if (capTop && rings.length > 0) {
        var topR = worldRings[rings.length - 1];
        var topRamp = rings[rings.length - 1].ramp || pal.whiteRamp;
        var topWhite = (topRamp === pal.whiteRamp);
        var topFill = xray
            ? (topWhite ? pal.xrayFill : "rgba(52, 68, 84, 0.22)")
            : function (nCam) { return _shadeColor(topRamp, nCam, pal.dark && topWhite); };
        _addFace(faces, camera, topR, topFill, xray ? pal.xrayStroke : pal.shellEdge, 0.7, partId, fid++, false, 0);
    }

    if (capBottom && rings.length > 0) {
        var botR = worldRings[0].slice().reverse();
        var botRamp = rings[0].ramp || pal.whiteRamp;
        var botWhite = (botRamp === pal.whiteRamp);
        var botFill = xray
            ? (botWhite ? pal.xrayFill : "rgba(52, 68, 84, 0.22)")
            : function (nCam) { return _shadeColor(botRamp, nCam, pal.dark && botWhite); };
        _addFace(faces, camera, botR, botFill, xray ? pal.xrayStroke : null, 0.65, partId, fid++, false, 0);
    }
}

function _addBox(faces, camera, origin, basis, cx, cy, cz, hx, hy, hz, ramp, partId, pal, xray, strokeOverride, depthBias) {
    var corners = [
        localToWorld(origin, basis, [cx - hx, cy - hy, cz + hz]),
        localToWorld(origin, basis, [cx + hx, cy - hy, cz + hz]),
        localToWorld(origin, basis, [cx + hx, cy + hy, cz + hz]),
        localToWorld(origin, basis, [cx - hx, cy + hy, cz + hz]),
        localToWorld(origin, basis, [cx - hx, cy - hy, cz - hz]),
        localToWorld(origin, basis, [cx + hx, cy - hy, cz - hz]),
        localToWorld(origin, basis, [cx + hx, cy + hy, cz - hz]),
        localToWorld(origin, basis, [cx - hx, cy + hy, cz - hz])
    ];
    var quads = [
        [0, 1, 2, 3],
        [5, 4, 7, 6],
        [1, 5, 6, 2],
        [4, 0, 3, 7],
        [3, 2, 6, 7],
        [4, 5, 1, 0]
    ];
    var isWhite = (ramp === pal.whiteRamp);
    var fillFn = xray
        ? (isWhite ? pal.xrayFill : "rgba(52, 68, 84, 0.24)")
        : function (nCam) { return _shadeColor(ramp, nCam, pal.dark && isWhite); };
    var stroke = xray ? pal.xrayStroke : (strokeOverride || (isWhite ? pal.shellEdge : null));
    for (var i = 0; i < quads.length; i++) {
        var q = quads[i];
        _addFace(faces, camera, [corners[q[0]], corners[q[1]], corners[q[2]], corners[q[3]]],
            fillFn, stroke, 0.75, partId, i, false, depthBias || 0);
    }
}

function _addBoneSegmentLoft(faces, camera, pStart, pEnd, forwardHint, rTopX, rTopZ, rBotX, rBotZ, trimStart, trimEnd, exp, nSeg, ramp, partId, pal, xray) {
    if (!pStart || !pEnd) return null;
    var diff = vSub(pStart, pEnd);
    var len = vLen(diff);
    if (len <= 0.008) return null;
    var t0 = Math.min(len * 0.28, trimStart || 0);
    var t1 = Math.min(len * 0.28, trimEnd || 0);
    var usable = len - t0 - t1;
    if (usable <= 0.004) return null;
    var up = vNorm(diff, [0, 1, 0]);
    var basis = makeBasisFromUpForward(up, forwardHint);
    var origin = vAdd(pEnd, vScale(up, t1));
    var rings = [
        { y: 0,             rx: rBotX * 0.90, rz: rBotZ * 0.90, exp: exp, ramp: ramp },
        { y: usable * 0.12, rx: rBotX,        rz: rBotZ,        exp: exp, ramp: ramp },
        { y: usable * 0.50, rx: (rTopX + rBotX) * 0.51, rz: (rTopZ + rBotZ) * 0.51, exp: exp, ramp: ramp },
        { y: usable * 0.88, rx: rTopX,        rz: rTopZ,        exp: exp, ramp: ramp },
        { y: usable,        rx: rTopX * 0.90, rz: rTopZ * 0.90, exp: exp, ramp: ramp }
    ];
    _addLoft(faces, camera, origin, basis, rings, nSeg, partId, pal, xray);
    return { origin: origin, basis: basis, usable: usable };
}

function buildRobotGeometry(pose, camera, pal, xray, quality) {
    var faces = [];
    if (!pose) return { faces: faces, overlays: [] };

    var pts = pose.pts;
    var rootO = pose.root || [0, 0, 0];
    var hi = (quality !== "fast");
    var nTorso = hi ? 14 : 10;
    var nHead = hi ? 14 : 10;
    var nLimb = hi ? 8 : 6;
    var nJoint = hi ? 8 : 6;
    var worldBasis = { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] };

    // 1. 骨盆黑色髋关节桥 + 胸甲盾形珍珠白外壳（随平地落地骨盆位姿 rootO 平移）
    _addBox(faces, camera, vAdd(rootO, [0, -0.024, 0]), worldBasis, 0, 0, 0, 0.088, 0.024, 0.044, RAMPS.darkMech, 10, pal, xray);

    var torsoStartIdx = faces.length;
    var torsoRings = [
        { y: 0.002, rx: 0.086, rz: 0.052, exp: 0.65, ramp: pal.whiteRamp },
        { y: 0.036, rx: 0.105, rz: 0.065, exp: 0.66, ramp: pal.whiteRamp },
        { y: 0.145, rx: 0.115, rz: 0.075, exp: 0.66, ramp: pal.whiteRamp },
        { y: 0.236, rx: 0.125, rz: 0.077, exp: 0.65, ramp: pal.whiteRamp },
        { y: 0.282, rx: 0.118, rz: 0.067, exp: 0.68, ramp: pal.whiteRamp },
        { y: 0.306, rx: 0.090, rz: 0.049, exp: 0.72, ramp: pal.whiteRamp }
    ];
    _addLoft(faces, camera, rootO, worldBasis, torsoRings, nTorso, 20, pal, xray);

    if (!xray) {
        var chestFrontCam = camera.normToCam([0, 0, 1]);
        var chestCenterCam = camera.toCam(vAdd(rootO, [0, 0.175, 0.078]));
        var chestVisible = (chestFrontCam[0] * (-chestCenterCam[0]) + chestFrontCam[1] * (-chestCenterCam[1]) + chestFrontCam[2] * (camera.dist - chestCenterCam[2])) > 0.04;
        if (chestVisible) {
            var cz = 0.079;
            var chestBaseDepth = -Infinity;
            for (var tf = torsoStartIdx; tf < faces.length; tf++) {
                var wc = faces[tf].wCenter;
                if (wc && (wc[2] - rootO[2]) > 0.02 && (wc[1] - rootO[1]) >= 0.08 && (wc[1] - rootO[1]) <= 0.285 && faces[tf].depth > chestBaseDepth) {
                    chestBaseDepth = faces[tf].depth;
                }
            }
            if (!isFinite(chestBaseDepth)) chestBaseDepth = chestCenterCam[2];
            var decalDepth = chestBaseDepth + 0.002;
            var rx0 = rootO[0], ry0 = rootO[1], rz0 = rootO[2];

            var bx = 0.050, by0 = 0.118, by1 = 0.208;
            _addFace(faces, camera, [
                [rx0 - bx, ry0 + by0, rz0 + cz], [rx0 + bx, ry0 + by0, rz0 + cz], [rx0 + bx, ry0 + by1, rz0 + cz], [rx0 - bx, ry0 + by1, rz0 + cz]
            ], function (nCam) { return _shadeColor(RAMPS.recess, nCam, false); }, pal.seamLine, 0.9, 21, 0, false, 0, 1.0, decalDepth);
            _addFace(faces, camera, [
                [rx0 - bx + 0.003, ry0 + by1 - 0.011, rz0 + cz + 0.001], [rx0 + bx - 0.003, ry0 + by1 - 0.011, rz0 + cz + 0.001],
                [rx0 + bx - 0.003, ry0 + by1 - 0.001, rz0 + cz + 0.001], [rx0 - bx + 0.003, ry0 + by1 - 0.001, rz0 + cz + 0.001]
            ], "rgba(92, 108, 124, 0.45)", null, 0, 21, 1, false, 0, 1.0, decalDepth);
            _addFace(faces, camera, [
                [rx0 - 0.016, ry0 + 0.161, rz0 + cz + 0.002], [rx0 + 0.016, ry0 + 0.161, rz0 + cz + 0.002],
                [rx0 + 0.016, ry0 + 0.166, rz0 + cz + 0.002], [rx0 - 0.016, ry0 + 0.166, rz0 + cz + 0.002]
            ], "rgba(96, 112, 128, 0.50)", null, 0, 21, 2, false, 0, 1.0, decalDepth);
            _addFace(faces, camera, [
                [rx0 - 0.020, ry0 + 0.176, rz0 + cz + 0.002], [rx0 + 0.020, ry0 + 0.176, rz0 + cz + 0.002],
                [rx0 + 0.020, ry0 + 0.185, rz0 + cz + 0.002], [rx0 - 0.020, ry0 + 0.185, rz0 + cz + 0.002]
            ], "#18212B", null, 0, 21, 3, false, 0, 1.0, decalDepth);
            _addFace(faces, camera, [
                [rx0 - 0.020, ry0 + 0.141, rz0 + cz + 0.002], [rx0 + 0.020, ry0 + 0.141, rz0 + cz + 0.002],
                [rx0 + 0.020, ry0 + 0.150, rz0 + cz + 0.002], [rx0 - 0.020, ry0 + 0.150, rz0 + cz + 0.002]
            ], "#18212B", null, 0, 21, 4, false, 0, 1.0, decalDepth);
            _addFace(faces, camera, [
                [rx0 - 0.026, ry0 + 0.246, rz0 + cz], [rx0 + 0.026, ry0 + 0.246, rz0 + cz], [rx0 + 0.026, ry0 + 0.258, rz0 + cz], [rx0 - 0.026, ry0 + 0.258, rz0 + cz]
            ], "#151D26", "rgba(96,112,128,0.45)", 0.7, 21, 5, false, 0, 1.0, decalDepth);
        }
    }

    // 2. 颈部与宽胶囊头盔 + 环绕亮黑面罩 + 三枚光学镜头
    var neckRings = [
        { y: 0.304, rx: 0.048, rz: 0.044, exp: 0.85, ramp: pal.whiteRamp },
        { y: 0.352, rx: 0.042, rz: 0.040, exp: 0.90, ramp: pal.whiteRamp },
        { y: 0.356, rx: 0.039, rz: 0.038, exp: 0.92, ramp: RAMPS.darkMech },
        { y: 0.376, rx: 0.039, rz: 0.038, exp: 0.92, ramp: RAMPS.darkMech }
    ];
    _addLoft(faces, camera, rootO, worldBasis, neckRings, nJoint, 25, pal, xray);

    var headO = pose.head.origin;
    var headB = pose.head.basis;
    var headStartIdx = faces.length;
    var headRings = [
        { y: -0.024, rx: 0.050, rz: 0.044, exp: 0.82, ramp: pal.whiteRamp },
        { y: -0.006, rx: 0.082, rz: 0.060, exp: 0.72, ramp: pal.whiteRamp },
        { y:  0.001, rx: 0.091, rz: 0.065, exp: 0.66, ramp: RAMPS.visor },
        { y:  0.043, rx: 0.092, rz: 0.066, exp: 0.66, ramp: pal.whiteRamp, seam: true },
        { y:  0.054, rx: 0.084, rz: 0.060, exp: 0.70, ramp: pal.whiteRamp },
        { y:  0.064, rx: 0.060, rz: 0.044, exp: 0.76, ramp: pal.whiteRamp }
    ];
    _addLoft(faces, camera, headO, headB, headRings, nHead, 30, pal, xray);

    if (!xray) {
        var hFwdCam = camera.normToCam(headB.forward);
        var visorCenterCam = camera.toCam(localToWorld(headO, headB, [0, 0.022, 0.066]));
        var visorFacing = hFwdCam[0] * (-visorCenterCam[0]) + hFwdCam[1] * (-visorCenterCam[1]) + hFwdCam[2] * (camera.dist - visorCenterCam[2]);
        if (visorFacing > 0.05) {
            var visorBaseDepth = visorCenterCam[2];
            for (var hf = headStartIdx; hf < faces.length; hf++) {
                var hwc = faces[hf].wCenter;
                if (hwc && vDot(vSub(hwc, headO), headB.forward) > 0.02 && faces[hf].depth > visorBaseDepth) {
                    visorBaseDepth = faces[hf].depth;
                }
            }
            var visorDetailDepth = visorBaseDepth + 0.002;
            _addFace(faces, camera, [
                localToWorld(headO, headB, [-0.068, 0.032, 0.063]),
                localToWorld(headO, headB, [-0.012, 0.036, 0.067]),
                localToWorld(headO, headB, [-0.016, 0.041, 0.067]),
                localToWorld(headO, headB, [-0.070, 0.037, 0.063])
            ], pal.visorSheen, null, 0, 31, 0, false, 0, 1.0, visorDetailDepth);

            var lensXs = [-0.034, 0.0, 0.034];
            for (var li = 0; li < lensXs.length; li++) {
                var lx = lensXs[li];
                var lz = 0.066 - Math.abs(lx) * 0.14;
                var lWorld = localToWorld(headO, headB, [lx, 0.022, lz]);
                var lNormWorld = vNorm(vAdd(vScale(headB.forward, 0.92), vScale(headB.right, lx * 4.5)), headB.forward);
                var lNormCam = camera.normToCam(lNormWorld);
                var lCam = camera.toCam(lWorld);
                var lDot = lNormCam[0] * (-lCam[0]) + lNormCam[1] * (-lCam[1]) + lNormCam[2] * (camera.dist - lCam[2]);
                if (lDot > 0.08) {
                    var lProj = camera.project(lWorld);
                    var rPx = Math.max(1.6, Math.min(5.2, 0.0085 * lProj.s));
                    faces.push({
                        kind: "lens",
                        x: lProj.x,
                        y: lProj.y,
                        r: rPx,
                        depth: Math.max(visorDetailDepth, lProj.z + 0.003),
                        partId: 31,
                        faceId: 1 + li
                    });
                }
            }
        }
    }

    // 3. 双臂与共享横向开合夹爪几何
    function _buildArm(sideSign, shPitchIdx, shRollIdx, elbowIdx, wristIdx, handFrame, partBase) {
        var jPitch = pts[shPitchIdx];
        var jRoll = pts[shRollIdx];
        var jElbow = pts[elbowIdx];
        var jWrist = pts[wristIdx];
        if (!jPitch || !jRoll) return;

        var torsoAnchor = vAdd(rootO, [sideSign * 0.114, 0.274, 0]);
        _addBoneSegmentLoft(faces, camera, torsoAnchor, jPitch, [0, 0, 1], 0.022, 0.022, 0.022, 0.022, 0, 0, 0.95, nJoint, RAMPS.darkMech, partBase, pal, xray);

        var shFk = pose.jointBases[shRollIdx + 1];
        var armDir = (jElbow && vDist(jRoll, jElbow) > 1e-4) ? vSub(jRoll, jElbow) : shFk.up;
        var shBasis = makeBasisFromUpForward(armDir, shFk.forward);
        var shOrigin = vAdd(jRoll, vScale(shBasis.right, sideSign * 0.008));
        var capRings = [
            { y: -0.044, rx: 0.024, rz: 0.026, exp: 0.80, ramp: pal.whiteRamp },
            { y: -0.016, rx: 0.034, rz: 0.039, exp: 0.72, ramp: pal.whiteRamp },
            { y:  0.020, rx: 0.035, rz: 0.042, exp: 0.70, ramp: pal.whiteRamp },
            { y:  0.044, rx: 0.024, rz: 0.029, exp: 0.78, ramp: pal.whiteRamp }
        ];
        _addLoft(faces, camera, shOrigin, shBasis, capRings, nLimb, partBase + 1, pal, xray);

        if (jElbow) {
            _addBoneSegmentLoft(faces, camera, jRoll, jElbow, shFk.forward, 0.031, 0.034, 0.028, 0.030, 0.024, 0.014, 0.82, nLimb, pal.whiteRamp, partBase + 2, pal, xray);
            var elbBasis = makeBasisFromUpForward(armDir, shFk.forward);
            _addBox(faces, camera, jElbow, elbBasis, 0, 0, 0, 0.021, 0.020, 0.022, RAMPS.darkMech, partBase + 3, pal, xray);
        }

        if (jElbow && jWrist) {
            var foreFk = pose.jointBases[elbowIdx + 1];
            _addBoneSegmentLoft(faces, camera, jElbow, jWrist, foreFk.forward, 0.029, 0.031, 0.024, 0.026, 0.014, 0.010, 0.80, nLimb, pal.whiteRamp, partBase + 4, pal, xray);
            _addBox(faces, camera, jWrist, foreFk, 0, 0, 0, 0.018, 0.016, 0.019, RAMPS.darkMech, partBase + 5, pal, xray);
        }

        // 夹爪（共享 resolveGripper：外侧白爪 48mm 向远离身体方向张开，内侧深色爪 43mm 向靠近身体一侧微张）
        if (handFrame) {
            var g = resolveGripper(handFrame, handFrame.openingDeg);
            var hb = handFrame.basis;
            var ho = handFrame.origin;
            _addBox(faces, camera, ho, hb, 0, -0.010, 0, 0.014, 0.010, 0.016, RAMPS.darkMech, partBase + 6, pal, xray);
            if (g) {
                var s = g.side;
                _addBox(faces, camera, g.outerPivot, g.outerBasis, s * 0.004, -0.018, 0, 0.0075, 0.018, 0.015, pal.whiteRamp, partBase + 7, pal, xray);
                _addBox(faces, camera, g.outerPivot, g.outerBasis, s * 0.003, -0.041, 0, 0.0055, 0.008, 0.012, pal.whiteRamp, partBase + 8, pal, xray);
                _addBox(faces, camera, g.innerPivot, g.innerBasis, -s * 0.002, -0.0215, 0, 0.006, 0.0215, 0.012, RAMPS.darkMech, partBase + 9, pal, xray);
            }
        }
    }

    _buildArm( 1, 12, 13, 14, 18, pose.rightHand, 40);
    _buildArm(-1, 15, 16, 17, 19, pose.leftHand,  55);

    // 4. 双腿
    function _buildLeg(sideSign, hipYawIdx, hipPitchIdx, kneeIdx, anklePitchIdx, ankleRollIdx, footFrame, partBase) {
        var jHipY = pts[hipYawIdx];
        var jHipP = pts[hipPitchIdx];
        var jKnee = pts[kneeIdx];
        var jAnkP = pts[anklePitchIdx];
        var jAnkR = pts[ankleRollIdx];

        if (jHipY && jHipP) {
            var hpFk = pose.jointBases[hipPitchIdx + 1];
            _addBox(faces, camera, vScale(vAdd(jHipY, jHipP), 0.5), hpFk, 0, 0, 0, 0.030, 0.032, 0.030, RAMPS.darkMech, partBase, pal, xray);
            _addBox(faces, camera, jHipP, hpFk, 0, -0.004, 0, 0.028, 0.020, 0.028, RAMPS.darkMech, partBase, pal, xray);
        }

        if (jHipP && jKnee) {
            var thFk = pose.jointBases[hipPitchIdx + 1];
            var thighStartIdx = faces.length;
            var thighSeg = _addBoneSegmentLoft(faces, camera, jHipP, jKnee, thFk.forward, 0.042, 0.045, 0.040, 0.043, 0.012, 0.016, 0.60, nLimb, pal.whiteRamp, partBase + 1, pal, xray);
            if (!xray && thighSeg && hi) {
                var thFwdCam = camera.normToCam(thighSeg.basis.forward);
                var thMidW = localToWorld(thighSeg.origin, thighSeg.basis, [0, thighSeg.usable * 0.52, 0.044]);
                var thMidCam = camera.toCam(thMidW);
                var thVis = thFwdCam[0] * (-thMidCam[0]) + thFwdCam[1] * (-thMidCam[1]) + thFwdCam[2] * (camera.dist - thMidCam[2]);
                if (thVis > 0.04) {
                    var ux = 0.024, uy0 = thighSeg.usable * 0.16, uy1 = thighSeg.usable * 0.88, uz = 0.044;
                    var uPts = [
                        localToWorld(thighSeg.origin, thighSeg.basis, [-ux, uy1, uz]),
                        localToWorld(thighSeg.origin, thighSeg.basis, [-ux, uy0, uz]),
                        localToWorld(thighSeg.origin, thighSeg.basis, [ ux, uy0, uz]),
                        localToWorld(thighSeg.origin, thighSeg.basis, [ ux, uy1, uz])
                    ];
                    var u2d = [];
                    var uDepth = -Infinity;
                    for (var tf2 = thighStartIdx; tf2 < faces.length; tf2++) {
                        var twc = faces[tf2].wCenter;
                        if (twc && vDot(vSub(twc, thighSeg.origin), thighSeg.basis.forward) > 0.01 && faces[tf2].depth > uDepth) {
                            uDepth = faces[tf2].depth;
                        }
                    }
                    var uAvgD = 0;
                    for (var ui = 0; ui < uPts.length; ui++) {
                        var up = camera.project(uPts[ui]);
                        u2d.push([up.x, up.y]);
                        uAvgD += up.z;
                    }
                    if (!isFinite(uDepth)) uDepth = uAvgD * 0.25;
                    faces.push({
                        kind: "polyline",
                        pts: u2d,
                        color: pal.seamLine,
                        lineW: 1.0,
                        depth: uDepth + 0.002,
                        partId: partBase + 1,
                        faceId: 900
                    });
                }
            }
            _addBox(faces, camera, jKnee, thFk, 0, 0, 0, 0.032, 0.022, 0.032, RAMPS.darkMech, partBase + 2, pal, xray);
        }

        if (jKnee && jAnkP) {
            var shFk = pose.jointBases[kneeIdx + 1];
            _addBoneSegmentLoft(faces, camera, jKnee, jAnkP, shFk.forward, 0.040, 0.043, 0.035, 0.038, 0.016, 0.014, 0.64, nLimb, pal.whiteRamp, partBase + 3, pal, xray);
            var shinUp = vNorm(vSub(jKnee, jAnkP), [0, 1, 0]);
            var shaftTop = vAdd(jAnkP, vScale(shinUp, 0.032));
            _addBoneSegmentLoft(faces, camera, shaftTop, jAnkP, shFk.forward, 0.023, 0.024, 0.023, 0.024, 0, 0, 0.88, nJoint, RAMPS.darkMech, partBase + 4, pal, xray);
        }
        if (jAnkP && jAnkR) {
            var anFk = pose.jointBases[ankleRollIdx + 1];
            _addBox(faces, camera, jAnkP, anFk, 0, 0, 0, 0.025, 0.015, 0.025, RAMPS.darkMech, partBase + 4, pal, xray);
            _addBoneSegmentLoft(faces, camera, jAnkP, jAnkR, anFk.forward, 0.024, 0.025, 0.024, 0.025, 0, 0, 0.88, nJoint, RAMPS.darkMech, partBase + 4, pal, xray);
        }

        if (footFrame) {
            var fo = footFrame.origin;
            var fb = footFrame.basis;
            var fw = MODEL_DIMS.footWidth * 0.5;
            var fHeel = MODEL_DIMS.footHeel;
            var fToe = MODEL_DIMS.footToe;
            var fH = MODEL_DIMS.footHeight;
            var zMid = (fToe - fHeel) * 0.5;
            var zHalf = (fToe + fHeel) * 0.5;

            _addBox(faces, camera, fo, fb, 0, -fH + 0.002, zMid, fw * 0.99, 0.0025, zHalf * 0.99, RAMPS.soleRim, partBase + 5, pal, xray, null, -0.002);
            var footRings = [
                { y: -fH + 0.004, rx: fw,        rz: zHalf,        exp: 0.42, ramp: pal.whiteRamp, zOff: zMid },
                { y: -0.003,      rx: fw * 0.98, rz: zHalf * 0.98, exp: 0.44, ramp: pal.whiteRamp, zOff: zMid },
                { y:  0.000,      rx: fw * 0.92, rz: zHalf * 0.93, exp: 0.48, ramp: pal.whiteRamp, zOff: zMid }
            ];
            _addLoft(faces, camera, fo, fb, footRings, hi ? 10 : 8, partBase + 6, pal, xray);

            var instepRings = [
                { y: 0.000, rx: 0.032, rz: 0.050, exp: 0.56, ramp: pal.whiteRamp, zOff: 0.012 },
                { y: 0.022, rx: 0.030, rz: 0.042, exp: 0.62, ramp: pal.whiteRamp, zOff: 0.006 },
                { y: 0.042, rx: 0.026, rz: 0.032, exp: 0.70, ramp: pal.whiteRamp, zOff: 0.000 }
            ];
            _addLoft(faces, camera, fo, fb, instepRings, nJoint, partBase + 7, pal, xray);

            if (!xray && sideSign > 0 && hi) {
                _addFace(faces, camera, [
                    localToWorld(fo, fb, [0.012, 0.001, 0.098]),
                    localToWorld(fo, fb, [0.034, 0.001, 0.098]),
                    localToWorld(fo, fb, [0.034, 0.001, 0.086]),
                    localToWorld(fo, fb, [0.012, 0.001, 0.086])
                ], "#7B8FA3", null, 0, partBase + 8, 0, false, 0.004);
            }
        }
    }

    _buildLeg(-1, 0, 2, 3, 4, 5, pose.leftFoot,  70);
    _buildLeg( 1, 6, 8, 9, 10, 11, pose.rightFoot, 90);

    faces.sort(function (a, b) {
        if (Math.abs(a.depth - b.depth) > 1e-6) return a.depth - b.depth;
        if (a.partId !== b.partId) return a.partId - b.partId;
        return a.faceId - b.faceId;
    });

    return { faces: faces, overlays: [] };
}

// ============================================================================
// 轻量化动线构建（统一腕心轨迹 + 动作语义化旋转弧 + 共享夹爪开合弧）
// ============================================================================
function _projectArrowHead(x0, y0, x1, y1, size) {
    var dx = x1 - x0, dy = y1 - y0;
    var l = Math.sqrt(dx * dx + dy * dy);
    if (l < 1e-3) return null;
    var ux = dx / l, uy = dy / l;
    var px = -uy, py = ux;
    return [
        [x1, y1],
        [x1 - ux * size + px * size * 0.62, y1 - uy * size + py * size * 0.62],
        [x1 - ux * size - px * size * 0.62, y1 - uy * size - py * size * 0.62]
    ];
}

function buildTrails(scene, frame, pose, camera, disabledIds, options) {
    var trails = [];
    if (!scene || !frame || !pose) return trails;
    var opts = options || {};
    var isPlaying = opts.playing !== false;
    var isModal = (opts.isModal !== undefined) ? (opts.isModal === true) : (camera.h >= 340);
    var arrowSize = isModal ? 6.0 : 5.0;

    var curTime = frame.t;
    var phInfo = phaseInfoAt(scene, curTime);
    var isHolding = phInfo.isHolding === true;

    // 头部用例由 J21/J22 旋转弧清晰表达，不画头顶短轨迹
    var hasHeadArc = (scene.angleStats[21] && scene.angleStats[21].spanDeg >= 0.5) ||
        (scene.angleStats[22] && scene.angleStats[22].spanDeg >= 0.5);

    var keys = ["6", "12", "19", "20", "22", "root"];
    for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k === "22" && hasHeadArc) continue;
        // 平地深蹲/侧摆时双足贴地，取消脚下微小残余滑移线，改由骨盆质心轨迹 root 清晰表达整机起伏/横移
        if (scene.groundBodyMotion && (k === "6" || k === "12")) continue;
        var meta = scene.trailMeta[k];
        if (!meta || !meta.active || meta.pts.length < 2) continue;
        if (meta.maxDisp < 0.002) continue;

        // 双爪用例在夹爪开合阶段腕心静止，隐藏腕心空间轨迹让位于横向开合弧
        if ((k === "19" || k === "20") && meta.isClearanceOnly && phInfo.activeJoints && phInfo.movingEnds) {
            var gripId = Number(k);
            if (phInfo.activeJoints[gripId] && (phInfo.movingEnds[k] || 0) < 0.005) {
                continue;
            }
        }

        var full2d = [];
        for (var p = 0; p < meta.pts.length; p++) {
            var pr = camera.project(meta.pts[p]);
            full2d.push({ x: pr.x, y: pr.y, t: meta.ts[p] });
        }

        var curEnd3d = trailPoint(frame, k);
        var cur2d = curEnd3d ? camera.project(curEnd3d) : full2d[full2d.length - 1];
        var elapsed2d = [];
        var upcoming2d = [];
        for (var q = 0; q < full2d.length; q++) {
            if (full2d[q].t <= curTime) elapsed2d.push([full2d[q].x, full2d[q].y]);
        }
        elapsed2d.push([cur2d.x, cur2d.y]);

        upcoming2d.push([cur2d.x, cur2d.y]);
        for (var q2 = 0; q2 < full2d.length; q2++) {
            if (full2d[q2].t > curTime) upcoming2d.push([full2d[q2].x, full2d[q2].y]);
        }

        // 每条轨迹仅保留至多 1 个实时运动方向开口箭头；暂停、到位保持或投影位移极小时隐藏
        var liveArrow = null;
        if (isPlaying && !isHolding) {
            var idx = frame.frameIndex;
            var nextIdx = Math.min(scene.frames.length - 1, idx + 1);
            var prevEnd = trailPoint(scene.frames[idx], k);
            var nextEnd = trailPoint(scene.frames[nextIdx], k);
            if (prevEnd && nextEnd) {
                var dt = Math.max(1e-4, scene.frames[nextIdx].t - scene.frames[idx].t);
                var speed3d = vDist(nextEnd, prevEnd) / dt;
                if (speed3d > 0.008) {
                    var pPrev = camera.project(prevEnd);
                    var pNext = camera.project(nextEnd);
                    var sdx = pNext.x - pPrev.x, sdy = pNext.y - pPrev.y;
                    var sl = Math.hypot(sdx, sdy);
                    if (sl > 0.75) {
                        var lead = isModal ? 10.5 : 9.0;
                        var tipX = cur2d.x + (sdx / sl) * lead;
                        var tipY = cur2d.y + (sdy / sl) * lead;
                        liveArrow = _projectArrowHead(cur2d.x, cur2d.y, tipX, tipY, arrowSize);
                    }
                }
            }
        }

        trails.push({
            id: k,
            isClearanceOnly: meta.isClearanceOnly,
            isOverlayTrail: !!meta.isOverlayTrail,
            full2d: full2d,
            elapsed2d: elapsed2d,
            upcoming2d: upcoming2d,
            start2d: [full2d[0].x, full2d[0].y],
            end2d: [full2d[full2d.length - 1].x, full2d[full2d.length - 1].y],
            cur2d: [cur2d.x, cur2d.y],
            closedLoop: meta.closedLoop,
            arrows: [],
            liveArrow: liveArrow
        });
    }
    return trails;
}

function buildRotationArcs(scene, frame, pose, camera, disabledIds, options) {
    var arcs = [];
    if (!scene || !frame || !pose) return arcs;
    var opts = options || {};
    var isPlaying = opts.playing !== false;
    var isModal = (opts.isModal !== undefined) ? (opts.isModal === true) : (camera.h >= 340);
    var arrowSize = isModal ? 6.0 : 5.0;

    var phInfo = phaseInfoAt(scene, frame.t);
    var isHolding = phInfo.isHolding === true;
    var hasPhases = phInfo.total > 0 && phInfo.activeJoints !== null;

    var pool = _uniqueIds(scene.testedIds.concat(scene.clearanceIds).concat(scene.jointIds));
    // 单轴判定依据用例原始运动轴数量，隔离状态仅过滤显示候选、不得改写阶段语义
    var movingJointCount = 0;
    for (var mi = 0; mi < pool.length; mi++) {
        var mId = pool[mi];
        if (scene.angleStats[mId] && scene.angleStats[mId].spanDeg >= 0.5) {
            movingJointCount++;
        }
    }
    var isSingleAxisCase = (movingJointCount <= 1) || (scene.testedIds.length === 1 && scene.clearanceIds.length === 0);

    // 按阶段语义严格筛选旋转弧（速度仅决定方向箭头，不越界放行非本阶段关节）：
    // 1. 夹爪（J19/J20）：在当前阶段夹爪活跃（或无阶段/单轴）时显示共享横向开合弧；
    // 2. 头部（J21/J22）：仅在当前阶段活跃（或无阶段/单轴）时显示对应单轴弧；
    // 3. 髋偏航（J1/J7）：仅在当前阶段为纯髋偏航动作（同侧膝/髋俯仰/踝未大摆）或无阶段/单轴时显示；
    // 4. 单轴测试或末端几乎无空间位移的轴：保留单轴弧；
    // 5. 普通多轴手臂/腿部摆动（已有清晰末端轨迹）：不再画肩肘膝踝旋转弧。
    var cands = [];
    for (var i = 0; i < pool.length; i++) {
        var jid = pool[i];
        if (hasJoint(disabledIds, jid)) continue;
        var st = scene.angleStats[jid];
        if (!st || !st.hasAngles || st.spanDeg < 0.5) continue;
        var curDeg = frame.a[String(jid)];
        if (!isFinite(curDeg)) continue;

        var vel = frame.velA[String(jid)] || 0;
        var activeNow = !hasPhases || !!phInfo.activeJoints[jid];
        var isGripper = (jid === 19 || jid === 20);
        var isHead = (jid === 21 || jid === 22);
        var isHipYaw = (jid === 1 || jid === 7);

        var eligible = false;
        if (isGripper) {
            eligible = activeNow || isSingleAxisCase;
        } else if (isHead) {
            eligible = activeNow || isSingleAxisCase;
        } else if (isHipYaw) {
            if (isSingleAxisCase || !hasPhases) {
                eligible = true;
            } else if (activeNow) {
                var legBase = (jid === 1) ? 2 : 8;
                var hasOtherLegActive = false;
                for (var oj = legBase; oj <= legBase + 4; oj++) {
                    if (phInfo.activeJoints[oj]) { hasOtherLegActive = true; break; }
                }
                eligible = !hasOtherLegActive;
            }
        } else if (isSingleAxisCase) {
            eligible = true;
        } else if (scene.groundBodyMotion && jid >= 1 && jid <= 12) {
            // 平地深蹲/侧摆已通过整机贴地动作与骨盆质心轨迹清晰呈现，避免在双腿堆叠旋转弧
            eligible = false;
        } else {
            var ek = _limbEndKeyForJoint(jid);
            var tm = ek ? scene.trailMeta[ek] : null;
            if (!tm || tm.maxDisp < 0.025) eligible = activeNow;
        }
        if (!eligible) continue;

        var role = jointRole(jid, scene.testedIds, scene.clearanceIds, disabledIds);
        var score = (role === "tested" ? 100 : 40) + Math.min(40, Math.abs(vel) * 1.5) + Math.min(20, st.spanDeg * 0.4);
        cands.push({ id: jid, st: st, curDeg: curDeg, vel: vel, role: role, score: score });
    }
    cands.sort(function (a, b) { return b.score - a.score; });

    // 镜像关节成对保留，最多 4 条弧
    var candById = {};
    for (var ci = 0; ci < cands.length; ci++) candById[cands[ci].id] = cands[ci];
    var units = [];
    var grouped = {};
    for (var ui = 0; ui < cands.length; ui++) {
        var cur = cands[ui];
        if (grouped[cur.id]) continue;
        var mirId = MIRROR_PAIR[cur.id];
        var mir = (mirId && !grouped[mirId]) ? candById[mirId] : null;
        if (mir) {
            units.push({ items: [cur, mir], size: 2, score: Math.max(cur.score, mir.score) + 12 });
            grouped[cur.id] = true;
            grouped[mir.id] = true;
        } else {
            units.push({ items: [cur], size: 1, score: cur.score });
            grouped[cur.id] = true;
        }
    }
    units.sort(function (a, b) { return b.score - a.score; });

    var picked = [];
    for (var pk = 0; pk < units.length && picked.length < 4; pk++) {
        var u = units[pk];
        if (picked.length + u.size <= 4) {
            for (var k2 = 0; k2 < u.items.length; k2++) picked.push(u.items[k2]);
        }
    }

    for (var pi = 0; pi < picked.length; pi++) {
        var item = picked[pi];
        var jid2 = item.id;
        var sp = JOINT_SPECS[jid2];
        var center3d = pose.pts[jid2 - 1];
        if (!sp || !center3d) continue;

        // 夹爪（J19 右手 / J20 左手）：严格共享 resolveGripper() 的外爪指尖弧线，消除几何与轨迹脱离
        if (jid2 === 19 || jid2 === 20) {
            var hf = (jid2 === 19) ? pose.rightHand : pose.leftHand;
            if (hf) {
                var maxAbsG = Math.max(Math.abs(item.st.minDeg), Math.abs(item.st.maxDeg));
                var minAbsG = Math.min(Math.abs(item.st.minDeg), Math.abs(item.st.maxDeg));
                if (item.st.minDeg <= 0 && item.st.maxDeg >= 0) minAbsG = 0;
                var curAbsG = Math.abs(item.curDeg);

                var gCur = resolveGripper(hf, curAbsG);
                var cProjG = camera.project(gCur.outerPivot);
                var gArc2d = [];
                for (var gs = 0; gs <= 16; gs++) {
                    var ad = minAbsG + (maxAbsG - minAbsG) * (gs / 16);
                    var gSample = resolveGripper(hf, ad);
                    var gp = camera.project(gSample.outerArcPt);
                    gArc2d.push([gp.x, gp.y]);
                }
                var gPtrP = camera.project(gCur.outerArcPt);
                var gDirArrow = null;

                // 用相邻真实帧的绝对张角差决定当前张开/闭合方向（J19 负角与 J20 正角完全同步）
                if (isPlaying && !isHolding) {
                    var fIdx = frame.frameIndex;
                    var fNext = Math.min(scene.frames.length - 1, fIdx + 1);
                    var prevDeg = (scene.frames[fIdx].a || {})[String(jid2)];
                    var nextDeg = (scene.frames[fNext].a || {})[String(jid2)];
                    var deltaOpen = (isFinite(prevDeg) && isFinite(nextDeg))
                        ? (Math.abs(nextDeg) - Math.abs(prevDeg))
                        : ((Math.abs(item.curDeg + item.vel * 0.1) - curAbsG));
                    if (Math.abs(deltaOpen) > 0.08) {
                        var dirDeg = deltaOpen > 0 ? Math.min(maxAbsG + 4, curAbsG + 7) : Math.max(0, curAbsG - 7);
                        var gNext = resolveGripper(hf, dirDeg);
                        var gNextP = camera.project(gNext.outerArcPt);
                        if (Math.hypot(gNextP.x - gPtrP.x, gNextP.y - gPtrP.y) > 0.8) {
                            gDirArrow = _projectArrowHead(gPtrP.x, gPtrP.y, gNextP.x, gNextP.y, arrowSize);
                        }
                    }
                }
                arcs.push({
                    id: jid2,
                    role: item.role,
                    isGripper: true,
                    center2d: [cProjG.x, cProjG.y],
                    arc2d: gArc2d,
                    pointer2d: [gPtrP.x, gPtrP.y],
                    dirArrow: gDirArrow,
                    edgeOn: false,
                    rWorld: 0.052,
                    minDeg: item.st.minDeg,
                    maxDeg: item.st.maxDeg,
                    curDeg: item.curDeg
                });
                continue;
            }
        }

        var parentBase = pose.jointBases[sp.parent] || { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] };
        var axisW = vNorm(localToWorld([0, 0, 0], parentBase, sp.axis), [0, 1, 0]);
        var refHint = (jid2 === 21 || jid2 === 1 || jid2 === 7)
            ? parentBase.forward
            : ((sp.axis[0] !== 0) ? parentBase.forward : parentBase.right);
        var refU = vSub(refHint, vScale(axisW, vDot(refHint, axisW)));
        if (vLen(refU) < 1e-4) {
            refU = vSub([0, 0, 1], vScale(axisW, vDot([0, 0, 1], axisW)));
            if (vLen(refU) < 1e-4) refU = vSub([1, 0, 0], vScale(axisW, vDot([1, 0, 0], axisW)));
        }
        refU = vNorm(refU, [1, 0, 0]);

        var cProj = camera.project(center3d);
        var screenRadius = Math.max(15, Math.min(26, camera.h * 0.080));
        var rWorld = Math.max(0.032, Math.min(0.095, screenRadius / Math.max(80, cProj.s)));
        if (jid2 === 21) rWorld = Math.max(rWorld, 0.112);

        var minDeg = item.st.minDeg;
        var maxDeg = item.st.maxDeg;
        var curDeg2 = item.curDeg;
        var zero = sp.visualZeroDeg;
        var sign = sp.visualSign;

        function _ptAtDeg(deg) {
            var rad = sign * (deg - zero) * DEG2RAD;
            var dir = rotAxis(refU, axisW, rad);
            return vAdd(center3d, vScale(dir, rWorld));
        }

        var axisCam = camera.normToCam(axisW);
        var edgeOn = Math.abs(axisCam[2]) < 0.20;

        var arc2d = [];
        var nSteps = Math.max(10, Math.min(26, Math.ceil((maxDeg - minDeg) / 4)));
        var pointer2d = null;
        var dirArrow = null;

        if (!edgeOn) {
            for (var si = 0; si <= nSteps; si++) {
                var dg = minDeg + (maxDeg - minDeg) * (si / nSteps);
                var pr = camera.project(_ptAtDeg(dg));
                arc2d.push([pr.x, pr.y]);
            }
            var ptrP = camera.project(_ptAtDeg(curDeg2));
            pointer2d = [ptrP.x, ptrP.y];
            if (isPlaying && !isHolding && Math.abs(item.vel) > 0.35) {
                var stepDeg = (item.vel > 0 ? 1 : -1) * Math.max(4, Math.min(12, (maxDeg - minDeg) * 0.16));
                var nextP = camera.project(_ptAtDeg(curDeg2 + stepDeg));
                dirArrow = _projectArrowHead(ptrP.x, ptrP.y, nextP.x, nextP.y, arrowSize);
            }
        } else {
            var axEnd = camera.project(vAdd(center3d, vScale(axisW, 0.05)));
            var axDx = axEnd.x - cProj.x, axDy = axEnd.y - cProj.y;
            var axL = Math.hypot(axDx, axDy);
            var perpX = axL > 0.5 ? (-axDy / axL) : 1;
            var perpY = axL > 0.5 ? (axDx / axL) : 0;
            var upX = axL > 0.5 ? (axDx / axL) : 0;
            var upY = axL > 0.5 ? (axDy / axL) : -1;

            var midDeg = 0.5 * (minDeg + maxDeg);
            var pMid0 = camera.project(_ptAtDeg(midDeg - 2.0));
            var pMid1 = camera.project(_ptAtDeg(midDeg + 2.0));
            var refDx = pMid1.x - pMid0.x, refDy = pMid1.y - pMid0.y;
            if (Math.hypot(refDx, refDy) < 0.35) {
                var pMin3 = camera.project(_ptAtDeg(minDeg));
                var pMax3 = camera.project(_ptAtDeg(maxDeg));
                refDx = pMax3.x - pMin3.x;
                refDy = pMax3.y - pMin3.y;
            }
            if (refDx * perpX + refDy * perpY < 0) {
                perpX = -perpX;
                perpY = -perpY;
            }

            var halfW = Math.max(18, Math.min(34, screenRadius * 1.15));
            var bowH = halfW * 0.34;
            var yShift = (jid2 === 21) ? -Math.min(26, camera.h * 0.11) : 0;

            function _edgePt(uNorm) {
                var ang = uNorm * 1.05;
                var bx = cProj.x + perpX * (Math.sin(ang) * halfW) + upX * (yShift - (1 - Math.cos(ang)) * bowH);
                var by = cProj.y + perpY * (Math.sin(ang) * halfW) + upY * (yShift - (1 - Math.cos(ang)) * bowH);
                return [bx, by];
            }

            for (var es = 0; es <= 14; es++) {
                arc2d.push(_edgePt(-1 + 2 * (es / 14)));
            }
            var curU = (maxDeg - minDeg) > 1e-4 ? (-1 + 2 * ((curDeg2 - minDeg) / (maxDeg - minDeg))) : 0;
            pointer2d = _edgePt(curU);
            if (isPlaying && !isHolding && Math.abs(item.vel) > 0.35) {
                var velSign = item.vel > 0 ? 1 : -1;
                var pNow3 = camera.project(_ptAtDeg(curDeg2));
                var pNext3 = camera.project(_ptAtDeg(curDeg2 + velSign * 6.0));
                var liveDx = pNext3.x - pNow3.x, liveDy = pNext3.y - pNow3.y;
                var liveLen = Math.hypot(liveDx, liveDy);
                var liveDot = liveDx * perpX + liveDy * perpY;
                if (liveLen > 0.08 && Math.abs(liveDot) > 0.04) {
                    var dirSign = liveDot >= 0 ? 1 : -1;
                    var du = dirSign * 0.28;
                    var nextE = _edgePt(Math.max(-1.08, Math.min(1.08, curU + du)));
                    var candArrow = _projectArrowHead(pointer2d[0], pointer2d[1], nextE[0], nextE[1], arrowSize);
                    if (candArrow) {
                        var abx = 0.5 * (candArrow[1][0] + candArrow[2][0]);
                        var aby = 0.5 * (candArrow[1][1] + candArrow[2][1]);
                        if ((candArrow[0][0] - abx) * liveDx + (candArrow[0][1] - aby) * liveDy > 0) {
                            dirArrow = candArrow;
                        }
                    }
                }
            }
        }

        arcs.push({
            id: jid2,
            role: item.role,
            isGripper: false,
            center2d: [cProj.x, cProj.y],
            arc2d: arc2d,
            pointer2d: pointer2d,
            dirArrow: dirArrow,
            edgeOn: edgeOn,
            rWorld: rWorld,
            minDeg: minDeg,
            maxDeg: maxDeg,
            curDeg: curDeg2
        });
    }
    return arcs;
}

// ============================================================================
// 实体轮廓分带 + 外侧硬无冲突关节标签布局（永不覆盖机身）
// ============================================================================
function _rectsOverlap(a, b, pad) {
    var p = pad || 0;
    return !(a.x + a.w + p <= b.x || b.x + b.w + p <= a.x || a.y + a.h + p <= b.y || b.y + b.h + p <= a.y);
}

// 从已投影的实体面片以 6px 为一行建立无空隙轮廓左右边界（边-分带交点精确包络，双向外扩 >= 5px）
function buildSilhouetteBands(geometry, width, height) {
    var step = 6;
    var pad = 5.5;
    var nRows = Math.max(1, Math.ceil(height / step) + 1);
    var minXs = [];
    var maxXs = [];
    for (var r = 0; r < nRows; r++) {
        minXs.push(Infinity);
        maxXs.push(-Infinity);
    }
    var gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity;

    function _updateRow(row, x) {
        if (row >= 0 && row < nRows) {
            if (x < minXs[row]) minXs[row] = x;
            if (x > maxXs[row]) maxXs[row] = x;
        }
    }
    function _mark(x, y) {
        if (!isFinite(x) || !isFinite(y)) return;
        if (x < gMinX) gMinX = x;
        if (x > gMaxX) gMaxX = x;
        if (y < gMinY) gMinY = y;
        if (y > gMaxY) gMaxY = y;
        _updateRow(Math.floor(y / step), x);
    }

    var faces = (geometry && geometry.faces) ? geometry.faces : [];
    for (var i = 0; i < faces.length; i++) {
        var f = faces[i];
        if (!f || f.kind !== "face" || !f.pts || f.pts.length < 3) continue;
        var pts = f.pts;
        for (var e = 0; e < pts.length; e++) {
            var a = pts[e];
            var b = pts[(e + 1) % pts.length];
            _mark(a[0], a[1]);
            var y0 = a[1], y1 = b[1];
            var dy = y1 - y0;
            if (Math.abs(dy) > 1e-4) {
                var yLo = Math.min(y0, y1);
                var yHi = Math.max(y0, y1);
                var rStart = Math.max(0, Math.ceil(yLo / step));
                var rEnd = Math.min(nRows - 1, Math.floor(yHi / step));
                for (var rr = rStart; rr <= rEnd; rr++) {
                    var yBound = rr * step;
                    var t = (yBound - y0) / dy;
                    if (t >= 0 && t <= 1) {
                        var xs = a[0] + (b[0] - a[0]) * t;
                        _updateRow(rr - 1, xs);
                        _updateRow(rr, xs);
                    }
                }
            }
        }
    }

    var bands = [];
    for (var r2 = 0; r2 < nRows; r2++) {
        if (isFinite(minXs[r2]) && isFinite(maxXs[r2])) {
            bands.push({ minX: minXs[r2] - pad, maxX: maxXs[r2] + pad });
        } else {
            bands.push(null);
        }
    }
    var box = isFinite(gMinX)
        ? { x: gMinX - pad, y: gMinY - pad, w: (gMaxX - gMinX) + pad * 2, h: (gMaxY - gMinY) + pad * 2 }
        : null;
    return { step: step, pad: pad, bands: bands, box: box };
}

function _overlapsSilhouette(box, sil) {
    if (!sil || !sil.bands) return false;
    var step = sil.step;
    var vPad = sil.pad || 5.5;
    var r0 = Math.max(0, Math.floor((box.y - vPad) / step));
    var r1 = Math.min(sil.bands.length - 1, Math.floor((box.y + box.h + vPad) / step));
    for (var r = r0; r <= r1; r++) {
        var b = sil.bands[r];
        if (!b) continue;
        if (!(box.x + box.w <= b.minX || box.x >= b.maxX)) {
            return true;
        }
    }
    return false;
}

function _formatGroupText(grp) {
    var ids = grp.map(function (n) { return n.id; }).sort(function (a, b) { return a - b; });
    if (ids.length <= 2) return ids.map(function (id) { return "J" + id; }).join("/");
    var runs = [];
    var rs = ids[0], re = ids[0];
    for (var ri2 = 1; ri2 < ids.length; ri2++) {
        if (ids[ri2] === re + 1) {
            re = ids[ri2];
        } else {
            runs.push(rs === re ? ("J" + rs) : (re === rs + 1 ? ("J" + rs + "/J" + re) : ("J" + rs + "-" + re)));
            rs = re = ids[ri2];
        }
    }
    runs.push(rs === re ? ("J" + rs) : (re === rs + 1 ? ("J" + rs + "/J" + re) : ("J" + rs + "-" + re)));
    var joined = runs.join(",");
    if (joined.length <= 13) return joined;
    return "J" + ids[0] + "/J" + ids[1] + "+" + (ids.length - 2);
}

function layoutJointLabels(nodes, bounds, exclusions, silhouette, isModal) {
    var placed = [];
    if (!nodes || !nodes.length) return placed;

    var w = bounds.w, h = bounds.h;
    var margin = 6;
    var fontPx = isModal ? 12 : 11;
    var chipH = isModal ? 18 : 16;

    var hiNodes = [];
    var disBoxes = [];
    for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].role !== "neutral") {
            hiNodes.push(nodes[i]);
            if (nodes[i].role === "disabled") {
                disBoxes.push({ x: nodes[i].x - 10, y: nodes[i].y - 10, w: 20, h: 20 });
            }
        }
    }
    if (!hiNodes.length) return placed;

    var bodyBox = (silhouette && silhouette.box) ? silhouette.box : null;
    var centerX = bodyBox ? (bodyBox.x + bodyBox.w * 0.5) : (w * 0.5);

    function _inBounds(box) {
        return box.x >= margin && box.x + box.w <= w - margin && box.y >= margin && box.y + box.h <= h - margin;
    }
    function _hasHardConflict(box) {
        if (!_inBounds(box)) return true;
        if (_overlapsSilhouette(box, silhouette)) return true;
        for (var p = 0; p < placed.length; p++) {
            if (_rectsOverlap(box, placed[p], 2)) return true;
        }
        for (var d = 0; d < disBoxes.length; d++) {
            if (_rectsOverlap(box, disBoxes[d], 1)) return true;
        }
        if (exclusions) {
            for (var e = 0; e < exclusions.length; e++) {
                if (_rectsOverlap(box, exclusions[e], 1)) return true;
            }
        }
        return false;
    }

    function _chipWidth(text) {
        return Math.max(28, Math.round(text.length * (fontPx * 0.62) + 10));
    }

    // 仅在机器人投影外侧空白（左右外栏及必要时的上下边栏）寻找无碰撞槽位，绝不回退覆盖机身
    function _findOuterSlot(anchorX, anchorY, cw, preferLeft) {
        var edgeL = margin;
        var edgeR = Math.max(margin, w - cw - margin);
        var candXs = [];
        function _pushX(vx) {
            var r = Math.round(vx);
            if (r >= margin && r + cw <= w - margin && candXs.indexOf(r) < 0) candXs.push(r);
        }

        // 先根据锚点所在行处的真实轮廓外沿生成紧贴轮廓外的优雅外栏 X
        var nearL = edgeL, nearR = edgeR;
        if (silhouette && silhouette.bands) {
            var rMid = Math.max(0, Math.min(silhouette.bands.length - 1, Math.floor(anchorY / silhouette.step)));
            var b = silhouette.bands[rMid];
            if (b) {
                nearL = Math.max(margin, b.minX - cw - 8);
                nearR = Math.min(edgeR, b.maxX + 8);
            }
        } else if (bodyBox) {
            nearL = Math.max(margin, bodyBox.x - cw - 8);
            nearR = Math.min(edgeR, bodyBox.x + bodyBox.w + 8);
        }

        if (preferLeft) {
            _pushX(nearL); _pushX(edgeL); _pushX(margin + cw + 4);
            _pushX(nearR); _pushX(edgeR); _pushX(edgeR - cw - 4);
        } else {
            _pushX(nearR); _pushX(edgeR); _pushX(edgeR - cw - 4);
            _pushX(nearL); _pushX(edgeL); _pushX(margin + cw + 4);
        }

        var best = null, bestScore = Infinity;
        for (var xi = 0; xi < candXs.length; xi++) {
            var rx = candXs[xi];
            var sidePenalty = (preferLeft && rx > centerX) || (!preferLeft && rx + cw < centerX) ? 90 : 0;
            for (var ry = margin; ry <= h - chipH - margin; ry += 3) {
                var box = { x: rx, y: ry, w: cw, h: chipH };
                if (_hasHardConflict(box)) continue;
                var sc = sidePenalty + xi * 12 + Math.abs((ry + chipH * 0.5) - anchorY) * 1.2 + Math.abs((rx + cw * 0.5) - anchorX) * 0.18;
                if (sc < bestScore) {
                    bestScore = sc;
                    best = box;
                }
            }
            if (best && bestScore < 48 && xi < 2) break;
        }
        if (best) return best;

        // 兜底全局细网格扫描（仍严格满足 _hasHardConflict 包括实体轮廓与全部排除区）
        var stepX = Math.max(8, Math.floor((w - cw) / 14));
        for (var gx = margin; gx <= w - cw - margin; gx += stepX) {
            for (var gy = margin; gy <= h - chipH - margin; gy += 4) {
                var gb = { x: gx, y: gy, w: cw, h: chipH };
                if (_hasHardConflict(gb)) continue;
                var gd = Math.hypot((gx + cw * 0.5) - anchorX, (gy + chipH * 0.5) - anchorY);
                if (gd < bestScore) {
                    bestScore = gd;
                    best = gb;
                }
            }
        }
        return best;
    }

    function _packCompactSide(sideList, isLeft) {
        if (!sideList.length) return;
        var disList = [], tstList = [], clrList = [];
        for (var k = 0; k < sideList.length; k++) {
            if (sideList[k].role === "disabled") disList.push(sideList[k]);
            else if (sideList[k].role === "tested") tstList.push(sideList[k]);
            else clrList.push(sideList[k]);
        }
        disList.sort(function (a, b) { return a.y - b.y; });
        tstList.sort(function (a, b) { return a.y - b.y; });
        clrList.sort(function (a, b) { return a.y - b.y; });

        var maxSlots = Math.max(2, Math.floor((h - 24) / (chipH + 2)));
        var groups = [];
        for (var d = 0; d < disList.length; d++) groups.push([disList[d]]);
        var rem = Math.max(1, maxSlots - groups.length);
        function _bucket(arr, budget) {
            if (!arr.length || budget <= 0) return;
            var gs = Math.max(1, Math.ceil(arr.length / budget));
            for (var s = 0; s < arr.length; s += gs) groups.push(arr.slice(s, s + gs));
        }
        var nonDis = tstList.length + clrList.length;
        if (nonDis > 0) {
            var tBud = tstList.length ? Math.max(1, Math.round(rem * tstList.length / nonDis)) : 0;
            var cBud = clrList.length ? Math.max(1, rem - tBud) : 0;
            _bucket(tstList, tBud);
            _bucket(clrList, cBud);
        }
        for (var g = 0; g < groups.length; g++) {
            var grp = groups[g];
            var txt = _formatGroupText(grp);
            var cw = _chipWidth(txt);
            var slot = _findOuterSlot(grp[0].x, grp[0].y, cw, isLeft);
            if (slot) {
                placed.push({
                    id: grp[0].id,
                    text: txt,
                    role: grp[0].role,
                    anchorX: grp[0].x,
                    anchorY: grp[0].y,
                    x: slot.x,
                    y: slot.y,
                    w: slot.w,
                    h: slot.h,
                    fontPx: fontPx,
                    leader: true
                });
            }
        }
    }

    // 优先级：隔离 > 测试 > 避碰；同优先级按屏幕纵坐标排序，保证引线顺滑少交叉
    var prio = { disabled: 3, tested: 2, clearance: 1 };
    hiNodes.sort(function (a, b) {
        var pa = prio[a.role] || 0, pb = prio[b.role] || 0;
        if (pa !== pb) return pb - pa;
        if (Math.abs(a.y - b.y) > 2) return a.y - b.y;
        return a.id - b.id;
    });

    if (h <= 185 && hiNodes.length > 9) {
        var cLeft = [], cRight = [];
        for (var ci = 0; ci < hiNodes.length; ci++) {
            if (hiNodes[ci].x < centerX) cLeft.push(hiNodes[ci]);
            else cRight.push(hiNodes[ci]);
        }
        _packCompactSide(cLeft, true);
        _packCompactSide(cRight, false);
        return placed;
    }

    var unplaced = [];
    for (var ni = 0; ni < hiNodes.length; ni++) {
        var nd = hiNodes[ni];
        var label = "J" + nd.id;
        var cw2 = _chipWidth(label);
        var preferLeft = nd.x < centerX;
        var box = _findOuterSlot(nd.x, nd.y, cw2, preferLeft);
        if (box) {
            placed.push({
                id: nd.id,
                text: label,
                role: nd.role,
                anchorX: nd.x,
                anchorY: nd.y,
                x: box.x,
                y: box.y,
                w: box.w,
                h: box.h,
                fontPx: fontPx,
                leader: true
            });
        } else {
            unplaced.push(nd);
        }
    }

    if (unplaced.length > 0) {
        var uLeft = [], uRight = [];
        for (var ui = 0; ui < unplaced.length; ui++) {
            if (unplaced[ui].x < centerX) uLeft.push(unplaced[ui]);
            else uRight.push(unplaced[ui]);
        }
        _packCompactSide(uLeft, true);
        _packCompactSide(uRight, false);
    }
    return placed;
}

// ============================================================================
// Canvas 2D 绘制辅助（兼容 QtQuick Canvas，不使用 roundRect / ellipse）
// ============================================================================
function _roundedRectPath(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
}

function _fillEllipse(ctx, cx, cy, rx, ry, fillStyle) {
    if (rx <= 0.5 || ry <= 0.5) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.restore();
    ctx.fillStyle = fillStyle;
    ctx.fill();
}

function _setDash(ctx, arr) {
    if (ctx.setLineDash) ctx.setLineDash(arr || []);
}

function _strokeLine3D(ctx, camera, a, b, color, width, dash) {
    var pa = camera.project(a);
    var pb = camera.project(b);
    ctx.beginPath();
    _setDash(ctx, dash);
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.stroke();
    _setDash(ctx, []);
    return { a: pa, b: pb };
}

function _drawPoly2D(ctx, pts, fill, stroke, lineW) {
    if (!pts || pts.length < 3) return;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineW || 1; ctx.lineJoin = "round"; ctx.stroke(); }
}

function _strokePath2D(ctx, pts, color, width, dash) {
    if (!pts || pts.length < 2) return;
    ctx.beginPath();
    _setDash(ctx, dash);
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    _setDash(ctx, []);
}

function _drawOpenChevron(ctx, arrowPts, color, lineW) {
    if (!arrowPts || arrowPts.length < 3) return;
    ctx.beginPath();
    ctx.moveTo(arrowPts[1][0], arrowPts[1][1]);
    ctx.lineTo(arrowPts[0][0], arrowPts[0][1]);
    ctx.lineTo(arrowPts[2][0], arrowPts[2][1]);
    ctx.strokeStyle = color;
    ctx.lineWidth = lineW || 1.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
}

// ============================================================================
// 分层渲染管线（展台 -> 底层轨迹 -> 机器人实体 -> 实时端点/细弧 -> 节点/文字/隔离顶层）
// ============================================================================
function drawStage(ctx, scene, pose, camera, pal) {
    var w = camera.w, h = camera.h;

    var bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0.0, pal.stageTop);
    bg.addColorStop(0.58, pal.stageMid);
    bg.addColorStop(1.0, pal.stageBottom);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    var rad = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.06, w * 0.5, h * 0.46, Math.max(w, h) * 0.65);
    rad.addColorStop(0.0, pal.stageGlow);
    rad.addColorStop(1.0, "rgba(0,0,0,0)");
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, w, h);

    if (!scene) return;

    var gy = scene.groundY;
    var susp = scene.requiresSuspension;

    var floorCorners = [
        camera.project([-0.42, gy, -0.32]),
        camera.project([ 0.42, gy, -0.32]),
        camera.project([ 0.42, gy,  0.34]),
        camera.project([-0.42, gy,  0.34])
    ];
    _drawPoly2D(ctx, [
        [floorCorners[0].x, floorCorners[0].y],
        [floorCorners[1].x, floorCorners[1].y],
        [floorCorners[2].x, floorCorners[2].y],
        [floorCorners[3].x, floorCorners[3].y]
    ], pal.floorPlate, null, 0);

    var gridCol = susp ? pal.gridSusp : pal.gridLine;
    var gridDash = susp ? [4, 4] : [];
    for (var gi = -3; gi <= 3; gi++) {
        _strokeLine3D(ctx, camera, [-0.42, gy, gi * 0.11], [0.42, gy, gi * 0.11], gridCol, 1.0, gridDash);
    }
    for (var gj = -3; gj <= 3; gj++) {
        _strokeLine3D(ctx, camera, [gj * 0.14, gy, -0.33], [gj * 0.14, gy, 0.33], gridCol, 1.0, gridDash);
    }

    if (pose) {
        var feet = [pose.leftFoot, pose.rightFoot];
        for (var fi = 0; fi < feet.length; fi++) {
            var ft = feet[fi];
            if (!ft) continue;
            var hAbove = Math.max(0, ft.origin[1] - MODEL_DIMS.footHeight - gy);
            var shP = camera.project([ft.origin[0], gy, ft.origin[2] + 0.02]);
            var spread = 1.0 + hAbove * 3.8;
            var rx = Math.max(7, 0.056 * shP.s * spread);
            var ry = Math.max(3, rx * (0.28 + Math.abs(Math.sin(camera.pitch)) * 0.48));
            if (susp) {
                _fillEllipse(ctx, shP.x, shP.y, rx * 1.15, ry * 1.15, pal.shadowOuter);
            } else {
                _fillEllipse(ctx, shP.x, shP.y, rx * 1.25, ry * 1.22, pal.shadowOuter);
                _fillEllipse(ctx, shP.x, shP.y, rx * 0.80, ry * 0.78, pal.shadowCore);
            }
        }
    }

    if (susp) {
        var barY = 0.495;
        _strokeLine3D(ctx, camera, [-0.075, 0.305, 0], [-0.075, barY, 0], pal.gantryStrap, 2.0, [5, 3]);
        _strokeLine3D(ctx, camera, [ 0.075, 0.305, 0], [ 0.075, barY, 0], pal.gantryStrap, 2.0, [5, 3]);
        _strokeLine3D(ctx, camera, [-0.155, barY, 0],  [ 0.155, barY, 0], pal.gantryBar,   4.0, []);
        var clL = camera.project([-0.075, barY, 0]);
        var clR = camera.project([ 0.075, barY, 0]);
        ctx.fillStyle = pal.gantryClamp;
        ctx.beginPath(); ctx.arc(clL.x, clL.y, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(clR.x, clR.y, 3.2, 0, Math.PI * 2); ctx.fill();
    }
}

// 底层空间轨迹（先于机器人绘制，使经过胸口/身体后方的线条被实体自然遮挡）
function drawTrailsUnder(ctx, trails, pal, isModal) {
    if (!trails || !trails.length) return;
    var elapsedW = isModal ? 2.0 : 1.6;
    var elapsedAlpha = isModal ? 0.78 : 0.72;
    var futureW = isModal ? 1.3 : 1.1;
    var futureAlpha = isModal ? 0.36 : 0.32;

    for (var i = 0; i < trails.length; i++) {
        var tr = trails[i];
        if (tr.isOverlayTrail) continue;
        var col = tr.isClearanceOnly ? pal.trailClearance : pal.trail;
        if (tr.upcoming2d.length >= 2) {
            ctx.save();
            ctx.globalAlpha = futureAlpha;
            _strokePath2D(ctx, tr.upcoming2d, pal.trailFuture, futureW, [4, 4]);
            ctx.restore();
        }
        if (tr.elapsed2d.length >= 2) {
            ctx.save();
            ctx.globalAlpha = elapsedAlpha;
            _strokePath2D(ctx, tr.elapsed2d, col, elapsedW, []);
            ctx.restore();
        }
    }
}

function drawRobot(ctx, geometry, pose, scene, camera, pal, xray, disabledIds) {
    if (!geometry) return;
    var items = geometry.faces;
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.kind === "lens") {
            ctx.beginPath();
            ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2);
            ctx.fillStyle = pal.lensRing;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(it.x, it.y, it.r * 0.64, 0, Math.PI * 2);
            ctx.fillStyle = pal.lensCore;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(it.x - it.r * 0.22, it.y - it.r * 0.22, Math.max(0.7, it.r * 0.22), 0, Math.PI * 2);
            ctx.fillStyle = pal.lensGlint;
            ctx.fill();
        } else if (it.kind === "polyline") {
            _strokePath2D(ctx, it.pts, it.color, it.lineW, []);
        } else {
            _drawPoly2D(ctx, it.pts, it.fill, it.stroke, it.lineW);
        }
    }

    if (xray && pose && scene) {
        var pts = pose.pts;
        var rootO = pose.root || [0, 0, 0];
        var meta = scene.jointsMeta;
        for (var j = 0; j < meta.length; j++) {
            var jm = meta[j];
            var cur = pts[jm.id - 1];
            if (!cur) continue;
            var prev = jm.parent > 0 ? pts[jm.parent - 1] : rootO;
            if (!prev) continue;
            var role = jointRole(jm.id, scene.testedIds, scene.clearanceIds, disabledIds);
            var col = (role === "neutral") ? pal.xrayBone : roleColor(role, pal);
            _strokeLine3D(ctx, camera, prev, cur, col, role === "neutral" ? 2.0 : 3.0, []);
        }
        // 透视模式下，双脚与头部画末端线，双爪改画真实横向开合双指骨架
        var endIds = [6, 12, 22];
        for (var ei = 0; ei < endIds.length; ei++) {
            var eid = endIds[ei];
            var tip = pose.ends[String(eid)];
            var base = pts[eid - 1];
            if (!tip || !base) continue;
            var erole = jointRole(eid, scene.testedIds, scene.clearanceIds, disabledIds);
            _strokeLine3D(ctx, camera, base, tip, erole === "neutral" ? pal.xrayBone : roleColor(erole, pal), 2.2, []);
        }
        var hands = [
            { id: 19, hand: pose.rightHand },
            { id: 20, hand: pose.leftHand }
        ];
        for (var hi2 = 0; hi2 < hands.length; hi2++) {
            var hh = hands[hi2];
            if (!hh.hand) continue;
            var gg = resolveGripper(hh.hand, hh.hand.openingDeg);
            if (!gg) continue;
            var hRole = jointRole(hh.id, scene.testedIds, scene.clearanceIds, disabledIds);
            var hCol = hRole === "neutral" ? pal.xrayBone : roleColor(hRole, pal);
            _strokeLine3D(ctx, camera, gg.outerPivot, gg.outerTip, hCol, 2.2, []);
            _strokeLine3D(ctx, camera, gg.innerPivot, gg.innerTip, hCol, 1.8, []);
        }
    }
}

// 顶层实时运动提示（细端点、单一开口方向箭头、轻透旋转/开合弧）
function drawMotionOverlay(ctx, trails, arcs, pal, isModal) {
    var dotR = isModal ? 3.0 : 2.5;
    var chevronW = isModal ? 1.8 : 1.5;
    var elapsedW = isModal ? 2.0 : 1.6;
    var elapsedAlpha = isModal ? 0.78 : 0.72;
    var futureW = isModal ? 1.3 : 1.1;
    var futureAlpha = isModal ? 0.36 : 0.32;

    for (var i = 0; i < trails.length; i++) {
        var tr = trails[i];
        var col = tr.isClearanceOnly ? pal.trailClearance : pal.trail;

        // 平地整机质心轨迹（root）画在骨盆正面，避免被骨盆实体遮住
        if (tr.isOverlayTrail) {
            if (tr.upcoming2d.length >= 2) {
                ctx.save();
                ctx.globalAlpha = futureAlpha;
                _strokePath2D(ctx, tr.upcoming2d, pal.trailFuture, futureW, [4, 4]);
                ctx.restore();
            }
            if (tr.elapsed2d.length >= 2) {
                ctx.save();
                ctx.globalAlpha = elapsedAlpha;
                _strokePath2D(ctx, tr.elapsed2d, col, elapsedW, []);
                ctx.restore();
            }
        }

        ctx.save();
        ctx.globalAlpha = 0.88;
        ctx.beginPath();
        ctx.arc(tr.cur2d[0], tr.cur2d[1], dotR, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        if (tr.liveArrow) {
            _drawOpenChevron(ctx, tr.liveArrow, col, chevronW);
        }
        ctx.restore();
    }

    for (var j = 0; j < arcs.length; j++) {
        var arc = arcs[j];
        if (!arc.arc2d || arc.arc2d.length < 2) continue;
        var aCol = arc.isGripper ? pal.trail : ((arc.role === "neutral") ? pal.trail : roleColor(arc.role, pal));

        ctx.save();
        ctx.globalAlpha = 0.60;
        _strokePath2D(ctx, arc.arc2d, aCol, 1.4, []);
        if (arc.pointer2d) {
            ctx.globalAlpha = 0.88;
            ctx.beginPath();
            ctx.arc(arc.pointer2d[0], arc.pointer2d[1], isModal ? 2.8 : 2.4, 0, Math.PI * 2);
            ctx.fillStyle = aCol;
            ctx.fill();
        }
        if (arc.dirArrow) {
            ctx.globalAlpha = 0.88;
            _drawOpenChevron(ctx, arc.dirArrow, aCol, chevronW);
        }
        ctx.restore();
    }
}

function _trailExclusionBoxes(trails) {
    var boxes = [];
    if (!trails) return boxes;
    for (var i = 0; i < trails.length; i++) {
        var pts = trails[i].full2d || [];
        var step = Math.max(1, Math.floor(pts.length / 6));
        for (var s = 0; s < pts.length; s += step) {
            var end = Math.min(pts.length - 1, s + step);
            var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (var k = s; k <= end; k++) {
                if (pts[k].x < minX) minX = pts[k].x;
                if (pts[k].y < minY) minY = pts[k].y;
                if (pts[k].x > maxX) maxX = pts[k].x;
                if (pts[k].y > maxY) maxY = pts[k].y;
            }
            if (isFinite(minX)) {
                boxes.push({ x: minX - 4, y: minY - 4, w: (maxX - minX) + 8, h: (maxY - minY) + 8 });
            }
        }
        var la = trails[i].liveArrow;
        if (la && la.length >= 3) {
            var aMinX = Infinity, aMinY = Infinity, aMaxX = -Infinity, aMaxY = -Infinity;
            for (var ai = 0; ai < la.length; ai++) {
                if (la[ai][0] < aMinX) aMinX = la[ai][0];
                if (la[ai][1] < aMinY) aMinY = la[ai][1];
                if (la[ai][0] > aMaxX) aMaxX = la[ai][0];
                if (la[ai][1] > aMaxY) aMaxY = la[ai][1];
            }
            if (isFinite(aMinX)) {
                boxes.push({ x: aMinX - 3, y: aMinY - 3, w: (aMaxX - aMinX) + 6, h: (aMaxY - aMinY) + 6 });
            }
        }
    }
    return boxes;
}

function _arcExclusionBoxes(arcs) {
    var boxes = [];
    if (!arcs) return boxes;
    for (var i = 0; i < arcs.length; i++) {
        var arc = arcs[i];
        var pts = arc.arc2d || [];
        var step = Math.max(1, Math.floor(pts.length / 4));
        for (var s = 0; s < pts.length; s += step) {
            var end = Math.min(pts.length - 1, s + step);
            var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (var k = s; k <= end; k++) {
                if (pts[k][0] < minX) minX = pts[k][0];
                if (pts[k][1] < minY) minY = pts[k][1];
                if (pts[k][0] > maxX) maxX = pts[k][0];
                if (pts[k][1] > maxY) maxY = pts[k][1];
            }
            if (isFinite(minX)) {
                boxes.push({ x: minX - 4, y: minY - 4, w: (maxX - minX) + 8, h: (maxY - minY) + 8 });
            }
        }
        if (arc.pointer2d) {
            boxes.push({ x: arc.pointer2d[0] - 5, y: arc.pointer2d[1] - 5, w: 10, h: 10 });
        }
        if (arc.dirArrow) {
            var aMinX = Infinity, aMinY = Infinity, aMaxX = -Infinity, aMaxY = -Infinity;
            for (var ai = 0; ai < arc.dirArrow.length; ai++) {
                if (arc.dirArrow[ai][0] < aMinX) aMinX = arc.dirArrow[ai][0];
                if (arc.dirArrow[ai][1] < aMinY) aMinY = arc.dirArrow[ai][1];
                if (arc.dirArrow[ai][0] > aMaxX) aMaxX = arc.dirArrow[ai][0];
                if (arc.dirArrow[ai][1] > aMaxY) aMaxY = arc.dirArrow[ai][1];
            }
            if (isFinite(aMinX)) {
                boxes.push({ x: aMinX - 3, y: aMinY - 3, w: (aMaxX - aMinX) + 6, h: (aMaxY - aMinY) + 6 });
            }
        }
    }
    return boxes;
}

// 计算点到矩形的欧氏最小距离（用于保证 "+Z" 文字框距箭头尖端至少 6px）
function _pointToRectDist(px, py, rect) {
    var dx = Math.max(rect.x - px, 0, px - (rect.x + rect.w));
    var dy = Math.max(rect.y - py, 0, py - (rect.y + rect.h));
    return Math.hypot(dx, dy);
}

function _layoutForwardInfo(scene, camera) {
    var gy = scene.groundY;
    var z0 = camera.project([0, gy, 0.04]);
    var z1 = camera.project([0, gy, 0.34]);
    var dx = z1.x - z0.x, dy = z1.y - z0.y;
    var zLen = Math.hypot(dx, dy);
    var tw = 52, th = 14, pad = 6;

    if (zLen >= 18) {
        var ux = dx / zLen, uy = dy / zLen;
        var nx = -uy, ny = ux;
        var extAlong = Math.abs(ux) * (tw * 0.5) + Math.abs(uy) * (th * 0.5) + 8;
        var extNorm = Math.abs(nx) * (tw * 0.5) + Math.abs(ny) * (th * 0.5) + 8;

        var cands = [
            { cx: z1.x + ux * extAlong, cy: z1.y + uy * extAlong },
            { cx: z1.x - ux * 6 + nx * extNorm, cy: z1.y - uy * 6 + ny * extNorm },
            { cx: z1.x - ux * 6 - nx * extNorm, cy: z1.y - uy * 6 - ny * extNorm }
        ];
        for (var ci = 0; ci < cands.length; ci++) {
            var r = { x: cands[ci].cx - tw * 0.5, y: cands[ci].cy - th * 0.5, w: tw, h: th };
            if (r.x < pad || r.x + r.w > camera.w - pad || r.y < pad || r.y + r.h > camera.h - pad) continue;
            if (_pointToRectDist(z1.x, z1.y, r) < 5.5) continue;
            // 确保文字框不压住箭头线段中后段
            var hitSeg = false;
            for (var s = 0; s <= 4; s++) {
                var sx = z0.x + dx * (s / 4), sy = z0.y + dy * (s / 4);
                if (_pointToRectDist(sx, sy, r) < 3.5) { hitSeg = true; break; }
            }
            if (hitSeg) continue;
            return {
                mode: "arrow",
                z0: z0,
                z1: z1,
                flx: r.x,
                fly: r.y + th - 2,
                textRect: r
            };
        }
    }

    var bx = camera.w - 72, by = camera.h - 25;
    return {
        mode: "badge",
        bx: bx,
        by: by,
        bw: 64,
        bh: 19,
        textRect: { x: bx, y: by, w: 64, h: 19 }
    };
}

function computeAnnotations(scene, pose, camera, pal, disabledIds, arcs, trails, geometry, options) {
    if (!scene || !pose) {
        return { nodes: [], nonDisabledNodes: [], disabledNodes: [], labels: [], exclusions: [], silhouette: null, footDistCm: 0, forwardInfo: null, footInfo: null };
    }
    var opts = options || {};
    var wantLabels = opts.showLabels !== false;
    var isModal = (opts.isModal !== undefined) ? (opts.isModal === true) : (camera.h >= 340);

    var pts = pose.pts;
    var meta = scene.jointsMeta;
    var nodes = [];
    for (var i = 0; i < meta.length; i++) {
        var jm = meta[i];
        var p3 = pts[jm.id - 1];
        if (!p3) continue;
        var pr = camera.project(p3);
        var role = jointRole(jm.id, scene.testedIds, scene.clearanceIds, disabledIds);
        nodes.push({
            id: jm.id,
            x: pr.x,
            y: pr.y,
            z: pr.z,
            role: role,
            color: roleColor(role, pal)
        });
    }
    nodes.sort(function (a, b) {
        var la = ROLE_LAYER[a.role] || 0;
        var lb = ROLE_LAYER[b.role] || 0;
        if (la !== lb) return la - lb;
        return a.z - b.z;
    });
    var nonDisabledNodes = [];
    var disabledNodes = [];
    for (var ni = 0; ni < nodes.length; ni++) {
        if (nodes[ni].role === "disabled") disabledNodes.push(nodes[ni]);
        else nonDisabledNodes.push(nodes[ni]);
    }

    var forwardInfo = _layoutForwardInfo(scene, camera);

    var gy = scene.groundY;
    var lf = pose.ends["6"] || pts[5];
    var rf = pose.ends["12"] || pts[11];
    var footDistCm = (lf && rf) ? vDist(lf, rf) * 100.0 : 0;
    var footInfo = null;
    if (lf && rf) {
        var pL = camera.project([lf[0], gy + 0.002, lf[2]]);
        var pR = camera.project([rf[0], gy + 0.002, rf[2]]);
        var spanPx = Math.hypot(pR.x - pL.x, pR.y - pL.y);
        if (spanPx >= 58 && camera.h >= 190) {
            var mx = (pL.x + pR.x) * 0.5;
            var my = (pL.y + pR.y) * 0.5;
            footInfo = { mode: "line", pL: pL, pR: pR, mx: mx, my: my, tw: 54, box: { x: mx - 27, y: my - 9, w: 54, h: 18 } };
        } else {
            var fx = 8, fy = camera.h - 25;
            footInfo = { mode: "badge", fx: fx, fy: fy, fw: 104, fh: 19, box: { x: fx, y: fy, w: 104, h: 19 } };
        }
    }

    // 标签关闭时真正跳过轮廓扫描、轨迹/弧线排除区和标签布局，节省 CPU
    if (!wantLabels) {
        return {
            nodes: nodes,
            nonDisabledNodes: nonDisabledNodes,
            disabledNodes: disabledNodes,
            labels: [],
            exclusions: [],
            silhouette: null,
            footDistCm: footDistCm,
            forwardInfo: forwardInfo,
            footInfo: footInfo
        };
    }

    var exclusions = _arcExclusionBoxes(arcs).concat(_trailExclusionBoxes(trails));
    if (Math.abs(camera.zoom - 1.0) > 0.02) {
        var zTxt = Math.round(camera.zoom * 100) + "%";
        var zW = Math.max(44, zTxt.length * 7.2 + 16);
        exclusions.push({ x: camera.w - zW - 10, y: 5, w: zW + 6, h: 24 });
    }
    if (forwardInfo && forwardInfo.textRect) exclusions.push(forwardInfo.textRect);
    if (footInfo && footInfo.box) exclusions.push(footInfo.box);

    var geomForSil = geometry || buildRobotGeometry(pose, camera, pal, false, "fast");
    var silhouette = buildSilhouetteBands(geomForSil, camera.w, camera.h);
    var labels = layoutJointLabels(nodes, { w: camera.w, h: camera.h }, exclusions, silhouette, isModal);

    return {
        nodes: nodes,
        nonDisabledNodes: nonDisabledNodes,
        disabledNodes: disabledNodes,
        labels: labels,
        exclusions: exclusions,
        silhouette: silhouette,
        footDistCm: footDistCm,
        forwardInfo: forwardInfo,
        footInfo: footInfo
    };
}

function drawJointsAndAnnotations(ctx, scene, pose, camera, pal, xray, disabledIds, arcs, trails, geometry, options) {
    if (!scene || !pose) return { nodes: [], labels: [], footDistCm: 0 };
    var opts = options || {};
    var ann = computeAnnotations(scene, pose, camera, pal, disabledIds, arcs, trails, geometry, opts);

    // 轻量化关节小圆点（普通模式：测试轴 2.8px 绿点，避碰轴 3.0px 蓝空心圈；中性轴仅透视模式显示）
    var nonDis = ann.nonDisabledNodes;
    for (var k = 0; k < nonDis.length; k++) {
        var nd = nonDis[k];
        if (nd.role === "neutral") {
            if (!xray) continue;
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, 2.4, 0, Math.PI * 2);
            ctx.fillStyle = nd.color;
            ctx.fill();
            ctx.strokeStyle = pal.ringOuter;
            ctx.lineWidth = 0.8;
            ctx.stroke();
        } else if (nd.role === "tested") {
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, 2.8, 0, Math.PI * 2);
            ctx.fillStyle = nd.color;
            ctx.fill();
            ctx.strokeStyle = pal.ringOuter;
            ctx.lineWidth = 0.9;
            ctx.stroke();
        } else if (nd.role === "clearance") {
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, 3.0, 0, Math.PI * 2);
            ctx.strokeStyle = pal.ringOuter;
            ctx.lineWidth = 2.0;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, 3.0, 0, Math.PI * 2);
            ctx.strokeStyle = nd.color;
            ctx.lineWidth = 1.2;
            ctx.stroke();
        }
    }

    // 方向标记 (+Z)
    var fwd = ann.forwardInfo;
    if (fwd) {
        if (fwd.mode === "arrow") {
            _strokePath2D(ctx, [[fwd.z0.x, fwd.z0.y], [fwd.z1.x, fwd.z1.y]], pal.forward, 1.8, []);
            var zHead = _projectArrowHead(fwd.z0.x, fwd.z0.y, fwd.z1.x, fwd.z1.y, 7.0);
            if (zHead) _drawPoly2D(ctx, zHead, pal.forward, null, 0);
            ctx.font = "600 11px sans-serif";
            ctx.fillStyle = pal.forward;
            ctx.fillText("前方 +Z", fwd.flx, fwd.fly);
        } else {
            _roundedRectPath(ctx, fwd.bx, fwd.by, fwd.bw || 64, fwd.bh || 19, 5);
            ctx.fillStyle = pal.badgeBg; ctx.fill();
            ctx.strokeStyle = pal.badgeBorder; ctx.lineWidth = 1; ctx.stroke();
            ctx.fillStyle = pal.forward;
            ctx.font = "600 11px sans-serif";
            ctx.fillText("前方 +Z", fwd.bx + 9, fwd.by + 13.5);
        }
    }

    // 双脚距
    var fi = ann.footInfo;
    if (fi) {
        var footText = ann.footDistCm.toFixed(1) + " cm";
        if (fi.mode === "line") {
            _strokePath2D(ctx, [[fi.pL.x, fi.pL.y], [fi.pR.x, fi.pR.y]], pal.dimLine, 1.2, [3, 3]);
            ctx.fillStyle = pal.dimLine;
            ctx.fillRect(fi.pL.x - 1, fi.pL.y - 3.5, 2, 7);
            ctx.fillRect(fi.pR.x - 1, fi.pR.y - 3.5, 2, 7);
            _roundedRectPath(ctx, fi.mx - fi.tw * 0.5, fi.my - 9, fi.tw, 18, 4);
            ctx.fillStyle = pal.badgeBg; ctx.fill();
            ctx.strokeStyle = pal.badgeBorder; ctx.lineWidth = 0.8; ctx.stroke();
            ctx.fillStyle = pal.text;
            ctx.font = "600 11px Consolas, monospace";
            ctx.fillText(footText, fi.mx - fi.tw * 0.5 + 6, fi.my + 3.5);
        } else {
            _roundedRectPath(ctx, fi.fx, fi.fy, fi.fw, fi.fh || 19, 5);
            ctx.fillStyle = pal.badgeBg; ctx.fill();
            ctx.strokeStyle = pal.badgeBorder; ctx.lineWidth = 0.9; ctx.stroke();
            ctx.fillStyle = pal.textMuted;
            ctx.font = "600 11px sans-serif";
            ctx.fillText("双脚距 " + footText, fi.fx + 7, fi.fy + 13.5);
        }
    }

    // 外侧极轻磨砂标签（按需开启；细引线 0.8px alpha=0.35 + 中性细边 0.7px + 无多余彩点）
    var labels = ann.labels;
    for (var li = 0; li < labels.length; li++) {
        var lb = labels[li];
        var lcol = roleColor(lb.role, pal);
        if (lb.leader) {
            var tx = Math.max(lb.x, Math.min(lb.x + lb.w, lb.anchorX));
            var ty = Math.max(lb.y, Math.min(lb.y + lb.h, lb.anchorY));
            ctx.save();
            ctx.globalAlpha = pal.leaderAlpha || 0.35;
            _strokePath2D(ctx, [[lb.anchorX, lb.anchorY], [tx, ty]], lcol, 0.8, []);
            ctx.restore();
        }
        _roundedRectPath(ctx, lb.x, lb.y, lb.w, lb.h, 4);
        ctx.fillStyle = pal.labelBg;
        ctx.fill();
        ctx.strokeStyle = lb.role === "disabled" ? pal.disabled : pal.labelBorder;
        ctx.lineWidth = 0.7;
        ctx.stroke();

        ctx.fillStyle = lb.role === "disabled" ? pal.disabled : pal.labelText;
        ctx.font = "500 " + lb.fontPx + "px Consolas, monospace";
        ctx.fillText(lb.text, lb.x + 5, lb.y + lb.h - (lb.h - lb.fontPx) * 0.5 - 1);
    }

    // 最终顶层：已隔离损坏轴红色叉号常驻最顶层，永不被节点、引线或标签覆盖
    var disNodes = ann.disabledNodes;
    for (var dk = 0; dk < disNodes.length; dk++) {
        var dn = disNodes[dk];
        ctx.beginPath();
        ctx.arc(dn.x, dn.y, 7.2, 0, Math.PI * 2);
        ctx.fillStyle = pal.ringOuter;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(dn.x, dn.y, 5.9, 0, Math.PI * 2);
        ctx.fillStyle = dn.color;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(dn.x - 2.9, dn.y - 2.9);
        ctx.lineTo(dn.x + 2.9, dn.y + 2.9);
        ctx.moveTo(dn.x + 2.9, dn.y - 2.9);
        ctx.lineTo(dn.x - 2.9, dn.y + 2.9);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.8;
        ctx.lineCap = "round";
        ctx.stroke();
    }

    return { nodes: ann.nodes, disabledNodes: ann.disabledNodes, labels: labels, footDistCm: ann.footDistCm, forwardInfo: ann.forwardInfo };
}

// ============================================================================
// 主渲染入口（返回统计信息，支持离屏校验与性能测量）
// ============================================================================
function render(ctx, scene, frame, options) {
    var opts = options || {};
    var w = Math.max(1, Number(opts.width) || 1);
    var h = Math.max(1, Number(opts.height) || 1);
    var pal = getThemePalette(opts.themeMode || "dark");
    var xray = opts.xray === true;
    var showTrails = opts.showTrails !== false;
    var showLabels = opts.showLabels === true;
    var isPlaying = opts.playing !== false;
    var isModal = (opts.isModal !== undefined) ? (opts.isModal === true) : (h >= 340);
    var disabledIds = opts.disabledJoints || [];
    var quality = opts.dragging ? "fast" : "high";

    var t0 = Date.now();
    ctx.clearRect(0, 0, w, h);

    if (!scene || !frame) {
        var emptyCam = buildCamera(null, w, h, 0.52, 0.22, 1.0);
        drawStage(ctx, null, null, emptyCam, pal);
        return { empty: true, faceCount: 0, trailCount: 0, arcCount: 0, labelCount: 0, disabledNodeCount: 0, drawMs: Date.now() - t0 };
    }

    var yaw = (opts.yaw !== undefined && isFinite(opts.yaw)) ? Number(opts.yaw) : VIEW_PRESETS.iso.yaw;
    var pitch = (opts.pitch !== undefined && isFinite(opts.pitch)) ? Number(opts.pitch) : VIEW_PRESETS.iso.pitch;
    var zoom = (opts.zoom !== undefined && isFinite(opts.zoom)) ? Number(opts.zoom) : 1.0;
    var camera = opts.camera || buildCamera(scene, w, h, yaw, pitch, zoom);
    var pose = resolvePose(scene, frame);
    var tPose = Date.now();

    var geometry = buildRobotGeometry(pose, camera, pal, xray, quality);
    var motionOpts = { playing: isPlaying, isModal: isModal };
    var trails = showTrails ? buildTrails(scene, frame, pose, camera, disabledIds, motionOpts) : [];
    var arcs = showTrails ? buildRotationArcs(scene, frame, pose, camera, disabledIds, motionOpts) : [];
    var tGeom = Date.now();

    // 渲染顺序：展台 -> 底层轨迹 -> 机器人实体 -> 顶层实时端点/细弧 -> 节点/文字/隔离顶层
    drawStage(ctx, scene, pose, camera, pal);
    if (showTrails) drawTrailsUnder(ctx, trails, pal, isModal);
    drawRobot(ctx, geometry, pose, scene, camera, pal, xray, disabledIds);
    if (showTrails) drawMotionOverlay(ctx, trails, arcs, pal, isModal);
    var ann = drawJointsAndAnnotations(ctx, scene, pose, camera, pal, xray, disabledIds, arcs, trails, geometry, {
        showLabels: showLabels,
        isModal: isModal
    });
    var tEnd = Date.now();

    return {
        empty: false,
        width: w,
        height: h,
        themeMode: pal.dark ? "dark" : "light",
        showTrails: showTrails,
        showLabels: showLabels,
        faceCount: geometry.faces.length,
        overlayCount: 0,
        trailCount: trails.length,
        arcCount: arcs.length,
        labelCount: ann.labels.length,
        disabledNodeCount: ann.disabledNodes ? ann.disabledNodes.length : 0,
        footDistCm: ann.footDistCm,
        poseMs: tPose - t0,
        geomMs: tGeom - tPose,
        paintMs: tEnd - tGeom,
        totalMs: tEnd - t0
    };
}
