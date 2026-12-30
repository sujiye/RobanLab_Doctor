import re
from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms
from intents import strip_ipv4


class LiveDiagnosisMixin:
    @staticmethod
    def _redact_ips(text):
        return re.sub(
            r"(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})(?![\d.])",
            "[REDACTED_IP]", str(text or ""),
        )

    @Slot(str, str)
    def _begin_live_diagnosis(self, text, ip=None):
        clean = strip_ipv4(text).strip() or "用户描述了机器人问题"
        session = self.active_session()
        if not session:
            return
        sid = session["id"]
        robot = session.get("robot")
        if ip and (not robot or robot.get("host") != ip):
            self._connect_for_live(sid, ip, clean)
            return
        if not robot:
            self._pending_live_text = clean
            self.append_note(
                "检测到故障描述。要自动连接并发出实测指令，请在消息里附上机器人当前 IP"
                "（例如：192.0.2.10 右臂抬不起来），或在这个弹窗里填写当前 IP 并勾选确认；"
                "SSH 验证通过后会自动开始现场实测（只读指令）。"
            )
            self.notify()
            self.open_connect()
            return
        self._launch_live_run(sid, clean)

    def _connect_for_live(self, sid, ip, clean, then_model=False):
        if self._live_connecting:
            self.toast("正在连接机器人", "SSH 验证完成后会自动开始现场实测", "warn")
            return
        valid = re.match(r"^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$", str(ip or ""))
        if not valid:
            self.append_note("消息里的机器人地址格式不合法，未自动连接。")
            self.notify()
            return
        self._live_connecting = True
        self.append_note(
            "已从当前消息识别机器人地址，正在验证 SSH 连接；验证通过后会按你的描述自动发出"
            "针对性的只读实测指令（不运动、不改扭矩、不重启节点）。"
        )
        self.notify()
        user = self.settings.get("sshUser", "lemon") or "lemon"
        try:
            port = int(self.settings.get("sshPort", 22) or 22)
        except Exception:
            port = 22

        def work():
            try:
                server_id = self._ensure_server_session_ready(sid)
                payload = self.api.post("/api/connect", {
                    "sessionId": server_id, "host": ip, "user": user,
                    "port": port, "proxy": None,
                })

                def done():
                    self._live_connecting = False
                    idx = self.session_index(sid)
                    if idx is None:
                        return
                    sess = self.s["sessions"][idx]
                    psess = payload.get("session") if isinstance(payload, dict) else {}
                    psess = psess if isinstance(psess, dict) else {}
                    robot = psess.get("robot")
                    robots = psess.get("robots") if isinstance(psess.get("robots"), list) else None
                    if not robot:
                        robot = {"host": ip, "user": user, "port": port,
                                 "proxy": None, "connectedAt": now_ms(), "sshOk": True}
                    if not robots or not isinstance(robots, list):
                        robots = [robot]
                    sess["robots"] = [dict(r) for r in robots if isinstance(r, dict)]
                    sess["robot"] = sess["robots"][0] if sess["robots"] else robot
                    sess["serverConnectKey"] = self._robots_key(sess["robots"])
                    sess["lastPlan"] = None
                    sess["sshPasswordMem"] = None
                    sess["sshPasswordsMem"] = {}
                    self.s["sessions"][idx] = sess
                    self.toast("SSH 已验证", ip, "ok")
                    self.notify()
                    self.refresh_status()
                    if then_model:
                        self.send_model_chat(clean)
                    else:
                        self._launch_live_run(sid, clean)

                self.ui(done)
            except APIError as e:
                tail = ""
                data = getattr(e, "data", None)
                if isinstance(data, dict) and data.get("stderrTail"):
                    tail = "（" + " / ".join(str(x) for x in data["stderrTail"]) + "）"
                msg = e.message + tail

                def fail(m=msg):
                    self._live_connecting = False
                    self.append_note("自动连接失败：" + self._redact_ips(m) +
                                     "。请检查机器人电源/网络后重试，或在消息里重新附上当前 IP。")
                    self.toast("连接失败", m, "fail")
                    self.notify()

                self.ui(fail)
            except Exception as e:
                err = str(e)

                def fail2(m=err):
                    self._live_connecting = False
                    self.append_note("自动连接失败：" + self._redact_ips(m))
                    self.toast("连接失败", m, "fail")
                    self.notify()

                self.ui(fail2)

        self.bg(work)

    def _launch_live_run(self, sid, clean):
        idx = self.session_index(sid)
        sess = self.s["sessions"][idx] if idx is not None else None
        if not sess or not sess.get("robot"):
            self.append_note("尚未连接机器人，无法执行现场实测。")
            self.notify()
            return
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.append_note("ATTENTION 不可读取，已阻止现场实测。")
            self.notify()
            return
        self.s["diagnosis"]["description"] = clean
        self.s["route"] = "chat"
        self.s["activeSessionID"] = sid
        self.append_note("开始现场实测：" + clean[:120] + "（只发只读指令；运动/重启/卸力不会自动执行）")
        self.notify()
        self.start_action_run("visual", params={"description": clean})
