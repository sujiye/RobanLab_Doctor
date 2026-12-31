import re
from PySide6.QtCore import Slot
from formatting import now_ms
from .shared import new_id


class SessionsMixin:
    def active_session(self):
        aid = self.s.get("activeSessionID")
        for session in self.s["sessions"]:
            if session.get("id") == aid:
                return session
        return None

    def session_index(self, sid):
        for i, session in enumerate(self.s["sessions"]):
            if session.get("id") == sid:
                return i
        return None

    @Slot()
    @Slot(str)
    def create_session(self, title=None, inherit_robot=True, is_demo=False):
        now = now_ms()
        prev = self.active_session()
        prev_robots = self._session_robots(prev) if (inherit_robot and hasattr(self, "_session_robots")) else []
        inherited_robots = [dict(r) for r in prev_robots if isinstance(r, dict)]
        prev_pwds = prev.get("sshPasswordsMem") if (inherit_robot and isinstance(prev, dict) and isinstance(prev.get("sshPasswordsMem"), dict)) else {}
        inherited_pwds = dict(prev_pwds) if inherited_robots else {}
        primary_host = str((inherited_robots[0].get("host") if inherited_robots else "") or "")
        session = {
            "id": new_id("session"), "serverId": None, "serverConnectKey": None,
            "title": title or "新的诊断会话", "createdAt": now, "updatedAt": now,
            "robot": inherited_robots[0] if inherited_robots else None,
            "robots": inherited_robots,
            "sshPasswordsMem": inherited_pwds,
            "sshPasswordMem": inherited_pwds.get(primary_host) or None,
            "status": "idle", "messages": [], "lastPlan": None,
            "isDemo": bool(is_demo),
        }
        self.s["sessions"].insert(0, session)
        self.s["activeSessionID"] = session["id"]
        if hasattr(self, "_on_primary_robot_changed"):
            self._on_primary_robot_changed(session["id"], "__prev__", self._session_robot_key(session.get("robot")) if hasattr(self, "_session_robot_key") else "")
        elif hasattr(self, "_on_motion_device_changed"):
            self._on_motion_device_changed(same_robot=False)
        elif hasattr(self, "_invalidate_prepared") and hasattr(self, "_motion"):
            self._invalidate_prepared(self._motion())
        self.s["route"] = "chat"
        self.notify()
        return session

    @Slot(bool)
    def set_sidebar_collapsed(self, collapsed):
        self.s["sidebarCollapsed"] = bool(collapsed)
        self.notify()

    @Slot()
    def toggle_sidebar(self):
        self.s["sidebarCollapsed"] = not bool(self.s.get("sidebarCollapsed"))
        self.notify()

    @Slot(str)
    def select_session(self, sid):
        if self.session_index(sid) is None:
            return
        changed = self.s.get("activeSessionID") != sid
        if self.s.get("modelBusy"):
            self.stop_model_chat()
        self.s["activeSessionID"] = sid
        if changed:
            if hasattr(self, "_on_primary_robot_changed"):
                nxt_sess = self.active_session()
                nxt_key = self._session_robot_key(nxt_sess.get("robot")) if (isinstance(nxt_sess, dict) and hasattr(self, "_session_robot_key")) else ""
                self._on_primary_robot_changed(sid, "__prev__", nxt_key)
            elif hasattr(self, "_on_motion_device_changed"):
                self._on_motion_device_changed(same_robot=False)
            elif hasattr(self, "_invalidate_prepared") and hasattr(self, "_motion"):
                self._invalidate_prepared(self._motion())
        idx = self.session_index(sid)
        self.s["sessions"][idx]["updatedAt"] = now_ms()
        self.s["route"] = "chat"
        self.notify()

    @Slot(str)
    def delete_session(self, sid):
        was_active = self.s.get("activeSessionID") == sid
        self.s["sessions"] = [x for x in self.s["sessions"] if x.get("id") != sid]
        if was_active:
            self.s["activeSessionID"] = self.s["sessions"][0]["id"] if self.s["sessions"] else None
        if not self.s["sessions"]:
            self.create_session()
        elif was_active:
            if hasattr(self, "_on_primary_robot_changed"):
                nxt_sess = self.active_session()
                nxt_sid = nxt_sess.get("id") if isinstance(nxt_sess, dict) else None
                nxt_key = self._session_robot_key(nxt_sess.get("robot")) if (isinstance(nxt_sess, dict) and hasattr(self, "_session_robot_key")) else ""
                if nxt_sid:
                    self._on_primary_robot_changed(nxt_sid, "__prev__", nxt_key)
            elif hasattr(self, "_on_motion_device_changed"):
                self._on_motion_device_changed(same_robot=False)
        self.notify()

    @Slot(str, str)
    def rename_session_if_default(self, sid, text):
        idx = self.session_index(sid)
        if idx is None:
            return
        session = self.s["sessions"][idx]
        if session.get("title") != "新的诊断会话":
            return
        user_count = sum(1 for m in session["messages"] if m.get("type") == "user")
        if user_count > 1:
            return
        clean = text or ""
        if clean.startswith("/"):
            parts = clean.split(" ", 1)
            clean = parts[1] if len(parts) > 1 else ""
        clean = re.sub(r"^(请|帮我|麻烦)", "", clean)
        clean = re.sub(r"\s+", " ", clean).strip()
        if clean:
            session["title"] = clean[:25] + ("…" if len(clean) > 26 else "")

    def set_session_status(self, sid, status):
        idx = self.session_index(sid)
        if idx is not None:
            self.s["sessions"][idx]["status"] = status
            self.s["sessions"][idx]["updatedAt"] = now_ms()

    def append_to_session(self, sid, body):
        idx = self.session_index(sid)
        if idx is None:
            return
        item = {"id": new_id(), "at": now_ms()}
        item.update(body)
        self.s["sessions"][idx]["messages"].append(item)
        self.s["sessions"][idx]["updatedAt"] = now_ms()

    def append_note(self, text):
        sid = self.s.get("activeSessionID")
        if sid:
            self.append_to_session(sid, {"type": "notice", "text": text})
            self.notify()
