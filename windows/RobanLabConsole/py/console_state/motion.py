import math
from PySide6.QtCore import Slot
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

    def _load_motion_case_sync(self, test_id, silent=False, case_gen=None):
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
                if case_gen is not None and case_gen != getattr(self, "_motion_case_gen", 0):
                    return
                m["caseLoading"] = False
                m["casePreview"] = None
                cur_prev = m.get("preview")
                if m.get("prepared") is None and not m.get("preparing") and not (isinstance(cur_prev, dict) and cur_prev.get("prepared") is True):
                    m["preview"] = None
                    m["prepareError"] = err
                self.notify()

            self.ui(fail)
            return

        def apply():
            if m.get("selectedCaseId") != test_id:
                return
            if case_gen is not None and case_gen != getattr(self, "_motion_case_gen", 0):
                return
            cache = getattr(self, "_default_motion_preview_by_case", None)
            if not isinstance(cache, dict):
                cache = {}
                self._default_motion_preview_by_case = cache
            cache[test_id] = preview
            m["casePreview"] = data
            # 禁止迟到的默认 /case 回调覆盖已生成或正在生成的自定义预演轨迹
            cur_prev = m.get("preview")
            if m.get("prepared") is None and not m.get("preparing") and not (isinstance(cur_prev, dict) and cur_prev.get("prepared") is True):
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
        self._motion_case_gen = getattr(self, "_motion_case_gen", 0) + 1
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        cgen = self._motion_case_gen

        def start():
            m["selectedCaseId"] = test_id
            m["caseLoading"] = True
            m["casePreview"] = None
            m["preview"] = None
            m["prepared"] = None
            m["preparing"] = False
            m["prepareError"] = None
            m["prepareAlternatives"] = []
            m["params"] = {}
            if not m.get("executing"):
                m["executeError"] = None
                m["cancelState"] = None
            m["record"] = None
            m["approval"] = {
                "confirm": False, "motionApproved": False, "previewConfirmed": False,
                "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
                "commissioningApproved": False, "stopPlan": "", "suspension": {},
            }
            self.notify()

        self.ui(start)
        self.bg(lambda tid=test_id, g=cgen: self._load_motion_case_sync(tid, case_gen=g))

    @Slot(str)
    def motion_switch_alternative(self, test_id):
        """一键切换到 409 推荐的替代用例并清空旧预演与旧审批勾选。"""
        if not test_id:
            return
        self.motion_select_case(str(test_id))
        self.toast("已切换替代用例", str(test_id) + " · 请核对预演后重新生成计划", "info")

    def _invalidate_prepared(self, m):
        self._motion_prep_gen = getattr(self, "_motion_prep_gen", 0) + 1
        m["preparing"] = False
        m["prepared"] = None
        m["prepareError"] = None
        m["prepareAlternatives"] = []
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
        m["approval"] = {
            "confirm": False, "motionApproved": False, "previewConfirmed": False,
            "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
            "commissioningApproved": False, "stopPlan": "", "suspension": {},
        }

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
                    self._invalidate_prepared(m)
                    self.notify()
                    if res.get("needsClarification"):
                        self.toast("需要人工核对", "解析存在歧义或未识别片段，请选择最终隔离关节后确认", "warn")
                    else:
                        names = "、".join(f"J{i}" for i in m["selectedJoints"]) or "无"
                        src_label = {"rules": "本机解析", "llm": "DeepSeek 语义复核", "hybrid": "联合语义复核"}.get(res.get("source"), "本机解析")
                        self.toast("故障关节解析完成", f"已识别：{names}（来源：{src_label}）", "ok")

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
        if key in ("faultText", "faultLlmMode", "supportMode", "mode"):
            nv = str(value or "")
            changed = nv != str(m.get(key) or "")
            m[key] = nv
            if key == "mode" and changed:
                self._invalidate_prepared(m)
        elif key in ("includeHead", "includeArms", "includeLegs", "saveToFleet", "debug"):
            m[key] = bool(value)
        elif key in ("paramAmplitude", "paramSpeed", "paramScale"):
            param_map = {"paramAmplitude": "amplitudeDeg", "paramSpeed": "speedDegPerSec", "paramScale": "scale"}
            pk = param_map[key]
            nv = str(value or "")
            m["prepareError"] = None
            if nv != str(m.get("params", {}).get(pk) or ""):
                self._invalidate_prepared(m)
            m.setdefault("params", {})[pk] = nv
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
        sess = self.active_session() if hasattr(self, "active_session") else None
        local_sid = sess["id"] if isinstance(sess, dict) and sess.get("id") else None
        robot_snap = dict(sess.get("robot")) if isinstance(sess, dict) and isinstance(sess.get("robot"), dict) else None
        robot_key = self._session_robot_key(robot_snap)
        draft = m.get("faultDraft") if isinstance(m.get("faultDraft"), dict) else {}
        draft_id = draft.get("draftId")
        joints = sorted(set(
            int(x) for x in (m.get("selectedJoints") or [])
            if not isinstance(x, bool) and str(x).isdigit() and 1 <= int(x) <= 22
        ))
        save_to_fleet = m.get("saveToFleet") is True
        support_mode = m.get("supportMode") or "ground_then_suspended"
        inc_head = m.get("includeHead", True) is not False
        inc_arms = m.get("includeArms", True) is not False
        inc_legs = m.get("includeLegs", True) is not False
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
            scale_val = parse_num("scale", "缩放倍率")
            if scale_val is not None:
                if scale_val < 0.25 or scale_val > 1:
                    errors.append("缩放倍率 scale 需在 0.25 – 1 之间（例如 0.5）")
                else:
                    params["scale"] = scale_val
        else:
            amp_val = parse_num("amplitudeDeg", "幅度")
            if amp_val is not None:
                if amp_val < 2:
                    errors.append("幅度 amplitudeDeg 必须不小于 2°（例如 10）")
                else:
                    params["amplitudeDeg"] = amp_val
        if speed_val is not None:
            if speed_val < 2:
                errors.append("速度 speedDegPerSec 必须不小于 2°/s（例如 10）")
            elif max_speed is not None and speed_val > max_speed:
                errors.append("速度 speedDegPerSec 不能超过当前用例上限 %.0f°/s（例如 %.0f）" % (max_speed, min(10.0, max_speed)))
            else:
                params["speedDegPerSec"] = speed_val

        lifecycle = tc.get("lifecycle")
        remote_trial = (mode == "remote" and lifecycle not in ("approved", "hardware_approved", "enabled")
                        and tc.get("allowCommissioning") is True)
        if remote_trial and spec and not waypoint:
            default_amp = spec.get("amplitudeDeg")
            eff_amp = params.get("amplitudeDeg") if "amplitudeDeg" in params else default_amp
            if eff_amp is not None and float(eff_amp) > 20:
                detail = ("留空会沿用默认 %.0f°" % float(default_amp)) if "amplitudeDeg" not in params else ("当前填写 %.0f°" % float(eff_amp))
                errors.append("实机试运行幅度上限为 20°（%s），请填写幅度（例如 10）或点击「填入安全参数」" % detail)
            default_speed = spec.get("maxSpeedDegPerSec")
            eff_speed = params.get("speedDegPerSec") if "speedDegPerSec" in params else default_speed
            if eff_speed is not None and float(eff_speed) > 20:
                detail = ("留空会沿用默认 %.0f°/s" % float(default_speed)) if "speedDegPerSec" not in params else ("当前填写 %.0f°/s" % float(eff_speed))
                errors.append("实机试运行速度上限为 20°/s（%s），请填写速度（例如 10）" % detail)

        return params, ("；".join(errors) if errors else "")

    @Slot()
    def motion_clear_params(self):
        m = self._motion()
        if m.get("params"):
            self._invalidate_prepared(m)
        m["params"] = {}
        m["prepareError"] = None
        self.notify()

    @Slot()
    def motion_fill_safe_params(self):
        """填入符合当前用例类型与实机试运行上限的保守参数。"""
        m = self._motion()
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
        m["prepareError"] = None
        self.notify()
        self.toast("已填入安全参数", "已按当前用例类型与实机试运行上限填入，可手动修改", "info")

    @Slot()
    def motion_prepare(self):
        m = self._motion()
        if m.get("executing"):
            self.toast("运动正在执行中", "请先等待完成或点击立即取消运动后再生成新计划", "warn")
            return
        test_id = m.get("selectedCaseId")
        if not test_id:
            self.toast("请先选择要预演的用例", "", "warn")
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
        m["approval"] = {
            "confirm": False, "motionApproved": False, "previewConfirmed": False,
            "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
            "commissioningApproved": False, "stopPlan": "", "suspension": {},
        }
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
                # prepared 对象包含完整轨迹帧/采样；发给 QML 前只保留页面展示与执行所需字段，
                # 避免每次 notify 深拷贝大量轨迹数据。
                preview = self._build_motion_preview(result, prepared=True)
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
                slim = {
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
                    m["approval"] = {
                        "confirm": False, "motionApproved": False, "previewConfirmed": False,
                        "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
                        "commissioningApproved": False, "stopPlan": "", "suspension": {},
                    }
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
                norm_alts = []
                for item in raw_alts[:6]:
                    if isinstance(item, dict) and item.get("testId"):
                        norm_alts.append({
                            "testId": str(item.get("testId")),
                            "title": str(item.get("title") or item.get("testId")),
                            "reason": str(item.get("reason") or ""),
                            "requiresSuspension": item.get("requiresSuspension") is True,
                        })
                    elif isinstance(item, str) and item.strip():
                        norm_alts.append({"testId": item.strip(), "title": item.strip(), "reason": "", "requiresSuspension": False})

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
        m = self._motion()
        prepared = m.get("prepared")
        if not isinstance(prepared, dict):
            self.toast("请先生成预演计划", "", "warn")
            return
        a = m.get("approval") if isinstance(m.get("approval"), dict) else {}
        if m.get("executing"):
            self.toast("已有运动测试在执行", "请等待当前测试结束或点击立即取消", "warn")
            return
        if m.get("preparing"):
            self.toast("正在生成新预演计划", "请等待新预演完成后重新核对审批", "warn")
            return
        req_obj = prepared.get("requiredApprovals") if isinstance(prepared.get("requiredApprovals"), dict) else {}
        tc = prepared.get("testCase") if isinstance(prepared.get("testCase"), dict) else {}
        base_labels = [
            ("confirm", "确认执行"),
            ("motionApproved", "批准运动"),
            ("previewConfirmed", "已核对预演轨迹"),
            ("operatorPresent", "现场操作员在场"),
            ("workspaceClear", "工作区净空"),
            ("supportConfirmed", "支撑/吊挂确认"),
        ]
        missing = [label for key, label in base_labels if a.get(key) is not True]
        commissioning_req = bool(req_obj.get("commissioningRequired")) if "commissioningRequired" in req_obj else bool(
            prepared.get("mode") == "remote"
            and tc.get("lifecycle") not in ("approved", "hardware_approved", "enabled")
            and tc.get("allowCommissioning") is True
        )
        if commissioning_req and a.get("commissioningApproved") is not True:
            missing.append("调试试运行批准")
        suspension_req = bool(req_obj.get("suspensionRequired")) if "suspensionRequired" in req_obj else bool(tc.get("requiresSuspension"))
        susp_keys = list(req_obj.get("suspensionKeys") or prepared.get("suspensionKeys") or [])
        if suspension_req:
            susp_map = a.get("suspension") or {}
            if not susp_keys or any(susp_map.get(sk) is not True for sk in susp_keys):
                missing.append("吊挂安全清单全部勾选")
        if missing:
            self.toast("请先完成审批勾选", "缺少：" + "、".join(missing), "warn")
            return
        stop_plan = str(a.get("stopPlan") or "").strip()
        if not stop_plan:
            self.toast("请填写立即停止方式", "", "warn")
            return
        self._motion_exec_gen = getattr(self, "_motion_exec_gen", 0) + 1
        exec_gen = self._motion_exec_gen
        exec_plan_id = prepared.get("motionPlanId")
        exec_test_id = tc.get("testId") or m.get("selectedCaseId") or ""
        if m.get("selectedCaseId") and tc.get("testId") and tc.get("testId") != m.get("selectedCaseId"):
            self.toast("当前选中用例与待执行计划不一致", "请重新生成当前用例的预演计划后再执行。", "warn")
            return
        m["executing"] = True
        m["canceling"] = False
        m["cancelState"] = None
        m["executingPlanId"] = exec_plan_id
        m["executingTestId"] = exec_test_id
        m["executeError"] = None
        self.notify()
        suspension = {}
        for key in susp_keys:
            if (a.get("suspension") or {}).get(key) is True:
                suspension[key] = True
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
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["executing"] = False
                    m["canceling"] = False
                    m["executingPlanId"] = None
                    m["executingSessionId"] = None
                    m["executingTestId"] = None
                    m["executeError"] = None
                    m["record"] = slim
                    m["prepared"] = None
                    m["executions"] = executions
                    res_block = (slim or {}).get("result") or {}
                    m["cancelState"] = res_block.get("cancelState")
                    m["observation"] = {
                        "physicalMotionMatchesPreview": None, "directionCorrect": None,
                        "visiblePoseOffset": None, "unusualNoiseOrSlip": None,
                        "inabilityToHold": None, "notes": "",
                    }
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
                        title = "实机运动测试中止" if is_remote_rec else "仿真预演中止"
                        self.toast(title, "；".join(hints), "fail")
                    else:
                        verdict_cn = {"pass": "通过", "fail": "异常", "warn": "注意", "inconclusive": "待现场观察确认"}.get(ev.get("verdict"), "待确认")
                        triage_cn = {"normal": "软硬件正常", "software_fault": "软件或参数问题", "hardware_fault": "疑似硬件故障", "mixed_or_calibration": "零位偏移或软硬混合", "insufficient_evidence": "等待现场观察补全"}.get(ev.get("triage"), "待归因")
                        tone = "ok" if ev.get("verdict") == "pass" else "warn"
                        done_title = "实机运动测试完成" if is_remote_rec else "仿真演练完成"
                        self.toast(done_title, f"判定：{verdict_cn} · 归因：{triage_cn}", tone)

                self.ui(apply)
            except APIError as e:
                msg = e.message

                def fail(err=msg):
                    if exec_gen != getattr(self, "_motion_exec_gen", 0):
                        return
                    m["executing"] = False
                    m["canceling"] = False
                    m["executingPlanId"] = None
                    m["executingSessionId"] = None
                    m["executingTestId"] = None
                    m["executeError"] = err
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
                    verdict_cn = {"pass": "通过", "fail": "异常", "warn": "注意", "inconclusive": "待现场观察确认"}.get(ev.get("verdict"), "待确认")
                    triage_cn = {"normal": "软硬件正常", "software_fault": "软件或参数问题", "hardware_fault": "疑似硬件故障", "mixed_or_calibration": "零位偏移或软硬混合", "insufficient_evidence": "等待现场观察补全"}.get(ev.get("triage"), "待归因")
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

