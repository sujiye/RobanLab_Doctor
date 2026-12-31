import re

from PySide6.QtCore import Slot
from api import APIError
from formatting import now_ms

_AUTH_ERR_RE = re.compile(
    r"permission denied|认证失败|no supported authentication|authentication fail|too many authentication failures|publickey",
    re.I,
)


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


def _is_auth_failure(err, data):
    if isinstance(data, dict) and data.get("authFailed") is True:
        return True
    if getattr(err, "code", None) in (
        "SSH_HOST_KEY_CHANGED", "SSH_HOST_KEY_MISMATCH",
        "SSH_HOST_KEY_UNVERIFIED", "EXPECTED_FINGERPRINT_REQUIRED",
    ):
        return False
    tail = " ".join(str(x) for x in (data.get("stderrTail") or [])) if isinstance(data, dict) else ""
    text = "%s %s" % (getattr(err, "message", "") or "", tail)
    return bool(_AUTH_ERR_RE.search(text))


class ConnectionMixin:
    # ------------------------------------------------------------------ 密码隔离
    @Slot(str)
    def set_connect_password(self, value):
        """临时 SSH 密码仅保存在 Python 私有属性中，严禁进入 stateStore.data 快照。"""
        self._connect_password = str(value or "")

    def _clear_connect_password(self):
        self._connect_password = ""
        self.s["connectPasswordClearToken"] = int(self.s.get("connectPasswordClearToken") or 0) + 1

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

    # ------------------------------------------------------------------ 最近设备记录
    def _remember_recent_robot_ids(self, robot_ids, set_last=True):
        ids = [str(x or "").strip() for x in (robot_ids or []) if str(x or "").strip()]
        if not ids:
            return
        cur = [str(x or "").strip() for x in (self.settings.get("recentRobotIds") or []) if str(x or "").strip()]
        merged = []
        for rid in ids + cur:
            if rid and rid not in merged:
                merged.append(rid[:40])
            if len(merged) >= 12:
                break
        self.settings["recentRobotIds"] = merged
        hidden = [str(x or "").strip() for x in (self.settings.get("hiddenRecentIds") or []) if str(x or "").strip()]
        self.settings["hiddenRecentIds"] = [x for x in hidden if x not in ids]
        if set_last or not str(self.settings.get("lastRobotId") or "").strip():
            self.settings["lastRobotId"] = ids[0][:40]
        self.settings["lastDisconnectedByUser"] = False
        if hasattr(self, "_save_settings"):
            self._save_settings()

    def _forget_recent_robot_id(self, robot_id):
        rid = str(robot_id or "").strip()
        if not rid:
            return
        cur = [str(x or "").strip() for x in (self.settings.get("recentRobotIds") or []) if str(x or "").strip()]
        next_ids = [x for x in cur if x != rid]
        self.settings["recentRobotIds"] = next_ids
        if self.settings.get("lastRobotId") == rid:
            self.settings["lastRobotId"] = next_ids[0] if next_ids else ""
        if hasattr(self, "_save_settings"):
            self._save_settings()

    def _sync_last_robot_after_disconnect(self, remaining_robots):
        if not remaining_robots:
            self.settings["lastDisconnectedByUser"] = True
            if hasattr(self, "_save_settings"):
                self._save_settings()
            return
        primary = remaining_robots[0] if isinstance(remaining_robots[0], dict) else {}
        primary_id = str(primary.get("id") or primary.get("robotId") or "").strip()
        rem_ids = [
            str(r.get("id") or r.get("robotId") or "").strip()
            for r in remaining_robots if isinstance(r, dict)
        ]
        rem_ids = [x for x in rem_ids if x]
        next_last = primary_id or (rem_ids[0] if rem_ids else "")
        last_id = str(self.settings.get("lastRobotId") or "").strip()
        if next_last and last_id != next_last:
            self.settings["lastRobotId"] = next_last[:40]
            if hasattr(self, "_save_settings"):
                self._save_settings()
        elif last_id and last_id not in rem_ids:
            self.settings["lastRobotId"] = ""
            self.settings["lastDisconnectedByUser"] = True
            if hasattr(self, "_save_settings"):
                self._save_settings()

    @staticmethod
    def _sync_session_last_plan(sess):
        if not isinstance(sess, dict):
            return
        primary = sess.get("robot") if isinstance(sess.get("robot"), dict) else None
        primary_host = str((primary or {}).get("host") or "")
        by_host = sess.get("lastPlansByHost") if isinstance(sess.get("lastPlansByHost"), dict) else None
        if not primary_host:
            sess["lastPlan"] = None
            return
        if by_host is not None:
            sess["lastPlan"] = by_host.get(primary_host)
            return
        cur = sess.get("lastPlan") if isinstance(sess.get("lastPlan"), dict) else None
        sess["lastPlan"] = cur if (cur and str(cur.get("host") or "") == primary_host) else None

    def _on_primary_robot_changed(self, sid, prev_robot_key, new_robot_key):
        if sid != self.s.get("activeSessionID"):
            return
        same_robot = bool(new_robot_key) and prev_robot_key == new_robot_key
        if hasattr(self, "_on_motion_device_changed"):
            self._on_motion_device_changed(same_robot=same_robot)
        if not same_robot:
            self.s["approvalForm"] = {"checked": False, "motionAck": False, "stopPlan": ""}
            self.s["pendingApproval"] = False
            if self.s.get("sheet") in ("approval", "control"):
                self.s["sheet"] = None
            self.s["calResult"] = None
            self.s["identifyResult"] = None
            diag = self.s.get("diagnosis")
            if isinstance(diag, dict):
                diag["result"] = None
                diag["runID"] = None
            if self.s.get("route") == "motion" and new_robot_key and hasattr(self, "_refresh_motion_executions_async"):
                idx = self.session_index(sid)
                sess = self.s["sessions"][idx] if idx is not None else None
                server_id = sess.get("serverId") if isinstance(sess, dict) else None
                self._refresh_motion_executions_async(server_id, sid, new_robot_key)

    @Slot(str)
    def remove_recent_device(self, robot_id):
        """从最近使用移除设备；仅当自动记住且未经编辑或检测时同步从本机台账清理。"""
        rid = str(robot_id or "").strip()
        if not rid:
            return
        self._forget_recent_robot_id(rid)
        hidden = [str(x or "").strip() for x in (self.settings.get("hiddenRecentIds") or []) if str(x or "").strip()]
        if rid not in hidden:
            hidden.insert(0, rid[:40])
            self.settings["hiddenRecentIds"] = hidden[:50]
            if hasattr(self, "_save_settings"):
                self._save_settings()
        robots = self.s.get("fleetRobots") or []
        target = next((r for r in robots if isinstance(r, dict) and str(r.get("id") or "") == rid), None)
        still_connected = any(
            str(r.get("id") or r.get("robotId") or "") == rid
            for sess in (self.s.get("sessions") or [])
            for r in self._session_robots(sess)
        )
        should_delete = bool(
            target
            and not still_connected
            and target.get("source") == "connected"
            and not target.get("lastSelfcheck")
            and not target.get("lastMotion")
            and not target.get("notes")
            and not target.get("model")
            and not (target.get("disabledJointIds") or [])
        )
        self.notify()
        if should_delete:
            def work():
                try:
                    data = self.api.delete("/api/fleet/robot", {"id": rid, "onlyUntouchedConnected": "1"}, timeout=15)
                    updated = (data.get("fleet") or {}).get("robots") if isinstance(data, dict) else None
                    if isinstance(updated, list):
                        self.ui(lambda r=updated: (self.s.__setitem__("fleetRobots", r), self.notify()))
                except Exception as exc:
                    msg = str(exc)
                    self.ui(lambda m=msg: self.toast("设备移除未同步到台账", m, "warn"))
            self.bg(work)

    # ------------------------------------------------------------------ 弹窗入口
    @Slot()
    @Slot(str)
    def open_connect(self, host=None, pending_intent=None):
        if self.s.get("connectBusy"):
            self.s["sheet"] = "connect"
            self.notify()
            return
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        self.s["connectHost"] = str(host).strip() if host else ""
        self.s["connectRobotId"] = ""
        self._connect_intent = pending_intent
        if not self.s.get("connectUser"):
            self.s["connectUser"] = self.settings.get("sshUser", "lemon")
        if not self.s.get("connectPort"):
            self.s["connectPort"] = str(self.settings.get("sshPort", 22))
        self._clear_connect_password()
        self.s["connectInstallKey"] = True
        self.s["connectShowPassword"] = False
        self.s["connectAuthHint"] = ""
        self.s["connectMultiMode"] = False
        self.s["connectMode"] = "append_primary"
        self.s["connectAck"] = True
        self.s["connectBusy"] = False
        self.s["connectHostKeyChallenge"] = None
        self._retry_connect_mode = None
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
        if self.s.get("connectBusy"):
            return
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        rid = str(robot_id or "").strip()
        self.s["connectBusy"] = False
        self.s["connectHostKeyChallenge"] = None
        self._clear_connect_password()
        self.s["connectShowPassword"] = False
        self.s["connectAuthHint"] = ""
        self.s["connectInstallKey"] = True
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

    @Slot(str)
    def set_primary_robot(self, selector):
        """将当前会话中已连接的指定机器人设为主设备，不重新验证 SSH，其余设备保持在线。"""
        if self.s.get("connectBusy"):
            return
        if self.s.get("hasRunningRun"):
            self.toast("当前有任务或运动运行中", "请等待结束或停止后再切换主设备", "warn")
            return
        key = str(selector or "").strip()
        if not key:
            return
        session = self.active_session()
        if not session:
            return
        robots = self._session_robots(session)
        target_idx = -1
        for i, r in enumerate(robots):
            if not isinstance(r, dict):
                continue
            if key in (str(r.get("host") or ""), str(r.get("id") or ""), str(r.get("robotId") or ""), str(r.get("alias") or "")):
                target_idx = i
                break
        if target_idx < 0:
            self.toast("未找到已连接设备", key, "warn")
            return
        if target_idx == 0:
            return
        target = robots[target_idx]
        sid = session["id"]
        server_id = session.get("serverId")
        prev_robot_key = self._session_robot_key(session.get("robot")) if hasattr(self, "_session_robot_key") else ""
        target_label = (
            "%s · %s" % (target.get("id") or target.get("robotId"), target.get("host"))
            if (target.get("id") or target.get("robotId"))
            else str(target.get("host") or key)
        )
        if not server_id:
            idx = self.session_index(sid)
            if idx is None:
                return
            sess = self.s["sessions"][idx]
            reordered = [dict(r) for r in robots]
            moved = reordered.pop(target_idx)
            reordered.insert(0, moved)
            sess["robots"] = reordered
            sess["robot"] = reordered[0]
            pwd_map = sess.get("sshPasswordsMem") if isinstance(sess.get("sshPasswordsMem"), dict) else {}
            sess["sshPasswordMem"] = pwd_map.get(str(reordered[0].get("host") or "")) or None
            sess["serverConnectKey"] = None
            self._sync_session_last_plan(sess)
            self.s["sessions"][idx] = sess
            new_rid = str(reordered[0].get("id") or reordered[0].get("robotId") or "").strip()
            if new_rid:
                self._remember_recent_robot_ids([new_rid], set_last=True)
            new_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
            self._on_primary_robot_changed(sid, prev_robot_key, new_robot_key)
            self.toast("已切换主设备", target_label, "ok")
            self.notify()
            return

        base_url = self.api.base_url
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        gen = self._connect_gen
        self._auto_reconnect_gen = getattr(self, "_auto_reconnect_gen", 0) + 1
        desired_robots = [dict(r) for r in robots]
        desired_robots.insert(0, desired_robots.pop(target_idx))
        raw_pwd_map = session.get("sshPasswordsMem")
        pwd_map_snap = dict(raw_pwd_map) if isinstance(raw_pwd_map, dict) else {}
        if not isinstance(raw_pwd_map, dict) and session.get("sshPasswordMem") and robots:
            orig_primary_host = str((robots[0].get("host") if isinstance(robots[0], dict) else "") or "")
            if orig_primary_host:
                pwd_map_snap[orig_primary_host] = session.get("sshPasswordMem")
        title_snap = session.get("title")
        self.s["connectBusy"] = True
        self.notify()

        def work():
            conn_guard = lambda: gen == getattr(self, "_connect_gen", 0) and self.api.base_url == base_url
            req_selector = str(target.get("host") or target.get("id") or target.get("alias") or key)
            recovered_sid = None
            try:
                if not conn_guard():
                    return
                try:
                    payload = self.api.post("/api/connect/primary", {"sessionId": server_id, "robot": req_selector}, timeout=15)
                except APIError as e:
                    if e.status == 404 and not e.code:
                        if not conn_guard():
                            return
                        created = self.api.post("/api/sessions", {"title": title_snap})
                        srv_obj = created.get("session") if isinstance(created, dict) else None
                        new_sid = (srv_obj or {}).get("id") or ""
                        if not new_sid:
                            raise APIError("服务端未返回会话")
                        last_payload = None
                        for pos, rob in enumerate(desired_robots):
                            if not conn_guard():
                                return
                            r_host = str(rob.get("host") or "")
                            r_body = {
                                "sessionId": new_sid,
                                "host": r_host,
                                "user": rob.get("user"),
                                "port": rob.get("port"),
                                "proxy": rob.get("proxy"),
                            }
                            if rob.get("robotId") or rob.get("id"):
                                r_body["robotId"] = rob.get("robotId") or rob.get("id")
                            if pos > 0:
                                r_body["append"] = True
                            host_pwd = pwd_map_snap.get(r_host)
                            if host_pwd:
                                r_body["password"] = host_pwd
                            last_payload = self.api.post("/api/connect", r_body)
                        if not conn_guard():
                            return
                        recovered_sid = new_sid
                        payload = last_payload if isinstance(last_payload, dict) else {"ok": True, "session": {"id": new_sid, "robots": desired_robots, "robot": desired_robots[0]}}
                    else:
                        raise

                def done():
                    if not conn_guard():
                        return
                    self.s["connectBusy"] = False
                    idx = self.session_index(sid)
                    if idx is not None:
                        sess = self.s["sessions"][idx]
                        if recovered_sid:
                            sess["serverId"] = recovered_sid
                        psess = payload.get("session") if isinstance(payload, dict) else None
                        srobots = psess.get("robots") if isinstance(psess, dict) and isinstance(psess.get("robots"), list) else None
                        if srobots:
                            clean_robots = [dict(r) for r in srobots if isinstance(r, dict)]
                        else:
                            clean_robots = [dict(r) for r in self._session_robots(sess)]
                            pos = next((i for i, r in enumerate(clean_robots) if str(r.get("host") or "") == str(target.get("host") or "")), -1)
                            if pos > 0:
                                clean_robots.insert(0, clean_robots.pop(pos))
                        sess["robots"] = clean_robots
                        sess["robot"] = clean_robots[0] if clean_robots else None
                        pwd_map = sess.get("sshPasswordsMem") if isinstance(sess.get("sshPasswordsMem"), dict) else {}
                        primary_host = str((clean_robots[0].get("host") if clean_robots else "") or "")
                        sess["sshPasswordMem"] = pwd_map.get(primary_host) or None
                        sess["serverConnectKey"] = self._robots_key(clean_robots)
                        self._sync_session_last_plan(sess)
                        self.s["sessions"][idx] = sess
                        new_rid = str(((clean_robots[0] if clean_robots else {}) or {}).get("id") or ((clean_robots[0] if clean_robots else {}) or {}).get("robotId") or "").strip()
                        if new_rid:
                            self._remember_recent_robot_ids([new_rid], set_last=True)
                        new_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
                        self._on_primary_robot_changed(sid, prev_robot_key, new_robot_key)
                    self.toast("已切换主设备", target_label, "ok")
                    self.notify()
                    self.refresh_status()

                self.ui(done)
            except APIError as e:
                msg = e.message

                def fail(m=msg):
                    if not conn_guard():
                        return
                    self.s["connectBusy"] = False
                    self.toast("当前无法切换主设备", m, "warn")
                    self.notify()

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail_exc(m=msg):
                    if not conn_guard():
                        return
                    self.s["connectBusy"] = False
                    self.toast("切换主设备失败", m, "fail")
                    self.notify()

                self.ui(fail_exc)

        self.bg(work)

    @Slot(str)
    @Slot(str, bool)
    def connect_saved_robot(self, robot_id, allow_multi=None):
        """一键连接已保存设备：默认连接并设为主设备（保留其余在线设备）；allow_multi=True 为仅添加，False 为仅连接此设备。"""
        if allow_multi is None:
            mode = "append_primary"
        elif allow_multi is True:
            mode = "append"
        else:
            mode = "replace"
        self.connect_saved_robot_mode(robot_id, mode)

    @Slot(str, str)
    def connect_saved_robot_mode(self, robot_id, mode="append_primary"):
        """按指定模式连接已保存设备：append_primary（连接并切换）/ append（仅添加）/ replace（仅连接此设备）。"""
        if self.s.get("connectBusy"):
            return
        if self.s.get("hasRunningRun"):
            self.toast("当前有任务或运动运行中", "请等待结束或停止后再变更连接", "warn")
            return
        eff_mode = str(mode or "append_primary")
        if eff_mode not in ("append_primary", "append", "replace"):
            eff_mode = "append_primary"
        rid = str(robot_id or "").strip()
        robots = self.s.get("fleetRobots") or []
        found = next((r for r in robots if isinstance(r, dict) and str(r.get("id") or "") == rid), None)
        if not found or not found.get("host"):
            self.toast("未找到设备信息", rid, "warn")
            return
        # 若该设备已连接且目标是连接并切换，直接一步切为主设备，避免重复验证 SSH。
        session = self.active_session()
        if eff_mode == "append_primary" and session:
            connected = self._session_robots(session)
            host_str = str(found.get("host") or "").strip()
            already = next(
                (r for r in connected if str(r.get("id") or r.get("robotId") or "") == rid or (host_str and str(r.get("host") or "") == host_str)),
                None,
            )
            if already is not None:
                self.set_primary_robot(str(already.get("host") or rid))
                return
        self.s["connectRobotId"] = rid
        self.s["connectHost"] = str(found.get("host") or "").strip()
        self.s["connectUser"] = str(found.get("user") or self.settings.get("sshUser", "lemon")).strip()
        self.s["connectPort"] = str(found.get("port") or self.settings.get("sshPort", 22)).strip()
        self.s["connectProxy"] = str(found.get("proxy") or "").strip()
        self._clear_connect_password()
        self.s["connectInstallKey"] = True
        self.s["connectShowPassword"] = False
        self.s["connectAuthHint"] = ""
        self.s["connectHostKeyChallenge"] = None
        self.s["connectMode"] = eff_mode
        self.s["connectMultiMode"] = (eff_mode == "append")
        self.notify()
        self._connect_robot_impl(reset_host_key=False, connect_mode=eff_mode)

    @Slot()
    def dismiss_host_key_challenge(self):
        if self.s.get("connectBusy"):
            return
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        self.s["connectHostKeyChallenge"] = None
        self._retry_connect_mode = None
        self.notify()

    @Slot()
    def confirm_reset_host_key(self):
        mode = getattr(self, "_retry_connect_mode", None) or str(self.s.get("connectMode") or ("append" if self.s.get("connectMultiMode") else "append_primary"))
        self._connect_robot_impl(reset_host_key=True, connect_mode=mode)

    # ------------------------------------------------------------------ 启动静默免密重连
    def _maybe_auto_reconnect(self):
        if getattr(self, "_auto_reconnect_attempted", False):
            return
        self._auto_reconnect_attempted = True
        if self.s.get("serverStale") is True:
            return
        if not self.settings.get("autoReconnect", True):
            return
        if self.settings.get("lastDisconnectedByUser", False):
            return
        last_id = str(self.settings.get("lastRobotId") or "").strip()
        if not last_id:
            return
        session = self.active_session()
        if not session or self._session_robots(session):
            return
        sid = session["id"]
        base_url = self.api.base_url
        self._auto_reconnect_gen = getattr(self, "_auto_reconnect_gen", 0) + 1
        gen = self._auto_reconnect_gen

        def work():
            try:
                data = self.api.get("/api/fleet", timeout=10)
                robots = data.get("robots") if isinstance(data, dict) else []
                if isinstance(robots, list):
                    self.ui(lambda r=robots: (self.s.__setitem__("fleetRobots", r), self.notify()))
                target = next(
                    (r for r in (robots or []) if isinstance(r, dict) and str(r.get("id") or "") == last_id),
                    None,
                )
                if not target or not target.get("host") or not target.get("lastVerifiedAt"):
                    return
                if gen != getattr(self, "_auto_reconnect_gen", 0) or self.api.base_url != base_url:
                    return
                cur_idx = self.session_index(sid)
                cur_sess = self.s["sessions"][cur_idx] if cur_idx is not None else None
                if not cur_sess or self._session_robots(cur_sess):
                    return
                self.ui(lambda: (self.s.__setitem__("autoReconnecting", True), self.notify()))
                server_id = self._ensure_server_session_id(
                    sid,
                    guard=lambda: gen == getattr(self, "_auto_reconnect_gen", 0) and self.api.base_url == base_url,
                )
                if not server_id or gen != getattr(self, "_auto_reconnect_gen", 0) or self.api.base_url != base_url:
                    self.ui(lambda: (self.s.__setitem__("autoReconnecting", False), self.notify()))
                    return
                body = {
                    "sessionId": server_id,
                    "host": str(target["host"]).strip(),
                    "user": str(target.get("user") or self.settings.get("sshUser", "lemon")).strip(),
                    "port": int(target.get("port") or self.settings.get("sshPort", 22)),
                    "proxy": target.get("proxy") or None,
                    "robotId": str(target["id"]),
                    "authPolicy": "key_only",
                    "append": False,
                }
                payload = self.api.post("/api/connect", body, timeout=20)
                psess = payload.get("session") if isinstance(payload, dict) else None
                srobots = psess.get("robots") if isinstance(psess, dict) and isinstance(psess.get("robots"), list) else None
                if not srobots and isinstance(psess, dict) and isinstance(psess.get("robot"), dict):
                    srobots = [psess["robot"]]
                fleet_data = payload.get("fleet") if isinstance(payload, dict) and isinstance(payload.get("fleet"), dict) else None

                def apply_ok():
                    self.s["autoReconnecting"] = False
                    if gen != getattr(self, "_auto_reconnect_gen", 0) or self.api.base_url != base_url:
                        self.notify()
                        return
                    idx = self.session_index(sid)
                    if idx is None:
                        self.notify()
                        return
                    sess = self.s["sessions"][idx]
                    if self._session_robots(sess):
                        self.notify()
                        return
                    if fleet_data and isinstance(fleet_data.get("robots"), list):
                        self.s["fleetRobots"] = fleet_data["robots"]
                    if srobots:
                        clean_robots = [dict(r) for r in srobots if isinstance(r, dict)]
                        sess["robots"] = clean_robots
                        sess["robot"] = clean_robots[0] if clean_robots else None
                        sess["serverConnectKey"] = self._robots_key(clean_robots)
                        sess["lastPlan"] = None
                        self.s["sessions"][idx] = sess
                        new_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
                        self._on_primary_robot_changed(sid, "", new_robot_key)
                    self.notify()
                    self.refresh_status()

                self.ui(apply_ok)
            except APIError as e:
                def on_api_err(err=e):
                    self.s["autoReconnecting"] = False
                    if gen == getattr(self, "_auto_reconnect_gen", 0) and err.status == 409 and err.code in ("SSH_HOST_KEY_CHANGED", "SSH_HOST_KEY_UNVERIFIED"):
                        self.toast("上次设备主机指纹已变化", "请打开连接窗口核对后再连接", "warn")
                    self.notify()

                self.ui(on_api_err)
            except Exception:
                self.ui(lambda: (self.s.__setitem__("autoReconnecting", False), self.notify()))

        self.bg(work)

    # ------------------------------------------------------------------ 服务端会话同步
    def _ensure_server_session_id(self, sid, guard=None):
        """创建或校验服务端会话：服务端重启/空闲过期后内存会话清空，旧 id 会让后续请求失败。"""
        idx = self.session_index(sid)
        if idx is None:
            raise APIError("本地会话不存在")
        session = self.s["sessions"][idx]
        existing = session.get("serverId")
        title = session.get("title")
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
                    local_order = [
                        (str(r.get("host") or ""), str(r.get("port") or "")) for r in local_robots
                    ]
                    server_order = [
                        (str(r.get("host") or ""), str(r.get("port") or "")) for r in server_robots if isinstance(r, dict)
                    ]
                    if local_order and local_order != server_order and cur_idx is not None:
                        if callable(guard) and not guard():
                            return ""
                        if sorted(local_order) == sorted(server_order):
                            if local_order[0] == server_order[0]:
                                clean_srv = [dict(r) for r in server_robots if isinstance(r, dict)]
                                self.s["sessions"][cur_idx]["robots"] = clean_srv
                                self.s["sessions"][cur_idx]["robot"] = clean_srv[0] if clean_srv else None
                                self.s["sessions"][cur_idx]["serverConnectKey"] = self._robots_key(clean_srv)
                            elif local_robots[0].get("host"):
                                try:
                                    prim = self.api.post(
                                        "/api/connect/primary",
                                        {"sessionId": existing, "robot": str(local_robots[0]["host"])},
                                        timeout=10,
                                    )
                                    if callable(guard) and not guard():
                                        return ""
                                    psess = prim.get("session") if isinstance(prim, dict) else None
                                    srobots = psess.get("robots") if isinstance(psess, dict) and isinstance(psess.get("robots"), list) else None
                                    if srobots:
                                        self.s["sessions"][cur_idx]["robots"] = [dict(r) for r in srobots if isinstance(r, dict)]
                                        self.s["sessions"][cur_idx]["robot"] = self.s["sessions"][cur_idx]["robots"][0]
                                        self.s["sessions"][cur_idx]["serverConnectKey"] = self._robots_key(self.s["sessions"][cur_idx]["robots"])
                                    else:
                                        self.s["sessions"][cur_idx]["serverConnectKey"] = None
                                except Exception:
                                    if callable(guard) and not guard():
                                        return ""
                                    self.s["sessions"][cur_idx]["serverConnectKey"] = None
                            else:
                                self.s["sessions"][cur_idx]["serverConnectKey"] = None
                        else:
                            self.s["sessions"][cur_idx]["serverConnectKey"] = None
                else:
                    if callable(guard) and not guard():
                        return ""
                    if cur_idx is not None:
                        self.s["sessions"][cur_idx]["serverId"] = None
                        self.s["sessions"][cur_idx]["serverConnectKey"] = None
                    existing = None
            except APIError as e:
                if e.status == 404:
                    if callable(guard) and not guard():
                        return ""
                    cur_idx = self.session_index(sid)
                    if cur_idx is not None:
                        self.s["sessions"][cur_idx]["serverId"] = None
                        self.s["sessions"][cur_idx]["serverConnectKey"] = None
                    existing = None
            except Exception:
                pass
        if not existing:
            if callable(guard) and not guard():
                return ""
            created = self.api.post("/api/sessions", {"title": title})
            server = created.get("session") if isinstance(created, dict) else None
            if not server:
                raise APIError("服务端未返回会话")
            new_id = server.get("id") or ""
            if callable(guard) and not guard():
                return ""
            cur_idx = self.session_index(sid)
            if cur_idx is not None and not self.s["sessions"][cur_idx].get("serverId"):
                self.s["sessions"][cur_idx]["serverId"] = new_id
                self.s["sessions"][cur_idx]["serverConnectKey"] = None
                return new_id
            return (self.s["sessions"][cur_idx].get("serverId") if cur_idx is not None else new_id) or new_id
        return existing or ""

    def _ensure_server_session_ready(self, sid, guard=None):
        server_id = self._ensure_server_session_id(sid, guard=guard)
        if not server_id or (callable(guard) and not guard()):
            return ""
        idx = self.session_index(sid)
        if idx is None:
            return server_id or ""
        session = self.s["sessions"][idx]
        robots = self._session_robots(session)
        if robots and server_id:
            key = self._robots_key(robots)
            if session.get("serverConnectKey") != key:
                raw_pwd_map = session.get("sshPasswordsMem")
                has_pwd_map = isinstance(raw_pwd_map, dict)
                pwd_map = raw_pwd_map if has_pwd_map else {}
                mem_pwd = session.get("sshPasswordMem") or ""
                last_session = None
                for pos, robot in enumerate(robots):
                    if callable(guard) and not guard():
                        return ""
                    body = {
                        "sessionId": server_id,
                        "host": robot.get("host"),
                        "user": robot.get("user"),
                        "port": robot.get("port"),
                        "proxy": robot.get("proxy"),
                    }
                    if robot.get("robotId") or robot.get("id"):
                        body["robotId"] = robot.get("robotId") or robot.get("id")
                    if pos > 0:
                        body["append"] = True
                    host_key = str(robot.get("host") or "")
                    host_pwd = pwd_map.get(host_key)
                    if not host_pwd and not has_pwd_map and pos == 0 and len(robots) == 1 and mem_pwd:
                        host_pwd = mem_pwd
                    if host_pwd:
                        body["password"] = host_pwd
                    payload = self.api.post("/api/connect", body)
                    if isinstance(payload, dict) and isinstance(payload.get("session"), dict):
                        last_session = payload.get("session")
                if callable(guard) and not guard():
                    return ""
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

    # ------------------------------------------------------------------ 连接与切换
    @Slot()
    def connect_robot(self):
        mode = getattr(self, "_retry_connect_mode", None) or str(
            self.s.get("connectMode") or ("append" if self.s.get("connectMultiMode") else "append_primary")
        )
        self._connect_robot_impl(reset_host_key=False, connect_mode=mode)

    def _connect_robot_impl(self, reset_host_key=False, add_mode=False, connect_mode=None):
        if self.s.get("connectBusy"):
            return
        if self.s.get("hasRunningRun"):
            self.toast("当前有任务或运动运行中", "请等待结束或停止后再变更连接", "warn")
            return
        self._auto_reconnect_gen = getattr(self, "_auto_reconnect_gen", 0) + 1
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
            if not hosts or not expected_fp:
                self.toast("缺少新指纹信息", "请重新发起连接获取主机指纹", "warn")
                return
        if not hosts:
            self.toast("请输入机器人 IP 或主机名", "", "warn")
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
        robot_id = str(self.s.get("connectRobotId") or "").strip() if len(hosts) == 1 else ""
        if reset_host_key and challenge and challenge.get("robotId"):
            robot_id = str(challenge.get("robotId"))
        password = str(getattr(self, "_connect_password", "") or "")
        install_key = bool(self.s.get("connectInstallKey", True))
        pwd_was_visible = bool(self.s.get("connectShowPassword"))
        session = self.active_session()
        if not session:
            return
        if session.get("isDemo") is True:
            session = self.create_session("新的诊断会话", inherit_robot=False, is_demo=False)
        existing_robots = self._session_robots(session)
        if connect_mode in ("append_primary", "append", "replace"):
            eff_mode = connect_mode
        else:
            eff_mode = "append" if add_mode else "replace"
        preserve_existing = bool(existing_robots and eff_mode in ("append_primary", "append"))
        is_multi = bool(preserve_existing or len(hosts) > 1)
        self._retry_connect_mode = eff_mode
        sid = session["id"]
        base_url = self.api.base_url
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        gen = self._connect_gen
        self.s["connectBusy"] = True
        self.s["connectAuthHint"] = ""
        self.notify()

        def work():
            conn_guard = lambda: gen == getattr(self, "_connect_gen", 0) and self.api.base_url == base_url
            try:
                if not conn_guard():
                    return
                if preserve_existing:
                    server_id = self._ensure_server_session_ready(sid, guard=conn_guard)
                else:
                    server_id = self._ensure_server_session_id(sid, guard=conn_guard)
                if not server_id or not conn_guard():
                    return
                cur_idx_pre = self.session_index(sid)
                cur_sess_pre = self.s["sessions"][cur_idx_pre] if cur_idx_pre is not None else session
                session_robots = self._session_robots(cur_sess_pre) if preserve_existing else []
                pwd_map = dict(cur_sess_pre.get("sshPasswordsMem") or {}) if (preserve_existing and isinstance(cur_sess_pre.get("sshPasswordsMem"), dict)) else {}
                if preserve_existing and not pwd_map and cur_sess_pre.get("sshPasswordMem") and session_robots:
                    legacy_host = str(session_robots[0].get("host") or "")
                    if legacy_host:
                        pwd_map[legacy_host] = cur_sess_pre.get("sshPasswordMem")
                successes = []
                errors = []
                challenge_hit = None
                auth_failed_host = None
                latest_fleet_robots = None
                connected_ids = []
                retried_session = False
                for pos, host in enumerate(hosts):
                    if gen != getattr(self, "_connect_gen", 0) or self.api.base_url != base_url:
                        return
                    use_append = True if (preserve_existing or pos > 0) else False
                    use_make_primary = bool(use_append and eff_mode == "append_primary" and pos == 0)
                    body = {
                        "sessionId": server_id,
                        "host": host,
                        "user": user,
                        "port": port,
                        "proxy": proxy or None,
                        "append": use_append,
                        "rememberDevice": True,
                    }
                    if use_make_primary:
                        body["makePrimary"] = True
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
                                if not conn_guard():
                                    return
                                retried_session = True
                                idx = self.session_index(sid)
                                if idx is not None:
                                    self.s["sessions"][idx]["serverId"] = None
                                    self.s["sessions"][idx]["serverConnectKey"] = None
                                if preserve_existing:
                                    server_id = self._ensure_server_session_ready(sid, guard=conn_guard)
                                else:
                                    server_id = self._ensure_server_session_id(sid, guard=conn_guard)
                                if not server_id or not conn_guard():
                                    return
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
                        if _is_auth_failure(e, data):
                            auth_failed_host = host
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
                        if use_append:
                            session_robots = self._merge_robot_list(session_robots, robot_obj)
                            if use_make_primary:
                                pos_m = next((i for i, r in enumerate(session_robots) if r.get("host") == host), -1)
                                if pos_m > 0:
                                    session_robots.insert(0, session_robots.pop(pos_m))
                        else:
                            session_robots = [robot_obj]

                    rob_for_host = None
                    for rr in session_robots:
                        if isinstance(rr, dict) and rr.get("host") == host:
                            rob_for_host = rr
                            break
                    if rob_for_host is None and isinstance(psess.get("robot"), dict):
                        rob_for_host = psess.get("robot")

                    fleet_sync = payload.get("fleetSync") if isinstance(payload, dict) and isinstance(payload.get("fleetSync"), dict) else None
                    synced_id = str((fleet_sync or {}).get("robotId") or (rob_for_host or {}).get("id") or (rob_for_host or {}).get("robotId") or robot_id or "").strip()
                    if synced_id and synced_id not in connected_ids:
                        connected_ids.append(synced_id)
                    if isinstance(payload, dict) and isinstance(payload.get("fleet"), dict) and isinstance(payload["fleet"].get("robots"), list):
                        latest_fleet_robots = payload["fleet"]["robots"]

                    key_res = payload.get("keyInstallResult") if isinstance(payload, dict) else None
                    key_installed = bool(payload.get("keyInstalled")) or (isinstance(key_res, dict) and key_res.get("ok") is True)
                    auth_mode = (rob_for_host or {}).get("authMode") or ("password_memory" if (password and not key_installed) else "key")
                    keep_password = bool(password and auth_mode == "password_memory" and not key_installed)
                    if keep_password:
                        pwd_map[host] = password
                    else:
                        pwd_map.pop(host, None)
                    successes.append({
                        "host": host, "robotId": synced_id, "keyInstalled": key_installed,
                        "keyInstallResult": key_res, "authMode": auth_mode,
                    })

                def done():
                    if gen != getattr(self, "_connect_gen", 0) or self.api.base_url != base_url:
                        return
                    idx = self.session_index(sid)
                    if idx is None:
                        self.s["connectBusy"] = False
                        self.notify()
                        return
                    sess = self.s["sessions"][idx]
                    prev_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
                    if latest_fleet_robots is not None:
                        self.s["fleetRobots"] = latest_fleet_robots
                    if successes:
                        sess["robots"] = session_robots
                        sess["robot"] = session_robots[0] if session_robots else None
                        sess["serverConnectKey"] = self._robots_key(session_robots)
                        if not preserve_existing:
                            sess["lastPlansByHost"] = {}
                        else:
                            by_host = sess.get("lastPlansByHost") if isinstance(sess.get("lastPlansByHost"), dict) else {}
                            for suc in successes:
                                by_host.pop(str(suc.get("host") or ""), None)
                            sess["lastPlansByHost"] = by_host
                        self._sync_session_last_plan(sess)
                        active_hosts = set(str(r.get("host") or "") for r in session_robots if isinstance(r, dict))
                        clean_pwds = {k: v for k, v in pwd_map.items() if k in active_hosts}
                        sess["sshPasswordsMem"] = clean_pwds
                        primary_host = str((session_robots[0].get("host") if session_robots else "") or "")
                        sess["sshPasswordMem"] = clean_pwds.get(primary_host) or None
                        self.s["sessions"][idx] = sess
                        new_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
                        self._on_primary_robot_changed(sid, prev_robot_key, new_robot_key)
                    if connected_ids:
                        set_last = (eff_mode != "append") or (not existing_robots)
                        self._remember_recent_robot_ids(connected_ids, set_last=set_last)
                    self.s["connectBusy"] = False
                    self.s["connectHostKeyChallenge"] = None
                    if challenge_hit is not None:
                        hosts_now = parse_connect_hosts(self.s.get("connectHost"))
                        if challenge_hit.get("host") in hosts_now:
                            self.s["connectHostKeyChallenge"] = challenge_hit
                            self.s["sheet"] = "connect"
                            self.notify()
                            self.toast("主机指纹需核对", challenge_hit.get("message") or "", "warn")
                            return
                    if not errors and challenge_hit is None:
                        self._clear_connect_password()
                        self.s["connectShowPassword"] = False
                        self.s["connectAuthHint"] = ""
                        self.s["connectInstallKey"] = True
                        self.s["connectMultiMode"] = False
                        self.s["connectMode"] = "append_primary"
                        self._retry_connect_mode = None
                        self.s["sheet"] = None
                        if len(successes) == 1:
                            info = successes[0]
                            label = (info["robotId"] + " · " + info["host"]) if info.get("robotId") else info["host"]
                            key_res = info["keyInstallResult"]
                            if isinstance(key_res, dict) and key_res.get("ok") is False:
                                self.toast("已连接（免密配置失败）", "%s · %s" % (label, key_res.get("error") or "本次仍可正常使用"), "warn")
                            elif info["keyInstalled"]:
                                already = isinstance(key_res, dict) and key_res.get("alreadyInstalled") is True
                                self.toast("已连接", label + ("" if already else " · 已配置免密"), "ok")
                            else:
                                self.toast("已连接", label, "ok")
                        else:
                            degraded = [
                                x["host"] for x in successes
                                if isinstance(x.get("keyInstallResult"), dict) and x["keyInstallResult"].get("ok") is False
                            ]
                            if degraded:
                                self.toast(
                                    "已连接 %d 台机器人（部分免密配置失败）" % len(successes),
                                    "免密未写入：%s，本次会话仍可使用" % "、".join(degraded),
                                    "warn",
                                )
                            else:
                                self.toast("已连接 %d 台机器人" % len(successes), "、".join(x["host"] for x in successes), "ok")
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
                    if auth_failed_host:
                        if not pwd_was_visible:
                            self.s["connectInstallKey"] = True
                        self.s["connectShowPassword"] = True
                        self.s["connectAuthHint"] = (
                            "SSH 密码不正确，请重新输入"
                            if password
                            else "免密登录未通过，请输入一次 SSH 密码（成功后自动记住免密）"
                        )
                        self.s["sheet"] = "connect"
                        self.notify()
                        self.toast(
                            "SSH 密码不正确" if password else "需要 SSH 密码",
                            auth_failed_host + (" · 请核对密码后重试" if password else " · 输一次密码后即可免密重连"),
                            "warn",
                        )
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
                is_auth = _is_auth_failure(e, data)

                def fail(m=msg, auth=is_auth):
                    if gen != getattr(self, "_connect_gen", 0) or self.api.base_url != base_url:
                        return
                    self.s["connectBusy"] = False
                    if auth:
                        if not pwd_was_visible:
                            self.s["connectInstallKey"] = True
                        self.s["connectShowPassword"] = True
                        self.s["connectAuthHint"] = (
                            "SSH 密码不正确，请重新输入"
                            if password
                            else "免密登录未通过，请输入一次 SSH 密码（成功后自动记住免密）"
                        )
                        self.s["sheet"] = "connect"
                    self.notify()
                    self.toast("SSH 密码不正确" if (auth and password) else ("需要 SSH 密码" if auth else "连接失败"), m, "warn" if auth else "fail")

                self.ui(fail)
            except Exception as e:
                err_str = str(e)

                def fail_exc(err=err_str):
                    if gen != getattr(self, "_connect_gen", 0) or self.api.base_url != base_url:
                        return
                    self.s["connectBusy"] = False
                    self.notify()
                    self.toast("连接失败", err, "fail")

                self.ui(fail_exc)

        self.bg(work)

    # ------------------------------------------------------------------ 断开连接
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
        prev_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
        robots = self._session_robots(sess)
        if host:
            robots = [r for r in robots if r.get("host") != host and r.get("alias") != host]
        else:
            robots = []
        sess["robots"] = robots
        sess["robot"] = robots[0] if robots else None
        by_host = sess.get("lastPlansByHost") if isinstance(sess.get("lastPlansByHost"), dict) else {}
        if host:
            rem_hosts = set(str(r.get("host") or "") for r in robots if isinstance(r, dict))
            sess["lastPlansByHost"] = {k: v for k, v in by_host.items() if k in rem_hosts}
        else:
            sess["lastPlansByHost"] = {}
        self._sync_session_last_plan(sess)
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
        self._sync_last_robot_after_disconnect(robots)
        new_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
        self._on_primary_robot_changed(sid, prev_robot_key, new_robot_key)
        return robots

    def _disconnect_robot_impl(self, host):
        if self.s.get("connectBusy"):
            return
        if self.s.get("hasRunningRun"):
            self.toast("当前有任务或运动运行中", "请等待结束或停止后再断开连接", "warn")
            return
        session = self.active_session()
        if not session:
            return
        self._auto_reconnect_gen = getattr(self, "_auto_reconnect_gen", 0) + 1
        sid = session["id"]
        server_id = session.get("serverId")
        self.s["sheet"] = None
        if not server_id:
            idx = self.session_index(sid)
            if idx is not None:
                self._disconnect_local(idx, sid, host)
                self.toast("已断开 " + (host if host else "全部机器人"), "", "ok")
            self.notify()
            return

        base_url = self.api.base_url
        self._connect_gen = getattr(self, "_connect_gen", 0) + 1
        gen = self._connect_gen
        self.s["connectBusy"] = True
        self.notify()

        def work():
            conn_guard = lambda: gen == getattr(self, "_connect_gen", 0) and self.api.base_url == base_url
            try:
                if not conn_guard():
                    return
                body = {"sessionId": server_id}
                if host:
                    body["host"] = host
                payload = self.api.post("/api/disconnect", body, timeout=15)

                def done():
                    if not conn_guard():
                        return
                    self.s["connectBusy"] = False
                    idx = self.session_index(sid)
                    if idx is not None:
                        psess = payload.get("session") if isinstance(payload, dict) else None
                        if isinstance(psess, dict) and isinstance(psess.get("robots"), list):
                            sess = self.s["sessions"][idx]
                            prev_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
                            robots = [dict(r) for r in psess["robots"] if isinstance(r, dict)]
                            sess["robots"] = robots
                            sess["robot"] = robots[0] if robots else None
                            by_host = sess.get("lastPlansByHost") if isinstance(sess.get("lastPlansByHost"), dict) else {}
                            rem_hosts = set(str(r.get("host") or "") for r in robots if isinstance(r, dict))
                            sess["lastPlansByHost"] = {k: v for k, v in by_host.items() if k in rem_hosts}
                            self._sync_session_last_plan(sess)
                            pwd_map = sess.get("sshPasswordsMem") if isinstance(sess.get("sshPasswordsMem"), dict) else {}
                            pwd_map = {k: v for k, v in pwd_map.items() if any(str(r.get("host")) == k for r in robots)}
                            sess["sshPasswordsMem"] = pwd_map
                            primary_host = str((robots[0].get("host") if robots else "") or "")
                            sess["sshPasswordMem"] = pwd_map.get(primary_host) or None
                            sess["serverConnectKey"] = self._robots_key(robots) if robots else None
                            self.s["sessions"][idx] = sess
                            self._sync_last_robot_after_disconnect(robots)
                            new_robot_key = self._session_robot_key(sess.get("robot")) if hasattr(self, "_session_robot_key") else ""
                            self._on_primary_robot_changed(sid, prev_robot_key, new_robot_key)
                        else:
                            self._disconnect_local(idx, sid, host)
                    self.toast("已断开 " + (host if host else "全部机器人"), "", "ok")
                    self.notify()
                    self.refresh_status()

                self.ui(done)
            except APIError as e:
                if e.status == 404:
                    def done_gone():
                        if not conn_guard():
                            return
                        self.s["connectBusy"] = False
                        idx = self.session_index(sid)
                        if idx is not None:
                            self._disconnect_local(idx, sid, host)
                        self.toast("已断开 " + (host if host else "全部机器人"), "", "ok")
                        self.notify()

                    self.ui(done_gone)
                    return

                msg = e.message

                def fail(m=msg):
                    if not conn_guard():
                        return
                    self.s["connectBusy"] = False
                    self.toast("当前无法断开", m, "warn")
                    self.notify()

                self.ui(fail)
            except Exception as e:
                msg = str(e)

                def fail_exc(m=msg):
                    if not conn_guard():
                        return
                    self.s["connectBusy"] = False
                    self.toast("断开失败", m, "fail")
                    self.notify()

                self.ui(fail_exc)

        self.bg(work)

    def _safe_post(self, path, body=None):
        try:
            return self.api.post(path, body or {})
        except Exception:
            return None
