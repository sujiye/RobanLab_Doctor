# -*- coding: utf-8 -*-
"""Offline verification for M3 Windows native frontend features matching exact backend schemas."""
import copy
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import patch

os.environ.update(QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software", QML_DISABLE_DISK_CACHE="1")
_win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
if _win_fonts.is_dir():
    os.environ.setdefault("QT_QPA_FONTDIR", str(_win_fonts))
from PySide6.QtCore import QObject, QPoint, Qt, QUrl, QtMsgType, qInstallMessageHandler
from PySide6.QtQuickControls2 import QQuickStyle
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "py"))
from api import APIError
from formatting import Fmt
from state import AppState
from theme import Palette

SUSP_KEYS = [
    "dynamicLoadApproved", "anchorInspected", "legClearance", "cablesClear",
    "stableSuspension", "supervisorAndEmergencyStop", "suspendedOnly",
]


class StubAPI:
    base_url = "http://127.0.0.1:8790"

    def __init__(self, *args, **kwargs):
        self.calls = []
        self.disconnect_conflict = False
        self.host_key_changed = True
        self.diagnosed_paths = set()
        self.next_exec_result = None
        self.fleet_keep_j14 = False
        self.fleet_get_fail = False
        self.fleet_raw_override = None
        self.fleet_summary_live = None
        self.fleet_robots_live = [
            {"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14],
             "lastSelfcheck": {"status": "ok", "staleForCurrentHost": True}},
            {"id": "R02", "name": "二号机", "host": "192.0.2.12", "disabledJointIds": []},
        ]

    def image_url(self, path):
        return f"{self.base_url}/api/image?path={path}"

    def get(self, path, query=None, timeout=30):
        self.calls.append(("GET", path, dict(query or {})))
        if path == "/api/fleet":
            if self.fleet_get_fail:
                raise APIError("模拟台账接口不可达", status=503, code="FLEET_UNAVAILABLE")
            if self.fleet_raw_override is not None:
                return self.fleet_raw_override
            out = {"robots": [dict(r) for r in self.fleet_robots_live]}
            if isinstance(self.fleet_summary_live, dict):
                out["summary"] = dict(self.fleet_summary_live)
            return out
        if path.startswith("/api/sessions/"):
            return {"session": {"id": "srv-1", "robot": {"host": "192.0.2.11", "port": 22}}}
        if path == "/api/knowledge/heatmap":
            return {
                "axes": {"rows": [{"id": "K3", "label": "官方手册", "shortLabel": "K3 手册"}],
                         "cols": [{"id": "camera", "label": "相机"}]},
                "matrix": [{"rowId": "K3", "colId": "camera", "calls": 3, "hits": 3, "citations": 5, "hitRate": 100, "intensity": 1.0,
                            "topCitations": [{"targetId": "doc-cam", "targetTitle": "下巴相机排查", "calls": 3, "pages": [12, 15]}]}],
                "layerSummary": [{"layer": "K3", "calls": 3, "hits": 3, "citations": 5, "hitRate": 100}],
                "topItems": [{"id": "doc-cam", "title": "下巴相机排查", "layer": "K3", "calls": 5, "hits": 5, "pages": [12, 15]}],
                "recentCitations": [{"ts": "2026-12-29T10:00:00Z", "layer": "K3", "targetId": "doc-cam", "targetTitle": "下巴相机排查", "page": 12, "hit": True, "domainLabel": "相机", "caller": "api_search", "query": "下巴相机"}],
                "totals": {"totalCalls": 3, "totalHits": 3, "totalCitations": 5, "hitRate": 100, "activeLayers": 1, "uniqueTargets": 1, "maxCellCalls": 3},
            }
        if path == "/api/knowledge/catalog":
            return {"counts": {"k1Profiles": 2, "k2Experiments": 6, "k3Docs": 12, "k4Cases": 9}}
        if path == "/api/knowledge/search":
            q = (query or {}).get("q", "")
            if q == "__FORCE_ERR__":
                raise APIError("模拟检索服务异常", status=500, code="SEARCH_ERR")
            return {"query": q, "domain": "camera", "layers": {
                "K3": [{"id": "doc-cam", "doc": "doc-cam", "title": q or "下巴相机排查", "snippet": "检查 USB 节点与摄像头帧率", "score": 9.2, "page": 12}]
            }}
        if path == "/api/knowledge/item":
            q = query or {}
            if q.get("id") == "doc-err":
                raise APIError("模拟原文读取失败", status=404, code="ITEM_ERR")
            return {
                "ok": True,
                "layer": q.get("layer", "K3"),
                "id": q.get("id", "ROBAN机器人使用入门"),
                "sourceKind": q.get("sourceKind", "official_manual"),
                "title": q.get("id", "ROBAN机器人使用入门"),
                "subtitle": "第 1 / 43 页",
                "content": {"format": "markdown", "markdown": "# 模拟原文\n\n测试正文内容", "rawText": "# 模拟原文\n\n测试正文内容", "data": None},
                "navigation": {"page": int(q.get("page") or 1), "pageCount": 43, "hasPages": True, "needsLook": False, "missingFigures": 0, "sections": []},
                "sources": [{"kind": "markdown", "root": "knowledge", "relativePath": "manuals/text/ROBAN机器人使用入门.md", "available": True}],
            }
        if path == "/api/report" and (query or {}).get("id") == "err-report":
            raise APIError("模拟报告读取失败", status=500, code="REPORT_ERR")
        if path == "/api/kb":
            return {"cases": [], "events": [], "summary": {"cases": 0}}
        if path == "/api/code/backups":
            return {"backups": [{"backupPath": "/tmp/demo.bak", "targetPath": "/tmp/demo.py", "mode": "remote", "robotAlias": (query or {}).get("robot")}]}
        if path == "/api/motion/case":
            tid = (query or {}).get("id", "CP-HEAD-SWEEP")
            return {
                "testCase": {
                    "testId": tid, "jointIds": [1, 2] if "LEG" in tid else [21, 22],
                    "testedJointIds": [1, 2] if "LEG" in tid else [21, 22],
                    "lifecycle": "simulation_checked", "allowCommissioning": True,
                    "requiresSuspension": "SUSPENDED" in tid,
                    "trajectorySpec": {"amplitudeDeg": 15, "maxSpeedDegPerSec": 15},
                },
                "schematicFrames": [], "previewFrames": [], "phaseTimeline": [{"label": "展开", "startSec": 0, "reachSec": 2, "holdEndSec": 3}],
            }
        if path == "/api/motion/executions":
            return {"executions": [], "persistedExecutions": []}
        return {}

    def post(self, path, body=None, timeout=30):
        body = dict(body or {})
        self.calls.append(("POST", path, body))
        if path == "/api/sessions":
            return {"session": {"id": "srv-1"}}
        if path == "/api/connect":
            if self.host_key_changed and not body.get("resetHostKey"):
                # 真实服务端返回 oldFingerprints[] / newFingerprints[]
                raise APIError("目标主机当前指纹与台账记录不一致", status=409, code="SSH_HOST_KEY_CHANGED", data={
                    "robotId": body.get("robotId") or "R01",
                    "host": body["host"],
                    "port": body.get("port", 22),
                    "oldFingerprints": [{"fingerprint": "SHA256:OLD1", "keyType": "recorded"}],
                    "newFingerprints": [{"fingerprint": "SHA256:NEW2", "keyType": "ED25519"}],
                })
            return {"ok": True, "keyInstalled": bool(body.get("installKey")),
                    "session": {"id": "srv-1", "robot": {"host": body["host"], "user": body.get("user", "lemon"),
                                                         "port": body.get("port", 22), "robotId": body.get("robotId"),
                                                         "sshOk": True, "authMode": "password_memory" if (body.get("password") and not body.get("installKey")) else "key"}}}
        if path == "/api/disconnect":
            if self.disconnect_conflict:
                raise APIError("机器人正在执行运动测试，禁止断开", status=409, code="MOTION_BUSY")
            return {"ok": True}
        if path == "/api/motion/prepare":
            if body.get("testId") == "CP-ARMS-FULL":
                raise APIError("关节 J14 已隔离", status=409, code="FAULT_CONFLICT", data={
                    "recommendedAlternatives": [{"testId": "CP-ARM-RIGHT-NO-ABD", "title": "右臂免外展降级测试", "reason": "绕过 J14", "requiresSuspension": False}]
                })
            # 真实服务端返回对象结构 requiredApprovals
            return {
                "motionPlanId": "plan-m3-1", "mode": body.get("mode", "remote"), "trajectoryHash": "hash-1",
                "testCase": {"testId": body.get("testId"), "jointIds": [1, 2], "lifecycle": "simulation_checked",
                             "allowCommissioning": True, "requiresSuspension": True},
                "requiredApprovals": {
                    "suspensionRequired": True,
                    "commissioningRequired": True,
                    "suspensionKeys": list(SUSP_KEYS),
                },
                "suspensionKeys": list(SUSP_KEYS),
                "schematicFrames": [], "previewFrames": [], "plan": {"samples": [], "timeoutSec": 20, "jointIds": [1, 2]},
            }
        if path == "/api/motion/execute":
            if self.next_exec_result is not None:
                return self.next_exec_result
            return {
                "executionId": "exec-1", "testId": body.get("testId"), "mode": body.get("mode"),
                "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
                "result": {"errors": ["CANCELLED"], "stoppedSafely": False, "cancelled": True,
                           "cancelState": "executor_stopped", "controlReleased": False},
            }
        if path == "/api/motion/cancel":
            # 真实服务端返回 cancel_requested
            return {"ok": True, "cancelState": "cancel_requested", "message": "已发出取消请求，等待执行器停止"}
        if path == "/api/motion/observe":
            if body.get("executionId") == "exec-obs-fail":
                raise APIError("人工确认记录不支持补录运动观察，请在实验室台账调整", status=409, code="MANUAL_PASS_IMMUTABLE")
            obs = body.get("observation") if isinstance(body.get("observation"), dict) else {}
            ok_obs = (
                obs.get("physicalMotionMatchesPreview") is True
                and obs.get("directionCorrect") is True
                and obs.get("visiblePoseOffset") is not True
                and obs.get("unusualNoiseOrSlip") is not True
                and obs.get("inabilityToHold") is not True
            )
            return {
                "ok": True,
                "executionId": body.get("executionId"),
                "testId": "CP-HEAD-SWEEP",
                "mode": "remote",
                "verdict": "pass" if ok_obs else "inconclusive",
                "triage": "student_software" if ok_obs else "insufficient_evidence",
                "observation": dict(obs),
                "evaluation": {
                    "verdict": "pass" if ok_obs else "inconclusive",
                    "triage": "student_software" if ok_obs else "insufficient_evidence",
                    "softwareStatus": "ok",
                    "reasons": [],
                },
                "result": {"errors": [], "stoppedSafely": True, "cancelled": False, "controlReleased": True},
            }
        if path == "/api/code/inspect":
            # 真实服务端返回 inspection，且 action-frames.js 使用 severity: "blocking"
            return {"ok": True, "inspection": {
                "targetPath": body["targetPath"], "mode": "local",
                "actionAnalysis": {"totalCalls": 1, "totalFrames": 5, "blockingCount": 2,
                                   "findings": [{"ruleId": "ACTION-JOINT-LIMIT", "severity": "blocking", "line": 12, "jointId": 14, "message": "J14 90° 超出软限位"}]}
            }}
        if path == "/api/code/diagnose":
            self.diagnosed_paths.add(body["targetPath"])
            return {"ok": True, "agent": {"diagnosis": {"faultCategory": "software_bug"}}}
        if path == "/api/code/generate-fix":
            if body.get("taskMode") == "repair" and body["targetPath"] not in self.diagnosed_paths:
                raise APIError("请先对当前文件执行诊断", status=428, code="DIAGNOSIS_REQUIRED")
            # 真实服务端返回 fixer.proposedPatch.{preview,edits,reason}
            return {
                "ok": True, "planId": "cp-1", "taskMode": body.get("taskMode"),
                "fixer": {
                    "status": "ready",
                    "proposedPatch": {
                        "targetPath": body["targetPath"],
                        "reason": "按需求增加日志" if body.get("taskMode") == "modify" else "修正超限角度",
                        "edits": [{"oldText": "a", "newText": "b"}],
                        "preview": {
                            "status": "ready", "canApply": True, "mode": "local", "targetPath": body["targetPath"],
                            "baseHash": "1111", "proposedHash": "2222",
                            "diff": {"unified": "--- a\n+++ b\n-a\n+b", "added": 1, "removed": 1, "hunks": 1},
                        },
                    },
                },
            }
        if path == "/api/motion/confirm-faults":
            # 模拟真实后端：保留台账固有故障关节（如 R01 的 J14）减去 clearJointIds 并合入 confirmedJointIds
            r01 = next((r for r in self.fleet_robots_live if r["id"] == "R01"), None)
            base = set((r01 or {}).get("disabledJointIds") or []) if self.fleet_keep_j14 else set()
            cleared = set(body.get("clearJointIds") or [])
            confirmed = set(body.get("confirmedJointIds") or [])
            eff = sorted((base - cleared) | confirmed)
            saved = bool(body.get("saveToFleet"))
            if saved and r01 is not None:
                r01["disabledJointIds"] = list(eff)
            return {"ok": True, "effectiveDisabledJointIds": eff, "clearJointIds": list(body.get("clearJointIds") or []), "savedToFleet": saved}
        if path == "/api/motion/clear-confirmation":
            return {"ok": True, "effectiveDisabledJointIds": []}
        if path == "/api/motion/plan" or path == "/api/motion/plan-suite":
            return {"steps": [{"stepNo": 1, "testId": "CP-HEAD-SWEEP", "title": "头部联动", "testedJointIds": [21, 22], "requiresSuspension": False}],
                    "disabledJointIds": list(body.get("disabledJointIds") or []),
                    "supportMode": body.get("supportMode") or "ground_then_suspended",
                    "summary": {}}
        if path == "/api/fleet/robot":
            return {"ok": True, "fleet": {"robots": [{"id": body["id"], "name": body.get("name", body["id"]), "host": body["host"], "disabledJointIds": [14]}]}}
        if path == "/api/ssh/bootstrap":
            # 真实 ssh-run.js 返回 alreadyInstalled: false 表示本次新安装
            return {"ok": True, "alreadyInstalled": False, "verifiedKeyAuth": True}
        return {"ok": True}


class DeferredAppState(AppState):
    """允许手动控制异步回调执行顺序，以测试乱序/迟到回调防护。"""
    def __init__(self, palette):
        self._defer_bg = False
        self._queued_bg = []
        super().__init__(palette)

    def _load_settings(self):
        return {}

    def bg(self, fn):
        if self._defer_bg:
            self._queued_bg.append(fn)
        else:
            fn()

    def flush_bg(self):
        while self._queued_bg:
            fn = self._queued_bg.pop(0)
            fn()


