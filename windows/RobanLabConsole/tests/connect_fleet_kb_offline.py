# -*- coding: utf-8 -*-
"""Offline QML + AppState verification for Fleet registration, KB catalog V4Sequence, and minimal Connect/Auto-Reconnect."""
import json
import os
import subprocess
import sys
from pathlib import Path

os.environ.update(QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software", QML_DISABLE_DISK_CACHE="1")
from PySide6.QtCore import QUrl
from PySide6.QtQuickControls2 import QQuickStyle
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
sys.path.insert(0, str(ROOT / "py"))

from api import APIError
from console_state.shared import to_py
from formatting import Fmt
from state import AppState
from theme import Palette


class StubAPI:
    base_url = "http://127.0.0.1:8790"

    def __init__(self, catalog):
        self.catalog = catalog
        self.calls = []
        self.robots = [
            {
                "id": "R01", "name": "一号机", "host": "192.0.2.11", "user": "lemon", "port": 22,
                "source": "ledger", "lastVerifiedAt": "2026-12-30T10:00:00Z",
                "hostKeyFingerprint": "SHA256:FP01", "disabledJointIds": [14],
            },
            {
                "id": "R02", "name": "二号机", "host": "192.0.2.12", "user": "lemon", "port": 22,
                "source": "connected", "lastVerifiedAt": "2026-12-30T10:01:00Z",
                "hostKeyFingerprint": "SHA256:FP02", "disabledJointIds": [],
            },
        ]
        self.fail_auth_host = None
        self.key_only_offline = False
        self.sessions = {}
        self._sess_seq = 0

    def get(self, path, query=None, timeout=30):
        self.calls.append(("GET", path, dict(query or {})))
        if path == "/api/fleet":
            return {"robots": [dict(r) for r in self.robots], "summary": {"total": len(self.robots)}}
        if path == "/api/knowledge/catalog":
            return dict(self.catalog)
        if path == "/api/knowledge/item":
            q = query or {}
            return {
                "ok": True,
                "layer": q.get("layer", "K3"),
                "id": q.get("id", "ROBAN机器人使用入门"),
                "sourceKind": q.get("sourceKind", "official_manual"),
                "title": q.get("id", "ROBAN机器人使用入门"),
                "subtitle": "第 1 / 43 页",
                "content": {"format": "markdown", "markdown": "# 示例正文", "rawText": "# 示例正文", "data": None},
                "navigation": {"page": int(q.get("page") or 1), "pageCount": 43, "hasPages": True, "needsLook": False, "missingFigures": 0, "sections": []},
                "sources": [{"kind": "markdown", "root": "knowledge", "relativePath": "manuals/text/ROBAN机器人使用入门.md", "available": True}],
            }
        if path == "/api/status":
            return {"ok": True, "counts": {"kbCases": 9, "reports": 0}}
        if path.startswith("/api/sessions/"):
            sid = path.split("/api/sessions/", 1)[1]
            sess = self.sessions.get(sid)
            if not sess:
                raise APIError("会话不存在", status=404)
            return {"session": {"id": sid, "robot": sess["robots"][0] if sess["robots"] else None, "robots": list(sess["robots"])}}
        return {}

    def post(self, path, body=None, timeout=30):
        body = dict(body or {})
        self.calls.append(("POST", path, body))
        if path == "/api/sessions":
            self._sess_seq += 1
            sid = f"srv-{self._sess_seq}"
            self.sessions[sid] = {"robots": []}
            return {"session": {"id": sid}}
        if path == "/api/fleet/robot":
            rid = body["id"]
            existing = next((i for i, r in enumerate(self.robots) if r["id"] == rid), None)
            rec = {
                "id": rid,
                "name": body.get("name") or rid,
                "host": body["host"],
                "model": body.get("model") or "",
                "user": body.get("user") or "lemon",
                "port": body.get("port") or 22,
                "proxy": body.get("proxy") or None,
                "notes": body.get("notes") or "",
                "disabledJointIds": list(body.get("disabledJointIds") or []),
                "source": body.get("source") or "ledger",
            }
            if existing is not None:
                self.robots[existing] = rec
            else:
                self.robots.append(rec)
            return {"ok": True, "robot": rec, "fleet": {"robots": [dict(r) for r in self.robots], "summary": {"total": len(self.robots)}}}
        if path == "/api/connect":
            host = body["host"]
            if body.get("authPolicy") == "key_only" and self.key_only_offline:
                raise APIError("SSH 连接失败：连接超时", status=502, code="SSH_CONNECT_FAILED", data={"authFailed": False})
            if self.fail_auth_host == host and body.get("password") != "ok-pwd":
                raise APIError("SSH 连接失败：认证失败", status=502, code="SSH_CONNECT_FAILED", data={"authFailed": True})
            rid = body.get("robotId") or next((r["id"] for r in self.robots if r["host"] == host), None)
            created = False
            if not rid and body.get("rememberDevice"):
                rid = f"R0{len(self.robots) + 1}"
                self.robots.append({
                    "id": rid, "name": rid, "host": host, "user": body.get("user") or "lemon",
                    "port": body.get("port") or 22, "source": "connected",
                    "lastVerifiedAt": "2026-12-30T10:05:00Z", "hostKeyFingerprint": "SHA256:FPNEW",
                    "disabledJointIds": [],
                })
                created = True
            sess = self.sessions.setdefault(body["sessionId"], {"robots": []})
            rob = {
                "id": rid, "robotId": rid, "alias": f"robot-{len(sess['robots']) + 1}" if body.get("append") else "robot-1",
                "host": host, "user": body.get("user") or "lemon", "port": body.get("port") or 22,
                "sshOk": True, "authMode": "key" if body.get("installKey") or not body.get("password") else "password_memory",
            }
            if body.get("append"):
                sess["robots"] = [r for r in sess["robots"] if r["host"] != host] + [rob]
            else:
                sess["robots"] = [rob]
            return {
                "ok": True,
                "session": {"id": body["sessionId"], "robot": sess["robots"][0], "robots": list(sess["robots"])},
                "keyInstallResult": {"ok": True, "alreadyInstalled": not bool(body.get("password"))},
                "fleetSync": {"robotId": rid, "hostChanged": False, "previousHost": None, "created": created} if rid else None,
                "fleet": {"robots": [dict(r) for r in self.robots]},
            }
        if path == "/api/disconnect":
            sess = self.sessions.setdefault(body["sessionId"], {"robots": []})
            h = body.get("host")
            if h:
                sess["robots"] = [r for r in sess["robots"] if r["host"] != h and r.get("alias") != h]
            else:
                sess["robots"] = []
            return {"ok": True, "session": {"id": body["sessionId"], "robot": sess["robots"][0] if sess["robots"] else None, "robots": list(sess["robots"])}}
        return {"ok": True}

    def delete(self, path, query=None, timeout=30):
        self.calls.append(("DELETE", path, dict(query or {})))
        if path == "/api/fleet/robot":
            rid = (query or {}).get("id")
            self.robots = [r for r in self.robots if r["id"] != rid]
            return {"ok": True, "fleet": {"robots": [dict(r) for r in self.robots]}}
        return {"ok": True}


class TestAppState(AppState):
    def _load_settings(self):
        return {}

    def _save_settings(self):
        self._saved_snapshots = getattr(self, "_saved_snapshots", []) + [dict(self.settings)]

    def bg(self, fn):
        fn()


def load_real_catalog():
    proc = subprocess.run(
        ["node", "-e", "const ke=require('./skills/knowledge-engine.js'); process.stdout.write(JSON.stringify(ke.getCatalog({})));"],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout)


def walk_items(item):
    yield item
    for ch in item.childItems():
        yield from walk_items(ch)


def load_qml(rel_path, st, pal, fmt, width=1200, height=760):
    w = QQuickWidget()
    w.setResizeMode(QQuickWidget.SizeRootObjectToView)
    w.resize(width, height)
    warns = []
    w.engine().warnings.connect(lambda errs: warns.extend(e.toString() for e in errs))
    w.rootContext().setContextProperty("app", st)
    w.rootContext().setContextProperty("pal", pal)
    w.rootContext().setContextProperty("fmt", fmt)
    w.setSource(QUrl.fromLocalFile(str(ROOT / rel_path)))
    w.show()
    QTest.qWait(60)
    assert w.rootObject() is not None, f"failed to load {rel_path}: {warns}"
    assert not warns, f"QML warnings in {rel_path}: {warns}"
    return w


def main():
    QQuickStyle.setStyle("Basic")
    app = QApplication([])
    pal = Palette()
    fmt = Fmt()
    catalog = load_real_catalog()
    st = TestAppState(pal)
    api = StubAPI(catalog)
    st.api = api

    # 1) KBPage.qml: 课程视图过滤（隐藏 roban_unknown 与 project_design）与 V4Sequence 转换验证
    st.s["kbCatalog"] = catalog
    st.s["kb"] = {"cases": [{"id": f"c{i}", "title": f"case-{i}"} for i in range(9)], "events": [], "summary": {"cases": 9}}
    st.notify()
    kb_w = load_qml("qml/pages/KBPage.qml", st, pal, fmt)
    kb_root = kb_w.rootObject()
    k1_list = to_py(kb_root.property("k1Profiles"))
    k2_list = to_py(kb_root.property("k2Experiments"))
    k3_list = to_py(kb_root.property("k3Documents"))
    assert len(k1_list) == 2 and all(p.get("profileId") != "roban_unknown" for p in k1_list), k1_list
    assert len(k2_list) == 8, k2_list
    assert len(k3_list) == 17 and all(d.get("sourceKind") != "project_design" for d in k3_list), k3_list
    assert kb_root.property("k4Count") == 9
    kb_w.close()
    print("PASS: KBPage course-filtered K1=2, K2=8, K3=17, K4=9")

    # 2) FleetPage.qml: QML JS object -> QVariantMap registration & edit + batch secret field width > 0
    fleet_w = load_qml("qml/pages/FleetPage.qml", st, pal, fmt)
    fleet_root = fleet_w.rootObject()
    inputs = [it for it in walk_items(fleet_root) if "InputField" in it.metaObject().className()]
    batch_pwd = [it for it in inputs if "对比/体检用" in str(it.property("placeholder") or "")]
    assert len(batch_pwd) == 1 and batch_pwd[0].width() >= 190, f"batch pwd width broken: {[(x.width(), x.property('placeholder')) for x in batch_pwd]}"
    dead_reg_pwd = [it for it in inputs if "不保存到磁盘" in str(it.property("placeholder") or "")]
    assert len(dead_reg_pwd) == 0, "dead register password input should be removed"

    fleet_root.setProperty("newIdText", "R09")
    fleet_root.setProperty("newHostText", "192.0.2.99")
    fleet_root.setProperty("newNameText", "九号机")
    fleet_root.setProperty("newJoints", [14, 15])
    QTest.qWait(30)
    fleet_root.submitRegister()
    QTest.qWait(40)
    post_reg = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/fleet/robot" and c[2].get("id") == "R09"]
    assert len(post_reg) == 1, f"fleet_register not called: {api.calls}"
    assert post_reg[0][2]["disabledJointIds"] == [14, 15]
    assert fleet_root.property("newIdText") == "", "register form should reset after success"

    fleet_root.startEdit(next(r for r in api.robots if r["id"] == "R09"))
    fleet_root.setProperty("editNotes", "校准完成")
    QTest.qWait(20)
    fleet_root.submitEdit()
    QTest.qWait(40)
    post_edit = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/fleet/robot" and c[2].get("notes") == "校准完成"]
    assert len(post_edit) == 1, f"fleet_save_robot not called: {api.calls}"
    assert fleet_root.property("editingId") == "", "edit panel should close after save"
    fleet_w.close()
    print("PASS: FleetPage register, edit, and batch password width")

    # 3) Minimal Connect Sheet: no ack checkbox, auto-remember new IP, switch vs append, auth failure expands password, new session inherits device, startup auto-reconnect
    st.open_connect()
    sheet_w = load_qml("qml/sheets/SheetHost.qml", st, pal, fmt, width=700, height=700)
    sheet_root = sheet_w.rootObject()
    assert sheet_root.property("sheetW") == 468
    assert sheet_root.headSub() == ""

    # B1: password NEVER enters stateStore.data and is cleared when host changes or password panel collapses
    st.set_connect_password("secret-a")
    assert "connectPassword" not in st.stateStore.value("data"), "connectPassword must never leak into stateStore.data"
    tok0 = st.s["connectPasswordClearToken"]
    st.set_ui("connectHost", "192.0.2.55")
    assert st._connect_password == "" and st.s["connectPasswordClearToken"] > tok0, "changing host must clear password"

    # Connect brand new IP without any ack checkbox
    st.connect_robot()
    QTest.qWait(40)
    assert st.active_session()["robot"]["host"] == "192.0.2.55"
    new_rid = st.active_session()["robot"]["id"]
    assert new_rid and new_rid in st.settings["recentRobotIds"]
    assert st.settings["lastRobotId"] == new_rid
    assert st.settings["lastDisconnectedByUser"] is False
    assert st.s["sheet"] is None

    # Switch to saved R01 -> sends append=False so R01 becomes primary
    st.open_connect()
    st.connect_saved_robot("R01")
    QTest.qWait(40)
    last_conn = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"][-1][2]
    assert last_conn["append"] is False
    assert st.active_session()["robot"]["host"] == "192.0.2.11"
    assert st.settings["lastRobotId"] == "R01"

    # I3: auth failure expands password with installKey=True; if user unchecks installKey and enters wrong pwd, retry preserves False
    api.fail_auth_host = "192.0.2.12"
    st.open_connect()
    st.connect_saved_robot("R02")
    QTest.qWait(40)
    assert st.s["connectShowPassword"] is True
    assert st.s["connectInstallKey"] is True
    assert "免密登录未通过" in st.s["connectAuthHint"]
    assert st.s["sheet"] == "connect"
    st.set_ui("connectInstallKey", False)
    st.set_connect_password("wrong-pwd")
    st.connect_robot()
    QTest.qWait(40)
    assert st.s["connectInstallKey"] is False, "user unchecked installKey must be preserved on wrong password retry"
    assert "SSH 密码不正确" in st.s["connectAuthHint"]
    api.fail_auth_host = None

    # N2: closing connect sheet resets multiMode; FleetPage connect_saved_robot always defaults to single switch
    st.set_ui("connectMultiMode", True)
    st.close_sheet()
    assert st.s["connectMultiMode"] is False

    # I2: Create new session -> inherits R01; appending R02 syncs inherited R01 first so both R01 and R02 exist in new isolated serverId
    old_srv_id = st.active_session()["serverId"]
    st.create_session()
    assert st.active_session()["robot"]["host"] == "192.0.2.11"
    assert st.active_session()["serverId"] is None
    assert st.active_session()["messages"] == []
    st.open_connect()
    st.connect_saved_robot("R02", True)
    QTest.qWait(40)
    assert st.active_session()["serverId"] != old_srv_id
    hosts_in_new = [r["host"] for r in st.active_session()["robots"]]
    assert hosts_in_new == ["192.0.2.11", "192.0.2.12"], f"inherited R01 must survive multi-append: {hosts_in_new}"
    assert st.settings["lastRobotId"] == "R02"

    # I5: remove_recent_device hides connected auto-remembered device WITHOUT deleting it from fleet
    del_before = len([c for c in api.calls if c[0] == "DELETE"])
    st.remove_recent_device("R02")
    QTest.qWait(30)
    assert "R02" in st.settings["hiddenRecentIds"]
    assert len([c for c in api.calls if c[0] == "DELETE"]) == del_before, "connected device must not be deleted on recent remove"

    # I4: Partial disconnect of R02 (lastRobotId) while R01 remains updates lastRobotId to R01
    st.disconnect_robot_host("192.0.2.12")
    QTest.qWait(40)
    assert [r["host"] for r in st.active_session()["robots"]] == ["192.0.2.11"]
    assert st.settings["lastRobotId"] == "R01"
    assert st.settings["lastDisconnectedByUser"] is False

    # I5: remove_recent_device hides ledger device from recent list without deleting it from fleet
    st.remove_recent_device("R01")
    QTest.qWait(30)
    assert "R01" in st.settings["hiddenRecentIds"]
    assert any(r["id"] == "R01" for r in api.robots), "formal ledger robot must not be deleted on recent remove"

    # I1: guard becoming invalid mid-request (404 on stale session) must NOT clear current serverId
    st_guard = TestAppState(pal)
    st_guard.api = api
    sid_g = st_guard.active_session()["id"]
    assert st_guard._ensure_server_session_ready(sid_g, guard=lambda: False) == ""
    assert st_guard.active_session()["serverId"] is None
    st_guard.active_session()["serverId"] = "srv-gone-404"
    st_guard.active_session()["serverConnectKey"] = "keep-me"
    guard_state = {"ok": True}
    orig_get = api.get
    def _get_flip_guard(p, q=None, timeout=30):
        guard_state["ok"] = False
        return orig_get(p, q, timeout=timeout)
    api.get = _get_flip_guard
    try:
        assert st_guard._ensure_server_session_id(sid_g, guard=lambda: guard_state["ok"]) == ""
        assert st_guard.active_session()["serverId"] == "srv-gone-404"
        assert st_guard.active_session()["serverConnectKey"] == "keep-me"
    finally:
        api.get = orig_get

    # Full disconnect sets lastDisconnectedByUser=True and prevents next startup auto-reconnect
    st.disconnect_robot()
    QTest.qWait(40)
    assert st.active_session()["robot"] is None
    assert st.settings["lastDisconnectedByUser"] is True

    # Verify lastDisconnectedByUser=True actually skips startup auto-reconnect
    before_calls = len(api.calls)
    st_skip = TestAppState(pal)
    st_skip.api = api
    st_skip.settings["lastRobotId"] = "R01"
    st_skip.settings["lastDisconnectedByUser"] = True
    st_skip._maybe_auto_reconnect()
    QTest.qWait(30)
    assert len(api.calls) == before_calls, "auto-reconnect must skip when lastDisconnectedByUser is True"

    # B4 (lightweight): serverStale=True skips auto-reconnect
    st_stale = TestAppState(pal)
    st_stale.api = api
    st_stale.s["serverStale"] = True
    st_stale.settings["lastRobotId"] = "R01"
    st_stale.settings["lastDisconnectedByUser"] = False
    st_stale._maybe_auto_reconnect()
    QTest.qWait(30)
    assert len(api.calls) == before_calls, "auto-reconnect must skip when serverStale is True"

    # Simulate fresh app startup with lastRobotId='R01' and lastDisconnectedByUser=False
    st2 = TestAppState(pal)
    st2.api = api
    st2.settings["lastRobotId"] = "R01"
    st2.settings["recentRobotIds"] = ["R01"]
    st2.settings["lastDisconnectedByUser"] = False
    st2._pending_live_text = "should not fire"
    st2._maybe_auto_reconnect()
    QTest.qWait(40)
    reconn_calls = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect" and c[2].get("authPolicy") == "key_only"]
    assert len(reconn_calls) == 1, "startup auto-reconnect must use key_only"
    assert st2.active_session()["robot"]["host"] == "192.0.2.11"
    assert st2._pending_live_text == "should not fire", "auto-reconnect must not consume pending intents"

    # Simulate offline startup auto-reconnect -> stays quietly disconnected with zero error toasts
    api.key_only_offline = True
    st3 = TestAppState(pal)
    st3.api = api
    st3.settings["lastRobotId"] = "R01"
    st3.settings["lastDisconnectedByUser"] = False
    st3._maybe_auto_reconnect()
    QTest.qWait(40)
    assert st3.active_session()["robot"] is None
    assert st3.s["autoReconnecting"] is False
    assert st3.s["toasts"] == [], f"offline auto-reconnect must stay quiet: {st3.s['toasts']}"

    sheet_w.close()
    app.processEvents()
    print("PASS: ConnectBody, B1/B4/I2/I3/I4/I5/N2, auto-remember, switch, auth expand, session inherit, key_only auto-reconnect")


if __name__ == "__main__":
    main()
