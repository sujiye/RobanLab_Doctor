import threading
from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms
from .shared import RESULT_OVERLAY_KEYS, new_id, merge_run_data


class RunsMixin:
    def _subscribe_run(self, run_id, session_id):
        cancel = threading.Event()
        self._run_cancels[run_id] = cancel

        def work():
            try:
                for event in self.api.run_events(run_id, cancel):
                    self.ui(lambda ev=event: self.apply_run_event(ev, run_id, session_id))
                    if event.get("type") == "run-end":
                        break
            except APIError as e:
                self.ui(lambda m=e.message: self.handle_stream_failure(run_id, m))
            except Exception as e:
                self.ui(lambda m=str(e): self.handle_stream_failure(run_id, m))
            finally:
                self._run_cancels.pop(run_id, None)
        self.bg(work)

    def handle_stream_failure(self, run_id, message):
        run = self.s["runs"].get(run_id)
        if not run or run.get("status") != "running":
            return
        run["status"] = "failed"
        run["error"] = "事件流已断开；请检查本地客户端服务。"
        run["endedAt"] = now_ms()
        self.set_session_status(run.get("sessionLocalID"), "failed")
        self.toast("事件流已断开", message, "fail")
        self.notify()

    def apply_run_event(self, event, run_id, session_id):
        run = self.s["runs"].get(run_id)
        if not run:
            return
        etype = event.get("type")
        if etype == "hello":
            if event.get("demo") is not None:
                run["demo"] = bool(event.get("demo")) or run.get("demo", False)
            if event.get("command"):
                run["command"] = event.get("command")
            title = event.get("taskTitle")
            if title:
                run["label"] = title
        elif etype == "rules":
            run["rules"] = {"path": event.get("path"), "sha256": event.get("sha256"), "loadedAt": event.get("loadedAt")}
        elif etype == "phase":
            pid = event.get("id")
            if pid:
                phases = run["phases"]
                phase = next((p for p in phases if p.get("id") == pid), None)
                if phase is None:
                    phase = {"id": pid, "title": event.get("title") or pid,
                             "label": event.get("label") or event.get("title") or pid,
                             "status": event.get("status") or "start", "ms": None, "error": None}
                    phases.append(phase)
                for k in ("title", "label", "status", "ms", "error"):
                    if event.get(k) is not None:
                        phase[k] = event.get(k)
        elif etype == "log":
            logs = run["logs"]
            logs.append({"id": new_id(), "ts": now_ms(), "level": event.get("level") or "info",
                         "text": str(event.get("text") or "")[:4000]})
            if len(logs) > 900:
                del logs[:len(logs) - 900]
            self.s["runs"][run_id] = run
            self.notify_soon()
            return
        elif etype == "patch":
            data = event.get("data")
            if isinstance(data, dict):
                merge_run_data(run["data"], data)
                self.s["runs"][run_id] = run
                self.register_plan(run, data, session_id)
                self.notify()
                return
        elif etype == "result":
            data = event.get("data")
            run["result"] = data
            if isinstance(data, dict):
                overlay = {k: data.get(k) for k in RESULT_OVERLAY_KEYS if data.get(k) is not None}
                merge_run_data(run["data"], overlay)
                safety = data.get("safety")
                if isinstance(safety, dict) and not run.get("demo"):
                    self.update_plan_safety(session_id, safety)
        elif etype == "fatal":
            run["error"] = event.get("message") or "运行失败"
        elif etype == "run-end":
            run["status"] = "failed" if event.get("ok") is False else "completed"
            run["endedAt"] = now_ms()
            if event.get("error"):
                run["error"] = event.get("error")
            elif event.get("ok") is False and not run.get("error"):
                run["error"] = "运行失败"
            if event.get("exitCode") is not None:
                run["exitCode"] = event.get("exitCode")
            self.s["runs"][run_id] = run
            self.finalize(run_id, session_id)
            return
        self.s["runs"][run_id] = run
        self.notify()

    def register_plan(self, run, data, session_id):
        if run.get("demo") or run.get("confirmed"):
            return
        plans = data.get("plans")
        summary = data.get("planSummary")
        idx = self.session_index(session_id)
        if plans is not None and summary is not None and idx is not None:
            robot = self.s["sessions"][idx].get("robot") or {}
            host = str(robot.get("host") or "")
            plan_obj = {
                "at": now_ms(), "host": host or None, "runID": run.get("id"),
                "plans": plans, "planSummary": summary,
                "recurrences": data.get("recurrences") or [], "safety": data.get("safety"),
            }
            self.s["sessions"][idx]["lastPlan"] = plan_obj
            if host:
                by_host = self.s["sessions"][idx].get("lastPlansByHost")
                if not isinstance(by_host, dict):
                    by_host = {}
                    self.s["sessions"][idx]["lastPlansByHost"] = by_host
                by_host[host] = plan_obj
        elif data.get("safety") is not None:
            self.update_plan_safety(session_id, data.get("safety"))

    def update_plan_safety(self, session_id, safety):
        idx = self.session_index(session_id)
        if idx is None:
            return
        plan = self.s["sessions"][idx].get("lastPlan")
        if plan:
            plan["safety"] = safety

    def finalize(self, run_id, session_id):
        run = self.s["runs"].get(run_id)
        if not run:
            return
        self.set_session_status(session_id, "completed" if run.get("status") == "completed" else "failed")
        action = run.get("action")
        result = run.get("result")
        if action == "visual" and result is not None:
            self.s["diagnosis"]["result"] = result
            self.s["diagnosis"]["runID"] = run.get("id")
        elif action in ("calibration", "calibration-verify") and result is not None:
            self.s["calResult"] = result
        elif action == "joint-identify" and result is not None:
            self.s["identifyResult"] = result
        if self.s.get("pendingApproval"):
            self.s["pendingApproval"] = False
            idx = self.session_index(session_id)
            session = self.s["sessions"][idx] if idx is not None else None
            plan = session.get("lastPlan") if session else None
            if plan and self._plan_fresh(plan) and self._plan_ready(plan) and not self._plan_blocked(plan):
                self.s["approvalForm"] = {"checked": False, "motionAck": False, "stopPlan": ""}
                self.s["sheet"] = "approval"
            else:
                self.toast("计划不可执行", "没有可自动执行的安全计划", "warn")
        if run.get("demo") and run.get("status") == "completed":
            self.toast("演示完成", run.get("label") or "", "ok")
        if hasattr(self, "_on_selfcheck_finished_for_inspection"):
            self._on_selfcheck_finished_for_inspection(session_id, run)
        self.notify()
        self.refresh_status()

    @staticmethod
    def _plan_fresh(plan):
        return bool(plan) and (now_ms() - int(plan.get("at") or 0)) < 20 * 60 * 1000

    @staticmethod
    def _plan_ready(plan):
        return any(p.get("status") == "ready" for p in (plan.get("plans") or []))

    @staticmethod
    def _plan_blocked(plan):
        safety = plan.get("safety") or {}
        return safety.get("approved") is False or bool(safety.get("violations"))

    @Slot(str)
    @Slot(str, str)
    @Slot(str, str, 'QVariant', 'QVariant', str)
    def start_action_run(self, action, mode=None, params=None, approval=None, scenario=None, session_id=None):
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "同一时间只允许一个机器人任务", "warn")
            return
        if session_id:
            idx = self.session_index(session_id)
            session = self.s["sessions"][idx] if idx is not None else None
        else:
            session = self.active_session()
        if not session:
            return
        if action == "demo":
            has_real_context = bool(session.get("robot") or session.get("messages"))
            if not session.get("isDemo") and has_real_context:
                label_title = "相机故障演示" if (scenario or "camera") == "camera" else "本地演示会话"
                session = self.create_session(label_title, inherit_robot=False, is_demo=True)
            else:
                session["isDemo"] = True
                if session.get("title") == "新的诊断会话":
                    session["title"] = "相机故障演示" if (scenario or "camera") == "camera" else "本地演示会话"
                self.s["route"] = "chat"
        needs_robot = action not in ("demo", "visual")
        if needs_robot and not session.get("robot"):
            self.toast("请先连接机器人", "登记地址后才能运行该任务", "warn")
            self.open_connect()
            return
        att = self.s.get("attention") or {}
        if needs_robot and att.get("ok") is not True:
            self.toast("安全配置读取失败", "请刷新状态或联系管理员", "fail")
            return
        sid = session["id"]
        settings = {"concurrency": self.settings.get("concurrency", 3)}

        def work():
            try:
                server_id = self._ensure_server_session_ready(sid)
                body = {
                    "sessionId": server_id, "action": action, "mode": mode,
                    "params": params, "approval": approval, "scenario": scenario,
                    "settings": settings,
                }
                try:
                    response = self.api.post("/api/runs", body)
                except APIError as e:
                    if e.status == 404:
                        idx = self.session_index(sid)
                        if idx is not None:
                            self.s["sessions"][idx]["serverId"] = None
                            self.s["sessions"][idx]["serverConnectKey"] = None
                        server_id = self._ensure_server_session_ready(sid)
                        body["sessionId"] = server_id
                        response = self.api.post("/api/runs", body)
                    else:
                        raise
                run_id = response.get("runId")
                label = response.get("label") or action
                demo = bool(response.get("demo")) if response.get("demo") is not None else action == "demo"

                def apply():
                    run = {
                        "id": run_id, "sessionLocalID": sid, "label": label, "action": action,
                        "command": mode or action, "mode": mode, "demo": demo,
                        "confirmed": bool(approval and approval.get("confirmRepair") is True),
                        "status": "running", "startedAt": now_ms(), "endedAt": None,
                        "phases": [], "logs": [], "data": {}, "result": None,
                        "error": None, "exitCode": None, "rules": None,
                    }
                    self.s["runs"][run_id] = run
                    self.s["currentRunID"] = run_id
                    self.append_to_session(sid, {"type": "run", "runId": run_id})
                    self.set_session_status(sid, "running")
                    if approval and approval.get("confirmRepair") is True:
                        idx = self.session_index(sid)
                        if idx is not None:
                            self.s["sessions"][idx]["lastPlan"] = None
                    self.notify()
                    self._subscribe_run(run_id, sid)
                self.ui(apply)
            except APIError as e:
                self.ui(lambda err=e: self.handle_start_error(err))
            except Exception as e:
                self.ui(lambda err=str(e): self.toast("启动失败", err, "fail"))
        self.bg(work)

    def handle_start_error(self, error):
        code = error.code or ""
        if code.startswith("PLAN_") or code in ("NO_READY_PLAN", "SAFETY_BLOCKED"):
            self.toast("计划不可用", error.message, "warn")
            if self.s.get("pendingApproval"):
                self.s["pendingApproval"] = False
                self.start_action_run("workflow", "plan")
            return
        if code in ("CONFIRM_REQUIRED", "MOTION_APPROVAL_REQUIRED", "STOP_PLAN_REQUIRED"):
            self.toast("确认信息不完整", error.message, "warn")
        else:
            self.toast("启动失败", error.message, "fail")