def _load_real_motion_previews(st):
    """通过 Node 调用仓库真实 motion-registry.prepare() 并经生产 _build_motion_preview() 转换。"""
    repo_root = ROOT.parent.parent
    case_ids = [
        "SJ-19",
        "SJ-20",
        "SJ-21",
        "SJ-22",
        "CP-HEAD-SWEEP",
        "CP-ARMS-FULL",
        "CP-LEGS-STAND-FULL",
        "CP-GRIPPERS-SYNC",
        "CP-LEGS-SQUAT-STAND",
        "CP-LEGS-SWAY-STAND",
        "CP-LEGS-SUSPENDED-FULL",
        "CP-ARM-RIGHT-NO-ABD",
    ]
    fixtures_path = Path(__file__).resolve().parent / "legacy_motion_fixtures.json"
    node_code = (
        "const fs = require('node:fs');"
        "const r = require('./skills/motion-registry');"
        "const ids = JSON.parse(process.argv[1]);"
        "const fixtures = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));"
        "const out = { joints: r.list().joints, cases: {} };"
        "for (const id of ids) out.cases[id] = r.getCase(id) ? r.prepare(id) : r.prepareCase(fixtures[id]);"
        "process.stdout.write(JSON.stringify(out));"
    )
    proc = subprocess.run(
        ["node", "-e", node_code, json.dumps(case_ids), str(fixtures_path)],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    payload = json.loads(proc.stdout)
    from console_state.motion import slim_motion_registry
    st.s["motion"]["registry"] = slim_motion_registry({"joints": payload["joints"], "cases": []})
    previews = {}
    for cid in case_ids:
        raw = payload["cases"][cid]
        prev = st._build_motion_preview(raw, prepared=False)
        assert prev is not None and len(prev["frames"]) > 1, f"{cid} 转换失败"
        previews[cid] = prev
    return previews


def _verify_motion_preview_3d(palette, fmt, st, app):
    """真实轨迹 3D 预演：几何不变量、joint-map 一致性、双主题与全交互离屏回归 + 性能测量。"""
    from PySide6.QtQml import QQmlComponent

    repo_root = ROOT.parent.parent
    previews = _load_real_motion_previews(st)
    joint_map = json.loads((repo_root / "motion/joint-map.json").read_text(encoding="utf-8"))

    mp_warnings = []
    mp_view = QQuickWidget()
    mp_view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    mp_view.resize(420, 680)
    mp_view.engine().setOutputWarningsToStandardError(False)
    mp_view.engine().warnings.connect(lambda errs: mp_warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        mp_view.rootContext().setContextProperty(name, obj)
    mp_view.setSource(QUrl.fromLocalFile(str(ROOT / "qml/components/MotionPreview.qml")))
    mp_view.show()
    QTest.qWait(40)
    mp = mp_view.rootObject()
    assert mp is not None, mp_warnings

    # 1) 纯代码几何/运动学/比例/稳定度/边缘输入校验（直接在 Qt QML JS 引擎中运行 motionPreview3d.js）
    probe_comp = QQmlComponent(mp_view.engine())
    probe_comp.setData('''
import QtQuick
import "motionPreview3d.js" as P3D
QtObject {
    function verifyJointSpecs(jointMapJson) {
        var jm = JSON.parse(jointMapJson);
        var errs = [];
        for (var i = 0; i < jm.joints.length; i++) {
            var j = jm.joints[i];
            var sp = P3D.JOINT_SPECS[j.id];
            if (!sp) { errs.push("missing J" + j.id); continue; }
            var sk = j.skeleton || {};
            if (sp.parent !== (sk.parent || 0)) errs.push("parent mismatch J" + j.id);
            if (Math.abs(sp.initPoseDeg - Number(j.initPoseDeg)) > 1e-4) errs.push("initPose mismatch J" + j.id);
            var sign = (sk.visualSign !== undefined) ? sk.visualSign : 1;
            var zero = (sk.visualZeroDeg !== undefined) ? sk.visualZeroDeg : 0;
            if (sp.visualSign !== sign) errs.push("visualSign mismatch J" + j.id);
            if (sp.visualZeroDeg !== zero) errs.push("visualZeroDeg mismatch J" + j.id);
            for (var k = 0; k < 3; k++) {
                if (sp.axis[k] !== sk.axis[k]) errs.push("axis mismatch J" + j.id);
            }
        }
        return errs;
    }

    function checkBasis(b, tag, errs) {
        if (!b) return;
        var vecs = [b.right, b.up, b.forward];
        for (var i = 0; i < 3; i++) {
            var v = vecs[i];
            var l = Math.sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]);
            if (!isFinite(l) || Math.abs(l - 1.0) > 1e-3) errs.push(tag + " non-unit len=" + l);
        }
        var d01 = b.right[0]*b.up[0] + b.right[1]*b.up[1] + b.right[2]*b.up[2];
        var d02 = b.right[0]*b.forward[0] + b.right[1]*b.forward[1] + b.right[2]*b.forward[2];
        var d12 = b.up[0]*b.forward[0] + b.up[1]*b.forward[1] + b.up[2]*b.forward[2];
        if (Math.abs(d01) > 1e-3 || Math.abs(d02) > 1e-3 || Math.abs(d12) > 1e-3) {
            errs.push(tag + " non-ortho dots=" + d01 + "," + d02 + "," + d12);
        }
    }

    function auditCase(preview, disabledIds, widths, heights) {
        var errs = [];
        var scene = P3D.buildScene(preview);
        if (!scene) return { ok: false, errs: ["buildScene returned null"] };

        // 比例断言：头盔宽度 < 胸甲最大宽度；足板宽度 < 初始双脚间距
        var f0 = P3D.interpolateFrame(scene, 0);
        var initFootDist = 0.12;
        if (f0 && f0.e["6"] && f0.e["12"]) {
            var dx = f0.e["6"][0] - f0.e["12"][0];
            var dy = f0.e["6"][1] - f0.e["12"][1];
            var dz = f0.e["6"][2] - f0.e["12"][2];
            initFootDist = Math.sqrt(dx*dx + dy*dy + dz*dz);
        }
        if (!(P3D.MODEL_DIMS.headWidth < P3D.MODEL_DIMS.torsoMaxWidth)) errs.push("headWidth >= torsoMaxWidth");
        if (!(P3D.MODEL_DIMS.footWidth < initFootDist)) errs.push("footWidth >= initFootDist");

        // 连续帧正交性与无 180° 翻转校验
        var prevHeadFwd = null, prevLFwd = null, prevRFwd = null;
        var headRotDeltaMax = 0;
        var headFwd0 = null;
        var sampleN = Math.min(scene.frames.length, 30);
        for (var s = 0; s < sampleN; s++) {
            var t = scene.durationSec * (sampleN > 1 ? (s / (sampleN - 1)) : 0);
            var fr = P3D.interpolateFrame(scene, t);
            var pose = P3D.resolvePose(scene, fr);
            checkBasis(pose.head.basis, "head@" + s, errs);
            checkBasis(pose.leftFoot.basis, "lfoot@" + s, errs);
            checkBasis(pose.rightFoot.basis, "rfoot@" + s, errs);
            if (!headFwd0) headFwd0 = pose.head.basis.forward;
            var hDot0 = headFwd0[0]*pose.head.basis.forward[0] + headFwd0[1]*pose.head.basis.forward[1] + headFwd0[2]*pose.head.basis.forward[2];
            var hAng = Math.acos(Math.max(-1, Math.min(1, hDot0))) * 180 / Math.PI;
            if (hAng > headRotDeltaMax) headRotDeltaMax = hAng;
            if (prevHeadFwd) {
                var dh = prevHeadFwd[0]*pose.head.basis.forward[0] + prevHeadFwd[1]*pose.head.basis.forward[1] + prevHeadFwd[2]*pose.head.basis.forward[2];
                if (dh < 0.2) errs.push("head flip@" + s + " dot=" + dh);
            }
            if (prevLFwd) {
                var dl = prevLFwd[0]*pose.leftFoot.basis.forward[0] + prevLFwd[1]*pose.leftFoot.basis.forward[1] + prevLFwd[2]*pose.leftFoot.basis.forward[2];
                if (dl < 0.2) errs.push("lfoot flip@" + s + " dot=" + dl);
            }
            if (prevRFwd) {
                var dr = prevRFwd[0]*pose.rightFoot.basis.forward[0] + prevRFwd[1]*pose.rightFoot.basis.forward[1] + prevRFwd[2]*pose.rightFoot.basis.forward[2];
                if (dr < 0.2) errs.push("rfoot flip@" + s + " dot=" + dr);
            }
            prevHeadFwd = pose.head.basis.forward;
            prevLFwd = pose.leftFoot.basis.forward;
            prevRFwd = pose.rightFoot.basis.forward;
        }

        // 同一时间插值确定性校验（连续播放与跳转一致）
        var tMid = scene.durationSec * 0.37;
        var frA = P3D.interpolateFrame(scene, tMid);
        var frB = P3D.interpolateFrame(scene, tMid);
        for (var j = 0; j < frA.j.length; j++) {
            for (var c = 0; c < 3; c++) {
                if (Math.abs(frA.j[j][c] - frB.j[j][c]) > 1e-9) errs.push("non-deterministic frame");
            }
        }

        // 隔离优先级断言
        if (disabledIds && disabledIds.length) {
            for (var di = 0; di < disabledIds.length; di++) {
                var r = P3D.jointRole(disabledIds[di], scene.testedIds, scene.clearanceIds, disabledIds);
                if (r !== "disabled") errs.push("disabled priority broken for J" + disabledIds[di]);
            }
        }

        // 多尺寸自动取景、轨迹连续性、旋转弧与几何有限性校验
        var totalArcs = 0, totalTrails = 0, totalFaces = 0;
        for (var wi = 0; wi < widths.length; wi++) {
            var w = widths[wi], h = heights[wi];
            var cam = P3D.buildCamera(scene, w, h, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
            var poseMid = P3D.resolvePose(scene, frA);
            var pal = P3D.getThemePalette("dark");
            var geom = P3D.buildRobotGeometry(poseMid, cam, pal, false, "high");
            var trails = P3D.buildTrails(scene, frA, poseMid, cam, disabledIds || []);
            var arcs = P3D.buildRotationArcs(scene, frA, poseMid, cam, disabledIds || []);
            totalFaces = Math.max(totalFaces, geom.faces.length);
            totalTrails = Math.max(totalTrails, trails.length);
            totalArcs = Math.max(totalArcs, arcs.length);

            for (var fi = 0; fi < geom.faces.length; fi++) {
                var fc = geom.faces[fi];
                if (!isFinite(fc.depth)) errs.push("non-finite face depth");
                if (fc.kind === "lens") {
                    if (!isFinite(fc.x) || !isFinite(fc.y) || !isFinite(fc.r)) errs.push("non-finite lens");
                } else if (fc.pts) {
                    for (var pi = 0; pi < fc.pts.length; pi++) {
                        if (!isFinite(fc.pts[pi][0]) || !isFinite(fc.pts[pi][1])) errs.push("non-finite face pt");
                    }
                }
            }
            // 默认缩放下关键关节点和末端位于安全可视区域内
            for (var ji = 0; ji < frA.j.length; ji++) {
                var pr = cam.project(frA.j[ji]);
                if (!isFinite(pr.x) || !isFinite(pr.y) || pr.x < -4 || pr.x > w + 4 || pr.y < -4 || pr.y > h + 4) {
                    errs.push("joint out of frame w=" + w + " h=" + h + " J" + (ji+1) + " xy=" + pr.x.toFixed(1) + "," + pr.y.toFixed(1));
                }
            }
            // 腕心统一取点一致性校验
            if (frA.j[18]) {
                var tp19 = P3D.trailPoint(frA, "19");
                if (!tp19 || P3D.vDist(tp19, frA.j[18]) > 1e-9) errs.push("trailPoint(19) mismatch wrist j[18]");
            }
            if (frA.j[19]) {
                var tp20 = P3D.trailPoint(frA, "20");
                if (!tp20 || P3D.vDist(tp20, frA.j[19]) > 1e-9) errs.push("trailPoint(20) mismatch wrist j[19]");
            }
            // 已走与未走轨迹在当前末端连续连接
            for (var ti = 0; ti < trails.length; ti++) {
                var tr = trails[ti];
                var eLast = tr.elapsed2d[tr.elapsed2d.length - 1];
                var uFirst = tr.upcoming2d[0];
                if (Math.hypot(eLast[0] - tr.cur2d[0], eLast[1] - tr.cur2d[1]) > 1e-4 ||
                    Math.hypot(uFirst[0] - tr.cur2d[0], uFirst[1] - tr.cur2d[1]) > 1e-4) {
                    errs.push("trail split discontinuity " + tr.id);
                }
            }
        }
        return {
            ok: errs.length === 0,
            errs: errs,
            headRotDeltaMax: headRotDeltaMax,
            faces: totalFaces,
            trails: totalTrails,
            arcs: totalArcs
        };
    }

    function auditEdgeInputs() {
        var errs = [];
        if (P3D.buildScene(null) !== null) errs.push("null preview should return null");
        if (P3D.buildScene({ frames: [] }) !== null) errs.push("empty frames should return null");
        // 单帧 + 缺失角度 + 缺失末端
        var single = P3D.buildScene({
            caseId: "EDGE-SINGLE",
            durationSec: 0.1,
            testedJointIds: [13],
            frames: [{ t: 0, j: [[0,0,0],[0,-0.03,0],[0,-0.06,0],[0,-0.21,0],[0,-0.36,0],[0,-0.39,0],
                                  [0.06,0,0],[0.06,-0.03,0],[0.06,-0.06,0],[0.06,-0.21,0],[0.06,-0.36,0],[0.06,-0.39,0],
                                  [0.15,0.28,0],[0.15,0.25,0],[0.15,0.10,0],
                                  [-0.15,0.28,0],[-0.15,0.25,0],[-0.15,0.10,0],
                                  [0.15,-0.05,0],[-0.15,-0.05,0],[0,0.36,0],[0,0.40,0]], e: {}, a: {} }]
        });
        if (!single) { errs.push("single frame buildScene failed"); return errs; }
        var fr = P3D.interpolateFrame(single, 0);
        var pose = P3D.resolvePose(single, fr);
        var cam = P3D.buildCamera(single, 300, 160, 0, 0.07, 1.0);
        var geom = P3D.buildRobotGeometry(pose, cam, P3D.getThemePalette("light"), true, "high");
        if (!geom || geom.faces.length < 20) errs.push("single frame geom too small");
        // 验证 yaw=0 未被错误覆盖为默认 iso yaw
        if (Math.abs(cam.yaw) > 1e-6) errs.push("yaw=0 overwritten to " + cam.yaw);
        return errs;
    }

    function auditReviewRegressions(previewsMap) {
        var errs = [];
        var palDark = P3D.getThemePalette("dark");

        function _assertNoLabelOverlap(labels, tag) {
            for (var a = 0; a < labels.length; a++) {
                for (var b = a + 1; b < labels.length; b++) {
                    if (P3D._rectsOverlap(labels[a], labels[b], 0)) {
                        errs.push(tag + " labels overlap: " + labels[a].text + " vs " + labels[b].text);
                    }
                }
            }
        }
        function _assertNoLabelCoversArcs(labels, arcs, tag) {
            for (var i = 0; i < labels.length; i++) {
                var lb = labels[i];
                for (var a = 0; a < arcs.length; a++) {
                    var pts = arcs[a].arc2d || [];
                    for (var p = 0; p < pts.length; p++) {
                        if (pts[p][0] >= lb.x && pts[p][0] <= lb.x + lb.w && pts[p][1] >= lb.y && pts[p][1] <= lb.y + lb.h) {
                            errs.push(tag + " label " + lb.text + " covers J" + arcs[a].id + " arc");
                            break;
                        }
                    }
                }
            }
        }

        // 独立几何顶点距校验（不复用生产 _overlapsSilhouette，直接测量所有实体顶点到标签矩形的最小欧氏距离 >= 5.0px）
        function _assertNoLabelCoversSilhouette(labels, geom, tag) {
            if (!geom || !geom.faces || !geom.faces.length) {
                errs.push(tag + " silhouette check vacuous: missing geometry");
                return;
            }
            for (var i = 0; i < labels.length; i++) {
                var lb = labels[i];
                for (var fi = 0; fi < geom.faces.length; fi++) {
                    var f = geom.faces[fi];
                    if (!f || f.kind !== "face" || !f.pts) continue;
                    for (var pi = 0; pi < f.pts.length; pi++) {
                        var px = f.pts[pi][0], py = f.pts[pi][1];
                        var dx = Math.max(lb.x - px, 0, px - (lb.x + lb.w));
                        var dy = Math.max(lb.y - py, 0, py - (lb.y + lb.h));
                        var dist = Math.hypot(dx, dy);
                        if (dist < 5.0) {
                            errs.push(tag + " label " + lb.text + " within 5px of robot vertex (" + px.toFixed(1) + "," + py.toFixed(1) + ") dist=" + dist.toFixed(2));
                            break;
                        }
                    }
                }
            }
        }

        // R1 & R2 (生产 computeAnnotations 直接校验): CP-LEGS-SUSPENDED-FULL 300x160 侧视下隔离轴独立成签且位于 disabledNodes 最终顶层
        var suspSc = P3D.buildScene(previewsMap["CP-LEGS-SUSPENDED-FULL"]);
        var suspFrHip = P3D.interpolateFrame(suspSc, 6.8); // 双髋偏航阶段
        var suspPoseHip = P3D.resolvePose(suspSc, suspFrHip);
        var sideCam300 = P3D.buildCamera(suspSc, 300, 160, P3D.VIEW_PRESETS.side.yaw, P3D.VIEW_PRESETS.side.pitch, 1.0);
        var arcsR1 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, sideCam300, [8]);
        var trailsR1 = P3D.buildTrails(suspSc, suspFrHip, suspPoseHip, sideCam300, [8]);
        var geomR1 = P3D.buildRobotGeometry(suspPoseHip, sideCam300, palDark, false, "high");
        var annR1 = P3D.computeAnnotations(suspSc, suspPoseHip, sideCam300, palDark, [8], arcsR1, trailsR1, geomR1, { showLabels: true });
        var foundJ8 = null;
        for (var li = 0; li < annR1.labels.length; li++) {
            if (annR1.labels[li].text.indexOf("J8") >= 0) foundJ8 = annR1.labels[li];
        }
        if (!foundJ8 || foundJ8.role !== "disabled" || foundJ8.text !== "J8") {
            errs.push("R1 compact label lost disabled role for J8: " + JSON.stringify(foundJ8));
        }
        _assertNoLabelOverlap(annR1.labels, "R1-300x160-side");
        _assertNoLabelCoversSilhouette(annR1.labels, geomR1, "R1-300x160-side");

        // R2: 直接检查生产 computeAnnotations 返回的节点排序与 disabledNodes 顶层分离
        var annR2 = P3D.computeAnnotations(suspSc, suspPoseHip, sideCam300, palDark, [2], [], [], geomR1, { showLabels: true });
        var idxJ2 = -1, idxJ8 = -1;
        for (var k2 = 0; k2 < annR2.nodes.length; k2++) {
            if (annR2.nodes[k2].id === 2) idxJ2 = k2;
            if (annR2.nodes[k2].id === 8) idxJ8 = k2;
        }
        if (!(idxJ2 > idxJ8)) errs.push("R2 production nodes order wrong: idxJ2=" + idxJ2 + " idxJ8=" + idxJ8);
        if (annR2.disabledNodes.length !== 1 || annR2.disabledNodes[0].id !== 2) {
            errs.push("R2 disabledNodes should isolate J2 into topmost pass");
        }

        // 反例 #1a/#1b: CP-LEGS-SUSPENDED-FULL 420x260 iso 75% & top 60% 标签互不重叠、不覆盖弧线、不覆盖机器人轮廓
        var suspFr75 = P3D.interpolateFrame(suspSc, suspSc.durationSec * 0.75);
        var suspPose75 = P3D.resolvePose(suspSc, suspFr75);
        var isoCam420 = P3D.buildCamera(suspSc, 420, 260, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
        var arcs75 = P3D.buildRotationArcs(suspSc, suspFr75, suspPose75, isoCam420, []);
        var trails75 = P3D.buildTrails(suspSc, suspFr75, suspPose75, isoCam420, []);
        var geom75 = P3D.buildRobotGeometry(suspPose75, isoCam420, palDark, false, "high");
        var ann75 = P3D.computeAnnotations(suspSc, suspPose75, isoCam420, palDark, [], arcs75, trails75, geom75, { showLabels: true });
        _assertNoLabelOverlap(ann75.labels, "R1-420x260-iso-75%");
        _assertNoLabelCoversArcs(ann75.labels, arcs75, "R1-420x260-iso-75%");
        _assertNoLabelCoversSilhouette(ann75.labels, geom75, "R1-420x260-iso-75%");

        var suspFr60 = P3D.interpolateFrame(suspSc, suspSc.durationSec * 0.60);
        var suspPose60 = P3D.resolvePose(suspSc, suspFr60);
        var topCam420 = P3D.buildCamera(suspSc, 420, 260, P3D.VIEW_PRESETS.top.yaw, P3D.VIEW_PRESETS.top.pitch, 1.0);
        var arcs60 = P3D.buildRotationArcs(suspSc, suspFr60, suspPose60, topCam420, []);
        var trails60 = P3D.buildTrails(suspSc, suspFr60, suspPose60, topCam420, []);
        var geom60 = P3D.buildRobotGeometry(suspPose60, topCam420, palDark, false, "high");
        var ann60 = P3D.computeAnnotations(suspSc, suspPose60, topCam420, palDark, [], arcs60, trails60, geom60, { showLabels: true });
        _assertNoLabelOverlap(ann60.labels, "R1-420x260-top-60%");
        _assertNoLabelCoversArcs(ann60.labels, arcs60, "R1-420x260-top-60%");
        _assertNoLabelCoversSilhouette(ann60.labels, geom60, "R1-420x260-top-60%");

        // 反例 #2 & 实体硬避让: CP-ARMS-FULL 在 300x160 侧视隔离 J1 及 320x390 1.8x 缩放下，标签绝不覆盖隔离节点与机器人实体轮廓
        var armsSc = P3D.buildScene(previewsMap["CP-ARMS-FULL"]);
        var armsFr22 = P3D.interpolateFrame(armsSc, armsSc.durationSec * 0.22);
        var armsPose22 = P3D.resolvePose(armsSc, armsFr22);
        var sideArms300 = P3D.buildCamera(armsSc, 300, 160, P3D.VIEW_PRESETS.side.yaw, P3D.VIEW_PRESETS.side.pitch, 1.0);
        var armsArcsSide = P3D.buildRotationArcs(armsSc, armsFr22, armsPose22, sideArms300, [1]);
        var armsTrailsSide = P3D.buildTrails(armsSc, armsFr22, armsPose22, sideArms300, [1]);
        var armsGeomSide = P3D.buildRobotGeometry(armsPose22, sideArms300, palDark, false, "high");
        var annArmsDis1 = P3D.computeAnnotations(armsSc, armsPose22, sideArms300, palDark, [1], armsArcsSide, armsTrailsSide, armsGeomSide, { showLabels: true });
        var j1Node = annArmsDis1.disabledNodes[0];
        if (!j1Node || j1Node.id !== 1) {
            errs.push("R2-arms missing disabled J1 in disabledNodes");
        } else {
            for (var al = 0; al < annArmsDis1.labels.length; al++) {
                var lb = annArmsDis1.labels[al];
                if (j1Node.x >= lb.x - 4 && j1Node.x <= lb.x + lb.w + 4 && j1Node.y >= lb.y - 4 && j1Node.y <= lb.y + lb.h + 4) {
                    errs.push("R2-arms label " + lb.text + " covers disabled J1 center");
                }
            }
        }
        _assertNoLabelOverlap(annArmsDis1.labels, "R2-arms-300x160-side");
        _assertNoLabelCoversSilhouette(annArmsDis1.labels, armsGeomSide, "R2-arms-300x160-side");

        // 复核 I2 反例：双臂 0.86s, 300x160 俯视 1.6x 隔离 J8 时所有标签距实体顶点 >= 5px
        var armsFr086 = P3D.interpolateFrame(armsSc, 0.86);
        var armsPose086 = P3D.resolvePose(armsSc, armsFr086);
        var armsTop160 = P3D.buildCamera(armsSc, 300, 160, P3D.VIEW_PRESETS.top.yaw, P3D.VIEW_PRESETS.top.pitch, 1.6);
        var armsGeom086 = P3D.buildRobotGeometry(armsPose086, armsTop160, palDark, false, "high");
        var armsTr086 = P3D.buildTrails(armsSc, armsFr086, armsPose086, armsTop160, [8]);
        var armsAnn086 = P3D.computeAnnotations(armsSc, armsPose086, armsTop160, palDark, [8], [], armsTr086, armsGeom086, { showLabels: true });
        _assertNoLabelOverlap(armsAnn086.labels, "I2-arms-0.86s-top-1.6x");
        _assertNoLabelCoversSilhouette(armsAnn086.labels, armsGeom086, "I2-arms-0.86s-top-1.6x");

        // 双臂 320x390 1.8x 缩放 24 时刻实体硬避让检查（原软惩罚 120/144 压身问题须归零）
        var armsCam180 = P3D.buildCamera(armsSc, 320, 390, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.8);
        for (var s24 = 0; s24 < 24; s24++) {
            var fr24 = P3D.interpolateFrame(armsSc, armsSc.durationSec * (s24 / 23));
            var ps24 = P3D.resolvePose(armsSc, fr24);
            var gm24 = P3D.buildRobotGeometry(ps24, armsCam180, palDark, false, "high");
            var tr24 = P3D.buildTrails(armsSc, fr24, ps24, armsCam180, []);
            var ar24 = P3D.buildRotationArcs(armsSc, fr24, ps24, armsCam180, []);
            var an24 = P3D.computeAnnotations(armsSc, ps24, armsCam180, palDark, [], ar24, tr24, gm24, { showLabels: true });
            _assertNoLabelOverlap(an24.labels, "Arms-320x390-1.8x@" + s24);
            _assertNoLabelCoversSilhouette(an24.labels, gm24, "Arms-320x390-1.8x@" + s24);
        }

        // R3 & I1: CP-HEAD-SWEEP 与 CP-LEGS-SUSPENDED-FULL 严格阶段语义（边界不渗漏、伸膝前踢不显示 J1/J7）
        var headSc = P3D.buildScene(previewsMap["CP-HEAD-SWEEP"]);
        var headFr = P3D.interpolateFrame(headSc, 1.8);
        var headPose = P3D.resolvePose(headSc, headFr);
        var frontCam = P3D.buildCamera(headSc, 300, 160, P3D.VIEW_PRESETS.front.yaw, P3D.VIEW_PRESETS.front.pitch, 1.0);
        var headArcs = P3D.buildRotationArcs(headSc, headFr, headPose, frontCam, []);
        var headTrails = P3D.buildTrails(headSc, headFr, headPose, frontCam, []);
        var headGeom = P3D.buildRobotGeometry(headPose, frontCam, palDark, false, "high");
        if (headTrails.length !== 0) errs.push("CP-HEAD-SWEEP should suppress head-top short trail, got " + headTrails.length);
        if (headArcs.length !== 1 || headArcs[0].id !== 21) errs.push("CP-HEAD-SWEEP yaw phase should show only J21 arc: " + JSON.stringify(headArcs.map(function (a) { return a.id; })));
        var headPitchStart = headSc.phases[3].startSec;
        var headFrBound = P3D.interpolateFrame(headSc, headPitchStart - 0.01);
        var headArcsBound = P3D.buildRotationArcs(headSc, headFrBound, P3D.resolvePose(headSc, headFrBound), frontCam, []);
        if (headArcsBound.length !== 1 || headArcsBound[0].id !== 21) errs.push("I1 CP-HEAD-SWEEP pre-pitch leaked J22: " + JSON.stringify(headArcsBound.map(function (a) { return a.id; })));
        var headFrPitch0 = P3D.interpolateFrame(headSc, headPitchStart);
        var headArcsPitch0 = P3D.buildRotationArcs(headSc, headFrPitch0, P3D.resolvePose(headSc, headFrPitch0), frontCam, []);
        if (headArcsPitch0.length !== 1 || headArcsPitch0[0].id !== 22) errs.push("I1 CP-HEAD-SWEEP@pitchStart should switch cleanly to J22: " + JSON.stringify(headArcsPitch0.map(function (a) { return a.id; })));
        var headFrPitch = P3D.interpolateFrame(headSc, 16.0);
        var headPosePitch = P3D.resolvePose(headSc, headFrPitch);
        var headArcsPitch = P3D.buildRotationArcs(headSc, headFrPitch, headPosePitch, frontCam, []);
        if (headArcsPitch.length !== 1 || headArcsPitch[0].id !== 22) errs.push("CP-HEAD-SWEEP pitch phase should show only J22 arc: " + JSON.stringify(headArcsPitch.map(function (a) { return a.id; })));
        var headAnn = P3D.computeAnnotations(headSc, headPose, frontCam, palDark, [], headArcs, headTrails, headGeom, { showLabels: true });
        _assertNoLabelCoversArcs(headAnn.labels, headArcs, "R3-head-front");
        _assertNoLabelCoversSilhouette(headAnn.labels, headGeom, "R3-head-front");

        // I1 悬空腿边界与伸膝前踢阶段 + 隔离关节不得破坏阶段语义
        var suspFrPrepEnd = P3D.interpolateFrame(suspSc, 4.85);
        var suspArcsPrepEnd = P3D.buildRotationArcs(suspSc, suspFrPrepEnd, P3D.resolvePose(suspSc, suspFrPrepEnd), isoCam420, []);
        if (suspArcsPrepEnd.length !== 0) errs.push("I1 CP-LEGS-SUSPENDED-FULL@4.85s leaked hip-yaw arcs: " + JSON.stringify(suspArcsPrepEnd.map(function (a) { return a.id; })));
        var suspFrKick = P3D.interpolateFrame(suspSc, 20.0);
        var suspArcsKick = P3D.buildRotationArcs(suspSc, suspFrKick, P3D.resolvePose(suspSc, suspFrKick), isoCam420, []);
        if (suspArcsKick.length !== 0) errs.push("I1 CP-LEGS-SUSPENDED-FULL@20.0s kick phase should not show J1/J7 arcs: " + JSON.stringify(suspArcsKick.map(function (a) { return a.id; })));
        var headFr0 = P3D.interpolateFrame(headSc, 0.0);
        var headArcsDis21 = P3D.buildRotationArcs(headSc, headFr0, P3D.resolvePose(headSc, headFr0), frontCam, [21]);
        if (headArcsDis21.length !== 0) errs.push("I1 CP-HEAD-SWEEP@0s dis=[21] leaked J22: " + JSON.stringify(headArcsDis21.map(function (a) { return a.id; })));
        var disJ2to12 = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        var suspFr0 = P3D.interpolateFrame(suspSc, 0.0);
        if (P3D.buildRotationArcs(suspSc, suspFr0, P3D.resolvePose(suspSc, suspFr0), isoCam420, disJ2to12).length !== 0) errs.push("I1 susp@0s dis=[2..12] leaked J1");
        var suspFr172 = P3D.interpolateFrame(suspSc, 17.2);
        if (P3D.buildRotationArcs(suspSc, suspFr172, P3D.resolvePose(suspSc, suspFr172), isoCam420, disJ2to12).length !== 0) errs.push("I1 susp@17.2s dis=[2..12] leaked J1");

        // 极端紧凑场景排除区 + 连续区间防误含隔离轴校验
        function _assertNoLabelCoversExclusions(labels, exclusions, tag) {
            for (var li2 = 0; li2 < labels.length; li2++) {
                for (var ei2 = 0; ei2 < exclusions.length; ei2++) {
                    if (P3D._rectsOverlap(labels[li2], exclusions[ei2], 0)) {
                        errs.push(tag + " label " + labels[li2].text + " overlaps exclusion #" + ei2);
                    }
                }
            }
        }
        var cam270 = P3D.buildCamera(suspSc, 300, 160, 270 * Math.PI / 180, 0.07, 1.0);
        var disArms = [13, 14, 15, 16, 17, 18, 19, 20];
        var arcs270 = P3D.buildRotationArcs(suspSc, suspFr75, suspPose75, cam270, disArms);
        var trails270 = P3D.buildTrails(suspSc, suspFr75, suspPose75, cam270, disArms);
        var geom270 = P3D.buildRobotGeometry(suspPose75, cam270, palDark, false, "high");
        var ann270 = P3D.computeAnnotations(suspSc, suspPose75, cam270, palDark, disArms, arcs270, trails270, geom270, { showLabels: true });
        _assertNoLabelOverlap(ann270.labels, "R1-300x160-yaw270-disArms");
        _assertNoLabelCoversArcs(ann270.labels, arcs270, "R1-300x160-yaw270-disArms");
        _assertNoLabelCoversExclusions(ann270.labels, ann270.exclusions, "R1-300x160-yaw270-disArms");
        _assertNoLabelCoversSilhouette(ann270.labels, geom270, "R1-300x160-yaw270-disArms");

        var camYaw75 = P3D.buildCamera(suspSc, 300, 160, 75 * Math.PI / 180, -0.6, 1.0);
        var arcsYaw75 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, camYaw75, []);
        var trailsYaw75 = P3D.buildTrails(suspSc, suspFrHip, suspPoseHip, camYaw75, []);
        var geomYaw75 = P3D.buildRobotGeometry(suspPoseHip, camYaw75, palDark, false, "high");
        var annYaw75 = P3D.computeAnnotations(suspSc, suspPoseHip, camYaw75, palDark, [], arcsYaw75, trailsYaw75, geomYaw75, { showLabels: true });
        _assertNoLabelOverlap(annYaw75.labels, "R1-300x160-yaw75");
        _assertNoLabelCoversExclusions(annYaw75.labels, annYaw75.exclusions, "R1-300x160-yaw75");
        _assertNoLabelCoversSilhouette(annYaw75.labels, geomYaw75, "R1-300x160-yaw75");

        var camYaw60 = P3D.buildCamera(suspSc, 300, 160, 60 * Math.PI / 180, 0.07, 1.0);
        var disJ8Arms = [8, 13, 14, 15, 16, 17, 18, 19, 20];
        var arcsYaw60 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, camYaw60, disJ8Arms);
        var trailsYaw60 = P3D.buildTrails(suspSc, suspFrHip, suspPoseHip, camYaw60, disJ8Arms);
        var geomYaw60 = P3D.buildRobotGeometry(suspPoseHip, camYaw60, palDark, false, "high");
        var annYaw60 = P3D.computeAnnotations(suspSc, suspPoseHip, camYaw60, palDark, disJ8Arms, arcsYaw60, trailsYaw60, geomYaw60, { showLabels: true });
        _assertNoLabelOverlap(annYaw60.labels, "R1-300x160-yaw60-disJ8");
        _assertNoLabelCoversExclusions(annYaw60.labels, annYaw60.exclusions, "R1-300x160-yaw60-disJ8");
        for (var l60 = 0; l60 < annYaw60.labels.length; l60++) {
            var lb60 = annYaw60.labels[l60];
            if (lb60.role === "disabled") continue;
            if (lb60.text.indexOf("..") >= 0) errs.push("R1-range legacy .. found: " + lb60.text);
            var mRanges = lb60.text.match(/J(\\d+)-(\\d+)/g) || [];
            for (var mr = 0; mr < mRanges.length; mr++) {
                var parts = mRanges[mr].slice(1).split("-");
                var loId = Number(parts[0]), hiId = Number(parts[1]);
                if (loId <= 8 && 8 <= hiId) {
                    errs.push("R1-range non-disabled label falsely includes disabled J8: " + lb60.text);
                }
            }
        }

        // 独立构造右上角缩放浮标矩形与前方 +Z 箭头文字间距校验（覆盖 60%, 100%, 180%, 250% 缩放）
        function _assertNoLabelCoversZoomBadge(labels, w, zoom, tag) {
            if (Math.abs(zoom - 1.0) <= 0.02) return;
            var zTxt = Math.round(zoom * 100) + "%";
            var zW = Math.max(44, zTxt.length * 7.2 + 16);
            var zBox = { x: w - zW - 10, y: 5, w: zW + 6, h: 24 };
            for (var i = 0; i < labels.length; i++) {
                if (P3D._rectsOverlap(labels[i], zBox, 0)) {
                    errs.push(tag + " label " + labels[i].text + " covers top-right zoom badge");
                }
            }
        }
        var zoomCases = [0.60, 1.00, 1.80, 2.50];
        for (var zi = 0; zi < zoomCases.length; zi++) {
            var zv = zoomCases[zi];
            var zCam = P3D.buildCamera(headSc, 400, 260, P3D.VIEW_PRESETS.side.yaw, P3D.VIEW_PRESETS.side.pitch, zv);
            var zArcs = P3D.buildRotationArcs(headSc, headFr, headPose, zCam, []);
            var zGeom = P3D.buildRobotGeometry(headPose, zCam, palDark, false, "high");
            var zAnn = P3D.computeAnnotations(headSc, headPose, zCam, palDark, [], zArcs, [], zGeom, { showLabels: true });
            _assertNoLabelOverlap(zAnn.labels, "Zoom-" + zv);
            _assertNoLabelCoversZoomBadge(zAnn.labels, 400, zv, "Zoom-" + zv);
            _assertNoLabelCoversSilhouette(zAnn.labels, zGeom, "Zoom-" + zv);
            if (zAnn.forwardInfo && zAnn.forwardInfo.mode === "arrow") {
                var fd = P3D._pointToRectDist(zAnn.forwardInfo.z1.x, zAnn.forwardInfo.z1.y, zAnn.forwardInfo.textRect);
                if (fd < 5.4) errs.push("Forward +Z text too close to arrow tip at zoom=" + zv + " dist=" + fd.toFixed(2));
            }
        }
        var suspIso60 = P3D.buildCamera(suspSc, 320, 160, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 0.60);
        var suspArcs60 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, suspIso60, []);
        var suspGeom60 = P3D.buildRobotGeometry(suspPoseHip, suspIso60, palDark, false, "high");
        var suspAnn60 = P3D.computeAnnotations(suspSc, suspPoseHip, suspIso60, palDark, [], suspArcs60, [], suspGeom60, { showLabels: true });
        _assertNoLabelOverlap(suspAnn60.labels, "ZoomBadge-susp-60%");
        _assertNoLabelCoversZoomBadge(suspAnn60.labels, 320, 0.60, "ZoomBadge-susp-60%");

        // previewKey 全量敏感性
        var pOrig = previewsMap["CP-ARMS-FULL"];
        var kOrig = P3D.previewKey(pOrig);
        var pSpeedMod = JSON.parse(JSON.stringify(pOrig));
        pSpeedMod.maxSpeedDegPerSec = Number(pSpeedMod.maxSpeedDegPerSec || 10) + 5;
        if (P3D.previewKey(pSpeedMod) === kOrig) errs.push("previewKey missed maxSpeedDegPerSec change");
        var pFrame2Mod = JSON.parse(JSON.stringify(pOrig));
        if (pFrame2Mod.frames.length > 2) {
            var a2 = pFrame2Mod.frames[1].a || {};
            var firstAk = null;
            for (var kk in a2) { firstAk = kk; break; }
            if (firstAk !== null) {
                a2[firstAk] = Number(a2[firstAk]) + 5.0;
                if (P3D.previewKey(pFrame2Mod) === kOrig) errs.push("previewKey missed frame[1] angle +5 deg change");
            }
        }
        var pPhaseMod = JSON.parse(JSON.stringify(pOrig));
        if (pPhaseMod.phases && pPhaseMod.phases.length > 0) {
            pPhaseMod.phases[0].label = String(pPhaseMod.phases[0].label || "") + "_mod";
            if (P3D.previewKey(pPhaseMod) === kOrig) errs.push("previewKey missed phase label change");
        }
        var pJointMod = JSON.parse(JSON.stringify(pOrig));
        if (pJointMod.joints && pJointMod.joints.length > 1) {
            pJointMod.joints[1].parent = 0;
            if (P3D.previewKey(pJointMod) === kOrig) errs.push("previewKey missed joints metadata change");
        }

        // R3 髋偏航退化视角实时方向校验（按实际髋偏航阶段 t=6.8s / t=11.5s / t=12.5s 抽样，禁止空通过）
        var suspFrHip2 = P3D.interpolateFrame(suspSc, 11.5);
        var suspPoseHip2 = P3D.resolvePose(suspSc, suspFrHip2);
        var suspFrHip3 = P3D.interpolateFrame(suspSc, 12.5);
        var suspPoseHip3 = P3D.resolvePose(suspSc, suspFrHip3);
        var sideCam420 = P3D.buildCamera(suspSc, 420, 260, P3D.VIEW_PRESETS.side.yaw, P3D.VIEW_PRESETS.side.pitch, 1.0);
        var sideArcsHip1 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, sideCam420, []);
        var sideArcsHip2 = P3D.buildRotationArcs(suspSc, suspFrHip2, suspPoseHip2, sideCam420, []);
        var sideArcsHip3 = P3D.buildRotationArcs(suspSc, suspFrHip3, suspPoseHip3, sideCam420, []);
        var backCam420 = P3D.buildCamera(suspSc, 420, 260, Math.PI, 0.07, 1.0);
        var backArcsHip1 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, backCam420, []);
        function _verifyEdgeOnLiveDir(arcsList, camObj, poseObj, frObj, tag, minChecks) {
            var checked = 0;
            for (var fa = 0; fa < arcsList.length; fa++) {
                var aObj = arcsList[fa];
                if (!aObj.edgeOn || !aObj.dirArrow) continue;
                var vel = frObj.velA[String(aObj.id)] || 0;
                if (Math.abs(vel) <= 0.35) continue;
                var sp = P3D.JOINT_SPECS[aObj.id];
                var pb = poseObj.jointBases[sp.parent] || { right: [1,0,0], up: [0,1,0], forward: [0,0,1] };
                var axW = P3D.vNorm(P3D.localToWorld([0,0,0], pb, sp.axis), [0,1,0]);
                var rh = (aObj.id === 21 || aObj.id === 1 || aObj.id === 7) ? pb.forward : ((sp.axis[0] !== 0) ? pb.forward : pb.right);
                var ru = P3D.vNorm(P3D.vSub(rh, P3D.vScale(axW, P3D.vDot(rh, axW))), [1,0,0]);
                var c3 = poseObj.pts[aObj.id - 1];
                var rUse = aObj.rWorld || 0.05;
                var vs = vel > 0 ? 1 : -1;
                var p0 = camObj.project(P3D.vAdd(c3, P3D.vScale(P3D.rotAxis(ru, axW, sp.visualSign * (aObj.curDeg - sp.visualZeroDeg) * Math.PI / 180), rUse)));
                var p1 = camObj.project(P3D.vAdd(c3, P3D.vScale(P3D.rotAxis(ru, axW, sp.visualSign * (aObj.curDeg + vs * 6.0 - sp.visualZeroDeg) * Math.PI / 180), rUse)));
                var liveDx = p1.x - p0.x, liveDy = p1.y - p0.y;
                var tip = aObj.dirArrow[0];
                var baseX = 0.5 * (aObj.dirArrow[1][0] + aObj.dirArrow[2][0]);
                var baseY = 0.5 * (aObj.dirArrow[1][1] + aObj.dirArrow[2][1]);
                var adx = tip[0] - baseX, ady = tip[1] - baseY;
                if (Math.hypot(liveDx, liveDy) > 0.08) {
                    checked++;
                    if ((liveDx * adx + liveDy * ady) <= 0) {
                        errs.push(tag + " edgeOn live arrow inverted for J" + aObj.id);
                    }
                }
            }
            if (checked < (minChecks || 0)) {
                errs.push(tag + " direction check vacuous: checked=" + checked + " expected>=" + minChecks);
            }
        }
        _verifyEdgeOnLiveDir(sideArcsHip1, sideCam420, suspPoseHip, suspFrHip, "R3-hip-side-1", 2);
        _verifyEdgeOnLiveDir(sideArcsHip2, sideCam420, suspPoseHip2, suspFrHip2, "R3-hip-side-2", 2);
        _verifyEdgeOnLiveDir(sideArcsHip3, sideCam420, suspPoseHip3, suspFrHip3, "R3-hip-side-3", 1);
        _verifyEdgeOnLiveDir(backArcsHip1, backCam420, suspPoseHip, suspFrHip, "R3-hip-back-1", 2);

        // 语义化旋转弧与镜像成对校验（双臂无肩肘弧；髋偏航与夹爪非空且镜像成对）
        var isoArmsCam = P3D.buildCamera(armsSc, 420, 260, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
        var armsArcsIso = P3D.buildRotationArcs(armsSc, armsFr22, armsPose22, isoArmsCam, []);
        var armsTrailsIso = P3D.buildTrails(armsSc, armsFr22, armsPose22, isoArmsCam, []);
        if (armsArcsIso.length !== 0) errs.push("CP-ARMS-FULL should suppress shoulder/elbow arcs, got " + JSON.stringify(armsArcsIso.map(function (a) { return a.id; })));
        if (armsTrailsIso.length < 2) errs.push("CP-ARMS-FULL expected >=2 wrist trails, got " + armsTrailsIso.length);
        // 运动中存在实时方向箭头；暂停或到位保持时隐藏
        var armsTrailsPaused = P3D.buildTrails(armsSc, armsFr22, armsPose22, isoArmsCam, [], { playing: false });
        var hasLiveMoving = false;
        for (var at = 0; at < armsTrailsIso.length; at++) {
            if (armsTrailsIso[at].liveArrow) hasLiveMoving = true;
            if (armsTrailsIso[at].arrows.length !== 0) errs.push("static trail arrows should be removed");
        }
        if (!hasLiveMoving) errs.push("CP-ARMS-FULL moving phase should show live direction arrow");
        for (var ap = 0; ap < armsTrailsPaused.length; ap++) {
            if (armsTrailsPaused[ap].liveArrow !== null) errs.push("paused trail should hide liveArrow");
        }

        // 髋偏航镜像成对（非空 [1,7]；隔离 J1 时仅剩 [7]）
        var hipIsoArcs = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, isoCam420, []);
        var hipIds = hipIsoArcs.map(function (a) { return a.id; }).sort(function (a, b) { return a - b; });
        if (hipIds.join(",") !== "1,7") errs.push("M2 hip-yaw mirror pair expected [1,7], got " + JSON.stringify(hipIds));
        var hipDis1 = P3D.buildRotationArcs(suspSc, suspFrHip, suspPoseHip, isoCam420, [1]).map(function (a) { return a.id; });
        if (hipDis1.join(",") !== "7") errs.push("M2 hip-yaw dis1 expected [7], got " + JSON.stringify(hipDis1));

        // 新回归 #1: 夹爪几何（resolveGripper 单调递增、左右镜像、手掌基不随夹爪偏转、腕心静止无钩子 + SJ-19/SJ-20）
        var gripSc = P3D.buildScene(previewsMap["CP-GRIPPERS-SYNC"]);
        var gripCam = P3D.buildCamera(gripSc, 420, 260, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
        var frStage = P3D.interpolateFrame(gripSc, 1.0);
        var poseStage = P3D.resolvePose(gripSc, frStage);
        var stageTrails = P3D.buildTrails(gripSc, frStage, poseStage, gripCam, []);
        var stageArcs = P3D.buildRotationArcs(gripSc, frStage, poseStage, gripCam, []);
        if (stageTrails.length !== 2 || !stageTrails[0].isClearanceOnly) errs.push("CP-GRIPPERS-SYNC staging should show 2 clearance wrist trails");
        if (stageArcs.length !== 0) errs.push("CP-GRIPPERS-SYNC staging should show 0 gripper arcs");

        var frOpenStart = P3D.interpolateFrame(gripSc, 2.6);
        var frOpenMid = P3D.interpolateFrame(gripSc, 3.8);
        var frOpenEnd = P3D.interpolateFrame(gripSc, 5.1);
        var frOpenHold = P3D.interpolateFrame(gripSc, 5.35);
        var poseStart = P3D.resolvePose(gripSc, frOpenStart);
        var poseMid = P3D.resolvePose(gripSc, frOpenMid);
        var poseEnd = P3D.resolvePose(gripSc, frOpenEnd);
        var poseHold = P3D.resolvePose(gripSc, frOpenHold);

        // 准备完成(2.6s)到首次张开完成(5.1s)：左右手掌基均严格不变、双腕心无额外位移（彻底消除 15.5mm 小钩子）
        var rhStart = poseStart.rightHand, rhEnd = poseEnd.rightHand;
        var lhStart = poseStart.leftHand, lhEnd = poseEnd.leftHand;
        if (!rhStart || !rhEnd || !lhStart || !lhEnd) {
            errs.push("missing rightHand/leftHand in CP-GRIPPERS-SYNC");
        } else {
            if (P3D.vDist(rhStart.basis.up, rhEnd.basis.up) > 1e-6 || P3D.vDist(rhStart.basis.forward, rhEnd.basis.forward) > 1e-6) {
                errs.push("rightHand basis tilted with gripper angle");
            }
            if (P3D.vDist(lhStart.basis.up, lhEnd.basis.up) > 1e-6 || P3D.vDist(lhStart.basis.forward, lhEnd.basis.forward) > 1e-6) {
                errs.push("leftHand basis tilted with gripper angle");
            }
            if (P3D.vDist(P3D.trailPoint(frOpenStart, "19"), P3D.trailPoint(frOpenEnd, "19")) > 1e-6) {
                errs.push("wrist trailPoint(19) drifted during gripper-only opening");
            }
            if (P3D.vDist(P3D.trailPoint(frOpenStart, "20"), P3D.trailPoint(frOpenEnd, "20")) > 1e-6) {
                errs.push("wrist trailPoint(20) drifted during gripper-only opening");
            }
            // 0 -> 10 -> 20 -> 30° 指尖间距单调增大；右外爪向 +X 远离身体、右内爪向 -X 靠近身体；左外爪向 -X 远离身体、左内爪向 +X 靠近身体
            var prevGap = -1;
            var prevROutX = -Infinity, prevRInX = Infinity;
            var prevLOutX = Infinity, prevLInX = -Infinity;
            var testDegs = [0, 10, 20, 30];
            for (var td = 0; td < testDegs.length; td++) {
                var gr = P3D.resolveGripper(poseMid.rightHand, testDegs[td]);
                var gl = P3D.resolveGripper(poseMid.leftHand, testDegs[td]);
                if (!(gr.tipGap > prevGap + 1e-4)) errs.push("right gripper tipGap not monotonic at " + testDegs[td]);
                if (Math.abs(gr.tipGap - gl.tipGap) > 1e-4) errs.push("left/right gripper tipGap not symmetric at " + testDegs[td]);
                if (!(gr.outerTip[0] > prevROutX)) errs.push("right outer claw did not move away (+X) at " + testDegs[td]);
                if (!(gr.innerTip[0] < prevRInX)) errs.push("right inner claw did not move inward (-X) at " + testDegs[td]);
                if (!(gl.outerTip[0] < prevLOutX)) errs.push("left outer claw did not move away (-X) at " + testDegs[td]);
                if (!(gl.innerTip[0] > prevLInX)) errs.push("left inner claw did not move inward (+X) at " + testDegs[td]);
                prevGap = gr.tipGap;
                prevROutX = gr.outerTip[0]; prevRInX = gr.innerTip[0];
                prevLOutX = gl.outerTip[0]; prevLInX = gl.innerTip[0];
            }
        }
        // 开合阶段：隐藏腕心轨迹，展示双爪镜像开合弧 [19,20]；闭合阶段箭头与张开阶段反向；到位保持时弧仍在且箭头隐藏
        var openTrails = P3D.buildTrails(gripSc, frOpenMid, poseMid, gripCam, []);
        var openArcs = P3D.buildRotationArcs(gripSc, frOpenMid, poseMid, gripCam, []);
        var openArcIds = openArcs.map(function (a) { return a.id; }).sort(function (a, b) { return a - b; });
        if (openTrails.length !== 0) errs.push("CP-GRIPPERS-SYNC opening phase should hide wrist trails, got " + openTrails.length);
        if (openArcIds.join(",") !== "19,20") errs.push("CP-GRIPPERS-SYNC opening phase expected arcs [19,20], got " + JSON.stringify(openArcIds));
        var openVecs = {};
        for (var oa = 0; oa < openArcs.length; oa++) {
            if (!openArcs[oa].isGripper || !openArcs[oa].dirArrow) errs.push("gripper arc missing live dirArrow during opening J" + openArcs[oa].id);
            else {
                var daO = openArcs[oa].dirArrow;
                openVecs[openArcs[oa].id] = [daO[0][0] - 0.5 * (daO[1][0] + daO[2][0]), daO[0][1] - 0.5 * (daO[1][1] + daO[2][1])];
            }
        }
        var frCloseMid = P3D.interpolateFrame(gripSc, 6.8);
        var closeArcs = P3D.buildRotationArcs(gripSc, frCloseMid, P3D.resolvePose(gripSc, frCloseMid), gripCam, []);
        if (closeArcs.length !== 2) errs.push("CP-GRIPPERS-SYNC closing phase expected 2 gripper arcs, got " + closeArcs.length);
        for (var ca = 0; ca < closeArcs.length; ca++) {
            var daC = closeArcs[ca].dirArrow;
            if (!daC) errs.push("gripper arc missing live dirArrow during closing J" + closeArcs[ca].id);
            else if (openVecs[closeArcs[ca].id]) {
                var cv = [daC[0][0] - 0.5 * (daC[1][0] + daC[2][0]), daC[0][1] - 0.5 * (daC[1][1] + daC[2][1])];
                var ov = openVecs[closeArcs[ca].id];
                if (cv[0] * ov[0] + cv[1] * ov[1] >= 0) errs.push("closing gripper arrow did not reverse vs opening for J" + closeArcs[ca].id);
            }
        }
        var holdArcs = P3D.buildRotationArcs(gripSc, frOpenHold, poseHold, gripCam, []);
        if (holdArcs.length !== 2) errs.push("hold phase should still show 2 gripper arcs, got " + holdArcs.length);
        for (var ha = 0; ha < holdArcs.length; ha++) {
            if (holdArcs[ha].dirArrow !== null) errs.push("gripper arc should hide dirArrow during hold phase");
        }

        // SJ-19 / SJ-20 单爪用例：腕心静止无空间轨迹，仅显示对应单爪横向开合弧
        var sj19Sc = P3D.buildScene(previewsMap["SJ-19"]);
        var sj19Fr = P3D.interpolateFrame(sj19Sc, 1.0);
        var sj19Pose = P3D.resolvePose(sj19Sc, sj19Fr);
        var sj19Cam = P3D.buildCamera(sj19Sc, 420, 260, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
        if (P3D.buildTrails(sj19Sc, sj19Fr, sj19Pose, sj19Cam, []).length !== 0) errs.push("SJ-19 should have 0 wrist trails");
        var sj19Arcs = P3D.buildRotationArcs(sj19Sc, sj19Fr, sj19Pose, sj19Cam, []);
        if (sj19Arcs.length !== 1 || sj19Arcs[0].id !== 19 || !sj19Arcs[0].isGripper) errs.push("SJ-19 expected single gripper arc 19");

        var sj20Sc = P3D.buildScene(previewsMap["SJ-20"]);
        var sj20Fr = P3D.interpolateFrame(sj20Sc, 1.0);
        var sj20Pose = P3D.resolvePose(sj20Sc, sj20Fr);
        var sj20Cam = P3D.buildCamera(sj20Sc, 420, 260, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
        if (P3D.buildTrails(sj20Sc, sj20Fr, sj20Pose, sj20Cam, []).length !== 0) errs.push("SJ-20 should have 0 wrist trails");
        var sj20Arcs = P3D.buildRotationArcs(sj20Sc, sj20Fr, sj20Pose, sj20Cam, []);
        if (sj20Arcs.length !== 1 || sj20Arcs[0].id !== 20 || !sj20Arcs[0].isGripper) errs.push("SJ-20 expected single gripper arc 20");

        // 新回归 #3: 阶段算法精确左闭右开边界（含 2.5999995s 不提前切段 + 分离 overallPct 与 phasePct + 空阶段兜底）
        var p0 = P3D.phaseInfoAt(gripSc, 0.0);
        var pPre26 = P3D.phaseInfoAt(gripSc, 2.5999995);
        var p26 = P3D.phaseInfoAt(gripSc, 2.6);
        var p51 = P3D.phaseInfoAt(gripSc, 5.1);
        var p56 = P3D.phaseInfoAt(gripSc, 5.6);
        var pEnd = P3D.phaseInfoAt(gripSc, gripSc.durationSec);
        if (p0.total !== 6 || p0.index !== 0 || p0.phasePct !== 0 || p0.isHolding) errs.push("phase@0 wrong: " + JSON.stringify(p0));
        if (pPre26.index !== 0) errs.push("M2 phase@2.5999995 should still be phase 0: " + JSON.stringify(pPre26));
        if (p26.index !== 1 || p26.phasePct !== 0 || p26.isHolding) errs.push("phase@2.6 boundary wrong: " + JSON.stringify(p26));
        if (p51.index !== 1 || p51.phasePct !== 100 || !p51.isHolding) errs.push("phase@5.1 hold wrong: " + JSON.stringify(p51));
        if (p56.index !== 2 || p56.phasePct !== 0 || p56.isHolding) errs.push("phase@5.6 boundary wrong: " + JSON.stringify(p56));
        if (pEnd.index !== 5 || pEnd.overallPct !== 100) errs.push("phase@end wrong: " + JSON.stringify(pEnd));
        var noPhaseSc = P3D.buildScene({ caseId: "NO-PHASE", durationSec: 4.0, frames: previewsMap["SJ-19"].frames, phases: [] });
        var pNone = P3D.phaseInfoAt(noPhaseSc, 2.0);
        if (pNone.total !== 0 || pNone.index !== -1 || pNone.overallPct !== 50) errs.push("empty phase fallback wrong: " + JSON.stringify(pNone));

        // R4: 俯视下胸前接口、正视下三镜头与两条 U 形线排序校验
        var topCam = P3D.buildCamera(headSc, 420, 260, P3D.VIEW_PRESETS.top.yaw, P3D.VIEW_PRESETS.top.pitch, 1.0);
        var topGeom = P3D.buildRobotGeometry(headPose, topCam, palDark, false, "high");
        var maxTorsoFrontIdx = -1, recessIdx = -1, barLowIdx = -1, barHighIdx = -1;
        for (var gi = 0; gi < topGeom.faces.length; gi++) {
            var it = topGeom.faces[gi];
            if (it.partId === 20 && it.wCenter && it.wCenter[2] > 0.02 && it.wCenter[1] >= 0.08 && it.wCenter[1] <= 0.285) {
                if (gi > maxTorsoFrontIdx) maxTorsoFrontIdx = gi;
            }
            if (it.partId === 21 && it.faceId === 0) recessIdx = gi;
            if (it.partId === 21 && it.faceId === 3) barHighIdx = gi;
            if (it.partId === 21 && it.faceId === 4) barLowIdx = gi;
        }
        if (recessIdx < 0 || barHighIdx < 0 || barLowIdx < 0) {
            errs.push("R4 chest details missing in top view");
        } else {
            if (!(recessIdx > maxTorsoFrontIdx)) errs.push("R4 chest recess covered by torso in top view");
            if (!(barHighIdx > recessIdx && barLowIdx > recessIdx)) errs.push("R4 chest port bars covered by recess bay in top view");
        }
        var frontHeadGeom = P3D.buildRobotGeometry(headPose, P3D.buildCamera(headSc, 420, 260, 0, 0.07, 1.0), palDark, false, "high");
        var lensCnt = 0, uLineCnt = 0;
        for (var fg = 0; fg < frontHeadGeom.faces.length; fg++) {
            if (frontHeadGeom.faces[fg].kind === "lens") lensCnt++;
            if (frontHeadGeom.faces[fg].kind === "polyline") uLineCnt++;
        }
        if (lensCnt !== 3) errs.push("R4 expected 3 visor lenses in front view, got " + lensCnt);
        if (uLineCnt !== 2) errs.push("R4 expected 2 thigh U-lines in front view, got " + uLineCnt);
        if (topGeom.overlays && topGeom.overlays.length > 0) errs.push("R4 overlays should be merged into main depth-sorted faces");

        // R5: 小腿护甲到踝部机械轴到脚背罩 Y 向连续无断开
        var sqSc = P3D.buildScene(previewsMap["CP-LEGS-SQUAT-STAND"]);
        var sqFr = P3D.interpolateFrame(sqSc, 0);
        var sqPose = P3D.resolvePose(sqSc, sqFr);
        var isoSqCam = P3D.buildCamera(sqSc, 420, 260, P3D.VIEW_PRESETS.iso.yaw, P3D.VIEW_PRESETS.iso.pitch, 1.0);
        var sqGeom = P3D.buildRobotGeometry(sqPose, isoSqCam, palDark, false, "high");
        function _yRange(partId) {
            var mn = Infinity, mx = -Infinity;
            for (var k = 0; k < sqGeom.faces.length; k++) {
                var f = sqGeom.faces[k];
                if (f.partId === partId && f.wCenter) {
                    if (f.wCenter[1] < mn) mn = f.wCenter[1];
                    if (f.wCenter[1] > mx) mx = f.wCenter[1];
                }
            }
            return [mn, mx];
        }
        var shinY = _yRange(73), ankY = _yRange(74), instY = _yRange(77);
        if (!(ankY[1] >= shinY[0] - 0.001)) errs.push("R5 gap between left shin and ankle shaft: shinMin=" + shinY[0] + " ankMax=" + ankY[1]);
        if (!(instY[1] >= ankY[0] - 0.001)) errs.push("R5 gap between left ankle shaft and instep: ankMin=" + ankY[0] + " instMax=" + instY[1]);

        // 平地双足落地锚定回归：CP-LEGS-SQUAT-STAND 与 CP-LEGS-SWAY-STAND 全程双足贴地、上半身随骨盆下蹲/横移
        if (sqSc.groundAnchored !== true || sqSc.groundBodyMotion !== true) errs.push("CP-LEGS-SQUAT-STAND should enable groundAnchored & groundBodyMotion");
        for (var sqi = 0; sqi < sqSc.frames.length; sqi++) {
            var sf = sqSc.frames[sqi];
            if (P3D.vDist(sqFr.e["6"], sf.e["6"]) > 0.003 || P3D.vDist(sqFr.e["12"], sf.e["12"]) > 0.003) {
                errs.push("CP-LEGS-SQUAT-STAND foot drifted >3mm at frame " + sqi);
                break;
            }
            if (Math.abs(Math.min(sqFr.e["6"][1], sqFr.e["12"][1]) - Math.min(sf.e["6"][1], sf.e["12"][1])) > 0.0005) {
                errs.push("CP-LEGS-SQUAT-STAND planted foot Y drifted at frame " + sqi);
                break;
            }
        }
        var sqFrLow = P3D.interpolateFrame(sqSc, 6.8);
        var sqPoseLow = P3D.resolvePose(sqSc, sqFrLow);
        var sqGeomLow = P3D.buildRobotGeometry(sqPoseLow, isoSqCam, palDark, false, "high");
        function _avgPartCoord(geomObj, partId, axisIdx) {
            var sum = 0, cnt = 0;
            for (var k = 0; k < geomObj.faces.length; k++) {
                var f = geomObj.faces[k];
                if (f.partId === partId && f.wCenter) { sum += f.wCenter[axisIdx]; cnt++; }
            }
            return cnt ? (sum / cnt) : NaN;
        }
        var torsoY0 = _avgPartCoord(sqGeom, 20, 1);
        var torsoYLow = _avgPartCoord(sqGeomLow, 20, 1);
        if (!(torsoY0 - torsoYLow >= 0.050)) errs.push("CP-LEGS-SQUAT-STAND torso did not squat down >=5cm: dy=" + (torsoY0 - torsoYLow));
        if (!(sqFr.j[21][1] - sqFrLow.j[21][1] >= 0.050)) errs.push("CP-LEGS-SQUAT-STAND head did not squat down >=5cm");
        var sqTrails = P3D.buildTrails(sqSc, sqFrLow, sqPoseLow, isoSqCam, []);
        var sqArcs = P3D.buildRotationArcs(sqSc, sqFrLow, sqPoseLow, isoSqCam, []);
        if (sqTrails.length !== 1 || sqTrails[0].id !== "root" || !sqTrails[0].isOverlayTrail) {
            errs.push("CP-LEGS-SQUAT-STAND should show single pelvis root trail, got " + JSON.stringify(sqTrails.map(function (t) { return t.id; })));
        }
        if (sqArcs.length !== 0) errs.push("CP-LEGS-SQUAT-STAND should suppress leg arcs, got " + sqArcs.length);

        var swSc = P3D.buildScene(previewsMap["CP-LEGS-SWAY-STAND"]);
        if (swSc.groundAnchored !== true || swSc.groundBodyMotion !== true) errs.push("CP-LEGS-SWAY-STAND should enable groundAnchored & groundBodyMotion");
        var swCam = P3D.buildCamera(swSc, 420, 260, P3D.VIEW_PRESETS.front.yaw, P3D.VIEW_PRESETS.front.pitch, 1.0);
        var swFr0 = P3D.interpolateFrame(swSc, 0.0);
        var swMinY0 = Math.min(swFr0.e["6"][1], swFr0.e["12"][1]);
        for (var swi = 0; swi < swSc.frames.length; swi++) {
            var swf = swSc.frames[swi];
            if (P3D.vDist(swFr0.e["6"], swf.e["6"]) > 0.004 || P3D.vDist(swFr0.e["12"], swf.e["12"]) > 0.004) {
                errs.push("CP-LEGS-SWAY-STAND foot drifted >4mm at frame " + swi);
                break;
            }
            if (Math.abs(swMinY0 - Math.min(swf.e["6"][1], swf.e["12"][1])) > 0.0005) {
                errs.push("CP-LEGS-SWAY-STAND planted foot Y drifted at frame " + swi);
                break;
            }
        }
        var swFrPos = P3D.interpolateFrame(swSc, 2.3);
        var swFrNeg = P3D.interpolateFrame(swSc, 7.4);
        var swGeomPos = P3D.buildRobotGeometry(P3D.resolvePose(swSc, swFrPos), swCam, palDark, false, "high");
        var swGeomNeg = P3D.buildRobotGeometry(P3D.resolvePose(swSc, swFrNeg), swCam, palDark, false, "high");
        var torsoXPos = _avgPartCoord(swGeomPos, 20, 0);
        var torsoXNeg = _avgPartCoord(swGeomNeg, 20, 0);
        if (!(Math.abs(torsoXPos - torsoXNeg) >= 0.095) || !(torsoXPos * torsoXNeg < 0)) {
            errs.push("CP-LEGS-SWAY-STAND torso did not sway symmetrically >=9.5cm: pos=" + torsoXPos + " neg=" + torsoXNeg);
        }
        var swTrails = P3D.buildTrails(swSc, swFrPos, P3D.resolvePose(swSc, swFrPos), swCam, []);
        var swArcs = P3D.buildRotationArcs(swSc, swFrPos, P3D.resolvePose(swSc, swFrPos), swCam, []);
        if (swTrails.length !== 1 || swTrails[0].id !== "root" || !swTrails[0].isOverlayTrail) {
            errs.push("CP-LEGS-SWAY-STAND should show single pelvis root trail, got " + JSON.stringify(swTrails.map(function (t) { return t.id; })));
        }
        if (swArcs.length !== 0) errs.push("CP-LEGS-SWAY-STAND should suppress leg arcs, got " + swArcs.length);
        // 新版合并站立用例 CP-LEGS-STAND-FULL：深蹲+侧摆全程落地锚定，骨盆同时呈现垂直下蹲与左右横移
        var stSc = P3D.buildScene(previewsMap["CP-LEGS-STAND-FULL"]);
        if (!stSc.groundAnchored || !stSc.groundBodyMotion) errs.push("CP-LEGS-STAND-FULL must enable groundAnchored & groundBodyMotion");
        var stFr0 = stSc.frames[0];
        var stMinY0 = Math.min(stFr0.e["6"][1], stFr0.e["12"][1]);
        var stMinPelvisY = 1e9, stMaxPelvisX = -1e9, stMinPelvisX = 1e9;
        for (var sti = 0; sti < stSc.frames.length; sti++) {
            var stf = stSc.frames[sti];
            if (P3D.vDist(stFr0.e["6"], stf.e["6"]) > 0.004 || P3D.vDist(stFr0.e["12"], stf.e["12"]) > 0.004) {
                errs.push("CP-LEGS-STAND-FULL foot drifted >4mm at frame " + sti);
                break;
            }
            if (Math.abs(stMinY0 - Math.min(stf.e["6"][1], stf.e["12"][1])) > 0.0005) {
                errs.push("CP-LEGS-STAND-FULL planted foot Y drifted at frame " + sti);
                break;
            }
            if (stf.root[1] < stMinPelvisY) stMinPelvisY = stf.root[1];
            if (stf.root[0] > stMaxPelvisX) stMaxPelvisX = stf.root[0];
            if (stf.root[0] < stMinPelvisX) stMinPelvisX = stf.root[0];
        }
        if (!(stFr0.root[1] - stMinPelvisY >= 0.05)) errs.push("CP-LEGS-STAND-FULL pelvis squat drop <5cm: " + (stFr0.root[1] - stMinPelvisY));
        if (!(stMaxPelvisX - stMinPelvisX >= 0.095)) errs.push("CP-LEGS-STAND-FULL pelvis sway span <9.5cm: " + (stMaxPelvisX - stMinPelvisX));
        // 对照：悬空腿用例不启用平地落地锚定，骨盆固定在 [0,0,0]
        if (suspSc.groundAnchored !== false || suspSc.groundBodyMotion !== false) errs.push("CP-LEGS-SUSPENDED-FULL must not be groundAnchored");
        if (P3D.vLen(suspFrHip.root) > 1e-8) errs.push("CP-LEGS-SUSPENDED-FULL pelvis root must remain [0,0,0]");

        return errs;
    }
}
'''.encode("utf-8"), QUrl.fromLocalFile(str(ROOT / "qml/components/_preview_probe.qml")))
    probe = probe_comp.create(mp_view.rootContext())
    assert probe is not None, probe_comp.errorString()

    spec_errs = probe.verifyJointSpecs(json.dumps(joint_map)).toVariant()
    assert not spec_errs, f"JOINT_SPECS 与 joint-map.json 不一致: {spec_errs}"
    edge_errs = probe.auditEdgeInputs().toVariant()
    assert not edge_errs, f"边缘输入校验失败: {edge_errs}"
    reg_errs = probe.auditReviewRegressions(previews).toVariant()
    assert not reg_errs, f"复核项回归校验失败: {reg_errs}"

    widths = [300, 390, 510]
    heights = [160, 260, 360]
    for cid, prev in previews.items():
        dis = [14] if cid == "CP-ARM-RIGHT-NO-ABD" else []
        res = probe.auditCase(prev, dis, widths, heights).toVariant()
        assert res["ok"], f"{cid} 几何/动线校验失败: {res['errs']}"
        if cid == "SJ-21":
            assert res["headRotDeltaMax"] >= 10.0, f"SJ-21 头部偏航应明显旋转面罩，实测 {res['headRotDeltaMax']}"
            assert res["arcs"] >= 1, f"SJ-21 头顶位移为 0 时必须存在关节旋转弧，实测 {res['arcs']}"
        if cid == "CP-ARMS-FULL":
            assert res["trails"] >= 2 and res["arcs"] == 0, f"CP-ARMS-FULL 应呈现双腕轨迹且不画冗余肩肘弧: {res}"
        if cid == "CP-LEGS-SUSPENDED-FULL":
            assert res["trails"] >= 2, f"{cid} 应呈现双足末端轨迹: {res}"
        assert res["faces"] >= 100, f"{cid} 实体面片数异常偏少: {res['faces']}"

    # 2) QML 离屏真实绘制、Canvas.painted 同步校验、尺寸响应、双主题与真实事件交互回归
    from PySide6.QtCore import QEventLoop, QPointF, QTimer
    from PySide6.QtGui import QWheelEvent

    canvas_obj = mp.findChild(QObject, "motionPreviewCanvas")
    stage_obj = mp.findChild(QObject, "motionPreviewStage")
    track_obj = mp.findChild(QObject, "motionTimelineTrack")
    play_btn = mp.findChild(QObject, "motionPlayBtn")
    assert canvas_obj is not None and stage_obj is not None and track_obj is not None and play_btn is not None

    painted_events = [0]
    def _on_painted():
        painted_events[0] += 1
    canvas_obj.painted.connect(_on_painted)

    def _wait_for_paint(prev_count, timeout_ms=800):
        deadline = time.perf_counter() + timeout_ms / 1000.0
        while painted_events[0] <= prev_count and time.perf_counter() < deadline:
            app.processEvents()
            if painted_events[0] <= prev_count:
                QTest.qWait(2)
        assert painted_events[0] > prev_count, f"Canvas.painted 未在 {timeout_ms}ms 内触发 (count={painted_events[0]})"

    # 宽窄布局（340/420/520px）双主题 + 长阶段名 + 缩放浮标非黑校验 + 初始默认状态（simTime=0, showTrails=True, showLabels=False）
    for theme_name in ("light", "dark"):
        palette.set_theme(theme_name)
        for stage_w, stage_h in ((340, 160), (420, 260), (520, 340)):
            c0 = painted_events[0]
            mp_view.resize(stage_w, stage_h + 460)
            mp.setProperty("stageHeight", stage_h)
            mp.setProperty("preview", previews["CP-LEGS-SUSPENDED-FULL"] if stage_w == 340 else previews["CP-ARMS-FULL"])
            mp.setProperty("disabledJoints", [])
            _wait_for_paint(c0)
            QTest.qWait(30)
            assert abs(float(mp.property("simTime"))) < 0.25, "新用例应从 t=0 开始播放"
            assert mp.property("showTrails") is True and mp.property("showLabels") is False
            stats = mp.property("lastRenderStats")
            if hasattr(stats, "toVariant"):
                stats = stats.toVariant()
            assert stats and stats.get("empty") is False, f"离屏 Canvas 未完成有效绘制 ({theme_name} {stage_w}x{stage_h}): {stats}"
            assert abs(float(stats.get("height", 0)) - stage_h) <= 2.0, f"绘制高度与目标展台不一致: {stats}"
            assert stats.get("faceCount", 0) >= 100 and stats.get("trailCount", 0) >= 2 and stats.get("labelCount", -1) == 0, stats
            for ctrl_name in ("motionPlayBtn", "motionSpeedUpBtn", "motionZoomInBtn", "motionExpandBtn", "motionViewTopBtn", "motionTrailsBtn", "motionLabelsBtn", "motionPhaseBanner"):
                ctrl_obj = mp.findChild(QObject, ctrl_name)
                assert ctrl_obj is not None, f"缺少控件 {ctrl_name}"
                br = ctrl_obj.mapToItem(mp, QPointF(ctrl_obj.width(), ctrl_obj.height()))
                assert br.x() <= float(mp.width()) + 1.0, f"{ctrl_name} 在 {theme_name} {stage_w}px 下发生水平溢出: right={br.x()} > {mp.width()}"

    # 缩放浮标 QML 配色校验（浅色模式下不得退化为纯黑 #000000）
    palette.set_theme("light")
    mp.setProperty("preview", previews["CP-ARMS-FULL"])
    mp.zoomBy(1.25)
    QTest.qWait(30)
    zbadge = mp.findChild(QObject, "motionZoomBadge")
    assert zbadge is not None and zbadge.isVisible()
    zb_col = zbadge.property("color")
    assert zb_col.red() > 200 and zb_col.green() > 200 and zb_col.blue() > 200 and zb_col.alpha() > 200, f"浅色主题缩放浮标背景不应发黑: {zb_col}"
    mp.resetZoom()
    QTest.qWait(20)

    # 轨迹 / 标签双开关 4 种组合（暂停状态下真点击触发重绘 + 隔离红叉常驻 + 图例联动）
    mp.setProperty("playing", False)
    mp.setProperty("disabledJoints", [14])
    QTest.qWait(25)
    trails_btn = mp.findChild(QObject, "motionTrailsBtn")
    labels_btn = mp.findChild(QObject, "motionLabelsBtn")
    trail_legend = mp.findChild(QObject, "motionTrailLegend")
    assert trails_btn is not None and labels_btn is not None and trail_legend is not None

    def _stats_now():
        s = mp.property("lastRenderStats")
        return s.toVariant() if hasattr(s, "toVariant") else s

    # (True, False) 默认态
    st_tf = _stats_now()
    assert st_tf["trailCount"] >= 2 and st_tf["labelCount"] == 0 and st_tf["disabledNodeCount"] == 1 and trail_legend.isVisible()

    # -> (True, True) 点击开启标签
    c_lb1 = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, labels_btn.mapToScene(QPointF(labels_btn.width() * 0.5, labels_btn.height() * 0.5)).toPoint())
    _wait_for_paint(c_lb1)
    st_tt = _stats_now()
    assert mp.property("showLabels") is True and st_tt["trailCount"] >= 2 and st_tt["labelCount"] > 0 and st_tt["disabledNodeCount"] == 1

    # -> (False, True) 点击关闭轨迹
    c_tr1 = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, trails_btn.mapToScene(QPointF(trails_btn.width() * 0.5, trails_btn.height() * 0.5)).toPoint())
    _wait_for_paint(c_tr1)
    st_ft = _stats_now()
    assert mp.property("showTrails") is False and st_ft["trailCount"] == 0 and st_ft["arcCount"] == 0 and st_ft["labelCount"] > 0 and st_ft["disabledNodeCount"] == 1
    assert not trail_legend.isVisible(), "关闭轨迹时图例中末端轨迹项应同步隐藏"

    # -> (False, False) 点击关闭标签（隔离红叉仍保留）
    c_lb2 = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, labels_btn.mapToScene(QPointF(labels_btn.width() * 0.5, labels_btn.height() * 0.5)).toPoint())
    _wait_for_paint(c_lb2)
    st_ff = _stats_now()
    assert mp.property("showLabels") is False and st_ff["trailCount"] == 0 and st_ff["labelCount"] == 0 and st_ff["disabledNodeCount"] == 1

    # 切用例保持开关选择，再恢复 (True, False)
    mp.setProperty("preview", previews["CP-GRIPPERS-SYNC"])
    QTest.qWait(30)
    assert mp.property("showTrails") is False and mp.property("showLabels") is False, "切换用例应保留用户开关偏好"
    c_tr2 = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, trails_btn.mapToScene(QPointF(trails_btn.width() * 0.5, trails_btn.height() * 0.5)).toPoint())
    _wait_for_paint(c_tr2)
    assert mp.property("showTrails") is True
    mp.setProperty("preview", previews["CP-ARMS-FULL"])
    mp.setProperty("disabledJoints", [])
    QTest.qWait(30)

    # 真实鼠标事件：按下 -> 拖动 -> 释放（验证 dragging 降质与释放恢复 + viewName=="free" + painted 触发）
    mp.setProperty("playing", False)
    QTest.qWait(30)
    stage_pos = stage_obj.mapToScene(QPointF(stage_obj.width() * 0.5, stage_obj.height() * 0.5)).toPoint()
    yaw_before = float(mp.property("camYaw"))
    pitch_before = float(mp.property("camPitch"))
    c_drag = painted_events[0]
    QTest.mousePress(mp_view, Qt.LeftButton, Qt.NoModifier, stage_pos)
    QTest.qWait(20)
    assert mp.property("dragging") is True, "鼠标按下展台应进入 dragging 状态"
    QTest.mouseMove(mp_view, QPoint(stage_pos.x() + 40, stage_pos.y() + 18))
    _wait_for_paint(c_drag)
    assert mp.property("viewName") == "free"
    assert float(mp.property("camYaw")) < yaw_before - 0.1
    assert abs(float(mp.property("camPitch")) - pitch_before) > 0.05
    c_rel = painted_events[0]
    QTest.mouseRelease(mp_view, Qt.LeftButton, Qt.NoModifier, QPoint(stage_pos.x() + 40, stage_pos.y() + 18))
    _wait_for_paint(c_rel)
    assert mp.property("dragging") is False, "鼠标释放后应恢复高精度渲染状态"

    # 真实滚轮事件：无 Ctrl 不拦截（直接校验 isAccepted() == False，留给外层 ScrollView 滚动），按 Ctrl 才接收并缩放
    z0 = float(mp.property("camZoom"))
    ev_plain = QWheelEvent(QPointF(stage_pos), QPointF(stage_pos), QPoint(0, 0), QPoint(0, 120),
                           Qt.NoButton, Qt.NoModifier, Qt.NoScrollPhase, False)
    app.sendEvent(mp_view, ev_plain)
    QTest.qWait(20)
    assert ev_plain.isAccepted() is False, "无 Ctrl 滚轮事件不应被画布消费"
    assert abs(float(mp.property("camZoom")) - z0) < 1e-4, "无 Ctrl 滚轮不得修改 camZoom"
    ev_ctrl = QWheelEvent(QPointF(stage_pos), QPointF(stage_pos), QPoint(0, 0), QPoint(0, 120),
                          Qt.NoButton, Qt.ControlModifier, Qt.NoScrollPhase, False)
    c_zoom = painted_events[0]
    app.sendEvent(mp_view, ev_ctrl)
    _wait_for_paint(c_zoom)
    assert ev_ctrl.isAccepted() is True, "Ctrl+滚轮事件应被画布接收"
    assert float(mp.property("camZoom")) > z0 + 0.05, "Ctrl+滚轮应放大 camZoom"

    # 真实点击播放按钮与计时器推进 + 真实点击时间轴自动暂停并跳转
    t_before_play = float(mp.property("simTime"))
    play_pt = play_btn.mapToScene(QPointF(play_btn.width() * 0.5, play_btn.height() * 0.5)).toPoint()
    c_play = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, play_pt)
    assert mp.property("playing") is True
    play_deadline = time.perf_counter() + 0.5
    while time.perf_counter() < play_deadline:
        QTest.qWait(20)
        if float(mp.property("simTime")) != t_before_play and painted_events[0] > c_play:
            break
    assert float(mp.property("simTime")) != t_before_play and painted_events[0] > c_play, "计时器应推进 simTime 并触发绘制"

    track_pt = track_obj.mapToScene(QPointF(track_obj.width() * 0.75, track_obj.height() * 0.5)).toPoint()
    c_scrub = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, track_pt)
    _wait_for_paint(c_scrub)
    assert mp.property("playing") is False, "点击时间轴应自动暂停播放"
    dur = float(mp.property("durationSec"))
    assert abs(float(mp.property("simTime")) - dur * 0.75) < dur * 0.08, "点击时间轴 75% 应跳转至对应时间"

    # 倍速循环 & 时间轴精确端点 & 视角预设 & 缩放边界 & 复位 & 透视
    sp0 = float(mp.property("speed"))
    mp.cycleSpeed()
    assert float(mp.property("speed")) != sp0
    for _ in range(3):
        mp.cycleSpeed()
    assert abs(float(mp.property("speed")) - sp0) < 1e-6

    for frac in (0.0, 0.5, 1.0):
        c_f = painted_events[0]
        mp.setProperty("simTime", dur * frac)
        _wait_for_paint(c_f)
        assert abs(float(mp.property("simTime")) - dur * frac) < 1e-3

    for vname, exp_yaw in (("front", 0.0), ("side", 1.5707963), ("top", 0.0), ("iso", 0.52)):
        c_v = painted_events[0]
        mp.setView(vname)
        _wait_for_paint(c_v)
        assert mp.property("viewName") == vname
        assert abs(float(mp.property("camYaw")) - exp_yaw) < 1e-3, (vname, mp.property("camYaw"))

    mp.zoomBy(10.0)
    assert abs(float(mp.property("camZoom")) - 2.50) < 1e-4 and mp.property("canZoomIn") is False
    mp.zoomBy(0.1)
    assert abs(float(mp.property("camZoom")) - 0.60) < 1e-4 and mp.property("canZoomOut") is False

    # 双向倍速步进控件（- / 1.0x / +）真实点击校验
    spd_down = mp.findChild(QObject, "motionSpeedDownBtn")
    spd_val = mp.findChild(QObject, "motionSpeedResetBtn")
    spd_up = mp.findChild(QObject, "motionSpeedUpBtn")
    assert spd_down is not None and spd_val is not None and spd_up is not None
    mp.resetSpeed()
    assert abs(float(mp.property("speed")) - 1.0) < 1e-4
    for _ in range(4):
        pt = spd_down.mapToScene(QPointF(spd_down.width() * 0.5, spd_down.height() * 0.5)).toPoint()
        QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, pt)
        QTest.qWait(15)
    assert abs(float(mp.property("speed")) - 0.25) < 1e-4 and mp.property("canSlowDown") is False
    for _ in range(6):
        pt = spd_up.mapToScene(QPointF(spd_up.width() * 0.5, spd_up.height() * 0.5)).toPoint()
        QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, pt)
        QTest.qWait(15)
    assert abs(float(mp.property("speed")) - 2.5) < 1e-4 and mp.property("canSpeedUp") is False
    pt_sr = spd_val.mapToScene(QPointF(spd_val.width() * 0.5, spd_val.height() * 0.5)).toPoint()
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, pt_sr)
    QTest.qWait(15)
    assert abs(float(mp.property("speed")) - 1.0) < 1e-4, "点击中间倍率应恢复 1.0x"

    # 工具栏显式缩放控件（- / 100% / +）真实点击校验
    zm_out = mp.findChild(QObject, "motionZoomOutBtn")
    zm_val = mp.findChild(QObject, "motionZoomResetBtn")
    zm_in = mp.findChild(QObject, "motionZoomInBtn")
    assert zm_out is not None and zm_val is not None and zm_in is not None
    mp.resetZoom()
    c_zi = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, zm_in.mapToScene(QPointF(zm_in.width() * 0.5, zm_in.height() * 0.5)).toPoint())
    _wait_for_paint(c_zi)
    assert float(mp.property("camZoom")) > 1.15
    c_zr = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, zm_val.mapToScene(QPointF(zm_val.width() * 0.5, zm_val.height() * 0.5)).toPoint())
    _wait_for_paint(c_zr)
    assert abs(float(mp.property("camZoom")) - 1.0) < 1e-4
    c_zo = painted_events[0]
    QTest.mouseClick(mp_view, Qt.LeftButton, Qt.NoModifier, zm_out.mapToScene(QPointF(zm_out.width() * 0.5, zm_out.height() * 0.5)).toPoint())
    _wait_for_paint(c_zo)
    assert float(mp.property("camZoom")) < 0.95
    mp.resetZoom()

    # 稳定内容签名去重：用深拷贝同内容 preview 覆写时，不得重置已拖好的视角、缩放与时间
    mp.setView("side")
    mp.zoomBy(1.35)
    mp.setProperty("simTime", dur * 0.42)
    QTest.qWait(25)
    y_keep, p_keep, z_keep, t_keep = float(mp.property("camYaw")), float(mp.property("camPitch")), float(mp.property("camZoom")), float(mp.property("simTime"))
    mp.setProperty("preview", copy.deepcopy(previews["CP-ARMS-FULL"]))
    QTest.qWait(30)
    assert abs(float(mp.property("camYaw")) - y_keep) < 1e-4 and abs(float(mp.property("camPitch")) - p_keep) < 1e-4, "同内容 preview 刷新不得重置视角"
    assert abs(float(mp.property("camZoom")) - z_keep) < 1e-4 and abs(float(mp.property("simTime")) - t_keep) < 1e-4, "同内容 preview 刷新不得重置缩放或时间"

    saved_time = float(mp.property("simTime"))
    saved_speed = float(mp.property("speed"))
    mp.setView("side")
    mp.zoomBy(1.5)
    c_rst = painted_events[0]
    mp.resetView()
    _wait_for_paint(c_rst)
    assert mp.property("viewName") == "iso" and abs(float(mp.property("camZoom")) - 1.0) < 1e-4
    assert mp.property("playing") is False and abs(float(mp.property("simTime")) - saved_time) < 1e-4
    assert abs(float(mp.property("speed")) - saved_speed) < 1e-4

    c_xr = painted_events[0]
    mp.toggleXray()
    _wait_for_paint(c_xr)
    assert mp.property("xrayMode") is True
    c_xr2 = painted_events[0]
    mp.toggleXray()
    _wait_for_paint(c_xr2)
    assert mp.property("xrayMode") is False

    # 暂停状态下切换浅色/深色主题：通过 painted 信号与 lastRenderStats.themeMode 双重确认
    c_th1 = painted_events[0]
    palette.set_theme("dark")
    _wait_for_paint(c_th1)
    st_dark = mp.property("lastRenderStats")
    if hasattr(st_dark, "toVariant"):
        st_dark = st_dark.toVariant()
    assert st_dark.get("themeMode") == "dark", st_dark

    c_th2 = painted_events[0]
    palette.set_theme("light")
    _wait_for_paint(c_th2)
    st_light = mp.property("lastRenderStats")
    if hasattr(st_light, "toVariant"):
        st_light = st_light.toVariant()
    assert st_light.get("themeMode") == "light", st_light

    # 动态更新 disabledJoints：隔离优先，J14 不得再出现在 activeSummaryIds 中
    mp.setProperty("preview", previews["CP-ARMS-FULL"])
    mp.setProperty("disabledJoints", [14])
    QTest.qWait(50)
    act_ids = mp.property("activeSummaryIds")
    if hasattr(act_ids, "toVariant"):
        act_ids = act_ids.toVariant()
    assert 14 not in [int(x) for x in act_ids], f"已隔离 J14 不应重复显示在正常测试/净空标签中: {act_ids}"

    # 清空预演与重新加载
    mp.setProperty("preview", None)
    QTest.qWait(40)
    c_reload = painted_events[0]
    mp.setProperty("preview", previews["CP-LEGS-SUSPENDED-FULL"])
    mp.setProperty("disabledJoints", [])
    _wait_for_paint(c_reload)

    # 3) 真实 Canvas.painted 同步性能实测（默认态 showLabels=False 与开启标签态分别测量，断言完整帧 wall_p95 <= 25ms）
    mp.setProperty("playing", False)
    mp_view.resize(420, 720)
    mp.setProperty("stageHeight", 260)
    QTest.qWait(40)
    susp_dur = float(mp.property("durationSec"))

    def _run_perf_bench(labels_on):
        mp.setProperty("showTrails", True)
        mp.setProperty("showLabels", labels_on)
        QTest.qWait(25)
        for i in range(30):
            c_w = painted_events[0]
            mp.setProperty("simTime", susp_dur * ((i + 0.5) / 31.0))
            _wait_for_paint(c_w)
        js_ms, wall_ms = [], []
        bench_faces = 0
        paint_count_start = int(mp.property("paintCount"))
        for i in range(120):
            c_b = painted_events[0]
            t_start = time.perf_counter()
            mp.setProperty("simTime", susp_dur * ((i + 0.5) / 121.0))
            _wait_for_paint(c_b)
            wall_ms.append((time.perf_counter() - t_start) * 1000.0)
            st_now = mp.property("lastRenderStats")
            if hasattr(st_now, "toVariant"):
                st_now = st_now.toVariant()
            assert st_now and abs(float(st_now.get("height", 0)) - 260.0) <= 2.0, st_now
            js_ms.append(float(st_now["totalMs"]))
            bench_faces = int(st_now.get("faceCount", 0))
        paint_count_delta = int(mp.property("paintCount")) - paint_count_start
        assert paint_count_delta >= 120, f"应完成 120 次独立绘制，实际 {paint_count_delta}"
        js_ms.sort()
        wall_ms.sort()
        return js_ms[len(js_ms) // 2], js_ms[int(len(js_ms) * 0.95)], wall_ms[len(wall_ms) // 2], wall_ms[int(len(wall_ms) * 0.95)], bench_faces

    d_jp50, d_jp95, d_wp50, d_wp95, d_faces = _run_perf_bench(False)
    print(f"INFO: MotionPreview 3D software-backend perf [default labels=off] (120 painted frames, 420x260, CP-LEGS-SUSPENDED-FULL): "
          f"JS P50={d_jp50:.1f}ms P95={d_jp95:.1f}ms | Full-Frame P50={d_wp50:.1f}ms P95={d_wp95:.1f}ms | faces={d_faces}")
    assert d_wp95 <= 25.0, f"默认态软件后端完整帧 P95 超限: {d_wp95:.1f}ms > 25ms"

    l_jp50, l_jp95, l_wp50, l_wp95, l_faces = _run_perf_bench(True)
    print(f"INFO: MotionPreview 3D software-backend perf [labels=on] (120 painted frames, 420x260, CP-LEGS-SUSPENDED-FULL): "
          f"JS P50={l_jp50:.1f}ms P95={l_jp95:.1f}ms | Full-Frame P50={l_wp50:.1f}ms P95={l_wp95:.1f}ms | faces={l_faces}")
    assert l_wp95 <= 25.0, f"开启标签态软件后端完整帧 P95 超限: {l_wp95:.1f}ms > 25ms"
    mp.setProperty("showLabels", False)

    canvas_obj.painted.disconnect(_on_painted)
    probe.deleteLater()
    mp_view.close()
    mp_view.deleteLater()
    app.processEvents()

    # 4) 嵌套可滚动 ScrollView 真实鼠标多方向拖动 + 时间轴拖动防抢事件回归（模拟 MotionPage leftScroll）
    sv_view = QQuickWidget()
    sv_view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    sv_view.resize(400, 460)
    sv_view.engine().setOutputWarningsToStandardError(False)
    sv_view.engine().warnings.connect(lambda errs: mp_warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        sv_view.rootContext().setContextProperty(name, obj)
    sv_qml_path = ROOT / "qml/_scroll_motion_preview_test.qml"
    sv_qml_path.write_text('''
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "components"
Item {
    id: host
    property var prevData: null
    ScrollView {
        id: sv
        objectName: "nestedLeftScroll"
        anchors.fill: parent
        clip: true
        contentWidth: availableWidth
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
        ColumnLayout {
            width: sv.availableWidth
            spacing: 8
            MotionPreview {
                id: nestedMP
                objectName: "nestedMotionPreview"
                Layout.fillWidth: true
                preview: host.prevData
                stageHeight: 220
            }
            Rectangle { Layout.fillWidth: true; height: 420; color: "transparent" }
        }
    }
}
''', encoding="utf-8")
    try:
        sv_view.setSource(QUrl.fromLocalFile(str(sv_qml_path)))
        sv_view.show()
        sv_root = sv_view.rootObject()
        assert sv_root is not None, mp_warnings
        sv_root.setProperty("prevData", previews["CP-ARMS-FULL"])
        QTest.qWait(80)
        sv_obj = sv_root.findChild(QObject, "nestedLeftScroll")
        nmp = sv_root.findChild(QObject, "nestedMotionPreview")
        nstage = nmp.findChild(QObject, "motionPreviewStage")
        ntrack = nmp.findChild(QObject, "motionTimelineTrack")
        nflick = sv_obj.property("contentItem")
        assert float(nflick.property("contentHeight")) > float(sv_obj.height()) + 100.0, "测试容器必须处于可滚动状态"
        nmp.setProperty("playing", False)
        QTest.qWait(30)

        for label, dx, dy in (("horiz", 60, 0), ("vert", 0, 50), ("diag", 50, 40)):
            p0 = nstage.mapToScene(QPointF(nstage.width() * 0.5, nstage.height() * 0.5)).toPoint()
            y0, pit0 = float(nmp.property("camYaw")), float(nmp.property("camPitch"))
            cy0 = float(nflick.property("contentY"))
            pc0 = int(nmp.property("paintCount"))
            cc0 = int(nmp.property("dragCancelCount"))
            QTest.mousePress(sv_view, Qt.LeftButton, Qt.NoModifier, p0)
            QTest.qWait(10)
            assert nmp.property("dragging") is True, f"ScrollView({label}) 按下未进入 dragging"
            for step in range(1, 11):
                QTest.mouseMove(sv_view, QPoint(p0.x() + int(dx * step / 10), p0.y() + int(dy * step / 10)))
                QTest.qWait(8)
                assert nmp.property("dragging") is True, f"ScrollView({label}) 拖动中途被抢事件中断 step={step}"
            QTest.mouseRelease(sv_view, Qt.LeftButton, Qt.NoModifier, QPoint(p0.x() + dx, p0.y() + dy))
            QTest.qWait(25)
            assert int(nmp.property("dragCancelCount")) == cc0, f"ScrollView({label}) 触发了 onCanceled"
            assert nmp.property("viewName") == "free"
            assert abs(float(nflick.property("contentY")) - cy0) < 0.5, f"ScrollView({label}) contentY 被拖偏"
            assert int(nmp.property("paintCount")) > pc0, f"ScrollView({label}) 拖动未触发重绘"
            if dx > 0:
                assert float(nmp.property("camYaw")) < y0 - 0.1, f"ScrollView({label}) 向右拖动 camYaw 应递减"
            if dy > 0:
                assert float(nmp.property("camPitch")) > pit0 + 0.1, f"ScrollView({label}) 向下拖动 camPitch 应递增"

        # 滚动容器内时间轴斜向拖动防抢事件
        nmp.setProperty("playing", True)
        QTest.qWait(20)
        tp0 = ntrack.mapToScene(QPointF(ntrack.width() * 0.20, ntrack.height() * 0.5)).toPoint()
        tp1 = ntrack.mapToScene(QPointF(ntrack.width() * 0.78, ntrack.height() * 0.5)).toPoint()
        cy_t0 = float(nflick.property("contentY"))
        QTest.mousePress(sv_view, Qt.LeftButton, Qt.NoModifier, tp0)
        QTest.qWait(10)
        for step in range(1, 11):
            QTest.mouseMove(sv_view, QPoint(tp0.x() + int((tp1.x() - tp0.x()) * step / 10), tp0.y() + int(14 * step / 10)))
            QTest.qWait(8)
        QTest.mouseRelease(sv_view, Qt.LeftButton, Qt.NoModifier, QPoint(tp1.x(), tp0.y() + 14))
        QTest.qWait(25)
        assert nmp.property("playing") is False
        assert abs(float(nflick.property("contentY")) - cy_t0) < 0.5, "时间轴拖动不应拖偏外层 ScrollView"
        assert float(nmp.property("simTime")) / float(nmp.property("durationSec")) > 0.65, "时间轴拖动未能跟手到达目标位置"
    finally:
        sv_view.close()
        sv_view.deleteLater()
        sv_qml_path.unlink(missing_ok=True)
        app.processEvents()

    # 5) 完整 Main.qml -> MotionPage.qml 视图级拖动、stateStore 刷新防重置与放大弹窗完整回归
    main_view = QQuickWidget()
    main_view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    main_view.resize(1280, 820)
    main_view.engine().setOutputWarningsToStandardError(False)
    main_view.engine().warnings.connect(lambda errs: mp_warnings.extend(e.description() for e in errs))
    st.s["motion"]["selectedCaseId"] = "CP-ARMS-FULL"
    st.s["motion"]["preview"] = copy.deepcopy(previews["CP-ARMS-FULL"])
    st.navigate("motion")
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        main_view.rootContext().setContextProperty(name, obj)
    main_view.setSource(QUrl.fromLocalFile(str(ROOT / "qml/Main.qml")))
    main_view.show()
    QTest.qWait(140)
    try:
        mroot = main_view.rootObject()
        assert mroot is not None, mp_warnings
        mstage = mroot.findChild(QObject, "motionPreviewStage")
        mexpand_btn = mroot.findChild(QObject, "motionExpandBtn")
        assert mstage is not None and mexpand_btn is not None
        mmp = mstage.parent().parent()
        mmp.setProperty("playing", False)
        QTest.qWait(30)

        # 完整页面下的真实斜向鼠标拖动
        mp0 = mstage.mapToScene(QPointF(mstage.width() * 0.5, mstage.height() * 0.5)).toPoint()
        my0, mpit0 = float(mmp.property("camYaw")), float(mmp.property("camPitch"))
        QTest.mousePress(main_view, Qt.LeftButton, Qt.NoModifier, mp0)
        QTest.qWait(10)
        for step in range(1, 11):
            QTest.mouseMove(main_view, QPoint(mp0.x() + step * 5, mp0.y() + step * 4))
            QTest.qWait(8)
            assert mmp.property("dragging") is True
        QTest.mouseRelease(main_view, Qt.LeftButton, Qt.NoModifier, QPoint(mp0.x() + 50, mp0.y() + 40))
        QTest.qWait(30)
        assert float(mmp.property("camYaw")) < my0 - 0.1 and float(mmp.property("camPitch")) > mpit0 + 0.1
        assert mmp.property("viewName") == "free" and int(mmp.property("dragCancelCount")) == 0

        # 无关 stateStore 刷新（模拟 Toast / 审批勾选 / 深拷贝同 preview）不得重置视角与缩放
        mmp.zoomBy(1.3)
        saved_y, saved_p, saved_z = float(mmp.property("camYaw")), float(mmp.property("camPitch")), float(mmp.property("camZoom"))
        st.s["motion"]["preview"] = copy.deepcopy(previews["CP-ARMS-FULL"])
        st.toast("状态刷新", "不应重置 3D 视角", "info")
        QTest.qWait(60)
        assert abs(float(mmp.property("camYaw")) - saved_y) < 1e-4
        assert abs(float(mmp.property("camPitch")) - saved_p) < 1e-4
        assert abs(float(mmp.property("camZoom")) - saved_z) < 1e-4
        assert mmp.property("viewName") == "free"

        # 一键放大弹窗：打开、持续播放期间主小画布暂停绘制省 CPU、弹窗内拖动与时间轴拖动、顶部全局急停栏真实点击、Esc 关闭、切页自动关闭、空 preview 自动关闭
        mmp.setProperty("playing", True)
        QTest.qWait(50)
        exp_pt = mexpand_btn.mapToScene(QPointF(mexpand_btn.width() * 0.5, mexpand_btn.height() * 0.5)).toPoint()
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, exp_pt)
        QTest.qWait(80)
        assert mmp.property("expanded") is True, "点击放大按钮应打开大图弹窗"
        popup_obj = mmp.findChild(QObject, "motionExpandPopup")
        modal_stage = mmp.findChild(QObject, "motionModalStage")
        modal_close = mmp.findChild(QObject, "motionExpandCloseBtn")
        modal_track = mmp.findChild(QObject, "motionModalTimelineTrack")
        assert popup_obj is not None and modal_stage is not None and modal_close is not None and modal_track is not None
        assert float(popup_obj.property("z")) < 9999.0, "放大弹窗 z 层级必须低于全局急停条 9999"
        assert float(modal_stage.width()) > float(mstage.width()) + 120.0, "放大弹窗展台应显著大于侧栏小画布"
        assert int(mmp.property("modalPaintCount")) >= 1

        # 持续播放状态下弹窗打开期间：modalCanvas 持续重绘，主卡片小画布完全不重绘以节省 CPU
        small_pc_playing = int(mmp.property("paintCount"))
        modal_pc_playing = int(mmp.property("modalPaintCount"))
        QTest.qWait(140)
        assert int(mmp.property("modalPaintCount")) > modal_pc_playing, "播放状态下弹窗大画布应持续推进绘制"
        assert int(mmp.property("paintCount")) == small_pc_playing, "持续播放且弹窗打开期间主小画布不得重复绘制"

        # 弹窗打开时顶部全局急停栏仍然可见且可点击（不被 z: 500 模态弹窗遮挡）
        st.s["motion"]["executing"] = True
        st.s["motion"]["executingTestId"] = "CP-ARMS-FULL"
        st.s["motion"]["executingPlanId"] = "plan-modal-cancel-1"
        st.s["motion"]["canceling"] = False
        st.notify()
        QTest.qWait(50)
        cancel_btn = mroot.findChild(QObject, "globalMotionCancelBtn")
        assert cancel_btn is not None and cancel_btn.isVisible()
        c_calls_before = len([c for c in st.api.calls if c[1] == "/api/motion/cancel"])
        cb_pt = cancel_btn.mapToScene(QPointF(cancel_btn.width() * 0.5, cancel_btn.height() * 0.5)).toPoint()
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, cb_pt)
        QTest.qWait(60)
        c_calls_after = len([c for c in st.api.calls if c[1] == "/api/motion/cancel"])
        assert c_calls_after > c_calls_before, "放大弹窗打开时顶部全局急停按钮必须可正常点击触发取消"
        st.s["motion"]["executing"] = False
        st.s["motion"]["executingPlanId"] = None
        st.s["motion"]["canceling"] = False
        st.notify()
        QTest.qWait(30)

        # 弹窗内拖动旋转与时间轴拖动
        mmp.setProperty("playing", False)
        QTest.qWait(25)
        small_pc_while_open = int(mmp.property("paintCount"))
        modal_pc_before = int(mmp.property("modalPaintCount"))
        ms0 = modal_stage.mapToScene(QPointF(modal_stage.width() * 0.5, modal_stage.height() * 0.5)).toPoint()
        my_modal0 = float(mmp.property("camYaw"))
        QTest.mousePress(main_view, Qt.LeftButton, Qt.NoModifier, ms0)
        QTest.qWait(10)
        for step in range(1, 8):
            QTest.mouseMove(main_view, QPoint(ms0.x() + step * 7, ms0.y() - step * 3))
            QTest.qWait(10)
        QTest.mouseRelease(main_view, Qt.LeftButton, Qt.NoModifier, QPoint(ms0.x() + 49, ms0.y() - 21))
        QTest.qWait(40)
        assert float(mmp.property("camYaw")) < my_modal0 - 0.15, "弹窗内拖动应更新共享视角"
        assert int(mmp.property("modalPaintCount")) > modal_pc_before
        assert int(mmp.property("paintCount")) == small_pc_while_open, "弹窗拖动期间主小画布应保持暂停绘制"

        # 弹窗时间轴真实按住拖动（验证 onPositionChanged 持续跟手更新 simTime）
        mt0 = modal_track.mapToScene(QPointF(modal_track.width() * 0.25, modal_track.height() * 0.5)).toPoint()
        mt1 = modal_track.mapToScene(QPointF(modal_track.width() * 0.75, modal_track.height() * 0.5)).toPoint()
        QTest.mousePress(main_view, Qt.LeftButton, Qt.NoModifier, mt0)
        QTest.qWait(10)
        t_start_drag = float(mmp.property("simTime"))
        for step in range(1, 8):
            QTest.mouseMove(main_view, QPoint(mt0.x() + int((mt1.x() - mt0.x()) * step / 7), mt0.y()))
            QTest.qWait(8)
        QTest.mouseRelease(main_view, Qt.LeftButton, Qt.NoModifier, mt1)
        QTest.qWait(35)
        assert float(mmp.property("simTime")) > t_start_drag + float(mmp.property("durationSec")) * 0.30, "弹窗时间轴按住拖动应持续推进 simTime"
        assert abs(float(mmp.property("simTime")) / float(mmp.property("durationSec")) - 0.75) < 0.08, "弹窗时间轴拖动终位应准确"

        # 弹窗内轨迹/标签开关双向同步 + 可点击阶段导航条精准跳转验证
        def _find_visual(item, name):
            if item is None:
                return None
            if item.objectName() == name:
                return item
            for ch in item.childItems():
                found = _find_visual(ch, name)
                if found is not None:
                    return found
            return None
        popup_content = popup_obj.property("contentItem")
        modal_trails_btn = _find_visual(popup_content, "motionModalTrailsBtn")
        modal_labels_btn = _find_visual(popup_content, "motionModalLabelsBtn")
        modal_phase_btn_1 = _find_visual(popup_content, "motionModalPhaseBtn_1")
        assert modal_trails_btn is not None and modal_labels_btn is not None and modal_phase_btn_1 is not None, (
            modal_trails_btn, modal_labels_btn, modal_phase_btn_1
        )
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, modal_labels_btn.mapToScene(QPointF(modal_labels_btn.width() * 0.5, modal_labels_btn.height() * 0.5)).toPoint())
        QTest.qWait(35)
        assert mmp.property("showLabels") is True, "弹窗开启标签应同步至主组件共享属性"
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, modal_trails_btn.mapToScene(QPointF(modal_trails_btn.width() * 0.5, modal_trails_btn.height() * 0.5)).toPoint())
        QTest.qWait(35)
        assert mmp.property("showTrails") is False, "弹窗关闭轨迹应同步至主组件共享属性"
        # 恢复默认开关再点击第 2 阶段导航按钮，验证暂停并跳到第 2 阶段起点
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, modal_trails_btn.mapToScene(QPointF(modal_trails_btn.width() * 0.5, modal_trails_btn.height() * 0.5)).toPoint())
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, modal_labels_btn.mapToScene(QPointF(modal_labels_btn.width() * 0.5, modal_labels_btn.height() * 0.5)).toPoint())
        QTest.qWait(30)
        mmp.setProperty("playing", True)
        QTest.qWait(25)
        # I3 回归：缩小窗口确保 11 阶段导航条必然横向溢出，验证播放期间同阶段内滚动查看后续阶段不会被拉回
        main_view.resize(720, 720)
        QTest.qWait(40)
        phase_nav_flick = _find_visual(popup_content, "motionModalPhaseNav")
        assert phase_nav_flick is not None
        mmp.setProperty("simTime", 3.0)  # CP-ARMS-FULL 第 2 阶段（肩前摆）内
        mmp.setProperty("playing", True)
        QTest.qWait(35)
        max_nav_x = max(0.0, float(phase_nav_flick.property("contentWidth")) - float(phase_nav_flick.width()))
        assert max_nav_x > 20.0, f"CP-ARMS-FULL 11 阶段导航条在 720px 窗宽下应存在横向溢出，实际 max_nav_x={max_nav_x}"
        target_cx = min(max_nav_x, 120.0)
        phase_nav_flick.setProperty("contentX", target_cx)
        QTest.qWait(140)
        assert abs(float(phase_nav_flick.property("contentX")) - target_cx) < 1.0, (
            f"播放期间同阶段内不应抢回阶段导航滚动位置: {phase_nav_flick.property('contentX')} vs {target_cx}"
        )
        main_view.resize(1280, 820)
        QTest.qWait(40)

        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, modal_phase_btn_1.mapToScene(QPointF(modal_phase_btn_1.width() * 0.5, modal_phase_btn_1.height() * 0.5)).toPoint())
        QTest.qWait(35)
        assert mmp.property("playing") is False, "点击弹窗阶段导航按钮应暂停播放"
        ph_after = mmp.property("phaseInfo")
        if hasattr(ph_after, "toVariant"):
            ph_after = ph_after.toVariant()
        assert ph_after and int(ph_after.get("index", -1)) == 1 and int(ph_after.get("phasePct", -1)) == 0, f"点击第 2 阶段应精准跳至阶段 2 起点: {ph_after}"

        # 点击关闭按钮，同步重绘小画布
        cl_pt = modal_close.mapToScene(QPointF(modal_close.width() * 0.5, modal_close.height() * 0.5)).toPoint()
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, cl_pt)
        QTest.qWait(60)
        assert mmp.property("expanded") is False
        assert int(mmp.property("paintCount")) > small_pc_while_open, "关闭弹窗后小画布应立即同步重绘"

        # 反向顺序急停校验：先显示全局急停栏，再打开放大弹窗，急停按钮依然可一击直通触发取消
        st.s["motion"]["executing"] = True
        st.s["motion"]["executingTestId"] = "CP-ARMS-FULL"
        st.s["motion"]["executingPlanId"] = "plan-modal-cancel-2"
        st.s["motion"]["canceling"] = False
        st.notify()
        QTest.qWait(50)
        mmp.openExpanded()
        QTest.qWait(60)
        assert mmp.property("expanded") is True
        c_rev_before = len([c for c in st.api.calls if c[1] == "/api/motion/cancel"])
        cancel_btn2 = mroot.findChild(QObject, "globalMotionCancelBtn")
        cb2_pt = cancel_btn2.mapToScene(QPointF(cancel_btn2.width() * 0.5, cancel_btn2.height() * 0.5)).toPoint()
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, cb2_pt)
        QTest.qWait(60)
        assert len([c for c in st.api.calls if c[1] == "/api/motion/cancel"]) > c_rev_before, "先开急停栏再开放大弹窗时急停按钮必须同样直通可点"
        mmp.closeExpanded()
        st.s["motion"]["executing"] = False
        st.s["motion"]["executingPlanId"] = None
        st.s["motion"]["canceling"] = False
        st.notify()
        QTest.qWait(40)

        # Esc 键关闭
        mmp.openExpanded()
        QTest.qWait(50)
        assert mmp.property("expanded") is True
        QTest.keyClick(main_view, Qt.Key_Escape)
        QTest.qWait(60)
        assert mmp.property("expanded") is False, "按 Esc 应关闭放大弹窗"

        # 点击遮罩外部空白处关闭
        mmp.openExpanded()
        QTest.qWait(50)
        assert mmp.property("expanded") is True
        QTest.mouseClick(main_view, Qt.LeftButton, Qt.NoModifier, QPoint(12, 400))
        QTest.qWait(60)
        assert mmp.property("expanded") is False, "点击弹窗外部遮罩应关闭放大弹窗"

        # 清空 preview 自动关闭
        mmp.openExpanded()
        QTest.qWait(50)
        assert mmp.property("expanded") is True
        st.s["motion"]["preview"] = None
        st.notify()
        QTest.qWait(60)
        assert mmp.property("expanded") is False, "preview 清空时放大弹窗应自动关闭"

        # 切页时自动关闭弹窗且不遗留残留遮罩
        st.s["motion"]["preview"] = copy.deepcopy(previews["CP-ARMS-FULL"])
        st.notify()
        QTest.qWait(60)
        mmp.openExpanded()
        QTest.qWait(50)
        assert mmp.property("expanded") is True
        st.navigate("chat")
        QTest.qWait(80)
        assert mroot.findChild(QObject, "motionExpandPopup") is None, "切离运动页后放大弹窗应随页面卸载自动关闭"
        st.navigate("motion")
        QTest.qWait(40)
    finally:
        main_view.close()
        main_view.deleteLater()
        app.processEvents()
    return mp_warnings


