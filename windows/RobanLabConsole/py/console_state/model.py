import threading
import uuid
from PySide6.QtCore import Slot
from api import APIError


class ModelMixin:
    @Slot(str, str, str)
    def save_model_config(self, api_key, base_url, model):
        if self.s.get("modelSaving"):
            return
        self.s["modelSaving"] = True
        self.notify()

        def work():
            try:
                body = {"baseUrl": (base_url or "").strip(), "model": (model or "").strip()}
                if api_key:
                    body["apiKey"] = api_key
                payload = self.api.post("/api/model/config", body)
                def done():
                    self.s["modelSaving"] = False
                    if payload.get("model"):
                        self.s["modelStatus"] = payload["model"]
                    self.notify()
                    self.toast("模型配置已保存", "API Key 只保存在本地服务进程内存", "ok")
                    self._test_model_async()
                self.ui(done)
            except APIError as e:
                self.ui(lambda err=e.message: (self.s.__setitem__("modelSaving", False), self.notify(),
                                               self.toast("保存失败", err, "fail")))
        self.bg(work)

    def _test_model_async(self):
        def work():
            try:
                payload = self.api.post("/api/model/test", {})
                def done():
                    self.s["modelTest"] = payload.get("test")
                    if payload.get("model"):
                        self.s["modelStatus"] = payload["model"]
                    self.notify()
                    test = payload.get("test") or {}
                    latency = int(float(test.get("latencyMs") or 0))
                    self.toast("连通成功", f"{test.get('provider') or ''} {test.get('model') or ''} · {latency} ms", "ok")
                self.ui(done)
            except APIError as e:
                tail = ""
                data = getattr(e, "data", None)
                if isinstance(data, dict) and data.get("stderrTail"):
                    tail = ""
                def fail(msg=e.message):
                    self.s["modelTest"] = {"ok": False, "error": msg}
                    self.notify()
                    self.toast("连通失败", msg, "fail")
                self.ui(fail)
        self.bg(work)

    @Slot()
    def test_model_connection(self):
        self._test_model_async()

    def _clear_model_key_async(self):
        def work():
            try:
                payload = self.api.post("/api/model/clear", {})
                def done():
                    if payload.get("model"):
                        self.s["modelStatus"] = payload["model"]
                    self.s["modelTest"] = None
                    self.notify()
                    self.toast("内存密钥已清除", "如设置了环境变量密钥会回退到环境变量", "ok")
                self.ui(done)
            except APIError as e:
                self.ui(lambda err=e.message: self.toast("清除失败", err, "fail"))
        self.bg(work)

    @Slot()
    def clear_model_key(self):
        self._clear_model_key_async()

    def _session_for_model(self, session_id=None):
        if session_id:
            idx = self.session_index(session_id)
            return self.s["sessions"][idx] if idx is not None else None
        return self.active_session()

    def _update_model_message(self, message_id, fn, session_id=None):
        target = self._session_for_model(session_id)
        sessions = [target] if target else list(self.s.get("sessions") or [])
        for session in sessions:
            for item in session.get("messages", []):
                if item.get("type") == "model":
                    msg = item.get("message") or {}
                    if msg.get("id") == message_id:
                        fn(msg)
                        return

    def _build_model_history(self, fallback_text, session_id=None):
        session = self._session_for_model(session_id)
        items = []
        if session:
            for item in session.get("messages", []):
                if item.get("type") == "user":
                    clean = str(item.get("text") or "").strip()
                    atts = item.get("attachments") if isinstance(item.get("attachments"), list) else []
                    if atts:
                        names = [str(a.get("name") or "现场图") for a in atts if isinstance(a, dict)]
                        tag = f"[已附带 {len(atts)} 张现场图：" + "、".join(names[:6]) + "]"
                        clean = (clean + "\n" + tag) if clean else tag
                    if clean:
                        items.append({"role": "user", "content": self._redact_ips(clean)[:6000]})
                elif item.get("type") == "model":
                    msg = item.get("message") or {}
                    clean = str(msg.get("text") or "").strip()
                    widgets = msg.get("widgets") if isinstance(msg.get("widgets"), list) else []
                    if widgets:
                        kinds = []
                        for w in widgets:
                            if isinstance(w, dict):
                                label = {
                                    "choices": "快捷回复选项",
                                    "motion_panel": "运动测试规划窗口",
                                    "fleet_panel": "实验室台账窗口",
                                    "visual_evidence": "视觉分析卡片",
                                }.get(w.get("kind"), "活动窗口")
                                if label not in kinds:
                                    kinds.append(label)
                        if kinds:
                            note = "[已向用户展示活动窗口：" + "、".join(kinds) + "]"
                            clean = (clean + "\n" + note) if clean else note
                    if clean and not msg.get("error"):
                        items.append({"role": "assistant", "content": clean[:6000]})
        if len(items) > 16:
            items = items[-16:]
        while items and items[0].get("role") != "user":
            items.pop(0)
        if not items or items[-1].get("role") != "user":
            items.append({"role": "user", "content": self._redact_ips(fallback_text or "")[:6000]})
        return items

    def _latest_completed_run(self, session_id=None):
        aid = session_id or self.s.get("activeSessionID")
        vals = [
            r for r in self.s["runs"].values()
            if r.get("sessionLocalID") == aid and r.get("status") == "completed" and not r.get("demo")
        ]
        if not vals:
            return None
        return max(vals, key=lambda r: r.get("startedAt") or 0)

    def _build_model_context(self, session_id=None):
        ctx = {"attention_ok": (self.s.get("attention") or {}).get("ok") is True}
        sha = (self.s.get("attention") or {}).get("sha256")
        if sha:
            ctx["attention_sha256"] = sha
        session = self._session_for_model(session_id)
        ctx["connected"] = bool(session and session.get("robot"))
        ms = self.s.get("modelStatus") or {}
        if ms.get("model"):
            ctx["model"] = ms["model"]
        # 本客户端支持模型在回答中嵌入交互活动窗口（render_widget）。
        ctx["supportsWidgets"] = True
        run = self._latest_completed_run(session_id=session_id)
        if run:
            data = run.get("result") or run.get("data") or {}
            probe = data.get("probe") or {}
            if probe.get("robotModel"):
                ctx["robotModel"] = probe["robotModel"]
            if probe.get("bodyhubState"):
                ctx["bodyhubState"] = probe["bodyhubState"]
            ctx["lastRun"] = {"label": run.get("label"), "status": run.get("status"), "action": run.get("action")}
        return ctx

    @Slot(str)
    def send_model_chat(self, text, attachments=None, session_id=None):
        ms = self.s.get("modelStatus") or {}
        if not ms.get("configured"):
            self.s["sheet"] = "model"
            self.notify()
            return
        if self.s.get("modelBusy"):
            self.toast("模型正在回复", "请等上一轮结束或先停止", "warn")
            return
        session = self._session_for_model(session_id)
        if not session:
            return
        sid = session["id"]
        clean_atts = []
        if isinstance(attachments, list):
            for att in attachments[:6]:
                if isinstance(att, dict) and att.get("path"):
                    clean_atts.append({
                        "path": str(att.get("path")),
                        "name": str(att.get("name") or "现场图"),
                        "mime": str(att.get("mime") or "image/png"),
                    })
        msg_id = str(uuid.uuid4())
        message = {"id": msg_id, "text": "", "thinking": "", "tools": [], "widgets": [],
                   "proposal": None, "notices": [], "error": None, "streaming": True}
        self.append_to_session(sid, {"type": "model", "message": message})
        self.s["modelBusy"] = True
        self.notify()
        history = self._build_model_history(text, session_id=sid)
        context = self._build_model_context(session_id=sid)
        if clean_atts:
            context["turnImageCount"] = len(clean_atts)
        cancel = threading.Event()
        self._chat_cancel = cancel
        holder = {}
        self._chat_holder = holder

        def work():
            try:
                server_session_id = None
                try:
                    server_session_id = self._ensure_server_session_ready(sid)
                except Exception:
                    server_session_id = None
                body = {"sessionId": server_session_id, "messages": history, "context": context}
                if clean_atts:
                    body["attachments"] = clean_atts
                for event in self.api.chat(body, cancel, holder):
                    self.ui(lambda ev=event: self.apply_chat(ev, msg_id, session_id=sid))
                    if event.get("type") == "done":
                        break
            except Exception as e:
                if not cancel.is_set():
                    self.ui(lambda err=str(e): self._update_model_message(msg_id, lambda m: m.__setitem__("error", err), session_id=sid))
            def finish():
                self._update_model_message(msg_id, lambda m: m.__setitem__("streaming", False), session_id=sid)
                self.s["modelBusy"] = False
                self._chat_cancel = None
                self._chat_holder = {}
                self.notify()
            self.ui(finish)
        self.bg(work)

    @Slot()
    def stop_model_chat(self):
        cancel = self._chat_cancel
        if cancel:
            cancel.set()
        resp = self._chat_holder.get("resp")
        if resp is not None:
            try:
                resp.close()
            except Exception:
                pass
        self._chat_cancel = None
        self.s["modelBusy"] = False

        def mark():
            # 标记当前流式消息为已停止
            session = self.active_session()
            if session:
                for item in session.get("messages", []):
                    if item.get("type") == "model":
                        msg = item.get("message") or {}
                        if msg.get("streaming"):
                            msg.setdefault("notices", []).append("已停止（模型没有执行任何机器人动作）")
                            msg["streaming"] = False
            self.notify()
        mark()

    def apply_chat(self, event, message_id, session_id=None):
        etype = event.get("type")
        if etype == "delta":
            self._update_model_message(message_id, lambda m: m.__setitem__("text", (m.get("text") or "") + (event.get("text") or "")), session_id=session_id)
            # 流式 token 到达很快：数据立即写入，但通知合并限频，避免 UI 线程逐 token 重排。
            self.notify_soon()
            return
        if etype == "thinking":
            self._update_model_message(message_id, lambda m: m.__setitem__("thinking", (m.get("thinking") or "") + (event.get("text") or "")), session_id=session_id)
            self.notify_soon()
            return
        if etype == "tool_start":
            def add(m):
                m.setdefault("tools", []).append({
                    "name": event.get("name") or "tool",
                    "label": event.get("label") or event.get("name") or "工具",
                    "ok": None, "summary": None,
                })
            self._update_model_message(message_id, add, session_id=session_id)
        elif etype == "tool_done":
            def done(m):
                tools = m.setdefault("tools", [])
                for i in range(len(tools) - 1, -1, -1):
                    if tools[i].get("name") == (event.get("name") or "") and tools[i].get("ok") is None:
                        tools[i]["ok"] = event.get("ok")
                        tools[i]["summary"] = event.get("summary")
                        break
            self._update_model_message(message_id, done, session_id=session_id)
        elif etype == "widget":
            widget = event.get("widget")
            if isinstance(widget, dict) and str(widget.get("kind") or "") in ("choices", "motion_panel", "fleet_panel", "visual_evidence"):
                wid = str(widget.get("id") or "").strip()
                if wid:
                    snapshot = dict(widget)
                    def add_widget(m):
                        lst = m.setdefault("widgets", [])
                        if not any(isinstance(w, dict) and w.get("id") == wid for w in lst):
                            lst.append(snapshot)
                    self._update_model_message(message_id, add_widget, session_id=session_id)
                    init = getattr(self, "_cw_init_widget", None)
                    if callable(init):
                        init(snapshot)
        elif etype == "proposal":
            params = event.get("params") or {}
            desc = params.get("description") if isinstance(params, dict) else None
            target_path = params.get("targetPath") if isinstance(params, dict) else None
            edits = params.get("edits") if isinstance(params, dict) else None
            cmd = params.get("command") if isinstance(params, dict) else None
            def prop(m):
                params_obj = params if isinstance(params, dict) else {}
                resolved = params_obj.get("resolvedJointIds")
                m["proposal"] = {
                    "action": event.get("action") or "", "label": event.get("label"),
                    "button": event.get("button"), "safe": event.get("safe"),
                    "reason": event.get("reason"), "description": desc,
                    "targetPath": target_path, "edits": edits, "command": cmd,
                    "planId": params_obj.get("planId"),
                    "mode": params_obj.get("mode"),
                    "robot": params_obj.get("robot"),
                    "taskMode": params_obj.get("taskMode"),
                    "instruction": params_obj.get("instruction"),
                    "testId": params_obj.get("testId"),
                    "params": params_obj,
                    "text": params_obj.get("text"),
                    "resolvedJointIds": resolved if isinstance(resolved, list) else [],
                    "supportMode": params_obj.get("supportMode"),
                    "draftId": params_obj.get("draftId"),
                }
            self._update_model_message(message_id, prop, session_id=session_id)
        elif etype == "notice":
            self._update_model_message(message_id, lambda m: m.setdefault("notices", []).append(event.get("text") or ""), session_id=session_id)
        elif etype == "error":
            self._update_model_message(message_id, lambda m: m.__setitem__("error", event.get("message") or "模型调用失败"), session_id=session_id)
        elif etype == "done":
            self._update_model_message(message_id, lambda m: m.__setitem__("streaming", False), session_id=session_id)
            self.s["modelBusy"] = False
        self.notify()

    @Slot('QVariant')
    def run_proposal(self, proposal):
        if not isinstance(proposal, dict):
            return
        action = proposal.get("action")
        if action == "selfcheck":
            self.start_action_run("workflow", "selfcheck")
        elif action == "plan":
            self.start_action_run("workflow", "plan")
        elif action == "auto_dry_run":
            self.start_action_run("workflow", "auto")
        elif action == "repair_confirm":
            self.request_approval()
        elif action == "code_repair":
            self.open_code_repair(proposal)
        elif action == "exec_confirm":
            self.open_exec_confirm(proposal)
        elif action == "calibration":
            self.go_calibration("calibrate")
        elif action == "identify":
            self.go_calibration("identify")
        elif action == "visual_diagnosis":
            desc = str(proposal.get("description") or "").strip()
            if desc:
                self.set_composer_text(desc)
            self.open_composer_image_picker()
        elif action == "demo":
            self.start_action_run("demo", scenario="camera")
        elif action == "motion_test":
            params = proposal.get("params") if isinstance(proposal.get("params"), dict) else proposal
            m = self._motion()
            self.navigate("motion")
            if m.get("executing") or m.get("preparing"):
                self.toast("当前有运动测试运行中", "请先等待完成或取消后再应用提案", "warn")
                return
            mode = params.get("mode") or proposal.get("mode")
            if mode in ("simulate", "remote"):
                self.set_motion_ui("mode", mode)
            elif m.get("mode") == "debug_remote":
                self.set_motion_ui("mode", "simulate")
            test_id = params.get("testId") or proposal.get("testId")
            if test_id:
                self.motion_select_case(str(test_id))
            self.notify()
        elif action == "motion_fault_review":
            params = proposal.get("params") if isinstance(proposal.get("params"), dict) else proposal
            m = self._motion()
            self.navigate("motion")
            if m.get("executing") or m.get("preparing"):
                self.toast("当前有运动测试运行中", "请先等待完成或取消后再应用故障申报", "warn")
                return
            if m.get("mode") == "debug_remote":
                self.set_motion_ui("mode", "simulate")
            support = params.get("supportMode") or proposal.get("supportMode")
            if support in ("standing", "suspended", "ground_then_suspended"):
                m["supportMode"] = support
            text = params.get("text") or proposal.get("text")
            if text:
                m["faultText"] = str(text)[:500]
            raw_ids = params.get("resolvedJointIds")
            if raw_ids is None:
                raw_ids = proposal.get("resolvedJointIds")
            if isinstance(raw_ids, list):
                ids = set()
                for x in raw_ids:
                    try:
                        n = int(x)
                    except Exception:
                        continue
                    if 1 <= n <= 22:
                        ids.add(n)
                m["selectedJoints"] = sorted(ids)
            self._invalidate_prepared(m)
            draft_id = params.get("draftId") or proposal.get("draftId")
            if draft_id:
                self.motion_load_draft(str(draft_id))
            elif text:
                self.motion_parse_faults()
            self.notify()
        elif action == "connect_robot":
            self.open_connect()
        elif action == "open_kb":
            self.navigate("kb")
        elif action == "open_reports":
            self.navigate("reports")
        elif action == "open_safety":
            self.navigate("safety")
        elif action == "fleet_manage":
            self.chat_widget_open_fleet("")
