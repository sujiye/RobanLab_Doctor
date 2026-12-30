import QtQuick
import QtQuick.Layouts
import "../pages/motionOverviewData.js" as OverviewData
import QtQuick.Controls

// 内置 3D 运动预演：使用 /api/motion/case 或 prepare 返回的 schematicFrames 做原生 Canvas 绘制
// （不依赖 QtWebEngine / 外部浏览器）。支持拖动旋转、播放/暂停、倍速、时间轴拖动与视角切换。
Rectangle {
    id: root
    property var preview: null
    property var disabledJoints: []
    property real stageHeight: 390

    readonly property var frames: (preview && preview.frames) ? preview.frames : []
    readonly property var jointsMeta: (preview && preview.joints) ? preview.joints : []
    readonly property real durationSec: (preview && preview.durationSec) ? Math.max(0.1, Number(preview.durationSec)) : 0.1
    readonly property var testedIds: (preview && preview.testedJointIds) ? preview.testedJointIds : []
    readonly property var clearanceIds: (preview && preview.clearanceJointIds) ? preview.clearanceJointIds : []
    readonly property bool requiresSuspension: !!(preview && preview.requiresSuspension === true)
    readonly property real maxSpeed: (preview && preview.maxSpeedDegPerSec !== undefined && preview.maxSpeedDegPerSec !== null) ? Number(preview.maxSpeedDegPerSec) : 0
    readonly property var angleIds: {
        if (!preview) return [];
        var ids = preview.jointIds || [];
        if (!ids.length) ids = (preview.testedJointIds || []).concat(preview.clearanceJointIds || []);
        return ids;
    }

    property real simTime: 0
    property bool playing: true
    property real speed: 1.0
    property real camYaw: 0.55
    property real camPitch: 0.24
    property string viewName: "iso"
    property real lastX: 0
    property real lastY: 0
    property bool dragging: false
    property string phaseText: ""
    // 投影三角函数缓存：拖动旋转时每帧避免对数百个点重复计算 sin/cos，降低卡顿。
    property real _projYaw: 1e9
    property real _projPitch: 1e9
    property real _projW: -1
    property real _projH: -1
    property real _projCy: 1
    property real _projSy: 0
    property real _projCp: 1
    property real _projSp: 0

    Layout.fillWidth: true
    implicitHeight: mainCol.implicitHeight + 20
    radius: 10
    color: pal.panel
    border.width: 1
    border.color: pal.line

    onPreviewChanged: {
        if (root.preview) {
            var d = root.durationSec;
            root.simTime = d * 0.22;
            root.playing = true;
            root.setView("iso");
        } else {
            root.simTime = 0;
        }
        canvas.requestPaint();
    }

    function setView(name) {
        root.viewName = name;
        if (name === "front") { root.camYaw = 0; root.camPitch = 0.08; }
        else if (name === "side") { root.camYaw = Math.PI / 2; root.camPitch = 0.08; }
        else if (name === "top") { root.camYaw = 0; root.camPitch = 1.18; }
        else { root.camYaw = 0.55; root.camPitch = 0.24; }
        canvas.requestPaint();
    }
    function cycleSpeed() {
        var speeds = [0.5, 1.0, 1.5, 2.5];
        var i = speeds.indexOf(root.speed);
        root.speed = speeds[(i + 1) % speeds.length];
    }
    function scrub(x) {
        var w = Math.max(1, track.width);
        root.simTime = Math.max(0, Math.min(1, x / w)) * root.durationSec;
        canvas.requestPaint();
    }
    function hasJoint(list, id) {
        for (var i = 0; i < (list ? list.length : 0); i++) if (Number(list[i]) === Number(id)) return true;
        return false;
    }
    function jointColor(id) {
        if (root.hasJoint(root.disabledJoints, id)) return "#f87171";
        if (root.hasJoint(root.testedIds, id)) return "#34d399";
        if (root.hasJoint(root.clearanceIds, id)) return "#38bdf8";
        return "#94a3b8";
    }
    function project(pt, w, h, yaw, pitch) {
        var cy = root._projCy, sy = root._projSy, cp = root._projCp, sp = root._projSp;
        if (root._projYaw !== yaw || root._projPitch !== pitch || root._projW !== w || root._projH !== h) {
            cy = Math.cos(yaw);
            sy = Math.sin(yaw);
            cp = Math.cos(pitch);
            sp = Math.sin(pitch);
            root._projYaw = yaw;
            root._projPitch = pitch;
            root._projW = w;
            root._projH = h;
            root._projCy = cy;
            root._projSy = sy;
            root._projCp = cp;
            root._projSp = sp;
        }
        var x = pt[0], y = pt[1] + 0.04, z = pt[2];
        var x1 = x * cy - z * sy;
        var z1 = x * sy + z * cy;
        var y2 = y * cp - z1 * sp;
        var z2 = y * sp + z1 * cp;
        var dist = 1.48;
        var scale = (Math.min(w, h) * 1.16) / (dist - z2);
        return { x: w / 2 + x1 * scale, y: h / 2 - y2 * scale, z: z2, s: scale };
    }
    function frameAt(t) {
        var fs = root.frames;
        if (!fs || fs.length === 0) return null;
        if (fs.length === 1) return { j: fs[0].j, e: fs[0].e || ({}), a: fs[0].a || ({}) };
        var i = 0;
        while (i < fs.length - 2 && fs[i + 1].t < t) i++;
        var a = fs[i];
        var b = fs[i + 1] || a;
        var span = b.t - a.t;
        var u = span > 0.00001 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0;
        var ja = a.j || [];
        var jb = b.j || [];
        var pts = [];
        for (var k = 0; k < ja.length; k++) {
            var pa = ja[k] || [0, 0, 0];
            var pb = (jb[k] || pa);
            pts.push([
                pa[0] + (pb[0] - pa[0]) * u,
                pa[1] + (pb[1] - pa[1]) * u,
                pa[2] + (pb[2] - pa[2]) * u
            ]);
        }
        var ea = a.e || ({});
        var eb = b.e || ({});
        var ends = {};
        var keys = {};
        for (var ka in ea) keys[ka] = true;
        for (var kb in eb) keys[kb] = true;
        for (var key in keys) {
            var xa = ea[key] || eb[key];
            var xb = eb[key] || ea[key];
            if (!xa || !xb) continue;
            ends[key] = [
                xa[0] + (xb[0] - xa[0]) * u,
                xa[1] + (xb[1] - xa[1]) * u,
                xa[2] + (xb[2] - xa[2]) * u
            ];
        }
        var aa = a.a || ({});
        var ab = b.a || ({});
        var angs = {};
        var akeys = {};
        for (var a1 in aa) akeys[a1] = true;
        for (var a2 in ab) akeys[a2] = true;
        for (var ak in akeys) {
            var va = Number(aa[ak]);
            var vb = Number(ab[ak]);
            if (isFinite(va) && isFinite(vb)) angs[ak] = va + (vb - va) * u;
            else if (isFinite(va)) angs[ak] = va;
            else if (isFinite(vb)) angs[ak] = vb;
        }
        return { j: pts, e: ends, a: angs };
    }
    function activeTrailEnds() {
        var ids = (root.preview && root.preview.jointIds) ? root.preview.jointIds : [];
        var active = {};
        for (var i = 0; i < ids.length; i++) {
            var id = Number(ids[i]);
            if (id >= 1 && id <= 6) active["6"] = true;
            if (id >= 7 && id <= 12) active["12"] = true;
            if (id === 13 || id === 14 || id === 15 || id === 19) active["19"] = true;
            if (id === 16 || id === 17 || id === 18 || id === 20) active["20"] = true;
            if (id >= 21) active["22"] = true;
        }
        return active;
    }
    function phaseAt(t) {
        var ps = (root.preview && root.preview.phases) ? root.preview.phases : [];
        for (var i = 0; i < ps.length; i++) {
            var p = ps[i] || ({});
            var s = Number(p.startSec || 0);
            var e = Number(p.holdEndSec || p.reachSec || s);
            if (t >= s && t <= e) return p.label || p.phase || "";
        }
        if (ps.length) {
            var last = ps[ps.length - 1] || ({});
            return last.label || last.phase || "";
        }
        return "";
    }

    function draw3D(ctx, w, h) {
        ctx.clearRect(0, 0, w, h);
        if (!root.preview || root.frames.length === 0) {
            ctx.fillStyle = "rgba(226,232,240,0.55)";
            ctx.font = "13px sans-serif";
            ctx.fillText("选择用例后在此显示 3D 预演（也可从下方生成预演计划查看自定义参数轨迹）", 18, h / 2);
            return;
        }
        var fr = root.frameAt(root.simTime);
        if (!fr) return;
        var pts = fr.j;
        var ends = fr.e || ({});
        var meta = root.jointsMeta;
        var suspension = root.requiresSuspension;
        var yaw = root.camYaw, pitch = root.camPitch;

        // floor grid
        var gy = suspension ? -0.49 : -0.42;
        ctx.strokeStyle = suspension ? "rgba(245,158,11,0.24)" : "rgba(148,163,184,0.22)";
        ctx.lineWidth = 1;
        for (var gi = -2; gi <= 2; gi++) {
            var a1 = root.project([-0.45, gy, gi * 0.16], w, h, yaw, pitch);
            var b1 = root.project([0.45, gy, gi * 0.16], w, h, yaw, pitch);
            ctx.beginPath(); ctx.moveTo(a1.x, a1.y); ctx.lineTo(b1.x, b1.y); ctx.stroke();
            var a2 = root.project([gi * 0.18, gy, -0.32], w, h, yaw, pitch);
            var b2 = root.project([gi * 0.18, gy, 0.32], w, h, yaw, pitch);
            ctx.beginPath(); ctx.moveTo(a2.x, a2.y); ctx.lineTo(b2.x, b2.y); ctx.stroke();
        }

        function poly(points, fill, stroke, lineW) {
            if (!points.length) return;
            ctx.beginPath();
            for (var i = 0; i < points.length; i++) {
                var p = root.project(points[i], w, h, yaw, pitch);
                if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
            }
            ctx.closePath();
            if (fill) { ctx.fillStyle = fill; ctx.fill(); }
            if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineW || 1.4; ctx.stroke(); }
        }
        function line(aPoint, bPoint, color, width, dash) {
            var pa = root.project(aPoint, w, h, yaw, pitch);
            var pb = root.project(bPoint, w, h, yaw, pitch);
            ctx.beginPath();
            ctx.setLineDash(dash || []);
            ctx.moveTo(pa.x, pa.y);
            ctx.lineTo(pb.x, pb.y);
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // 前方 (+Z) 方向提示与悬空吊挂示意
        line([0, gy, 0], [0, gy, 0.34], "rgba(56,189,248,0.55)", 2);
        var fwdLabel = root.project([0, gy, 0.38], w, h, yaw, pitch);
        ctx.fillStyle = "#38bdf8";
        ctx.font = "bold 12px sans-serif";
        ctx.fillText("前方 (+Z)", fwdLabel.x - 24, fwdLabel.y + 4);
        if (suspension) {
            line([-0.08, 0.32, 0], [-0.08, 0.52, 0], "#f59e0b", 2.5, [6, 4]);
            line([0.08, 0.32, 0], [0.08, 0.52, 0], "#f59e0b", 2.5, [6, 4]);
            line([-0.14, 0.52, 0], [0.14, 0.52, 0], "#f59e0b", 4);
        }

        // 3D 运动轨迹弧线（手/脚/头末端在整段轨迹中的路径）
        var activeEnds = root.activeTrailEnds();
        var allFrames = root.frames;
        if (allFrames.length > 1) {
            var trailStride = allFrames.length > 200 ? 2 : 1;
            for (var trailId in activeEnds) {
                ctx.beginPath();
                var started = false;
                for (var fi = 0; fi < allFrames.length; fi++) {
                    if (trailStride > 1 && fi !== allFrames.length - 1 && (fi % trailStride) !== 0) continue;
                    var ep = (allFrames[fi].e || {})[trailId];
                    if (!ep) continue;
                    var tp = root.project(ep, w, h, yaw, pitch);
                    if (!started) { ctx.moveTo(tp.x, tp.y); started = true; }
                    else ctx.lineTo(tp.x, tp.y);
                }
                if (started) {
                    ctx.strokeStyle = "rgba(245,158,11,0.72)";
                    ctx.lineWidth = 2.4;
                    ctx.stroke();
                }
            }
        }

        // torso wireframe
        var frontTorso = [[-0.12, 0.0, 0.055], [0.12, 0.0, 0.055], [0.13, 0.30, 0.055], [-0.13, 0.30, 0.055]];
        var backTorso = [[-0.12, 0.0, -0.055], [0.12, 0.0, -0.055], [0.13, 0.30, -0.055], [-0.13, 0.30, -0.055]];
        poly(backTorso, "rgba(71,85,105,0.22)", "rgba(148,163,184,0.42)", 1.2);
        for (var ti = 0; ti < 4; ti++) line(frontTorso[ti], backTorso[ti], "rgba(148,163,184,0.42)", 1.1);
        poly(frontTorso, "rgba(59,130,246,0.20)", "rgba(96,165,250,0.80)", 1.6);

        // skeleton bones
        for (var j = 0; j < meta.length; j++) {
            var jm = meta[j] || ({});
            var id = Number(jm.id || (j + 1));
            var parent = Number(jm.parent || 0);
            var cur = pts[id - 1];
            if (!cur) continue;
            var prev = parent > 0 ? pts[parent - 1] : [0, 0, 0];
            if (!prev) continue;
            var col = root.jointColor(id);
            var hi = root.hasJoint(root.testedIds, id) || root.hasJoint(root.clearanceIds, id) || root.hasJoint(root.disabledJoints, id);
            line(prev, cur, col, hi ? 4.4 : 2.6);
        }
        // end effectors (feet / hands / head top)
        var endIds = [6, 12, 19, 20, 22];
        for (var ei = 0; ei < endIds.length; ei++) {
            var eid = endIds[ei];
            var tip = ends[String(eid)];
            var base = pts[eid - 1];
            if (!tip || !base) continue;
            line(base, tip, root.jointColor(eid), 3.6);
        }
        // 足板、手爪与头部目镜轮廓示意
        var feet = [6, 12];
        for (var fi2 = 0; fi2 < feet.length; fi2++) {
            var fid = feet[fi2];
            var ftip = ends[String(fid)];
            if (!ftip) continue;
            var fc = root.jointColor(fid);
            poly([[ftip[0] - 0.04, ftip[1] - 0.012, ftip[2] - 0.055], [ftip[0] + 0.04, ftip[1] - 0.012, ftip[2] - 0.055],
                  [ftip[0] + 0.04, ftip[1] - 0.012, ftip[2] + 0.055], [ftip[0] - 0.04, ftip[1] - 0.012, ftip[2] + 0.055]],
                 "rgba(148,163,184,0.26)", fc, 1.8);
        }
        var claws = [19, 20];
        for (var ci = 0; ci < claws.length; ci++) {
            var cid = claws[ci];
            var ctip = ends[String(cid)];
            var cbase = pts[cid - 1];
            if (!ctip || !cbase) continue;
            var cc = root.jointColor(cid);
            var dx = ctip[0] - cbase[0], dy = ctip[1] - cbase[1], dz = ctip[2] - cbase[2];
            line(ctip, [ctip[0] + dx * 0.25 - 0.018, ctip[1] + dy * 0.25, ctip[2] + dz * 0.25 + 0.018], cc, 2.2);
            line(ctip, [ctip[0] + dx * 0.25 + 0.018, ctip[1] + dy * 0.25, ctip[2] + dz * 0.25 - 0.018], cc, 2.2);
        }
        var htip = ends["22"];
        if (htip) {
            line([htip[0] - 0.038, htip[1] - 0.004, htip[2]], [htip[0] + 0.038, htip[1] - 0.004, htip[2]], "#38bdf8", 3.2);
        }

        // joint nodes sorted back-to-front
        var nodes = [];
        for (var ni = 0; ni < meta.length; ni++) {
            var nm = meta[ni] || ({});
            var nid = Number(nm.id || (ni + 1));
            var np = pts[nid - 1];
            if (!np) continue;
            var pr = root.project(np, w, h, yaw, pitch);
            nodes.push({ id: nid, x: pr.x, y: pr.y, z: pr.z, col: root.jointColor(nid) });
        }
        nodes.sort(function(a, b) { return a.z - b.z; });
        for (var k = 0; k < nodes.length; k++) {
            var nd = nodes[k];
            var hnd = root.hasJoint(root.testedIds, nd.id) || root.hasJoint(root.clearanceIds, nd.id) || root.hasJoint(root.disabledJoints, nd.id);
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, hnd ? 5.6 : 3.4, 0, Math.PI * 2);
            ctx.fillStyle = nd.col;
            ctx.fill();
            ctx.strokeStyle = "#0f172a";
            ctx.lineWidth = 1.4;
            ctx.stroke();
            if (hnd) {
                ctx.fillStyle = "#f8fafc";
                ctx.font = "bold 12px sans-serif";
                var dy = (nd.id === 14 || nd.id === 17) ? -9 : ((nd.id === 13 || nd.id === 16) ? 12 : 4);
                ctx.fillText("J" + nd.id, nd.x + 8, nd.y + dy);
            }
        }

        // HUD text
        var lf = ends["6"] || pts[5], rf = ends["12"] || pts[11];
        var footDist = (lf && rf) ? Math.hypot(lf[0] - rf[0], lf[1] - rf[1], lf[2] - rf[2]) * 100 : 0;
        var phase = root.phaseAt(root.simTime);
        root.phaseText = phase;
        ctx.fillStyle = "#f1f5f9";
        ctx.font = "bold 15px sans-serif";
        ctx.fillText(String(root.preview.caseId || ""), 16, 24);
        ctx.font = "12px sans-serif";
        ctx.fillStyle = "rgba(226,232,240,0.78)";
        ctx.fillText("阶段：" + (phase || "—") + "    " + root.simTime.toFixed(1) + "s / " + root.durationSec.toFixed(1) + "s", 16, 44);
        ctx.fillText("双脚距：" + footDist.toFixed(1) + " cm · " + (suspension ? "悬空吊挂" : "平地站立"), 16, 62);
    }

    Timer {
        interval: 33
        repeat: true
        running: root.playing && root.preview !== null && root.frames.length > 1
        onTriggered: {
            var d = root.durationSec;
            root.simTime = root.simTime + (interval / 1000.0) * root.speed;
            if (root.simTime > d) root.simTime = root.simTime % d;
            canvas.requestPaint();
        }
    }

    ColumnLayout {
        id: mainCol
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 10
        spacing: 7

        RowLayout {
            Layout.fillWidth: true
            spacing: 6
            Icon { name: "activity"; color: pal.muted; size: 12 }
            Text {
                text: "内置 3D 运动预演"
                color: pal.text
                font.pixelSize: 14
                font.weight: Font.DemiBold
            }
            Item { Layout.fillWidth: true }
            Text {
                visible: root.preview !== null && (root.phaseText || "").length > 0
                text: root.phaseText
                color: pal.muted
                font.pixelSize: 12
                elide: Text.ElideRight
                Layout.maximumWidth: 130
            }
        }
        Flow {
            Layout.fillWidth: true
            spacing: 5
            visible: root.preview !== null
            Pill {
                text: root.preview ? (root.preview.caseId || "") : ""
                tone: "accent"
            }
            Pill {
                visible: root.preview !== null && root.preview.prepared === true
                text: "自定义参数"
                tone: "violet"
            }
            Pill {
                text: root.preview ? ((root.requiresSuspension ? "悬空吊挂" : "平地站立")
                    + (root.maxSpeed > 0 ? " · 最高 " + root.maxSpeed + "°/秒" : "")) : ""
                tone: root.requiresSuspension ? "warn" : "ok"
            }
        }

        Rectangle {
            id: stage
            Layout.fillWidth: true
            Layout.preferredHeight: root.stageHeight
            Layout.minimumHeight: Math.min(190, root.stageHeight)
            radius: 8
            color: pal.terminalBg
            border.width: 1
            border.color: pal.line
            clip: true

            Canvas {
                id: canvas
                anchors.fill: parent
                antialiasing: true
                renderStrategy: Canvas.Immediate
                onPaint: root.draw3D(getContext("2d"), width, height)
                onWidthChanged: requestPaint()
                onHeightChanged: requestPaint()
            }
            Text {
                visible: root.preview === null
                anchors.centerIn: parent
                text: "选择用例后在此显示 3D 运动预演"
                color: pal.terminalText
                opacity: 0.7
                font.pixelSize: 13
            }
            MouseArea {
                anchors.fill: parent
                preventStealing: true
                cursorShape: root.preview !== null ? (root.dragging ? Qt.ClosedHandCursor : Qt.OpenHandCursor) : Qt.ArrowCursor
                onPressed: function(mouse) {
                    root.dragging = true;
                    root.lastX = mouse.x;
                    root.lastY = mouse.y;
                    mouse.accepted = true;
                }
                onPositionChanged: function(mouse) {
                    if (!root.dragging) return;
                    var dx = mouse.x - root.lastX;
                    var dy = mouse.y - root.lastY;
                    // 反转 X 轴拖动方向：向右拖动时模型向左旋转，符合“拖动画面”的直觉。
                    root.camYaw -= dx * 0.01;
                    root.camPitch = Math.max(-1.2, Math.min(1.25, root.camPitch + dy * 0.01));
                    root.lastX = mouse.x;
                    root.lastY = mouse.y;
                    root.viewName = "free";
                    canvas.requestPaint();
                }
                onReleased: root.dragging = false
                onCanceled: root.dragging = false
            }
        }

        Flow {
            Layout.fillWidth: true
            spacing: 6
            Btn {
                text: root.playing ? "暂停" : "播放"
                iconName: root.playing ? "stop.fill" : "play"
                small: true
                kind: "primary"
                enabled: root.preview !== null && root.frames.length > 1
                onClicked: {
                    if (root.simTime >= root.durationSec - 0.01) root.simTime = 0;
                    root.playing = !root.playing;
                    canvas.requestPaint();
                }
            }
            Btn {
                text: root.speed + "x"
                small: true
                kind: "secondary"
                enabled: root.preview !== null
                onClicked: root.cycleSpeed()
            }
            Btn {
                text: "等轴测"
                small: true
                kind: root.viewName === "iso" ? "primary" : "ghost"
                enabled: root.preview !== null
                onClicked: root.setView("iso")
            }
            Btn {
                text: "正面"
                small: true
                kind: root.viewName === "front" ? "primary" : "ghost"
                enabled: root.preview !== null
                onClicked: root.setView("front")
            }
            Btn {
                text: "侧面"
                small: true
                kind: root.viewName === "side" ? "primary" : "ghost"
                enabled: root.preview !== null
                onClicked: root.setView("side")
            }
            Btn {
                text: "俯视"
                small: true
                kind: root.viewName === "top" ? "primary" : "ghost"
                enabled: root.preview !== null
                onClicked: root.setView("top")
            }
            Text {
                visible: root.preview !== null
                height: 26
                verticalAlignment: Text.AlignVCenter
                text: root.simTime.toFixed(1) + " / " + root.durationSec.toFixed(1) + " s"
                color: pal.faint
                font.pixelSize: 12
                font.family: "Consolas"
            }
        }

        Rectangle {
            id: track
            Layout.fillWidth: true
            height: 10
            radius: 5
            color: pal.line
            Rectangle {
                width: track.width * Math.max(0, Math.min(1, root.simTime / root.durationSec))
                height: parent.height
                radius: 5
                color: pal.accent
            }
            MouseArea {
                anchors.fill: parent
                enabled: root.preview !== null
                cursorShape: Qt.PointingHandCursor
                onPressed: function(mouse) {
                    root.playing = false;
                    root.scrub(mouse.x);
                }
                onPositionChanged: function(mouse) {
                    if (pressed) root.scrub(mouse.x);
                }
            }
        }

        Flow {
            Layout.fillWidth: true
            spacing: 12
            visible: root.preview !== null
            Row {
                spacing: 4
                Rectangle { width: 8; height: 8; radius: 4; color: "#34d399"; anchors.verticalCenter: parent.verticalCenter }
                Text { text: "正式检测轴"; color: pal.muted; font.pixelSize: 12 }
            }
            Row {
                spacing: 4
                Rectangle { width: 8; height: 8; radius: 4; color: "#38bdf8"; anchors.verticalCenter: parent.verticalCenter }
                Text { text: "避碰辅助轴"; color: pal.muted; font.pixelSize: 12 }
            }
            Row {
                spacing: 4
                Rectangle { width: 8; height: 8; radius: 4; color: "#f87171"; anchors.verticalCenter: parent.verticalCenter }
                Text { text: "已隔离损坏轴"; color: pal.muted; font.pixelSize: 12 }
            }
            Row {
                spacing: 4
                Rectangle { width: 8; height: 8; radius: 4; color: "#f59e0b"; anchors.verticalCenter: parent.verticalCenter }
                Text { text: "末端 3D 轨迹弧"; color: pal.muted; font.pixelSize: 12 }
            }
        }

        Text {
            visible: root.preview !== null && root.angleIds.length > 0
            text: "当前实时关节角"
            color: pal.faint
            font.pixelSize: 12
            font.weight: Font.DemiBold
        }

        Flow {
            Layout.fillWidth: true
            spacing: 5
            visible: root.preview !== null && root.angleIds.length > 0
            Repeater {
                model: root.angleIds
                delegate: Rectangle {
                    id: angleCell
                    required property var modelData
                    readonly property int jid: Number(modelData)
                    readonly property bool isolated: root.hasJoint(root.disabledJoints, jid)
                    readonly property bool tested: root.hasJoint(root.testedIds, jid)
                    width: Math.max(138, Math.min(172, (root.width - 52) / 2))
                    height: 30
                    radius: 5
                    color: pal.panelAlt
                    border.width: 1
                    border.color: isolated ? pal.red : pal.line
                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 7
                        anchors.rightMargin: 7
                        spacing: 5
                        Text {
                            text: "●"
                            color: angleCell.isolated ? "#f87171" : (angleCell.tested ? "#34d399" : "#38bdf8")
                            font.pixelSize: 11
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "J" + angleCell.jid + " " + OverviewData.jointShort(angleCell.jid)
                            color: pal.muted
                            font.pixelSize: 12
                            elide: Text.ElideRight
                        }
                        Text {
                            color: pal.text
                            font.pixelSize: 12
                            font.family: "Consolas"
                            font.weight: Font.DemiBold
                            text: {
                                var t = root.simTime;
                                var fr = root.frameAt(t);
                                var a = (fr && fr.a) ? fr.a[String(angleCell.jid)] : undefined;
                                return (a === undefined || a === null) ? "—" : Number(a).toFixed(1) + "°";
                            }
                        }
                    }
                }
            }
        }

        Flow {
            Layout.fillWidth: true
            spacing: 6
            visible: root.preview !== null
            Repeater {
                model: root.preview ? ((root.preview.testedJointIds || []).concat(root.preview.clearanceJointIds || [])) : []
                delegate: Pill {
                    required property var modelData
                    text: "J" + modelData + (root.hasJoint(root.testedIds, modelData) ? " 测试" : " 净空")
                    tone: root.hasJoint(root.testedIds, modelData) ? "ok" : "blue"
                }
            }
            Pill { visible: root.disabledJoints.length > 0; text: "已隔离 " + root.disabledJoints.map(function(x){ return "J" + x; }).join("、"); tone: "fail" }
        }
    }
}
