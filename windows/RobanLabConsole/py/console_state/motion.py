import copy
import math
import time
from PySide6.QtCore import QCoreApplication, QTimer, Slot
from api import APIError
from console_state.shared import new_id

_DEFAULT_STOP_PLAN = "按下硬件急停、断开机器人电源，或点击页面「立即取消运动」"

VERDICT_CN = {
    "pass": "通过",
    "fail": "异常",
    "abnormal": "异常",
    "warn": "注意",
    "inconclusive": "待现场观察确认",
    "aborted": "已中止",
}

TRIAGE_CN = {
    "normal": "软硬件正常",
    "student_software": "轨迹正常（可排查软件逻辑）",
    "software_fault": "软件或参数问题",
    "suspected_device": "疑似设备或舵机故障",
    "hardware_fault": "疑似硬件故障",
    "zero_offset_or_mapping": "零位偏移或关节映射异常",
    "mixed_or_calibration": "零位偏移或软硬混合",
    "insufficient_evidence": "等待现场观察补全",
}


def _empty_approval():
    return {
        "confirm": False, "motionApproved": False, "previewConfirmed": False,
        "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
        "commissioningApproved": False, "stopPlan": "", "suspension": {},
    }


def _empty_obs():
    return {
        "physicalMotionMatchesPreview": None, "directionCorrect": None,
        "visiblePoseOffset": None, "unusualNoiseOrSlip": None,
        "inabilityToHold": None, "notes": "",
    }


def _normalize_alternatives(raw_alts):
    norm_alts = []
    for item in (raw_alts or [])[:6]:
        if isinstance(item, dict) and item.get("testId"):
            norm_alts.append({
                "testId": str(item.get("testId")),
                "title": str(item.get("title") or item.get("testId")),
                "reason": str(item.get("reason") or ""),
                "requiresSuspension": item.get("requiresSuspension") is True,
            })
        elif isinstance(item, str) and item.strip():
            norm_alts.append({"testId": item.strip(), "title": item.strip(), "reason": "", "requiresSuspension": False})
    return norm_alts


def _build_execute_approval(prepared, confirmed=True):
    req = prepared.get("requiredApprovals") if isinstance(prepared.get("requiredApprovals"), dict) else {}
    tc = prepared.get("testCase") if isinstance(prepared.get("testCase"), dict) else {}
    susp_keys = list(req.get("suspensionKeys") or prepared.get("suspensionKeys") or [])
    susp_req = bool(req.get("suspensionRequired")) if "suspensionRequired" in req else bool(tc.get("requiresSuspension"))
    comm_req = bool(req.get("commissioningRequired")) if "commissioningRequired" in req else bool(
        prepared.get("mode") == "remote"
        and tc.get("lifecycle") not in ("approved", "hardware_approved", "enabled")
        and tc.get("allowCommissioning") is True
    )
    ok = bool(confirmed)
    return {
        "confirm": ok,
        "motionApproved": ok,
        "previewConfirmed": ok,
        "operatorPresent": ok,
        "workspaceClear": ok,
        "supportConfirmed": ok,
        "commissioningApproved": ok if comm_req else False,
        "stopPlan": _DEFAULT_STOP_PLAN,
        "suspensionChecklist": {k: True for k in susp_keys} if (ok and susp_req) else {},
    }


def _evaluate_debug_observation(obs, cancelled=False):
    """本地 Debug 观察评估，与 skills/motion-evaluate.js 判定优先级完全对齐。"""
    if cancelled:
        return "aborted", "insufficient_evidence", ["Debug 模拟评估：本次模拟运动已主动中止"]
    obs = obs if isinstance(obs, dict) else {}
    if obs.get("unusualNoiseOrSlip") is True or obs.get("inabilityToHold") is True:
        return "abnormal", "suspected_device", ["Debug 模拟评估：观察到异响、打滑或无法保持姿态，归因为疑似设备问题"]
    if (
        obs.get("physicalMotionMatchesPreview") is False
        or obs.get("directionCorrect") is False
        or obs.get("visiblePoseOffset") is True
    ):
        return "abnormal", "zero_offset_or_mapping", ["Debug 模拟评估：动作与预演不符、方向错误或存在偏移，建议核对零位或映射"]
    if obs.get("physicalMotionMatchesPreview") is True and obs.get("directionCorrect") is True:
        return "pass", "normal", ["Debug 模拟评估：实际动作与预演一致且方向正确，状态正常"]
    return "inconclusive", "insufficient_evidence", ["Debug 模拟评估：请补充「实际运动符合预演」和「运动方向正确」观察项"]


def _as_list(value):
    if isinstance(value, list):
        return value
    if isinstance(value, str) and value.strip():
        return [value]
    return []


def _slim_joint(j):
    if not isinstance(j, dict):
        return {}
    return {k: j.get(k) for k in (
        "id", "dataQuality", "maxAbsErrorDeg", "rmseDeg", "endpointErrorDeg",
        "holdDriftDeg", "returnErrorDeg", "responseDelayMs", "withinThresholds",
    )}


def motion_error_hint(code):
    """把执行器/服务端错误码转为可读中文提示。"""
    c = str(code or "")
    if c.startswith("OVER_TEMP"):
        return "舵机温度超过 70°C，请冷却后再测"
    if c.startswith("START_POSE"):
        return "起始姿态偏离初始姿态超过 3°，请先恢复标准初始姿态"
    if c.startswith("SUPPORT_POSE"):
        return "承重/支撑关节偏离初始姿态，请恢复标准初始姿态"
    if c.startswith("STREAM_LATE_OR_DISCONNECTED"):
        return "控制指令流延迟或订阅端断开，执行器已安全停止"
    if c.startswith("PUBLISHER_DISCONNECTED"):
        return "BodyHub 指令订阅端未连接，执行器已安全停止"
    if c.startswith("STREAM_LATE"):
        return "控制指令流延迟超过阈值，执行器已安全停止"
    if c.startswith("FEEDBACK_TIMEOUT"):
        return "关节反馈超时，执行器已安全停止"
    if c.startswith("CONTROL_LOST"):
        return "控制权丢失，已停止发送指令"
    if c.startswith("ACQUIRE_FAILED"):
        return "申请控制权失败（可能被其他主控占用）"
    if c.startswith("BUSY"):
        return "BodyHub 忙或未处于 preReady/主控空闲状态"
    if c.startswith("DISABLED_JOINT_OFFSET"):
        return "隔离关节偏转超出容差"
    if c.startswith("LIMIT_EXCEEDED"):
        return "超出限位或速度限制"
    if c.startswith("CANCELLED"):
        return "已取消"
    if c.startswith("REMOTE_RESULT_UNKNOWN"):
        return "远端结果未知，请现场核对停止状态"
    return c


def slim_motion_record(rec):
    if not isinstance(rec, dict):
        return None
    if isinstance(rec.get("entry"), dict):
        merged = dict(rec["entry"])
        for k in ("observation", "evaluation", "verdict", "triage"):
            if rec.get(k) is not None:
                merged[k] = rec[k]
        rec = merged
    ev = rec.get("evaluation") if isinstance(rec.get("evaluation"), dict) else {}
    result = rec.get("result") if isinstance(rec.get("result"), dict) else {}
    prepared = rec.get("prepared") if isinstance(rec.get("prepared"), dict) else {}
    tc = prepared.get("testCase") if isinstance(prepared.get("testCase"), dict) else {}
    return {
        "executionId": rec.get("executionId"),
        "testId": rec.get("testId") or tc.get("testId"),
        "mode": rec.get("mode") or rec.get("mode"),
        "startedAt": rec.get("startedAt"),
        "verdict": rec.get("verdict") or ev.get("verdict"),
        "triage": rec.get("triage") or ev.get("triage"),
        "observation": rec.get("observation") if isinstance(rec.get("observation"), dict) else {},
        "evaluation": {
            "verdict": ev.get("verdict"),
            "triage": ev.get("triage"),
            "softwareStatus": ev.get("softwareStatus"),
            "feedbackSource": ev.get("feedbackSource"),
            "scope": ev.get("scope"),
            "reasons": ev.get("reasons") if isinstance(ev.get("reasons"), list) else [],
            "joints": [_slim_joint(j) for j in (ev.get("joints") or [])][:24],
            "imuSummary": ev.get("imuSummary") if isinstance(ev.get("imuSummary"), dict) else None,
        },
        "result": {
            "errors": result.get("errors") if isinstance(result.get("errors"), list) else [],
            "stoppedSafely": result.get("stoppedSafely"),
            "cancelled": bool(result.get("cancelled")),
            "cancelState": result.get("cancelState"),
            "controlReleased": result.get("controlReleased"),
        },
    }


def slim_motion_execution_list(items):
    out = []
    for item in items or []:
        slim = slim_motion_record(item)
        if slim and slim.get("executionId"):
            out.append(slim)
    return out


def slim_motion_registry(reg):
    if not isinstance(reg, dict):
        return {
            "joints": [],
            "cases": [],
            "defaultCaseId": None,
            "catalogGroups": [],
            "plannerOnlyCount": 0,
            "coverage": {},
            "suspensionKeys": [],
            "symptomCatalog": [],
        }
    case_keys = (
        "testId", "title", "version", "jointIds", "testedJointIds", "clearanceJointIds",
        "supportJointIds", "avoidsJointIds", "mode", "lifecycle", "requiresSuspension", "supportProfile",
        "kinematicConstraint", "allowCommissioning", "observationChecklist",
        "catalogGroup", "catalogOrder", "durationSec", "hwStatus", "note",
        "speedSummary", "isSuspendedSpecial", "usageHint",
    )
    cases = [{k: c.get(k) for k in case_keys} for c in (reg.get("cases") or []) if isinstance(c, dict)]
    joints = []
    for j in (reg.get("joints") or []):
        if not isinstance(j, dict):
            continue
        sk = j.get("skeleton") if isinstance(j.get("skeleton"), dict) else {}
        joints.append({
            "id": j.get("id"),
            "label": j.get("label") or j.get("name") or ("J" + str(j.get("id"))),
            "group": j.get("group"),
            "initPoseDeg": j.get("initPoseDeg"),
            "maxSpeedDegPerSec": j.get("maxSpeedDegPerSec"),
            "skeleton": {"parent": sk.get("parent", 0), "length": sk.get("length", 0.03)},
        })
    return {
        "joints": joints,
        "cases": cases,
        "defaultCaseId": reg.get("defaultCaseId"),
        "catalogGroups": reg.get("catalogGroups") or [],
        "plannerOnlyCount": reg.get("plannerOnlyCount") or 0,
        "coverage": reg.get("coverage") or {},
        "suspensionKeys": reg.get("suspensionKeys") or [],
        "symptomCatalog": reg.get("symptomCatalog") or [],
        "mappingVersion": reg.get("mappingVersion"),
    }


def slim_motion_case(preview):
    if not isinstance(preview, dict):
        return None
    plan = preview.get("plan") if isinstance(preview.get("plan"), dict) else {}
    tc = preview.get("testCase") if isinstance(preview.get("testCase"), dict) else {}
    slim_tc = {k: tc.get(k) for k in (
        "testId", "title", "version", "jointIds", "mode", "lifecycle", "requiresSuspension",
        "supportProfile", "kinematicConstraint", "allowCommissioning", "trajectorySpec", "thresholds",
        "observationChecklist", "testedJointIds", "clearanceJointIds", "supportJointIds", "avoidsJointIds",
        "catalogGroup", "durationSec", "hwStatus", "note", "speedSummary",
        "isSuspendedSpecial", "usageHint",
    )}
    return {
        "testCase": slim_tc,
        "trajectoryHash": preview.get("trajectoryHash"),
        "warning": preview.get("warning"),
        "stopInstructions": _as_list(preview.get("stopInstructions")),
        "recommendedAlternatives": preview.get("recommendedAlternatives") or [],
        "phaseTimeline": preview.get("phaseTimeline") or [],
        "testedJointIds": preview.get("testedJointIds") or [],
        "supportJointIds": preview.get("supportJointIds") or [],
        "clearanceJointIds": preview.get("clearanceJointIds") or [],
        "kinematicConstraint": preview.get("kinematicConstraint"),
        "schematicFrameCount": len(preview.get("schematicFrames") or []),
        "previewFrameCount": len(preview.get("previewFrames") or []),
        "sampleCount": len(plan.get("samples") or []),
        "timeoutSec": plan.get("timeoutSec"),
        "jointIds": plan.get("jointIds") or [],
    }


