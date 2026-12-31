from PySide6.QtCore import Slot
from .shared import new_id


class ApprovalMixin:
    @Slot(str, str, str)
    def approval_field_changed(self, field, value, checked):
        # 兼容 QML 直接调用：field in checked/motionAck/stopPlan
        pass

    @Slot(str, 'QVariant')
    def set_approval_field(self, field, value):
        if field in ("checked", "motionAck", "stopPlan"):
            self.s["approvalForm"][field] = value
            self.notify()

    @Slot()
    def request_approval(self):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("安全配置读取失败", "请刷新状态或联系管理员", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        plan = session.get("lastPlan")
        if plan and self._plan_fresh(plan) and self._plan_ready(plan) and not self._plan_blocked(plan):
            self.s["approvalForm"] = {"checked": False, "motionAck": False, "stopPlan": ""}
            self.s["sheet"] = "approval"
            self.notify()
        else:
            self.s["pendingApproval"] = True
            self.start_action_run("workflow", "plan")

    @Slot()
    def confirm_approval(self):
        plan = (self.active_session() or {}).get("lastPlan")
        if not plan:
            self.s["sheet"] = None
            self.toast("计划已失效", "请重新运行只读计划", "warn")
            return
        if self._plan_blocked(plan):
            self.toast("安全审查未通过", "不能执行该计划", "fail")
            return
        if not self._plan_fresh(plan):
            self.s["sheet"] = None
            self.toast("计划已过期", "请重新运行只读计划", "warn")
            return
        form = self.s.get("approvalForm") or {}
        if not form.get("checked"):
            self.toast("请先勾选确认", "需要明确理解动作与影响", "warn")
            return
        motion = ((plan.get("safety") or {}).get("motionActions") or [])
        if motion:
            if not form.get("motionAck"):
                self.toast("需要逐次运动批准", "该计划包含运动动作", "warn")
                return
            if len(str(form.get("stopPlan") or "").strip()) < 6:
                self.toast("请填写立即停止方式", "至少 6 个字符；关闭客户端或断开 SSH 不算停止", "warn")
                return
        approval = {
            "checked": True, "confirmRepair": True,
            "motionAck": True if motion else None,
            "motionApproved": True if motion else None,
            "stopPlan": form.get("stopPlan") if motion else None,
            "controlApproved": None,
        }
        self.s["sheet"] = None
        self.start_action_run("workflow", "auto", approval=approval)

    @Slot(str, 'QVariant')
    def request_control(self, phase, joint_id=None):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("安全配置读取失败", "请刷新状态或联系管理员", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        self.s["controlChecked"] = False
        self.s["controlRequest"] = {"id": new_id(), "phase": phase, "jointId": joint_id}
        self.s["sheet"] = "control"
        self.notify()

    @Slot()
    def confirm_control(self):
        if not self.s.get("controlChecked"):
            self.toast("请先勾选批准", "控制读需要逐次批准", "warn")
            return
        req = self.s.get("controlRequest") or {}
        self.s["sheet"] = None
        if self.s.get("route") == "diagnosis":
            # 从现场实测结果页批准控制读后，切回对话让用户直接看到读数结果
            self.s["route"] = "chat"
        params = {"phase": req.get("phase") or "baseline"}
        if req.get("jointId") is not None:
            params["jointId"] = req.get("jointId")
        self.start_action_run("joint-identify", params=params, approval={"controlApproved": True})

    @Slot()
    def request_cancel_run(self):
        self.s["sheet"] = "confirmStop"
        self.notify()

    @Slot()
    def cancel_active_run(self):
        self.s["sheet"] = None
        motion_st = self.s.get("motion") or {}
        motion_exec = bool(motion_st.get("executing") or motion_st.get("resetting"))
        run = next((r for r in self.s["runs"].values() if r.get("status") == "running"), None)
        if motion_exec:
            self.motion_cancel()
        if not run:
            self.notify()
            return
        cancel = self._run_cancels.get(run["id"])
        if cancel:
            cancel.set()
        self.toast("已停止本地任务", "如涉及机器人动作，请现场确认状态", "warn")
        self.notify()
        self.bg(lambda rid=run["id"]: self._safe_post(f"/api/runs/{rid}/cancel", {}))

    @Slot()
    def perform_pending_confirmation(self):
        kind = self.s.get("sheet")
        if kind == "confirmStop":
            self.cancel_active_run()
        elif kind == "confirmDisconnect":
            self.disconnect_robot()
        elif kind == "confirmClearKey":
            self.s["sheet"] = None
            self.notify()
            self.clear_model_key()
        elif kind == "confirmResetSettings":
            self.s["sheet"] = None
            self.reset_settings()
        else:
            self.s["sheet"] = None
            self.notify()

    @Slot(str)
    def open_sheet(self, kind):
        if kind != "connect":
            if hasattr(self, "_clear_connect_password"):
                self._clear_connect_password()
            else:
                self._connect_password = ""
            self.s["connectShowPassword"] = False
            self.s["connectAuthHint"] = ""
            self.s["connectMultiMode"] = False
            self.s["connectMode"] = "append_primary"
            self.s["connectHostKeyChallenge"] = None
            self._retry_connect_mode = None
        self.s["sheet"] = kind or None
        self.notify()

    @Slot()
    @Slot(str)
    def close_sheet(self, *_):
        # 关闭任何弹窗都不在界面状态里保留临时 SSH 密码，并清理未消费的连接后意图与多机模式。
        if hasattr(self, "_clear_connect_password"):
            self._clear_connect_password()
        else:
            self._connect_password = ""
        self.s["connectShowPassword"] = False
        self.s["connectAuthHint"] = ""
        self.s["connectMultiMode"] = False
        self.s["connectMode"] = "append_primary"
        self.s["connectHostKeyChallenge"] = None
        self._retry_connect_mode = None
        self._connect_intent = None
        self._pending_live_text = None
        self.s["sheet"] = None
        self.notify()

    @Slot(bool)
    def set_inspector_visible(self, visible):
        self.s["inspectorVisible"] = bool(visible)
        self.notify()

    @Slot('QVariant')
    def set_selected_case(self, item):
        self.s["selectedCase"] = item
        self.notify()
