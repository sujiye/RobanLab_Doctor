from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms


class ConnectionMixin:
    @Slot()
    @Slot(str)
    def open_connect(self, host=None, pending_intent=None):
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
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
        self.s["connectHostKeyChallenge"] = None
        self.s["sheet"] = "connect"
        self.notify()

        def load_fleet():
            try:
                data = self.api.get("/api/fleet", timeout=10)
                robots = data.get("robots") if isinstance(data, dict) else []
                if isinstance(robots, list):
                    self.ui(lambda r=robots: (self.s.__setitem__("fleetRobots", r), self.notify()))
            except Exception:
                pass

        self.bg(load_fleet)

    @Slot(str)
    def select_connect_fleet_robot(self, robot_id):
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        rid = str(robot_id or "").strip()
        self.s["connectBusy"] = False
        self.s["connectHostKeyChallenge"] = None
        # 切换目标设备时清除旧临时密码、确认勾选和安装公钥勾选，防止跨设备误用凭据与授权
        self.s["connectPassword"] = ""
        self.s["connectAck"] = False
        self.s["connectInstallKey"] = False
        if not rid:
            self.s["connectRobotId"] = ""
            self.notify()
            return
        robots = self.s.get("fleetRobots") or []
        found = next((r for r in robots if isinstance(r, dict) and r.get("id") == rid), None)
        if found:
            self.s["connectRobotId"] = rid
            if found.get("host"):
                self.s["connectHost"] = str(found["host"])
            if found.get("user"):
                self.s["connectUser"] = str(found["user"])
            if found.get("port"):
                self.s["connectPort"] = str(found["port"])
            self.s["connectProxy"] = str(found.get("proxy") or "")
        else:
            self.s["connectRobotId"] = rid
        self.notify()

    @Slot()
    def dismiss_host_key_challenge(self):
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        self.s["connectHostKeyChallenge"] = None
        self.notify()

    @Slot()
    def confirm_reset_host_key(self):
        self._connect_robot_impl(reset_host_key=True)

    def _ensure_server_session_id(self, sid):
        """创建或校验服务端会话：服务端重启/空闲过期后内存会话清空，旧 id 会让后续请求失败。"""
        idx = self.session_index(sid)
        if idx is None:
            raise APIError("本地会话不存在")
        session = self.s["sessions"][idx]
        existing = session.get("serverId")
        title = session.get("title")
        robot_snap = dict(session.get("robot")) if isinstance(session.get("robot"), dict) else None
        if existing:
            try:
                payload = self.api.get(f"/api/sessions/{existing}", timeout=10)
                srv = payload.get("session") if isinstance(payload, dict) else None
                cur_idx = self.session_index(sid)
                if srv:
                    srobot = srv.get("robot")
                    if robot_snap and (not srobot or srobot.get("host") != robot_snap.get("host")
                                       or srobot.get("port") != robot_snap.get("port")):
                        if cur_idx is not None:
                            self.s["sessions"][cur_idx]["serverConnectKey"] = None
                else:
                    if cur_idx is not None:
                        self.s["sessions"][cur_idx]["serverId"] = None
                        self.s["sessions"][cur_idx]["serverConnectKey"] = None
                    existing = None
            except APIError as e:
                if e.status == 404:
                    cur_idx = self.session_index(sid)
                    if cur_idx is not None:
                        self.s["sessions"][cur_idx]["serverId"] = None
                        self.s["sessions"][cur_idx]["serverConnectKey"] = None
                    existing = None
                # 校验本身网络失败时不强制重建，保留原 id 让实际请求返回真实错误。
            except Exception:
                pass
        if not existing:
            created = self.api.post("/api/sessions", {"title": title})
            server = created.get("session") if isinstance(created, dict) else None
            if not server:
                raise APIError("服务端未返回会话")
            new_id = server.get("id") or ""
            cur_idx = self.session_index(sid)
            if cur_idx is not None:
                self.s["sessions"][cur_idx]["serverId"] = new_id
                self.s["sessions"][cur_idx]["serverConnectKey"] = None
            return new_id
        return existing or ""

    def _ensure_server_session_ready(self, sid):
        server_id = self._ensure_server_session_id(sid)
        idx = self.session_index(sid)
        if idx is None:
            return server_id or ""
        session = self.s["sessions"][idx]
        robot = dict(session.get("robot")) if isinstance(session.get("robot"), dict) else None
        cur_connect_key = session.get("serverConnectKey")
        mem_pwd = session.get("sshPasswordMem") or ""
        if robot and server_id:
            key = f"{robot.get('host')}|{robot.get('user')}|{robot.get('port')}|{robot.get('proxy') or ''}|{robot.get('robotId') or ''}"
            if cur_connect_key != key:
                body = {
                    "sessionId": server_id, "host": robot.get("host"),
                    "user": robot.get("user"), "port": robot.get("port"),
                    "proxy": robot.get("proxy"),
                }
                if robot.get("robotId"):
                    body["robotId"] = robot.get("robotId")
                # 密码认证的会话：服务端会话过期重建时，用本客户端进程内存中的临时密码重连（不落盘）。
                if mem_pwd:
                    body["password"] = mem_pwd
                payload = self.api.post("/api/connect", body)
                srobot = (payload.get("session") or {}).get("robot") if isinstance(payload, dict) else None
                cur_idx = self.session_index(sid)
                if cur_idx is not None:
                    if srobot:
                        self.s["sessions"][cur_idx]["robot"] = srobot
                    self.s["sessions"][cur_idx]["serverConnectKey"] = key
        return server_id or ""

    @Slot()
    def connect_robot(self):
        self._connect_robot_impl(reset_host_key=False)

    def _connect_robot_impl(self, reset_host_key=False):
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
        robot_id = str(self.s.get("connectRobotId") or "").strip()
        password = str(self.s.get("connectPassword") or "")
        install_key = bool(self.s.get("connectInstallKey"))
        challenge = self.s.get("connectHostKeyChallenge") if isinstance(self.s.get("connectHostKeyChallenge"), dict) else None
        expected_fp = ""
        if reset_host_key:
            expected_fp = str((challenge or {}).get("newFingerprint") or "").strip()
            if not expected_fp:
                self.toast("缺少新指纹信息", "请重新发起连接获取主机指纹", "warn")
                return
        session = self.active_session()
        if not session:
            return
        sid = session["id"]
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        gen = self._connect_gen
        self.s["connectBusy"] = True
        self.notify()

        def _extract_fingerprints(raw_list, fallback_single=""):
            out = []
            if isinstance(raw_list, list):
                for item in raw_list:
                    if isinstance(item, dict) and item.get("fingerprint"):
                        fp = str(item["fingerprint"]).strip()
                        kt = str(item.get("keyType") or "").strip()
                        out.append({"fingerprint": fp, "keyType": kt})
                    elif isinstance(item, str) and item.strip():
                        out.append({"fingerprint": item.strip(), "keyType": ""})
            if not out and fallback_single:
                out.append({"fingerprint": str(fallback_single).strip(), "keyType": ""})
            return out

        def work():
            try:
                server_id = self._ensure_server_session_id(sid)
                body = {"sessionId": server_id, "host": host, "user": user,
                        "port": port, "proxy": proxy or None}
                if robot_id:
                    body["robotId"] = robot_id
                if password:
                    body["password"] = password
                if install_key:
                    body["installKey"] = True
                if reset_host_key and expected_fp:
                    body["resetHostKey"] = True
                    body["expectedFingerprint"] = expected_fp
                try:
                    payload = self.api.post("/api/connect", body)
                except APIError as e:
                    if e.status == 404 and not e.code:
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
                    if gen != getattr(self, "_connect_gen", 0):
                        return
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
                    if robot_id and not robot.get("robotId"):
                        robot["robotId"] = robot_id
                    sess["robot"] = robot
                    sess["serverConnectKey"] = f"{host}|{user}|{port}|{proxy}|{robot.get('robotId') or ''}"
                    sess["lastPlan"] = None
                    # 仅在本客户端进程内存中保留临时密码用于服务端会话重建；免密公钥或已安装公钥后不保留密码。
                    key_installed = bool(payload.get("keyInstalled")) if isinstance(payload, dict) else False
                    auth_mode = robot.get("authMode") or ""
                    sess["sshPasswordMem"] = password if (password and auth_mode == "password_memory" and not key_installed) else None
                    self.s["sessions"][idx] = sess
                    self.s["connectBusy"] = False
                    self.s["connectPassword"] = ""
                    self.s["connectInstallKey"] = False
                    self.s["connectHostKeyChallenge"] = None
                    self.s["sheet"] = None
                    key_res = payload.get("keyInstallResult") if isinstance(payload, dict) else None
                    if key_installed or (isinstance(key_res, dict) and key_res.get("ok") is True):
                        already = isinstance(key_res, dict) and key_res.get("alreadyInstalled") is True
                        self.toast("SSH 已验证", host + (" · 公钥已存在，免密可用" if already else " · 已安装本机公钥，后续可免密连接"), "ok")
                    elif auth_mode == "password_memory":
                        self.toast("SSH 已验证", host + " · 临时密码仅驻留进程内存，断开即清除", "ok")
                    elif isinstance(key_res, dict) and key_res.get("error"):
                        self.toast("SSH 已验证（公钥未写入）", f"{host} · {key_res.get('error')}", "warn")
                    else:
                        self.toast("SSH 已验证", host + " · 免密公钥认证", "ok")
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
                data = getattr(e, "data", None) if isinstance(getattr(e, "data", None), dict) else {}
                if e.status == 409 and e.code in ("SSH_HOST_KEY_CHANGED", "SSH_HOST_KEY_UNVERIFIED"):
                    hk = data.get("hostKey") if isinstance(data.get("hostKey"), dict) else {}
                    old_fps = _extract_fingerprints(
                        data.get("oldFingerprints") or hk.get("oldFingerprints"),
                        hk.get("recordedFingerprint") or data.get("recordedFingerprint") or hk.get("oldFingerprint") or "",
                    )
                    new_fps = _extract_fingerprints(
                        data.get("newFingerprints") or hk.get("newFingerprints"),
                        hk.get("currentFingerprint") or data.get("currentFingerprint") or hk.get("newFingerprint") or "",
                    )
                    old_display = " / ".join(x["fingerprint"] for x in old_fps)
                    new_display = " / ".join(x["fingerprint"] for x in new_fps)
                    primary_new = new_fps[0]["fingerprint"] if new_fps else ""
                    challenge_info = {
                        "code": e.code,
                        "message": e.message,
                        "host": data.get("host") or host,
                        "robotId": data.get("robotId") or robot_id or "",
                        "oldFingerprint": old_display,
                        "newFingerprint": primary_new,
                        "newFingerprintsDisplay": new_display,
                        "canReset": bool(primary_new),
                    }

                    def on_challenge(ch=challenge_info, msg=e.message):
                        if gen != getattr(self, "_connect_gen", 0):
                            return
                        if str(self.s.get("connectHost") or "").strip() != host:
                            return
                        self.s["connectBusy"] = False
                        self.s["connectHostKeyChallenge"] = ch
                        self.notify()
                        self.toast("主机密钥需核对", msg, "warn")

                    self.ui(on_challenge)
                    return

                tail = ""
                if isinstance(data, dict) and data.get("stderrTail"):
                    tail = "（" + " / ".join(str(x) for x in data["stderrTail"]) + "）"
                msg = e.message + tail

                def fail(m=msg):
                    if gen != getattr(self, "_connect_gen", 0):
                        return
                    self.s["connectBusy"] = False
                    self.notify()
                    self.toast("连接失败", m, "fail")

                self.ui(fail)
            except Exception as e:
                err_str = str(e)
                def fail_exc(err=err_str):
                    if gen != getattr(self, "_connect_gen", 0):
                        return
                    self.s["connectBusy"] = False
                    self.notify()
                    self.toast("连接失败", err, "fail")
                self.ui(fail_exc)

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
        self.s["sheet"] = None
        if not server_id:
            idx = self.session_index(sid)
            if idx is not None:
                self.s["sessions"][idx]["robot"] = None
                self.s["sessions"][idx]["lastPlan"] = None
                self.s["sessions"][idx]["serverConnectKey"] = None
                self.s["sessions"][idx]["sshPasswordMem"] = None
            self.toast("已断开", "机器人地址与临时密码已从会话内存清除", "ok")
            self.notify()
            return

        self.notify()

        def work():
            try:
                self.api.post("/api/disconnect", {"sessionId": server_id}, timeout=15)

                def done():
                    idx = self.session_index(sid)
                    if idx is not None:
                        self.s["sessions"][idx]["robot"] = None
                        self.s["sessions"][idx]["lastPlan"] = None
                        self.s["sessions"][idx]["serverConnectKey"] = None
                        self.s["sessions"][idx]["sshPasswordMem"] = None
                    self.toast("已断开", "机器人地址与临时密码已从会话内存清除", "ok")
                    self.notify()
                    self.refresh_status()

                self.ui(done)
            except APIError as e:
                if e.status == 404:
                    def done_gone():
                        idx = self.session_index(sid)
                        if idx is not None:
                            self.s["sessions"][idx]["robot"] = None
                            self.s["sessions"][idx]["lastPlan"] = None
                            self.s["sessions"][idx]["serverConnectKey"] = None
                            self.s["sessions"][idx]["sshPasswordMem"] = None
                        self.toast("已断开", "已断开机器人连接", "ok")
                        self.notify()

                    self.ui(done_gone)
                    return

                msg = e.message

                def fail(m=msg):
                    self.toast("当前无法断开", m, "warn")
                    self.notify()

                self.ui(fail)
            except Exception as e:
                msg = str(e)
                self.ui(lambda m=msg: (self.toast("断开失败", m, "fail"), self.notify()))

        self.bg(work)

    def _safe_post(self, path, body=None):
        try:
            return self.api.post(path, body or {})
        except Exception:
            return None
