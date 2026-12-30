from PySide6.QtCore import Slot
from api import APIError
from .shared import to_py


class CommandsMixin:
    def _exec_state(self):
        ec = self.s.get("execConfirm")
        if not isinstance(ec, dict):
            ec = self._empty_exec_confirm()
            self.s["execConfirm"] = ec
        return ec

    @Slot('QVariant')
    def open_exec_confirm(self, proposal):
        proposal = to_py(proposal)
        if not isinstance(proposal, dict):
            return
        command = str(proposal.get("command") or "").strip()
        if not command:
            params = proposal.get("params")
            if isinstance(params, dict):
                command = str(params.get("command") or "").strip()
        if not command:
            self.toast("缺少命令", "动作卡没有给出要执行的 command", "warn")
            return
        self._exec_confirm_gen += 1
        ec = self._exec_state()
        ec.update({
            "command": command,
            "reason": str(proposal.get("reason") or ""),
            "risk": [], "ack": False, "busy": False, "done": False,
            "result": None, "error": None,
        })
        self.s["sheet"] = "execConfirm"
        self.notify()

    @Slot(bool)
    def set_exec_ack(self, value):
        ec = self._exec_state()
        if ec.get("busy") or ec.get("done"):
            return
        ec["ack"] = bool(value)
        self.notify()

    @Slot()
    def confirm_exec_command(self):
        ec = self._exec_state()
        if ec.get("busy") or ec.get("done"):
            return
        if ec.get("ack") is not True:
            self.toast("请先勾选确认", "需要你明确批准这一次高危命令", "warn")
            return
        command = str(ec.get("command") or "").strip()
        if not command:
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            ec["error"] = "当前会话尚未连接机器人，无法执行命令。"
            self.notify()
            return
        sid = session["id"]
        gen = self._exec_confirm_gen
        ec["busy"] = True
        ec["error"] = None
        self.notify()

        def work():
            try:
                server_id = self._ensure_server_session_ready(sid)
                payload = self.api.post("/api/robot/exec", {
                    "sessionId": server_id, "command": command, "confirm": True,
                }, timeout=120)

                def done():
                    if gen != self._exec_confirm_gen:
                        return
                    target = self._exec_state()
                    target["busy"] = False
                    target["done"] = True
                    out = payload.get("exec") if isinstance(payload, dict) else None
                    target["result"] = out if isinstance(out, dict) else {"ok": True}
                    try:
                        code = target["result"].get("exitCode")
                        body = str(target["result"].get("stdout") or target["result"].get("stderr") or "").strip()
                        excerpt = self._redact_ips(body[:900]) if body else "（无输出）"
                        self.append_note("高危命令已由用户批准执行（exit=%s）：\n%s" % (code, excerpt))
                    except Exception:
                        pass
                    self.toast("高危命令已执行", "用户已批准本次执行", "ok")
                    self.notify()

                self.ui(done)
            except APIError as e:
                msg = self._redact_ips(e.message + (("：" + str(e.code)) if e.code else ""))

                def fail(m=msg):
                    if gen != self._exec_confirm_gen:
                        return
                    target = self._exec_state()
                    target["busy"] = False
                    target["error"] = m
                    self.notify()
                    self.toast("命令执行失败", m, "fail")

                self.ui(fail)
            except Exception as e:
                msg = self._redact_ips(str(e))

                def fail2(m=msg):
                    if gen != self._exec_confirm_gen:
                        return
                    target = self._exec_state()
                    target["busy"] = False
                    target["error"] = m
                    self.notify()
                    self.toast("命令执行失败", m, "fail")

                self.ui(fail2)

        self.bg(work)
