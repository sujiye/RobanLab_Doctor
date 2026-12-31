# -*- coding: utf-8 -*-
"""会话内一体化综合体检控制器：静态自检 -> 台账核验 -> 标准运动规划/预演/单次安全确认执行/快速观察 -> 验收报告。"""
import math
import threading
import time
from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms
from .motion import _build_execute_approval, slim_motion_record, slim_motion_registry
from .shared import new_id, to_py


SUPPORT_MODES = ("standing", "ground_then_suspended", "suspended")


def _build_preview_with_registry(registry, data):
    """基于指定 registry 把 /api/motion/prepare 返回的轨迹帧压缩为 MotionPreview.qml 所需结构（不读写 self.s['motion']）。"""
    if not isinstance(data, dict) or not isinstance(registry, dict):
        return None
    frames_src = data.get("schematicFrames")
    if not isinstance(frames_src, list) or not frames_src:
        return None
    reg_joints = registry.get("joints") if isinstance(registry.get("joints"), list) else []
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
                    "startSec": round(float(ph.get("startSec") or 0), 3),
                    "reachSec": round(float(ph.get("reachSec") or 0), 3),
                    "holdEndSec": round(float(ph.get("holdEndSec") or 0), 3),
                })
            except Exception:
                pass
    duration = frames[-1]["t"] if frames else 0.0
    if phases:
        duration = max(duration, max(p["holdEndSec"] for p in phases))
    spec = tc.get("trajectorySpec") if isinstance(tc.get("trajectorySpec"), dict) else {}
    return {
        "testId": tc.get("testId") or "",
        "title": tc.get("title") or tc.get("testId") or "",
        "trajectoryHash": data.get("trajectoryHash") or "",
        "prepared": True,
        "durationSec": round(float(duration or 0.1), 3),
        "requiresSuspension": bool(tc.get("requiresSuspension")),
        "maxSpeedDegPerSec": spec.get("maxSpeedDegPerSec"),
        "jointIds": watch,
        "testedJointIds": tested,
        "clearanceJointIds": clearance,
        "supportJointIds": support,
        "jointsMeta": joints_meta,
        "phases": phases,
        "frames": frames,
    }


def _slim_prepared(data):
    if not isinstance(data, dict):
        return None
    tc = data.get("testCase") if isinstance(data.get("testCase"), dict) else {}
    req = data.get("requiredApprovals") if isinstance(data.get("requiredApprovals"), dict) else {}
    return {
        "motionPlanId": data.get("motionPlanId"),
        "mode": data.get("mode") or "remote",
        "trajectoryHash": data.get("trajectoryHash") or "",
        "expiresAt": data.get("expiresAt"),
        "disabledJointIds": list(data.get("disabledJointIds") or []),
        "requiredApprovals": req,
        "suspensionKeys": list(data.get("suspensionKeys") or req.get("suspensionKeys") or []),
        "testCase": {
            "testId": tc.get("testId") or "",
            "title": tc.get("title") or tc.get("testId") or "",
            "jointIds": list(tc.get("jointIds") or []),
            "testedJointIds": list(tc.get("testedJointIds") or []),
            "requiresSuspension": bool(tc.get("requiresSuspension")),
            "lifecycle": tc.get("lifecycle") or "",
            "allowCommissioning": bool(tc.get("allowCommissioning")),
            "durationSec": tc.get("durationSec"),
            "speedSummary": tc.get("speedSummary") or "",
            "trajectorySpec": tc.get("trajectorySpec") if isinstance(tc.get("trajectorySpec"), dict) else {},
        },
    }


