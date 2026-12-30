"""会话内联活动窗口（render_widget）：快捷回复 / 运动规划 / 实验室台账。"""
from PySide6.QtCore import Slot
from api import APIError
from intents import infer as infer_intent
from .motion import slim_motion_case, slim_motion_registry


WIDGET_KINDS = ("choices", "motion_panel", "fleet_panel", "visual_evidence")
SUPPORT_MODES = ("standing", "suspended", "ground_then_suspended")
WIDGET_KIND_LABELS = {
    "choices": "快捷回复选项",
    "motion_panel": "运动测试规划窗口",
    "fleet_panel": "实验室台账窗口",
    "visual_evidence": "视觉分析卡片",
}


def _norm_joints(raw):
    out = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, bool):
                continue
            try:
                n = int(item)
            except Exception:
                continue
            if 1 <= n <= 22 and n not in out:
                out.append(n)
    return sorted(out)


def _err_text(exc):
    return exc.message if isinstance(exc, APIError) else str(exc)


class ChatWidgetsMixin:
    # ------------------------------------------------------------------ 状态辅助
    def _cw_state(self, widget_id):
        states = self.s.get("chatWidgetStates")
        if not isinstance(states, dict):
            return None
        value = states.get(str(widget_id or ""))
        return value if isinstance(value, dict) else None

    def _cw_gens(self):
        gens = getattr(self, "_cw_generation", None)
        if not isinstance(gens, dict):
            gens = {}
            self._cw_generation = gens
        return gens

    def _cw_init_widget(self, widget):
        """在收到 SSE widget 事件时初始化对应活动窗口的运行时状态（只读规划/台账）。"""
        if not isinstance(widget, dict):
            return
        wid = str(widget.get("id") or "").strip()
        kind = str(widget.get("kind") or "")
        if not wid or kind not in WIDGET_KINDS:
            return
        states = self.s.get("chatWidgetStates")
        if not isinstance(states, dict):
            states = {}
            self.s["chatWidgetStates"] = states
        if wid in states:
            return
        if kind == "motion_panel":
            states[wid] = {
                "kind": kind,
                "joints": _norm_joints(widget.get("disabledJointIds")),
                "supportMode": widget.get("supportMode") if widget.get("supportMode") in SUPPORT_MODES else "ground_then_suspended",
                "testId": str(widget.get("testId") or "").strip(),
                "faultText": str(widget.get("faultText") or "").strip(),
                "plan": None,
                "planning": False,
                "planError": "",
                "casePreview": None,
                "caseLoading": False,
                "caseError": "",
                "applying": False,
            }
            self._ensure_chat_widget_catalog()
            if states[wid]["testId"]:
                self._cw_load_case(wid, states[wid]["testId"])
            self._cw_plan(wid)
        elif kind == "fleet_panel":
            states[wid] = {
                "kind": kind,
                "focusRobotId": str(widget.get("robotId") or "").strip(),
                "fleetSelectedId": str(widget.get("robotId") or "").strip(),
                "fleetLoading": False,
                "fleetError": "",
                "report": None,
                "reportRobotId": "",
                "reportError": "",
                "reportGenerating": False,
                "reportLoading": False,
            }
            self._cw_load_fleet(wid)

    # ------------------------------------------------------------------ 运动目录/用例/方案（只读）
    def _ensure_chat_widget_catalog(self, force=False):
        cat = self.s.get("chatWidgetCatalog")
        if not isinstance(cat, dict):
            cat = {"registry": None, "loading": False, "error": ""}
            self.s["chatWidgetCatalog"] = cat
        if cat.get("loading") or (cat.get("registry") is not None and not force):
            return
        cat["loading"] = True
        cat["error"] = ""
        self.notify()

        def work():
            reg = None
            err = ""
            try:
                reg = slim_motion_registry(self.api.get("/api/motion/registry", timeout=30))
            except Exception as exc:
                err = _err_text(exc)

            def apply():
                cat["loading"] = False
                if reg is not None:
                    cat["registry"] = reg
                    cat["error"] = ""
                else:
                    cat["error"] = err or "加载失败"
                self.notify()

            self.ui(apply)

        self.bg(work)

    def _cw_load_case(self, widget_id, test_id):
        rt = self._cw_state(widget_id)
        if rt is None or not test_id:
            return
        rt["caseLoading"] = True
        rt["caseError"] = ""
        self.notify()

        def work():
            data = None
            err = ""
            try:
                data = slim_motion_case(self.api.get("/api/motion/case", {"id": test_id}, timeout=30))
            except Exception as exc:
                err = _err_text(exc)

            def apply():
                st = self._cw_state(widget_id)
                if st is None or st.get("testId") != test_id:
                    return
                st["caseLoading"] = False
                if data is not None:
                    st["casePreview"] = data
                    st["caseError"] = ""
                else:
                    st["casePreview"] = None
                    st["caseError"] = err or "读取失败"
                self.notify()

            self.ui(apply)

        self.bg(work)

    def _cw_plan(self, widget_id):
        rt = self._cw_state(widget_id)
        if rt is None:
            return
        wid = str(widget_id)
        gens = self._cw_gens()
        gen = int(gens.get("plan:" + wid, 0)) + 1
        gens["plan:" + wid] = gen
        joints = _norm_joints(rt.get("joints"))
        mode = rt.get("supportMode") if rt.get("supportMode") in SUPPORT_MODES else "ground_then_suspended"
        rt["planning"] = True
        rt["planError"] = ""
        self.notify()

        def work():
            plan = None
            err = ""
            try:
                session = self.active_session()
                sid = self._ensure_server_session_ready(session["id"]) if session else None
                plan = self.api.post("/api/motion/plan-suite", {
                    "sessionId": sid,
                    "disabledJointIds": joints,
                    "supportMode": mode,
                    "includeHead": True,
                    "includeArms": True,
                    "includeLegs": True,
                }, timeout=60)
            except Exception as exc:
                err = _err_text(exc)

            def apply():
                if int(gens.get("plan:" + wid, 0)) != gen:
                    return
                st = self._cw_state(wid)
                if st is None:
                    return
                st["planning"] = False
                if isinstance(plan, dict):
                    st["plan"] = plan
                    st["planError"] = ""
                    steps = plan.get("steps") if isinstance(plan.get("steps"), list) else []
                    if not st.get("testId") and steps:
                        first = str((steps[0] or {}).get("testId") or "").strip()
                        if first:
                            st["testId"] = first
                            self._cw_load_case(wid, first)
                else:
                    st["planError"] = err or "生成方案失败"
                self.notify()

            self.ui(apply)

        self.bg(work)

    @Slot(str, int)
    def chat_widget_toggle_joint(self, widget_id, joint_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "motion_panel":
            return
        try:
            jid = int(joint_id)
        except Exception:
            return
        if not (1 <= jid <= 22):
            return
        joints = list(rt.get("joints") or [])
        if jid in joints:
            joints.remove(jid)
        else:
            joints.append(jid)
        rt["joints"] = sorted(set(joints))
        self.notify()
        self._cw_plan(str(widget_id))

    @Slot(str)
    def chat_widget_clear_joints(self, widget_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "motion_panel":
            return
        if not (rt.get("joints") or []):
            return
        rt["joints"] = []
        self.notify()
        self._cw_plan(str(widget_id))

    @Slot(str, str)
    def chat_widget_set_support(self, widget_id, mode):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "motion_panel":
            return
        if mode not in SUPPORT_MODES or rt.get("supportMode") == mode:
            return
        rt["supportMode"] = mode
        self.notify()
        self._cw_plan(str(widget_id))

    @Slot(str, str)
    def chat_widget_set_case(self, widget_id, test_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "motion_panel":
            return
        tid = str(test_id or "").strip()
        if not tid or rt.get("testId") == tid:
            return
        rt["testId"] = tid
        rt["casePreview"] = None
        rt["caseError"] = ""
        self.notify()
        self._cw_load_case(str(widget_id), tid)

    @Slot(str)
    def chat_widget_refresh_plan(self, widget_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "motion_panel":
            return
        self._ensure_chat_widget_catalog()
        if rt.get("casePreview") is None and rt.get("testId"):
            self._cw_load_case(str(widget_id), rt.get("testId"))
        self._cw_plan(str(widget_id))

    @Slot(str)
    def chat_widget_apply_motion(self, widget_id):
        """把活动窗口选好的隔离关节 / 支撑工况 / 用例填入运动测试页（不确认、不执行）。"""
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "motion_panel":
            return
        m = self._motion()
        if m.get("executing") or m.get("preparing"):
            self.toast("当前有运动测试进行中", "请先等待完成或取消后再填入", "warn")
            return
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前任务结束", "warn")
            return
        if m.get("mode") == "debug_remote":
            self.set_motion_ui("mode", "simulate")
        mode = rt.get("supportMode") if rt.get("supportMode") in SUPPORT_MODES else "ground_then_suspended"
        m["supportMode"] = mode
        fault_text = str(rt.get("faultText") or "").strip()
        if fault_text:
            m["faultText"] = fault_text[:1000]
        m["selectedJoints"] = _norm_joints(rt.get("joints"))
        m["faultDraft"] = None
        m["confirmation"] = None
        m["plan"] = None
        m["planError"] = None
        m["executeError"] = None
        m["cancelState"] = None
        self._invalidate_prepared(m)
        test_id = str(rt.get("testId") or "").strip()
        self.navigate("motion")
        if test_id:
            self.motion_select_case(test_id)
        self.motion_plan_suite()
        self.notify()
        self.toast("已填入运动测试页", "请核对左侧 3D 预演后再运行", "ok")

    @Slot(str)
    def chat_widget_open_motion(self, widget_id):
        rt = self._cw_state(widget_id)
        m = self._motion()
        self.navigate("motion")
        if m.get("executing") or m.get("preparing"):
            self.toast("当前有运动测试进行中", "暂不切换动作或模式", "warn")
            self.notify()
            return
        if m.get("mode") == "debug_remote":
            self.set_motion_ui("mode", "simulate")
        test_id = str((rt or {}).get("testId") or "").strip()
        if test_id:
            self.motion_select_case(test_id)
        self.notify()

    # ------------------------------------------------------------------ 快捷回复
    @Slot(str)
    def chat_widget_send_choice(self, text):
        trimmed = str(text or "").strip()
        if not trimmed:
            return
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前运行结束", "warn")
            return
        if self.s.get("modelBusy"):
            self.toast("模型正在回复", "请等回复结束或先停止", "warn")
            return
        if getattr(self, "_live_connecting", False):
            self.toast("正在验证机器人连接", "请稍候", "warn")
            return
        sid = self.s.get("activeSessionID")
        if not sid:
            return
        self.append_to_session(sid, {"type": "user", "text": trimmed})
        self.rename_session_if_default(sid, trimmed)
        self.notify()
        ms = self.s.get("modelStatus") or {}
        if ms.get("configured"):
            self.send_model_chat(trimmed)
        else:
            self.handle_intent(infer_intent(trimmed))

    # ------------------------------------------------------------------ 实验室台账（只读总览 + 验收报告）
    def _cw_load_fleet(self, widget_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "fleet_panel":
            return
        if rt.get("fleetLoading"):
            return
        rt["fleetLoading"] = True
        rt["fleetError"] = ""
        self.notify()

        def work():
            data = None
            err = ""
            try:
                data = self.api.get("/api/fleet", timeout=30)
            except Exception as exc:
                err = _err_text(exc)

            def apply():
                st = self._cw_state(widget_id)
                if st is None:
                    return
                st["fleetLoading"] = False
                if isinstance(data, dict):
                    robots = [r for r in (data.get("robots") or []) if isinstance(r, dict)]
                    self.s["fleetRobots"] = robots
                    summary = data.get("summary")
                    self.s["fleetSummary"] = summary if isinstance(summary, dict) else {}
                    ids = [str(r.get("id") or "") for r in robots]
                    sel = str(st.get("fleetSelectedId") or "")
                    if sel not in ids:
                        focus = str(st.get("focusRobotId") or "")
                        if focus in ids:
                            sel = focus
                        elif ids:
                            sel = ids[0]
                        else:
                            sel = ""
                        st["fleetSelectedId"] = sel
                    st["fleetError"] = ""
                    self.notify()
                    if sel:
                        self._cw_fleet_load_report(widget_id, sel)
                else:
                    st["fleetError"] = err or "台账读取失败"
                    self.notify()

            self.ui(apply)

        self.bg(work)

    def _cw_fleet_load_report(self, widget_id, robot_id):
        st = self._cw_state(widget_id)
        if st is None or not robot_id:
            return
        robots = self.s.get("fleetRobots") or []
        robot = next((r for r in robots if isinstance(r, dict) and str(r.get("id") or "") == robot_id), None)
        lm = robot.get("lastMotion") if isinstance(robot, dict) and isinstance(robot.get("lastMotion"), dict) else None
        if not (lm and lm.get("reportPath")):
            if st.get("reportRobotId") and st.get("reportRobotId") != robot_id:
                st["report"] = None
                st["reportRobotId"] = ""
                st["reportError"] = ""
            self.notify()
            return
        if st.get("reportRobotId") == robot_id and st.get("report") is not None:
            return
        st["reportLoading"] = True
        self.notify()

        def work():
            rep = None
            err = ""
            try:
                rep = self.api.get("/api/fleet/report", {"robotId": robot_id}, timeout=30)
            except APIError as exc:
                if exc.status != 404:
                    err = exc.message
            except Exception as exc:
                err = str(exc)

            def apply():
                stt = self._cw_state(widget_id)
                if stt is None or stt.get("fleetSelectedId") != robot_id:
                    return
                stt["reportLoading"] = False
                if isinstance(rep, dict):
                    stt["report"] = rep
                    stt["reportRobotId"] = robot_id
                    stt["reportError"] = ""
                elif err:
                    stt["reportError"] = err
                else:
                    stt["report"] = None
                    stt["reportRobotId"] = ""
                    stt["reportError"] = ""
                self.notify()

            self.ui(apply)

        self.bg(work)

    @Slot(str)
    def chat_widget_fleet_refresh(self, widget_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "fleet_panel":
            return
        self._cw_load_fleet(widget_id)

    @Slot(str, str)
    def chat_widget_fleet_select(self, widget_id, robot_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "fleet_panel":
            return
        rid = str(robot_id or "").strip()
        if not rid:
            return
        rt["fleetSelectedId"] = rid
        rt["reportError"] = ""
        if rt.get("reportRobotId") and rt.get("reportRobotId") != rid:
            rt["report"] = None
            rt["reportRobotId"] = ""
        self.notify()
        self._cw_fleet_load_report(widget_id, rid)

    @Slot(str, str)
    def chat_widget_fleet_report(self, widget_id, robot_id):
        rt = self._cw_state(widget_id)
        if rt is None or rt.get("kind") != "fleet_panel":
            return
        rid = str(robot_id or "").strip()
        if not rid or rt.get("reportGenerating"):
            return
        wid = str(widget_id)
        gens = self._cw_gens()
        gen = int(gens.get("report:" + wid, 0)) + 1
        gens["report:" + wid] = gen
        rt["reportGenerating"] = True
        rt["reportError"] = ""
        self.notify()

        def work():
            rep = None
            fleet = None
            err = ""
            try:
                rep = self.api.post("/api/fleet/report", {"robotId": rid}, timeout=60)
                try:
                    fleet = self.api.get("/api/fleet", timeout=30)
                except Exception:
                    fleet = None
            except Exception as exc:
                err = _err_text(exc)

            def apply():
                if int(gens.get("report:" + wid, 0)) != gen:
                    return
                st = self._cw_state(wid)
                if st is None:
                    return
                st["reportGenerating"] = False
                if isinstance(fleet, dict):
                    robots = [r for r in (fleet.get("robots") or []) if isinstance(r, dict)]
                    self.s["fleetRobots"] = robots
                    summary = fleet.get("summary")
                    self.s["fleetSummary"] = summary if isinstance(summary, dict) else {}
                if isinstance(rep, dict):
                    st["report"] = rep
                    st["reportRobotId"] = rid
                    st["reportError"] = ""
                    if not st.get("fleetSelectedId"):
                        st["fleetSelectedId"] = rid
                else:
                    st["reportError"] = err or "生成失败"
                self.notify()

            self.ui(apply)

        self.bg(work)

    @Slot(str)
    def chat_widget_open_fleet(self, robot_id):
        rid = str(robot_id or "").strip()
        robots = self.s.get("fleetRobots") or []
        if rid and not any(isinstance(r, dict) and str(r.get("id") or "") == rid for r in robots):
            rid = ""
        self.s["fleetFocusRobotId"] = rid
        self.s["fleetOpenRequest"] = int(self.s.get("fleetOpenRequest") or 0) + 1
        self.navigate("fleet")
        self.notify()

    @Slot()
    def chat_widget_consume_fleet_open(self):
        self.s["fleetOpenRequest"] = 0
        self.s["fleetFocusRobotId"] = ""

    # ------------------------------------------------------------------ 视觉分析卡片联动
    @Slot(str)
    def chat_widget_visual_motion(self, test_id):
        m = self._motion()
        self.navigate("motion")
        if m.get("executing") or m.get("preparing"):
            self.toast("当前有运动测试进行中", "暂不切换动作或模式", "warn")
            self.notify()
            return
        if m.get("mode") == "debug_remote":
            self.set_motion_ui("mode", "simulate")
        tid = str(test_id or "").strip()
        if tid:
            self.motion_select_case(tid)
        self.notify()

    @Slot()
    def chat_widget_visual_selfcheck(self):
        session = self.active_session()
        if not (session and session.get("robot")):
            self.open_connect(pending_intent={"kind": "workflow", "mode": "selfcheck", "requiresRobot": True})
            return
        self.start_action_run("workflow", "selfcheck")