class MotionMixin:
    def _motion(self):
        m = self.s.get("motion")
        if not isinstance(m, dict):
            m = self._empty_motion()
            self.s["motion"] = m
        return m

    def _motion_session_id(self):
        session = self.active_session()
        if not session:
            return None
        return self._ensure_server_session_ready(session["id"])

    # ------------------------------------------------------------------ load
    def _load_motion_sync(self, force=False):
        m = self._motion()
        if m.get("registry") is not None and not force:
            return

        def start():
            m["loading"] = True
            m["error"] = None
            self.notify()

        self.ui(start)
        try:
            registry = slim_motion_registry(self.api.get("/api/motion/registry", timeout=30))
        except APIError as e:
            self.ui(lambda msg=e.message: (m.update(loading=False, error=msg), self.notify(),
                                           self.toast("运动测试目录加载失败", msg, "fail")))
            return
        except Exception as e:
            msg = str(e)

            def fail(err=msg):
                m["loading"] = False
                m["error"] = err
                self.notify()
                self.toast("运动测试目录加载失败", err, "fail")

            self.ui(fail)
            return

        executions = []
        persisted = []
        try:
            sid = self._motion_session_id()
            if sid:
                ex = self.api.get("/api/motion/executions", {"sessionId": sid}, timeout=30)
                executions = slim_motion_execution_list(ex.get("executions") or [])
                persisted = slim_motion_execution_list(ex.get("persistedExecutions") or [])
        except Exception:
            pass

        def apply():
            m["loading"] = False
            m["error"] = None
            m["registry"] = registry
            m["executions"] = executions
            m["persistedExecutions"] = persisted
            cases = registry.get("cases") or []
            cur_id = m.get("selectedCaseId")
            plan = m.get("plan") if isinstance(m.get("plan"), dict) else {}
            plan_ids = {
                s.get("testId")
                for s in ((plan.get("steps") or []) + (plan.get("suspendedUpgradeSteps") or []))
                if isinstance(s, dict) and s.get("testId")
            }
            prep = m.get("prepared") if isinstance(m.get("prepared"), dict) else {}
            prep_tc = prep.get("testCase") if isinstance(prep.get("testCase"), dict) else {}
            prev_tc = (m.get("casePreview") or {}).get("testCase") if isinstance(m.get("casePreview"), dict) else {}
            in_public = bool(cur_id and any(c.get("testId") == cur_id for c in cases))
            in_active_flow = bool(cur_id and (
                cur_id in plan_ids
                or prep_tc.get("testId") == cur_id
                or (isinstance(prev_tc, dict) and prev_tc.get("testId") == cur_id)
            ))
            selection_changed = False
            if not cur_id or (not in_public and not in_active_flow):
                preferred = registry.get("defaultCaseId") or "CP-ARMS-FULL"
                if any(c.get("testId") == preferred for c in cases):
                    new_id = preferred
                else:
                    new_id = cases[0]["testId"] if cases else None
                selection_changed = new_id != cur_id
                m["selectedCaseId"] = new_id
                if selection_changed:
                    m["prepared"] = None
                    m["preparing"] = False
                    m["prepareError"] = None
                    m["casePreview"] = None
                    m["preview"] = None
                    m["approval"] = self._empty_motion()["approval"]
            self.notify()
            if m.get("selectedCaseId") and (selection_changed or m.get("casePreview") is None):
                test_id = m["selectedCaseId"]
                self.bg(lambda tid=test_id: self._load_motion_case_sync(tid))

        self.ui(apply)

    @Slot()
    def load_motion(self):
        self.bg(lambda: self._load_motion_sync(True))

    def _build_motion_preview(self, data, prepared=False):
        """把 /api/motion/case 或 /api/motion/prepare 的轨迹帧压缩为 QML 3D 预演可用数据。"""
        if not isinstance(data, dict):
            return None
        frames_src = data.get("schematicFrames")
        if not isinstance(frames_src, list) or not frames_src:
            return None
        mod = self._motion()
        reg = mod.get("registry") if isinstance(mod.get("registry"), dict) else {}
        reg_joints = reg.get("joints") if isinstance(reg.get("joints"), list) else []
        joints_meta = []
        for idx, j in enumerate(reg_joints):
            if not isinstance(j, dict):
                continue
            sk = j.get("skeleton") if isinstance(j.get("skeleton"), dict) else {}
            joints_meta.append({
                "id": j.get("id") or (idx + 1),
                "label": j.get("label") or ("J" + str(idx + 1)),
                "group": j.get("group"),
                "parent": sk.get("parent", 0),
                "length": sk.get("length", 0.03),
            })
        if not joints_meta:
            return None
        tc = data.get("testCase") if isinstance(data.get("testCase"), dict) else {}

        def _ids(*vals):
            out = []
            for val in vals:
                if not isinstance(val, (list, tuple)):
                    continue
                for x in val:
                    try:
                        n = int(x)
                    except Exception:
                        continue
                    if 1 <= n <= 22 and n not in out:
                        out.append(n)
            return out

        tested = _ids(tc.get("testedJointIds"), data.get("testedJointIds"))
        clearance = _ids(tc.get("clearanceJointIds"), data.get("clearanceJointIds"))
        support = _ids(tc.get("supportJointIds"), data.get("supportJointIds"))
        watch = _ids(tc.get("jointIds"), tested, clearance, support)
        max_frames = 90
        stride = max(1, int(math.ceil(len(frames_src) / float(max_frames))))
        idxs = list(range(0, len(frames_src), stride))
        if idxs[-1] != len(frames_src) - 1:
            idxs.append(len(frames_src) - 1)
        ang_src = data.get("previewFrames") if isinstance(data.get("previewFrames"), list) else []
        frames = []
        for idx in idxs:
            fr = frames_src[idx] if isinstance(frames_src[idx], dict) else {}
            pts = []
            for p in (fr.get("joints") or []):
                if isinstance(p, dict):
                    try:
                        pts.append([round(float(p.get("x") or 0), 4), round(float(p.get("y") or 0), 4), round(float(p.get("z") or 0), 4)])
                    except Exception:
                        pts.append([0, 0, 0])
                elif isinstance(p, (list, tuple)) and len(p) >= 3:
                    try:
                        pts.append([round(float(p[0]), 4), round(float(p[1]), 4), round(float(p[2]), 4)])
                    except Exception:
                        pts.append([0, 0, 0])
            ends = {}
            ee = fr.get("endEffectors") if isinstance(fr.get("endEffectors"), dict) else {}
            for k, v in ee.items():
                if isinstance(v, dict):
                    try:
                        ends[str(k)] = [round(float(v.get("x") or 0), 4), round(float(v.get("y") or 0), 4), round(float(v.get("z") or 0), 4)]
                    except Exception:
                        pass
            angs = {}
            if idx < len(ang_src) and isinstance(ang_src[idx], dict):
                arr = ang_src[idx].get("anglesDeg")
                if isinstance(arr, list):
                    for jid in watch:
                        if 1 <= jid <= len(arr):
                            try:
                                angs[str(jid)] = round(float(arr[jid - 1]), 2)
                            except Exception:
                                pass
            try:
                t_val = round(float(fr.get("t") or 0), 3)
            except Exception:
                t_val = 0.0
            frames.append({"t": t_val, "j": pts, "e": ends, "a": angs})
        phases = []
        for ph in (data.get("phaseTimeline") or []):
            if isinstance(ph, dict):
                try:
                    phases.append({
                        "label": str(ph.get("label") or ph.get("phase") or ""),
                        "phase": str(ph.get("phase") or ""),
                        "startSec": round(float(ph.get("startSec") or 0), 2),
                        "reachSec": round(float(ph.get("reachSec") or 0), 2),
                        "holdEndSec": round(float(ph.get("holdEndSec") or 0), 2),
                    })
                except Exception:
                    pass
        ts = data.get("testCase") if isinstance(data.get("testCase"), dict) else {}
        tspec = ts.get("trajectorySpec") if isinstance(ts.get("trajectorySpec"), dict) else {}
        duration = frames[-1]["t"] if frames else 0.1
        return {
            "caseId": ts.get("testId") or data.get("caseId") or mod.get("selectedCaseId") or "",
            "prepared": bool(prepared),
            "durationSec": max(0.1, float(duration or 0.1)),
            "joints": joints_meta,
            "frames": frames,
            "phases": phases,
            "jointIds": _ids(ts.get("jointIds")),
            "testedJointIds": tested,
            "clearanceJointIds": clearance,
            "supportJointIds": support,
            "requiresSuspension": ts.get("requiresSuspension") is True,
            "maxSpeedDegPerSec": tspec.get("maxSpeedDegPerSec"),
        }

    def _load_motion_case_sync(self, test_id, silent=False, case_gen=None, params=None):
        m = self._motion()
        query = {"id": test_id}
        has_custom_params = isinstance(params, dict) and len(params) > 0
        if has_custom_params:
            for pk in ("scale", "amplitudeDeg", "speedDegPerSec"):
                if params.get(pk) is not None and str(params.get(pk)).strip() != "":
                    query[pk] = params[pk]
        try:
            raw = self.api.get("/api/motion/case", query, timeout=30)
            data = slim_motion_case(raw)
            preview = self._build_motion_preview(raw, prepared=False)
        except Exception as e:
            msg = e.message if isinstance(e, APIError) else str(e)

            def fail(err=msg, tid=test_id):
                if m.get("selectedCaseId") != tid:
                    return
                if case_gen is not None and case_gen != getattr(self, "_motion_case_gen", 0):
                    return
                m["caseLoading"] = False
                m["paramsLoading"] = False
                if not has_custom_params:
                    m["casePreview"] = None
                cur_prev = m.get("preview")
                if not has_custom_params and m.get("prepared") is None and not m.get("preparing") and not (isinstance(cur_prev, dict) and cur_prev.get("prepared") is True):
                    m["preview"] = None
                    m["prepareError"] = err
                elif has_custom_params:
                    m["previewStale"] = True
                    m["prepareError"] = err
                self.notify()

            self.ui(fail)
            return

        def apply():
            if m.get("selectedCaseId") != test_id:
                return
            if case_gen is not None and case_gen != getattr(self, "_motion_case_gen", 0):
                return
            if not has_custom_params:
                cache = getattr(self, "_default_motion_preview_by_case", None)
                if not isinstance(cache, dict):
                    cache = {}
                    self._default_motion_preview_by_case = cache
                cache[test_id] = preview
                m["casePreview"] = data
            # 禁止迟到的默认 /case 回调覆盖已生成或正在生成的自定义预演轨迹
            cur_prev = m.get("preview")
            if m.get("prepared") is None and not m.get("preparing") and not (isinstance(cur_prev, dict) and cur_prev.get("prepared") is True):
                if preview is not None:
                    m["preview"] = preview
            m["caseLoading"] = False
            m["paramsLoading"] = False
            m["previewStale"] = False
            m["prepareError"] = None
            if not has_custom_params:
                self._maybe_auto_clamp_trial_params(m, refresh=True)
            self.notify()

        self.ui(apply)

    def _stop_param_timer(self):
        t = getattr(self, "_motion_param_timer", None)
        if t is not None:
            try:
                t.stop()
            except Exception:
                pass

    def _maybe_auto_clamp_trial_params(self, m, refresh=False):
        """实机试运行 / Debug 模式下，旧轨迹默认幅度或速度超过 20 时自动收至允许范围。"""
        mode = m.get("mode") or "simulate"
        if mode not in ("remote", "debug_remote"):
            return False
        raw_params = m.get("params") if isinstance(m.get("params"), dict) else {}
        if any(str(v or "").strip() for v in raw_params.values()):
            return False
        cp = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
        tc = cp.get("testCase") if isinstance(cp.get("testCase"), dict) else {}
        spec = tc.get("trajectorySpec") if isinstance(tc.get("trajectorySpec"), dict) else {}
        if isinstance(spec.get("targetWaypoints"), list) and len(spec.get("targetWaypoints")) > 0:
            return False
        lc = tc.get("lifecycle")
        if lc in ("approved", "hardware_approved", "enabled") or tc.get("allowCommissioning") is not True:
            return False
        clamped = {}
        try:
            amp = float(spec.get("amplitudeDeg")) if spec.get("amplitudeDeg") is not None else None
        except Exception:
            amp = None
        try:
            spd = float(spec.get("maxSpeedDegPerSec")) if spec.get("maxSpeedDegPerSec") is not None else None
        except Exception:
            spd = None
        if amp is not None and amp > 20:
            clamped["amplitudeDeg"] = "20"
        if spd is not None and spd > 20:
            clamped["speedDegPerSec"] = "20"
        if not clamped:
            return False
        m["params"] = clamped
        m["paramAutoClamped"] = True
        if refresh and m.get("selectedCaseId"):
            self._refresh_param_preview_now()
        return True

    def _schedule_param_preview_refresh(self):
        m = self._motion()
        if m.get("executing") or m.get("preparing") or not m.get("selectedCaseId"):
            return
        self._stop_param_timer()
        if QCoreApplication.instance() is None:
            self._refresh_param_preview_now()
            return
        # 防抖期间立即锁定运行按钮，避免在 350ms 窗口内用旧预演确认并运行新参数
        m["paramsLoading"] = True
        m["previewStale"] = False
        t = getattr(self, "_motion_param_timer", None)
        if t is None:
            t = QTimer(self)
            t.setSingleShot(True)
            t.setInterval(350)
            t.timeout.connect(self._refresh_param_preview_now)
            self._motion_param_timer = t
        t.start()

    def _refresh_param_preview_now(self):
        m = self._motion()
        tid = m.get("selectedCaseId")
        if not tid or m.get("executing") or m.get("preparing"):
            return
        # 无论后续是报错、恢复默认还是发新请求，先递增 case_gen 使在途旧预演回调立即失效
        self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
        cgen = self._motion_case_gen
        eff_mode = "remote" if m.get("mode") in ("remote", "debug_remote") else "simulate"
        params, err = self._validate_motion_params(m, eff_mode)
        if err:
            m["paramsLoading"] = False
            m["previewStale"] = True
            m["prepareError"] = err
            self.notify()
            return
        if not params:
            m["paramsLoading"] = False
            m["previewStale"] = False
            cache = getattr(self, "_default_motion_preview_by_case", None)
            cached = cache.get(tid) if isinstance(cache, dict) else None
            if cached is not None:
                m["preview"] = cached
            self.notify()
            return
        m["paramsLoading"] = True
        m["previewStale"] = False
        m["prepareError"] = None
        self.notify()
        self.bg(lambda t=tid, g=cgen, p=dict(params): self._load_motion_case_sync(t, silent=True, case_gen=g, params=p))

    @Slot(str)
    def motion_select_case(self, test_id):
        if not test_id:
            return
        m = self._motion()
        self._stop_param_timer()
        self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        cgen = self._motion_case_gen

        def start():
            m["selectedCaseId"] = test_id
            m["caseLoading"] = True
            m["paramsLoading"] = False
            m["paramAutoClamped"] = False
            m["previewStale"] = False
            m["casePreview"] = None
            m["preview"] = None
            m["prepared"] = None
            m["preparing"] = False
            m["prepareError"] = None
            m["prepareAlternatives"] = []
            m["params"] = {}
            m["runConfirmed"] = False
            if not m.get("executing"):
                m["executeError"] = None
                m["cancelState"] = None
                m["debugRecord"] = None
                m["debugObservation"] = _empty_obs()
                m["debugProgress"] = 0.0
                m["debugPhaseLabel"] = ""
            m["record"] = None
            m["approval"] = _empty_approval()
            self.notify()

        self.ui(start)
        self.bg(lambda tid=test_id, g=cgen: self._load_motion_case_sync(tid, case_gen=g))

    @Slot(str)
    def motion_switch_alternative(self, test_id):
        """一键切换到 409 推荐的替代用例并清空旧确认、旧参数与旧计划。"""
        if not test_id:
            return
        self.motion_select_case(str(test_id))
        self.toast("已切换替代动作", str(test_id) + " · 请核对左侧 3D 预演后再运行", "info")

    def _invalidate_prepared(self, m):
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        m["preparing"] = False
        m["prepared"] = None
        m["prepareError"] = None
        m["prepareAlternatives"] = []
        m["runConfirmed"] = False
        if isinstance(m.get("preview"), dict) and m["preview"].get("prepared"):
            tid = m.get("selectedCaseId")
            cache = getattr(self, "_default_motion_preview_by_case", None)
            cached = cache.get(tid) if isinstance(cache, dict) and tid else None
            if cached is not None:
                m["preview"] = cached
            else:
                m["preview"] = None
                if tid:
                    self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
                    cgen = self._motion_case_gen
                    self.bg(lambda t=tid, g=cgen: self._load_motion_case_sync(t, silent=True, case_gen=g))
            raw_params = m.get("params") if isinstance(m.get("params"), dict) else {}
            if tid and any(str(v or "").strip() for v in raw_params.values()):
                self._schedule_param_preview_refresh()
        m["approval"] = _empty_approval()

    # ------------------------------------------------------------------ fault parsing
    def _fault_known(self, res):
        raw = res.get("mergedDisabledJointIds")
        if not isinstance(raw, list):
            raw = res.get("resolvedJointIds") or []
        out = set()
        for x in raw:
            try:
                n = int(x)
            except Exception:
                continue
            if 1 <= n <= 22:
                out.add(n)
        return sorted(out)

    def _stop_debug_timers(self):
        for attr in ("_motion_debug_timer", "_motion_debug_cancel_timer"):
            t = getattr(self, attr, None)
            if t is not None:
                try:
                    t.stop()
                except Exception:
                    pass

    def _enter_debug_mode(self, m):
        if getattr(self, "_motion_debug_formal_snapshot", None) is None:
            self._motion_debug_formal_snapshot = copy.deepcopy({
                "selectedJoints": list(m.get("selectedJoints") or []),
                "faultDraft": m.get("faultDraft"),
                "faultText": m.get("faultText") or "",
                "supportMode": m.get("supportMode") or "ground_then_suspended",
                "plan": m.get("plan"),
                "planError": m.get("planError"),
                "confirmation": m.get("confirmation"),
                "includeHead": m.get("includeHead", True),
                "includeArms": m.get("includeArms", True),
                "includeLegs": m.get("includeLegs", True),
                "saveToFleet": m.get("saveToFleet", False),
            })
        m["saveToFleet"] = False
        m["debugProgress"] = 0.0
        m["debugPhaseLabel"] = ""
        m["debugRecord"] = None
        m["debugObservation"] = _empty_obs()
        m["executeError"] = None
        m["cancelState"] = None

    def _leave_debug_mode(self, m):
        self._stop_debug_timers()
        self._motion_debug_gen = getattr(self, "_motion_debug_gen", 0) + 1
        if m.get("executionKind") == "debug_remote":
            m["executing"] = False
            m["canceling"] = False
            m["executionKind"] = ""
            m["executingPlanId"] = None
            m["executingTestId"] = None
        m["debugProgress"] = 0.0
        m["debugPhaseLabel"] = ""
        m["debugRecord"] = None
        m["debugObservation"] = _empty_obs()
        m["executeError"] = None
        m["cancelState"] = None
        snap = getattr(self, "_motion_debug_formal_snapshot", None)
        if isinstance(snap, dict):
            for k, v in snap.items():
                m[k] = copy.deepcopy(v)
        self._motion_debug_formal_snapshot = None

    @Slot()
    def motion_parse_faults(self):
        m = self._motion()
        text = str(m.get("faultText") or "").strip()
        if not text:
            self.toast("请先填写故障描述", "例如：左膝盖弯不了，右肩不能正常侧举", "warn")
            return
        m["faultParsing"] = True
        m["faultError"] = None
        self.notify()
        support_mode = m.get("supportMode") or "ground_then_suspended"
        is_debug = (m.get("mode") == "debug_remote")
        llm_mode = "off" if is_debug else (m.get("faultLlmMode") or "auto")

        def work():
            try:
                sid = None if is_debug else self._motion_session_id()
                payload = {
                    "text": text,
                    "supportMode": support_mode,
                    "llmMode": llm_mode,
                }
                if sid:
                    payload["sessionId"] = sid
                res = self.api.post("/api/motion/parse-faults", payload, timeout=90)

                def apply():
                    if is_debug and m.get("mode") != "debug_remote":
                        m["faultParsing"] = False
                        self.notify()
                        return
                    m["faultParsing"] = False
                    m["faultError"] = None
                    m["faultDraft"] = res
                    m["selectedJoints"] = self._fault_known(res)
                    self._invalidate_prepared(m)
                    self.notify()
                    if res.get("needsClarification"):
                        self.toast("需要进一步确认关节", "请点选下方具体左右侧关节芯片", "warn")
                    else:
                        names = "、".join(f"J{i}" for i in m["selectedJoints"]) or "无"
                        self.toast("已识别故障关节", f"已标出：{names}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    m["faultParsing"] = False
                    m["faultError"] = err
                    self.notify()
                    self.toast("识别失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["faultParsing"] = False
                    m["faultError"] = err
                    self.notify()
                    self.toast("识别失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot(int)
    def motion_toggle_joint(self, joint_id):
        m = self._motion()
        try:
            n = int(joint_id)
        except Exception:
            return
        if not (1 <= n <= 22):
            return
        current = set(int(x) for x in (m.get("selectedJoints") or []) if 1 <= int(x) <= 22)
        if n in current:
            current.remove(n)
        else:
            current.add(n)
        m["selectedJoints"] = sorted(current)
        self._invalidate_prepared(m)
        self.notify()

    @Slot(str)
    def motion_apply_preset(self, csv):
        """快捷工况与隔离预设：设置隔离关节并立即刷新降级验机队列。"""
        m = self._motion()
        ids = set()
        for part in str(csv or "").replace("，", ",").split(","):
            part = part.strip()
            if not part:
                continue
            try:
                n = int(part)
            except Exception:
                continue
            if 1 <= n <= 22:
                ids.add(n)
        m["selectedJoints"] = sorted(ids)
        m["faultDraft"] = None
        m["plan"] = None
        m["planError"] = None
        self._invalidate_prepared(m)
        self.notify()
        self.motion_plan_suite()

    @Slot(str)
    def motion_apply_support_mode(self, mode):
        """模拟器工况切换：更新支撑模式并立即重算降级验机队列。"""
        if mode not in ("ground_then_suspended", "standing", "suspended"):
            return
        m = self._motion()
        m["supportMode"] = mode
        m["plan"] = None
        m["planError"] = None
        self._invalidate_prepared(m)
        self.notify()
        self.motion_plan_suite()

    @Slot(int)
    def motion_add_joint(self, joint_id):
        m = self._motion()
        try:
            n = int(joint_id)
        except Exception:
            return
        if 1 <= n <= 22:
            current = set(int(x) for x in (m.get("selectedJoints") or []))
            current.add(n)
            m["selectedJoints"] = sorted(current)
            self._invalidate_prepared(m)
            self.notify()

    @Slot(str, 'QVariant')
    def set_motion_ui(self, key, value):
        m = self._motion()
        if key == "mode":
            nv = str(value or "simulate")
            if nv not in ("simulate", "remote", "debug_remote"):
                return
            if m.get("executing") or m.get("preparing"):
                return
            old_mode = str(m.get("mode") or "simulate")
            if nv == old_mode:
                return
            if old_mode == "debug_remote":
                self._leave_debug_mode(m)
            elif nv == "debug_remote":
                self._enter_debug_mode(m)
            m["mode"] = nv
            self._invalidate_prepared(m)
            if nv == "simulate":
                if m.get("paramAutoClamped"):
                    m["params"] = {}
                    m["paramAutoClamped"] = False
                    self._refresh_param_preview_now()
            else:
                self._maybe_auto_clamp_trial_params(m, refresh=True)
        elif key in ("faultText", "faultLlmMode", "supportMode"):
            nv = str(value or "")
            m[key] = nv
        elif key == "runConfirmed":
            m["runConfirmed"] = bool(value)
        elif key in ("includeHead", "includeArms", "includeLegs", "saveToFleet", "debug"):
            if key == "saveToFleet" and m.get("mode") == "debug_remote":
                m["saveToFleet"] = False
            else:
                m[key] = bool(value)
        elif key in ("paramAmplitude", "paramSpeed", "paramScale"):
            param_map = {"paramAmplitude": "amplitudeDeg", "paramSpeed": "speedDegPerSec", "paramScale": "scale"}
            pk = param_map[key]
            nv = str(value or "")
            m["prepareError"] = None
            m["paramAutoClamped"] = False
            changed = nv != str(m.get("params", {}).get(pk) or "")
            if changed:
                self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
                self._invalidate_prepared(m)
            m.setdefault("params", {})[pk] = nv
            if changed:
                self._schedule_param_preview_refresh()
        elif key.startswith("approval."):
            m.setdefault("approval", {})[key.split(".", 1)[1]] = bool(value) if not isinstance(value, str) else value
        elif key.startswith("suspension."):
            m.setdefault("approval", {}).setdefault("suspension", {})[key.split(".", 1)[1]] = bool(value)
        elif key.startswith("obs."):
            name = key.split(".", 1)[1]
            obs_bucket = "debugObservation" if m.get("mode") == "debug_remote" else "observation"
            if name == "notes":
                m.setdefault(obs_bucket, {})["notes"] = str(value or "")
            else:
                if value is None or value == "" or value == "null":
                    m.setdefault(obs_bucket, {})[name] = None
                elif isinstance(value, str):
                    m.setdefault(obs_bucket, {})[name] = value.strip().lower() == "true"
                else:
                    m.setdefault(obs_bucket, {})[name] = bool(value)
        else:
            return
        self.notify()

    # ------------------------------------------------------------------ confirmation & plan
    def _plan_suite_payload(self, sid, joints=None):
        m = self._motion()
        payload = {
            "sessionId": sid,
            "disabledJointIds": sorted(set(int(x) for x in (joints if joints is not None else (m.get("selectedJoints") or [])))),
            "supportMode": m.get("supportMode") or "ground_then_suspended",
            "includeHead": m.get("includeHead", True) is not False,
            "includeArms": m.get("includeArms", True) is not False,
            "includeLegs": m.get("includeLegs", True) is not False,
        }
        return payload

    def _session_robot_key(self, robot):
        if not isinstance(robot, dict):
            return ""
        return f"{str(robot.get('robotId') or '').strip()}|{str(robot.get('host') or '').strip()}|{str(robot.get('port') or '').strip()}"

    def _is_fault_op_current(self, local_sid, robot_key, op_gen):
        if op_gen != getattr(self, "_motion_fault_op_gen", 0):
            return False
        if self.s.get("activeSessionID") != local_sid:
            return False
        sess = self.active_session() if hasattr(self, "active_session") else None
        cur_robot = (sess or {}).get("robot") if isinstance(sess, dict) else None
        return self._session_robot_key(cur_robot) == robot_key

    def _fleet_disabled_joints_strict(self, fleet_list, robot_snap):
        if not isinstance(fleet_list, list):
            raise APIError("设备台账响应格式异常")
        for item in fleet_list:
            if not isinstance(item, dict):
                raise APIError("设备台账条目格式异常")
        if not isinstance(robot_snap, dict):
            return []
        rid = str(robot_snap.get("robotId") or "").strip()
        host = str(robot_snap.get("host") or "").strip()
        by_id = [it for it in fleet_list if rid and str(it.get("id") or "").strip() == rid]
        by_host = [it for it in fleet_list if host and str(it.get("host") or "").strip() == host]
        if len(by_id) > 1 or len(by_host) > 1:
            raise APIError("设备台账存在重复记录")
        matched = None
        if rid:
            if not by_id:
                raise APIError(f"台账中未找到已登记设备 {rid}")
            matched = by_id[0]
            if host:
                matched_host = str(matched.get("host") or "").strip()
                if matched_host != host or (by_host and by_host[0] is not matched):
                    raise APIError("台账设备编号与当前连接地址不一致")
        elif by_host:
            matched = by_host[0]
        if matched is None:
            return []
        raw = matched.get("disabledJointIds")
        if not isinstance(raw, list):
            raise APIError("设备台账故障关节字段缺失或格式异常")
        out = []
        for x in raw:
            if isinstance(x, bool) or not isinstance(x, int) or not (1 <= x <= 22):
                raise APIError("设备台账故障关节编号无效")
            out.append(x)
        return sorted(set(out))

    @Slot()
    def motion_confirm_faults(self):
        m = self._motion()
        if m.get("confirming"):
            return
        joints = sorted(set(
            int(x) for x in (m.get("selectedJoints") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        ))
        support_mode = m.get("supportMode") or "ground_then_suspended"
        inc_head = m.get("includeHead", True) is not False
        inc_arms = m.get("includeArms", True) is not False
        inc_legs = m.get("includeLegs", True) is not False
        # Debug 预览模式：严禁调用 confirm-faults、严禁绑定 sessionId/robotId 或修改台账
        if m.get("mode") == "debug_remote":
            m["confirming"] = True
            m["planError"] = None
            self.notify()

            def debug_work():
                try:
                    plan = self.api.post("/api/motion/plan-suite", {
                        "disabledJointIds": joints,
                        "supportMode": support_mode,
                        "includeHead": inc_head,
                        "includeArms": inc_arms,
                        "includeLegs": inc_legs,
                    }, timeout=60)

                    def apply_dbg():
                        m["confirming"] = False
                        if m.get("mode") != "debug_remote":
                            self.notify()
                            return
                        m["faultDraft"] = None
                        m["selectedJoints"] = joints
                        m["plan"] = plan
                        m["planError"] = None
                        self._invalidate_prepared(m)
                        self.notify()
                        self.toast("已生成模拟推荐动作", f"共 {len(plan.get('steps') or [])} 步（Debug 模式，不写入台账）", "ok")

                    self.ui(apply_dbg)
                except Exception as e:
                    msg = e.message if isinstance(e, APIError) else str(e)

                    def fail_dbg(err=msg):
                        m["confirming"] = False
                        m["planError"] = err
                        self.notify()
                        self.toast("生成推荐动作失败", err, "fail")

                    self.ui(fail_dbg)

            try:
                self.bg(debug_work)
            except Exception as e:
                m["confirming"] = False
                self.notify()
                self.toast("生成推荐动作失败", str(e), "fail")
            return

        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        draft = m.get("faultDraft") if isinstance(m.get("faultDraft"), dict) else {}
        draft_id = draft.get("draftId")
        save_to_fleet = m.get("saveToFleet") is True
        self._motion_fault_op_gen = getattr(self, "_motion_fault_op_gen", 0) + 1
        op_gen = self._motion_fault_op_gen
        m["confirming"] = True
        m["planError"] = None
        self.notify()

        def finish_unlock():
            if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                m["confirming"] = False
                self.notify()

        def work():
            try:
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                payload = {
                    "sessionId": sid,
                    "confirmedJointIds": joints,
                    "clarificationResolved": True,
                    "saveToFleet": save_to_fleet,
                }
                if draft_id:
                    payload["draftId"] = draft_id
                confirmed = self.api.post("/api/motion/confirm-faults", payload, timeout=60)
                refreshed_fleet = None
                if save_to_fleet or (isinstance(confirmed, dict) and confirmed.get("savedToFleet")):
                    try:
                        fl = self.api.get("/api/fleet", timeout=10)
                        if isinstance(fl, dict) and isinstance(fl.get("robots"), list) and all(isinstance(it, dict) for it in fl.get("robots")):
                            refreshed_fleet = fl.get("robots")
                    except Exception:
                        pass
                plan = None
                plan_error = None
                if self._is_fault_op_current(local_sid, robot_key, op_gen):
                    try:
                        plan_payload = {
                            "sessionId": sid,
                            "disabledJointIds": sorted(set(int(x) for x in (confirmed.get("effectiveDisabledJointIds") or []))),
                            "supportMode": support_mode,
                            "includeHead": inc_head,
                            "includeArms": inc_arms,
                            "includeLegs": inc_legs,
                        }
                        plan = self.api.post("/api/motion/plan-suite", plan_payload, timeout=60)
                    except Exception as pe:
                        plan_error = pe.message if isinstance(pe, APIError) else str(pe)

                def apply(rf=refreshed_fleet):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    if rf is not None:
                        self.s["fleetRobots"] = rf
                    m["confirmation"] = confirmed
                    m["faultDraft"] = None
                    m["selectedJoints"] = sorted(set(int(x) for x in (confirmed.get("effectiveDisabledJointIds") or [])))
                    m["plan"] = plan
                    m["planError"] = plan_error
                    self._invalidate_prepared(m)
                    self.notify()
                    names = "、".join(f"J{i}" for i in m["selectedJoints"]) or "无"
                    self.toast("故障关节确认完成", f"临时隔离：{names}{'（已写入台账）' if confirmed.get('savedToFleet') else ''}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    m["planError"] = err
                    self.notify()
                    self.toast("确认故障关节失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    m["planError"] = err
                    self.notify()
                    self.toast("确认故障关节失败", err, "fail")

                self.ui(fail2)

        try:
            self.bg(work)
        except Exception as e:
            finish_unlock()
            self.toast("确认故障关节失败", str(e), "fail")

    @Slot()
    def motion_clear_confirmation(self):
        m = self._motion()
        if m.get("confirming"):
            return
        if m.get("mode") == "debug_remote":
            m["selectedJoints"] = []
            m["faultDraft"] = None
            m["plan"] = None
            m["planError"] = None
            self._invalidate_prepared(m)
            self.notify()
            self.toast("已清除模拟隔离", "Debug 模式不改动正式设备台账", "info")
            return
        conf = m.get("confirmation") if isinstance(m.get("confirmation"), dict) else {}
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        connected_robot = robot_snap is not None
        all_current = sorted(set(
            int(x) for x in (conf.get("effectiveDisabledJointIds") or []) + (m.get("selectedJoints") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        ))
        if not connected_robot and not all_current:
            m["confirmation"] = None
            m["selectedJoints"] = []
            m["plan"] = None
            self._invalidate_prepared(m)
            self.notify()
            return
        self._motion_fault_op_gen = getattr(self, "_motion_fault_op_gen", 0) + 1
        op_gen = self._motion_fault_op_gen
        m["confirming"] = True
        self.notify()

        def finish_unlock():
            if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                m["confirming"] = False
                self.notify()

        def work():
            try:
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                refreshed_robots = None
                fleet_fixed = set()
                if connected_robot:
                    try:
                        fl = self.api.get("/api/fleet", timeout=10)
                        if not isinstance(fl, dict) or not isinstance(fl.get("robots"), list):
                            raise APIError("设备台账响应格式异常")
                        refreshed_robots = fl.get("robots")
                        fleet_fixed = set(self._fleet_disabled_joints_strict(refreshed_robots, robot_snap))
                    except Exception as fe:
                        err = fe.message if isinstance(fe, APIError) else str(fe)
                        def fail_fleet(msg=err):
                            if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                                m["confirming"] = False
                            self.notify()
                            if self._is_fault_op_current(local_sid, robot_key, op_gen):
                                self.toast("清除临时隔离已阻断", "无法获取最新设备台账，未执行清除：" + msg, "fail")
                        self.ui(fail_fleet)
                        return

                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return

                clearing = sorted(set(all_current) - fleet_fixed)
                if not clearing:
                    def apply_keep(fixed=sorted(fleet_fixed), robots=refreshed_robots):
                        if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                            m["confirming"] = False
                        if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                            self.notify()
                            return
                        if robots is not None:
                            self.s["fleetRobots"] = robots
                        m["confirmation"] = None
                        m["selectedJoints"] = fixed
                        m["plan"] = None
                        self._invalidate_prepared(m)
                        self.notify()
                        if fixed:
                            self.toast("已保留台账固有故障关节", "未解除：" + ", ".join(f"J{j}" for j in fixed), "info")
                    self.ui(apply_keep)
                    return

                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                res = self.api.post("/api/motion/confirm-faults", {
                    "sessionId": sid,
                    "confirmedJointIds": sorted(fleet_fixed),
                    "clearJointIds": clearing,
                    "clarificationResolved": True,
                    "saveToFleet": False,
                }, timeout=60)
                eff = sorted(set(
                    int(x) for x in ((res.get("effectiveDisabledJointIds") if isinstance(res, dict) else None) or [])
                    if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
                ))

                def apply(resp=res, kept=eff, robots=refreshed_robots):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    if robots is not None:
                        self.s["fleetRobots"] = robots
                    m["confirmation"] = resp
                    m["selectedJoints"] = kept
                    m["faultDraft"] = None
                    m["plan"] = None
                    self._invalidate_prepared(m)
                    self.notify()
                    if kept:
                        self.toast("已清除临时隔离，保留台账故障关节", ", ".join(f"J{j}" for j in kept), "info")
                    else:
                        self.toast("已清除本次会话的临时隔离关节", "", "info")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)
                def fail_clear(err=msg):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    self.notify()
                    if self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.toast("清除临时隔离失败", err, "fail")
                self.ui(fail_clear)

        try:
            self.bg(work)
        except Exception as e:
            finish_unlock()
            self.toast("清除临时隔离失败", str(e), "fail")

    @Slot()
    def motion_plan_suite(self):
        m = self._motion()
        m["planning"] = True
        m["planError"] = None
        self.notify()
        is_debug = (m.get("mode") == "debug_remote")

        def work():
            try:
                sid = None if is_debug else self._motion_session_id()
                payload = self._plan_suite_payload(sid)
                if is_debug:
                    payload.pop("sessionId", None)
                plan = self.api.post("/api/motion/plan-suite", payload, timeout=60)

                def apply():
                    m["planning"] = False
                    if is_debug and m.get("mode") != "debug_remote":
                        self.notify()
                        return
                    m["plan"] = plan
                    m["planError"] = None
                    self.notify()
                    self.toast("推荐动作队列已更新", f"共 {len(plan.get('steps') or [])} 步，隔离 {len(plan.get('disabledJointIds') or [])} 关节", "ok")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)

                def fail(err=msg):
                    m["planning"] = False
                    m["planError"] = err
                    self.notify()
                    self.toast("生成方案失败", err, "fail")

                self.ui(fail)

        self.bg(work)

    # ------------------------------------------------------------------ prepare / execute / observe
    def _validate_motion_params(self, m, mode):
        """按用例轨迹类型校验并过滤参数：新轨迹仅接受 scale/speed，旧轨迹接受 amplitudeDeg/speed。"""
        raw = m.get("params") if isinstance(m.get("params"), dict) else {}
        cp = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
        tc = cp.get("testCase") if isinstance(cp.get("testCase"), dict) else {}
        spec = tc.get("trajectorySpec") if isinstance(tc.get("trajectorySpec"), dict) else {}
        waypoint = isinstance(spec.get("targetWaypoints"), list) and len(spec.get("targetWaypoints")) > 0
        errors = []
        params = {}

        def parse_num(key, label):
            val = str(raw.get(key) or "").strip()
            if not val:
                return None
            try:
                f = float(val)
            except Exception:
                errors.append("%s「%s」格式不正确，请只填写数字（例如 0.5 或 10）" % (label, val))
                return None
            if not math.isfinite(f):
                errors.append("%s必须是有限数字" % label)
                return None
            return f

        try:
            max_speed = float(spec.get("maxSpeedDegPerSec")) if spec.get("maxSpeedDegPerSec") is not None else None
        except Exception:
            max_speed = None
        speed_val = parse_num("speedDegPerSec", "速度")
        if waypoint:
            scale_val = parse_num("scale", "幅度倍率")
            if scale_val is not None:
                if scale_val < 0.25 or scale_val > 1:
                    errors.append("幅度倍率需在 0.25 – 1 之间（例如 0.5）")
                else:
                    params["scale"] = scale_val
        else:
            amp_val = parse_num("amplitudeDeg", "运动幅度")
            if amp_val is not None:
                if amp_val < 2:
                    errors.append("运动幅度必须不小于 2°（例如 10）")
                else:
                    params["amplitudeDeg"] = amp_val
        if speed_val is not None:
            if speed_val < 2:
                errors.append("运动速度必须不小于 2°/s（例如 10）")
            elif max_speed is not None and speed_val > max_speed:
                errors.append("运动速度不能超过当前动作上限 %.0f°/s（例如 %.0f）" % (max_speed, min(10.0, max_speed)))
            else:
                params["speedDegPerSec"] = speed_val

        lifecycle = tc.get("lifecycle")
        remote_trial = (mode == "remote" and lifecycle not in ("approved", "hardware_approved", "enabled")
                        and tc.get("allowCommissioning") is True)
        if remote_trial and spec and not waypoint:
            default_amp = spec.get("amplitudeDeg")
            eff_amp = params.get("amplitudeDeg") if "amplitudeDeg" in params else default_amp
            if eff_amp is not None and float(eff_amp) > 20:
                detail = ("默认 %.0f°" % float(default_amp)) if "amplitudeDeg" not in params else ("当前填写 %.0f°" % float(eff_amp))
                errors.append("实机试运行幅度上限为 20°（%s），请调低或点击「调整至允许范围」" % detail)
            default_speed = spec.get("maxSpeedDegPerSec")
            eff_speed = params.get("speedDegPerSec") if "speedDegPerSec" in params else default_speed
            if eff_speed is not None and float(eff_speed) > 20:
                detail = ("默认 %.0f°/s" % float(default_speed)) if "speedDegPerSec" not in params else ("当前填写 %.0f°/s" % float(eff_speed))
                errors.append("实机试运行速度上限为 20°/s（%s），请调低或点击「调整至允许范围」" % detail)

        return params, ("；".join(errors) if errors else "")

    @Slot()
    def motion_clear_params(self):
        m = self._motion()
        self._stop_param_timer()
        if m.get("params"):
            self._invalidate_prepared(m)
        m["params"] = {}
        m["paramAutoClamped"] = False
        m["prepareError"] = None
        self.notify()
        self._refresh_param_preview_now()

    @Slot()
    def motion_fill_safe_params(self):
        """填入符合当前用例类型与实机试运行上限的保守参数，并刷新 3D 预演。"""
        m = self._motion()
        self._stop_param_timer()
        cp = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
        tc = cp.get("testCase") if isinstance(cp.get("testCase"), dict) else {}
        spec = tc.get("trajectorySpec") if isinstance(tc.get("trajectorySpec"), dict) else {}
        params = {}
        waypoint = isinstance(spec.get("targetWaypoints"), list) and len(spec.get("targetWaypoints")) > 0
        if waypoint:
            params["scale"] = "0.5"
            try:
                ms = float(spec.get("maxSpeedDegPerSec"))
                params["speedDegPerSec"] = ("%g" % max(2.0, min(ms, 15.0)))
            except Exception:
                pass
        else:
            try:
                amp = float(spec.get("amplitudeDeg")) if spec.get("amplitudeDeg") is not None else 10.0
            except Exception:
                amp = 10.0
            params["amplitudeDeg"] = ("%g" % max(2.0, min(amp, 20.0)))
            try:
                ms = float(spec.get("maxSpeedDegPerSec")) if spec.get("maxSpeedDegPerSec") is not None else 10.0
                params["speedDegPerSec"] = ("%g" % max(2.0, min(ms, 20.0)))
            except Exception:
                pass
        if params != (m.get("params") or {}):
            self._invalidate_prepared(m)
        m["params"] = params
        m["paramAutoClamped"] = False
        m["prepareError"] = None
        self.notify()
        self._refresh_param_preview_now()
        self.toast("已调整至允许范围", "已按当前动作上限填入参数并刷新 3D 预演", "info")

    def _slim_prepared(self, result):
        raw_req = result.get("requiredApprovals")
        tc_res = result.get("testCase") if isinstance(result.get("testCase"), dict) else {}
        susp_keys = result.get("suspensionKeys") or (raw_req.get("suspensionKeys") if isinstance(raw_req, dict) else None) or []
        if isinstance(raw_req, dict):
            req_approvals = {
                "suspensionRequired": bool(raw_req.get("suspensionRequired")),
                "commissioningRequired": bool(raw_req.get("commissioningRequired")),
                "suspensionKeys": list(raw_req.get("suspensionKeys") or susp_keys),
            }
        else:
            req_approvals = {
                "suspensionRequired": bool(tc_res.get("requiresSuspension")),
                "commissioningRequired": bool(
                    result.get("mode") == "remote"
                    and tc_res.get("lifecycle") not in ("approved", "hardware_approved", "enabled")
                    and tc_res.get("allowCommissioning") is True
                ),
                "suspensionKeys": list(susp_keys),
            }
        return {
            "motionPlanId": result.get("motionPlanId"),
            "mode": result.get("mode"),
            "trajectoryHash": result.get("trajectoryHash"),
            "testCase": tc_res,
            "params": result.get("params") or {},
            "warning": result.get("warning"),
            "stopInstructions": _as_list(result.get("stopInstructions")),
            "recommendedAlternatives": result.get("recommendedAlternatives") or [],
            "requiredApprovals": req_approvals,
            "disabledJointIds": result.get("disabledJointIds") or [],
            "suspensionKeys": list(req_approvals["suspensionKeys"]),
            "phaseTimeline": result.get("phaseTimeline") or [],
            "schematicFrameCount": len(result.get("schematicFrames") or []),
            "sampleCount": len(((result.get("plan") or {}).get("samples")) or []),
            "timeoutSec": (result.get("plan") or {}).get("timeoutSec"),
            "jointIds": (result.get("plan") or {}).get("jointIds") or [],
        }

    def _apply_exec_result(self, m, slim, executions):
        m["executing"] = False
        m["canceling"] = False
        m["executionKind"] = ""
        m["executingPlanId"] = None
        m["executingSessionId"] = None
        m["executingTestId"] = None
        m["executeError"] = None
        m["record"] = slim
        m["prepared"] = None
        m["runConfirmed"] = False
        if executions is not None:
            m["executions"] = executions
        res_block = (slim or {}).get("result") or {}
        m["cancelState"] = res_block.get("cancelState")
        m["observation"] = _empty_obs()
        self.notify()
        ev = (slim or {}).get("evaluation") or {}
        cs = res_block.get("cancelState") or ""
        ctrl_rel = res_block.get("controlReleased")
        is_remote_rec = (slim or {}).get("mode") == "remote"
        errs = [str(x) for x in (res_block.get("errors") or []) if str(x or "").strip()]
        if cs == "stop_unconfirmed_check_on_site" or (is_remote_rec and ctrl_rel is None and not errs):
            self.toast("运动停止状态未知", "运动停止状态未知，请立即现场核对并按停止预案处置", "fail")
        elif ctrl_rel is False:
            self.toast("执行器已停止（控制权未释放）", "机器人控制权尚未释放，请立即现场核对并按停止预案处置", "fail")
        elif res_block.get("cancelled"):
            if cs == "control_released" and ctrl_rel is True:
                self.toast("运动已安全中止", "机器人控制权已确认释放", "warn")
            elif cs == "executor_stopped" and ctrl_rel is True:
                self.toast("运动已中止", "仿真执行器已安全停止", "warn")
            else:
                self.toast("运动停止状态未知", "运动停止状态未知，请立即现场核对并按停止预案处置", "fail")
        elif errs:
            hints = [motion_error_hint(x) for x in errs]
            title = "实机运动测试中止" if is_remote_rec else "仿真运行中止"
            self.toast(title, "；".join(hints), "fail")
        else:
            verdict_cn = VERDICT_CN.get(ev.get("verdict"), "待确认")
            triage_cn = TRIAGE_CN.get(ev.get("triage"), "待归因")
            tone = "ok" if ev.get("verdict") == "pass" else "warn"
            done_title = "实机运动测试完成" if is_remote_rec else "仿真演练完成"
            self.toast(done_title, f"判定：{verdict_cn} · 归因：{triage_cn}", tone)

    # ------------------------------------------------------------------ Debug remote preview state machine
    def _debug_check_joint_conflict(self, m, test_id):
        """纯本地检查 Debug 模式下选中动作是否与当前已隔离关节冲突，并推荐替代动作。"""
        disabled = sorted(set(int(x) for x in (m.get("selectedJoints") or []) if 1 <= int(x) <= 22))
        if not disabled:
            return None, []
        cp = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
        tc = cp.get("testCase") if isinstance(cp.get("testCase"), dict) else {}
        if not tc:
            reg = m.get("registry") if isinstance(m.get("registry"), dict) else {}
            tc = next((c for c in (reg.get("cases") or []) if c.get("testId") == test_id), {})
        related = set(int(x) for x in ((tc.get("jointIds") or []) + (tc.get("supportJointIds") or [])) if str(x).isdigit())
        blocked = sorted(related.intersection(disabled))
        if not blocked:
            return None, []
        reg = m.get("registry") if isinstance(m.get("registry"), dict) else {}
        alts = []
        dis_set = set(disabled)
        for c in (reg.get("cases") or []):
            cid = c.get("testId")
            if not cid or cid == test_id:
                continue
            avoids = set(int(x) for x in (c.get("avoidsJointIds") or []) if str(x).isdigit())
            c_rel = set(int(x) for x in ((c.get("jointIds") or []) + (c.get("supportJointIds") or [])) if str(x).isdigit())
            if avoids.intersection(blocked) and not c_rel.intersection(dis_set):
                alts.append({
                    "testId": str(cid),
                    "title": str(c.get("title") or cid),
                    "reason": str(c.get("note") or ("避开已隔离关节 " + "、".join(f"J{j}" for j in blocked))),
                    "requiresSuspension": c.get("requiresSuspension") is True,
                })
        err_msg = "当前动作涉及已隔离关节 " + "、".join(f"J{j}" for j in blocked) + "，请先切换为下方安全替代动作或解除隔离。"
        return err_msg, alts[:5]

    def _start_debug_remote_run(self, test_id, params):
        m = self._motion()
        self._stop_debug_timers()
        self._motion_debug_gen = getattr(self, "_motion_debug_gen", 0) + 1
        dgen = self._motion_debug_gen
        cp = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
        tc = cp.get("testCase") if isinstance(cp.get("testCase"), dict) else {}
        raw_phases = cp.get("phaseTimeline") or (m.get("preview") or {}).get("phases") or []
        phase_labels = [str(p.get("label") or p.get("phase") or "").strip() for p in raw_phases if isinstance(p, dict) and str(p.get("label") or p.get("phase") or "").strip()]
        if not phase_labels:
            phase_labels = ["关节按轨迹运行中"]
        scale = float(getattr(self, "_debug_duration_scale", 1.0) or 1.0)
        raw_dur = float((m.get("preview") or {}).get("durationSec") or tc.get("durationSec") or 12.0)
        motion_sec = max(2.6, min(5.5, raw_dur * 0.25)) * scale
        prep_sec = 0.6 * scale
        ready_sec = 0.7 * scale
        ret_sec = 1.0 * scale
        total_sec = prep_sec + ready_sec + motion_sec + ret_sec
        self._motion_debug_plan = {
            "gen": dgen,
            "testId": test_id,
            "params": dict(params or {}),
            "jointIds": list(tc.get("testedJointIds") or tc.get("jointIds") or [21, 22]),
            "startedAt": time.monotonic(),
            "prepEnd": prep_sec,
            "readyEnd": prep_sec + ready_sec,
            "motionEnd": prep_sec + ready_sec + motion_sec,
            "totalSec": total_sec,
            "phaseLabels": phase_labels,
        }
        m["executing"] = True
        m["canceling"] = False
        m["cancelState"] = None
        m["executionKind"] = "debug_remote"
        m["executingPlanId"] = "debug-" + new_id()
        m["executingSessionId"] = None
        m["executingTestId"] = test_id
        m["executeError"] = None
        m["prepareError"] = None
        m["prepareAlternatives"] = []
        m["runConfirmed"] = False
        m["debugProgress"] = 0.02
        m["debugPhaseLabel"] = "检查测试条件"
        m["debugRecord"] = None
        m["debugObservation"] = _empty_obs()
        self.notify()

        if QCoreApplication.instance() is not None:
            t = getattr(self, "_motion_debug_timer", None)
            if t is None:
                t = QTimer(self)
                t.setInterval(120)
                t.timeout.connect(self._debug_tick)
                self._motion_debug_timer = t
            t.start()

    def _debug_tick(self):
        plan = getattr(self, "_motion_debug_plan", None)
        if not isinstance(plan, dict) or plan.get("gen") != getattr(self, "_motion_debug_gen", 0):
            self._stop_debug_timers()
            return
        m = self._motion()
        if m.get("mode") != "debug_remote" or m.get("executionKind") != "debug_remote" or not m.get("executing"):
            self._stop_debug_timers()
            return
        elapsed = max(0.0, time.monotonic() - float(plan["startedAt"]))
        total = max(0.05, float(plan["totalSec"]))
        if elapsed >= total:
            self._debug_finish(plan["gen"])
            return
        prog = min(0.99, max(0.02, elapsed / total))
        if elapsed < plan["prepEnd"]:
            label = "检查测试条件"
        elif elapsed < plan["readyEnd"]:
            label = "准备进入运动"
        elif elapsed < plan["motionEnd"]:
            labels = plan["phaseLabels"]
            span = max(0.01, plan["motionEnd"] - plan["readyEnd"])
            idx = min(len(labels) - 1, int(((elapsed - plan["readyEnd"]) / span) * len(labels)))
            label = labels[idx]
        else:
            label = "正在回到初始姿态"
        m["debugProgress"] = round(prog, 3)
        m["debugPhaseLabel"] = label
        self.notify()

    def _debug_finish(self, expected_gen=None):
        plan = getattr(self, "_motion_debug_plan", None)
        cur_gen = getattr(self, "_motion_debug_gen", 0)
        if expected_gen is not None and expected_gen != cur_gen:
            return
        if not isinstance(plan, dict) or plan.get("gen") != cur_gen:
            return
        self._stop_debug_timers()
        m = self._motion()
        if m.get("mode") != "debug_remote" or m.get("executionKind") != "debug_remote":
            return
        test_id = plan["testId"]
        jids = [int(x) for x in (plan.get("jointIds") or []) if str(x).isdigit()][:12]
        joints_eval = []
        for idx, jid in enumerate(jids):
            base_err = round(0.28 + ((idx * 7 + jid) % 5) * 0.11, 2)
            joints_eval.append({
                "id": jid,
                "dataQuality": "good",
                "maxAbsErrorDeg": base_err,
                "endpointErrorDeg": round(base_err * 0.55, 2),
                "holdDriftDeg": round(0.06 + (idx % 3) * 0.04, 2),
                "returnErrorDeg": round(base_err * 0.42, 2),
                "withinThresholds": True,
            })
        m["executing"] = False
        m["canceling"] = False
        m["executionKind"] = ""
        m["executingPlanId"] = None
        m["executingTestId"] = None
        m["cancelState"] = None
        m["debugProgress"] = 1.0
        m["debugPhaseLabel"] = "模拟执行完成"
        m["debugObservation"] = _empty_obs()
        m["debugRecord"] = {
            "executionId": "debug-" + new_id(),
            "testId": test_id,
            "mode": "debug_remote",
            "isDebug": True,
            "verdict": "inconclusive",
            "triage": "insufficient_evidence",
            "observation": {},
            "evaluation": {
                "verdict": "inconclusive",
                "triage": "insufficient_evidence",
                "reasons": ["Debug 模拟运行已完成，可在下方体验现场肉眼观察回填（不写入台账或正式报告）"],
                "joints": joints_eval,
            },
            "result": {
                "errors": [],
                "stoppedSafely": True,
                "cancelled": False,
                "cancelState": None,
                "controlReleased": True,
            },
        }
        self._motion_debug_plan = None
        self.notify()
        self.toast("Debug 模拟实机运行完成", f"{test_id} · 可继续体验下方观察回填", "ok")

    def _debug_cancel(self):
        m = self._motion()
        plan = getattr(self, "_motion_debug_plan", None) or {}
        dgen = getattr(self, "_motion_debug_gen", 0)
        self._stop_debug_timers()
        m["canceling"] = True
        m["cancelState"] = "cancel_requested"
        m["debugPhaseLabel"] = "正在中止模拟运动…"
        self.notify()
        test_id = m.get("executingTestId") or plan.get("testId") or m.get("selectedCaseId") or ""

        def finish_cancel(gen=dgen, tid=test_id):
            if gen != getattr(self, "_motion_debug_gen", 0):
                return
            if m.get("mode") != "debug_remote" or m.get("executionKind") != "debug_remote":
                return
            m["executing"] = False
            m["canceling"] = False
            m["executionKind"] = ""
            m["executingPlanId"] = None
            m["executingTestId"] = None
            m["cancelState"] = "control_released"
            m["debugPhaseLabel"] = "模拟运动已取消"
            m["debugObservation"] = _empty_obs()
            m["debugRecord"] = {
                "executionId": "debug-cancel-" + new_id(),
                "testId": tid,
                "mode": "debug_remote",
                "isDebug": True,
                "verdict": "aborted",
                "triage": "insufficient_evidence",
                "observation": {},
                "evaluation": {
                    "verdict": "aborted",
                    "triage": "insufficient_evidence",
                    "reasons": ["Debug 模拟运动已主动中止，控制权已模拟释放"],
                    "joints": [],
                },
                "result": {
                    "errors": ["CANCELLED"],
                    "stoppedSafely": True,
                    "cancelled": True,
                    "cancelState": "control_released",
                    "controlReleased": True,
                },
            }
            self._motion_debug_plan = None
            self.notify()
            self.toast("模拟运动已取消", "Debug 模拟控制权已释放（未连接真机）", "warn")

        delay_ms = max(10, int(300 * float(getattr(self, "_debug_duration_scale", 1.0) or 1.0)))
        if QCoreApplication.instance() is not None:
            old_ct = getattr(self, "_motion_debug_cancel_timer", None)
            if old_ct is not None:
                try:
                    old_ct.stop()
                    old_ct.deleteLater()
                except Exception:
                    pass
            ct = QTimer(self)
            ct.setSingleShot(True)
            ct.setInterval(delay_ms)
            ct.timeout.connect(finish_cancel)
            self._motion_debug_cancel_timer = ct
            ct.start()
        else:
            finish_cancel()

    @Slot()
    def motion_run(self):
        """统一的一键运行入口：仿真零确认直跑；实机单勾确认后自动 prepare+execute；Debug 本地模拟。"""
        m = self._motion()
        if bool((self.s.get("activeInspectionMotion") or {}).get("executing")):
            self.toast("综合体检运动进行中", "请先等待体检运动结束或点击顶部取消按钮", "warn")
            return
        if m.get("executing") or m.get("preparing"):
            self.toast("已有运动任务进行中", "请等待当前任务结束或点击立即取消", "warn")
            return
        if m.get("caseLoading") or m.get("paramsLoading"):
            self.toast("正在更新 3D 预演", "请等预演刷新完成后再运行", "warn")
            return
        if m.get("previewStale"):
            self.toast("预演未更新成功", "请修正参数或点击「恢复默认参数」刷新预演后再运行", "warn")
            return
        test_id = m.get("selectedCaseId")
        if not test_id:
            self.toast("请先选择动作", "", "warn")
            return
        mode = str(m.get("mode") or "simulate")
        if mode not in ("simulate", "remote", "debug_remote"):
            mode = "simulate"
        eff_mode = "remote" if mode in ("remote", "debug_remote") else "simulate"
        params, param_error = self._validate_motion_params(m, eff_mode)
        if param_error:
            m["prepareError"] = param_error
            m["prepareAlternatives"] = []
            self.notify()
            self.toast("参数需要调整", param_error, "warn")
            return

        if mode == "debug_remote":
            if m.get("runConfirmed") is not True:
                self.toast("请先勾选安全确认", "模拟实机运行前请先勾选确认项", "warn")
                return
            conflict_err, alts = self._debug_check_joint_conflict(m, test_id)
            if conflict_err:
                m["prepareError"] = conflict_err
                m["prepareAlternatives"] = alts
                m["runConfirmed"] = False
                self.notify()
                self.toast("当前动作与已隔离关节冲突", "可一键切换下方推荐的替代动作", "warn")
                return
            self._start_debug_remote_run(test_id, params)
            return

        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        if mode == "remote":
            has_robot = bool(sess and (sess.get("robot") or sess.get("robots")))
            if not has_robot:
                self.toast("尚未连接机器人", "请先点击「连接机器人」完成连接后再运行实机测试", "warn")
                return
            if m.get("runConfirmed") is not True:
                self.toast("请先勾选运行前安全确认", "", "warn")
                return

        cp = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
        expected_susp = bool((cp.get("testCase") or {}).get("requiresSuspension"))
        joints_snap = sorted(set(int(x) for x in (m.get("selectedJoints") or [])))
        self._stop_param_timer()
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        pgen = self._motion_prep_gen
        self._motion_exec_gen = getattr(self, "_motion_exec_gen", 0) + 1
        exec_gen = self._motion_exec_gen

        m["preparing"] = True
        m["prepared"] = None
        m["prepareError"] = None
        m["prepareAlternatives"] = []
        m["executeError"] = None
        m["cancelState"] = None
        m["record"] = None
        m["runConfirmed"] = False
        m["approval"] = _empty_approval()
        self.notify()

        def work_prepare():
            try:
                # 固定点击瞬间的会话 ID，禁止在后台重新读取可能已切换的活动会话
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                prep_payload = {
                    "sessionId": sid,
                    "testId": test_id,
                    "mode": mode,
                    "disabledJointIds": joints_snap,
                }
                if params:
                    prep_payload["params"] = params
                result = self.api.post("/api/motion/prepare", prep_payload, timeout=60)
                preview = self._build_motion_preview(result, prepared=True)
                slim_prep = self._slim_prepared(result)
                req_approvals = slim_prep.get("requiredApprovals") or {}

                def on_prepared():
                    # 所有状态校验（含代次、活动会话与机器人身份核验）与执行态提交统一在 UI 线程原子完成，通过后再派发 /execute
                    if pgen != getattr(self, "_motion_prep_gen", 0) or exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    cur_sess = self.active_session() if hasattr(self, "active_session") else None
                    cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
                    if self.s.get("activeSessionID") != local_sid or self._session_robot_key(cur_robot) != robot_key:
                        m["preparing"] = False
                        m["runConfirmed"] = False
                        self.notify()
                        self.toast("会话或机器人连接已变更", "已取消本次运行，请核对当前设备后重新确认", "warn")
                        return
                    if m.get("executing"):
                        m["preparing"] = False
                        self.notify()
                        return
                    if mode == "remote" and req_approvals.get("suspensionRequired") and not expected_susp:
                        m["preparing"] = False
                        m["prepared"] = slim_prep
                        if preview is not None:
                            m["preview"] = preview
                        m["runConfirmed"] = False
                        self.notify()
                        self.toast("该动作需全程悬空", "请核对悬空吊挂要求后重新勾选确认并运行", "warn")
                        return

                    exec_plan_id = slim_prep.get("motionPlanId")
                    tc_res = slim_prep.get("testCase") or {}
                    exec_test_id = tc_res.get("testId") or test_id
                    exec_joints = sorted(set(int(x) for x in (slim_prep.get("disabledJointIds") if isinstance(slim_prep.get("disabledJointIds"), list) else joints_snap)))
                    m["preparing"] = False
                    m["prepared"] = slim_prep
                    if preview is not None:
                        m["preview"] = preview
                    m["executing"] = True
                    m["canceling"] = False
                    m["cancelState"] = None
                    m["executionKind"] = mode
                    m["executingPlanId"] = exec_plan_id
                    m["executingSessionId"] = sid
                    m["executingTestId"] = exec_test_id
                    m["executeError"] = None
                    self.notify()

                    appr = _build_execute_approval(slim_prep, confirmed=True)
                    exec_payload = {
                        "sessionId": sid,
                        "motionPlanId": exec_plan_id,
                        "mode": slim_prep.get("mode"),
                        "testId": exec_test_id,
                        "trajectoryHash": slim_prep.get("trajectoryHash"),
                        "confirm": appr["confirm"],
                        "motionApproved": appr["motionApproved"],
                        "previewConfirmed": appr["previewConfirmed"],
                        "operatorPresent": appr["operatorPresent"],
                        "workspaceClear": appr["workspaceClear"],
                        "supportConfirmed": appr["supportConfirmed"],
                        "commissioningApproved": appr["commissioningApproved"],
                        "stopPlan": appr["stopPlan"],
                        "suspensionChecklist": appr["suspensionChecklist"],
                        "debug": False,
                        "disabledJointIds": exec_joints,
                    }

                    def work_execute():
                        try:
                            record = self.api.post("/api/motion/execute", exec_payload, timeout=240)
                            slim_rec = slim_motion_record(record)
                            executions = []
                            try:
                                ex = self.api.get("/api/motion/executions", {"sessionId": sid}, timeout=30)
                                executions = slim_motion_execution_list(ex.get("executions") or [])
                            except Exception:
                                pass

                            def done():
                                if exec_gen != getattr(self, "_motion_exec_gen", 0):
                                    return
                                self._apply_exec_result(m, slim_rec, executions)

                            self.ui(done)
                        except APIError as e2:
                            msg2 = e2.message
                            raw_alts2 = []
                            try:
                                raw_alts2 = (e2.data or {}).get("recommendedAlternatives") or []
                            except Exception:
                                raw_alts2 = []
                            norm_alts2 = _normalize_alternatives(raw_alts2)

                            def fail_exec_api(err=msg2, alternatives=norm_alts2):
                                if exec_gen != getattr(self, "_motion_exec_gen", 0):
                                    return
                                m["executing"] = False
                                m["canceling"] = False
                                m["executionKind"] = ""
                                m["executingPlanId"] = None
                                m["executingSessionId"] = None
                                m["executingTestId"] = None
                                m["runConfirmed"] = False
                                m["executeError"] = err
                                if alternatives:
                                    m["prepareAlternatives"] = alternatives
                                self.notify()
                                self.toast("运动运行失败", err, "fail")

                            self.ui(fail_exec_api)
                        except Exception as e2:
                            msg2 = str(e2)

                            def fail_exec_other(err=msg2):
                                if exec_gen != getattr(self, "_motion_exec_gen", 0):
                                    return
                                m["executing"] = False
                                m["canceling"] = False
                                m["executionKind"] = ""
                                m["executingPlanId"] = None
                                m["executingSessionId"] = None
                                m["executingTestId"] = None
                                m["runConfirmed"] = False
                                m["executeError"] = err
                                self.notify()
                                self.toast("运动运行失败", err, "fail")

                            self.ui(fail_exec_other)

                    try:
                        self.bg(work_execute)
                    except Exception as bg_err:
                        m["executing"] = False
                        m["canceling"] = False
                        m["executionKind"] = ""
                        m["executingPlanId"] = None
                        m["executingSessionId"] = None
                        m["executingTestId"] = None
                        m["executeError"] = str(bg_err)
                        self.notify()
                        self.toast("运动运行失败", str(bg_err), "fail")

                self.ui(on_prepared)
            except APIError as e:
                msg = e.message
                raw_alts = []
                try:
                    raw_alts = (e.data or {}).get("recommendedAlternatives") or []
                except Exception:
                    raw_alts = []
                norm_alts = _normalize_alternatives(raw_alts)

                def fail_prep_api(err=msg, alternatives=norm_alts):
                    if pgen != getattr(self, "_motion_prep_gen", 0):
                        return
                    m["preparing"] = False
                    m["runConfirmed"] = False
                    m["prepareError"] = err
                    m["prepareAlternatives"] = alternatives
                    self.notify()
                    self.toast("无法运行该动作" if alternatives else "运动准备失败", err, "fail")

                self.ui(fail_prep_api)
            except Exception as e:
                msg = str(e)

                def fail_prep_other(err=msg):
                    if pgen != getattr(self, "_motion_prep_gen", 0):
                        return
                    m["preparing"] = False
                    m["runConfirmed"] = False
                    m["prepareError"] = err
                    self.notify()
                    self.toast("运动准备失败", err, "fail")

                self.ui(fail_prep_other)

        self.bg(work_prepare)

    @Slot()
    def motion_prepare(self):
        m = self._motion()
        if m.get("mode") == "debug_remote":
            self.toast("Debug 模式不调用正式准备接口", "请直接点击「开始模拟实机运行」", "info")
            return
        if m.get("executing") or m.get("preparing"):
            self.toast("已有运动任务进行中", "请先等待完成或点击立即取消运动后再生成新计划", "warn")
            return
        test_id = m.get("selectedCaseId")
        if not test_id:
            self.toast("请先选择动作", "", "warn")
            return
        mode = "remote" if m.get("mode") == "remote" else "simulate"
        params, param_error = self._validate_motion_params(m, mode)
        if param_error:
            m["preparing"] = False
            m["prepareError"] = param_error
            m["prepareAlternatives"] = []
            self.notify()
            self.toast("参数填写有误", param_error, "warn")
            return
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        pgen = self._motion_prep_gen
        m["preparing"] = True
        m["prepared"] = None
        m["prepareError"] = None
        m["prepareAlternatives"] = []
        m["executeError"] = None
        m["cancelState"] = None
        m["record"] = None
        m["runConfirmed"] = False
        m["approval"] = _empty_approval()
        self.notify()
        joints = sorted(set(int(x) for x in (m.get("selectedJoints") or [])))

        def work():
            try:
                sid = self._motion_session_id()
                payload = {
                    "sessionId": sid,
                    "testId": test_id,
                    "mode": mode,
                    "disabledJointIds": joints,
                }
                if params:
                    payload["params"] = params
                result = self.api.post("/api/motion/prepare", payload, timeout=60)
                preview = self._build_motion_preview(result, prepared=True)
                slim = self._slim_prepared(result)

                def apply():
                    if pgen != getattr(self, "_motion_prep_gen", 0):
                        return
                    if m.get("executing"):
                        m["preparing"] = False
                        self.notify()
                        return
                    m["preparing"] = False
                    m["prepared"] = slim
                    if preview is not None:
                        m["preview"] = preview
                    m["prepareError"] = None
                    m["prepareAlternatives"] = []
                    m["runConfirmed"] = False
                    m["approval"] = _empty_approval()
                    self.notify()
                    mode_cn = "远端真机" if slim.get("mode") == "remote" else "仿真预演"
                    self.toast("预演计划已生成", f"{test_id} · {mode_cn}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message
                raw_alts = []
                try:
                    raw_alts = (e.data or {}).get("recommendedAlternatives") or []
                except Exception:
                    raw_alts = []
                norm_alts = _normalize_alternatives(raw_alts)

                def fail(err=msg, alternatives=norm_alts):
                    if pgen != getattr(self, "_motion_prep_gen", 0):
                        return
                    m["preparing"] = False
                    m["prepareError"] = err
                    m["prepareAlternatives"] = alternatives
                    self.notify()
                    self.toast("预演未通过", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    if pgen != getattr(self, "_motion_prep_gen", 0):
                        return
                    m["preparing"] = False
                    m["prepareError"] = err
                    self.notify()
                    self.toast("预演失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_execute(self):
        if bool((self.s.get("activeInspectionMotion") or {}).get("executing")):
            self.toast("综合体检运动进行中", "请先等待体检运动结束或点击顶部取消按钮", "warn")
            return
        m = self._motion()
        if m.get("mode") == "debug_remote":
            self.toast("Debug 模式不会下发正式运动指令", "请直接点击「开始模拟实机运行」", "info")
            return
        prepared = m.get("prepared")
        if not isinstance(prepared, dict):
            self.toast("请先生成预演计划", "", "warn")
            return
        if prepared.get("mode") == "debug_remote":
            return
        if m.get("executing"):
            self.toast("已有运动测试在执行", "请等待当前测试结束或点击立即取消", "warn")
            return
        if m.get("preparing"):
            self.toast("正在生成新预演计划", "请等待新预演完成后再执行", "warn")
            return
        tc = prepared.get("testCase") if isinstance(prepared.get("testCase"), dict) else {}
        prep_mode = prepared.get("mode") or "simulate"
        if prep_mode == "remote" and m.get("runConfirmed") is not True:
            self.toast("请先勾选运行前安全确认", "", "warn")
            return
        if m.get("selectedCaseId") and tc.get("testId") and tc.get("testId") != m.get("selectedCaseId"):
            self.toast("当前选中动作与待执行计划不一致", "请重新运行当前选中的动作。", "warn")
            return
        self._motion_exec_gen = getattr(self, "_motion_exec_gen", 0) + 1
        exec_gen = self._motion_exec_gen
        exec_plan_id = prepared.get("motionPlanId")
        exec_test_id = tc.get("testId") or m.get("selectedCaseId") or ""
        m["executing"] = True
        m["canceling"] = False
        m["cancelState"] = None
        m["executionKind"] = prep_mode
        m["executingPlanId"] = exec_plan_id
        m["executingTestId"] = exec_test_id
        m["executeError"] = None
        m["runConfirmed"] = False
        self.notify()
        appr = _build_execute_approval(prepared, confirmed=True)
        raw_snap = prepared.get("disabledJointIds")
        joints = sorted(set(int(x) for x in (raw_snap if isinstance(raw_snap, list) else (m.get("selectedJoints") or []))))

        def work():
            try:
                sid = self._motion_session_id()
                def set_sid(s=sid):
                    if exec_gen == getattr(self, "_motion_exec_gen", 0) and m.get("executing"):
                        m["executingSessionId"] = s
                self.ui(set_sid)
                payload = {
                    "sessionId": sid,
                    "motionPlanId": exec_plan_id,
                    "mode": prep_mode,
                    "testId": tc.get("testId"),
                    "trajectoryHash": prepared.get("trajectoryHash"),
                    "confirm": appr["confirm"],
                    "motionApproved": appr["motionApproved"],
                    "previewConfirmed": appr["previewConfirmed"],
                    "operatorPresent": appr["operatorPresent"],
                    "workspaceClear": appr["workspaceClear"],
                    "supportConfirmed": appr["supportConfirmed"],
                    "commissioningApproved": appr["commissioningApproved"],
                    "stopPlan": appr["stopPlan"],
                    "suspensionChecklist": appr["suspensionChecklist"],
                    "debug": False,
                    "disabledJointIds": joints,
                }
                record = self.api.post("/api/motion/execute", payload, timeout=240)
                slim = slim_motion_record(record)
                executions = []
                try:
                    ex = self.api.get("/api/motion/executions", {"sessionId": sid}, timeout=30)
                    executions = slim_motion_execution_list(ex.get("executions") or [])
                except Exception:
                    pass

                def apply():
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    self._apply_exec_result(m, slim, executions)

                self.ui(apply)
            except APIError as e:
                msg = e.message
                raw_alts = []
                try:
                    raw_alts = (e.data or {}).get("recommendedAlternatives") or []
                except Exception:
                    raw_alts = []
                norm_alts = _normalize_alternatives(raw_alts)

                def fail(err=msg, alternatives=norm_alts):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["executing"] = False
                    m["canceling"] = False
                    m["executionKind"] = ""
                    m["executingPlanId"] = None
                    m["executingSessionId"] = None
                    m["executingTestId"] = None
                    m["executeError"] = err
                    if alternatives:
                        m["prepareAlternatives"] = alternatives
                    self.notify()
                    self.toast("运动执行失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["executing"] = False
                    m["canceling"] = False
                    m["executionKind"] = ""
                    m["executingPlanId"] = None
                    m["executingSessionId"] = None
                    m["executingTestId"] = None
                    m["executeError"] = err
                    self.notify()
                    self.toast("运动执行失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_cancel(self):
        m = self._motion()
        if not m.get("executing") or m.get("canceling"):
            return
        if m.get("executionKind") == "debug_remote":
            self._debug_cancel()
            return
        plan_id = m.get("executingPlanId") or ((m.get("prepared") or {}).get("motionPlanId"))
        if not plan_id:
            self.toast("当前没有可取消的运动计划", "", "warn")
            return
        exec_gen = getattr(self, "_motion_exec_gen", 0)
        m["canceling"] = True
        self.notify()

        def work():
            try:
                sid = m.get("executingSessionId") or self._motion_session_id()
                res = self.api.post("/api/motion/cancel", {
                    "sessionId": sid,
                    "motionPlanId": plan_id,
                }, timeout=20)
                cstate = res.get("cancelState") if isinstance(res, dict) else None
                msg = (res.get("message") if isinstance(res, dict) else None) or "已发送取消信号，等待执行器停止"

                def done(cs=cstate, text=msg):
                    # 防止迟到的取消响应覆盖已结束的执行终态或污染下一轮执行
                    if exec_gen != getattr(self, "_motion_exec_gen", 0) or not m.get("executing") or m.get("executingPlanId") != plan_id:
                        return
                    m["canceling"] = False
                    if cs:
                        m["cancelState"] = cs
                    self.notify()
                    tone = "fail" if cs == "stop_unconfirmed_check_on_site" else "warn"
                    self.toast("运动取消请求已受理", text, tone)

                self.ui(done)
            except APIError as e:
                err = e.message
                def fail_c(text=err):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0) or not m.get("executing") or m.get("executingPlanId") != plan_id:
                        return
                    m["canceling"] = False
                    self.notify()
                    self.toast("取消请求失败", text, "fail")
                self.ui(fail_c)
            except Exception as e:
                err = str(e)
                def fail_c2(text=err):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0) or not m.get("executing") or m.get("executingPlanId") != plan_id:
                        return
                    m["canceling"] = False
                    self.notify()
                    self.toast("取消请求失败", text, "fail")
                self.ui(fail_c2)

        self.bg(work)

    @Slot()
    def motion_submit_observation(self):
        m = self._motion()
        if m.get("mode") == "debug_remote":
            drec = m.get("debugRecord")
            if not isinstance(drec, dict):
                self.toast("请先完成一次模拟实机运行", "", "warn")
                return
            obs_state = m.get("debugObservation") if isinstance(m.get("debugObservation"), dict) else {}
            observation = {}
            for key in ("physicalMotionMatchesPreview", "directionCorrect", "visiblePoseOffset", "unusualNoiseOrSlip", "inabilityToHold"):
                if obs_state.get(key) is True or obs_state.get(key) is False:
                    observation[key] = bool(obs_state[key])
            observation["notes"] = str(obs_state.get("notes") or "")
            cancelled = bool(((drec.get("result") or {}).get("cancelled")))
            verdict, triage, reasons = _evaluate_debug_observation(observation, cancelled=cancelled)
            updated = copy.deepcopy(drec)
            updated["observation"] = observation
            updated["verdict"] = verdict
            updated["triage"] = triage
            ev = updated.setdefault("evaluation", {})
            ev["verdict"] = verdict
            ev["triage"] = triage
            ev["reasons"] = reasons
            m["debugRecord"] = updated
            m["observeError"] = None
            self.notify()
            verdict_cn = VERDICT_CN.get(verdict, "待确认")
            triage_cn = TRIAGE_CN.get(triage, "待归因")
            tone = "ok" if verdict == "pass" else "warn"
            self.toast("Debug 模拟评估已更新", f"判定：{verdict_cn} · 归因：{triage_cn}（不写入正式报告）", tone)
            return

        rec = m.get("record")
        if not isinstance(rec, dict) or not rec.get("executionId"):
            self.toast("请先完成运动测试或选择一条记录", "", "warn")
            return
        m["observing"] = True
        m["observeError"] = None
        self.notify()
        obs_state = m.get("observation") if isinstance(m.get("observation"), dict) else {}
        observation = {}
        for key in ("physicalMotionMatchesPreview", "directionCorrect", "visiblePoseOffset", "unusualNoiseOrSlip", "inabilityToHold"):
            if obs_state.get(key) is True or obs_state.get(key) is False:
                observation[key] = bool(obs_state[key])
        observation["notes"] = str(obs_state.get("notes") or "")
        execution_id = rec.get("executionId")

        def work():
            try:
                sid = self._motion_session_id()
                updated = self.api.post("/api/motion/observe", {
                    "sessionId": sid,
                    "executionId": execution_id,
                    "observation": observation,
                }, timeout=60)
                slim = slim_motion_record(updated)
                executions = []
                try:
                    ex = self.api.get("/api/motion/executions", {"sessionId": sid}, timeout=30)
                    executions = slim_motion_execution_list(ex.get("executions") or [])
                except Exception:
                    pass

                def apply():
                    m["observing"] = False
                    m["observeError"] = None
                    m["record"] = slim
                    m["executions"] = executions
                    self.notify()
                    ev = (slim or {}).get("evaluation") or {}
                    verdict_cn = VERDICT_CN.get(ev.get("verdict"), "待确认")
                    triage_cn = TRIAGE_CN.get(ev.get("triage"), "待归因")
                    tone = "ok" if ev.get("verdict") == "pass" else "warn"
                    self.toast("人工观察评估完成", f"判定：{verdict_cn} · 归因：{triage_cn}", tone)

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    m["observing"] = False
                    m["observeError"] = err
                    self.notify()
                    self.toast("观察提交失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["observing"] = False
                    m["observeError"] = err
                    self.notify()
                    self.toast("观察提交失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot(str)
    def motion_load_execution(self, execution_id):
        m = self._motion()
        items = list(m.get("executions") or []) + list(m.get("persistedExecutions") or [])
        rec = next((x for x in items if x.get("executionId") == execution_id), None)
        if not rec:
            return
        m["record"] = rec
        m["observation"] = {
            "physicalMotionMatchesPreview": None, "directionCorrect": None,
            "visiblePoseOffset": None, "unusualNoiseOrSlip": None,
            "inabilityToHold": None, "notes": "",
        }
        self.notify()

    @Slot(str)
    def motion_load_draft(self, draft_id):
        draft_id = str(draft_id or "").strip()
        if not draft_id:
            return
        m = self._motion()

        def work():
            try:
                sid = self._motion_session_id()
                res = self.api.get("/api/motion/fault-draft", {"sessionId": sid, "draftId": draft_id}, timeout=30)

                def apply():
                    m["faultDraft"] = res
                    m["selectedJoints"] = self._fault_known(res)
                    self._invalidate_prepared(m)
                    self.notify()
                    self.toast("已载入故障申报草稿", "请核对隔离关节并确认", "info")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)
                self.ui(lambda err=msg: self.toast("故障草稿已失效", err, "warn"))

        self.bg(work)

