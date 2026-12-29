import math
import sys
from pathlib import Path
from PySide6.QtCore import Slot, QUrl
from PySide6.QtGui import QDesktopServices
from api import APIError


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
        return {"joints": [], "cases": [], "coverage": {}, "suspensionKeys": [], "symptomCatalog": []}
    case_keys = ("testId", "version", "jointIds", "testedJointIds", "clearanceJointIds",
                 "supportJointIds", "mode", "lifecycle", "requiresSuspension", "supportProfile",
                 "allowCommissioning", "observationChecklist")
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
        "testId", "version", "jointIds", "mode", "lifecycle", "requiresSuspension",
        "supportProfile", "allowCommissioning", "trajectorySpec", "thresholds", "observationChecklist",
        "testedJointIds", "clearanceJointIds", "supportJointIds",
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
            if not m.get("selectedCaseId") or not any(c.get("testId") == m.get("selectedCaseId") for c in cases):
                m["selectedCaseId"] = cases[0]["testId"] if cases else None
            self.notify()
            if m.get("selectedCaseId"):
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
            "testedJointIds": tested,
            "clearanceJointIds": clearance,
            "supportJointIds": support,
            "requiresSuspension": ts.get("requiresSuspension") is True,
            "maxSpeedDegPerSec": tspec.get("maxSpeedDegPerSec"),
        }

    def _load_motion_case_sync(self, test_id, silent=False):
        m = self._motion()
        try:
            raw = self.api.get("/api/motion/case", {"id": test_id}, timeout=30)
            data = slim_motion_case(raw)
            preview = self._build_motion_preview(raw, prepared=False)
        except Exception as e:
            msg = e.message if isinstance(e, APIError) else str(e)

            def fail(err=msg, tid=test_id):
                if m.get("selectedCaseId") != tid:
                    return
                m["caseLoading"] = False
                m["casePreview"] = None
                m["preview"] = None
                m["prepareError"] = err
                self.notify()

            self.ui(fail)
            return

        def apply():
            if m.get("selectedCaseId") != test_id:
                return
            m["casePreview"] = data
            m["preview"] = preview
            m["caseLoading"] = False
            m["prepareError"] = None
            self.notify()

        self.ui(apply)

    @Slot(str)
    def motion_select_case(self, test_id):
        if not test_id:
            return
        m = self._motion()

        def start():
            m["selectedCaseId"] = test_id
            m["caseLoading"] = True
            m["casePreview"] = None
            m["preview"] = None
            m["prepared"] = None
            m["prepareError"] = None
            m["executeError"] = None
            m["record"] = None
            self.notify()

        self.ui(start)
        self.bg(lambda tid=test_id: self._load_motion_case_sync(tid))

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

    @Slot()
    def motion_parse_faults(self):
        m = self._motion()
        text = str(m.get("faultText") or "").strip()
        if not text:
            self.toast("请先填写故障描述", "例如：右胳膊平举抬不起来，左膝盖弯不了", "warn")
            return
        m["faultParsing"] = True
        m["faultError"] = None
        self.notify()
        support_mode = m.get("supportMode") or "ground_then_suspended"
        llm_mode = m.get("faultLlmMode") or "auto"

        def work():
            try:
                sid = self._motion_session_id()
                payload = {
                    "sessionId": sid,
                    "text": text,
                    "supportMode": support_mode,
                    "llmMode": llm_mode,
                }
                res = self.api.post("/api/motion/parse-faults", payload, timeout=90)

                def apply():
                    m["faultParsing"] = False
                    m["faultError"] = None
                    m["faultDraft"] = res
                    m["selectedJoints"] = self._fault_known(res)
                    self.notify()
                    if res.get("needsClarification"):
                        self.toast("需要人工核对", "解析存在歧义或未识别片段，请选择最终隔离关节后确认", "warn")
                    else:
                        names = "、".join(f"J{i}" for i in m["selectedJoints"]) or "无"
                        self.toast("故障关节解析完成", f"已识别：{names}（来源 {res.get('source') or 'rules'}）", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    m["faultParsing"] = False
                    m["faultError"] = err
                    self.notify()
                    self.toast("解析失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["faultParsing"] = False
                    m["faultError"] = err
                    self.notify()
                    self.toast("解析失败", err, "fail")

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
        self.notify()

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
            self.notify()

    @Slot(str, 'QVariant')
    def set_motion_ui(self, key, value):
        m = self._motion()
        if key in ("faultText", "faultLlmMode", "supportMode", "mode"):
            m[key] = str(value or "")
        elif key in ("includeHead", "includeArms", "includeLegs", "saveToFleet", "debug"):
            m[key] = bool(value)
        elif key == "paramAmplitude":
            m.setdefault("params", {})["amplitudeDeg"] = str(value or "")
        elif key == "paramSpeed":
            m.setdefault("params", {})["speedDegPerSec"] = str(value or "")
        elif key == "paramScale":
            m.setdefault("params", {})["scale"] = str(value or "")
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

    @Slot()
    def motion_confirm_faults(self):
        m = self._motion()
        m["confirming"] = True
        m["planError"] = None
        self.notify()
        draft = m.get("faultDraft") if isinstance(m.get("faultDraft"), dict) else {}
        joints = sorted(set(int(x) for x in (m.get("selectedJoints") or [])))
        save_to_fleet = m.get("saveToFleet") is True
        support_mode = m.get("supportMode") or "ground_then_suspended"

        def work():
            try:
                sid = self._motion_session_id()
                payload = {
                    "sessionId": sid,
                    "confirmedJointIds": joints,
                    "clarificationResolved": True,
                    "saveToFleet": save_to_fleet,
                }
                if draft.get("draftId"):
                    payload["draftId"] = draft["draftId"]
                confirmed = self.api.post("/api/motion/confirm-faults", payload, timeout=60)
                plan = None
                plan_error = None
                try:
                    plan_payload = {
                        "sessionId": sid,
                        "disabledJointIds": sorted(set(int(x) for x in (confirmed.get("effectiveDisabledJointIds") or []))),
                        "supportMode": support_mode,
                        "includeHead": m.get("includeHead", True) is not False,
                        "includeArms": m.get("includeArms", True) is not False,
                        "includeLegs": m.get("includeLegs", True) is not False,
                    }
                    plan = self.api.post("/api/motion/plan-suite", plan_payload, timeout=60)
                except Exception as pe:
                    plan_error = pe.message if isinstance(pe, APIError) else str(pe)

                def apply():
                    m["confirming"] = False
                    m["confirmation"] = confirmed
                    m["faultDraft"] = None
                    m["selectedJoints"] = sorted(set(int(x) for x in (confirmed.get("effectiveDisabledJointIds") or [])))
                    m["plan"] = plan
                    m["planError"] = plan_error
                    self.notify()
                    names = "、".join(f"J{i}" for i in m["selectedJoints"]) or "无"
                    self.toast("故障关节确认完成", f"临时隔离：{names}{'（已写入台账）' if confirmed.get('savedToFleet') else ''}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    m["confirming"] = False
                    m["planError"] = err
                    self.notify()
                    self.toast("确认故障关节失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["confirming"] = False
                    m["planError"] = err
                    self.notify()
                    self.toast("确认故障关节失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_clear_confirmation(self):
        m = self._motion()
        conf = m.get("confirmation") if isinstance(m.get("confirmation"), dict) else {}
        clearing = sorted(set(int(x) for x in (conf.get("effectiveDisabledJointIds") or []) + (m.get("selectedJoints") or [])))
        if not clearing:
            m["confirmation"] = None
            m["selectedJoints"] = []
            m["plan"] = None
            self.notify()
            return

        def work():
            try:
                sid = self._motion_session_id()
                res = self.api.post("/api/motion/confirm-faults", {
                    "sessionId": sid,
                    "confirmedJointIds": [],
                    "clearJointIds": clearing,
                    "clarificationResolved": True,
                    "saveToFleet": False,
                }, timeout=60)

                def apply():
                    m["confirmation"] = res
                    m["selectedJoints"] = []
                    m["faultDraft"] = None
                    m["plan"] = None
                    self.notify()
                    self.toast("已清除本次会话的临时隔离关节", "", "info")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)
                self.ui(lambda err=msg: self.toast("清除临时隔离失败", err, "fail"))

        self.bg(work)

    @Slot()
    def motion_plan_suite(self):
        m = self._motion()
        m["planning"] = True
        m["planError"] = None
        self.notify()

        def work():
            try:
                sid = self._motion_session_id()
                payload = self._plan_suite_payload(sid)
                plan = self.api.post("/api/motion/plan-suite", payload, timeout=60)

                def apply():
                    m["planning"] = False
                    m["plan"] = plan
                    m["planError"] = None
                    self.notify()
                    self.toast("降级验机方案已更新", f"共 {len(plan.get('steps') or [])} 步，隔离 {len(plan.get('disabledJointIds') or [])} 关节", "ok")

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
    @Slot()
    def motion_prepare(self):
        m = self._motion()
        test_id = m.get("selectedCaseId")
        if not test_id:
            self.toast("请先选择要预演的用例", "", "warn")
            return
        m["preparing"] = True
        m["prepareError"] = None
        m["executeError"] = None
        m["record"] = None
        self.notify()
        mode = "remote" if m.get("mode") == "remote" else "simulate"
        params = {}
        raw_params = m.get("params") if isinstance(m.get("params"), dict) else {}
        for key, name in (("amplitudeDeg", "amplitudeDeg"), ("speedDegPerSec", "speedDegPerSec"), ("scale", "scale")):
            val = str(raw_params.get(key) or "").strip()
            if val:
                try:
                    params[key] = float(val)
                except Exception:
                    pass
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
                # prepared 对象包含完整轨迹帧/采样；发给 QML 前只保留页面展示与执行所需字段，
                # 避免每次 notify 深拷贝大量轨迹数据。
                preview = self._build_motion_preview(result, prepared=True)
                slim = {
                    "motionPlanId": result.get("motionPlanId"),
                    "mode": result.get("mode"),
                    "trajectoryHash": result.get("trajectoryHash"),
                    "testCase": result.get("testCase") or {},
                    "params": result.get("params") or {},
                    "warning": result.get("warning"),
                    "stopInstructions": _as_list(result.get("stopInstructions")),
                    "recommendedAlternatives": result.get("recommendedAlternatives") or [],
                    "disabledJointIds": result.get("disabledJointIds") or [],
                    "suspensionKeys": result.get("suspensionKeys") or [],
                    "phaseTimeline": result.get("phaseTimeline") or [],
                    "schematicFrameCount": len(result.get("schematicFrames") or []),
                    "sampleCount": len(((result.get("plan") or {}).get("samples")) or []),
                    "timeoutSec": (result.get("plan") or {}).get("timeoutSec"),
                    "jointIds": (result.get("plan") or {}).get("jointIds") or [],
                }

                def apply():
                    m["preparing"] = False
                    m["prepared"] = slim
                    if preview is not None:
                        m["preview"] = preview
                    m["prepareError"] = None
                    m["approval"] = {
                        "confirm": False, "motionApproved": False, "previewConfirmed": False,
                        "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
                        "commissioningApproved": False, "stopPlan": "", "suspension": {},
                    }
                    self.notify()
                    self.toast("预演计划已生成", f"{test_id} · {slim.get('mode')}", "ok")

                self.ui(apply)
            except APIError as e:
                msg = e.message
                alts = []
                try:
                    alts = (e.data or {}).get("recommendedAlternatives") or []
                except Exception:
                    alts = []
                if alts:
                    names = "、".join(str(a.get("testId") if isinstance(a, dict) else a) for a in alts[:4])
                    msg += f"；推荐替代用例：{names}"

                def fail(err=msg):
                    m["preparing"] = False
                    m["prepareError"] = err
                    self.notify()
                    self.toast("预演失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["preparing"] = False
                    m["prepareError"] = err
                    self.notify()
                    self.toast("预演失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_execute(self):
        m = self._motion()
        prepared = m.get("prepared")
        if not isinstance(prepared, dict):
            self.toast("请先生成预演计划", "", "warn")
            return
        a = m.get("approval") if isinstance(m.get("approval"), dict) else {}
        missing = []
        labels = [
            ("confirm", "确认执行"), ("motionApproved", "批准运动"),
            ("previewConfirmed", "已核对预演轨迹"), ("operatorPresent", "现场操作员在场"),
            ("workspaceClear", "工作区净空"), ("supportConfirmed", "支撑/吊挂确认"),
        ]
        for key, label in labels:
            if a.get(key) is not True:
                missing.append(label)
        if missing:
            self.toast("请先完成审批勾选", "缺少：" + "、".join(missing), "warn")
            return
        stop_plan = str(a.get("stopPlan") or "").strip()
        if not stop_plan:
            self.toast("请填写立即停止方式", "", "warn")
            return
        m["executing"] = True
        m["executeError"] = None
        self.notify()
        suspension = {}
        for key in (prepared.get("suspensionKeys") or []):
            if (a.get("suspension") or {}).get(key) is True:
                suspension[key] = True
        joints = sorted(set(int(x) for x in (m.get("selectedJoints") or [])))
        tc = prepared.get("testCase") or {}

        def work():
            try:
                sid = self._motion_session_id()
                payload = {
                    "sessionId": sid,
                    "motionPlanId": prepared.get("motionPlanId"),
                    "mode": prepared.get("mode"),
                    "testId": tc.get("testId"),
                    "trajectoryHash": prepared.get("trajectoryHash"),
                    "confirm": a.get("confirm") is True,
                    "motionApproved": a.get("motionApproved") is True,
                    "previewConfirmed": a.get("previewConfirmed") is True,
                    "operatorPresent": a.get("operatorPresent") is True,
                    "workspaceClear": a.get("workspaceClear") is True,
                    "supportConfirmed": a.get("supportConfirmed") is True,
                    "commissioningApproved": a.get("commissioningApproved") is True,
                    "stopPlan": stop_plan,
                    "suspensionChecklist": suspension,
                    "debug": m.get("debug") is True,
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
                    m["executing"] = False
                    m["executeError"] = None
                    m["record"] = slim
                    m["prepared"] = None
                    m["executions"] = executions
                    m["observation"] = {
                        "physicalMotionMatchesPreview": None, "directionCorrect": None,
                        "visiblePoseOffset": None, "unusualNoiseOrSlip": None,
                        "inabilityToHold": None, "notes": "",
                    }
                    self.notify()
                    ev = (slim or {}).get("evaluation") or {}
                    tone = "ok" if ev.get("verdict") == "pass" else "warn"
                    self.toast("运动测试结果", f"{ev.get('verdict') or 'unknown'} / {ev.get('triage') or 'unknown'}", tone)

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    m["executing"] = False
                    m["executeError"] = err
                    self.notify()
                    self.toast("运动执行失败", err, "fail")

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail2(err=msg):
                    m["executing"] = False
                    m["executeError"] = err
                    self.notify()
                    self.toast("运动执行失败", err, "fail")

                self.ui(fail2)

        self.bg(work)

    @Slot()
    def motion_submit_observation(self):
        m = self._motion()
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
                    tone = "ok" if ev.get("verdict") == "pass" else "warn"
                    self.toast("人工观察评估", f"{ev.get('verdict') or 'inconclusive'} / {ev.get('triage') or 'insufficient_evidence'}", tone)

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
                    self.notify()
                    self.toast("已载入故障申报草稿", "请核对隔离关节并确认", "info")

                self.ui(apply)
            except Exception as e:
                msg = e.message if isinstance(e, APIError) else str(e)
                self.ui(lambda err=msg: self.toast("故障草稿已失效", err, "warn"))

        self.bg(work)

    # ------------------------------------------------------------------ overview html
    def _motion_overview_path(self):
        candidates = []
        mp = getattr(sys, "_MEIPASS", None)
        if mp:
            candidates.append(Path(mp) / "assets" / "motion-overview.html")
        here = Path(__file__).resolve()
        candidates.extend([
            here.parents[2] / "assets" / "motion-overview.html",
            here.parents[3] / "assets" / "motion-overview.html",
        ])
        for path in candidates:
            if path.is_file():
                return path
        return None

    @Slot()
    def open_motion_overview(self):
        path = self._motion_overview_path()
        if not path:
            self.toast("找不到运动总览示意图", "assets/motion-overview.html 缺失", "fail")
            return
        if QDesktopServices.openUrl(QUrl.fromLocalFile(str(path))):
            self.toast("已打开运动总览示意图", "3D 运动示意与降级决策树总览（系统浏览器）", "ok")
        else:
            self.toast("无法打开示意图", "请在浏览器打开 " + str(path), "warn")
