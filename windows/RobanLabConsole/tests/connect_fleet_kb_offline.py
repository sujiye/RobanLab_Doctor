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
        if path == "/api/reports":
            return {"ok": True, "reports": [
                {"id": "reports/fleet/acceptance-R09.md", "name": "acceptance-R09.md", "title": "Roban 单机综合验收报告 · R09", "kind": "fleet", "kindLabel": "实验室验机与对比", "mtime": 1700000000000, "size": 512}
            ]}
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
                "manualFaultNote": body.get("manualFaultNote") or "",
                "disabledJointIds": list(body.get("disabledJointIds") or []),
                "source": body.get("source") or "ledger",
            }
            if existing is not None:
                prev_lm = self.robots[existing].get("lastMotion")
                if prev_lm:
                    rec["lastMotion"] = dict(prev_lm)
                self.robots[existing] = rec
            else:
                self.robots.append(rec)
            return {"ok": True, "robot": rec, "fleet": {"robots": [dict(r) for r in self.robots], "summary": {"total": len(self.robots)}}}
        if path == "/api/fleet/robot/manual-pass":
            rid = body.get("robotId") or body.get("id")
            pass_ids = list(body.get("passJointIds") or [])
            revoke_ids = list(body.get("revokeJointIds") or [])
            target = next((r for r in self.robots if r["id"] == rid), None)
            if target is not None:
                lm = dict(target.get("lastMotion") or {})
                cur_abn = [j for j in (lm.get("abnormalJointIds") or []) if j not in pass_ids]
                cur_mp = sorted(set([j for j in (lm.get("manualPassedJointIds") or []) if j not in revoke_ids] + pass_ids))
                lm["abnormalJointIds"] = cur_abn
                lm["manualPassedJointIds"] = cur_mp
                target["lastMotion"] = lm
            return {
                "ok": True,
                "robot": target,
                "passedJointIds": pass_ids,
                "revokedJointIds": revoke_ids,
                "fleet": {"robots": [dict(r) for r in self.robots], "summary": {"total": len(self.robots)}},
            }
        if path == "/api/fleet/report":
            rid = body.get("robotId") or body.get("id") or "R09"
            return {
                "ok": True,
                "robotId": rid,
                "reportPath": f"reports/fleet/acceptance-{rid}.md",
                "recommendation": "测试结论",
                "markdown": f"# Roban 单机综合验收报告 · {rid}\n\n| 检查项 | 状态 | 详情 |\n|---|---|---|\n| servo_temperature | OK | 正常 |\n",
                "fleet": {"robots": [dict(r) for r in self.robots], "summary": {"total": len(self.robots)}},
            }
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
                match_idx = next((i for i, r in enumerate(sess["robots"]) if r["host"] == host), -1)
                rest = [r for r in sess["robots"] if r["host"] != host]
                if body.get("makePrimary"):
                    sess["robots"] = [rob] + rest
                elif match_idx >= 0:
                    nxt = list(sess["robots"])
                    nxt[match_idx] = rob
                    sess["robots"] = nxt
                else:
                    sess["robots"] = rest + [rob]
            else:
                sess["robots"] = [rob]
            return {
                "ok": True,
                "session": {"id": body["sessionId"], "robot": sess["robots"][0], "robots": list(sess["robots"])},
                "keyInstallResult": {"ok": True, "alreadyInstalled": not bool(body.get("password"))},
                "fleetSync": {"robotId": rid, "hostChanged": False, "previousHost": None, "created": created} if rid else None,
                "fleet": {"robots": [dict(r) for r in self.robots]},
            }
        if path == "/api/connect/primary":
            sess = self.sessions.setdefault(body["sessionId"], {"robots": []})
            sel = str(body.get("robot") or "").strip()
            idx = next(
                (i for i, r in enumerate(sess["robots"]) if sel in (str(r.get("host") or ""), str(r.get("id") or ""), str(r.get("robotId") or ""), str(r.get("alias") or ""))),
                -1,
            )
            if idx < 0:
                raise APIError("未知的机器人", status=409, code="ROBOT_NOT_FOUND")
            changed = idx > 0
            if idx > 0:
                sess["robots"].insert(0, sess["robots"].pop(idx))
            return {
                "ok": True,
                "changed": changed,
                "session": {"id": body["sessionId"], "robot": sess["robots"][0], "robots": list(sess["robots"])},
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

    # Verify strict vertical column alignment & zero horizontal overflow at both default (1000px page) and narrow (848px page) widths, including long status pills
    api.robots[0]["effectiveStatus"] = {"code": "fail", "label": "异常", "tone": "fail"}
    api.robots[1]["effectiveStatus"] = {"code": "unchecked", "label": "运动通过·待自检", "tone": "blue"}
    st.fleet_load_list()
    QTest.qWait(40)
    for page_w in (1000, 848):
        fleet_w.resize(page_w, 760)
        QTest.qWait(40)
        by_name = {it.objectName(): it for it in walk_items(fleet_root) if it.objectName()}
        cols = ("fleetRowCheck", "fleetRowIdCol", "fleetRowHostCol", "fleetRowModelCol", "fleetRowStatusCol", "fleetRowDetailText", "fleetRowActionCol")
        for col_prefix in cols:
            i1 = by_name.get(f"{col_prefix}-R01")
            i2 = by_name.get(f"{col_prefix}-R02")
            assert i1 is not None and i2 is not None, f"missing alignment probe {col_prefix} at {page_w}"
            x1 = i1.mapToItem(fleet_root, 0, 0).x()
            x2 = i2.mapToItem(fleet_root, 0, 0).x()
            assert abs(x1 - x2) < 0.5, f"{col_prefix} misaligned at w={page_w}: R01 x={x1}, R02 x={x2}"
        # Verify no column overlaps next column and action column stays inside page width
        ordered = ("fleetRowCheck", "fleetRowIdCol", "fleetRowHostCol", "fleetRowModelCol", "fleetRowStatusCol", "fleetRowActionCol")
        for rid in ("R01", "R02"):
            prev_right = -1.0
            for col_prefix in ordered:
                it = by_name[f"{col_prefix}-{rid}"]
                left = it.mapToItem(fleet_root, 0, 0).x()
                right = left + it.width()
                assert left >= prev_right - 0.5, f"{rid} {col_prefix} overlaps prev at w={page_w}: left={left}, prev_right={prev_right}"
                assert right <= page_w - 10, f"{rid} {col_prefix} overflows page at w={page_w}: right={right}"
                prev_right = right
    fleet_w.resize(1200, 760)
    QTest.qWait(30)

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
    fleet_root.setProperty("editManualFaultNote", "下巴相机松动")
    QTest.qWait(20)
    fleet_root.submitEdit()
    QTest.qWait(40)
    post_edit = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/fleet/robot" and c[2].get("notes") == "校准完成"]
    assert len(post_edit) == 1, f"fleet_save_robot not called: {api.calls}"
    assert post_edit[0][2].get("manualFaultNote") == "下巴相机松动"
    assert fleet_root.property("editingId") == "", "edit panel should close after save"

    # Verify per-joint manual pass & revoke in FleetPage (R09 has disabled [14, 15]; J16 is non-disabled abnormal)
    r09 = next(r for r in api.robots if r["id"] == "R09")
    r09["lastMotion"] = {"verdict": "abnormal", "abnormalJointIds": [16, 17], "recheckJointIds": [], "manualPassedJointIds": []}
    fleet_root.startEdit(r09)
    fleet_root.setProperty("editConfirmPickJoints", [16])
    QTest.qWait(20)
    fleet_root.submitManualPassJoints()
    QTest.qWait(40)
    mp_calls = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/fleet/robot/manual-pass"]
    assert len(mp_calls) == 1 and mp_calls[0][2]["passJointIds"] == [16], mp_calls
    assert to_py(fleet_root.property("editManualPassedJoints")) == [16]
    fleet_root.setProperty("editConfirmPickJoints", [16])
    QTest.qWait(20)
    fleet_root.submitRevokeManualPassJoints()
    QTest.qWait(40)
    mp_calls2 = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/fleet/robot/manual-pass"]
    assert len(mp_calls2) == 2 and mp_calls2[1][2]["revokeJointIds"] == [16], mp_calls2

    # Verify UNKNOWN model cleans to "" in edit dropdown & goTestJoints navigates to motion
    r09["model"] = "UNKNOWN"
    fleet_root.startEdit(r09)
    assert fleet_root.property("editModel") == "", "UNKNOWN model should clear for dropdown"
    fleet_root.goTestJoints()
    QTest.qWait(30)
    assert st.s["route"] == "motion", f"goTestJoints should navigate to motion, got {st.s['route']}"

    # Verify fleet_report jumps straight to ReportsPage with report selected (not modal sheet)
    fleet_root.reportRobot("R09")
    QTest.qWait(40)
    assert st.s["route"] == "reports" and st.s["sheet"] is None
    assert st.s["reportID"] == "reports/fleet/acceptance-R09.md"
    assert "Roban 单机综合验收报告 · R09" in (st.s["reportContent"] or {}).get("markdown", "")

    # Verify upgraded ReportsPage + RichText MarkdownView loads cleanly in light & dark
    for theme_name in ("light", "dark"):
        pal.set_theme(theme_name)
        st.notify()
        rep_w = load_qml("qml/pages/ReportsPage.qml", st, pal, fmt, width=1280, height=760)
        rep_w.close()
    pal.set_theme("light")
    st.disconnect_robot()
    QTest.qWait(30)

    fleet_w.close()
    print("PASS: FleetPage register, edit, model dropdown, manual fault note, per-joint manual pass/revoke, goTestJoints, report jump, and RichText ReportsPage")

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

    # Connect & switch to saved R01 -> sends append=True, makePrimary=True so R01 becomes primary while keeping previous device online
    st.open_connect()
    st.connect_saved_robot("R01")
    QTest.qWait(40)
    last_conn = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"][-1][2]
    assert last_conn["append"] is True and last_conn.get("makePrimary") is True
    assert st.active_session()["robot"]["host"] == "192.0.2.11"
    assert len(st.active_session()["robots"]) == 2
    assert st.settings["lastRobotId"] == "R01"

    # Explicit single-device replace (allow_multi=False / mode="replace") -> sends append=False and leaves only R01
    st.open_connect()
    st.connect_saved_robot("R01", False)
    QTest.qWait(40)
    last_conn_rep = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"][-1][2]
    assert last_conn_rep["append"] is False
    assert [r["host"] for r in st.active_session()["robots"]] == ["192.0.2.11"]

    # I3: auth failure expands password with installKey=True; if user unchecks installKey and enters wrong pwd, retry preserves False AND preserves append_primary intent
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
    last_retry_conn = [c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"][-1][2]
    assert last_retry_conn["append"] is True and last_retry_conn.get("makePrimary") is True, "password retry must preserve append_primary intent"
    api.fail_auth_host = None

    # N2: closing connect sheet resets multiMode & connectMode
    st.set_ui("connectMultiMode", True)
    st.close_sheet()
    assert st.s["connectMultiMode"] is False
    assert st.s["connectMode"] == "append_primary"

    # I2: Create new session -> inherits R01; appending R02 syncs inherited R01 first so both R01 and R02 exist in new isolated serverId, while keeping lastRobotId on primary R01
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
    assert st.settings["lastRobotId"] == "R01", "pure append must keep lastRobotId on primary R01"

    # Multi-robot switching: Topbar, ConnectBody deduplication, Inspector, CodeRepairBody, and zero re-SSH primary switch
    connect_calls_before = len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"])
    st.active_session()["lastPlansByHost"] = {"192.0.2.11": {"host": "192.0.2.11", "at": 12345}}
    st.active_session()["lastPlan"] = st.active_session()["lastPlansByHost"]["192.0.2.11"]
    st.s["calResult"] = {"stale": True}
    st.s["diagnosis"]["result"] = {"stale": True}
    st.set_primary_robot("R02")
    QTest.qWait(40)
    connect_calls_after = len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"])
    assert connect_calls_after == connect_calls_before, "set_primary_robot must not re-SSH via /api/connect"
    assert [r["host"] for r in st.active_session()["robots"]] == ["192.0.2.12", "192.0.2.11"]
    assert st.settings["lastRobotId"] == "R02"
    assert st.active_session()["lastPlan"] is None, "R01 plan must not leak into R02"
    assert st.s["calResult"] is None and st.s["diagnosis"]["result"] is None

    # Switching back to R01 restores R01's plan
    st.set_primary_robot("192.0.2.11")
    QTest.qWait(40)
    assert st.active_session()["robot"]["host"] == "192.0.2.11"
    assert st.active_session()["lastPlan"]["host"] == "192.0.2.11"

    # Verify Topbar, Inspector, CodeRepairBody QML load in both light & dark themes with 0 warnings
    for theme_name in ("light", "dark"):
        pal.set_theme(theme_name)
        st.notify()
        top_w = load_qml("qml/components/Topbar.qml", st, pal, fmt, width=1100, height=90)
        top_root = top_w.rootObject()
        lbl = next((it for it in walk_items(top_root) if it.objectName() == "topbarRobotLabel"), None)
        assert lbl is not None and lbl.property("text") == "R01 · +1", f"unexpected topbar label: {lbl.property('text') if lbl else None}"
        top_root.openDeviceMenu()
        QTest.qWait(30)
        assert top_root.property("deviceMenuOpen") is True
        top_root.closeDeviceMenu()
        QTest.qWait(20)
        assert top_root.property("deviceMenuOpen") is False
        top_w.close()

        ins_w = load_qml("qml/components/Inspector.qml", st, pal, fmt, width=360, height=640)
        ins_w.rootObject().setProperty("tab", 1)
        QTest.qWait(30)
        ins_w.close()

        st.open_code_repair_proactive()
        st.set_code_repair_field("requestedMode", "auto")
        assert st.s["codeRepair"]["robot"] is None, "proactive open must reset stale robot target to primary"
        cr_w = load_qml("qml/sheets/CodeRepairBody.qml", st, pal, fmt, width=760, height=640)
        cr_root = cr_w.rootObject()
        assert cr_root.property("showTargetRobotPicker") is True
        cr_root.pickTargetRobot("R02")
        QTest.qWait(20)
        assert st.s["codeRepair"]["robot"] == "R02"
        assert st.active_session()["robot"]["host"] == "192.0.2.11", "code repair target switch must not alter global primary"
        st.set_code_repair_field("requestedMode", "local")
        assert st.s["codeRepair"]["robot"] is None, "switching to local mode must clear remote robot target"
        assert cr_root.property("showTargetRobotPicker") is False
        cr_w.close()
        st.close_sheet()

        # ConnectBody recentDevices must exclude already-connected robots (R01 & R02)
        st.open_connect()
        cb_w = load_qml("qml/sheets/ConnectBody.qml", st, pal, fmt, width=468, height=560)
        cb_recent = to_py(cb_w.rootObject().property("recentDevices"))
        cb_recent_ids = [r.get("id") for r in cb_recent if isinstance(r, dict)]
        assert "R01" not in cb_recent_ids and "R02" not in cb_recent_ids, f"connected robots must be deduplicated from recentDevices: {cb_recent_ids}"
        cb_w.close()
        st.close_sheet()
    pal.set_theme("light")
    st.notify()

    # Main.qml: motion execution auto-closes Topbar deviceMenu while globalMotionBanner stays z:9999
    main_w = load_qml("qml/Main.qml", st, pal, fmt, width=1200, height=760)
    main_root = main_w.rootObject()
    topbar_item = next((it for it in walk_items(main_root) if hasattr(it, "openDeviceMenu") and it.property("deviceMenuOpen") is not None), None)
    assert topbar_item is not None, "Topbar with openDeviceMenu not found in Main.qml"
    topbar_item.openDeviceMenu()
    QTest.qWait(30)
    assert topbar_item.property("deviceMenuOpen") is True
    st.s["motion"]["executing"] = True
    st.notify()
    QTest.qWait(30)
    assert topbar_item.property("deviceMenuOpen") is False, "starting motion must auto-close topbar deviceMenu"
    st.s["motion"]["executing"] = False
    st.notify()
    main_w.close()

    # Order-only sync in _ensure_server_session_id calls /api/connect/primary instead of re-SSHing
    srv_id_now = st.active_session()["serverId"]
    api.sessions[srv_id_now]["robots"].reverse()  # server has [R02, R01], local has [R01, R02]
    prim_before = len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect/primary"])
    conn_before = len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"])
    st._ensure_server_session_id(st.active_session()["id"])
    assert len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect/primary"]) == prim_before + 1
    assert len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"]) == conn_before

    # I3: secondary-only order difference [A,B,C] vs [A,C,B] adopts server secondary order with zero re-SSH and zero /primary call
    st_sec = TestAppState(pal)
    st_sec.api = api
    s_sec = st_sec.active_session()
    s_sec["serverId"] = "srv-sec-order"
    ra = {"id": "R01", "host": "192.0.2.11", "port": 22, "alias": "robot-1"}
    rb = {"id": "R02", "host": "192.0.2.12", "port": 22, "alias": "robot-2"}
    rc = {"id": "R03", "host": "192.0.2.13", "port": 22, "alias": "robot-3"}
    s_sec["robots"] = [dict(ra), dict(rb), dict(rc)]
    s_sec["robot"] = dict(ra)
    api.sessions["srv-sec-order"] = {"robots": [dict(ra), dict(rc), dict(rb)]}
    prim_sec_0 = len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect/primary"])
    conn_sec_0 = len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"])
    st_sec._ensure_server_session_ready(s_sec["id"])
    assert len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect/primary"]) == prim_sec_0
    assert len([c for c in api.calls if c[0] == "POST" and c[1] == "/api/connect"]) == conn_sec_0
    assert [r["host"] for r in s_sec["robots"]] == ["192.0.2.11", "192.0.2.13", "192.0.2.12"]

    # B1: 404 recovery during set_primary_robot must NEVER send A's password to B, and failed recovery keeps primary on A
    st_b1 = TestAppState(pal)
    st_b1.api = api
    s_b1 = st_b1.active_session()
    s_b1["serverId"] = "srv-expired-404"
    s_b1["robots"] = [
        {"id": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22, "alias": "robot-1", "authMode": "password_memory"},
        {"id": "R02", "host": "192.0.2.12", "user": "lemon", "port": 22, "alias": "robot-2", "authMode": "key"},
    ]
    s_b1["robot"] = dict(s_b1["robots"][0])
    s_b1["sshPasswordsMem"] = {"192.0.2.11": "pwd-only-for-A"}
    s_b1["sshPasswordMem"] = "pwd-only-for-A"
    orig_post = api.post
    def _post_404_primary(p, b=None, timeout=30):
        if p == "/api/connect/primary" and (b or {}).get("sessionId") == "srv-expired-404":
            raise APIError("会话不存在", status=404)
        return orig_post(p, b, timeout=timeout)
    api.post = _post_404_primary
    try:
        # Failure case: B fails auth -> local primary MUST stay on A (192.0.2.11)
        api.fail_auth_host = "192.0.2.12"
        st_b1.set_primary_robot("R02")
        QTest.qWait(30)
        assert s_b1["robot"]["host"] == "192.0.2.11", "failed 404 recovery must not leave local primary on B"
        api.fail_auth_host = None

        # Success case: 404 recovery connects B without A's password and connects A with A's password
        calls_start = len(api.calls)
        st_b1.set_primary_robot("R02")
        QTest.qWait(30)
        rec_conns = [c[2] for c in api.calls[calls_start:] if c[0] == "POST" and c[1] == "/api/connect"]
        conn_b = next(c for c in rec_conns if c["host"] == "192.0.2.12")
        conn_a = next(c for c in rec_conns if c["host"] == "192.0.2.11")
        assert "password" not in conn_b, f"A's password leaked into B during 404 recovery: {conn_b}"
        assert conn_a.get("password") == "pwd-only-for-A", f"A should keep its own password: {conn_a}"
        assert s_b1["robot"]["host"] == "192.0.2.12"
        assert s_b1["sshPasswordMem"] is None
    finally:
        api.post = orig_post
        api.fail_auth_host = None

    # I1: reconnecting the same primary robot clears its stale lastPlan
    s_cur = st.active_session()
    s_cur["lastPlansByHost"] = {"192.0.2.11": {"host": "192.0.2.11", "at": 99999}}
    s_cur["lastPlan"] = s_cur["lastPlansByHost"]["192.0.2.11"]
    st.open_connect()
    st.connect_saved_robot_mode("R01", "append")
    QTest.qWait(40)
    assert st.active_session()["lastPlan"] is None, "reconnecting same primary robot must clear invalidated lastPlan"

    # I2: stale disconnect callback whose _connect_gen was superseded must not overwrite newer state
    st_i2 = TestAppState(pal)
    st_i2.api = api
    s_i2 = st_i2.active_session()
    s_i2["serverId"] = "srv-i2"
    api.sessions["srv-i2"] = {"robots": [dict(ra), dict(rb)]}
    s_i2["robots"] = [dict(ra), dict(rb)]
    s_i2["robot"] = dict(ra)
    orig_post_i2 = api.post
    def _post_supersede_disc(p, b=None, timeout=30):
        if p == "/api/disconnect":
            # Simulate a newer operation bumping _connect_gen before disconnect returns
            st_i2._connect_gen += 1
        return orig_post_i2(p, b, timeout=timeout)
    api.post = _post_supersede_disc
    try:
        st_i2.disconnect_robot_host("192.0.2.12")
        QTest.qWait(30)
        assert [r["host"] for r in s_i2["robots"]] == ["192.0.2.11", "192.0.2.12"], "superseded disconnect must not clobber robots"
    finally:
        api.post = orig_post_i2

    # Switch primary back to R02 so I4 test below disconnects primary R02 and verifies promotion to R01
    st.set_primary_robot("R02")
    QTest.qWait(40)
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
