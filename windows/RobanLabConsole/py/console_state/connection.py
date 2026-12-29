from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms


class ConnectionMixin:
    @Slot()
    @Slot(str)
    def open_connect(self, host=None, pending_intent=None):
        if host:
            self.s["connectHost"] = str(host).strip()
        self._connect_intent = pending_intent
        if not self.s.get("connectUser"):
            self.s["connectUser"] = self.settings.get("sshUser", "lemon")
        if not self.s.get("connectPort"):
            self.s["connectPort"] = str(self.settings.get("sshPort", 22))
        # 临时密码只用于本次连接尝试：每次打开弹窗都清空；不写设置/磁盘。
        self.s["connectPassword"] = ""
        self.s["connectInstallKey"] = False
        self.s["connectAck"] = False
        self.s["connectBusy"] = False
        self.s["sheet"] = "connect"
        self.notify()

    def _ensure_server_session_id(self, sid):
        """创建或校验服务端会话：服务端重启/空闲过期后内存会话清空，旧 id 会让后续请求失败。"""
        idx = self.session_index(sid)
        if idx is None:
            raise APIError("本地会话不存在")
        session = self.s["sessions"][idx]
        existing = session.get("serverId")
        if existing:
            try:
                payload = self.api.get(f"/api/sessions/{existing}", timeout=10)
                srv = payload.get("session") if isinstance(payload, dict) else None
                if srv:
                    robot = session.get("robot")
                    srobot = srv.get("robot")
                    if robot and (not srobot or srobot.get("host") != robot.get("host")
                                  or srobot.get("port") != robot.get("port")):
                        session["serverConnectKey"] = None
                else:
                    session["serverId"] = None
                    session["serverConnectKey"] = None
                    existing = None
            except APIError as e:
                if e.status == 404:
                    session["serverId"] = None
                    session["serverConnectKey"] = None
                    existing = None
                # 校验本身网络失败时不强制重建，保留原 id 让实际请求返回真实错误。
            except Exception:
                pass
        if not existing:
            created = self.api.post("/api/sessions", {"title": session.get("title")})
            server = created.get("session") if isinstance(created, dict) else None
            if not server:
                raise APIError("服务端未返回会话")
            session["serverId"] = server.get("id")
            session["serverConnectKey"] = None
            self.s["sessions"][idx] = session
        return self.s["sessions"][idx].get("serverId") or ""

    def _ensure_server_session_ready(self, sid):
        server_id = self._ensure_server_session_id(sid)
        idx = self.session_index(sid)
        session = self.s["sessions"][idx]
        robot = session.get("robot")
        if robot and server_id:
            key = f"{robot.get('host')}|{robot.get('user')}|{robot.get('port')}|{robot.get('proxy') or ''}"
            if session.get("serverConnectKey") != key:
                body = {
                    "sessionId": server_id, "host": robot.get("host"),
                    "user": robot.get("user"), "port": robot.get("port"),
                    "proxy": robot.get("proxy"),
                }
                # 密码认证的会话：服务端会话过期重建时，用本客户端进程内存中的临时密码重连（不落盘）。
                mem_pwd = session.get("sshPasswordMem") or ""
                if mem_pwd:
                    body["password"] = mem_pwd
                payload = self.api.post("/api/connect", body)
                srobot = (payload.get("session") or {}).get("robot") if isinstance(payload, dict) else None
                if srobot:
                    session["robot"] = srobot
                session["serverConnectKey"] = key
        self.s["sessions"][idx] = session
        return server_id or ""

    @Slot()
    def connect_robot(self):
        if self.s.get("connectBusy"):
            return
        host = str(self.s.get("connectHost") or "").strip()
        if not host:
            self.toast("请填写机器人 IP", "", "warn")
            return
        if not self.s.get("connectAck"):
            self.toast("请先勾选确认", "需要确认 IP 是机器人当前地址", "warn")
            return
        user = str(self.s.get("connectUser") or "").strip() or self.settings.get("sshUser", "lemon")
        try:
            port = int(str(self.s.get("connectPort") or "").strip() or self.settings.get("sshPort", 22))
        except Exception:
            port = -1
        if port < 1 or port > 65535:
            self.toast("SSH 端口不合法", "", "warn")
            return
        proxy = str(self.s.get("connectProxy") or "").strip()
        password = str(self.s.get("connectPassword") or "")
        install_key = bool(self.s.get("connectInstallKey")) and bool(password)
        session = self.active_session()
        if not session:
            return
        sid = session["id"]
        self.s["connectBusy"] = True
        self.notify()

        def work():
            try:
                server_id = self._ensure_server_session_id(sid)
                body = {"sessionId": server_id, "host": host, "user": user,
                        "port": port, "proxy": proxy or None}
                if password:
                    body["password"] = password
                    if install_key:
                        body["installKey"] = True
                try:
                    payload = self.api.post("/api/connect", body)
                except APIError as e:
                    if e.status == 404 and not e.code:
                        # 服务端重启或会话过期：重建一次服务端会话后再连接。
                        idx = self.session_index(sid)
                        if idx is not None:
                            self.s["sessions"][idx]["serverId"] = None
                            self.s["sessions"][idx]["serverConnectKey"] = None
                        server_id = self._ensure_server_session_id(sid)
                        body["sessionId"] = server_id
                        payload = self.api.post("/api/connect", body)
                    else:
                        raise
                def done():
                    idx = self.session_index(sid)
                    if idx is None:
                        self.s["connectBusy"] = False
                        self.notify()
                        return
                    sess = self.s["sessions"][idx]
                    robot = (payload.get("session") or {}).get("robot") if isinstance(payload, dict) else None
                    if not robot:
                        robot = {"host": host, "user": user, "port": port,
                                 "proxy": proxy or None, "connectedAt": now_ms(), "sshOk": True,
                                 "authMode": "password_memory" if (password and not install_key) else "key"}
                    sess["robot"] = robot
                    sess["serverConnectKey"] = f"{host}|{user}|{port}|{proxy}"
                    sess["lastPlan"] = None
                    # 仅在本客户端进程内存中保留临时密码用于服务端会话重建；安装公钥后不再需要密码。
                    sess["sshPasswordMem"] = password if (password and not install_key) else None
                    self.s["sessions"][idx] = sess
                    self.s["connectBusy"] = False
                    self.s["connectPassword"] = ""
                    self.s["connectInstallKey"] = False
                    self.s["sheet"] = None
                    if password and install_key:
                        self.toast("SSH 已验证", host + " · 已安装公钥，下次可免密连接", "ok")
                    elif password:
                        self.toast("SSH 已验证", host + " · 密码仅保存在内存，断开即清除", "ok")
                    else:
                        self.toast("SSH 已验证", host, "ok")
                    self.notify()
                    self.refresh_status()
                    live = self._pending_live_text
                    self._pending_live_text = None
                    if live:
                        self._launch_live_run(sid, live)
                        return
                    intent = self._connect_intent
                    self._connect_intent = None
                    if intent:
                        self.handle_intent(intent)
                self.ui(done)
            except APIError as e:
                tail = ""
                data = getattr(e, "data", None)
                if isinstance(data, dict) and data.get("stderrTail"):
                    tail = "（" + " / ".join(str(x) for x in data["stderrTail"]) + "）"
                msg = e.message + tail
                def fail(m=msg):
                    self.s["connectBusy"] = False
                    self.notify()
                    self.toast("连接失败", m, "fail")
                self.ui(fail)
            except Exception as e:
                self.ui(lambda err=str(e): (self.s.__setitem__("connectBusy", False),
                                            self.notify(), self.toast("连接失败", err, "fail")))
        self.bg(work)

    @Slot()
    def request_disconnect(self):
        self.s["sheet"] = "confirmDisconnect"
        self.notify()

    @Slot()
    def disconnect_robot(self):
        session = self.active_session()
        if not session:
            return
        sid = session["id"]
        server_id = session.get("serverId")
        idx = self.session_index(sid)
        if idx is not None:
            self.s["sessions"][idx]["robot"] = None
            self.s["sessions"][idx]["lastPlan"] = None
            self.s["sessions"][idx]["serverConnectKey"] = None
            self.s["sessions"][idx]["sshPasswordMem"] = None
        self.s["sheet"] = None
        self.toast("已断开", "机器人地址与临时密码已从会话内存清除", "ok")
        self.notify()
        if server_id:
            self.bg(lambda: self._safe_post("/api/disconnect", {"sessionId": server_id}))

    def _safe_post(self, path, body=None):
        try:
            return self.api.post(path, body or {})
        except Exception:
            return None
