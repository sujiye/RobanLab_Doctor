import re

from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms


def parse_connect_hosts(text):
    """解析连接输入框：支持空格、逗号、分号与换行分隔的多个 IP/主机名。"""
    raw = str(text or "").replace("\r", "\n")
    out = []
    for part in re.split(r"[\s,，;；]+", raw):
        host = part.strip()
        if host and host not in out:
            out.append(host)
    return out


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


class ConnectionMixin:
    # ------------------------------------------------------------------ 多机辅助
    @staticmethod
    def _session_robots(session):
        if not isinstance(session, dict):
            return []
        robots = session.get("robots")
        if isinstance(robots, list):
            out = [dict(r) for r in robots if isinstance(r, dict)]
            if out:
                return out
        r = session.get("robot")
        return [dict(r)] if isinstance(r, dict) else []

    @staticmethod
    def _robots_key(robots):
        parts = []
        for r in robots or []:
            if not isinstance(r, dict):
                continue
            parts.append("%s|%s|%s|%s|%s" % (
                r.get("host") or "", r.get("user") or "", r.get("port") or "",
                r.get("proxy") or "", r.get("robotId") or r.get("id") or "",
            ))
        return "||".join(parts)

    @staticmethod
    def _merge_robot_list(robots, robot):
        """无服务端 robots 列表时的本地回退：同 host/robotId 原地更新并保留别名，否则追加。"""
        out = []
        replaced = False
        robot = dict(robot or {})
        for r in robots or []:
            if not isinstance(r, dict):
                continue
            same = bool(r.get("host") and r.get("host") == robot.get("host"))
            if not same and robot.get("robotId"):
                same = robot.get("robotId") in (r.get("robotId"), r.get("id"))
            if not same and robot.get("id"):
                same = robot.get("id") in (r.get("robotId"), r.get("id"))
            if same and not replaced:
                merged = dict(robot)
                if not merged.get("alias") and r.get("alias"):
                    merged["alias"] = r.get("alias")
                if not merged.get("robotId"):
                    merged["robotId"] = r.get("robotId") or r.get("id")
                out.append(merged)
                replaced = True
            else:
                out.append(dict(r))
        if not replaced:
            if not robot.get("alias"):
                used = set(str(x.get("alias")) for x in out if x.get("alias"))
                n = 1
                while ("robot-%d" % n) in used:
                    n += 1
                robot["alias"] = "robot-%d" % n
            out.append(robot)
        return out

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
                    cur_session = self.s["sessions"][cur_idx] if cur_idx is not None else session
                    local_robots = self._session_robots(cur_session)
                    server_robots = srv.get("robots") if isinstance(srv.get("robots"), list) and srv.get("robots") else []
                    if not server_robots and isinstance(srv.get("robot"), dict):
                        server_robots = [srv.get("robot")]
                    local_ids = sorted(
                        (str(r.get("host") or ""), str(r.get("port") or "")) for r in local_robots
                    )
                    server_ids = sorted(
                        (str(r.get("host") or ""), str(r.get("port") or "")) for r in server_robots if isinstance(r, dict)
                    )
                    if local_ids and local_ids != server_ids and cur_idx is not None:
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
        robots = self._session_robots(session)
        if robots and server_id:
            key = self._robots_key(robots)
            if session.get("serverConnectKey") != key:
                pwd_map = session.get("sshPasswordsMem") if isinstance(session.get("sshPasswordsMem"), dict) else {}
                mem_pwd = session.get("sshPasswordMem") or ""
                last_session = None
                for pos, robot in enumerate(robots):
                    body = {
                        "sessionId": server_id,
                        "host": robot.get("host"),
                        "user": robot.get("user"),
                        "port": robot.get("port"),
                        "proxy": robot.get("proxy"),
                    }
                    if robot.get("robotId") or robot.get("id"):
                        body["robotId"] = robot.get("robotId") or robot.get("id")
                    # 第一台使用替换语义清掉服务端可能残留的旧会话列表，后续追加。
                    if pos > 0:
                        body["append"] = True
                    host_key = str(robot.get("host") or "")
                    host_pwd = pwd_map.get(host_key)
                    if not host_pwd and pos == 0 and mem_pwd:
                        host_pwd = mem_pwd
                    if host_pwd:
                        body["password"] = host_pwd
                    payload = self.api.post("/api/connect", body)
                    if isinstance(payload, dict) and isinstance(payload.get("session"), dict):
                        last_session = payload.get("session")
                cur_idx = self.session_index(sid)
                if cur_idx is not None:
                    cur_session = self.s["sessions"][cur_idx]
                    if isinstance(last_session, dict):
                        srobots = last_session.get("robots") if isinstance(last_session.get("robots"), list) else None
                        if srobots:
                            cur_session["robots"] = [dict(r) for r in srobots if isinstance(r, dict)]
                            cur_session["robot"] = cur_session["robots"][0] if cur_session["robots"] else None
                        elif isinstance(last_session.get("robot"), dict):
                            cur_session["robot"] = last_session.get("robot")
                            if not cur_session.get("robots"):
                                cur_session["robots"] = [cur_session["robot"]]
                    cur_session["serverConnectKey"] = key
        return server_id or ""

    @Slot()
    def connect_robot(self):
        self._connect_robot_impl(reset_host_key=False)

    def _connect_robot_impl(self, reset_host_key=False):
        if self.s.get("connectBusy"):
            return
        challenge = self.s.get("connectHostKeyChallenge") if isinstance(self.s.get("connectHostKeyChallenge"), dict) else None
        hosts = parse_connect_hosts(self.s.get("connectHost"))
        expected_fp = ""
        if reset_host_key:
            ch_host = str((challenge or {}).get("host") or "").strip()
            if ch_host:
                hosts = [ch_host]
            elif hosts:
                hosts = [hosts[0]]
            expected_fp = str((challenge or {}).get("newFingerprint") or "").strip()
            if not hosts:
                self.toast("缺少新指纹信息", "请重新发起连接获取主机指纹", "warn")
                return
            if not expected_fp:
                self.toast("缺少新指纹信息", "请重新发起连接获取主机指纹", "warn")
                return
        if not hosts:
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
        # 多台主机批量连接时不套用单台台账编号；换机重试使用挑战里记录的编号。
        robot_id = str(self.s.get("connectRobotId") or "").strip() if len(hosts) == 1 else ""
        if reset_host_key and challenge and challenge.get("robotId"):
            robot_id = str(challenge.get("robotId"))
        password = str(self.s.get("connectPassword") or "")
        install_key = bool(self.s.get("connectInstallKey"))
        session = self.active_session()
        if not session:
            return
        sid = session["id"]
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        gen = self._connect_gen
        self.s["connectBusy"] = True
        self.notify()

        def work():
            try:
                server_id = self._ensure_server_session_id(sid)
                session_robots = self._session_robots(session)
                pwd_map = dict(session.get("sshPasswordsMem") or {}) if isinstance(session.get("sshPasswordsMem"), dict) else {}
                if not pwd_map and session.get("sshPasswordMem") and session_robots:
                    legacy_host = str(session_robots[0].get("host") or "")
                    if legacy_host:
                        pwd_map[legacy_host] = session.get("sshPasswordMem")
                successes = []
                errors = []
                challenge_hit = None
                retried_session = False
                for host in hosts:
                    body = {
                        "sessionId": server_id, "host": host, "user": user,
                        "port": port, "proxy": proxy or None, "append": True,
                    }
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
                        try:
                            payload = self.api.post("/api/connect", body)
                        except APIError as e:
                            if e.status == 404 and not e.code and not retried_session:
                                retried_session = True
                                idx = self.session_index(sid)
                                if idx is not None:
                                    self.s["sessions"][idx]["serverId"] = None
                                    self.s["sessions"][idx]["serverConnectKey"] = None
                                server_id = self._ensure_server_session_id(sid)
                                body["sessionId"] = server_id
                                payload = self.api.post("/api/connect", body)
                            else:
                                raise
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
                            challenge_hit = {
                                "code": e.code,
                                "message": e.message,
                                "host": data.get("host") or host,
                                "robotId": data.get("robotId") or robot_id or "",
                                "oldFingerprint": old_display,
                                "newFingerprint": primary_new,
                                "newFingerprintsDisplay": new_display,
                                "canReset": bool(primary_new),
                            }
                            break
                        tail = ""
                        if data.get("stderrTail"):
                            tail = "（" + " / ".join(str(x) for x in data["stderrTail"]) + "）"
                        errors.append("%s: %s%s" % (host, e.message, tail))
                        continue

                    psess = payload.get("session") if isinstance(payload, dict) else None
                    if not isinstance(psess, dict):
                        psess = {}
                    srobots = psess.get("robots") if isinstance(psess.get("robots"), list) else None
                    if srobots:
                        session_robots = [dict(r) for r in srobots if isinstance(r, dict)]
                    else:
                        robot_obj = psess.get("robot") if isinstance(psess.get("robot"), dict) else None
                        if not robot_obj:
                            robot_obj = {
                                "host": host, "user": user, "port": port, "proxy": proxy or None,
                                "connectedAt": now_ms(), "sshOk": True,
                                "authMode": "password_memory" if (password and not install_key) else "key",
                            }
                        robot_obj = dict(robot_obj)
                        if robot_id and not robot_obj.get("robotId"):
                            robot_obj["robotId"] = robot_id
                        session_robots = self._merge_robot_list(session_robots, robot_obj)
                    # 定位该 host 的最终对象，用于更新仅驻留内存的临时密码映射
                    rob_for_host = None
                    for rr in session_robots:
                        if isinstance(rr, dict) and rr.get("host") == host:
                            rob_for_host = rr
                            break
                    if rob_for_host is None and isinstance(psess.get("robot"), dict):
                        rob_for_host = psess.get("robot")
                    key_installed = bool(payload.get("keyInstalled")) if isinstance(payload, dict) else False
                    key_res = payload.get("keyInstallResult") if isinstance(payload, dict) else None
                    auth_mode = (rob_for_host or {}).get("authMode") or ("password_memory" if (password and not install_key) else "key")
                    keep_password = bool(password and auth_mode == "password_memory" and not key_installed
                                         and not (isinstance(key_res, dict) and key_res.get("ok") is True))
                    if keep_password:
                        pwd_map[host] = password
                    else:
                        pwd_map.pop(host, None)
                    successes.append({
                        "host": host, "keyInstalled": key_installed,
                        "keyInstallResult": key_res, "authMode": auth_mode,
                    })

                def done():
                    if gen != getattr(self, "_connect_gen", 0):
                        return
                    idx = self.session_index(sid)
                    if idx is None:
                        self.s["connectBusy"] = False
                        self.notify()
                        return
                    sess = self.s["sessions"][idx]
                    if successes:
                        sess["robots"] = session_robots
                        sess["robot"] = session_robots[0] if session_robots else None
                        sess["serverConnectKey"] = self._robots_key(session_robots)
                        sess["lastPlan"] = None
                        sess["sshPasswordsMem"] = pwd_map
                        primary_host = str((session_robots[0].get("host") if session_robots else "") or "")
                        sess["sshPasswordMem"] = pwd_map.get(primary_host) or None
                        self.s["sessions"][idx] = sess
                    self.s["connectBusy"] = False
                    self.s["connectHostKeyChallenge"] = None
                    if challenge_hit is not None:
                        hosts_now = parse_connect_hosts(self.s.get("connectHost"))
                        if challenge_hit.get("host") in hosts_now:
                            self.s["connectHostKeyChallenge"] = challenge_hit
                            self.notify()
                            self.toast("主机密钥需核对", challenge_hit.get("message") or "", "warn")
                            return
                    if not errors and challenge_hit is None:
                        self.s["connectPassword"] = ""
                        self.s["connectInstallKey"] = False
                        self.s["sheet"] = None
                        if len(successes) == 1:
                            info = successes[0]
                            host_done = info["host"]
                            key_installed = info["keyInstalled"]
                            key_res = info["keyInstallResult"]
                            auth_mode = info["authMode"]
                            if key_installed or (isinstance(key_res, dict) and key_res.get("ok") is True):
                                already = isinstance(key_res, dict) and key_res.get("alreadyInstalled") is True
                                self.toast("SSH 已验证", host_done + (" · 公钥已存在，免密可用" if already else " · 已安装本机公钥，后续可免密连接"), "ok")
                            elif auth_mode == "password_memory":
                                self.toast("SSH 已验证", host_done + " · 临时密码仅驻留进程内存，断开即清除", "ok")
                            elif isinstance(key_res, dict) and key_res.get("error"):
                                self.toast("SSH 已验证（公钥未写入）", f"{host_done} · {key_res.get('error')}", "warn")
                            else:
                                self.toast("SSH 已验证", host_done + " · 免密公钥认证", "ok")
                        else:
                            self.toast("SSH 已验证", "已连接 %d 台机器人：%s" % (
                                len(successes), "、".join(x["host"] for x in successes)), "ok")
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
                        return
                    if errors:
                        title = "部分连接失败" if successes else "连接失败"
                        self.notify()
                        self.toast(title, "；".join(errors), "fail")
                    else:
                        self.notify()
                        if successes:
                            self.refresh_status()

                self.ui(done)
            except APIError as e:
                data = getattr(e, "data", None) if isinstance(getattr(e, "data", None), dict) else {}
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
        """断开当前会话全部机器人。"""
        self._disconnect_robot_impl(None)

    @Slot(str)
    def disconnect_robot_host(self, host):
        """只断开当前会话中指定 host/别名 的机器人，其余连接保持。"""
        self._disconnect_robot_impl(str(host or "").strip() or None)

    def _disconnect_local(self, idx, sid, host):
        sess = self.s["sessions"][idx]
        robots = self._session_robots(sess)
        if host:
            robots = [r for r in robots if r.get("host") != host and r.get("alias") != host]
        else:
            robots = []
        sess["robots"] = robots
        sess["robot"] = robots[0] if robots else None
        sess["lastPlan"] = None
        pwd_map = sess.get("sshPasswordsMem") if isinstance(sess.get("sshPasswordsMem"), dict) else {}
        if host:
            pwd_map = {k: v for k, v in pwd_map.items() if any(str(r.get("host")) == k for r in robots)}
        else:
            pwd_map = {}
        sess["sshPasswordsMem"] = pwd_map
        primary_host = str((robots[0].get("host") if robots else "") or "")
        sess["sshPasswordMem"] = pwd_map.get(primary_host) or None
        sess["serverConnectKey"] = self._robots_key(robots) if robots else None
        self.s["sessions"][idx] = sess
        return robots

    def _disconnect_robot_impl(self, host):
        session = self.active_session()
        if not session:
            return
        sid = session["id"]
        server_id = session.get("serverId")
        self.s["sheet"] = None
        if not server_id:
            idx = self.session_index(sid)
            if idx is not None:
                self._disconnect_local(idx, sid, host)
                self.toast("已断开 " + (host if host else "全部机器人"), "机器人地址与临时密码已从会话内存清除", "ok")
            self.notify()
            return

        self.notify()

        def work():
            try:
                body = {"sessionId": server_id}
                if host:
                    body["host"] = host
                payload = self.api.post("/api/disconnect", body, timeout=15)

                def done():
                    idx = self.session_index(sid)
                    if idx is not None:
                        psess = payload.get("session") if isinstance(payload, dict) else None
                        if isinstance(psess, dict) and isinstance(psess.get("robots"), list):
                            sess = self.s["sessions"][idx]
                            robots = [dict(r) for r in psess["robots"] if isinstance(r, dict)]
                            sess["robots"] = robots
                            sess["robot"] = robots[0] if robots else None
                            sess["lastPlan"] = None
                            pwd_map = sess.get("sshPasswordsMem") if isinstance(sess.get("sshPasswordsMem"), dict) else {}
                            pwd_map = {k: v for k, v in pwd_map.items() if any(str(r.get("host")) == k for r in robots)}
                            sess["sshPasswordsMem"] = pwd_map
                            primary_host = str((robots[0].get("host") if robots else "") or "")
                            sess["sshPasswordMem"] = pwd_map.get(primary_host) or None
                            sess["serverConnectKey"] = self._robots_key(robots) if robots else None
                            self.s["sessions"][idx] = sess
                        else:
                            self._disconnect_local(idx, sid, host)
                    msg_tail = "机器人地址与临时密码已从会话内存清除"
                    self.toast("已断开 " + (host if host else "全部机器人"), msg_tail, "ok")
                    self.notify()
                    self.refresh_status()

                self.ui(done)
            except APIError as e:
                if e.status == 404:
                    def done_gone():
                        idx = self.session_index(sid)
                        if idx is not None:
                            self._disconnect_local(idx, sid, host)
                        self.toast("已断开 " + (host if host else "全部机器人"), "服务端会话已重置，本地连接已清除", "ok")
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
