import math
import time
from PySide6.QtCore import QCoreApplication, QTimer, Slot
from api import APIError
from .shared import new_id

_DEFAULT_STOP_PLAN = "按下硬件急停、断开机器人电源，或点击页面「立即取消运动」"

VERDICT_CN = {
    "pass": "通过",
    "fail": "异常",
    "abnormal": "异常",
    "warn": "注意",
    "inconclusive": "待现场观察确认",
    "cancelled": "已手动停止",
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
            rp = item.get("recommendedParams") if isinstance(item.get("recommendedParams"), dict) else {}
            clean_rp = {
                k: rp[k]
                for k in ("scale", "amplitudeDeg", "speedDegPerSec")
                if rp.get(k) is not None and str(rp.get(k)).strip() != ""
            }
            norm_alts.append({
                "testId": str(item.get("testId")),
                "title": str(item.get("title") or item.get("testId")),
                "reason": str(item.get("reason") or ""),
                "requiresSuspension": item.get("requiresSuspension") is True,
                "recommendedParams": clean_rp,
            })
        elif isinstance(item, str) and item.strip():
            norm_alts.append({
                "testId": item.strip(),
                "title": item.strip(),
                "reason": "",
                "requiresSuspension": False,
                "recommendedParams": {},
            })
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
    if c.startswith("CONTROL_NOT_RELEASED"):
        return "执行器已停止，但控制权尚未释放，请现场检查"
    if c.startswith("RELEASE_FAILED"):
        return "状态机释放未确认，请现场核对机器人状态"
    if c.startswith("RESET_START_OUT_OF_RANGE"):
        return "当前关节偏转超出安全复位机械限位，请现场人工辅助复位"
    if c.startswith("RESET_LEG_DISABLED_CONFLICT"):
        return "存在已隔离腿部关节且腿部偏离初始姿态，禁止自动分轴复位，请现场人工支撑后处置"
    if c.startswith("RESET_LEG_CHAIN_VIOLATION"):
        return "腿部姿态不符合闭链约束，已拦截自动复位，请现场人工确认后处置"
    if c.startswith("RESET_INCOMPLETE_OFFSET"):
        return "复位结束后关节仍偏离初始姿态超过 3°，请检查机械阻滞后重试"
    if c.startswith("CLEARANCE_VIOLATION"):
        return "运动路径未通过避碰净空校验，已阻止下发，请核对机器人姿态与周围净空"
    if c.startswith("RESET_DURATION_EXCEEDED"):
        return "复位行程耗时超出上限，请分步人工核对后再复位"
    if c.startswith("INVALID_RESET_SPEED"):
        return "复位速度参数超出允许范围（2–25°/s）"
    if c.startswith("REMOTE_STOP_REQUIRES_SITE_CHECK"):
        return "未能确认远端停止状态，请立即现场核对"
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
    raw_jm = ev.get("joints") if isinstance(ev.get("joints"), list) else rec.get("jointMetrics")
    if isinstance(raw_jm, list):
        ev_joints = raw_jm
    elif isinstance(raw_jm, dict):
        ev_joints = []
        for jk, jv in raw_jm.items():
            if not isinstance(jv, dict):
                continue
            item = dict(jv)
            if item.get("id") is None:
                try:
                    item["id"] = int(jk)
                except Exception:
                    item["id"] = jk
            ev_joints.append(item)
        ev_joints.sort(key=lambda x: int(x["id"]) if str(x.get("id", "")).isdigit() else 999)
    else:
        ev_joints = []
    ev_verdict = ev.get("verdict") or rec.get("verdict")
    ev_triage = ev.get("triage") or rec.get("triage")
    ev_reasons = ev.get("reasons") if isinstance(ev.get("reasons"), list) else (
        rec.get("reasons") if isinstance(rec.get("reasons"), list) else []
    )
    ev_imu = ev.get("imuSummary") if isinstance(ev.get("imuSummary"), dict) else (
        rec.get("imuSummary") if isinstance(rec.get("imuSummary"), dict) else None
    )
    res_errors = result.get("errors") if isinstance(result.get("errors"), list) else (
        rec.get("errors") if isinstance(rec.get("errors"), list) else []
    )
    res_stopped = result.get("stoppedSafely") if "stoppedSafely" in result else rec.get("stoppedSafely")
    res_cancelled = bool(result.get("cancelled") if "cancelled" in result else rec.get("cancelled"))
    res_cancel_state = result.get("cancelState") if "cancelState" in result else rec.get("cancelState")
    res_ctrl_rel = result.get("controlReleased") if "controlReleased" in result else rec.get("controlReleased")
    is_persisted_summary = bool(not isinstance(rec.get("result"), dict) and "controlReleased" not in rec)
    raw_post = result.get("postState") if isinstance(result.get("postState"), dict) else (
        rec.get("postState") if isinstance(rec.get("postState"), dict) else {}
    )
    return {
        "executionId": rec.get("executionId"),
        "kind": rec.get("kind") or "motion",
        "testId": rec.get("testId") or tc.get("testId"),
        "mode": rec.get("mode") or prepared.get("mode"),
        "startedAt": rec.get("startedAt"),
        "verdict": ev_verdict,
        "triage": ev_triage,
        "observation": rec.get("observation") if isinstance(rec.get("observation"), dict) else {},
        "evaluation": {
            "verdict": ev_verdict,
            "triage": ev_triage,
            "softwareStatus": ev.get("softwareStatus") or rec.get("softwareStatus"),
            "feedbackSource": ev.get("feedbackSource") or rec.get("feedbackSource"),
            "scope": ev.get("scope") or rec.get("scope"),
            "reasons": ev_reasons,
            "joints": [_slim_joint(j) for j in ev_joints][:24],
            "imuSummary": ev_imu,
        },
        "result": {
            "errors": res_errors,
            "stoppedSafely": res_stopped,
            "cancelled": res_cancelled,
            "cancelState": res_cancel_state,
            "controlReleased": res_ctrl_rel,
            "isPersistedSummary": is_persisted_summary,
            "postState": {
                k: raw_post.get(k)
                for k in ("status", "masterId", "maxInitOffsetDeg")
                if k in raw_post
            } if raw_post else {},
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

        executions = None
        persisted = None
        pending_drafts = None
        sess_ld = self.active_session() if hasattr(self, "active_session") else None
        local_sid_ld = sess_ld["id"] if isinstance(sess_ld, dict) and sess_ld.get("id") else None
        robot_key_ld = self._session_robot_key(sess_ld.get("robot") if isinstance(sess_ld, dict) else None)
        try:
            sid = self._ensure_server_session_ready(local_sid_ld) if local_sid_ld else None
            if sid:
                ex = self.api.get("/api/motion/executions", {"sessionId": sid}, timeout=30)
                if isinstance(ex, dict):
                    executions = slim_motion_execution_list(ex.get("executions") or [])
                    persisted = slim_motion_execution_list(ex.get("persistedExecutions") or [])
                    if isinstance(ex.get("pendingFaultDrafts"), list):
                        pending_drafts = ex.get("pendingFaultDrafts")
        except Exception:
            pass

        def apply():
            m["loading"] = False
            m["error"] = None
            m["registry"] = registry
            cur_s_ld = self.active_session() if hasattr(self, "active_session") else None
            cur_r_ld = cur_s_ld.get("robot") if isinstance(cur_s_ld, dict) else None
            if self.s.get("activeSessionID") == local_sid_ld and self._session_robot_key(cur_r_ld) == robot_key_ld:
                if executions is not None:
                    m["executions"] = executions
                if persisted is not None:
                    m["persistedExecutions"] = persisted
                m["executionsStale"] = False
                if pending_drafts is not None:
                    self._restore_pending_fault_drafts(m, pending_drafts)
            self._sync_motion_fleet_joints(m)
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
                    m["runConfirmed"] = False
                    m["approval"] = self._empty_motion()["approval"]
            need_case_load = bool(m.get("selectedCaseId") and (selection_changed or m.get("casePreview") is None or m.get("preview") is None))
            cgen = None
            if need_case_load:
                self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
                cgen = self._motion_case_gen
                m["caseLoading"] = True
                m["previewStale"] = False
            self.notify()
            if need_case_load:
                test_id = m["selectedCaseId"]
                self.bg(lambda tid=test_id, g=cgen: self._load_motion_case_sync(tid, case_gen=g))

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
                    m["previewStale"] = True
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
                raw_p = m.get("params") if isinstance(m.get("params"), dict) else {}
                if any(str(v or "").strip() for v in raw_p.values()):
                    self._refresh_param_preview_now()
                else:
                    self._maybe_auto_clamp_trial_params(m, refresh=True)
            self.notify()

        self.ui(apply)

    def _stop_param_timer(self):
        t = getattr(self, "_motion_param_timer", None)
        if t is not None:
            try:
                was_active = bool(t.isActive())
                t.stop()
                return was_active
            except Exception:
                return False
        return False

    def _maybe_auto_clamp_trial_params(self, m, refresh=False):
        """实机试运行模式下，旧轨迹默认幅度或速度超过 20 时自动收至允许范围。"""
        mode = m.get("mode") or "simulate"
        if mode != "remote":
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
        eff_mode = "remote" if m.get("mode") == "remote" else "simulate"
        params, err = self._validate_motion_params(m, eff_mode)
        if err:
            m["paramsLoading"] = False
            m["previewStale"] = True
            m["prepareError"] = err
            self.notify()
            return
        if not params:
            m["paramsLoading"] = False
            cache = getattr(self, "_default_motion_preview_by_case", None)
            cached = cache.get(tid) if isinstance(cache, dict) else None
            if cached is not None:
                m["caseLoading"] = False
                m["previewStale"] = False
                m["preview"] = cached
                self.notify()
                return
            if m.get("caseLoading") is True or m.get("preview") is None:
                m["caseLoading"] = True
                m["previewStale"] = False
                self.notify()
                self.bg(lambda t=tid, g=cgen: self._load_motion_case_sync(t, silent=True, case_gen=g))
                return
            m["previewStale"] = False
            self.notify()
            return
        m["paramsLoading"] = True
        m["previewStale"] = False
        m["prepareError"] = None
        self.notify()
        self.bg(lambda t=tid, g=cgen, p=dict(params): self._load_motion_case_sync(t, silent=True, case_gen=g, params=p))

    def _select_motion_case(self, test_id, rec_params=None):
        if not test_id:
            return
        m = self._motion()
        self._stop_param_timer()
        self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        cgen = self._motion_case_gen
        init_params = {}
        if isinstance(rec_params, dict):
            for pk in ("scale", "amplitudeDeg", "speedDegPerSec"):
                val = rec_params.get(pk)
                if val is not None and str(val).strip() != "":
                    init_params[pk] = ("%g" % float(val)) if isinstance(val, (int, float)) else str(val).strip()

        def start():
            m["selectedCaseId"] = test_id
            m["caseLoading"] = True
            m["paramsLoading"] = bool(init_params)
            m["paramAutoClamped"] = False
            m["previewStale"] = False
            m["casePreview"] = None
            m["preview"] = None
            m["prepared"] = None
            m["preparing"] = False
            m["prepareError"] = None
            m["prepareAlternatives"] = []
            m["params"] = dict(init_params)
            m["runConfirmed"] = False
            if not m.get("executing"):
                m["executeError"] = None
                m["cancelState"] = None
            m["record"] = None
            m["approval"] = _empty_approval()
            self.notify()

        self.ui(start)
        self.bg(lambda tid=test_id, g=cgen: self._load_motion_case_sync(tid, case_gen=g))

    @Slot(str)
    def motion_select_case(self, test_id):
        self._select_motion_case(test_id, rec_params=None)

    @Slot(str, 'QVariant')
    def motion_select_case_with_params(self, test_id, rec_params=None):
        """选中动作并套用推荐参数（如降级队列或 409 推荐参数），加载后自动刷新 3D 预演。"""
        rp = rec_params if isinstance(rec_params, dict) else None
        self._select_motion_case(str(test_id or ""), rec_params=rp)

    @Slot(str)
    @Slot(str, 'QVariant')
    def motion_switch_alternative(self, test_id, rec_params=None):
        """一键切换到 409 推荐的替代用例并清空旧确认、旧计划，有推荐参数时自动套用。"""
        if not test_id:
            return
        rp = rec_params if isinstance(rec_params, dict) else None
        self._select_motion_case(str(test_id), rec_params=rp)
        self.toast("已切换替代动作", str(test_id) + " · 请核对左侧 3D 预演后再运行", "info")

    def _invalidate_prepared(self, m):
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        m["preparing"] = False
        m["prepared"] = None
        m["prepareError"] = None
        m["prepareAlternatives"] = []
        m["runConfirmed"] = False
        m["resetConfirmed"] = False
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
    def _fleet_joints_for_active_robot(self):
        sess = self.active_session() if hasattr(self, "active_session") else None
        rob = sess.get("robot") if isinstance(sess, dict) else None
        if not isinstance(rob, dict):
            return []
        fleet = self.s.get("fleetRobots")
        if not isinstance(fleet, list):
            return []
        rid = str(rob.get("robotId") or rob.get("id") or "").strip()
        host = str(rob.get("host") or "").strip()
        matched = None
        if rid:
            matched = next((it for it in fleet if isinstance(it, dict) and str(it.get("id") or "").strip() == rid), None)
        if matched is None and host:
            matched = next((it for it in fleet if isinstance(it, dict) and str(it.get("host") or "").strip() == host), None)
        if not isinstance(matched, dict):
            return []
        raw = matched.get("disabledJointIds")
        if not isinstance(raw, list):
            return []
        return sorted(set(int(x) for x in raw if not isinstance(x, bool) and isinstance(x, int) and 1 <= x <= 22))

    def _clear_stale_motion_draft(self):
        self._motion_parse_gen = getattr(self, "_motion_parse_gen", 0) + 1
        self._motion_fault_op_gen = getattr(self, "_motion_fault_op_gen", 0) + 1
        self._motion_plan_gen = getattr(self, "_motion_plan_gen", 0) + 1
        m = self._motion()
        m["faultDraft"] = None
        m["confirmation"] = None
        m["faultParsing"] = False
        m["faultError"] = None
        m["confirming"] = False
        m["planning"] = False
        m["planError"] = None
        self._motion_pending_draft_ids = []
        self._motion_pending_drafts = {}

    def _restore_pending_fault_drafts(self, m, pending_drafts):
        """切回已有待澄清草稿的设备时，从服务端恢复本地草稿索引与界面提示，避免失联死锁。"""
        if not isinstance(pending_drafts, list):
            return
        valid = [d for d in pending_drafts if isinstance(d, dict) and d.get("draftId")]
        if not valid:
            return
        pend = list(getattr(self, "_motion_pending_draft_ids", None) or [])
        meta_map = dict(getattr(self, "_motion_pending_drafts", None) or {})
        latest_unclarified = None
        for d in valid:
            did = str(d.get("draftId") or "").strip()
            if not did:
                continue
            if did not in pend:
                pend.append(did)
            meta_map[did] = {
                "draftId": did,
                "needsClarification": bool(d.get("needsClarification")),
                "candidateIds": self._draft_candidate_ids(d),
                "candidateGroups": self._draft_candidate_groups(d),
            }
            if d.get("needsClarification") is True:
                latest_unclarified = d
        self._motion_pending_draft_ids = pend[-20:]
        self._motion_pending_drafts = {k: meta_map[k] for k in self._motion_pending_draft_ids if k in meta_map}
        if m.get("faultDraft") is None:
            m["faultDraft"] = latest_unclarified or valid[-1]

    def _collect_local_draft_ids(self, m=None):
        mod = m if isinstance(m, dict) else self._motion()
        ids = []
        for x in (getattr(self, "_motion_pending_draft_ids", None) or []):
            s = str(x or "").strip()
            if s and s not in ids:
                ids.append(s)
        cur_d = mod.get("faultDraft")
        if isinstance(cur_d, dict) and cur_d.get("draftId"):
            s = str(cur_d.get("draftId") or "").strip()
            if s and s not in ids:
                ids.append(s)
        return ids

    def _discard_motion_fault_drafts_async(self, local_sid, robot_key, draft_ids=None):
        """主动撤销当前设备在服务端的指定未澄清草稿（传 draftIds 快照防止误删后续新解析草稿）。"""
        if not local_sid:
            return
        ids_snap = [str(x or "").strip() for x in (draft_ids or []) if str(x or "").strip()]

        def work():
            try:
                cur_sess = self.active_session() if hasattr(self, "active_session") else None
                cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
                if self.s.get("activeSessionID") != local_sid or self._session_robot_key(cur_robot) != robot_key:
                    return
                sid = self._ensure_server_session_ready(local_sid)
                if not sid:
                    return
                cur_sess2 = self.active_session() if hasattr(self, "active_session") else None
                cur_robot2 = cur_sess2.get("robot") if isinstance(cur_sess2, dict) else None
                if self.s.get("activeSessionID") != local_sid or self._session_robot_key(cur_robot2) != robot_key:
                    return
                payload = {"sessionId": sid}
                if ids_snap:
                    payload["draftIds"] = ids_snap
                self.api.post("/api/motion/discard-fault-drafts", payload, timeout=15)
            except Exception:
                pass

        try:
            self.bg(work)
        except Exception:
            pass

    def _snapshot_motion_fleet_joints(self):
        """在未建立台账快照时记录当前主设备的台账隔离关节，供切回运动页比对变更。"""
        sess = self.active_session() if hasattr(self, "active_session") else None
        rob = sess.get("robot") if isinstance(sess, dict) else None
        robot_key = self._session_robot_key(rob)
        if not robot_key:
            self._motion_fleet_sync_key = ""
            self._motion_fleet_sync_joints = None
            return
        if getattr(self, "_motion_fleet_sync_key", "") != robot_key or getattr(self, "_motion_fleet_sync_joints", None) is None:
            self._motion_fleet_sync_key = robot_key
            self._motion_fleet_sync_joints = list(self._fleet_joints_for_active_robot())

    def _sync_motion_fleet_joints(self, m=None):
        """切回运动页或台账更新后同步当前主设备隔离关节，并按需使旧计划与预演失效。"""
        mod = m if isinstance(m, dict) else self._motion()
        if mod.get("executing") or mod.get("preparing") or mod.get("resetting") or mod.get("confirming"):
            return False
        sess = self.active_session() if hasattr(self, "active_session") else None
        rob = sess.get("robot") if isinstance(sess, dict) else None
        robot_key = self._session_robot_key(rob)
        if not robot_key:
            self._motion_fleet_sync_key = ""
            self._motion_fleet_sync_joints = None
            return False
        fleet_joints = self._fleet_joints_for_active_robot()
        prev_key = getattr(self, "_motion_fleet_sync_key", "")
        prev_joints = getattr(self, "_motion_fleet_sync_joints", None)
        cur_sel = sorted(set(
            int(x) for x in (mod.get("selectedJoints") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        ))
        if prev_key != robot_key or prev_joints is None:
            self._motion_fleet_sync_key = robot_key
            self._motion_fleet_sync_joints = list(fleet_joints)
            merged = sorted(set(cur_sel) | set(fleet_joints))
            if merged != cur_sel:
                mod["selectedJoints"] = merged
                mod["plan"] = None
                mod["confirmation"] = None
                self._invalidate_prepared(mod)
                return True
            return False
        if list(fleet_joints) == list(prev_joints):
            return False
        prev_set = set(prev_joints)
        next_set = set(fleet_joints)
        removed_from_fleet = prev_set - next_set
        next_sel = sorted((set(cur_sel) - removed_from_fleet) | next_set)
        self._motion_fleet_sync_key = robot_key
        self._motion_fleet_sync_joints = list(fleet_joints)
        mod["selectedJoints"] = next_sel
        mod["plan"] = None
        mod["confirmation"] = None
        self._invalidate_prepared(mod)
        return True

    def _on_motion_device_changed(self, same_robot=False):
        """切换会话、删会话、同会话切换机器人或断连时统一刷新运动页设备上下文。"""
        m = self._motion()
        self._invalidate_prepared(m)
        if not same_robot:
            self._clear_stale_motion_draft()
            m["faultText"] = ""
            m["selectedJoints"] = self._fleet_joints_for_active_robot()
            sess_chg = self.active_session() if hasattr(self, "active_session") else None
            rob_chg = sess_chg.get("robot") if isinstance(sess_chg, dict) else None
            rk_chg = self._session_robot_key(rob_chg)
            self._motion_fleet_sync_key = rk_chg
            self._motion_fleet_sync_joints = list(m["selectedJoints"]) if rk_chg else None
            m["saveToFleet"] = False
            m["plan"] = None
            m["needsReset"] = False
            m["resetPanelOpen"] = False
            m["resetConfirmed"] = False
            m["resetError"] = None
            m["resetResult"] = None
            m["lastPostOffsetDeg"] = None
            m["record"] = None
            m["observation"] = _empty_obs()
            m["executions"] = []
            m["persistedExecutions"] = []
            m["executionsStale"] = True
            m["executeError"] = None
            m["cancelState"] = None
            m["observeError"] = None

    def _motion_mark_cancelled(self, plan_id):
        if not plan_id:
            return
        bag = getattr(self, "_motion_cancelled_plans", None)
        if not isinstance(bag, list):
            bag = []
        if plan_id not in bag:
            bag.append(plan_id)
        self._motion_cancelled_plans = bag[-50:]

    def _motion_is_plan_cancelled(self, plan_id):
        if not plan_id:
            return False
        bag = getattr(self, "_motion_cancelled_plans", None)
        return isinstance(bag, list) and plan_id in bag

    def _refresh_motion_for_active_robot_sync(self):
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_key = self._session_robot_key(sess.get("robot") if isinstance(sess, dict) else None)
        if not local_sid:
            return
        try:
            sid = self._ensure_server_session_ready(local_sid)
            if not sid:
                return
            ex = self.api.get("/api/motion/executions", {"sessionId": sid}, timeout=15)
            if not isinstance(ex, dict):
                return
            executions = slim_motion_execution_list(ex.get("executions") or [])
            persisted = slim_motion_execution_list(ex.get("persistedExecutions") or [])
            pending_drafts = ex.get("pendingFaultDrafts") if isinstance(ex.get("pendingFaultDrafts"), list) else []

            def apply(ex_list=executions, pers_list=persisted, pd=pending_drafts):
                cur_sess = self.active_session() if hasattr(self, "active_session") else None
                cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
                if self.s.get("activeSessionID") != local_sid or self._session_robot_key(cur_robot) != robot_key:
                    return
                m = self._motion()
                m["executions"] = ex_list
                m["persistedExecutions"] = pers_list
                m["executionsStale"] = False
                self._restore_pending_fault_drafts(m, pd)
                self._sync_motion_fleet_joints(m)
                self.notify()

            self.ui(apply)
        except Exception:
            pass

    def _refresh_motion_executions_async(self, sid, local_sid, robot_key):
        """后台刷新历史记录与当前设备未澄清草稿，不阻塞执行解锁，失败时保留现有记录不清空。"""
        if not sid and not local_sid:
            return

        def work():
            try:
                eff_sid = sid or (self._ensure_server_session_ready(local_sid) if local_sid else None)
                if not eff_sid:
                    return
                ex = self.api.get("/api/motion/executions", {"sessionId": eff_sid}, timeout=15)
                if not isinstance(ex, dict):
                    return
                executions = slim_motion_execution_list(ex.get("executions") or [])
                persisted = slim_motion_execution_list(ex.get("persistedExecutions") or [])
                pending_drafts = ex.get("pendingFaultDrafts") if isinstance(ex.get("pendingFaultDrafts"), list) else []

                def apply(ex_list=executions, pers_list=persisted, pd=pending_drafts):
                    cur_sess = self.active_session() if hasattr(self, "active_session") else None
                    cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
                    if self.s.get("activeSessionID") != local_sid or self._session_robot_key(cur_robot) != robot_key:
                        return
                    m = self._motion()
                    m["executions"] = ex_list
                    m["persistedExecutions"] = pers_list
                    m["executionsStale"] = False
                    self._restore_pending_fault_drafts(m, pd)
                    self.notify()

                self.ui(apply)
            except Exception:
                pass

        try:
            self.bg(work)
        except Exception:
            pass

    def _draft_candidate_groups(self, draft):
        if not isinstance(draft, dict):
            return []
        groups = []
        for grp in (draft.get("ambiguous") or []) + (draft.get("disagreements") or []):
            if not isinstance(grp, dict):
                continue
            ids = []
            for c in (grp.get("candidates") or []):
                if not isinstance(c, dict) or c.get("id") is None:
                    continue
                try:
                    n = int(c["id"])
                except Exception:
                    continue
                if 1 <= n <= 22 and n not in ids:
                    ids.append(n)
            if ids:
                groups.append(ids)
        return groups

    def _draft_candidate_ids(self, draft):
        out = []
        for grp in self._draft_candidate_groups(draft):
            for n in grp:
                if n not in out:
                    out.append(n)
        return out

    def _draft_groups_satisfied(self, groups, joints_set):
        if not groups:
            return True
        return all(bool(joints_set & set(g)) for g in groups)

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

    @Slot()
    def motion_parse_faults(self):
        m = self._motion()
        text = str(m.get("faultText") or "").strip()
        if not text:
            self.toast("请先填写故障描述", "例如：左膝盖弯不了，右肩不能正常侧举", "warn")
            return
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        manual_joints = sorted(set(
            int(x) for x in (m.get("selectedJoints") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        ))
        self._motion_parse_gen = getattr(self, "_motion_parse_gen", 0) + 1
        parse_gen = self._motion_parse_gen
        m["faultParsing"] = True
        m["faultError"] = None
        self.notify()
        support_mode = m.get("supportMode") or "ground_then_suspended"
        llm_mode = m.get("faultLlmMode") or "auto"

        def _is_parse_current():
            if parse_gen != getattr(self, "_motion_parse_gen", 0):
                return False
            if self.s.get("activeSessionID") != local_sid:
                return False
            cur_sess = self.active_session() if hasattr(self, "active_session") else None
            cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
            return self._session_robot_key(cur_robot) == robot_key

        def work():
            try:
                if not _is_parse_current():
                    return
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not _is_parse_current():
                    return
                payload = {
                    "text": text,
                    "supportMode": support_mode,
                    "llmMode": llm_mode,
                    "disabledJointIds": manual_joints,
                }
                if sid:
                    payload["sessionId"] = sid
                res = self.api.post("/api/motion/parse-faults", payload, timeout=90)

                def apply():
                    if parse_gen == getattr(self, "_motion_parse_gen", 0):
                        m["faultParsing"] = False
                    if not _is_parse_current():
                        self.notify()
                        return
                    m["faultError"] = None
                    m["faultDraft"] = res
                    did = res.get("draftId") if isinstance(res, dict) else None
                    if did:
                        pend = list(getattr(self, "_motion_pending_draft_ids", None) or [])
                        if did not in pend:
                            pend.append(did)
                        self._motion_pending_draft_ids = pend[-20:]
                        meta_map = dict(getattr(self, "_motion_pending_drafts", None) or {})
                        meta_map[did] = {
                            "draftId": did,
                            "needsClarification": bool(res.get("needsClarification")),
                            "candidateIds": self._draft_candidate_ids(res),
                            "candidateGroups": self._draft_candidate_groups(res),
                        }
                        # 仅保留仍在队列内的元数据
                        self._motion_pending_drafts = {k: meta_map[k] for k in self._motion_pending_draft_ids if k in meta_map}
                    # 合并保留已手动选中的故障关节，禁止自然语言解析覆写丢失既有手动选择
                    cur_manual = set(
                        int(x) for x in (m.get("selectedJoints") or [])
                        if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
                    )
                    parsed_ids = set(self._fault_known(res))
                    m["selectedJoints"] = sorted(cur_manual | parsed_ids)
                    self._motion_joint_edit_gen = getattr(self, "_motion_joint_edit_gen", 0) + 1
                    m["plan"] = None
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
                    if parse_gen == getattr(self, "_motion_parse_gen", 0):
                        m["faultParsing"] = False
                    if not _is_parse_current():
                        self.notify()
                        return
                    m["faultError"] = err
                    self.notify()
                    self.toast("识别失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    if parse_gen == getattr(self, "_motion_parse_gen", 0):
                        m["faultParsing"] = False
                    if not _is_parse_current():
                        self.notify()
                        return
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
        self._motion_joint_edit_gen = getattr(self, "_motion_joint_edit_gen", 0) + 1
        m["plan"] = None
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
            self._motion_joint_edit_gen = getattr(self, "_motion_joint_edit_gen", 0) + 1
            m["plan"] = None
            self._invalidate_prepared(m)
            self.notify()

    @Slot(str, 'QVariant')
    def set_motion_ui(self, key, value):
        m = self._motion()
        if key == "mode":
            nv = str(value or "simulate")
            if nv not in ("simulate", "remote"):
                return
            if m.get("executing") or m.get("preparing") or m.get("resetting"):
                return
            old_mode = str(m.get("mode") or "simulate")
            if nv == old_mode:
                return
            m["mode"] = nv
            m["previewStale"] = False
            m["prepareError"] = None
            self._invalidate_prepared(m)
            if nv == "simulate":
                m["resetPanelOpen"] = False
                m["resetConfirmed"] = False
                if m.get("paramAutoClamped"):
                    m["params"] = {}
                    m["paramAutoClamped"] = False
                if m.get("caseLoading") is not True:
                    self._refresh_param_preview_now()
            else:
                if m.get("caseLoading") is not True:
                    if not self._maybe_auto_clamp_trial_params(m, refresh=True):
                        self._refresh_param_preview_now()
        elif key in ("faultText", "faultLlmMode", "supportMode"):
            nv = str(value or "")
            m[key] = nv
            if key == "faultText" and not nv.strip():
                draft_ids_snap = self._collect_local_draft_ids(m)
                had_draft = bool(m.get("faultDraft") is not None or draft_ids_snap)
                m["faultDraft"] = None
                m["faultError"] = None
                self._motion_pending_draft_ids = []
                self._motion_pending_drafts = {}
                if had_draft:
                    sess_ft = self.active_session() if hasattr(self, "active_session") else None
                    local_sid_ft = sess_ft["id"] if isinstance(sess_ft, dict) and sess_ft.get("id") else None
                    robot_key_ft = self._session_robot_key(sess_ft.get("robot") if isinstance(sess_ft, dict) else None)
                    self._discard_motion_fault_drafts_async(local_sid_ft, robot_key_ft, draft_ids=draft_ids_snap)
        elif key == "runConfirmed":
            m["runConfirmed"] = bool(value)
        elif key == "resetConfirmed":
            m["resetConfirmed"] = bool(value)
        elif key == "resetPanelOpen":
            open_flag = bool(value)
            m["resetPanelOpen"] = open_flag
            if not open_flag:
                m["resetConfirmed"] = False
        elif key in ("includeHead", "includeArms", "includeLegs", "saveToFleet"):
            m[key] = bool(value)
            if key in ("includeHead", "includeArms", "includeLegs"):
                m["plan"] = None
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
            if name == "notes":
                m.setdefault("observation", {})["notes"] = str(value or "")
            else:
                if value is None or value == "" or value == "null":
                    m.setdefault("observation", {})[name] = None
                elif isinstance(value, str):
                    m.setdefault("observation", {})[name] = value.strip().lower() == "true"
                else:
                    m.setdefault("observation", {})[name] = bool(value)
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
        rid = str(robot.get("robotId") or robot.get("id") or "").strip()
        return f"{rid}|{str(robot.get('host') or '').strip()}|{str(robot.get('port') or '').strip()}"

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
        rid = str(robot_snap.get("robotId") or robot_snap.get("id") or "").strip()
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
        if m.get("confirming") or m.get("faultParsing"):
            return
        joints = sorted(set(
            int(x) for x in (m.get("selectedJoints") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        ))
        support_mode = m.get("supportMode") or "ground_then_suspended"
        inc_head = m.get("includeHead", True) is not False
        inc_arms = m.get("includeArms", True) is not False
        inc_legs = m.get("includeLegs", True) is not False

        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        draft = m.get("faultDraft") if isinstance(m.get("faultDraft"), dict) else {}
        draft_id = draft.get("draftId")
        joints_set = set(joints)
        # 逐组校验歧义草稿：存在多组歧义时每一组都必须至少点选一个候选关节
        if draft.get("needsClarification") is True:
            cand_groups = self._draft_candidate_groups(draft)
            if cand_groups and not self._draft_groups_satisfied(cand_groups, joints_set):
                self.toast("请先确认全部歧义关节", "每处模糊描述都请点选具体左右侧候选关节，或清空故障描述后再继续", "warn")
                return
        pending_draft_ids = list(getattr(self, "_motion_pending_draft_ids", None) or [])
        pending_meta = dict(getattr(self, "_motion_pending_drafts", None) or {})
        if draft_id and draft_id not in pending_draft_ids:
            pending_draft_ids.append(draft_id)
            pending_meta[draft_id] = {
                "draftId": draft_id,
                "needsClarification": bool(draft.get("needsClarification")),
                "candidateIds": self._draft_candidate_ids(draft),
                "candidateGroups": self._draft_candidate_groups(draft),
            }
        # 仅将用户已逐组核对完成或无歧义的本地草稿列入本次待解决清单；
        # 若草稿无候选组（如“电机咔咔响”仅 unmatched），允许在用户显式点击确认后一并消解。
        resolved_local_ids = []
        for did in pending_draft_ids:
            meta = pending_meta.get(did) if isinstance(pending_meta.get(did), dict) else {}
            if meta.get("needsClarification") is True:
                groups = meta.get("candidateGroups")
                if not isinstance(groups, list):
                    cands = meta.get("candidateIds") or []
                    groups = [cands] if cands else []
                if groups and not self._draft_groups_satisfied(groups, joints_set):
                    continue
            resolved_local_ids.append(did)
        save_to_fleet = m.get("saveToFleet") is True
        # 计算本次取消勾选的临时隔离关节并传 clearJointIds，防止服务端把旧临时隔离再次并入
        prev_conf = m.get("confirmation") if isinstance(m.get("confirmation"), dict) else {}
        prev_eff = set(
            int(x) for x in (prev_conf.get("effectiveDisabledJointIds") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        )
        fleet_fixed_local = set(self._fleet_joints_for_active_robot())
        removable_prev = (prev_eff | fleet_fixed_local) if save_to_fleet else (prev_eff - fleet_fixed_local)
        clear_joint_ids = sorted(removable_prev - joints_set)

        self._motion_fault_op_gen = getattr(self, "_motion_fault_op_gen", 0) + 1
        op_gen = self._motion_fault_op_gen
        joint_edit_gen = getattr(self, "_motion_joint_edit_gen", 0)
        m["confirming"] = True
        m["planError"] = None
        self.notify()

        def finish_unlock():
            if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                m["confirming"] = False
                self.notify()

        def _post_confirm_resilient(sid_val):
            # 仅当本次显式提交已核对的本地草稿 ID 时才声明 clarificationResolved=True，防止服务端静默消解未核对的唯一孤立草稿
            has_explicit_drafts = len(resolved_local_ids) > 0
            base_payload = {
                "sessionId": sid_val,
                "confirmedJointIds": joints,
                "clarificationResolved": has_explicit_drafts,
                "saveToFleet": save_to_fleet,
            }
            if clear_joint_ids:
                base_payload["clearJointIds"] = list(clear_joint_ids)
            payload = dict(base_payload)
            if len(resolved_local_ids) > 1:
                payload["resolvedDraftIds"] = list(resolved_local_ids)
            elif len(resolved_local_ids) == 1:
                payload["draftId"] = resolved_local_ids[0]
            try:
                return self.api.post("/api/motion/confirm-faults", payload, timeout=60), list(resolved_local_ids)
            except APIError as e:
                code = str(getattr(e, "code", "") or "")
                # 409 ROBOT_CHANGED 必须立即终止，禁止去掉 draftId 重试以免将旧设备故障写入新设备或台账
                if code == "ROBOT_CHANGED":
                    raise
                # 仅 404 DRAFT_NOT_FOUND 在复核当前会话与设备身份后重试一次（去掉失效 draftId，且不伪造 clarificationResolved）
                if code == "DRAFT_NOT_FOUND" and ("draftId" in payload or "resolvedDraftIds" in payload):
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        return None, []
                    retry_p = dict(base_payload)
                    retry_p["clarificationResolved"] = False
                    return self.api.post("/api/motion/confirm-faults", retry_p, timeout=60), list(resolved_local_ids)
                # 若服务端提示仍有待澄清草稿，仅当全部 pendingDraftIds 均属于本次用户已核对的本地草稿时才附带 resolvedDraftIds 重试
                p_ids = (e.data or {}).get("pendingDraftIds") if isinstance(getattr(e, "data", None), dict) else None
                if code == "CLARIFICATION_REQUIRED" and isinstance(p_ids, list) and p_ids:
                    srv_ids = [str(x) for x in p_ids if str(x or "").strip()]
                    if srv_ids and all(x in resolved_local_ids for x in srv_ids):
                        if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                            return None, []
                        retry_p = dict(base_payload)
                        retry_p["clarificationResolved"] = True
                        retry_p["resolvedDraftIds"] = srv_ids
                        return self.api.post("/api/motion/confirm-faults", retry_p, timeout=60), srv_ids
                raise

        def work():
            try:
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                confirmed, cleared_draft_ids = _post_confirm_resilient(sid)
                if confirmed is None or not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return
                refreshed_fleet = None
                refreshed_summary = None
                if save_to_fleet or (isinstance(confirmed, dict) and confirmed.get("savedToFleet")):
                    try:
                        fl = self.api.get("/api/fleet", timeout=10)
                        if isinstance(fl, dict) and isinstance(fl.get("robots"), list) and all(isinstance(it, dict) for it in fl.get("robots")):
                            refreshed_fleet = fl.get("robots")
                            if isinstance(fl.get("summary"), dict):
                                refreshed_summary = fl.get("summary")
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

                def apply(rf=refreshed_fleet, rsm=refreshed_summary, done_ids=cleared_draft_ids):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    if rf is not None:
                        self.s["fleetRobots"] = rf
                        self._motion_fleet_sync_key = robot_key
                        self._motion_fleet_sync_joints = list(self._fleet_joints_for_active_robot()) if robot_key else None
                    if isinstance(rsm, dict):
                        self.s["fleetSummary"] = rsm
                    m["confirmation"] = confirmed
                    done_set = set(done_ids or [])
                    rem_ids = [d for d in (getattr(self, "_motion_pending_draft_ids", None) or []) if d not in done_set]
                    self._motion_pending_draft_ids = rem_ids
                    meta_old = getattr(self, "_motion_pending_drafts", None) or {}
                    self._motion_pending_drafts = {k: meta_old[k] for k in rem_ids if k in meta_old}
                    cur_did = (m.get("faultDraft") or {}).get("draftId") if isinstance(m.get("faultDraft"), dict) else None
                    if not cur_did or cur_did in done_set:
                        m["faultDraft"] = None
                    # 若确认请求在途期间用户又修改了关节芯片，保留最新手动选择不覆盖
                    if joint_edit_gen == getattr(self, "_motion_joint_edit_gen", 0):
                        m["selectedJoints"] = sorted(set(int(x) for x in (confirmed.get("effectiveDisabledJointIds") or [])))
                        m["plan"] = plan
                        m["planError"] = plan_error
                        if plan is not None:
                            m["planJumpSeq"] = int(m.get("planJumpSeq") or 0) + 1
                    self._invalidate_prepared(m)
                    self.notify()
                    names = "、".join(f"J{i}" for i in m["selectedJoints"]) or "无"
                    self.toast("故障关节确认完成", f"临时隔离：{names}{'（已写入台账）' if confirmed.get('savedToFleet') else ''}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message
                err_code = str(getattr(e, "code", "") or "")

                def fail(err=msg, code=err_code):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    if code in ("DRAFT_NOT_FOUND", "ROBOT_CHANGED"):
                        m["faultDraft"] = None
                        self._motion_pending_draft_ids = []
                        self._motion_pending_drafts = {}
                    m["planError"] = err
                    self.notify()
                    if code == "ROBOT_CHANGED":
                        self.toast("机器人连接已变更", "旧故障草稿已作废，请核对当前设备关节后重新确认", "warn")
                    else:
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
        draft_ids_snap = self._collect_local_draft_ids(m)
        had_pending_draft = bool(m.get("faultDraft") is not None or draft_ids_snap)
        if not connected_robot and not all_current:
            m["confirmation"] = None
            m["selectedJoints"] = []
            m["faultText"] = ""
            m["faultDraft"] = None
            m["faultError"] = None
            self._motion_pending_draft_ids = []
            self._motion_pending_drafts = {}
            m["plan"] = None
            self._invalidate_prepared(m)
            self.notify()
            if had_pending_draft and local_sid:
                self._discard_motion_fault_drafts_async(local_sid, robot_key, draft_ids=draft_ids_snap)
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
                refreshed_summary = None
                fleet_fixed = set()
                if connected_robot:
                    try:
                        fl = self.api.get("/api/fleet", timeout=10)
                        if not isinstance(fl, dict) or not isinstance(fl.get("robots"), list):
                            raise APIError("设备台账响应格式异常")
                        refreshed_robots = fl.get("robots")
                        if isinstance(fl.get("summary"), dict):
                            refreshed_summary = fl.get("summary")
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

                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                    self.ui(finish_unlock)
                    return

                clearing = sorted(set(all_current) - fleet_fixed)
                if not clearing:
                    if sid and had_pending_draft:
                        disc_body = {"sessionId": sid}
                        if draft_ids_snap:
                            disc_body["draftIds"] = draft_ids_snap
                        try:
                            self.api.post("/api/motion/discard-fault-drafts", disc_body, timeout=15)
                        except Exception:
                            pass

                    def apply_keep(fixed=sorted(fleet_fixed), robots=refreshed_robots, summary=refreshed_summary):
                        if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                            m["confirming"] = False
                        if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                            self.notify()
                            return
                        if robots is not None:
                            self.s["fleetRobots"] = robots
                            self._motion_fleet_sync_key = robot_key
                            self._motion_fleet_sync_joints = list(fixed) if robot_key else None
                        if isinstance(summary, dict):
                            self.s["fleetSummary"] = summary
                        m["confirmation"] = None
                        m["selectedJoints"] = fixed
                        m["faultText"] = ""
                        m["faultDraft"] = None
                        m["faultError"] = None
                        self._motion_pending_draft_ids = []
                        self._motion_pending_drafts = {}
                        m["plan"] = None
                        self._invalidate_prepared(m)
                        self.notify()
                        if fixed:
                            self.toast("已保留台账固有故障关节", "未解除：" + ", ".join(f"J{j}" for j in fixed), "info")
                        else:
                            self.toast("已清除本次隔离与故障草稿", "", "info")
                    self.ui(apply_keep)
                    return

                confirm_clear_body = {
                    "sessionId": sid,
                    "confirmedJointIds": sorted(fleet_fixed),
                    "clearJointIds": clearing,
                    "clarificationResolved": False,
                    "discardPendingDrafts": True,
                    "saveToFleet": False,
                }
                if draft_ids_snap:
                    confirm_clear_body["discardDraftIds"] = draft_ids_snap
                res = self.api.post("/api/motion/confirm-faults", confirm_clear_body, timeout=60)
                eff = sorted(set(
                    int(x) for x in ((res.get("effectiveDisabledJointIds") if isinstance(res, dict) else None) or [])
                    if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
                ))

                def apply(resp=res, kept=eff, robots=refreshed_robots, summary=refreshed_summary):
                    if op_gen == getattr(self, "_motion_fault_op_gen", 0):
                        m["confirming"] = False
                    if not self._is_fault_op_current(local_sid, robot_key, op_gen):
                        self.notify()
                        return
                    if robots is not None:
                        self.s["fleetRobots"] = robots
                        self._motion_fleet_sync_key = robot_key
                        self._motion_fleet_sync_joints = list(self._fleet_joints_for_active_robot()) if robot_key else None
                    if isinstance(summary, dict):
                        self.s["fleetSummary"] = summary
                    m["confirmation"] = resp
                    m["selectedJoints"] = kept
                    m["faultText"] = ""
                    m["faultDraft"] = None
                    m["faultError"] = None
                    self._motion_pending_draft_ids = []
                    self._motion_pending_drafts = {}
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
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        self._motion_plan_gen = getattr(self, "_motion_plan_gen", 0) + 1
        plan_gen = self._motion_plan_gen
        joints_snap = sorted(set(int(x) for x in (m.get("selectedJoints") or [])))
        support_mode = m.get("supportMode") or "ground_then_suspended"
        inc_head = m.get("includeHead", True) is not False
        inc_arms = m.get("includeArms", True) is not False
        inc_legs = m.get("includeLegs", True) is not False
        m["planning"] = True
        m["planError"] = None
        self.notify()

        def _is_plan_current():
            if plan_gen != getattr(self, "_motion_plan_gen", 0):
                return False
            if self.s.get("activeSessionID") != local_sid:
                return False
            cur_sess = self.active_session() if hasattr(self, "active_session") else None
            cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
            return self._session_robot_key(cur_robot) == robot_key

        def work():
            try:
                if not _is_plan_current():
                    return
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not _is_plan_current():
                    return
                payload = {
                    "sessionId": sid,
                    "disabledJointIds": joints_snap,
                    "supportMode": support_mode,
                    "includeHead": inc_head,
                    "includeArms": inc_arms,
                    "includeLegs": inc_legs,
                }
                plan = self.api.post("/api/motion/plan-suite", payload, timeout=60)

                def apply():
                    if plan_gen == getattr(self, "_motion_plan_gen", 0):
                        m["planning"] = False
                    if not _is_plan_current():
                        self.notify()
                        return
                    m["plan"] = plan
                    m["planError"] = None
                    m["planJumpSeq"] = int(m.get("planJumpSeq") or 0) + 1
                    self.notify()
                    self.toast("推荐动作队列已更新", f"共 {len(plan.get('steps') or [])} 步，隔离 {len(plan.get('disabledJointIds') or [])} 关节", "ok")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)

                def fail(err=msg):
                    if plan_gen == getattr(self, "_motion_plan_gen", 0):
                        m["planning"] = False
                    if not _is_plan_current():
                        self.notify()
                        return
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
        m["previewStale"] = False
        if m.get("mode") == "remote" and self._maybe_auto_clamp_trial_params(m, refresh=True):
            self.notify()
            return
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

    def _apply_exec_result(self, m, slim, executions, same_target=True):
        m["executing"] = False
        m["canceling"] = False
        m["executionKind"] = ""
        m["executingPlanId"] = None
        m["executingSessionId"] = None
        m["executingTestId"] = None
        m["prepared"] = None
        m["runConfirmed"] = False
        res_block = (slim or {}).get("result") or {}
        ev = (slim or {}).get("evaluation") or {}
        cs = res_block.get("cancelState") or ""
        ctrl_rel = res_block.get("controlReleased")
        is_remote_rec = (slim or {}).get("mode") == "remote"
        errs = [str(x) for x in (res_block.get("errors") or []) if str(x or "").strip()]
        post_st = res_block.get("postState") if isinstance(res_block.get("postState"), dict) else {}
        post_offset = post_st.get("maxInitOffsetDeg")
        if same_target:
            m["executeError"] = None
            m["record"] = slim
            if executions is not None:
                m["executions"] = executions
            m["cancelState"] = res_block.get("cancelState")
            m["observation"] = _empty_obs()
            if is_remote_rec:
                m["resetResult"] = None
                m["lastPostOffsetDeg"] = post_offset
                need_reset = bool(
                    res_block.get("cancelled")
                    or errs
                    or ctrl_rel is not True
                    or (isinstance(post_offset, (int, float)) and float(post_offset) > 1.0)
                )
                if need_reset:
                    m["needsReset"] = True
                    m["resetPanelOpen"] = True
                    m["resetConfirmed"] = False
                    m["resetError"] = None
                else:
                    m["needsReset"] = False
        self.notify()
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

    @Slot()
    def motion_run(self):
        """统一的一键运行入口：仿真零确认直跑；实机单勾确认后自动 prepare+execute。"""
        m = self._motion()
        if bool((self.s.get("activeInspectionMotion") or {}).get("executing")):
            self.toast("综合体检运动进行中", "请先等待体检运动结束或点击顶部取消按钮", "warn")
            return
        if m.get("executing") or m.get("preparing") or m.get("resetting"):
            self.toast("已有运动任务进行中", "请等待当前任务结束或点击停止运动", "warn")
            return
        if m.get("faultParsing") or m.get("confirming") or m.get("planning"):
            self.toast("正在更新故障隔离状态", "请等待关节识别或隔离确认完成后再运行", "warn")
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
        mode = "remote" if m.get("mode") == "remote" else "simulate"
        if mode == "remote" and self.s.get("connectBusy"):
            self.toast("正在连接或切换机器人", "请等待连接完成后再运行", "warn")
            return
        params, param_error = self._validate_motion_params(m, mode)
        if param_error:
            m["prepareError"] = param_error
            m["prepareAlternatives"] = []
            self.notify()
            self.toast("参数需要调整", param_error, "warn")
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
            cur_prev = m.get("preview")
            cp_now = m.get("casePreview") if isinstance(m.get("casePreview"), dict) else {}
            cp_tid = (cp_now.get("testCase") or {}).get("testId") if isinstance(cp_now.get("testCase"), dict) else None
            has_valid_preview = (
                (isinstance(cur_prev, dict) and cur_prev.get("caseId") == test_id)
                or (cp_tid == test_id)
            )
            if not has_valid_preview:
                self.toast("正在更新 3D 预演", "请等当前动作预演加载完成后再运行", "warn")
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
        m["resetConfirmed"] = False
        if mode == "remote":
            m["resetResult"] = None
            m["resetError"] = None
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
                if mode == "remote" and isinstance(robot_snap, dict):
                    if robot_snap.get("host"):
                        prep_payload["expectedHost"] = str(robot_snap.get("host")).strip()
                    exp_rid = str(robot_snap.get("robotId") or robot_snap.get("id") or "").strip()
                    if exp_rid:
                        prep_payload["expectedRobotId"] = exp_rid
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
                    if m.get("executing") or m.get("resetting"):
                        m["preparing"] = False
                        self.notify()
                        return
                    if bool((self.s.get("activeInspectionMotion") or {}).get("executing")):
                        m["preparing"] = False
                        m["runConfirmed"] = False
                        self.notify()
                        self.toast("综合体检运动进行中", "已取消本次运行，请等体检运动结束后再试", "warn")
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
                    if slim_prep.get("mode") == "remote" and isinstance(robot_snap, dict):
                        if robot_snap.get("host"):
                            exec_payload["expectedHost"] = str(robot_snap.get("host")).strip()
                        exp_rid_e = str(robot_snap.get("robotId") or robot_snap.get("id") or "").strip()
                        if exp_rid_e:
                            exec_payload["expectedRobotId"] = exp_rid_e

                    def work_execute():
                        try:
                            if self._motion_is_plan_cancelled(exec_plan_id):
                                def aborted_early():
                                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                                        return
                                    m["executing"] = False
                                    m["canceling"] = False
                                    m["executionKind"] = ""
                                    m["executingPlanId"] = None
                                    m["executingSessionId"] = None
                                    m["executingTestId"] = None
                                    m["cancelState"] = "control_released"
                                    self.notify()
                                    self.toast("运动已安全中止", "已在指令发出前取消", "warn")
                                self.ui(aborted_early)
                                return
                            record = self.api.post("/api/motion/execute", exec_payload, timeout=240)
                            slim_rec = slim_motion_record(record)

                            def done():
                                if exec_gen != getattr(self, "_motion_exec_gen", 0):
                                    return
                                cur_s = self.active_session() if hasattr(self, "active_session") else None
                                cur_r = cur_s.get("robot") if isinstance(cur_s, dict) else None
                                same_t = self.s.get("activeSessionID") == local_sid and self._session_robot_key(cur_r) == robot_key
                                self._apply_exec_result(m, slim_rec, None, same_target=same_t)
                                if same_t:
                                    self._refresh_motion_executions_async(sid, local_sid, robot_key)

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
                                cur_s = self.active_session() if hasattr(self, "active_session") else None
                                cur_r = cur_s.get("robot") if isinstance(cur_s, dict) else None
                                same_t = self.s.get("activeSessionID") == local_sid and self._session_robot_key(cur_r) == robot_key
                                m["executing"] = False
                                m["canceling"] = False
                                m["executionKind"] = ""
                                m["executingPlanId"] = None
                                m["executingSessionId"] = None
                                m["executingTestId"] = None
                                m["runConfirmed"] = False
                                if same_t:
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
                                cur_s = self.active_session() if hasattr(self, "active_session") else None
                                cur_r = cur_s.get("robot") if isinstance(cur_s, dict) else None
                                same_t = self.s.get("activeSessionID") == local_sid and self._session_robot_key(cur_r) == robot_key
                                m["executing"] = False
                                m["canceling"] = False
                                m["executionKind"] = ""
                                m["executingPlanId"] = None
                                m["executingSessionId"] = None
                                m["executingTestId"] = None
                                m["runConfirmed"] = False
                                if same_t:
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
        if m.get("executing") or m.get("preparing") or m.get("resetting"):
            self.toast("已有运动任务进行中", "请先等待完成或点击停止运动后再生成新计划", "warn")
            return
        test_id = m.get("selectedCaseId")
        if not test_id:
            self.toast("请先选择动作", "", "warn")
            return
        mode = "remote" if m.get("mode") == "remote" else "simulate"
        if mode == "remote" and self.s.get("connectBusy"):
            self.toast("正在连接或切换机器人", "请等待连接完成后再生成计划", "warn")
            return
        params, param_error = self._validate_motion_params(m, mode)
        if param_error:
            m["preparing"] = False
            m["prepareError"] = param_error
            m["prepareAlternatives"] = []
            self.notify()
            self.toast("参数填写有误", param_error, "warn")
            return
        sess_p = self.active_session() if hasattr(self, "active_session") else None
        local_sid_p = sess_p["id"] if isinstance(sess_p, dict) and sess_p.get("id") else None
        robot_snap_p = dict(sess_p.get("robot")) if isinstance(sess_p, dict) and isinstance(sess_p.get("robot"), dict) else None
        robot_key_p = self._session_robot_key(robot_snap_p)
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
                sid = self._ensure_server_session_ready(local_sid_p) if local_sid_p else None
                payload = {
                    "sessionId": sid,
                    "testId": test_id,
                    "mode": mode,
                    "disabledJointIds": joints,
                }
                if mode == "remote" and isinstance(robot_snap_p, dict):
                    if robot_snap_p.get("host"):
                        payload["expectedHost"] = str(robot_snap_p.get("host")).strip()
                    exp_rid_p = str(robot_snap_p.get("robotId") or robot_snap_p.get("id") or "").strip()
                    if exp_rid_p:
                        payload["expectedRobotId"] = exp_rid_p
                if params:
                    payload["params"] = params
                result = self.api.post("/api/motion/prepare", payload, timeout=60)
                preview = self._build_motion_preview(result, prepared=True)
                slim = self._slim_prepared(result)

                def apply():
                    if pgen != getattr(self, "_motion_prep_gen", 0):
                        return
                    cur_sp = self.active_session() if hasattr(self, "active_session") else None
                    cur_rp = cur_sp.get("robot") if isinstance(cur_sp, dict) else None
                    if self.s.get("activeSessionID") != local_sid_p or self._session_robot_key(cur_rp) != robot_key_p:
                        m["preparing"] = False
                        self.notify()
                        return
                    if m.get("executing") or m.get("resetting"):
                        m["preparing"] = False
                        self.notify()
                        return
                    if bool((self.s.get("activeInspectionMotion") or {}).get("executing")):
                        m["preparing"] = False
                        m["runConfirmed"] = False
                        self.notify()
                        self.toast("综合体检运动进行中", "已取消本次运行，请等体检运动结束后再试", "warn")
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
        prepared = m.get("prepared")
        if not isinstance(prepared, dict):
            self.toast("请先生成预演计划", "", "warn")
            return
        if m.get("executing") or m.get("resetting"):
            self.toast("已有运动任务进行中", "请等待当前任务结束或点击停止运动", "warn")
            return
        if m.get("preparing"):
            self.toast("正在生成新预演计划", "请等待新预演完成后再执行", "warn")
            return
        tc = prepared.get("testCase") if isinstance(prepared.get("testCase"), dict) else {}
        prep_mode = prepared.get("mode") or "simulate"
        if prep_mode == "remote" and self.s.get("connectBusy"):
            self.toast("正在连接或切换机器人", "请等待连接完成后再运行", "warn")
            return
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
        m["resetConfirmed"] = False
        if prep_mode == "remote":
            m["resetResult"] = None
            m["resetError"] = None
        self.notify()
        appr = _build_execute_approval(prepared, confirmed=True)
        raw_snap = prepared.get("disabledJointIds")
        joints = sorted(set(int(x) for x in (raw_snap if isinstance(raw_snap, list) else (m.get("selectedJoints") or []))))

        sess_ex = self.active_session() if hasattr(self, "active_session") else None
        local_sid_ex = sess_ex["id"] if isinstance(sess_ex, dict) and sess_ex.get("id") else None
        robot_snap_ex = dict(sess_ex.get("robot")) if isinstance(sess_ex, dict) and isinstance(sess_ex.get("robot"), dict) else None
        robot_key_ex = self._session_robot_key(robot_snap_ex)

        def work():
            try:
                sid = self._ensure_server_session_ready(local_sid_ex) if local_sid_ex else None
                def set_sid(s=sid):
                    if exec_gen == getattr(self, "_motion_exec_gen", 0) and m.get("executing"):
                        m["executingSessionId"] = s
                self.ui(set_sid)
                if self._motion_is_plan_cancelled(exec_plan_id):
                    def aborted_early_ex():
                        if exec_gen != getattr(self, "_motion_exec_gen", 0):
                            return
                        m["executing"] = False
                        m["canceling"] = False
                        m["executionKind"] = ""
                        m["executingPlanId"] = None
                        m["executingSessionId"] = None
                        m["executingTestId"] = None
                        m["cancelState"] = "control_released"
                        self.notify()
                        self.toast("运动已安全中止", "已在指令发出前取消", "warn")
                    self.ui(aborted_early_ex)
                    return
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
                if prep_mode == "remote" and isinstance(robot_snap_ex, dict):
                    if robot_snap_ex.get("host"):
                        payload["expectedHost"] = str(robot_snap_ex.get("host")).strip()
                    exp_rid_ex = str(robot_snap_ex.get("robotId") or robot_snap_ex.get("id") or "").strip()
                    if exp_rid_ex:
                        payload["expectedRobotId"] = exp_rid_ex
                record = self.api.post("/api/motion/execute", payload, timeout=240)
                slim = slim_motion_record(record)

                def apply():
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    cur_s = self.active_session() if hasattr(self, "active_session") else None
                    cur_r = cur_s.get("robot") if isinstance(cur_s, dict) else None
                    same_t = self.s.get("activeSessionID") == local_sid_ex and self._session_robot_key(cur_r) == robot_key_ex
                    self._apply_exec_result(m, slim, None, same_target=same_t)
                    if same_t:
                        self._refresh_motion_executions_async(sid, local_sid_ex, robot_key_ex)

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
                    cur_s = self.active_session() if hasattr(self, "active_session") else None
                    cur_r = cur_s.get("robot") if isinstance(cur_s, dict) else None
                    same_t = self.s.get("activeSessionID") == local_sid_ex and self._session_robot_key(cur_r) == robot_key_ex
                    m["executing"] = False
                    m["canceling"] = False
                    m["executionKind"] = ""
                    m["executingPlanId"] = None
                    m["executingSessionId"] = None
                    m["executingTestId"] = None
                    if same_t:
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
                    cur_s = self.active_session() if hasattr(self, "active_session") else None
                    cur_r = cur_s.get("robot") if isinstance(cur_s, dict) else None
                    same_t = self.s.get("activeSessionID") == local_sid_ex and self._session_robot_key(cur_r) == robot_key_ex
                    m["executing"] = False
                    m["canceling"] = False
                    m["executionKind"] = ""
                    m["executingPlanId"] = None
                    m["executingSessionId"] = None
                    m["executingTestId"] = None
                    if same_t:
                        m["executeError"] = err
                    self.notify()
                    self.toast("运动执行失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_cancel(self):
        m = self._motion()
        is_resetting = bool(m.get("resetting"))
        is_executing = bool(m.get("executing"))
        if (not is_executing and not is_resetting) or m.get("canceling"):
            return
        if is_resetting:
            plan_id = m.get("resetPlanId")
            active_sid = m.get("resetSessionId")
            fallback_local_sid = m.get("resetLocalSessionId")
        else:
            plan_id = m.get("executingPlanId") or ((m.get("prepared") or {}).get("motionPlanId"))
            active_sid = m.get("executingSessionId")
            fallback_local_sid = None
        if not plan_id:
            self.toast("当前没有可停止的运动任务", "", "warn")
            return
        exec_gen = getattr(self, "_motion_exec_gen", 0)
        self._motion_mark_cancelled(plan_id)
        m["canceling"] = True
        self.notify()

        def work():
            try:
                sid = active_sid or (
                    self._ensure_server_session_ready(fallback_local_sid) if fallback_local_sid else self._motion_session_id()
                )
                res = None
                last_err = None
                for attempt in range(5):
                    still_live = (
                        exec_gen == getattr(self, "_motion_exec_gen", 0)
                        and (bool(m.get("resetting")) if is_resetting else bool(m.get("executing")))
                    )
                    if not still_live:
                        return
                    try:
                        res = self.api.post("/api/motion/cancel", {
                            "sessionId": sid,
                            "motionPlanId": plan_id,
                        }, timeout=20)
                        last_err = None
                        break
                    except APIError as ce:
                        code = str(getattr(ce, "code", "") or "")
                        if ce.status == 409 and code == "NO_ACTIVE_MOTION" and attempt < 4:
                            last_err = ce
                            time.sleep(0.15)
                            continue
                        raise
                if last_err is not None:
                    raise last_err
                cstate = res.get("cancelState") if isinstance(res, dict) else None
                msg = (res.get("message") if isinstance(res, dict) else None) or "已向机器人发送停止信号，正在原地停稳…"

                def done(cs=cstate, text=msg):
                    # 防止迟到的取消响应覆盖已结束的执行终态或污染下一轮执行
                    cur_plan = m.get("resetPlanId") if is_resetting else m.get("executingPlanId")
                    still_active = bool(m.get("resetting")) if is_resetting else bool(m.get("executing"))
                    if exec_gen != getattr(self, "_motion_exec_gen", 0) or not still_active or cur_plan != plan_id:
                        return
                    m["canceling"] = False
                    if cs:
                        m["cancelState"] = cs
                    self.notify()
                    tone = "fail" if cs == "stop_unconfirmed_check_on_site" else "warn"
                    self.toast("已发送停止指令", text, tone)

                self.ui(done)
            except APIError as e:
                err = e.message
                def fail_c(text=err):
                    cur_plan = m.get("resetPlanId") if is_resetting else m.get("executingPlanId")
                    still_active = bool(m.get("resetting")) if is_resetting else bool(m.get("executing"))
                    if exec_gen != getattr(self, "_motion_exec_gen", 0) or not still_active or cur_plan != plan_id:
                        return
                    m["canceling"] = False
                    self.notify()
                    self.toast("停止请求失败", text, "fail")
                self.ui(fail_c)
            except Exception as e:
                err = str(e)
                def fail_c2(text=err):
                    cur_plan = m.get("resetPlanId") if is_resetting else m.get("executingPlanId")
                    still_active = bool(m.get("resetting")) if is_resetting else bool(m.get("executing"))
                    if exec_gen != getattr(self, "_motion_exec_gen", 0) or not still_active or cur_plan != plan_id:
                        return
                    m["canceling"] = False
                    self.notify()
                    self.toast("停止请求失败", text, "fail")
                self.ui(fail_c2)

        self.bg(work)

    @Slot()
    def motion_open_reset_panel(self):
        m = self._motion()
        if m.get("executing") or m.get("preparing") or m.get("resetting"):
            self.toast("请先停止当前运动", "待机器人停稳并确认现场安全后再复位", "warn")
            return
        m["resetPanelOpen"] = True
        m["resetError"] = None
        self.notify()

    @Slot()
    def motion_reset(self):
        """停后单次安全确认并限速平滑复位至标准初始姿态（过程中可随时点击停止）。"""
        m = self._motion()
        if bool((self.s.get("activeInspectionMotion") or {}).get("executing")):
            self.toast("综合体检运动进行中", "请先等待体检运动结束或点击顶部停止按钮", "warn")
            return
        if m.get("executing") or m.get("preparing") or m.get("resetting"):
            self.toast("当前已有运动任务进行中", "请先停止当前运动并确认停稳后再复位", "warn")
            return
        if m.get("faultParsing") or m.get("confirming") or m.get("planning"):
            self.toast("正在更新故障隔离状态", "请等待关节识别或隔离确认完成后再复位", "warn")
            return
        if self.s.get("connectBusy"):
            self.toast("正在连接或切换机器人", "请等待连接完成后再执行安全复位", "warn")
            return
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        has_robot = bool(sess and (sess.get("robot") or sess.get("robots")))
        if not has_robot:
            self.toast("尚未连接机器人", "请先连接机器人后再执行实机安全复位", "warn")
            return
        if m.get("resetConfirmed") is not True:
            m["resetPanelOpen"] = True
            self.notify()
            self.toast("请先确认现场安全", "勾选安全复位确认后再执行限速回位", "warn")
            return

        joints_snap = sorted(set(int(x) for x in (m.get("selectedJoints") or [])))
        reset_plan_id = new_id("reset")
        if self._stop_param_timer():
            m["previewStale"] = True
        m["paramsLoading"] = False
        self._motion_exec_gen = getattr(self, "_motion_exec_gen", 0) + 1
        exec_gen = self._motion_exec_gen
        m["resetting"] = True
        m["canceling"] = False
        m["cancelState"] = None
        m["resetPlanId"] = reset_plan_id
        m["resetSessionId"] = None
        m["resetLocalSessionId"] = local_sid
        m["resetError"] = None
        m["resetResult"] = None
        m["resetConfirmed"] = False
        m["runConfirmed"] = False
        m["executionKind"] = "remote"
        self.notify()

        def _is_same_target_session():
            cur_sess = self.active_session() if hasattr(self, "active_session") else None
            cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
            return self.s.get("activeSessionID") == local_sid and self._session_robot_key(cur_robot) == robot_key

        def _abort_reset_device_changed():
            if exec_gen != getattr(self, "_motion_exec_gen", 0):
                return
            m["resetting"] = False
            m["canceling"] = False
            m["resetPlanId"] = None
            m["resetSessionId"] = None
            m["resetLocalSessionId"] = None
            m["executionKind"] = ""
            self.notify()
            self.toast("会话或机器人连接已变更", "已取消本次安全复位，请核对当前设备后重新确认", "warn")

        def work():
            try:
                if self._motion_is_plan_cancelled(reset_plan_id):
                    def aborted_early_reset():
                        if exec_gen != getattr(self, "_motion_exec_gen", 0):
                            return
                        m["resetting"] = False
                        m["canceling"] = False
                        m["resetPlanId"] = None
                        m["resetSessionId"] = None
                        m["resetLocalSessionId"] = None
                        m["executionKind"] = ""
                        if _is_same_target_session():
                            m["needsReset"] = True
                            m["resetPanelOpen"] = True
                            m["cancelState"] = "control_released"
                        self.notify()
                        self.toast("复位已停止", "已在复位开始前取消", "warn")
                    self.ui(aborted_early_reset)
                    return
                if not _is_same_target_session():
                    self.ui(_abort_reset_device_changed)
                    return
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if self._motion_is_plan_cancelled(reset_plan_id):
                    def aborted_early_reset2():
                        if exec_gen != getattr(self, "_motion_exec_gen", 0):
                            return
                        m["resetting"] = False
                        m["canceling"] = False
                        m["resetPlanId"] = None
                        m["resetSessionId"] = None
                        m["resetLocalSessionId"] = None
                        m["executionKind"] = ""
                        if _is_same_target_session():
                            m["needsReset"] = True
                            m["resetPanelOpen"] = True
                            m["cancelState"] = "control_released"
                        self.notify()
                        self.toast("复位已停止", "已在复位开始前取消", "warn")
                    self.ui(aborted_early_reset2)
                    return
                if not _is_same_target_session():
                    self.ui(_abort_reset_device_changed)
                    return

                def set_sid(s=sid):
                    if exec_gen == getattr(self, "_motion_exec_gen", 0) and m.get("resetting"):
                        m["resetSessionId"] = s
                self.ui(set_sid)

                reset_payload = {
                    "sessionId": sid,
                    "mode": "remote",
                    "confirm": True,
                    "safetyConfirmed": True,
                    "disabledJointIds": joints_snap,
                    "motionPlanId": reset_plan_id,
                }
                if isinstance(robot_snap, dict):
                    if robot_snap.get("host"):
                        reset_payload["expectedHost"] = str(robot_snap.get("host")).strip()
                    exp_rid = str(robot_snap.get("robotId") or robot_snap.get("id") or "").strip()
                    if exp_rid:
                        reset_payload["expectedRobotId"] = exp_rid
                res = self.api.post("/api/motion/reset", reset_payload, timeout=150)

                def apply(data=res):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["resetting"] = False
                    m["canceling"] = False
                    m["resetPlanId"] = None
                    m["resetSessionId"] = None
                    m["resetLocalSessionId"] = None
                    m["executionKind"] = ""
                    inner = (data.get("result") if isinstance(data, dict) else None) or {}
                    errs = [str(x) for x in (inner.get("errors") or []) if str(x or "").strip()]
                    cancelled = bool(inner.get("cancelled") or (data.get("cancelled") if isinstance(data, dict) else False))
                    cs = inner.get("cancelState") or (data.get("cancelState") if isinstance(data, dict) else None)
                    ctrl_rel = inner.get("controlReleased")
                    stopped_ok = bool(inner.get("stoppedSafely"))
                    already = bool(inner.get("alreadyAtInit") or (data.get("alreadyAtInit") if isinstance(data, dict) else False))
                    moved = inner.get("movedJointIds") or (data.get("movedJointIds") if isinstance(data, dict) else []) or []
                    skipped_cands = list(data.get("skippedCandidateJointIds") or []) if isinstance(data, dict) else []
                    post = inner.get("postState") if isinstance(inner.get("postState"), dict) else {}
                    post_off = post.get("maxInitOffsetDeg")
                    raw_reached = inner.get("resetReached") if "resetReached" in inner else (data.get("resetReached") if isinstance(data, dict) else None)
                    reached_ok = True if already else (
                        raw_reached is not False
                        and (not isinstance(post_off, (int, float)) or float(post_off) <= 3.0)
                    )

                    # P2-8：仅在仍处于原发起会话与同一台机器人时回写页面待复位状态，防止串会话覆盖
                    same_target = _is_same_target_session()
                    if same_target:
                        m["lastPostOffsetDeg"] = post_off
                        m["cancelState"] = cs
                        m["resetResult"] = {
                            "stoppedSafely": stopped_ok and not errs and ctrl_rel is not False,
                            "alreadyAtInit": already,
                            "resetReached": reached_ok,
                            "movedJointIds": list(moved),
                            "skippedCandidateJointIds": skipped_cands,
                            "errors": errs,
                            "cancelled": cancelled,
                            "cancelState": cs,
                            "controlReleased": ctrl_rel,
                            "maxInitOffsetDeg": post_off,
                        }
                    if cancelled:
                        if same_target:
                            m["needsReset"] = True
                            m["resetPanelOpen"] = True
                            m["resetError"] = None
                        self.notify()
                        if cs == "control_released" and ctrl_rel is True:
                            self.toast("复位已停止", "机器人已原地停稳，确认安全后可继续复位", "warn")
                        else:
                            self.toast("复位停止状态未确认", "请立即现场核对机器人状态后再操作", "fail")
                    elif errs or not stopped_ok or ctrl_rel is False:
                        hints = [motion_error_hint(x) for x in errs] if errs else ["未能确认安全复位完成，请现场核对"]
                        if same_target:
                            m["needsReset"] = True
                            m["resetPanelOpen"] = True
                            m["resetError"] = "；".join(hints)
                        self.notify()
                        self.toast("安全复位未完成", "；".join(hints), "fail")
                    elif not reached_ok:
                        if same_target:
                            m["needsReset"] = True
                            m["resetPanelOpen"] = True
                            m["resetConfirmed"] = False
                            m["resetError"] = None
                        self.notify()
                        off_str = f"最大残余偏差约 {float(post_off):.1f}°" if isinstance(post_off, (int, float)) else "未能确认关节完全到位"
                        self.toast("复位已结束，仍有残余偏差", f"{off_str}，请现场核对机械状态后再决定是否再次复位", "warn")
                    else:
                        if same_target:
                            m["needsReset"] = False
                            m["resetPanelOpen"] = False
                            m["resetConfirmed"] = False
                            m["resetError"] = None
                        self.notify()
                        if already:
                            self.toast("已在初始姿态", "各关节已在标准初始姿态范围内，无需移动", "ok")
                        else:
                            off_str = f"（最大残留偏差 {float(post_off):.1f}°）" if isinstance(post_off, (int, float)) else ""
                            self.toast("已安全复位至初始姿态", f"已限速回位 {len(moved)} 个关节{off_str}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail_api(err=msg):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["resetting"] = False
                    m["canceling"] = False
                    m["resetPlanId"] = None
                    m["resetSessionId"] = None
                    m["resetLocalSessionId"] = None
                    m["executionKind"] = ""
                    if _is_same_target_session():
                        m["needsReset"] = True
                        m["resetPanelOpen"] = True
                        m["resetError"] = err
                    self.notify()
                    self.toast("安全复位失败", err, "fail")

                self.ui(fail_api)
            except Exception as e:
                msg = str(e)

                def fail_other(err=msg):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["resetting"] = False
                    m["canceling"] = False
                    m["resetPlanId"] = None
                    m["resetSessionId"] = None
                    m["resetLocalSessionId"] = None
                    m["executionKind"] = ""
                    if _is_same_target_session():
                        m["needsReset"] = True
                        m["resetPanelOpen"] = True
                        m["resetError"] = err
                    self.notify()
                    self.toast("安全复位失败", err, "fail")

                self.ui(fail_other)

        self.bg(work)

    def _submit_motion_observation(self, obs_override=None, action="submit"):
        m = self._motion()
        if m.get("observing"):
            return
        rec = m.get("record")
        if not isinstance(rec, dict) or not rec.get("executionId"):
            self.toast("请先完成运动测试或选择一条记录", "", "warn")
            return
        obs_state = obs_override if isinstance(obs_override, dict) else (
            m.get("observation") if isinstance(m.get("observation"), dict) else {}
        )
        observation = {}
        for key in ("physicalMotionMatchesPreview", "directionCorrect", "visiblePoseOffset", "unusualNoiseOrSlip", "inabilityToHold"):
            if obs_state.get(key) is True or obs_state.get(key) is False:
                observation[key] = bool(obs_state[key])
        observation["notes"] = str(obs_state.get("notes") or "")
        applied_obs = dict(obs_override) if isinstance(obs_override, dict) else None
        execution_id = rec.get("executionId")

        m["observing"] = True
        m["observingAction"] = action
        m["observeError"] = None
        self.notify()

        sess_obs = self.active_session() if hasattr(self, "active_session") else None
        local_sid_obs = sess_obs["id"] if isinstance(sess_obs, dict) and sess_obs.get("id") else None
        robot_key_obs = self._session_robot_key(sess_obs.get("robot") if isinstance(sess_obs, dict) else None)

        def work():
            try:
                sid = self._ensure_server_session_ready(local_sid_obs) if local_sid_obs else self._motion_session_id()
                updated = self.api.post("/api/motion/observe", {
                    "sessionId": sid,
                    "executionId": execution_id,
                    "observation": observation,
                }, timeout=60)
                slim = slim_motion_record(updated)

                def apply():
                    m["observing"] = False
                    m["observingAction"] = ""
                    m["observeError"] = None
                    cur_sess = self.active_session() if hasattr(self, "active_session") else None
                    cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
                    if self.s.get("activeSessionID") == local_sid_obs and self._session_robot_key(cur_robot) == robot_key_obs:
                        cur_rec = m.get("record") if isinstance(m.get("record"), dict) else {}
                        if cur_rec.get("executionId") == execution_id:
                            m["record"] = slim
                            if applied_obs is not None:
                                m["observation"] = dict(applied_obs)
                        self._refresh_motion_executions_async(sid, local_sid_obs, robot_key_obs)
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
                    m["observingAction"] = ""
                    m["observeError"] = err
                    self.notify()
                    self.toast("观察提交失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["observing"] = False
                    m["observingAction"] = ""
                    m["observeError"] = err
                    self.notify()
                    self.toast("观察提交失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_submit_observation(self):
        self._submit_motion_observation(obs_override=None, action="submit")

    @Slot()
    def motion_confirm_observation_normal(self):
        """一键将 5 项现场肉眼观察置为正常并直接提交评估（保留已有补充说明，仅提交成功后写回界面）。"""
        m = self._motion()
        if m.get("observing"):
            return
        cur_obs = m.get("observation") if isinstance(m.get("observation"), dict) else _empty_obs()
        normal_obs = {
            "physicalMotionMatchesPreview": True,
            "directionCorrect": True,
            "visiblePoseOffset": False,
            "unusualNoiseOrSlip": False,
            "inabilityToHold": False,
            "notes": str(cur_obs.get("notes") or ""),
        }
        self._submit_motion_observation(obs_override=normal_obs, action="quick")

    @Slot(str)
    def motion_load_execution(self, execution_id):
        m = self._motion()
        items = list(m.get("executions") or []) + list(m.get("persistedExecutions") or [])
        rec = next((x for x in items if x.get("executionId") == execution_id), None)
        if not rec:
            return
        m["record"] = rec
        saved_obs = rec.get("observation") if isinstance(rec.get("observation"), dict) else {}
        obs = _empty_obs()
        for key in ("physicalMotionMatchesPreview", "directionCorrect", "visiblePoseOffset", "unusualNoiseOrSlip", "inabilityToHold"):
            if saved_obs.get(key) is True or saved_obs.get(key) is False:
                obs[key] = bool(saved_obs.get(key))
        obs["notes"] = str(saved_obs.get("notes") or "")
        m["observation"] = obs
        self.notify()

    @Slot(str)
    def motion_load_draft(self, draft_id):
        draft_id = str(draft_id or "").strip()
        if not draft_id:
            return
        m = self._motion()
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        self._motion_draft_load_gen = getattr(self, "_motion_draft_load_gen", 0) + 1
        load_gen = self._motion_draft_load_gen

        def _is_load_current():
            if load_gen != getattr(self, "_motion_draft_load_gen", 0):
                return False
            if self.s.get("activeSessionID") != local_sid:
                return False
            cur_sess = self.active_session() if hasattr(self, "active_session") else None
            cur_robot = cur_sess.get("robot") if isinstance(cur_sess, dict) else None
            return self._session_robot_key(cur_robot) == robot_key

        def work():
            try:
                if not _is_load_current():
                    return
                sid = self._ensure_server_session_ready(local_sid) if local_sid else None
                if not _is_load_current():
                    return
                res = self.api.get("/api/motion/fault-draft", {"sessionId": sid, "draftId": draft_id}, timeout=30)

                def apply():
                    if not _is_load_current():
                        return
                    m["faultDraft"] = res
                    did = res.get("draftId") if isinstance(res, dict) else draft_id
                    if did:
                        pend = list(getattr(self, "_motion_pending_draft_ids", None) or [])
                        if did not in pend:
                            pend.append(did)
                        self._motion_pending_draft_ids = pend[-20:]
                        meta_map = dict(getattr(self, "_motion_pending_drafts", None) or {})
                        meta_map[did] = {
                            "draftId": did,
                            "needsClarification": bool(res.get("needsClarification")) if isinstance(res, dict) else False,
                            "candidateIds": self._draft_candidate_ids(res),
                            "candidateGroups": self._draft_candidate_groups(res),
                        }
                        self._motion_pending_drafts = {k: meta_map[k] for k in self._motion_pending_draft_ids if k in meta_map}
                    cur_manual = set(
                        int(x) for x in (m.get("selectedJoints") or [])
                        if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
                    )
                    m["selectedJoints"] = sorted(cur_manual | set(self._fault_known(res)))
                    self._motion_joint_edit_gen = getattr(self, "_motion_joint_edit_gen", 0) + 1
                    m["plan"] = None
                    self._invalidate_prepared(m)
                    self.notify()
                    self.toast("已载入故障申报草稿", "请核对隔离关节并确认", "info")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)
                def fail_load(err=msg):
                    if _is_load_current():
                        self.toast("故障草稿已失效", err, "warn")
                self.ui(fail_load)

        self.bg(work)