def main():
    qt_runtime_msgs = []
    def _qt_msg_handler(msg_type, ctx, msg):
        if msg_type in (QtMsgType.QtWarningMsg, QtMsgType.QtCriticalMsg, QtMsgType.QtFatalMsg):
            qt_runtime_msgs.append(str(msg))
    qInstallMessageHandler(_qt_msg_handler)
    QQuickStyle.setStyle("Basic")
    app = QApplication([])
    palette, fmt = Palette(), Fmt()
    with patch("state.APIClient", StubAPI), patch("state.ServerLauncher", StubAPI):
        st = DeferredAppState(palette)

    # 1. ConnectBody 无明文默认口令 + 真实 oldFingerprints[]/newFingerprints[] 解析 + 迟到 409 防护 + sshPasswordMem 不进入 QML 快照
    connect_qml = (ROOT / "qml/sheets/ConnectBody.qml").read_text(encoding="utf-8")
    assert ("soft" + "dev") not in connect_qml and "123456" not in connect_qml
    st.open_connect()
    st.select_connect_fleet_robot("R01")
    assert st.s["connectHost"] == "192.0.2.11" and st.s["connectRobotId"] == "R01"
    st.set_ui("connectInstallKey", True)
    st.set_ui("connectAck", True)
    st.connect_robot()
    ch = st.s.get("connectHostKeyChallenge")
    assert ch and ch["code"] == "SSH_HOST_KEY_CHANGED", ch
    assert ch["oldFingerprint"] == "SHA256:OLD1" and ch["newFingerprint"] == "SHA256:NEW2" and ch["canReset"] is True, ch

    # 切走 host 后，迟到的旧 409 回调不得重新写入挑战；修改端口同样清除旧指纹挑战
    st._defer_bg = True
    st.connect_robot()
    st.set_ui("connectHost", "192.0.2.99")
    assert st.s["connectHostKeyChallenge"] is None
    st.flush_bg()
    assert st.s["connectHostKeyChallenge"] is None, "切走地址后迟到的旧 409 不得写回挑战"
    st._defer_bg = False

    # 切换台账设备必须清空旧密码并重置密码展开态，防止 R01 凭据漏给 R02
    st.select_connect_fleet_robot("R01")
    st.set_ui("connectPassword", "r01-secret-temp")
    st.set_ui("connectInstallKey", True)
    st.connect_robot()
    assert st.s["connectHostKeyChallenge"] is not None
    st.set_ui("connectPort", "2222")
    assert st.s["connectHostKeyChallenge"] is None, "修改端口必须清除旧指纹挑战"
    st.select_connect_fleet_robot("R02")
    assert st._connect_password == "" and "connectPassword" not in st.stateStore.value("data") and st.s["connectShowPassword"] is False and st.s["connectInstallKey"] is True, "切换台账设备必须隔离旧密码且密码严禁进入 QML 快照"

    # 正常确认指纹更新并检查 sshPasswordMem 不泄露到 stateStore.data
    st.select_connect_fleet_robot("R01")
    st.set_ui("connectPassword", "temp-mem-only-test")
    st.set_ui("connectInstallKey", False)
    st.set_ui("connectAck", True)
    st.connect_robot()
    st.confirm_reset_host_key()
    conn_calls = [c for c in st.api.calls if c[1] == "/api/connect"]
    assert conn_calls[-1][2].get("resetHostKey") is True and conn_calls[-1][2].get("expectedFingerprint") == "SHA256:NEW2"
    qml_data = st.stateStore.value("data")
    assert "sshPasswordMem" not in (qml_data.get("activeSession") or {}), "sshPasswordMem 严禁进入 QML 快照"
    assert all("sshPasswordMem" not in s for s in (qml_data.get("sessions") or [])), "sshPasswordMem 严禁进入 sessions 快照"

    # 断开遇 409 保留本地连接
    st.api.disconnect_conflict = True
    st.disconnect_robot()
    assert st.active_session()["robot"] is not None
    st.api.disconnect_conflict = False
    st.disconnect_robot()
    assert st.active_session()["robot"] is None

    # 2. KBPage: 手动检索传 includeProjectDocs=0 与 recordTelemetry=0（不污染热力图），清空查询取消迟到响应，原文精确读取支持页码且迟到响应不得覆盖新项
    st.api.calls.clear()
    st.s["kbHeatmapDays"] = "7"
    st.s["kbSearchQuery"] = "下巴相机"
    st.kb_search()
    search_calls_kb = [c for c in st.api.calls if c[1] == "/api/knowledge/search"]
    assert search_calls_kb and search_calls_kb[-1][2].get("includeProjectDocs") == "0" and search_calls_kb[-1][2].get("recordTelemetry") == "0", search_calls_kb
    assert not any(c[1] == "/api/knowledge/heatmap" for c in st.api.calls), "手动知识检索不得触发热力图污染刷新"
    st.kb_clear_search()
    assert st.s["kbSearchQuery"] == "" and st.s["kbSearchResult"] is None
    st.load_kb_heatmap("7", "chat")
    hm_calls = [c for c in st.api.calls if c[1] == "/api/knowledge/heatmap"]
    assert hm_calls[-1][2].get("days") == "7" and hm_calls[-1][2].get("callerGroup") == "chat" and hm_calls[-1][2].get("scope") == "course", hm_calls
    st._defer_bg = True
    st.kb_open_item("K3", "旧来源", "official_manual", 2)
    st.kb_open_item("K3", "新来源", "official_manual", 5)
    st.flush_bg()
    assert st.s["kbItemSelection"]["id"] == "新来源" and st.s["kbItemSelection"]["page"] == 5, st.s["kbItemSelection"]
    st._defer_bg = False

    # 3. Motion: 单勾确认协议映射（未勾选拦截、单勾后完整映射协议/试运行/7 项吊挂清单、仿真零确认一键运行）+ executor_stopped/controlReleased=False + 迟到 cancel_requested 防护 + 执行中切换用例保留取消状态
    st.run_proposal({"action": "motion_test", "testId": "CP-ARMS-FULL", "mode": "remote"})
    st.motion_prepare()
    assert st.s["motion"]["prepareAlternatives"][0]["title"] == "右臂免外展降级测试"
    st.motion_switch_alternative("CP-ARM-RIGHT-NO-ABD")
    assert st.s["motion"]["runConfirmed"] is False, "切换替代动作后必须保持未确认且不得自动运行"
    st.motion_prepare()
    req = st.s["motion"]["prepared"]["requiredApprovals"]
    assert isinstance(req, dict) and req["suspensionRequired"] is True and req["commissioningRequired"] is True
    # 未勾选单次确认 -> 拦截，不得发起 /api/motion/execute
    st.motion_execute()
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls)
    # 勾选唯一单次确认 -> 自动映射全部后端协议字段、commissioningApproved、7 项吊挂清单与默认 stopPlan
    st.set_motion_ui("runConfirmed", True)
    st.motion_execute()
    exec_calls_1 = [c for c in st.api.calls if c[1] == "/api/motion/execute"]
    assert len(exec_calls_1) == 1
    p_exec = exec_calls_1[-1][2]
    assert all(p_exec.get(k) is True for k in ("confirm", "motionApproved", "previewConfirmed", "operatorPresent", "workspaceClear", "supportConfirmed", "commissioningApproved"))
    assert str(p_exec.get("stopPlan") or "").strip(), "后端协议默认 stopPlan 不得为空"
    assert all((p_exec.get("suspensionChecklist") or {}).get(sk) is True for sk in SUSP_KEYS), "悬空动作必须映射全部 7 项吊挂清单"
    assert p_exec.get("debug") is False, "普通执行不得默认开启调试轨迹落盘"
    assert st.s["motion"]["runConfirmed"] is False, "执行后必须消费单次确认"
    assert st.s["motion"]["record"]["result"]["cancelState"] == "executor_stopped"
    assert st.s["motion"]["record"]["result"]["controlReleased"] is False
    assert any("控制权未释放" in t["title"] for t in st.s["toasts"]), st.s["toasts"]

    # 一键 motion_run(): 仿真模式零确认直接完成 prepare + execute（恰好各 1 次）
    st.set_motion_ui("mode", "simulate")
    st.motion_select_case("CP-HEAD-SWEEP")
    st.api.calls.clear()
    st.motion_run()
    assert sum(1 for c in st.api.calls if c[1] == "/api/motion/prepare") == 1
    assert sum(1 for c in st.api.calls if c[1] == "/api/motion/execute") == 1

    # 一键 motion_run(): 实机模式未连机/未勾均拦截，连接且勾选后 1 次点击恰好 1 次 prepare + 1 次 execute，且连续点击不重复执行
    st.set_motion_ui("mode", "remote")
    st.motion_select_case("CP-ARM-RIGHT-NO-ABD")
    st.s["motion"]["casePreview"] = {"testCase": {"testId": "CP-ARM-RIGHT-NO-ABD", "requiresSuspension": True, "lifecycle": "simulation_checked", "allowCommissioning": True}}
    st.api.calls.clear()
    # 未连接机器人 -> 拦截
    st.set_motion_ui("runConfirmed", True)
    st.motion_run()
    assert not any(c[1] in ("/api/motion/prepare", "/api/motion/execute") for c in st.api.calls), "实机未连接机器人不得发起 prepare/execute"
    # 连接机器人但未勾选确认 -> 拦截
    st.active_session()["robot"] = {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"
    st.set_motion_ui("runConfirmed", False)
    st.motion_run()
    assert not any(c[1] in ("/api/motion/prepare", "/api/motion/execute") for c in st.api.calls), "实机未勾选确认不得发起 prepare/execute"
    st.set_motion_ui("runConfirmed", True)
    st._defer_bg = True
    st.motion_run()
    st.motion_run()  # 连续点击应被 preparing 互斥拦截
    assert len(st._queued_bg) == 1, "连续点击 motion_run 不得派发重复后台任务"
    st._defer_bg = False
    st.flush_bg()
    assert sum(1 for c in st.api.calls if c[1] == "/api/motion/prepare") == 1, st.api.calls
    assert sum(1 for c in st.api.calls if c[1] == "/api/motion/execute") == 1, st.api.calls
    st.active_session()["robot"] = None
    st.active_session()["serverConnectKey"] = None

    # 确认非法模式（如已移除的 debug_remote）会被忽略
    st.set_motion_ui("mode", "simulate")
    st.set_motion_ui("mode", "debug_remote")
    assert st.s["motion"]["mode"] == "simulate", "已移除的 debug_remote 不应生效"

    # 复核回归 1 (P0)：prepare 完成后、UI 线程进入执行前若插入隔离变更递增 prep_gen，严禁派发 /api/motion/execute
    st.set_motion_ui("mode", "simulate")
    st.motion_select_case("CP-HEAD-SWEEP")
    st.api.calls.clear()
    orig_ui = st.ui
    deferred_ui = []
    st._defer_bg = True
    st.motion_run()
    prep_task = st._queued_bg.pop(0)
    st._defer_bg = False
    st.ui = lambda fn: deferred_ui.append(fn)
    prep_task()
    st.ui = orig_ui
    st.motion_toggle_joint(14)  # 在 on_prepared 之前插入隔离变更，递增 _motion_prep_gen
    for fn in deferred_ui:
        fn()
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), f"prep_gen 失效后不得再派发 /execute：{st.api.calls}"
    assert st.s["motion"]["executing"] is False and st.s["motion"]["preparing"] is False
    st.s["motion"]["selectedJoints"] = []

    # 复核回归 2 (P1)：参数预演请求在途时清空参数或输入非法值，迟到的旧参数响应不得覆盖当前预演
    st.motion_select_case("CP-HEAD-SWEEP")
    st._default_motion_preview_by_case = {
        "CP-HEAD-SWEEP": {"caseId": "CP-HEAD-SWEEP", "prepared": False, "durationSec": 20.0, "frames": [{"t": 20.0}]}
    }
    st.s["motion"]["preview"] = dict(st._default_motion_preview_by_case["CP-HEAD-SWEEP"])
    st.s["motion"]["params"] = {"amplitudeDeg": "10"}
    st._defer_bg = True
    st._refresh_param_preview_now()
    stale_param_cb = st._queued_bg.pop(0)
    st._defer_bg = False
    st.motion_clear_params()  # 清空参数应立即递增 _motion_case_gen
    stale_param_cb()
    assert st.s["motion"]["preview"]["durationSec"] == 20.0 and st.s["motion"]["paramsLoading"] is False, "清空参数后迟到预演不得覆盖默认轨迹"

    # 复核回归 3 (P1)：运行中拦截聊天提案
    st.set_motion_ui("mode", "simulate")
    st.s["motion"]["executing"] = True
    st.run_proposal({"action": "motion_test", "testId": "CP-ARMS-FULL", "mode": "remote"})
    assert st.s["motion"]["mode"] == "simulate" and st.s["motion"]["executing"] is True, "运行中聊天提案不得切走模式"
    st.s["motion"]["executing"] = False

    # 复核回归 5 (二轮 P0)：motion_run 准备期间切换会话/机器人，严禁向新机器人派发 /execute
    orig_sessions_r2 = list(st.s["sessions"])
    orig_active_r2 = st.s["activeSessionID"]
    s_a = {"id": "sess-r2-a", "title": "A", "messages": [], "robot": {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}, "serverId": "srv-1", "serverConnectKey": "192.0.2.11|lemon|22||R01"}
    s_b = {"id": "sess-r2-b", "title": "B", "messages": [], "robot": {"id": "R02", "robotId": "R02", "host": "192.0.2.12", "user": "lemon", "port": 22}, "serverId": "srv-2", "serverConnectKey": "192.0.2.12|lemon|22||R02"}
    st.s["sessions"] = [s_a, s_b]
    st.s["activeSessionID"] = "sess-r2-a"
    st.set_motion_ui("mode", "remote")
    st.motion_select_case("CP-ARM-RIGHT-NO-ABD")
    st.s["motion"]["casePreview"] = {"testCase": {"testId": "CP-ARM-RIGHT-NO-ABD", "requiresSuspension": True, "lifecycle": "simulation_checked", "allowCommissioning": True}}
    st.set_motion_ui("runConfirmed", True)
    st.api.calls.clear()
    st._defer_bg = True
    st.motion_run()
    prep_r2 = st._queued_bg.pop(0)
    st._defer_bg = False
    st.select_session("sess-r2-b")  # 准备期间切到 B 机器人
    prep_r2()
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), f"切换会话/机器人后严禁向新机器人派发 /execute：{st.api.calls}"
    st.s["sessions"] = orig_sessions_r2
    st.s["activeSessionID"] = orig_active_r2

    # 复核回归 6 (二轮 P1)：修改参数 350ms 防抖期间锁定运行，且参数预演失败置 previewStale=True 禁止运行直到恢复
    st.set_motion_ui("mode", "simulate")
    st.motion_select_case("CP-HEAD-SWEEP")
    st.api.calls.clear()
    st.set_motion_ui("paramAmplitude", "12")
    assert st.s["motion"]["paramsLoading"] is True, "修改参数防抖期间必须立即置 paramsLoading=True 锁定运行"
    st.motion_run()
    assert not any(c[1] in ("/api/motion/prepare", "/api/motion/execute") for c in st.api.calls), "防抖期间严禁触发 motion_run"
    orig_get_r2 = st.api.get
    def _fail_param_case(path, query=None, timeout=30):
        if path == "/api/motion/case" and query and "amplitudeDeg" in query:
            raise APIError("模拟参数预演失败", status=400)
        return orig_get_r2(path, query, timeout)
    st.api.get = _fail_param_case
    st._refresh_param_preview_now()
    st.api.get = orig_get_r2
    assert st.s["motion"]["previewStale"] is True and st.s["motion"]["paramsLoading"] is False
    st.motion_run()
    assert not any(c[1] in ("/api/motion/prepare", "/api/motion/execute") for c in st.api.calls), "预演更新失败(previewStale)时严禁运行"
    st.motion_clear_params()
    assert st.s["motion"]["previewStale"] is False and st.s["motion"]["paramsLoading"] is False
    # 复核回归 6b：存在自定义参数时 _invalidate_prepared 复原默认预演的同时必须重新触发参数预演并锁定运行
    st.s["motion"]["params"] = {"amplitudeDeg": "12"}
    st.s["motion"]["preview"] = {"caseId": "CP-HEAD-SWEEP", "prepared": True, "durationSec": 10.0, "frames": []}
    st._invalidate_prepared(st.s["motion"])
    assert st.s["motion"]["paramsLoading"] is True, "自定义参数下作废旧预演必须锁定运行并重新刷新参数预演"
    st.motion_clear_params()

    # 复核回归 7 (二轮 P1)：chat_widget_apply_motion 与 chat_widget_open_motion 互斥 preparing
    st.s["chatWidgetStates"]["cw-m1"] = {"kind": "motion_panel", "testId": "CP-ARMS-FULL", "joints": [14], "supportMode": "standing"}
    st.set_motion_ui("mode", "remote")
    st.motion_select_case("CP-HEAD-SWEEP")
    st.s["motion"]["preparing"] = True
    st.chat_widget_open_motion("cw-m1")
    assert st.s["motion"]["selectedCaseId"] == "CP-HEAD-SWEEP", "preparing 期间 chat_widget_open_motion 不得切换用例"
    st.chat_widget_apply_motion("cw-m1")
    assert st.s["motion"]["selectedCaseId"] == "CP-HEAD-SWEEP", "preparing 期间 chat_widget_apply_motion 不得切换用例"
    st.s["motion"]["preparing"] = False
    st.motion_select_case("CP-ARM-RIGHT-NO-ABD")

    # P0-2 回归：cancelled=False 且 cancelState=stop_unconfirmed_check_on_site 不得误提示“运动测试已完成”
    st.s["toasts"] = []
    st.api.next_exec_result = {
        "executionId": "exec-unconf", "testId": "CP-ARM-RIGHT-NO-ABD", "mode": "remote",
        "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
        "result": {"errors": ["STOP_UNCONFIRMED"], "stoppedSafely": False, "cancelled": False,
                   "cancelState": "stop_unconfirmed_check_on_site", "controlReleased": None},
    }
    st.motion_prepare()
    st.set_motion_ui("runConfirmed", True)
    st.motion_execute()
    assert any("运动停止状态未知" in t["title"] and t["tone"] == "fail" for t in st.s["toasts"]), st.s["toasts"]
    assert not any("运动测试已完成" in t["title"] for t in st.s["toasts"]), st.s["toasts"]
    st.api.next_exec_result = None

    # P0-1(R2/R3) 回归：迟到的默认 /api/motion/case 成功或失败回调均不得覆盖/清空已准备好的自定义预演轨迹
    st.s["motion"]["registry"] = {"joints": [{"id": i, "label": f"J{i}", "skeleton": {"parent": 0, "length": 0.03}} for i in range(1, 23)], "cases": []}
    st._defer_bg = True
    st.motion_select_case("CP-HEAD-SWEEP")
    late_case_cb = st._queued_bg.pop(0)
    st._defer_bg = False
    st.s["motion"]["prepared"] = {"motionPlanId": "custom-plan", "mode": "remote", "testCase": {"testId": "CP-HEAD-SWEEP"}}
    st.s["motion"]["preview"] = {"caseId": "CP-HEAD-SWEEP", "prepared": True, "durationSec": 12.52, "frames": [{"t": 12.52}]}
    late_case_cb()
    assert st.s["motion"]["preview"]["prepared"] is True and st.s["motion"]["preview"]["durationSec"] == 12.52
    # 模拟迟到 /case 失败（超时）同样不得清空自定义预演轨迹
    orig_get = st.api.get
    def failing_case_get(path, query=None, timeout=30):
        if path == "/api/motion/case":
            raise APIError("timeout", code="CLIENT_TIMEOUT")
        return orig_get(path, query, timeout)
    st.api.get = failing_case_get
    st._load_motion_case_sync("CP-HEAD-SWEEP", case_gen=st._motion_case_gen)
    st.api.get = orig_get
    assert st.s["motion"]["preview"] is not None and st.s["motion"]["preview"]["durationSec"] == 12.52, "迟到 /case 失败不得清空自定义预演轨迹"

    # P0-2(R3) 回归：真机返回 cancelled=False, cancelState=None, controlReleased=None 必须提示停止状态未知
    st.s["toasts"] = []
    st.api.next_exec_result = {
        "executionId": "exec-rel-null", "testId": "CP-ARM-RIGHT-NO-ABD", "mode": "remote",
        "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
        "result": {"errors": [], "stoppedSafely": None, "cancelled": False,
                   "cancelState": None, "controlReleased": None},
    }
    st.motion_select_case("CP-ARM-RIGHT-NO-ABD")
    st.motion_prepare()
    st.set_motion_ui("runConfirmed", True)
    st.motion_execute()
    assert any("运动停止状态未知" in t["title"] and t["tone"] == "fail" for t in st.s["toasts"]), st.s["toasts"]
    st.api.next_exec_result = None

    # P0-1 回归：从 remote 切换至 simulate 或重新 prepare 时立即清空旧计划与审批，且 preparing 期间禁止 execute
    st.motion_prepare()
    assert st.s["motion"]["prepared"] is not None
    st.set_motion_ui("mode", "simulate")
    assert st.s["motion"]["prepared"] is None, "切换执行模式必须立即清除旧预演计划"
    exec_count_before = sum(1 for c in st.api.calls if c[1] == "/api/motion/execute")
    st._defer_bg = True
    st.motion_prepare()
    assert st.s["motion"]["preparing"] is True and st.s["motion"]["prepared"] is None
    st.motion_execute()
    assert sum(1 for c in st.api.calls if c[1] == "/api/motion/execute") == exec_count_before, "重新预演期间不得执行旧计划"
    st.flush_bg()
    assert st.s["motion"]["preparing"] is False
    st._defer_bg = False

    # 执行期间切换用例：不得清除 executingPlanId / executing，且迟到 cancel_requested 不得覆盖终态
    st._motion_exec_gen += 1
    st.s["motion"]["executing"] = True
    st.s["motion"]["executingPlanId"] = "plan-active-1"
    st.s["motion"]["executingSessionId"] = "srv-1"
    st.s["motion"]["executingTestId"] = "CP-HEAD-SWEEP"
    st.motion_select_case("CP-GRIPPERS-SYNC")
    assert st.s["motion"]["executing"] is True and st.s["motion"]["executingPlanId"] == "plan-active-1"
    st._defer_bg = True
    st.motion_cancel()
    # 模拟执行已经终结为 control_released，之后迟到的 cancel_requested 回调才回来
    st.s["motion"]["executing"] = False
    st.s["motion"]["executingPlanId"] = None
    st.s["motion"]["cancelState"] = "control_released"
    st.flush_bg()
    assert st.s["motion"]["cancelState"] == "control_released", "迟到的 cancel_requested 不得覆盖已终结的 control_released"
    st._defer_bg = False

    # 4. CodeRepair: 真实 inspection + repair 自动先调 /api/code/diagnose + fixer.proposedPatch + 改目标立即失效旧计划/备份
    st.open_code_repair_proactive()
    st.set_code_repair_field("targetPath", "/tmp/demo.py")
    st.inspect_code_target()
    assert st.s["codeRepair"]["actionAnalysis"]["blockingCount"] == 2
    st.set_code_repair_field("taskMode", "repair")
    st.generate_code_fix()
    assert any(c[1] == "/api/code/diagnose" for c in st.api.calls), "repair 模式必须先调 /api/code/diagnose"
    assert st.s["codeRepair"]["planId"] == "cp-1" and st.s["codeRepair"]["preview"]["canApply"] is True
    assert len(st.s["codeRepair"]["backups"]) == 1
    # 修改目标路径必须立即作废 planId/preview/backups 并递增代次
    st.set_code_repair_field("targetPath", "/tmp/other.py")
    assert st.s["codeRepair"]["planId"] is None and st.s["codeRepair"]["preview"] is None and st.s["codeRepair"]["backups"] == []

    # 5. Fleet: name 字段 + 省略 disabledJointIds + bootstrap
    st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "user": "lemon", "port": 22,
                            "lastSelfcheck": {"status": "ok", "staleForCurrentHost": True}}]
    st.fleet_update_host("R01", "192.0.2.99", "更新一号机")
    upd_calls = [c for c in st.api.calls if c[1] == "/api/fleet/robot"]
    assert upd_calls[-1][2].get("name") == "更新一号机" and "label" not in upd_calls[-1][2] and "disabledJointIds" not in upd_calls[-1][2]
    st.fleet_bootstrap_keys('["R01"]', "")
    assert any(c[1] == "/api/ssh/bootstrap" for c in st.api.calls)
    assert st.s["fleetBootstrapResult"][0]["detail"] == "已安装公钥并验证免密", st.s["fleetBootstrapResult"]
    code_repair_qml = (ROOT / "qml/sheets/CodeRepairBody.qml").read_text(encoding="utf-8")
    assert 'modelData.severity === "blocking"' in code_repair_qml, "CodeRepairBody 必须按 action-frames.js 的 severity==='blocking' 展示阻断"

    # 6. 主题与意图断言 + QML 离屏渲染验证（含执行中独立取消按钮可见）
    palette.set_theme("light")
    assert palette.accentFg.name().lower() == "#4c7a1e"
    palette.set_theme("dark")
    assert palette.accentFg.name().lower() == "#c5e801"
    palette.set_theme("light")
    assert st.intent_meta("/code")["label"] == "代码修改"
    assert st.intent_meta("/motion")["label"] == "运动测试"

    view = QQuickWidget()
    view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    view.resize(1360, 900)
    warnings = []
    view.engine().setOutputWarningsToStandardError(False)
    view.engine().warnings.connect(lambda errs: warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        view.rootContext().setContextProperty(name, obj)
    view.setSource(QUrl.fromLocalFile(str(ROOT / "qml/Main.qml")))
    view.show()
    assert view.rootObject(), warnings
    # 执行中即使 prepared=None，页内与跨页全局取消按钮均必须可见，全局中止条 z >= 90 高于模态 Sheet，且 hasRunningRun=True
    st.s["motion"]["executing"] = True
    st.s["motion"]["canceling"] = False
    st.s["motion"]["prepared"] = None
    st.s["motion"]["executingTestId"] = "CP-HEAD-SWEEP"
    st.notify()
    assert st.s["hasRunningRun"] is True, "motion.executing 时 hasRunningRun 必须为 True"
    st.navigate("motion")
    QTest.qWait(180)
    cancel_btn = view.rootObject().findChild(QObject, "motionCancelBtn")
    run_btn = view.rootObject().findChild(QObject, "motionRunBtn")
    reset_btn = view.rootObject().findChild(QObject, "motionSafeResetBtn")
    assert cancel_btn is not None and cancel_btn.isVisible(), "执行中即使 prepared 为空，取消按钮也必须可见"
    assert run_btn is not None and cancel_btn.parent() == run_btn.parent(), "停止按钮必须紧邻运行按钮位于同一操作行"
    assert reset_btn is not None and reset_btn.parent() == run_btn.parent(), "安全复位按钮必须位于运行/停止按钮同排"
    assert cancel_btn.property("enabled") is True, "执行中停止按钮必须可点击"
    assert reset_btn.property("enabled") is False, "运行中安全复位按钮必须禁用，等待停稳后再确认复位"
    # 切换到知识库页面，打开模态 sourceDetailPopup 时跨页全局中止条仍居顶(Overlay.overlay, z=9999)且可真实鼠标点击触发取消
    st.navigate("kb")
    st.s["kbSourceDetail"] = {"layer": "K1", "query": "Roban 1.0", "items": [{"layer": "K1", "title": "Roban 1.0", "snippet": "测试弹窗"}], "relatedItems": [], "error": ""}
    st.s["motion"]["canceling"] = False
    st.s["motion"]["executingPlanId"] = "plan-modal-click-1"
    st.s["motion"]["executingSessionId"] = "srv-1"
    st.notify()
    QTest.qWait(180)
    global_banner = view.rootObject().findChild(QObject, "globalMotionBanner")
    global_cancel_btn = view.rootObject().findChild(QObject, "globalMotionCancelBtn")
    assert global_banner is not None and global_banner.property("z") >= 9999, f"globalMotionBanner z 必须 >= 9999，实际为 {global_banner.property('z') if global_banner else None}"
    assert global_cancel_btn is not None and global_cancel_btn.isVisible(), "模态 Popup 打开时跨页运动取消按钮必须始终可见"
    # 真实点击 Overlay.overlay 上的 globalMotionCancelBtn
    st.api.calls.clear()
    btn_pos = global_cancel_btn.mapToScene(global_cancel_btn.boundingRect().center())
    QTest.mouseClick(view, Qt.LeftButton, Qt.NoModifier, QPoint(int(btn_pos.x()), int(btn_pos.y())))
    QTest.qWait(100)
    assert any(c[1] == "/api/motion/cancel" for c in st.api.calls), "模态 Popup 打开时真实鼠标点击全局取消条必须触发 /api/motion/cancel"
    st.kb_clear_source_detail()
    # 验证 700px 窗口下 SheetHost(codeRepair) 自动避让全局中止条高度不压顶
    view.resize(1360, 700)
    st.s["sheet"] = "codeRepair"
    st.notify()
    QTest.qWait(120)
    banner_h = float(view.rootObject().property("motionBannerHeight") or 0)
    assert banner_h >= 44, banner_h
    st.s["sheet"] = None
    view.resize(1360, 900)
    st.notify()
    # P0-1 回归：单跑运动时调 cancel_active_run() 应触发 motion_cancel 并正常关闭确认弹窗
    st.s["sheet"] = "confirmStop"
    st.s["motion"]["canceling"] = False
    st.s["motion"]["executingPlanId"] = "plan-stop-1"
    st.s["motion"]["executingSessionId"] = "srv-1"
    st.api.calls.clear()
    st.cancel_active_run()
    assert st.s["sheet"] is None, "cancel_active_run 必须关闭确认弹窗"
    assert any(c[1] == "/api/motion/cancel" for c in st.api.calls), "motion.executing 时 cancel_active_run 必须触发 /api/motion/cancel"
    st.s["motion"]["executing"] = False
    st.s["motion"]["canceling"] = False
    st.s["motion"]["executingPlanId"] = None
    st.notify()
    assert st.s["hasRunningRun"] is False

    # 停后安全复位回归：实机中止后弹出单次安全确认面板；未勾拦截；复位中允许随时停止；成功后清空待复位状态
    st.navigate("motion")
    st.s["motion"]["mode"] = "remote"
    active_s = st.active_session()
    prev_robot_ref = active_s.get("robot")
    prev_robots_ref = list(active_s.get("robots") or [])
    active_s["robot"] = {"host": "192.0.2.55", "user": "lemon", "port": 22, "alias": "robot-1"}
    active_s["robots"] = [active_s["robot"]]
    st._apply_exec_result(st.s["motion"], {
        "executionId": "exec-stopped-1",
        "testId": "CP-ARMS-FULL",
        "mode": "remote",
        "evaluation": {"verdict": "aborted", "triage": "insufficient_evidence", "reasons": []},
        "result": {
            "errors": ["CANCELLED"],
            "stoppedSafely": True,
            "cancelled": True,
            "cancelState": "control_released",
            "controlReleased": True,
            "postState": {"status": "preReady", "masterId": 0, "maxInitOffsetDeg": 24.5},
        },
    }, [])
    QTest.qWait(120)
    assert st.s["motion"]["needsReset"] is True, "实机中止后必须提示待安全复位"
    assert st.s["motion"]["resetPanelOpen"] is True and st.s["motion"]["resetConfirmed"] is False
    reset_panel = view.rootObject().findChild(QObject, "motionResetPanel")
    assert reset_panel is not None and reset_panel.isVisible(), "实机停机后必须展示停后安全复位确认卡片"
    # 未勾选安全确认直接调 motion_reset 不得发出请求
    st.api.calls.clear()
    st.motion_reset()
    assert not any(c[1] == "/api/motion/reset" for c in st.api.calls), "未勾选安全确认时不得发起 /api/motion/reset"
    # 勾选安全确认但在综合体检执行中必须被互斥拦截
    st.set_motion_ui("resetConfirmed", True)
    st.s["activeInspectionMotion"] = {"executing": True, "mode": "remote", "motionPlanId": "insp-1"}
    st.motion_reset()
    assert not any(c[1] == "/api/motion/reset" for c in st.api.calls), "综合体检执行中不得并发发起安全复位"
    st.s["activeInspectionMotion"] = None
    # 模拟复位执行中：hasRunningRun=True，支持中途点击停止发送对应 resetPlanId
    orig_post_r = st.api.post
    orig_bg_r = st.bg
    reset_jobs = []
    def _reset_post(path, body=None, timeout=60):
        st.api.calls.append(("POST", path, body))
        if path == "/api/connect":
            return {"ok": True}
        if path == "/api/motion/reset":
            return {
                "ok": True,
                "executionId": (body or {}).get("motionPlanId") or "reset-1",
                "mode": "remote",
                "stoppedSafely": True,
                "alreadyAtInit": False,
                "movedJointIds": [13, 14],
                "result": {
                    "errors": [],
                    "stoppedSafely": True,
                    "cancelled": False,
                    "cancelState": None,
                    "controlReleased": True,
                    "alreadyAtInit": False,
                    "movedJointIds": [13, 14],
                    "postState": {"status": "preReady", "masterId": 0, "maxInitOffsetDeg": 0.2},
                },
            }
        if path == "/api/motion/cancel":
            return {"ok": True, "cancelled": True, "cancelState": "cancel_requested"}
        return orig_post_r(path, body, timeout=timeout)
    st.api.post = _reset_post
    st.bg = lambda fn: reset_jobs.append(fn)
    try:
        st.motion_reset()
        assert st.s["motion"]["resetting"] is True
        assert st.s["hasRunningRun"] is True, "安全复位进行中 hasRunningRun 必须为 True"
        assert st.s["motion"]["resetConfirmed"] is False, "单次安全确认发起后必须立即消费清空"
        rplan_id = st.s["motion"]["resetPlanId"]
        assert rplan_id, "安全复位必须分配可取消的 resetPlanId"
        # 复位中途调用 motion_cancel 必须携带同一个 resetPlanId，且早停锁存会阻止尚未发出的 /reset 真正下发
        st.motion_cancel()
        assert len(reset_jobs) == 2
        reset_jobs.pop(1)()  # 先跑 cancel 后台任务
        assert any(c[1] == "/api/motion/cancel" and (c[2] or {}).get("motionPlanId") == rplan_id for c in st.api.calls), \
            "复位中途点击停止必须向 /api/motion/cancel 发送本次 resetPlanId"
        # 放行被早停拦截的复位任务：应直接本地中止且保留 needsReset=True
        reset_jobs.pop(0)()
        assert st.s["motion"]["resetting"] is False
        assert st.s["motion"]["needsReset"] is True

        # 再发起一次未被取消的完整安全复位，验证正常到位后清空 needsReset 与 resetPanelOpen
        reset_jobs.clear()
        st.set_motion_ui("resetConfirmed", True)
        st.motion_reset()
        reset_jobs.pop(0)()
        assert st.s["motion"]["resetting"] is False
        assert st.s["motion"]["needsReset"] is False
        assert st.s["motion"]["resetPanelOpen"] is False
        assert st.s["hasRunningRun"] is False

        # 预检报错时不得附带虚假的「偏差超过 3°」报错，且保持 needsReset=True
        reset_jobs.clear()
        def _reset_post_err(path, body=None, timeout=60):
            if path == "/api/motion/reset":
                return {
                    "ok": True,
                    "executionId": (body or {}).get("motionPlanId") or "reset-err",
                    "mode": "remote",
                    "stoppedSafely": False,
                    "alreadyAtInit": False,
                    "movedJointIds": [],
                    "result": {
                        "errors": ["BUSY"],
                        "stoppedSafely": False,
                        "cancelled": False,
                        "controlReleased": False,
                        "movedJointIds": [],
                        "postState": {},
                    },
                }
            return _reset_post(path, body, timeout=timeout)
        st.api.post = _reset_post_err
        st.set_motion_ui("resetConfirmed", True)
        st.motion_reset()
        reset_jobs.pop(0)()
        assert st.s["motion"]["needsReset"] is True
        assert "偏离初始姿态超过 3°" not in (st.s["motion"]["resetError"] or ""), \
            f"预检报错不得拼接虚假偏差超限提示：{st.s['motion']['resetError']}"

        # P0-3：复位无错误结束但最大残余偏差 > 3° 时，保留 needsReset=True 并标记 resetReached=False（橙色警示，不报错阻断）
        reset_jobs.clear()
        def _reset_post_residual(path, body=None, timeout=60):
            if path == "/api/motion/reset":
                return {
                    "ok": True,
                    "executionId": (body or {}).get("motionPlanId") or "reset-res",
                    "mode": "remote",
                    "stoppedSafely": True,
                    "alreadyAtInit": False,
                    "resetReached": False,
                    "movedJointIds": [13, 15],
                    "result": {
                        "errors": [],
                        "stoppedSafely": True,
                        "cancelled": False,
                        "controlReleased": True,
                        "alreadyAtInit": False,
                        "resetReached": False,
                        "movedJointIds": [13, 15],
                        "postState": {"status": "preReady", "masterId": 0, "maxInitOffsetDeg": 8.5},
                    },
                }
            return _reset_post(path, body, timeout=timeout)
        st.api.post = _reset_post_residual
        st.set_motion_ui("resetConfirmed", True)
        st.motion_reset()
        reset_jobs.pop(0)()
        assert st.s["motion"]["needsReset"] is True, "残余偏差 > 3° 时必须保留 needsReset=True"
        assert st.s["motion"]["resetPanelOpen"] is True
        assert st.s["motion"]["resetError"] is None, "残余偏差警示不得作为红色错误阻断"
        assert st.s["motion"]["resetResult"]["resetReached"] is False

        # 用户新增需求 #1：即使 needsReset=True，安全复位面板也可通过「收起」收起，再次点安全复位可重新展开
        st.set_motion_ui("resetPanelOpen", False)
        app.processEvents()
        assert st.s["motion"]["needsReset"] is True
        assert st.s["motion"]["resetPanelOpen"] is False
        assert bool(reset_panel.property("visible")) is False, "点击收起后即使 needsReset=True 也必须允许收起复位面板"
        st.motion_open_reset_panel()
        app.processEvents()
        assert bool(reset_panel.property("visible")) is True, "再次点击安全复位应能重新展开复位面板"

        # 草稿自愈、409 不重试、未核对歧义草稿拦截、以及 2 条已核对草稿批量解决回归
        draft_retry_calls = []
        def _confirm_expired_post(path, body=None, timeout=60):
            if path == "/api/motion/confirm-faults":
                draft_retry_calls.append(dict(body or {}))
                if (body or {}).get("draftId") == "fd-expired-1":
                    raise APIError("故障申报草稿不存在或已过期，请重新解析", status=404, code="DRAFT_NOT_FOUND")
                if (body or {}).get("draftId") == "fd-robot-changed":
                    raise APIError("机器人连接或编号已变更，旧故障申报草稿已作废", status=409, code="ROBOT_CHANGED")
                return {"status": "confirmed", "faultConfirmationId": "fc-ok", "effectiveDisabledJointIds": list((body or {}).get("confirmedJointIds") or []), "savedToFleet": False}
            if path == "/api/motion/plan-suite":
                return {"steps": [{"testId": "CP-ARM-LEFT-FULL", "recommendedParams": {"scale": 0.5, "speedDegPerSec": 12}}], "disabledJointIds": list((body or {}).get("disabledJointIds") or [])}
            return _reset_post(path, body, timeout=timeout)
        st.api.post = _confirm_expired_post
        # 1) 404 DRAFT_NOT_FOUND 复核身份后剥离 draftId 重试一次成功
        st.s["motion"]["faultDraft"] = {"draftId": "fd-expired-1", "needsClarification": False}
        st._motion_pending_draft_ids = ["fd-expired-1"]
        st._motion_pending_drafts = {"fd-expired-1": {"draftId": "fd-expired-1", "needsClarification": False, "candidateIds": []}}
        st.s["motion"]["selectedJoints"] = [14]
        # 同时验证用户新增需求 #2：② 选择动作收起时，点击推荐完成后自动展开
        case_sec = view.rootObject().findChild(QObject, "motionCaseSection")
        assert case_sec is not None, "缺少 motionCaseSection 对象"
        case_sec.setProperty("expanded", False)
        app.processEvents()
        assert bool(case_sec.property("expanded")) is False
        reset_jobs.clear()
        st.motion_confirm_faults()
        reset_jobs.pop(0)()
        app.processEvents()
        assert len(draft_retry_calls) == 2, f"404 过期草稿应剥离旧 draftId 重试一次成功，实际调用次数 {len(draft_retry_calls)}"
        assert "draftId" not in draft_retry_calls[1]
        assert st.s["motion"]["faultDraft"] is None and st.s["motion"]["selectedJoints"] == [14]
        assert bool(case_sec.property("expanded")) is True, "点击推荐完成后若 ② 选择动作收起，必须自动展开并跳转"

        # 2) 409 ROBOT_CHANGED 必须立即终止并清草稿，严禁去掉 draftId 自动重提
        draft_retry_calls.clear()
        st.s["motion"]["faultDraft"] = {"draftId": "fd-robot-changed", "needsClarification": False}
        st._motion_pending_draft_ids = ["fd-robot-changed"]
        st._motion_pending_drafts = {"fd-robot-changed": {"draftId": "fd-robot-changed", "needsClarification": False, "candidateIds": []}}
        reset_jobs.clear()
        st.motion_confirm_faults()
        reset_jobs.pop(0)()
        assert len(draft_retry_calls) == 1, f"409 ROBOT_CHANGED 严禁自动重试，实际调用 {len(draft_retry_calls)} 次"
        assert st.s["motion"]["faultDraft"] is None

        # 3) P0-E：多组歧义（如膝盖 [4,10] + 肘部 [15,18]）只选一组时必须阻断，全部组满足才允许提交；无草稿普通确认必须发 clarificationResolved=False
        draft_retry_calls.clear()
        st.s["motion"]["faultDraft"] = {
            "draftId": "fd-ambig-multi",
            "needsClarification": True,
            "ambiguous": [
                {"question": "左膝还是右膝？", "candidates": [{"id": 4}, {"id": 10}]},
                {"question": "左肘还是右肘？", "candidates": [{"id": 15}, {"id": 18}]},
            ],
        }
        st.s["motion"]["selectedJoints"] = [4]  # 只选了第一组，漏了第二组
        reset_jobs.clear()
        st.motion_confirm_faults()
        assert len(reset_jobs) == 0 and len(draft_retry_calls) == 0, "多组歧义仅选一组时必须阻断提交"
        st.s["motion"]["selectedJoints"] = [4, 15]
        st.motion_confirm_faults()
        reset_jobs.pop(0)()
        assert len(draft_retry_calls) == 1 and draft_retry_calls[0].get("clarificationResolved") is True
        st.s["motion"]["faultDraft"] = None

        # 无草稿的普通手动确认必须传 clarificationResolved=False，防止服务端静默消解孤立草稿
        draft_retry_calls.clear()
        st._motion_pending_draft_ids = []
        st._motion_pending_drafts = {}
        st.s["motion"]["selectedJoints"] = [14]
        reset_jobs.clear()
        st.motion_confirm_faults()
        reset_jobs.pop(0)()
        assert len(draft_retry_calls) == 1 and draft_retry_calls[0].get("clarificationResolved") is False

        # P0-D：确认请求在途期间新增的手动关节不得被旧响应覆写丢失
        draft_retry_calls.clear()
        st.s["motion"]["selectedJoints"] = [4]
        reset_jobs.clear()
        st.motion_confirm_faults()
        st.motion_toggle_joint(14)  # 在途期间新增 J14
        reset_jobs.pop(0)()
        assert st.s["motion"]["selectedJoints"] == [4, 14], f"确认在途期间新增的 J14 不得被旧响应覆写，实际：{st.s['motion']['selectedJoints']}"

        # 4) P1-2：取消勾选已确认的临时故障关节时，必须向服务端发送 clearJointIds
        draft_retry_calls.clear()
        st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14]}]
        st.s["motion"]["confirmation"] = {"effectiveDisabledJointIds": [14, 15]}
        st.s["motion"]["selectedJoints"] = [14]
        reset_jobs.clear()
        st.motion_confirm_faults()
        reset_jobs.pop(0)()
        assert draft_retry_calls and draft_retry_calls[0].get("clearJointIds") == [15], f"取消勾选临时关节 J15 必须传 clearJointIds=[15]，实际：{draft_retry_calls}"

        # 5) P0-1 & P1-2：motion_parse_faults 与 motion_load_draft 均合并保留手动关节，且 load_draft 不卡死 faultParsing
        parse_payloads = []
        def _parse_post(path, body=None, timeout=60):
            if path == "/api/motion/parse-faults":
                parse_payloads.append(dict(body or {}))
                return {"draftId": "fd-parse-1", "resolvedJointIds": [4], "mergedDisabledJointIds": [4], "needsClarification": False}
            return _confirm_expired_post(path, body, timeout=timeout)
        st.api.post = _parse_post
        orig_get_r = st.api.get
        def _draft_get(path, params=None, timeout=30):
            if path == "/api/motion/fault-draft":
                return {"draftId": "fd-load-1", "resolvedJointIds": [10], "mergedDisabledJointIds": [10], "needsClarification": False}
            return orig_get_r(path, params, timeout=timeout)
        st.api.get = _draft_get
        try:
            st.s["motion"]["selectedJoints"] = [14]
            st.set_motion_ui("faultText", "左膝盖弯不了")
            reset_jobs.clear()
            st.motion_parse_faults()
            st.motion_load_draft("fd-load-1")
            assert len(reset_jobs) == 2
            reset_jobs.pop(1)()  # 先完成 load_draft
            assert st.s["motion"]["selectedJoints"] == [10, 14], "load_draft 必须合并保留手动 J14"
            reset_jobs.pop(0)()  # 再完成 parse_faults
            assert st.s["motion"]["faultParsing"] is False, "load_draft 不得导致 faultParsing 永久卡死"
            assert parse_payloads and parse_payloads[0].get("disabledJointIds") == [14]
            assert st.s["motion"]["selectedJoints"] == [4, 10, 14], f"解析结果必须合并保留已有手动/载入关节，实际：{st.s['motion']['selectedJoints']}"
        finally:
            st.api.get = orig_get_r

        # P0-F & P1-3：默认 /case 失败置 previewStale=True 阻断运行；caseLoading 期间切换模式不得永久卡住 caseLoading
        orig_get_cf = st.api.get
        def _fail_default_case(path, params=None, timeout=30):
            if path == "/api/motion/case":
                raise APIError("case timeout", status=504)
            return orig_get_cf(path, params, timeout=timeout)
        st.api.get = _fail_default_case
        try:
            reset_jobs.clear()
            st.motion_select_case("CP-HEAD-SWEEP")
            assert st.s["motion"]["caseLoading"] is True
            st.set_motion_ui("mode", "simulate")
            assert st.s["motion"]["caseLoading"] is True
            reset_jobs.pop(0)()
            assert st.s["motion"]["caseLoading"] is False
            assert st.s["motion"]["previewStale"] is True, "默认 /case 失败必须置 previewStale=True"
        finally:
            st.api.get = orig_get_cf
            st.s["motion"]["previewStale"] = False

        # 6) P0-B & P1-7：早停锁存与发前切换机器人均阻止发出 /api/motion/reset
        reset_sent = []
        def _reset_guard_post(path, body=None, timeout=60):
            reset_sent.append((path, dict(body or {})))
            return _reset_post(path, body, timeout=timeout)
        st.api.post = _reset_guard_post
        reset_jobs.clear()
        st.set_motion_ui("mode", "remote")
        st.set_motion_ui("resetConfirmed", True)
        st.motion_reset()
        assert st.s["motion"]["resetting"] is True
        st.motion_cancel()
        for fn in list(reset_jobs):
            fn()
        reset_jobs.clear()
        assert not any(p == "/api/motion/reset" for p, _ in reset_sent), f"早停锁存应阻止发出 /api/motion/reset，实际：{reset_sent}"
        assert st.s["motion"]["resetting"] is False

        # P0-B：复位请求发出前同会话主机器人 A -> B 切换，必须拦截绝不向 B 发 /reset
        reset_sent.clear()
        reset_jobs.clear()
        st.set_motion_ui("resetConfirmed", True)
        st.motion_reset()
        active_s["robot"] = {"id": "R99", "robotId": "R99", "host": "192.0.2.99", "user": "lemon", "port": 22}
        reset_jobs.pop(0)()
        assert not any(p == "/api/motion/reset" for p, _ in reset_sent), "切机后必须阻止向新机器人发出旧复位请求"
        assert st.s["motion"]["resetting"] is False
        active_s["robot"] = {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}

        # 7) P1-5 & P1-6 & P1-9：推荐参数透传、SJ-14 恢复默认并切回仿真不卡 previewStale、持久化 dict jointMetrics 与观察回填恢复
        st.motion_select_case_with_params("CP-ARM-LEFT-FULL", {"scale": 0.5, "speedDegPerSec": 12})
        assert st.s["motion"]["params"].get("scale") == "0.5" and st.s["motion"]["params"].get("speedDegPerSec") == "12"
        st.s["motion"]["caseLoading"] = False
        st.s["motion"]["casePreview"] = {"testCase": {"testId": "SJ-14", "lifecycle": "experimental", "allowCommissioning": True, "trajectorySpec": {"amplitudeDeg": 25, "maxSpeedDegPerSec": 25}}}
        st.s["motion"]["selectedCaseId"] = "SJ-14"
        st.s["motion"]["mode"] = "remote"
        st.motion_clear_params()
        assert st.s["motion"]["params"].get("amplitudeDeg") == "20" and st.s["motion"]["previewStale"] is False
        st.set_motion_ui("mode", "simulate")
        assert st.s["motion"]["previewStale"] is False
        from console_state.motion import slim_motion_record
        flat_persisted = slim_motion_record({
            "executionId": "ex-hist-1", "testId": "CP-HEAD-SWEEP", "mode": "remote",
            "verdict": "abnormal", "triage": "suspected_device", "errors": ["FEEDBACK_TIMEOUT"],
            "stoppedSafely": True, "cancelled": False,
            "jointMetrics": {"21": {"maxAbsErrorDeg": 1.2, "withinThresholds": True}},
            "observation": {"physicalMotionMatchesPreview": True, "directionCorrect": False, "notes": "方向反了"},
        })
        assert flat_persisted["evaluation"]["verdict"] == "abnormal"
        assert flat_persisted["result"]["errors"] == ["FEEDBACK_TIMEOUT"]
        assert flat_persisted["result"]["isPersistedSummary"] is True
        assert len(flat_persisted["evaluation"]["joints"]) == 1 and flat_persisted["evaluation"]["joints"][0]["id"] == 21
        st.s["motion"]["executions"] = [flat_persisted]
        st.s["motion"]["persistedExecutions"] = [flat_persisted, slim_motion_record({"executionId": "ex-hist-2", "testId": "CP-ARMS-FULL", "verdict": "pass"})]
        st.motion_load_execution("ex-hist-1")
        assert st.s["motion"]["observation"]["physicalMotionMatchesPreview"] is True
        assert st.s["motion"]["observation"]["directionCorrect"] is False
        assert st.s["motion"]["observation"]["notes"] == "方向反了", "载入历史记录必须恢复已有现场观察，不得清空"

        # 8) P1-1 & P2-8 & P0-2：复位/执行进行中切换至另一会话，原回调只释放全局锁，不得覆盖新会话的 record / needsReset / resetResult
        st.api.post = _reset_post
        st.set_motion_ui("mode", "remote")
        st.set_motion_ui("resetConfirmed", True)
        reset_jobs.clear()
        st.motion_reset()
        assert st.s["motion"]["resetting"] is True
        other_sess = st.create_session("另一台机器人会话", inherit_robot=False)
        st.select_session(other_sess["id"])
        assert st.s["motion"]["needsReset"] is False
        assert st.s["motion"]["saveToFleet"] is False
        assert st.s["motion"]["executions"] == []
        reset_jobs.pop(0)()
        assert st.s["motion"]["resetting"] is False
        assert st.s["hasRunningRun"] is False
        assert st.s["motion"]["resetResult"] is None, "原会话复位结果不得串入切换后的新会话"
        # 验证 _apply_exec_result(same_target=False) 只解全局锁不污染当前会话 record / needsReset
        st.s["motion"]["executing"] = True
        st._apply_exec_result(st.s["motion"], {"executionId": "old-ex", "mode": "remote", "result": {"cancelled": True, "errors": ["CANCELLED"], "controlReleased": True}, "evaluation": {}}, None, same_target=False)
        assert st.s["motion"]["executing"] is False
        assert st.s["motion"]["record"] is None and st.s["motion"]["needsReset"] is False
        st.select_session(active_s["id"])
        st.delete_session(other_sess["id"])
    finally:
        st.api.post = orig_post_r
        st.bg = orig_bg_r
        active_s["robot"] = prev_robot_ref
        active_s["robots"] = prev_robots_ref
        st.s["motion"]["mode"] = "simulate"
        st.s["motion"]["resetResult"] = None
        st.s["motion"]["needsReset"] = False
        st.s["motion"]["resetPanelOpen"] = False
        st.notify()

    # 切换隔离关节及全部 4 条隔离变更路径均必须作废旧 prepared 并复原 preview 为默认 3D 预演
    def _seed_prepared_with_custom_preview():
        st.s["motion"]["selectedCaseId"] = "CP-HEAD-SWEEP"
        st._default_motion_preview_by_case = {
            "CP-HEAD-SWEEP": {"caseId": "CP-HEAD-SWEEP", "prepared": False, "durationSec": 22.5, "frames": []}
        }
        st.s["motion"]["preview"] = {"caseId": "CP-HEAD-SWEEP", "prepared": True, "durationSec": 12.5, "frames": []}
        st.s["motion"]["prepared"] = {"motionPlanId": "old-plan", "disabledJointIds": [14], "testCase": {"testId": "CP-HEAD-SWEEP"}}
        st.s["motion"]["approval"]["confirm"] = True
    _seed_prepared_with_custom_preview()
    st.motion_toggle_joint(4)
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["approval"]["confirm"] is False
    assert st.s["motion"]["preview"]["prepared"] is False, "作废 prepared 时必须复原默认预演 preview"

    # P0-2(1) 确认隔离
    _seed_prepared_with_custom_preview()
    st.motion_confirm_faults()
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "确认隔离必须作废旧 prepared"
    # P0-2(2) + P0-3 回归：清除临时隔离仅清除临时追加关节，严禁误解除台账固有坏关节（如 R01 的 J14）
    _seed_prepared_with_custom_preview()
    st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14]}]
    st.active_session()["robot"] = {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"
    st.s["motion"]["selectedJoints"] = [4, 14]
    st.s["motion"]["confirmation"] = {"effectiveDisabledJointIds": [4, 14]}
    st.api.fleet_keep_j14 = True
    st.api.calls.clear()
    st.motion_clear_confirmation()
    clear_calls = [c for c in st.api.calls if c[1] == "/api/motion/confirm-faults"]
    assert any(c[1] == "/api/fleet" for c in st.api.calls), "已连接机器人清除临时隔离前必须实时拉取 /api/fleet"
    assert clear_calls and clear_calls[-1][2].get("clearJointIds") == [4], f"只应清除临时关节 J4，不得包含台账固有坏关节 J14：{clear_calls}"
    assert st.s["motion"]["selectedJoints"] == [14], f"清除临时隔离后必须保留服务端回填的台账故障关节 [14]，实际为 {st.s['motion']['selectedJoints']}"
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "清除隔离必须作废旧 prepared"

    # P0-3(r4-1) 回归：写入台账(saveToFleet=True)后同步刷新台账缓存，紧接着清除临时隔离绝不误清刚写入台账的关节(如 J13)
    st.s["fleetRobots"] = []  # 故意清空旧缓存
    st.s["motion"]["selectedJoints"] = [13, 14]
    st.s["motion"]["saveToFleet"] = True
    st.api.calls.clear()
    st.motion_confirm_faults()
    r01_cached = next((r for r in (st.s.get("fleetRobots") or []) if r.get("id") == "R01"), None)
    assert r01_cached and 13 in (r01_cached.get("disabledJointIds") or []), f"saveToFleet 后必须同步刷新台账缓存：{st.s.get('fleetRobots')}"
    st.s["motion"]["saveToFleet"] = False
    st.s["motion"]["selectedJoints"] = [4, 13, 14]
    st.api.calls.clear()
    st.motion_clear_confirmation()
    clear_calls2 = [c for c in st.api.calls if c[1] == "/api/motion/confirm-faults"]
    assert clear_calls2 and clear_calls2[-1][2].get("clearJointIds") == [4], f"写入台账后立即清除只应清除临时 J4，实际：{clear_calls2}"
    assert st.s["motion"]["selectedJoints"] == [13, 14], f"刚写入台账的 J13 与原有 J14 均必须保留，实际：{st.s['motion']['selectedJoints']}"

    # P0-3(r4-2) 回归：已连接机器人但 GET /api/fleet 失败时必须阻断清除并 Toast 失败，绝不以过期/空缓存误清
    st.s["motion"]["selectedJoints"] = [4, 13, 14]
    st.s["toasts"] = []
    st.api.fleet_get_fail = True
    st.api.calls.clear()
    st.motion_clear_confirmation()
    assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), "台账拉取失败时严禁调用 /api/motion/confirm-faults"
    assert st.s["motion"]["selectedJoints"] == [4, 13, 14], "台账拉取失败时不得改动 selectedJoints"
    assert st.s["motion"]["confirming"] is False, "台账拉取失败阻断后必须复位 confirming"
    assert any(t.get("tone") == "fail" and "阻断" in t.get("title", "") for t in st.s["toasts"]), st.s["toasts"]
    st.api.fleet_get_fail = False

    # P0-1(r5 + r6) 回归：robots=[None] / disabledJointIds=None / 台账缺失 / 编号地址错配 / 重复记录均严格阻断清除并复位 confirming
    for bad_payload, desc in (
        ({"robots": [None]}, "robots 含非 dict 条目"),
        ({"robots": [{"id": "R01", "host": "192.0.2.11", "disabledJointIds": None}]}, "disabledJointIds=None"),
        ({"robots": [{"id": "R02", "host": "192.0.2.12", "disabledJointIds": []}]}, "带 robotId 但台账查无此机"),
        ({"robots": [
            {"id": "R01", "host": "192.0.2.11", "disabledJointIds": [14]},
            {"id": "R01", "host": "192.0.2.99", "disabledJointIds": []},
        ]}, "台账存在重复 ID"),
    ):
        st.s["motion"]["selectedJoints"] = [4, 14]
        st.s["toasts"] = []
        st.api.fleet_raw_override = bad_payload
        st.api.calls.clear()
        st.motion_clear_confirmation()
        assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), f"{desc} 必须阻断清除"
        assert st.s["motion"]["selectedJoints"] == [4, 14], f"{desc} 不得改动 selectedJoints"
        assert st.s["motion"]["confirming"] is False, f"{desc} 阻断后必须复位 confirming"
        assert any(t.get("tone") == "fail" and "阻断" in t.get("title", "") for t in st.s["toasts"]), (desc, st.s["toasts"])

    # P0-1(r6) 错配回归：R02@.11 与台账 R02@.12 + R01@.11(J14) 错配必须阻断清除
    st.active_session()["robot"] = {"id": "R02", "robotId": "R02", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R02"
    st.api.fleet_raw_override = {"robots": [
        {"id": "R02", "host": "192.0.2.12", "disabledJointIds": []},
        {"id": "R01", "host": "192.0.2.11", "disabledJointIds": [14]},
    ]}
    st.s["motion"]["selectedJoints"] = [4, 14]
    st.s["toasts"] = []
    st.api.calls.clear()
    st.motion_clear_confirmation()
    assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), "R02@.11 与台账错配必须阻断清除"
    assert st.s["motion"]["confirming"] is False, "错配阻断后必须复位 confirming"
    assert any(t.get("tone") == "fail" and "不一致" in t.get("message", "") for t in st.s["toasts"]), st.s["toasts"]
    st.api.fleet_raw_override = None
    st.active_session()["robot"] = {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"

    # P0-2(r6) 回归：创建服务端会话期间头部插入新本地会话 B，sessions 必须保持 [B, A] 不被旧 idx 覆盖成 [A, A]
    orig_sessions = list(st.s["sessions"])
    orig_active_id = st.s["activeSessionID"]
    sess_a = {"id": "sess-A", "title": "A", "messages": [], "robot": None, "serverId": None}
    sess_b = {"id": "sess-B", "title": "B", "messages": [], "robot": None, "serverId": None}
    st.s["sessions"] = [sess_a]
    st.s["activeSessionID"] = "sess-A"
    orig_api_post = st.api.post
    def _post_with_head_insert(path, body=None, timeout=30):
        if path == "/api/sessions":
            st.s["sessions"].insert(0, sess_b)
            return {"session": {"id": "srv-A-new"}}
        return orig_api_post(path, body, timeout)
    st.api.post = _post_with_head_insert
    new_srv_id = st._ensure_server_session_id("sess-A")
    st.api.post = orig_api_post
    assert new_srv_id == "srv-A-new"
    assert [s["id"] for s in st.s["sessions"]] == ["sess-B", "sess-A"], f"头部插入新会话后 sessions 不得被旧 idx 覆盖成 [A, A]：{[s['id'] for s in st.s['sessions']]}"
    assert st.s["sessions"][0].get("serverId") is None and st.s["sessions"][1].get("serverId") == "srv-A-new"
    st.s["sessions"] = orig_sessions
    st.s["activeSessionID"] = orig_active_id

    # P0-3(r6) 回归：self.bg 抛异常时 confirming 立即复位为 False
    orig_bg = st.bg
    def _failing_bg(fn):
        raise RuntimeError("模拟后台调度器异常")
    st.bg = _failing_bg
    st.s["motion"]["selectedJoints"] = [4, 14]
    st.motion_confirm_faults()
    assert st.s["motion"]["confirming"] is False, "motion_confirm_faults 中 self.bg 抛异常时 confirming 必须立即复位 False"
    st.motion_clear_confirmation()
    assert st.s["motion"]["confirming"] is False, "motion_clear_confirmation 中 self.bg 抛异常时 confirming 必须立即复位 False"
    st.bg = orig_bg

    # P0-2(r5) 回归：confirming=True 互斥防并发 + 清除途中切换会话不向新会话误发请求且不回写污染
    st.s["motion"]["selectedJoints"] = [4, 14]
    st._defer_bg = True
    st.api.calls.clear()
    st.motion_clear_confirmation()
    assert st.s["motion"]["confirming"] is True, "清除进行中 confirming 必须为 True"
    assert len(st._queued_bg) == 1
    # confirming=True 时并发触发 confirm / clear 均必须直接忽略
    st.motion_confirm_faults()
    st.motion_clear_confirmation()
    assert len(st._queued_bg) == 1, "confirming=True 时不得并发派发新的 confirm/clear 任务"
    # 清除任务尚未执行时切换到另一个会话，冲刷后台任务后不得向新会话发 POST，且必须复位 confirming
    orig_sid = st.s["activeSessionID"]
    st.s["sessions"].append({"id": "sess-other", "title": "其他会话", "messages": [], "robot": None, "serverId": "srv-other"})
    st.s["activeSessionID"] = "sess-other"
    st._defer_bg = False
    st.flush_bg()
    assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), f"切换会话后不得向新会话发 confirm-faults：{st.api.calls}"
    assert st.s["motion"]["confirming"] is False, "切换会话中止后必须复位 confirming"
    st.s["activeSessionID"] = orig_sid
    st.s["sessions"] = [s for s in st.s["sessions"] if s.get("id") != "sess-other"]

    # 恢复 R01 模拟台账
    st.api.fleet_robots_live[0]["disabledJointIds"] = [14]
    st.api.fleet_keep_j14 = False
    st.active_session()["robot"] = None
    st.active_session()["serverConnectKey"] = None

    # P1-1 回归：切换模式或修改幅度/速度/倍率必须同步作废旧 prepared 并复原默认预演 preview
    _seed_prepared_with_custom_preview()
    st.s["motion"]["mode"] = "remote"
    st.set_motion_ui("mode", "simulate")
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "切换模式必须复原默认 preview"
    _seed_prepared_with_custom_preview()
    st.set_motion_ui("paramAmplitude", "12")
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "改幅度参数必须复原默认 preview"
    # P0-2(3) 载入历史草稿
    _seed_prepared_with_custom_preview()
    st.s["motion"]["faultDraftHistory"] = [{"draftId": "d1", "proposedJointIds": [13]}]
    st.motion_load_draft("d1")
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "载入历史草稿必须作废旧 prepared"
    # P0-2(4) 模型提案写入隔离关节
    _seed_prepared_with_custom_preview()
    st.run_proposal({"action": "motion_fault_review", "proposedJointIds": [14]})
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "模型提案写关节必须作废旧 prepared"
    # P0-2(5) motion_execute 必须锁定 prepared.disabledJointIds 快照而非当前 selectedJoints（仿真零确认直跑）
    st.s["motion"]["selectedJoints"] = [1, 2, 3]
    st.s["motion"]["prepared"] = {
        "motionPlanId": "snap-plan", "mode": "simulate", "disabledJointIds": [14],
        "testCase": {"testId": "CP-HEAD-SWEEP", "jointIds": [21, 22], "lifecycle": "hardware_approved", "requiresSuspension": False},
        "requiredApprovals": {"suspensionRequired": False, "commissioningRequired": False, "suspensionKeys": []},
    }
    st.api.calls.clear()
    st.motion_execute()
    exec_calls = [c for c in st.api.calls if c[1] == "/api/motion/execute"]
    assert exec_calls and exec_calls[-1][2].get("disabledJointIds") == [14], f"execute 必须锁定 prepared.disabledJointIds 快照，实际为 {exec_calls}"

    # P0-3 回归：精确原文读取切换至资料阅读视图并写入 kbItem / kbItemError；热力图代次防覆盖；报告读取报错记录 reportError
    st.s["kbCatalog"] = {
        "K1": {"robotProfiles": [{"profileId": "roban_1_0", "robotModel": "Roban 1.0", "os": "Ubuntu 16.04", "rosDistro": "kinetic", "preferredPython": "python"}]},
        "K2": {"experiments": [{"id": "exp1", "name": "通用实验前整机只读自检", "mode": "hardware", "courseWeeks": ["第1周"], "summary": "覆盖 SSH 与 BodyHub 检查", "relatedPackages": ["bodyhub_new"]}]},
        "K3": {"documents": [{"doc": "ROBAN机器人使用入门", "title": "ROBAN机器人使用入门", "sourceKind": "official_manual", "pages": 43}]},
        "K4": {"casesCount": 6},
    }
    st.kb_set_view_mode("usage")
    assert st.s["kbViewMode"] == "usage"
    st.kb_open_item("K1", "roban_1_0", "robot_profile", 0)
    assert st.s["kbViewMode"] == "browse" and st.s["kbItem"] and st.s["kbItem"]["id"] == "roban_1_0", st.s["kbItem"]
    st.kb_open_item("K2", "exp1", "experiment_profile", 0)
    assert st.s["kbItem"] and st.s["kbItem"]["id"] == "exp1", st.s["kbItem"]
    st.kb_open_item("K3", "doc-err", "official_manual", 1)
    assert st.s["kbItemError"] and st.s["kbItem"] is None, f"K3 原文接口报错必须填充 kbItemError 并清空旧 kbItem，实际为 {st.s['kbItemError']} / {st.s['kbItem']}"
    st.kb_open_item("K3", "ROBAN机器人使用入门", "official_manual", 1)
    assert st.s["kbItemError"] == "" and st.s["kbItem"]["id"] == "ROBAN机器人使用入门"
    # 热力图窗口切换请求代次防旧响应覆盖
    st._defer_bg = True
    st.load_kb_heatmap("90")
    old_hm_cb = st._queued_bg.pop(0)
    st.load_kb_heatmap("7")
    new_hm_cb = st._queued_bg.pop(0)
    st._defer_bg = False
    new_hm_cb()
    st.s["kbHeatmap"]["_tag"] = "7d"
    old_hm_cb()
    assert st.s["kbHeatmap"].get("_tag") == "7d", "旧时间窗口的热力图响应不得覆盖新窗口"
    # 报告读取失败写入 reportError 而非永久转圈
    st.load_report("err-report")
    assert st.s.get("reportError"), "报告加载失败必须记录 reportError"
    st.s["reportID"] = None
    st.s["reportError"] = ""

    # P0-4 回归：诊断图片严格上限 6 张
    import tempfile
    st.s["diagnosis"]["images"] = []
    st.s["toasts"] = []
    tmp_imgs = []
    with tempfile.TemporaryDirectory() as td:
        png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
        for i in range(8):
            p = Path(td) / f"img_{i}.png"
            p.write_bytes(png_bytes)
            tmp_imgs.append(str(p))
        st.add_diagnosis_images(tmp_imgs)
    assert len(st.s["diagnosis"]["images"]) == 6, f"诊断图片应严格限 6 张，实际 {len(st.s['diagnosis']['images'])}"
    assert any("最多上传 6 张" in t.get("title", "") for t in st.s["toasts"]), st.s["toasts"]
    st.s["diagnosis"]["images"] = []

    # P1-3 回归（重构后）：聊天带图保留在当前会话内完成多模态分析，同样严格执行 6 张上限截断并提示
    st.s["route"] = "chat"
    st.s["pendingImages"] = []
    st.s["toasts"] = []
    st.s["pendingImages"] = [{"id": f"p{i}", "name": f"p{i}.png", "mime": "image/png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"} for i in range(8)]
    st.s["composerText"] = "多图上限验证"
    st.s["modelStatus"] = {"configured": False}
    st.send_composer_message()
    active_sess = st.active_session()
    user_msgs = [m for m in (active_sess or {}).get("messages", []) if m.get("type") == "user"]
    assert user_msgs and len(user_msgs[-1].get("attachments") or []) == 6, f"会话消息附件应限 6 张，实际 {user_msgs[-1] if user_msgs else None}"
    assert st.s["route"] == "chat", f"聊天带图应留在会话内，不应跳转表单页，实际 {st.s['route']}"
    # 斜杠别名大小写兼容
    from intents import command_named
    assert command_named("VISUAL")["run"] == "diagnosis"
    assert command_named("reports")["run"] == "reports"
    st.s["pendingImages"] = [{"id": "img1", "name": "test.png", "mime": "image/png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"}]
    st.s["composerText"] = "左臂异常"
    st.send_composer_message()
    assert st.s["route"] == "chat"
    assert st.s["pendingImages"] == []

    # 精确原文读取：K3 调用 /api/knowledge/item 并传 layer/id/page/courseOnly=1
    st.api.calls.clear()
    st.kb_open_item("K3", "ROBAN机器人使用入门", "official_manual", 6)
    item_calls = [c for c in st.api.calls if c[1] == "/api/knowledge/item"]
    assert item_calls and item_calls[-1][2].get("id") == "ROBAN机器人使用入门" and item_calls[-1][2].get("page") == 6 and item_calls[-1][2].get("courseOnly") == "1", item_calls
    # 本地源文件安全边界：合法相对路径解析成功，穿越/绝对路径/非法扩展名拦截
    ok_path, ok_err = st._resolve_kb_local_file("knowledge", "robot-profiles.json")
    assert ok_path is not None and ok_err == "", (ok_path, ok_err)
    for bad_rel in ("../README.md", "/etc/passwd", "C:\\Windows\\win.ini", "manuals/pdf/a.exe", "a:stream.md"):
        bp, berr = st._resolve_kb_local_file("knowledge", bad_rel)
        assert bp is None and berr, f"非法路径必须被拦截：{bad_rel}"

    # 全站 QML -> Python @Slot 签名与参数个数完整性自动校验
    import re as _re
    mo = st.metaObject()
    slot_arities = {}
    for idx in range(mo.methodCount()):
        m_info = mo.method(idx)
        m_name = bytes(m_info.name()).decode("utf-8", "ignore")
        slot_arities.setdefault(m_name, set()).add(m_info.parameterCount())
    for qml_file in sorted((ROOT / "qml").rglob("*.qml")):
        src = qml_file.read_text(encoding="utf-8")
        for m_call in _re.finditer(r"\bapp\.([A-Za-z_][A-Za-z0-9_]*)\s*\(", src):
            fname = m_call.group(1)
            # 简单计数顶层逗号以得出实参个数
            pos = m_call.end()
            depth = 1
            in_str = None
            has_content = False
            commas = 0
            while pos < len(src) and depth > 0:
                ch = src[pos]
                if in_str:
                    if ch == "\\" and pos + 1 < len(src):
                        pos += 2
                        continue
                    if ch == in_str:
                        in_str = None
                else:
                    if ch in ("'", '"'):
                        in_str = ch
                        has_content = True
                    elif ch in "([{":
                        depth += 1
                        has_content = True
                    elif ch in ")]}":
                        depth -= 1
                    elif ch == "," and depth == 1:
                        commas += 1
                    elif not ch.isspace() and depth == 1:
                        has_content = True
                pos += 1
            argc = (commas + 1) if has_content else 0
            assert fname in slot_arities, f"{qml_file.name} 调用了未注册为 @Slot 的 app.{fname}"
            assert argc in slot_arities[fname], f"{qml_file.name} 调用 app.{fname} 传参 {argc} 个，但已注册槽参数个数为 {slot_arities[fname]}"

    # 真实 QML 脚本直接调用 set_form_field / toast / start_action_run 验证运行时绑定
    from PySide6.QtQml import QQmlComponent
    bridge_comp = QQmlComponent(view.engine())
    bridge_comp.setData(b'''
import QtQuick
QtObject {
    function runCalls() {
        app.set_form_field("diagnosis", "description", "QML_REAL_DIAG_TEXT");
        app.set_form_field("calibration", "jointId", 14);
        app.toast("QML_TOAST_TITLE", "QML_TOAST_BODY", "info");
        app.start_action_run("demo", "camera");
    }
}
''', QUrl.fromLocalFile(str(ROOT / "qml/_bridge_test.qml")))
    bridge_obj = bridge_comp.create(view.rootContext())
    assert bridge_obj is not None, bridge_comp.errorString()
    bridge_obj.runCalls()
    assert st.s["diagnosis"]["description"] == "QML_REAL_DIAG_TEXT"
    assert st.s["calibrationForm"]["jointId"] == 14
    assert any(t.get("title") == "QML_TOAST_TITLE" for t in st.s["toasts"])
    bridge_obj.deleteLater()

    # WCAG 对比度验证：faint / warn / orange / red 在浅深双主题均达标
    from PySide6.QtGui import QColor
    def _rel_lum(qcolor):
        def _lin(c):
            return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
        return 0.2126 * _lin(qcolor.redF()) + 0.7152 * _lin(qcolor.greenF()) + 0.0722 * _lin(qcolor.blueF())
    def _contrast(c1, c2):
        l1, l2 = _rel_lum(c1), _rel_lum(c2)
        hi, lo = max(l1, l2), min(l1, l2)
        return (hi + 0.05) / (lo + 0.05)
    for th in ("light", "dark"):
        palette.set_theme(th)
        assert _contrast(palette.faint, palette.panel) >= 4.5, (th, "faint/panel")
        assert _contrast(palette.faint, palette.panelAlt) >= 4.5, (th, "faint/panelAlt")
        assert _contrast(palette.warn, palette.panel) >= 4.5, (th, "warn/panel")
        assert _contrast(palette.orange, palette.panel) >= 4.5, (th, "orange/panel")
        assert _contrast(palette.red, palette.panel) >= 4.5, (th, "red/panel")
        amber_fg = palette.accentInk if th == "dark" else QColor("#ffffff")
        assert _contrast(amber_fg, palette.orange) >= 4.5, (th, "amber btn")
        danger_bg = QColor("#B83226") if th == "dark" else palette.red
        assert _contrast(QColor("#ffffff"), danger_bg) >= 4.5, (th, "danger btn")
        # P1(r4) 深/浅色热力图全区间（含 intensity=0.6）纯黑/纯白择优对比度恒 >= 4.5:1
        for intensity_i in range(0, 11):
            intensity = intensity_i / 10.0
            alpha = max(0.14, intensity * 0.8)
            comp = QColor.fromRgbF(
                palette.panel.redF() * (1 - alpha) + palette.accent.redF() * alpha,
                palette.panel.greenF() * (1 - alpha) + palette.accent.greenF() * alpha,
                palette.panel.blueF() * (1 - alpha) + palette.accent.blueF() * alpha,
            )
            best_c = max(_contrast(QColor("#000000"), comp), _contrast(QColor("#ffffff"), comp))
            assert best_c >= 4.5, (th, intensity, best_c)
    palette.set_theme("light")
    for sheet in ("connect", "codeRepair"):
        st.s["sheet"] = sheet
        st.notify()
        QTest.qWait(150)
    st.s["sheet"] = None
    # 7. 第 4 轮视觉与交互专项回归：SelectField 下拉绑定 / MotionPage Flow 无 anchors / KBPage K1-K4 目录渲染 / 导航收拢三页签 / 字体与去内部规则
    st.s["kbCatalog"] = {
        "K1": {
            "robotProfiles": [
                {"profileId": "roban_1_0", "robotModel": "Roban 1.0", "reviewStatus": "verified_with_lab_unit",
                 "os": "Ubuntu 16.04 LTS", "rosDistro": "kinetic", "preferredPython": "python"},
            ],
            "rosNodesCount": 8,
            "interfaceCount": 17,
        },
        "K2": {
            "experiments": [
                {"id": "exp1", "name": "通用实验前整机只读自检", "courseWeeks": ["第1周"], "mode": "hardware",
                 "summary": "覆盖 SSH 与 BodyHub 检查", "relatedPackages": ["bodyhub_new"]},
            ],
        },
        "K3": {
            "documents": [
                {"doc": "ROBAN机器人使用入门", "title": "ROBAN机器人使用入门", "sourceKind": "official_manual", "pages": 43, "chunks": 44},
                {"doc": "leju_lib_pkg", "title": "leju_lib_pkg 接口摘要", "sourceKind": "source_digest", "pages": 0, "chunks": 12},
            ],
            "officialManualsCount": 1,
            "sourceDigestsCount": 1,
            "projectDocsCount": 0,
        },
        "K4": {"casesCount": 6},
    }
    st.s["kb"] = {
        "summary": {"cases": 6, "learned": 1, "autoRepairable": 3, "events": 0, "degraded": 0},
        "cases": [
            {"id": f"c{i}", "title": f"测试案例 {i}", "component": "camera", "autoRepairable": i % 2 == 0, "source": "seed", "stats": {"attempts": 2, "successes": 2}}
            for i in range(1, 7)
        ],
        "events": [],
    }
    st.notify()
    for route in ("kb", "diagnosis", "calibration", "reports", "safety"):
        st.navigate(route)
        QTest.qWait(150)

    # 导航收拢：inspect 记忆上次检测与标定子页，且旧直达路由保持兼容
    st.navigate("motion")
    assert st.s["route"] == "motion" and st.s["lastInspectRoute"] == "motion"
    st.navigate("diagnosis")
    assert st.s["route"] == "diagnosis" and st.s["lastInspectRoute"] == "diagnosis"
    st.navigate("kb")
    st.navigate("inspect")
    assert st.s["route"] == "diagnosis", "点击检测与标定应回到上次停留子页"
    st.navigate("calibration")
    assert st.s["route"] == "calibration" and st.s["lastInspectRoute"] == "calibration"

    # SelectField 真实实例化 + 打开 Popup + 无效 key 反馈 + activated 单一提交
    sf_view = QQuickWidget()
    sf_view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    sf_view.resize(320, 320)
    sf_warnings = []
    sf_view.engine().setOutputWarningsToStandardError(False)
    sf_view.engine().warnings.connect(lambda errs: sf_warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        sf_view.rootContext().setContextProperty(name, obj)
    sf_host_qml = ROOT / "qml/components"
    sf_view.setSource(QUrl.fromLocalFile(str(sf_host_qml / "SelectField.qml")))
    sf_view.show()
    sf_root = sf_view.rootObject()
    assert sf_root is not None, sf_warnings
    sf_root.setProperty("options", [
        {"key": "a", "label": "选项 A"},
        {"key": "b", "label": "选项 B"},
        {"key": "c", "label": "选项 C"},
    ])
    sf_root.setProperty("currentKey", "b")
    QTest.qWait(60)
    assert sf_root.property("count") == 3, f"SelectField count 应为 3，实际为 {sf_root.property('count')}"
    assert sf_root.property("currentIndex") == 1, f"SelectField currentIndex 应为 1，实际为 {sf_root.property('currentIndex')}"
    assert sf_root.property("popupImplicitHeight") >= 90, f"SelectField Popup 高度不得塌陷，实际为 {sf_root.property('popupImplicitHeight')}"
    # 打开真实 Popup 并通过键盘交互（Down + Return）走完整 UI 选择链路
    sf_open_comp = QQmlComponent(sf_view.engine())
    sf_open_comp.setData(b'''
import QtQuick
QtObject {
    function openPopup(cb) { cb.forceActiveFocus(); cb.popup.open(); }
    function popupOpen(cb) { return cb.popup.visible; }
}
''', QUrl.fromLocalFile(str(ROOT / "qml/_open_test.qml")))
    sf_opener = sf_open_comp.create(sf_view.rootContext())
    assert sf_opener is not None, sf_open_comp.errorString()
    picked_keys = []
    sf_root.picked.connect(lambda k: picked_keys.append(k))
    sf_opener.openPopup(sf_root)
    QTest.qWait(80)
    assert sf_root.property("popupItemCount") == 3, f"SelectField 打开 Popup 后项数应为 3，实际为 {sf_root.property('popupItemCount')}"
    QTest.keyClick(sf_view, Qt.Key_Down)
    QTest.qWait(40)
    QTest.keyClick(sf_view, Qt.Key_Return)
    QTest.qWait(60)
    assert picked_keys == ["c"], f"SelectField 真实 Popup 键盘选择第 3 项应发出 picked('c')，实际为 {picked_keys}"
    sf_opener.deleteLater()
    # 未匹配非空 key 应返回 -1 并标记 invalidSelection
    sf_root.setProperty("currentKey", "missing_key")
    QTest.qWait(40)
    assert sf_root.property("currentIndex") == -1 and sf_root.property("invalidSelection") is True
    sf_view.close()
    sf_view.deleteLater()

    # 静态源码结构断言
    select_qml = (ROOT / "qml/components/SelectField.qml").read_text(encoding="utf-8")
    assert "model: root.options" in select_qml and "Segoe UI" not in select_qml and 'textRole: "label"' in select_qml
    pill_qml = (ROOT / "qml/components/Pill.qml").read_text(encoding="utf-8")
    assert "property bool uppercase: false" in pill_qml
    main_py = (ROOT / "py/main.py").read_text(encoding="utf-8")
    assert 'QFont("Microsoft YaHei UI"' in main_py and 'QQuickStyle.setStyle("Basic")' in main_py
    motion_qml = (ROOT / "qml/pages/MotionPage.qml").read_text(encoding="utf-8")
    assert "本地规则 + DeepSeek 按需复核" not in motion_qml and "本地规则" not in motion_qml
    assert "root.prepared.disabledJointIds" in motion_qml
    assert "previewDisabledJoints()" in motion_qml
    assert "OverviewData.hwLabel(" not in motion_qml
    assert '"检测轴 "' not in motion_qml
    # 运动测试页交互重构防回归：已移除快捷预设、参考决策树、多勾与手输停机框、保存调试轨迹产物与 Debug 栏，保留单勾确认与 ≥12px 字号
    assert "快捷预设" not in motion_qml and "MotionDecisionTree" not in motion_qml and "降级决策树" not in motion_qml
    assert "保存调试轨迹产物" not in motion_qml and "立即停止方式（必填）" not in motion_qml
    assert "生成仿真预演计划" not in motion_qml and "生成实机预演计划" not in motion_qml
    assert "motionModeDebug" not in motion_qml and "debug_remote" not in motion_qml and "实机预览" not in motion_qml
    assert "motionRunConfirmCheck" in motion_qml and "motionRunBtn" in motion_qml
    assert "motionCancelBtn" in motion_qml and "motionSafeResetBtn" in motion_qml
    assert "motionResetConfirmCheck" in motion_qml and "motionResetConfirmBtn" in motion_qml
    from server_launcher import BACKEND_WATCH_FILES
    assert ("skills", "motion-run.js") in BACKEND_WATCH_FILES
    assert ("tools", "motion_executor.py") in BACKEND_WATCH_FILES
    import re
    tiny_fonts = [int(x) for x in re.findall(r"font\.pixelSize:\s*(\d+)", motion_qml) if int(x) < 12]
    assert not tiny_fonts, f"MotionPage.qml 不得存在小于 12px 的字号：{tiny_fonts}"
    # 确保 Flow 直接子项中无 anchors.verticalCenter（口语示例/快捷预设已拆出 Flow）
    assert 'Text { text: "口语示例："' not in motion_qml and 'Text { text: "快捷预设："' not in motion_qml
    inspector_qml = (ROOT / "qml/components/Inspector.qml").read_text(encoding="utf-8")
    assert '["运行记录", "当前设备"]' in inspector_qml and "服务端会话" not in inspector_qml and '"rules "' not in inspector_qml
    topbar_qml = (ROOT / "qml/components/Topbar.qml").read_text(encoding="utf-8")
    assert "安全规则 ✓" not in topbar_qml
    welcome_qml = (ROOT / "qml/components/Welcome.qml").read_text(encoding="utf-8")
    assert "IP 仅驻留内存" not in welcome_qml and "安全红线每次校验" not in welcome_qml
    kb_qml = (ROOT / "qml/pages/KBPage.qml").read_text(encoding="utf-8")
    kb_reader_qml = (ROOT / "qml/components/KBReaderPane.qml").read_text(encoding="utf-8")
    search_box_qml = (ROOT / "qml/components/SearchBox.qml").read_text(encoding="utf-8")
    assert "catalog.K1.robotProfiles" in kb_qml and "catalog.K2.experiments" in kb_qml and "catalog.K3.documents" in kb_qml
    assert "roban_unknown" in kb_qml and "project_design" in kb_qml
    assert "实机已核对" not in kb_qml and "待实机复核" not in kb_qml and "通用兜底档案" not in kb_qml and "项目设计" not in kb_qml
    assert "实机已核对" not in kb_reader_qml and "待实机复核" not in kb_reader_qml and "通用兜底档案" not in kb_reader_qml
    assert "fmt.dateTimeIso(" in kb_qml and "fmt.dateTime(modelData.ts)" not in kb_qml
    assert "signal cleared()" in search_box_qml and "signal accepted(" in search_box_qml
    assert "Qt.openUrlExternally" not in kb_reader_qml
    for qname, qsrc in (("KBPage.qml", kb_qml), ("KBReaderPane.qml", kb_reader_qml), ("SearchBox.qml", search_box_qml)):
        kb_tiny = [int(x) for x in re.findall(r"font\.pixelSize:\s*(\d+)", qsrc) if int(x) < 12]
        assert not kb_tiny, f"{qname} 不得存在小于 12px 的字号：{kb_tiny}"
        assert "Array.isArray(" not in qsrc, f"{qname} 禁止使用 Array.isArray，统一用 L.list(...)"
    assert "相关度 " not in kb_qml and "searchResult.domain" not in kb_qml
    # Round 4c 静态防回归：无 ATTENTION 原文折叠、无哈希露出、无 hourglass 未注册图标、无内部路径、CaseDetailBody 隐藏降级可自动
    safety_qml = (ROOT / "qml/pages/SafetyPage.qml").read_text(encoding="utf-8")
    assert "查看完整安全操作规范原文" not in safety_qml and "attention.markdown" not in safety_qml
    exec_qml = (ROOT / "qml/sheets/ExecConfirmBody.qml").read_text(encoding="utf-8")
    assert '"hourglass"' not in exec_qml and "实时回显" not in exec_qml
    settings_qml = (ROOT / "qml/sheets/SettingsBody.qml").read_text(encoding="utf-8")
    assert '"kb/"' not in settings_qml and "calibration/reports/" not in settings_qml
    reports_qml = (ROOT / "qml/pages/ReportsPage.qml").read_text(encoding="utf-8")
    assert "calibration/reports/" not in reports_qml and "reportError" in reports_qml
    case_detail_qml = (ROOT / "qml/sheets/CaseDetailBody.qml").read_text(encoding="utf-8")
    assert "暂停自动采用" in case_detail_qml and "!(scroll.item && scroll.item.degraded === true)" in case_detail_qml
    assert "Base 哈希" not in code_repair_qml and "补丁哈希" not in code_repair_qml and "新哈希" not in code_repair_qml and "恢复哈希" not in code_repair_qml
    assert "轨迹哈希" not in motion_qml and "计划 ID" not in motion_qml

    # 默认选中上肢标准用例 CP-ARMS-FULL & 旧版本地后端陈旧检测回归
    from server_launcher import is_local_server_stale, local_backend_mtime_ms
    repo_root = ROOT.parents[1]
    latest_ms = local_backend_mtime_ms(repo_root)
    assert latest_ms > 0
    assert is_local_server_stale("http://127.0.0.1:8790", {"repo": repo_root.name, "startedAt": latest_ms - 5000}, repo_root) is True
    assert is_local_server_stale("http://127.0.0.1:8790", {"repo": repo_root.name, "startedAt": latest_ms + 5000}, repo_root) is False
    assert is_local_server_stale("http://192.0.2.99:8790", {"repo": repo_root.name, "startedAt": latest_ms - 5000}, repo_root) is False
    assert is_local_server_stale("http://127.0.0.1:8790", {"repo": repo_root.name}, repo_root) is False

    orig_get = st.api.get
    try:
        def _reg_get(path, query=None, timeout=30):
            if path == "/api/motion/registry":
                return {
                    "defaultCaseId": "CP-ARMS-FULL",
                    "catalogGroups": [{"key": "primary", "label": "标准验机", "count": 2}],
                    "cases": [
                        {"testId": "CP-HEAD-SWEEP", "catalogGroup": "primary", "jointIds": [21, 22]},
                        {"testId": "CP-ARMS-FULL", "catalogGroup": "primary", "jointIds": [13, 14, 15, 16, 17, 18, 19, 20]},
                    ],
                    "joints": [],
                }
            return orig_get(path, query=query, timeout=timeout)
        st.api.get = _reg_get
        st.s["motion"]["selectedCaseId"] = None
        st.s["motion"]["registry"] = None
        st._load_motion_sync(True)
        assert st.s["motion"]["selectedCaseId"] == "CP-ARMS-FULL", f"默认应选中上肢标准用例 CP-ARMS-FULL，实际为 {st.s['motion']['selectedCaseId']}"
    finally:
        st.api.get = orig_get

    # ===== 二审非台账 8 组回归验证（N1/P4/N5/N6/N8/N9/N10/N11/P1/U1/U3/U4/U6/U7） =====
    # N1 & P4: connectBusy 时 open_connect 不得破坏 _connect_gen/connectBusy，且阻断 motion_run / motion_reset
    st.s["connectBusy"] = True
    gen_before = st._connect_gen
    st.open_connect()
    assert st._connect_gen == gen_before and st.s["connectBusy"] is True, "connectBusy 期间 open_connect 不得重置连接代次或忙碌态"
    st.active_session()["robot"] = {"id": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["robots"] = [dict(st.active_session()["robot"])]
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"
    st.s["motion"]["mode"] = "remote"
    st.s["motion"]["selectedCaseId"] = "CP-HEAD-SWEEP"
    st.s["motion"]["casePreview"] = {"testCase": {"testId": "CP-HEAD-SWEEP", "requiresSuspension": False, "lifecycle": "hardware_approved"}}
    st.s["motion"]["runConfirmed"] = True
    st.s["motion"]["resetConfirmed"] = True
    st.api.calls.clear()
    st.motion_run()
    st.motion_reset()
    assert not any(c[1] in ("/api/motion/prepare", "/api/motion/execute", "/api/motion/reset") for c in st.api.calls), "connectBusy 时必须拦截实机运动与复位"
    st.s["connectBusy"] = False

    # P4: hasRunningRun=True 时阻断连接/切机/断开
    st.s["motion"]["executing"] = True
    st.notify()
    assert st.s["hasRunningRun"] is True
    st.api.calls.clear()
    st.s["connectHost"] = "192.0.2.99"
    st.connect_robot()
    st.disconnect_robot()
    assert not any(c[1] in ("/api/connect", "/api/disconnect") for c in st.api.calls), "运行中必须阻断连接与断开"
    st.s["motion"]["executing"] = False
    st.notify()

    # N5 & N11: 启动新实机运行清除旧 resetResult/resetConfirmed；启动复位清除 runConfirmed
    st.s["motion"]["resetResult"] = {"stoppedSafely": True, "resetReached": False, "maxInitOffsetDeg": 5.2}
    st.s["motion"]["resetConfirmed"] = True
    st.s["motion"]["runConfirmed"] = True
    st._defer_bg = True
    st.motion_run()
    assert st.s["motion"]["resetResult"] is None, "新实机运行必须清理旧 resetResult 防遮蔽停止警告"
    assert st.s["motion"]["resetConfirmed"] is False, "运行必须清理残留 resetConfirmed"
    st._queued_bg.clear()
    st._defer_bg = False
    st.s["motion"]["preparing"] = False
    st.s["motion"]["runConfirmed"] = True
    st.s["motion"]["resetConfirmed"] = True
    st._defer_bg = True
    st.motion_reset()
    assert st.s["motion"]["runConfirmed"] is False, "启动复位必须清理残留 runConfirmed"
    st._queued_bg.clear()
    st._defer_bg = False
    st.s["motion"]["resetting"] = False

    # N8 & N9 & N10 & P1 & U1:
    # 1) same_robot=True 保留原机故障草稿索引；2) 切机清空 faultText 并置 executionsStale=True；
    # 3) 无候选组草稿（needsClarification=True, ambiguous=[]）点击确认可消解；4) 清空 faultText 调用 discard-fault-drafts
    st.s["motion"]["faultText"] = "电机咔咔响"
    st.s["motion"]["faultDraft"] = {"draftId": "fd-nocand", "needsClarification": True, "ambiguous": [], "disagreements": [], "resolvedJointIds": []}
    st._motion_pending_draft_ids = ["fd-nocand"]
    st._motion_pending_drafts = {"fd-nocand": {"draftId": "fd-nocand", "needsClarification": True, "candidateIds": [], "candidateGroups": []}}
    st._on_motion_device_changed(same_robot=True)
    assert st.s["motion"]["faultDraft"] is not None and st._motion_pending_draft_ids == ["fd-nocand"], "same_robot=True 不得清空原主设备草稿"
    st.api.calls.clear()
    st.motion_confirm_faults()
    cf_calls = [c for c in st.api.calls if c[1] == "/api/motion/confirm-faults"]
    assert cf_calls and cf_calls[-1][2].get("draftId") == "fd-nocand" and cf_calls[-1][2].get("clarificationResolved") is True, f"无候选组草稿确认应带上 draftId 消解：{cf_calls}"

    st.s["motion"]["faultText"] = "右肩卡顿"
    st.s["motion"]["faultDraft"] = {"draftId": "fd-disc", "needsClarification": True, "ambiguous": [{"candidates": [{"id": 14}]}]}
    st._motion_pending_draft_ids = ["fd-disc"]
    st.api.calls.clear()
    st.set_motion_ui("faultText", "")
    disc_calls = [c for c in st.api.calls if c[1] == "/api/motion/discard-fault-drafts"]
    assert st.s["motion"]["faultDraft"] is None and disc_calls and disc_calls[-1][2].get("draftIds") == ["fd-disc"], f"清空故障描述必须带 draftIds 快照主动撤销服务端草稿：{disc_calls}"

    st.s["motion"]["faultText"] = "旧设备残留文案"
    st._on_motion_device_changed(same_robot=False)
    assert st.s["motion"]["faultText"] == "", "切机必须清空旧设备 faultText"
    assert st.s["motion"]["executionsStale"] is True, "切机必须标记 executionsStale 以便切回运动页自动拉取历史"

    # N6: 默认目录加载且 /case 延迟时 caseLoading=True，实机运行被拦截
    orig_get2 = st.api.get
    try:
        st.api.get = lambda path, query=None, timeout=30: (
            {"defaultCaseId": "CP-ARMS-FULL", "catalogGroups": [{"key": "primary", "label": "标准验机", "count": 1}],
             "cases": [{"testId": "CP-ARMS-FULL", "catalogGroup": "primary", "jointIds": [13, 14, 15, 16, 17, 18, 19, 20]}], "joints": []}
            if path == "/api/motion/registry" else orig_get2(path, query=query, timeout=timeout)
        )
        st.s["motion"]["selectedCaseId"] = None
        st.s["motion"]["casePreview"] = None
        st.s["motion"]["preview"] = None
        st.s["motion"]["registry"] = None
        st._defer_bg = True
        st._load_motion_sync(True)
        assert st.s["motion"]["caseLoading"] is True, "默认动作首次加载 /case 期间 caseLoading 必须为 True"
        st.s["motion"]["mode"] = "remote"
        st.s["motion"]["runConfirmed"] = True
        st.api.calls.clear()
        st.motion_run()
        assert not any(c[1] == "/api/motion/prepare" for c in st.api.calls), "默认动作预演未就绪时必须拦住实机运行"
        st._queued_bg.clear()
        st._defer_bg = False
        st.s["motion"]["caseLoading"] = False
    finally:
        st.api.get = orig_get2

    # U4 & U6 & P4 & P1(复位面板) 源码结构防回归
    sheet_host_qml = (ROOT / "qml/sheets/SheetHost.qml").read_text(encoding="utf-8")
    assert "st.motion.resetting === true" in sheet_host_qml
    assert "r.id || r.robotId" in motion_qml
    assert "onSelectedJointsKeyChanged" in motion_qml and "onDisplayRecordIdChanged" in motion_qml
    assert "unclarifiedResetSkipIds" in motion_qml
    assert "latestSafetyRes" in motion_qml
    assert 'v === "cancelled"' in motion_qml
    assert "motionQuickNormalObsBtn" in motion_qml and "一键确认正常" in motion_qml and "motion_confirm_observation_normal()" in motion_qml

    # ===== 运动↔台账联动收口回归（fleetSummary 同步 + P2 + P3 + U2 + cancelled 映射） =====
    from console_state.motion import VERDICT_CN
    assert VERDICT_CN.get("cancelled") == "已手动停止"

    # P2: 仅带 id（无 robotId）的机器人对象可被 _fleet_joints_for_active_robot 与 _fleet_disabled_joints_strict 精确识别及校验冲突
    st.s["fleetRobots"] = [
        {"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14]},
        {"id": "R02", "name": "二号机", "host": "192.0.2.12", "disabledJointIds": [17]},
    ]
    st.active_session()["robot"] = {"id": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["robots"] = [dict(st.active_session()["robot"])]
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"
    assert st._fleet_joints_for_active_robot() == [14], "P2: 仅含 id 时应匹配台账 R01 的隔离关节 [14]"
    assert st._fleet_disabled_joints_strict(st.s["fleetRobots"], {"id": "R01", "host": "192.0.2.11"}) == [14]
    p2_mismatch_caught = False
    try:
        st._fleet_disabled_joints_strict(st.s["fleetRobots"], {"id": "R01", "host": "192.0.2.12"})
    except APIError:
        p2_mismatch_caught = True
    assert p2_mismatch_caught, "P2: 仅含 id 时若 id 与 host 指向不同设备必须报错拦截"

    # P3 + fleetSummary: 首次确认（confirmation=None）取消勾选既有台账关节 J14 且勾选 saveToFleet=True -> 首轮即带 clearJointIds:[14] 并刷新 fleetSummary
    st._on_motion_device_changed(same_robot=False)
    assert st.s["motion"]["selectedJoints"] == [14]
    assert st.s["motion"]["confirmation"] is None
    st.s["motion"]["selectedJoints"] = []
    st.s["motion"]["saveToFleet"] = True
    st.api.fleet_robots_live = [
        {"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": []},
        {"id": "R02", "name": "二号机", "host": "192.0.2.12", "disabledJointIds": [17]},
    ]
    st.api.fleet_summary_live = {"total": 2, "healthy": 1, "limited": 1, "fail": 0, "warn": 0}
    st.s["fleetSummary"] = {"total": 2, "healthy": 0, "limited": 2, "fail": 0, "warn": 0}
    orig_post_link = st.api.post
    try:
        def _link_post(path, body=None, timeout=30):
            if path == "/api/motion/confirm-faults":
                st.api.calls.append(("POST", path, dict(body or {})))
                return {"status": "confirmed", "faultConfirmationId": "fc-p3", "effectiveDisabledJointIds": [], "savedToFleet": True}
            if path == "/api/motion/plan-suite":
                st.api.calls.append(("POST", path, dict(body or {})))
                return {"steps": [], "disabledJointIds": []}
            return orig_post_link(path, body=body, timeout=timeout)
        st.api.post = _link_post
        st.api.calls.clear()
        st.motion_confirm_faults()
        cf_p3 = [c for c in st.api.calls if c[1] == "/api/motion/confirm-faults"]
        assert cf_p3 and cf_p3[-1][2].get("clearJointIds") == [14], f"P3: 首次 saveToFleet 解除台账故障必须传 clearJointIds:[14]，实际 {cf_p3}"
        assert st.s["fleetSummary"].get("healthy") == 1 and st.s["fleetSummary"].get("limited") == 1, f"saveToFleet 后必须同步更新 fleetSummary：{st.s['fleetSummary']}"
    finally:
        st.api.post = orig_post_link
        st.api.fleet_summary_live = None
        st.api.fleet_robots_live = [
            {"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14],
             "lastSelfcheck": {"status": "ok", "staleForCurrentHost": True}},
            {"id": "R02", "name": "二号机", "host": "192.0.2.12", "disabledJointIds": []},
        ]

    # U2: 在台账修改当前主设备隔离关节后切回运动页 -> 自动同步选中隔离关节（保留临时隔离）并使旧预演/计划失效
    st.s["route"] = "motion"
    st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14]}]
    st._on_motion_device_changed(same_robot=False)
    assert st.s["motion"]["selectedJoints"] == [14]
    st.s["motion"]["selectedJoints"] = [14, 15]  # 额外临时勾选 J15
    st.s["motion"]["prepared"] = {"motionPlanId": "stale-p1", "testCase": {"testId": "CP-HEAD-SWEEP"}}
    st.s["motion"]["plan"] = {"steps": [{"testId": "CP-HEAD-SWEEP"}]}
    st.s["motion"]["confirmation"] = {"faultConfirmationId": "fc-old"}
    st.s["motion"]["executionsStale"] = False
    st.s["route"] = "fleet"
    # 台账侧移除 J14、新增 J16
    st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [16]}]
    st._defer_bg = True
    st.navigate("motion")
    assert st.s["motion"]["selectedJoints"] == [15, 16], f"U2: 切回运动页应移除已解除的 J14、合入新增的 J16 并保留临时 J15，实际 {st.s['motion']['selectedJoints']}"
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["plan"] is None and st.s["motion"]["confirmation"] is None, "U2: 台账变化后必须使旧预演/计划/确认失效"
    st._queued_bg.clear()
    st._defer_bg = False

    # 现场肉眼观察回填：一键确认正常（5 项全置正常、保留备注、直提 /api/motion/observe、忙碌锁与空记录保护）
    st.s["motion"]["record"] = None
    st.s["motion"]["observation"] = {
        "physicalMotionMatchesPreview": None, "directionCorrect": None,
        "visiblePoseOffset": True, "unusualNoiseOrSlip": None, "inabilityToHold": None, "notes": "保留原备注",
    }
    st.api.calls.clear()
    st.motion_confirm_observation_normal()
    assert st.s["motion"]["observation"]["visiblePoseOffset"] is True, "无当前记录时一键确认正常不得改写观察状态"
    assert not any(c[1] == "/api/motion/observe" for c in st.api.calls), "无当前记录时不得提交 /api/motion/observe"

    st.s["motion"]["record"] = {"executionId": "exec-obs-quick", "testId": "CP-HEAD-SWEEP", "mode": "remote"}
    st.s["motion"]["observing"] = True
    st.api.calls.clear()
    st.motion_confirm_observation_normal()
    st.motion_submit_observation()
    assert st.s["motion"]["observation"]["visiblePoseOffset"] is True, "observing=True 时一键确认正常不得改写观察状态"
    assert not any(c[1] == "/api/motion/observe" for c in st.api.calls), "observing=True 时必须拦截重复提交"

    st.s["motion"]["observing"] = False
    st.s["motion"]["record"] = {"executionId": "exec-obs-fail", "testId": "MANUAL-CONFIRM", "mode": "remote"}
    st.api.calls.clear()
    st.motion_confirm_observation_normal()
    assert st.s["motion"]["observing"] is False and st.s["motion"]["observingAction"] == ""
    assert "人工确认记录" in str(st.s["motion"].get("observeError") or ""), f"提交失败应回填 observeError：{st.s['motion'].get('observeError')}"
    assert st.s["motion"]["observation"]["visiblePoseOffset"] is True and st.s["motion"]["observation"]["notes"] == "保留原备注", "提交失败时不得提前覆写界面观察项"

    st.s["motion"]["record"] = {"executionId": "exec-obs-quick", "testId": "CP-HEAD-SWEEP", "mode": "remote"}
    st.api.calls.clear()
    st.motion_confirm_observation_normal()
    obs_calls = [c for c in st.api.calls if c[1] == "/api/motion/observe"]
    assert len(obs_calls) == 1, f"一键确认正常应发起一次 /api/motion/observe 请求，实际 {obs_calls}"
    sent_obs = obs_calls[-1][2].get("observation") or {}
    assert sent_obs == {
        "physicalMotionMatchesPreview": True,
        "directionCorrect": True,
        "visiblePoseOffset": False,
        "unusualNoiseOrSlip": False,
        "inabilityToHold": False,
        "notes": "保留原备注",
    }, f"一键确认正常提交载荷不符：{sent_obs}"
    assert st.s["motion"]["observation"] == sent_obs
    assert st.s["motion"]["observing"] is False and st.s["motion"]["observingAction"] == ""
    assert st.s["motion"]["observeError"] is None
    assert (st.s["motion"]["record"].get("evaluation") or {}).get("verdict") == "pass"

    st.active_session()["robot"] = None
    st.active_session()["robots"] = []
    st.active_session()["serverConnectKey"] = None

    mp_warnings = _verify_motion_preview_3d(palette, fmt, st, app)

    all_warnings = warnings + sf_warnings + mp_warnings
    assert not all_warnings, f"出现意外 Qt 警告: {all_warnings}"
    view.close()
    view.deleteLater()
    app.processEvents()
    qInstallMessageHandler(None)
    assert not qt_runtime_msgs, f"qInstallMessageHandler 捕获到意外 Qt 运行时消息: {qt_runtime_msgs}"
    print("PASS: M3+R4 real-contract offline verification passed (0 Qt warnings, 0 runtime messages)")


if __name__ == "__main__":
    main()