class InspectionMixin:
    def _inspections(self):
        m = self.s.get("inspections")
        if not isinstance(m, dict):
            m = {}
            self.s["inspections"] = m
        return m

    def _insp_gens(self):
        g = getattr(self, "_inspection_gens", None)
        if not isinstance(g, dict):
            g = {}
            self._inspection_gens = g
        return g

    def _insp_cancel_events(self):
        ev = getattr(self, "_inspection_cancel_events", None)
        if not isinstance(ev, dict):
            ev = {}
            self._inspection_cancel_events = ev
        return ev

    def _get_inspection(self, session_id):
        sid = str(session_id or self.s.get("activeSessionID") or "")
        if not sid:
            return None
        val = self._inspections().get(sid)
        return val if isinstance(val, dict) else None

    def _session_by_id(self, sid):
        idx = self.session_index(sid)
        if idx is None:
            return None
        return self.s["sessions"][idx]

    @Slot()
    def start_comprehensive_inspection(self):
        """从首页或会话入口一键发起综合体检（静态自检 -> 自动衔接标准运动与台账）。"""
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前任务结束", "warn")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.open_connect(pending_intent={"kind": "inspection"})
            return
        self.s["route"] = "chat"
        self.notify()
        self.start_action_run("workflow", "selfcheck")

    def _on_selfcheck_finished_for_inspection(self, session_id, run):
        """静态自检完成后自动衔接台账核验与标准运动规划。"""
        if not isinstance(run, dict) or run.get("demo"):
            return
        if run.get("action") != "workflow" or run.get("mode") != "selfcheck":
            return
        if run.get("status") != "completed":
            return
        session = self._session_by_id(session_id)
        if not session or not session.get("robot"):
            return
        robot = session.get("robot") or {}
        host = str(robot.get("host") or "")
        result = run.get("result") if isinstance(run.get("result"), dict) else {}
        summary = result.get("summary") if isinstance(result.get("summary"), dict) else {}
        probe = result.get("probe") if isinstance(result.get("probe"), dict) else {}
        ssh_ok = probe.get("sshOk") is not False
        acc_report = result.get("acceptanceReport") if isinstance(result.get("acceptanceReport"), dict) else None
        fleet_robot_id = str(result.get("fleetRobotId") or robot.get("id") or robot.get("robotId") or "")

        insp_local_id = new_id("insp")
        insp = {
            "id": insp_local_id,
            "sessionId": session_id,
            "staticRunId": run.get("id") or "",
            "staticSummary": dict(summary),
            "staticSshOk": ssh_ok,
            "robotHost": host,
            "robotId": fleet_robot_id,
            "mode": "remote",
            "supportMode": "standing",
            "fleetSyncState": "checking",
            "fleetRobot": None,
            "inspectionId": None,
            "planVersion": 1,
            "disabledJointIds": [],
            "steps": [],
            "suspendedUpgradeSteps": [],
            "manualOrRepair": [],
            "currentIndex": 0,
            "stepResults": {},
            "prepared": None,
            "preview": None,
            "previewOpen": True,
            "planning": True,
            "preparing": False,
            "executing": False,
            "observing": False,
            "autoSimulating": False,
            "retesting": False,
            "halted": False,
            "haltReason": "",
            "pendingObserveStep": None,
            "report": dict(acc_report) if acc_report else None,
            "reportStage": "static" if acc_report else "",
            "reportLoading": False,
            "reportPendingRefresh": False,
            "reportError": "",
            "error": "",
            "createdAt": now_ms(),
        }
        self._inspections()[session_id] = insp

        # 避免为同一个 selfcheck 重复追加卡片
        already = any(
            isinstance(m, dict) and m.get("type") == "inspection" and m.get("runId") == run.get("id")
            for m in (session.get("messages") or [])
        )
        if not already:
            self.append_to_session(session_id, {
                "type": "inspection",
                "inspectionSessionId": session_id,
                "inspectionLocalId": insp_local_id,
                "runId": run.get("id") or "",
            })
        self.notify()

        if acc_report and hasattr(self, "load_reports"):
            self.load_reports(True)

        if not ssh_ok:
            insp["planning"] = False
            if acc_report and fleet_robot_id:
                insp["fleetRobot"] = {"id": fleet_robot_id, "host": host}
                insp["fleetSyncState"] = "synced"
            else:
                insp["fleetSyncState"] = "unreachable"
            insp["error"] = "静态自检未能通过 SSH 连通机器人，暂不规划标准运动检测。"
            self.notify()
            return

        self._inspection_bootstrap_async(session_id, insp_local_id, preserve_report=True)

    def _inspection_bootstrap_async(self, session_id, insp_local_id, preserve_report=False):
        gens = self._insp_gens()
        gen = int(gens.get("boot:" + session_id, 0)) + 1
        gens["boot:" + session_id] = gen
        snap_insp = self._get_inspection(session_id) or {}
        has_existing_report = bool(snap_insp.get("report"))

        def work():
            fleet_robot = None
            fleet_state = "unregistered"
            registry = getattr(self, "_inspection_registry", None)
            err = ""
            plan_data = None
            loaded_stage1_report = None
            try:
                insp = self._get_inspection(session_id)
                if not insp or insp.get("id") != insp_local_id:
                    return
                host = str(insp.get("robotHost") or "")
                mode = str(insp.get("mode") or "remote")
                support_mode = str(insp.get("supportMode") or "standing")

                # 1. 回读实验室台账核验真实同步状态（绝不无条件声称已同步）
                try:
                    fl = self.api.get("/api/fleet", timeout=20)
                    robots = [r for r in (fl.get("robots") or []) if isinstance(r, dict)] if isinstance(fl, dict) else []
                    self.ui(lambda rs=robots, sm=(fl.get("summary") if isinstance(fl, dict) else {}): (
                        self.s.__setitem__("fleetRobots", rs),
                        self.s.__setitem__("fleetSummary", sm if isinstance(sm, dict) else {}),
                    ))
                    matched = next((r for r in robots if str(r.get("host") or "") == host), None)
                    if matched:
                        fleet_robot = dict(matched)
                        sc = matched.get("lastSelfcheck") if isinstance(matched.get("lastSelfcheck"), dict) else None
                        if sc and sc.get("staleForCurrentHost") is not True:
                            fleet_state = "synced"
                        else:
                            fleet_state = "registered_unsynced"
                    else:
                        fleet_state = "unregistered"
                except Exception:
                    fleet_state = "error"

                if preserve_report and mode == "remote" and fleet_robot and fleet_robot.get("id") and not has_existing_report:
                    try:
                        latest = self.api.get("/api/fleet/report", {"robotId": str(fleet_robot["id"])}, timeout=15)
                        if isinstance(latest, dict) and latest.get("reportPath"):
                            loaded_stage1_report = latest
                    except Exception:
                        loaded_stage1_report = None

                # 2. 获取运动目录（仅用于 3D 预演关节骨架，不触碰 self.s["motion"]）
                if registry is None:
                    raw_reg = self.api.get("/api/motion/registry", timeout=20)
                    registry = slim_motion_registry(raw_reg)
                    self._inspection_registry = registry

                # 3. 只读规划标准运动队列（不提前写盘创建台账批次；正式批次在首次实机执行时才创建）
                server_sid = self._ensure_server_session_ready(session_id)
                disabled_ids = list((fleet_robot or {}).get("disabledJointIds") or [])
                req = {
                    "sessionId": server_sid,
                    "supportMode": support_mode,
                    "disabledJointIds": disabled_ids,
                    "includeHead": True,
                    "includeArms": True,
                    "includeLegs": True,
                    "readOnly": True,
                }
                if mode == "remote" and fleet_robot and fleet_robot.get("id"):
                    req["robotId"] = str(fleet_robot["id"])
                plan_data = self.api.post("/api/motion/plan-suite", req, timeout=45)
            except Exception as exc:
                err = exc.message if isinstance(exc, APIError) else str(exc)

            def apply():
                if int(gens.get("boot:" + session_id, 0)) != gen:
                    return
                cur = self._get_inspection(session_id)
                if not cur or cur.get("id") != insp_local_id:
                    return
                cur["planning"] = False
                cur["fleetSyncState"] = fleet_state
                cur["fleetRobot"] = fleet_robot
                if fleet_robot and fleet_robot.get("id"):
                    cur["robotId"] = str(fleet_robot["id"])
                if err:
                    cur["error"] = err
                    self.notify()
                    return
                if isinstance(plan_data, dict):
                    steps = [s for s in (plan_data.get("steps") or []) if isinstance(s, dict)]
                    cur["planVersion"] = int(cur.get("planVersion") or 0) + 1
                    gens["prep:" + session_id] = int(gens.get("prep:" + session_id, 0)) + 1
                    gens["obs:" + session_id] = int(gens.get("obs:" + session_id, 0)) + 1
                    gens["report:" + session_id] = int(gens.get("report:" + session_id, 0)) + 1
                    cur["steps"] = steps
                    cur["disabledJointIds"] = list(plan_data.get("disabledJointIds") or [])
                    cur["suspendedUpgradeSteps"] = [s for s in (plan_data.get("suspendedUpgradeSteps") or []) if isinstance(s, dict)]
                    cur["manualOrRepair"] = [m for m in (plan_data.get("manualOrRepair") or []) if isinstance(m, dict)]
                    cur["inspectionId"] = None
                    cur["currentIndex"] = 0
                    cur["stepResults"] = {}
                    cur["prepared"] = None
                    cur["preview"] = None
                    cur["preparing"] = False
                    cur["observing"] = False
                    cur["pendingObserveStep"] = None
                    cur["retesting"] = False
                    cur["halted"] = False
                    cur["haltReason"] = ""
                    if preserve_report and cur.get("mode") == "remote":
                        if not cur.get("report") and loaded_stage1_report:
                            cur["report"] = loaded_stage1_report
                            cur["reportStage"] = "static"
                    else:
                        cur["report"] = None
                        cur["reportStage"] = ""
                    cur["reportLoading"] = False
                    cur["reportError"] = ""
                    cur["error"] = ""
                    self.notify()
                    if steps:
                        self._inspection_prepare_step_async(session_id, insp_local_id, 0)
                else:
                    self.notify()

            self.ui(apply)

        self.bg(work)

    def _invalidate_inspection_plan(self, session_id, cur):
        """切换模式或支撑工况时立即失效旧计划、旧预演、旧观察与旧报告，避免重新规划失败后仍可执行旧动作。"""
        gens = self._insp_gens()
        gens["prep:" + session_id] = int(gens.get("prep:" + session_id, 0)) + 1
        gens["obs:" + session_id] = int(gens.get("obs:" + session_id, 0)) + 1
        gens["report:" + session_id] = int(gens.get("report:" + session_id, 0)) + 1
        cur["planVersion"] = int(cur.get("planVersion") or 0) + 1
        cur["steps"] = []
        cur["disabledJointIds"] = []
        cur["suspendedUpgradeSteps"] = []
        cur["manualOrRepair"] = []
        cur["currentIndex"] = 0
        cur["stepResults"] = {}
        cur["prepared"] = None
        cur["preview"] = None
        cur["preparing"] = False
        cur["observing"] = False
        cur["pendingObserveStep"] = None
        cur["autoSimulating"] = False
        cur["retesting"] = False
        cur["halted"] = False
        cur["haltReason"] = ""
        cur["inspectionId"] = None
        cur["report"] = None
        cur["reportStage"] = ""
        cur["reportLoading"] = False
        cur["reportPendingRefresh"] = False
        cur["reportError"] = ""
        cur["error"] = ""

    def _inspection_prepare_step_async(self, session_id, insp_local_id, step_index, then_execute=False):
        cur = self._get_inspection(session_id)
        if not cur or cur.get("id") != insp_local_id:
            return
        steps = cur.get("steps") or []
        if not (0 <= step_index < len(steps)):
            return
        step = steps[step_index]
        test_id = str(step.get("testId") or "").strip()
        if not test_id:
            return
        gens = self._insp_gens()
        gen = int(gens.get("prep:" + session_id, 0)) + 1
        gens["prep:" + session_id] = gen
        plan_ver = int(cur.get("planVersion") or 0)
        cur["currentIndex"] = step_index
        cur["preparing"] = True
        cur["prepared"] = None
        cur["preview"] = None
        cur["error"] = ""
        self.notify()

        mode = str(cur.get("mode") or "remote")
        support_mode = str(cur.get("supportMode") or "standing")
        disabled_ids = list(cur.get("disabledJointIds") or [])
        robot_id = str(cur.get("robotId") or "") or None

        def work():
            prep = None
            preview = None
            err = ""
            try:
                server_sid = self._ensure_server_session_ready(session_id)
                body = {
                    "sessionId": server_sid,
                    "testId": test_id,
                    "mode": mode,
                    "supportMode": support_mode,
                    "disabledJointIds": disabled_ids,
                }
                if mode == "remote" and robot_id:
                    body["robotId"] = robot_id
                raw = self.api.post("/api/motion/prepare", body, timeout=45)
                prep = _slim_prepared(raw)
                if isinstance(prep, dict):
                    prep["_planVersion"] = plan_ver
                    prep["_mode"] = mode
                    prep["_supportMode"] = support_mode
                reg = getattr(self, "_inspection_registry", None)
                if reg is None:
                    reg = slim_motion_registry(self.api.get("/api/motion/registry", timeout=20))
                    self._inspection_registry = reg
                preview = _build_preview_with_registry(reg, raw)
            except Exception as exc:
                err = exc.message if isinstance(exc, APIError) else str(exc)

            def apply():
                if int(gens.get("prep:" + session_id, 0)) != gen:
                    return
                st = self._get_inspection(session_id)
                if (not st or st.get("id") != insp_local_id
                        or int(st.get("planVersion") or 0) != plan_ver
                        or str(st.get("mode") or "") != mode
                        or str(st.get("supportMode") or "") != support_mode):
                    return
                st["preparing"] = False
                if err:
                    st["error"] = err
                    st["autoSimulating"] = False
                    self.notify()
                    return
                st["prepared"] = prep
                st["preview"] = preview
                self.notify()
                if then_execute and st.get("mode") == "simulate" and st.get("autoSimulating"):
                    self.inspection_execute_current(session_id)

            self.ui(apply)

        self.bg(work)

    @Slot(str, str)
    def inspection_set_support_mode(self, session_id, mode):
        if mode not in SUPPORT_MODES:
            return
        cur = self._get_inspection(session_id)
        if not cur or cur.get("executing") or cur.get("planning"):
            return
        if cur.get("supportMode") == mode and cur.get("steps"):
            return
        cur["supportMode"] = mode
        self._invalidate_inspection_plan(session_id, cur)
        cur["planning"] = True
        self.notify()
        self._inspection_bootstrap_async(session_id, cur["id"])

    @Slot(str, str)
    def inspection_set_mode(self, session_id, mode):
        if mode not in ("remote", "simulate"):
            return
        cur = self._get_inspection(session_id)
        if not cur or cur.get("executing") or cur.get("planning"):
            return
        if cur.get("mode") == mode and cur.get("steps"):
            return
        cur["mode"] = mode
        self._invalidate_inspection_plan(session_id, cur)
        cur["planning"] = True
        self.notify()
        self._inspection_bootstrap_async(session_id, cur["id"])

    @Slot(str, int)
    def inspection_select_step(self, session_id, index):
        cur = self._get_inspection(session_id)
        if not cur or cur.get("executing") or cur.get("planning"):
            return
        steps = cur.get("steps") or []
        if not (0 <= index < len(steps)):
            return
        cur["pendingObserveStep"] = None
        cur["autoSimulating"] = False
        cur["halted"] = False
        cur["haltReason"] = ""
        cur["retesting"] = True
        self._inspection_prepare_step_async(session_id, cur["id"], index)

    @Slot(str)
    def inspection_toggle_preview(self, session_id):
        cur = self._get_inspection(session_id)
        if not cur:
            return
        cur["previewOpen"] = not bool(cur.get("previewOpen", True))
        self.notify()

    @Slot(str)
    def inspection_run_all_sim(self, session_id):
        """仿真模式下整套自动演练，遇取消或异常立即停止。"""
        cur = self._get_inspection(session_id)
        if not cur or cur.get("mode") != "simulate":
            return
        if cur.get("executing") or self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请先等待当前任务完成", "warn")
            return
        steps = cur.get("steps") or []
        if not steps:
            return
        cur["autoSimulating"] = True
        cur["halted"] = False
        cur["haltReason"] = ""
        self.notify()
        if cur.get("prepared"):
            self.inspection_execute_current(session_id)
        else:
            self._inspection_prepare_step_async(session_id, cur["id"], cur.get("currentIndex") or 0, then_execute=True)

    @Slot(str)
    def inspection_execute_current(self, session_id):
        """单用例一次清晰环境安全确认后执行当前标准运动步骤。"""
        cur = self._get_inspection(session_id)
        if not cur:
            return
        if cur.get("executing") or cur.get("planning") or cur.get("preparing") or self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请先等待当前任务完成", "warn")
            return
        prep = cur.get("prepared")
        if not isinstance(prep, dict) or not prep.get("motionPlanId"):
            self.toast("请等待运动预演就绪", "", "warn")
            return
        mode = str(cur.get("mode") or "remote")
        support_mode = str(cur.get("supportMode") or "standing")
        cur_plan_ver = int(cur.get("planVersion") or 0)
        prep_ver = prep.get("_planVersion")
        prep_mode = prep.get("_mode") or prep.get("mode")
        prep_support = prep.get("_supportMode") or prep.get("supportMode")
        if ((prep_ver is not None and int(prep_ver) != cur_plan_ver)
                or (prep_mode and str(prep_mode) != mode)
                or (prep_support and str(prep_support) != support_mode)):
            cur["prepared"] = None
            cur["preview"] = None
            self.notify()
            self.toast("当前运动预演已过期", "工况或执行模式已变更，请重新准备当前步骤", "warn")
            return
        session = self._session_by_id(session_id)
        if mode == "remote":
            cur_host = str(((session or {}).get("robot") or {}).get("host") or "")
            if not cur_host or cur_host != str(cur.get("robotHost") or ""):
                cur["halted"] = True
                cur["haltReason"] = "机器人连接已断开或变更，已停止后续运动，请重新连接并核对。"
                cur["autoSimulating"] = False
                self.notify()
                self.toast("连接已变更", "请重新连接后再执行运动", "warn")
                return

        tc = prep.get("testCase") if isinstance(prep.get("testCase"), dict) else {}
        test_id = str(tc.get("testId") or "")
        steps = cur.get("steps") or []
        step_idx = int(cur.get("currentIndex") or 0)
        step_title = str((steps[step_idx] or {}).get("title") or tc.get("title") or test_id) if 0 <= step_idx < len(steps) else test_id
        plan_id = str(prep.get("motionPlanId") or "")
        insp_local_id = cur["id"]
        has_fleet_robot = isinstance(cur.get("fleetRobot"), dict) and bool((cur.get("fleetRobot") or {}).get("id"))
        existing_inspection_id = cur.get("inspectionId") if (mode == "remote" and has_fleet_robot) else None
        support_mode = str(cur.get("supportMode") or "standing")
        robot_id = str(cur.get("robotId") or "") or None
        disabled_ids = list(cur.get("disabledJointIds") or [])

        cancel_ev = threading.Event()
        self._insp_cancel_events()[plan_id] = cancel_ev

        appr = _build_execute_approval(prep, confirmed=True)
        cur["executing"] = True
        cur["error"] = ""
        cur["halted"] = False
        cur["haltReason"] = ""
        self.s["activeInspectionMotion"] = {
            "executing": True,
            "canceling": False,
            "cancelRequested": False,
            "cancelState": None,
            "localSessionId": session_id,
            "serverSessionId": "",
            "motionPlanId": plan_id,
            "testId": test_id,
            "stepTitle": step_title,
            "mode": mode,
        }
        self.notify()

        def work():
            slim_rec = None
            err = ""
            aborted_before_start = False
            allocated_inspection_id = existing_inspection_id
            try:
                if cancel_ev.is_set():
                    aborted_before_start = True
                else:
                    server_sid = self._ensure_server_session_ready(session_id)
                    if cancel_ev.is_set():
                        aborted_before_start = True
                    else:
                        am = self.s.get("activeInspectionMotion")
                        if isinstance(am, dict) and am.get("motionPlanId") == plan_id:
                            am["serverSessionId"] = server_sid
                        # 仅在首次真正发起实机运动时才向台账创建正式验机批次，避免仅规划或切换仿真污染台账
                        if mode == "remote" and has_fleet_robot and not allocated_inspection_id:
                            batch = self.api.post("/api/motion/plan-suite", {
                                "sessionId": server_sid,
                                "robotId": robot_id,
                                "supportMode": support_mode,
                                "disabledJointIds": disabled_ids,
                                "includeHead": True,
                                "includeArms": True,
                                "includeLegs": True,
                                "newInspection": True,
                            }, timeout=30)
                            if isinstance(batch, dict) and batch.get("inspectionId"):
                                allocated_inspection_id = str(batch["inspectionId"])
                        if cancel_ev.is_set():
                            aborted_before_start = True
                        else:
                            payload = {
                                "sessionId": server_sid,
                                "motionPlanId": plan_id,
                                "testId": test_id,
                                "mode": mode,
                                "trajectoryHash": prep.get("trajectoryHash") or "",
                                "confirm": appr["confirm"],
                                "motionApproved": appr["motionApproved"],
                                "previewConfirmed": appr["previewConfirmed"],
                                "operatorPresent": appr["operatorPresent"],
                                "workspaceClear": appr["workspaceClear"],
                                "supportConfirmed": appr["supportConfirmed"],
                                "commissioningApproved": appr["commissioningApproved"],
                                "stopPlan": appr["stopPlan"],
                                "suspensionChecklist": appr["suspensionChecklist"],
                                "disabledJointIds": disabled_ids,
                                "debug": False,
                            }
                            if mode == "remote" and robot_id:
                                payload["robotId"] = robot_id
                            if allocated_inspection_id:
                                payload["inspectionId"] = allocated_inspection_id
                            rec = self.api.post("/api/motion/execute", payload, timeout=240)
                            slim_rec = slim_motion_record(rec)
            except Exception as exc:
                err = exc.message if isinstance(exc, APIError) else str(exc)
            finally:
                self._insp_cancel_events().pop(plan_id, None)

            def apply():
                self.s["activeInspectionMotion"] = None
                st = self._get_inspection(session_id)
                if not st or st.get("id") != insp_local_id:
                    self.notify()
                    return
                st["executing"] = False
                if aborted_before_start:
                    st["autoSimulating"] = False
                    st["retesting"] = False
                    st["halted"] = True
                    st["haltReason"] = "运动启动前已取消，未向机器人下发动作指令。"
                    self.notify()
                    self.toast("已取消运动", "未向机器人下发动作指令", "warn")
                    return
                if allocated_inspection_id and st.get("mode") == "remote":
                    if st.get("inspectionId") != allocated_inspection_id:
                        gens = self._insp_gens()
                        gens["report:" + session_id] = int(gens.get("report:" + session_id, 0)) + 1
                        st["reportLoading"] = False
                        st["reportPendingRefresh"] = False
                    st["inspectionId"] = allocated_inspection_id
                st["prepared"] = None
                if err:
                    st["error"] = err
                    st["halted"] = True
                    st["haltReason"] = "执行中断：" + err
                    st["autoSimulating"] = False
                    st["retesting"] = False
                    self.notify()
                    self.toast("运动执行失败", err, "fail")
                    return

                res_obj = (slim_rec or {}).get("result") if isinstance(slim_rec, dict) else {}
                res_obj = res_obj if isinstance(res_obj, dict) else {}
                ev_obj = (slim_rec or {}).get("evaluation") if isinstance(slim_rec, dict) else {}
                ev_obj = ev_obj if isinstance(ev_obj, dict) else {}
                cancelled = bool(res_obj.get("cancelled") or (slim_rec or {}).get("cancelled"))
                ctrl_released = res_obj.get("controlReleased")
                errors = list(res_obj.get("errors") or [])
                unconfirmed_stop = (mode == "remote" and ctrl_released is not True)

                step_res = {
                    "testId": test_id,
                    "title": step_title,
                    "executionId": (slim_rec or {}).get("executionId") or "",
                    "mode": mode,
                    "verdict": ev_obj.get("verdict") or "inconclusive",
                    "triage": ev_obj.get("triage") or "",
                    "reasons": list(ev_obj.get("reasons") or []),
                    "cancelled": cancelled,
                    "controlReleased": ctrl_released,
                    "errors": errors,
                    "observed": False,
                }
                st["stepResults"][test_id] = step_res
                st["retesting"] = False

                # 异常、取消、断连或停止状态未确认时必须立即终止自动推进
                if cancelled or unconfirmed_stop or errors or step_res["verdict"] in ("fail", "abnormal", "aborted"):
                    st["autoSimulating"] = False
                    st["halted"] = True
                    if cancelled:
                        st["haltReason"] = "本次运动已取消，已停止自动推进，请核对机器人现场状态。"
                    elif unconfirmed_stop:
                        st["haltReason"] = "停止或控制权释放状态未确认，已暂停自动推进，请先在现场检查机器人状态。"
                    else:
                        st["haltReason"] = "检测到运动异常，已暂停后续动作，请先检查或向老师汇报换机。"
                    self.notify()
                    return

                if mode == "simulate" and st.get("autoSimulating"):
                    step_res["observed"] = True
                    step_res["verdict"] = "pass"
                    next_idx = step_idx + 1
                    if next_idx < len(st.get("steps") or []):
                        self.notify()
                        self._inspection_prepare_step_async(session_id, insp_local_id, next_idx, then_execute=True)
                    else:
                        st["autoSimulating"] = False
                        self.toast("整套仿真演练完成", "全部规划动作已演示完成", "ok")
                        self.notify()
                    return

                # 实机或单步仿真：进入快速现场观察确认
                st["pendingObserveStep"] = {
                    "stepIndex": step_idx,
                    "testId": test_id,
                    "title": step_title,
                    "executionId": step_res["executionId"],
                }
                self.notify()

            self.ui(apply)

        self.bg(work)

    @Slot(str, str, 'QVariant')
    def inspection_submit_observation(self, session_id, kind, flags=None):
        """提交快速现场观察（normal / abnormal / unknown），仅正常通过时自动推进准备下一步。"""
        cur = self._get_inspection(session_id)
        if not cur or cur.get("observing"):
            return
        pending = cur.get("pendingObserveStep")
        if not isinstance(pending, dict) or not pending.get("executionId"):
            return
        flags = to_py(flags) if flags is not None else {}
        if not isinstance(flags, dict):
            flags = {}
        if kind == "normal":
            obs = {
                "physicalMotionMatchesPreview": True,
                "directionCorrect": True,
                "visiblePoseOffset": False,
                "unusualNoiseOrSlip": False,
                "inabilityToHold": False,
                "notes": "现场观察动作与预演一致",
            }
        elif kind == "abnormal":
            obs = {
                "physicalMotionMatchesPreview": False,
                "directionCorrect": not bool(flags.get("wrongDirection")),
                "visiblePoseOffset": bool(flags.get("poseOffset")),
                "unusualNoiseOrSlip": bool(flags.get("noiseOrSlip")),
                "inabilityToHold": bool(flags.get("cannotHold")),
                "notes": str(flags.get("notes") or "现场观察存在异常")[:500],
            }
        else:
            obs = {"notes": "现场暂无法判断"}

        exec_id = str(pending["executionId"])
        test_id = str(pending["testId"])
        step_idx = int(pending.get("stepIndex") or 0)
        insp_local_id = cur["id"]
        plan_ver = int(cur.get("planVersion") or 0)
        mode = str(cur.get("mode") or "remote")
        gens = self._insp_gens()
        obs_gen = int(gens.get("obs:" + session_id, 0)) + 1
        gens["obs:" + session_id] = obs_gen
        cur["observing"] = True
        cur["error"] = ""
        self.notify()

        def work():
            updated = None
            err = ""
            try:
                server_sid = self._ensure_server_session_ready(session_id)
                updated = self.api.post("/api/motion/observe", {
                    "sessionId": server_sid,
                    "executionId": exec_id,
                    "observation": obs,
                }, timeout=30)
            except Exception as exc:
                err = exc.message if isinstance(exc, APIError) else str(exc)

            def apply():
                if int(gens.get("obs:" + session_id, 0)) != obs_gen:
                    return
                st = self._get_inspection(session_id)
                if (not st or st.get("id") != insp_local_id
                        or int(st.get("planVersion") or 0) != plan_ver
                        or str(st.get("mode") or "") != mode):
                    return
                st["observing"] = False
                if err:
                    st["error"] = err
                    self.notify()
                    self.toast("观察提交失败", err, "fail")
                    return
                existing_rec = st["stepResults"].get(test_id)
                if not isinstance(existing_rec, dict) or str(existing_rec.get("executionId") or "") != exec_id:
                    self.notify()
                    return
                ev = (updated or {}).get("evaluation") if isinstance(updated, dict) else {}
                ev = ev if isinstance(ev, dict) else {}
                rec = existing_rec
                rec["verdict"] = ev.get("verdict") or rec.get("verdict") or "inconclusive"
                rec["triage"] = ev.get("triage") or rec.get("triage") or ""
                rec["reasons"] = list(ev.get("reasons") or rec.get("reasons") or [])
                rec["observed"] = True
                st["stepResults"][test_id] = rec
                cur_pending = st.get("pendingObserveStep")
                if isinstance(cur_pending, dict) and str(cur_pending.get("executionId") or "") == exec_id:
                    st["pendingObserveStep"] = None

                # 仅在用户判定正常且服务端评估非异常时自动准备下一项；异常直接暂停自动推进
                if kind == "abnormal" or rec["verdict"] in ("fail", "abnormal"):
                    st["halted"] = True
                    st["haltReason"] = "当前步骤已记录异常，已暂停自动推进。建议检查该关节或向老师汇报换机。"
                    self.notify()
                    return

                next_idx = step_idx + 1
                if kind == "normal" and next_idx < len(st.get("steps") or []):
                    self.notify()
                    self._inspection_prepare_step_async(session_id, insp_local_id, next_idx)
                else:
                    self.notify()
                    if (kind == "normal" and next_idx >= len(st.get("steps") or [])
                            and st.get("mode") == "remote"
                            and isinstance(st.get("fleetRobot"), dict)
                            and st["fleetRobot"].get("id")
                            and st.get("inspectionId")):
                        if st.get("reportLoading"):
                            st["reportPendingRefresh"] = True
                            self.notify()
                        else:
                            self.inspection_generate_report(session_id)

            self.ui(apply)

        self.bg(work)

    @Slot(str)
    def inspection_next_step(self, session_id):
        cur = self._get_inspection(session_id)
        if not cur or cur.get("executing") or cur.get("planning"):
            return
        steps = cur.get("steps") or []
        nxt = int(cur.get("currentIndex") or 0) + 1
        if nxt < len(steps):
            cur["halted"] = False
            cur["haltReason"] = ""
            cur["pendingObserveStep"] = None
            self._inspection_prepare_step_async(session_id, cur["id"], nxt)

    @Slot()
    def inspection_cancel_active(self):
        """绑定实际执行中的 serverSessionId + motionPlanId 发起紧急取消；保存取消意图、处理注册竞态并在失败时恢复重试能力。"""
        am = self.s.get("activeInspectionMotion")
        if not isinstance(am, dict) or not am.get("executing"):
            return
        if am.get("canceling"):
            return
        local_sid = str(am.get("localSessionId") or "")
        plan_id = str(am.get("motionPlanId") or "")
        am["cancelRequested"] = True
        am["canceling"] = True
        am["cancelState"] = "cancel_requested"
        ev = self._insp_cancel_events().get(plan_id)
        if ev is not None:
            ev.set()
        cur = self._get_inspection(local_sid)
        if cur:
            cur["autoSimulating"] = False
        self.notify()

        def work():
            last_err = ""
            # 等待执行线程拿到 serverSessionId 或在服务端注册运动（最多约 1.2s），避免启动竞态丢取消
            for attempt in range(8):
                active_now = self.s.get("activeInspectionMotion")
                if not isinstance(active_now, dict) or active_now.get("motionPlanId") != plan_id or not active_now.get("executing"):
                    return
                server_sid = str(active_now.get("serverSessionId") or "")
                if not server_sid:
                    time.sleep(0.12)
                    continue
                try:
                    self.api.post("/api/motion/cancel", {
                        "sessionId": server_sid,
                        "motionPlanId": plan_id,
                    }, timeout=15)
                    return
                except APIError as exc:
                    if exc.status == 409 and exc.code == "NO_ACTIVE_MOTION" and attempt < 7:
                        last_err = exc.message
                        time.sleep(0.15)
                        continue
                    last_err = exc.message
                    break
                except Exception as exc:
                    last_err = str(exc)
                    break

            def restore(msg=last_err):
                active_now = self.s.get("activeInspectionMotion")
                if isinstance(active_now, dict) and active_now.get("motionPlanId") == plan_id and active_now.get("executing"):
                    active_now["canceling"] = False
                    active_now["cancelState"] = "cancel_failed"
                    self.notify()
                    if msg:
                        self.toast("取消请求未确认，可立即重试", msg, "warn")

            self.ui(restore)

        self.bg(work)

    @Slot(str)
    def inspection_generate_report(self, session_id):
        """分阶段生成或更新单机综合验收报告（阶段一软件自检落盘 / 阶段二含运动验收覆盖更新同一份报告）。"""
        cur = self._get_inspection(session_id)
        if not cur or cur.get("reportLoading"):
            return
        fleet_robot = cur.get("fleetRobot")
        if cur.get("mode") != "remote" or not isinstance(fleet_robot, dict) or not fleet_robot.get("id"):
            self.toast("无法生成正式验收报告", "正式验收报告仅针对已登记台账的实机体检生成", "warn")
            return
        robot_id = str(fleet_robot["id"])
        inspection_id = str(cur.get("inspectionId") or "").strip() or None
        stage = "motion" if inspection_id else "static"
        support_mode = str(cur.get("supportMode") or "standing")
        insp_local_id = cur["id"]
        plan_ver = int(cur.get("planVersion") or 0)
        gens = self._insp_gens()
        gen = int(gens.get("report:" + session_id, 0)) + 1
        gens["report:" + session_id] = gen
        cur["reportLoading"] = True
        cur["reportError"] = ""
        self.notify()

        def work():
            rep = None
            err = ""
            try:
                body = {
                    "robotId": robot_id,
                    "supportMode": support_mode,
                }
                if inspection_id:
                    body["inspectionId"] = inspection_id
                rep = self.api.post("/api/fleet/report", body, timeout=60)
            except Exception as exc:
                err = exc.message if isinstance(exc, APIError) else str(exc)

            def apply():
                if int(gens.get("report:" + session_id, 0)) != gen:
                    return
                st = self._get_inspection(session_id)
                cur_insp_id = str(st.get("inspectionId") or "").strip() or None if st else None
                if (not st or st.get("id") != insp_local_id or st.get("mode") != "remote"
                        or int(st.get("planVersion") or 0) != plan_ver
                        or cur_insp_id != inspection_id):
                    return
                st["reportLoading"] = False
                should_followup = bool(st.get("reportPendingRefresh"))
                st["reportPendingRefresh"] = False
                if err:
                    st["reportError"] = err
                    self.notify()
                    self.toast("验收报告生成失败", err, "fail")
                    if should_followup:
                        self.inspection_generate_report(session_id)
                    return
                st["report"] = rep if isinstance(rep, dict) else None
                st["reportStage"] = stage if isinstance(rep, dict) else ""
                if isinstance(rep, dict) and isinstance(rep.get("fleet"), dict):
                    fl = rep["fleet"]
                    if isinstance(fl.get("robots"), list):
                        self.s["fleetRobots"] = [r for r in fl["robots"] if isinstance(r, dict)]
                    if isinstance(fl.get("summary"), dict):
                        self.s["fleetSummary"] = fl["summary"]
                self.notify()
                if hasattr(self, "load_reports"):
                    self.load_reports(True)
                self.toast(
                    "综合验收报告已更新" if stage == "motion" else "软件阶段报告已保存",
                    str((rep or {}).get("overallStatus") or ""),
                    "ok",
                )
                if should_followup:
                    self.inspection_generate_report(session_id)

            self.ui(apply)

        self.bg(work)
