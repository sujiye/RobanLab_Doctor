import QtQuick
import QtQuick.Layouts
import QtQuick.Controls

// 内置 3D 运动预演：使用 /api/motion/case 或 prepare 返回的 schematicFrames 做原生 Canvas 绘制
// （不依赖 QtWebEngine / 外部浏览器）。支持拖动旋转、播放/暂停、倍速、时间轴拖动与视角切换。
Rectangle {
    id: root
    property var preview: null
    property var disabledJoints: []

    readonly property var frames: (preview && preview.frames) ? preview.frames : []
    readonly property var jointsMeta: (preview && preview.joints) ? preview.joints : []
    readonly property real durationSec: (preview && preview.durationSec) ? Math.max(0.1, Number(preview.durationSec)) : 0.1
    readonly property var testedIds: (preview && preview.testedJointIds) ? preview.testedJointIds : []
    readonly property var clearanceIds: (preview && preview.clearanceJointIds) ? preview.clearanceJointIds : []
    readonly property bool requiresSuspension: !!(preview && preview.requiresSuspension === true)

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
        var x = pt[0], y = pt[1] + 0.04, z = pt[2];
        var cy = Math.cos(yaw), sy = Math.sin(yaw);
        var x1 = x * cy - z * sy;
        var z1 = x * sy + z * cy;
        var cp = Math.cos(pitch), sp = Math.sin(pitch);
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
        return { j: pts, e: ends };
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
        ctx.fillText("双脚距：" + footDist.toFixed(1) + " cm · " + (suspension ? "悬空吊挂" : "平地站立") + " · 拖动旋转视角", 16, 62);
        ctx.fillStyle = "rgba(226,232,240,0.6)";
        ctx.font = "11px sans-serif";
        ctx.fillText("● 测试关节   ● 关联/净空关节   ● 已隔离/故障", 16, h - 14);
        ctx.fillStyle = "#34d399"; ctx.fillText("●", 16, h - 14);
        ctx.fillStyle = "#38bdf8"; ctx.fillText("●", 104 + 18, h - 14);
        ctx.fillStyle = "#f87171"; ctx.fillText("●", 204 + 16, h - 14);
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
            Pill {
                visible: root.preview !== null
                text: root.preview ? (root.preview.caseId || "") : ""
                tone: "accent"
            }
            Pill {
                visible: root.preview !== null && root.preview.prepared === true
                text: "自定义参数预演"
                tone: "violet"
            }
            Pill {
                visible: root.preview !== null && root.requiresSuspension
                text: "悬空吊挂"
                tone: "warn"
            }
            Item { Layout.fillWidth: true }
            Text {
                visible: root.preview !== null
                text: root.phaseText
                color: pal.muted
                font.pixelSize: 12
                elide: Text.ElideRight
                Layout.maximumWidth: 240
            }
        }

        Rectangle {
            id: stage
            Layout.fillWidth: true
            Layout.preferredHeight: 390
            Layout.minimumHeight: 300
            radius: 8
            color: pal.terminalBg
            border.width: 1
            border.color: pal.line
            clip: true

            Canvas {
                id: canvas
                anchors.fill: parent
                antialiasing: true
                onPaint: root.draw3D(getContext("2d"), width, height)
                onWidthChanged: requestPaint()
                onHeightChanged: requestPaint()
            }
            Text {
                visible: root.preview === null
                anchors.centerIn: parent
                text: "正在加载轨迹帧… 选择用例后在此显示 3D 运动预演"
                color: pal.terminalText
                opacity: 0.7
                font.pixelSize: 13
            }
            MouseArea {
                anchors.fill: parent
                cursorShape: root.preview !== null ? Qt.OpenHandCursor : Qt.ArrowCursor
                onPressed: function(mouse) {
                    root.dragging = true;
                    root.lastX = mouse.x;
                    root.lastY = mouse.y;
                }
                onPositionChanged: function(mouse) {
                    if (!root.dragging) return;
                    root.camYaw += (mouse.x - root.lastX) * 0.01;
                    root.camPitch = Math.max(-1.2, Math.min(1.25, root.camPitch + (mouse.y - root.lastY) * 0.01));
                    root.lastX = mouse.x;
                    root.lastY = mouse.y;
                    root.viewName = "free";
                    canvas.requestPaint();
                }
                onReleased: root.dragging = false
                onCanceled: root.dragging = false
            }
        }

        RowLayout {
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
            Item { Layout.fillWidth: true }
            Text {
                visible: root.preview !== null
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
            spacing: 6
            visible: root.preview !== null
            Repeater {
                model: root.preview ? ((root.preview.testedJointIds || []).concat(root.preview.clearanceJointIds || [])) : []
                delegate: Pill {
                    required property var modelData
                    text: "J" + modelData + (root.hasJoint(root.testedIds, modelData) ? " 测试" : " 净空")
                    tone: root.hasJoint(root.testedIds, modelData) ? "ok" : "info"
                }
            }
            Pill { visible: root.disabledJoints.length > 0; text: "已隔离 " + root.disabledJoints.map(function(x){ return "J" + x; }).join("、"); tone: "fail" }
        }
    }
}
