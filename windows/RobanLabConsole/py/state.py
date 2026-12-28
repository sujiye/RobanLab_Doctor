# -*- coding: utf-8 -*-
"""应用状态与业务流程：SwiftUI 版 AppState*.swift 的 Python 移植（适配当前 client/server.js）。"""
import base64
import json
import mimetypes
import os
import re
import threading
import traceback
import uuid
from pathlib import Path
from urllib.parse import urlparse, unquote

import requests
from PySide6.QtCore import QObject, Property, Signal, Slot, QTimer, QThread, Qt
from PySide6.QtGui import QGuiApplication

from api import APIClient, APIError
from formatting import now_ms, parse_iso_ms
from intents import (
    QUICK_ACTIONS, SLASH_COMMANDS, infer as infer_intent, label as intent_label,
    intent_tone, slash_matches, command_named, extract_ipv4, strip_ipv4,
    looks_like_problem, is_question_like,
)
from markdown_util import parse_markdown
from server_launcher import (
    ServerLauncher, settings_file, resolve_repo_path, find_node, seed_workspace,
    find_git_ssh,
)

DEFAULT_SETTINGS = {
    "theme": "light",
    "sshUser": "lemon",
    "sshPort": 22,
    "concurrency": 3,
    "serverURL": "http://127.0.0.1:8790",
    "repoPath": "",
}

SUGGESTION_TEXT = """我可以做这些事：
· 只读自检：检查 22 个关节、BodyHub、相机、电池与日志
· 修复计划：分组故障并查知识库，不动机器人
· 自动修复 dry-run：完整演练，真正执行前需要二次确认
· 零位标定 / 关节 ID 识别 / 视觉诊断

也可以直接用 /selfcheck、/plan、/auto、/calibrate、/diagnose。"""

RUN_DATA_KEYS = [
    "probe", "checks", "summary", "findings", "hypotheses", "repairCandidates",
    "needsUserInput", "units", "plans", "planSummary", "kbLookups", "recurrences",
    "safety", "repairParallel", "repair", "verify", "kbWrite", "baseline",
    "symptom", "visualEvidence", "generalDiagnosis", "general", "calibration",
    "jointIdentify", "reportPath", "reportMarkdown", "demo", "demoNote",
    "status", "command", "task", "mode",
]

RESULT_OVERLAY_KEYS = ["probe", "checks", "summary", "plans", "kbLookups", "planSummary", "safety"]


def new_id(prefix=""):
    return (prefix + "-" if prefix else "") + str(uuid.uuid4())


def sanitize_settings(src):
    s = dict(DEFAULT_SETTINGS)
    s.update(src or {})
    if s.get("theme") not in ("light", "dark"):
        s["theme"] = "light"
    try:
        s["sshPort"] = max(1, min(65535, int(s.get("sshPort") or 22)))
    except Exception:
        s["sshPort"] = 22
    try:
        s["concurrency"] = max(1, min(5, int(s.get("concurrency") or 3)))
    except Exception:
        s["concurrency"] = 3
    user = "".join(ch for ch in str(s.get("sshUser") or "lemon") if ch.isalnum() or ch in "_-")
    s["sshUser"] = user[:32] if user else "lemon"
    url = str(s.get("serverURL") or "").strip() or DEFAULT_SETTINGS["serverURL"]
    if not url.startswith("http://") and not url.startswith("https://"):
        url = "http://" + url
    s["serverURL"] = url
    s["repoPath"] = str(s.get("repoPath") or "").strip()
    return s


def merge_run_data(target, src):
    if not isinstance(src, dict):
        return
    for key in RUN_DATA_KEYS:
        if key in ("calibration", "calibrationPlan", "calibrationMeasurement", "calibrationOffset", "calibrationVerify"):
            continue
        val = src.get(key)
        if val is not None:
            target[key] = val
    cal_keys = {
        "calibrationPlan": "plan",
        "calibrationMeasurement": "measurement",
        "calibrationOffset": "offset",
        "calibrationVerify": "verify",
    }
    for src_key, dst_key in cal_keys.items():
        if src.get(src_key) is not None:
            cal = target.get("calibration")
            if not isinstance(cal, dict):
                cal = {}
                target["calibration"] = cal
            cal[dst_key] = src[src_key]
    if isinstance(src.get("calibration"), dict):
        target["calibration"] = src["calibration"]


class AppState(QObject):
    stateChanged = Signal()
    focusComposer = Signal()
    _dispatch = Signal(object)

    def __init__(self, palette, parent=None):
        super().__init__(parent)
        self.palette = palette
        self._dispatch.connect(self._on_dispatch, Qt.ConnectionType.QueuedConnection)
        self.settings = sanitize_settings(self._load_settings())
        self.api = APIClient(self.settings["serverURL"])
        self.launcher = ServerLauncher(log=self._log)
        self._log_path = None
        self._run_cancels = {}
        self._chat_cancel = None
        self._chat_holder = {}
        self._connect_intent = None
        self._did_auto_start = False
        self._booted = False
        self._repo = None
        self._pending_live_text = None
        self._live_connecting = False
        self._code_repair_gen = 0
        self._exec_confirm_gen = 0

        now = now_ms()
        self.s = {
            "settings": self.settings,
            "connectedToServer": False,
            "serverError": None,
            "serverLaunching": False,
            "serverBase": self.api.base_url,
            "status": None,
            "attention": None,
            "modelStatus": None,
            "modelTest": None,
            "modelSaving": False,
            "modelTestBusy": False,
            "kb": None,
            "reports": [],
            "reportContent": None,
            "reportID": None,
            "calibrationData": None,
            "artifactPath": "",
            "artifactText": "",
            "artifactError": None,
            "sessions": [],
            "activeSessionID": None,
            "runs": {},
            "runList": [],
            "currentRunID": None,
            "route": "chat",
            "calTab": "calibrate",
            "composerText": "",
            "pendingImages": [],
            "sheet": None,
            "toasts": [],
            "inspectorVisible": True,
            "composerFocusToken": 0,
            "connectHost": "",
            "connectUser": "",
            "connectPort": "",
            "connectProxy": "",
            "connectAck": False,
            "connectBusy": False,
            "approvalForm": {"checked": False, "motionAck": False, "stopPlan": ""},
            "pendingApproval": False,
            "controlRequest": None,
            "controlChecked": False,
            "kbQuery": "",
            "kbSegment": "all",
            "selectedCase": None,
            "reportFilter": "all",
            "reportQuery": "",
            "calibrationForm": {
                "jointId": 7, "layer": "pose", "expectedAngle": "0",
                "actualAngle": "", "sign": 1, "note": "", "capture": "",
            },
            "calVerifyJoint": "7",
            "calVerifyOffset": "",
            "calResult": None,
            "identifyResult": None,
            "identifyJoint": "",
            "diagnosis": self._empty_diagnosis(),
            "codeRepair": self._empty_code_repair(),
            "execConfirm": self._empty_exec_confirm(),
            "modelBusy": False,
            "quickActions": QUICK_ACTIONS,
            "slashCommands": SLASH_COMMANDS,
            "activeSession": None,
            "hasRunningRun": False,
            "runningRun": None,
            "currentRun": None,
            "approvalPlan": None,
            "isModelConfigured": False,
            "connectIntentNone": True,
        }
        self.palette.set_theme(self.settings["theme"])
        self.create_session()
        self.notify()

    # ------------------------------------------------------------------ infra
    def _empty_diagnosis(self):
        return {
            "description": "", "part": "arm", "since": "", "recent": "", "error": "",
            "images": [], "submitting": False,
            "obsScene": "", "obsRobotPose": "", "obsAffectedPart": "", "obsCables": "",
            "obsConnectors": "", "obsLeds": "", "obsScreenText": "", "obsDamage": "",
            "obsFacts": "", "obsUncertain": "",
            "result": None, "runID": None,
        }

    def _empty_code_repair(self):
        return {
            "targetPath": "", "resolvedMode": "", "edits": [], "reason": "",
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "backups": [], "pendingRollback": None, "busy": False, "error": None,
        }

    def _empty_exec_confirm(self):
        return {
            "command": "", "reason": "", "risk": [], "ack": False,
            "busy": False, "done": False, "result": None, "error": None,
        }

    def _log(self, *args):
        try:
            line = " ".join(str(a) for a in args)
            base = os.environ.get("APPDATA") or os.path.expanduser("~")
            p = Path(base) / "RobanLab Console" / "native.log"
            p.parent.mkdir(parents=True, exist_ok=True)
            with p.open("a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass

    def _on_dispatch(self, fn):
        try:
            fn()
        except Exception:
            traceback.print_exc()

    def ui(self, fn):
        if QThread.currentThread() == self.thread():
            fn()
        else:
            self._dispatch.emit(fn)

    def bg(self, fn):
        t = threading.Thread(target=fn, daemon=True)
        t.start()
        return t

    @Property("QVariant", notify=stateChanged)
    def state(self):
        return self.s

    def notify(self):
        s = self.s
        active = self.active_session()
        runs = s.get("runs", {})
        running = next((r for r in runs.values() if r.get("status") == "running"), None)
        s["activeSession"] = active
        s["hasRunningRun"] = running is not None
        s["runningRun"] = running
        s["currentRun"] = runs.get(s.get("currentRunID"))
        s["approvalPlan"] = active.get("lastPlan") if active else None
        ms = s.get("modelStatus")
        s["isModelConfigured"] = bool(isinstance(ms, dict) and ms.get("configured"))
        s["settings"] = self.settings
        s["serverBase"] = self.api.base_url
        s["runList"] = list(runs.values())
        self.stateChanged.emit()

    # ------------------------------------------------------------- persistence
    def _load_settings(self):
        try:
            p = settings_file()
            if p.is_file():
                return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            pass
        return {}

    def _save_settings(self):
        try:
            p = settings_file()
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(self.settings, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _apply_settings(self):
        self.settings = sanitize_settings(self.settings)
        self.api.update_base_url(self.settings["serverURL"])
        self.palette.set_theme(self.settings["theme"])
        self._save_settings()
        self.notify()

    @Slot(str, str, 'QVariant', 'QVariant', str, str)
    def save_settings_from_ui(self, theme, ssh_user, ssh_port, concurrency, server_url, repo_path):
        try:
            ssh_port = int(ssh_port)
        except Exception:
            ssh_port = 22
        try:
            concurrency = int(concurrency)
        except Exception:
            concurrency = 3
        self.settings.update({
            "theme": theme, "sshUser": ssh_user, "sshPort": ssh_port,
            "concurrency": concurrency, "serverURL": server_url, "repoPath": repo_path,
        })
        self._apply_settings()
        self.toast("设置已保存", "", "ok")
        self.refresh_all()

    @Slot()
    def reset_settings(self):
        repo = self.settings.get("repoPath", "")
        self.settings = dict(DEFAULT_SETTINGS)
        self.settings["repoPath"] = repo
        self._apply_settings()
        self.toast("已恢复默认设置", "机器人 IP 不在偏好中，无需清除", "ok")

    @Slot()
    def toggle_theme(self):
        self.settings["theme"] = "dark" if self.settings.get("theme") == "light" else "light"
        self._apply_settings()

    # ----------------------------------------------------------------- server
    def _status_sync(self, timeout=1.0):
        try:
            payload = self.api.get("/api/status", timeout=timeout)
            return {"status": payload, "connected": True, "error": None}
        except APIError as e:
            return {"status": None, "connected": False, "error": e.message}
        except Exception as e:
            return {"status": None, "connected": False, "error": str(e)}

    def _apply_status(self, res):
        self.s["status"] = res.get("status")
        self.s["connectedToServer"] = bool(res.get("connected"))
        self.s["serverError"] = res.get("error")
        status = res.get("status")
        if isinstance(status, dict) and status.get("model"):
            self.s["modelStatus"] = status["model"]
        self.notify()

    def _attention_sync(self):
        try:
            return self.api.get("/api/attention")
        except Exception as e:
            return {"ok": False, "path": "ATTENTION/ATTENTION.md", "markdown": "", "sha256": None,
                    "bytes": None, "loadedAt": None, "error": str(e)}

    def _model_sync(self):
        try:
            payload = self.api.get("/api/model")
            return payload.get("model")
        except Exception:
            return None

    def _refresh_all_sync(self):
        status = self._status_sync()
        if not status.get("connected"):
            self.ui(lambda: self._apply_status(status))
            return
        attention = self._attention_sync()
        model = self._model_sync()

        def apply():
            self._apply_status(status)
            self.s["attention"] = attention
            if model is not None:
                self.s["modelStatus"] = model
            self.notify()
        self.ui(apply)

    @Slot()
    def refresh_all(self):
        self.bg(self._refresh_all_sync)

    @Slot()
    def refresh_status(self):
        self.bg(lambda: self.ui(lambda: self._apply_status(self._status_sync())))

    @Slot()
    def load_attention(self):
        def work():
            data = self._attention_sync()
            self.ui(lambda: (self.s.__setitem__("attention", data), self.notify()))
        self.bg(work)

    @Slot()
    def boot(self):
        if self._booted:
            return
        self._booted = True
        if not self.s["sessions"]:
            self.create_session()

        def work():
            res = self._status_sync()
            self.ui(lambda: self._apply_status(res))
            if not res.get("connected") and not self._did_auto_start:
                self._did_auto_start = True
                self._auto_start_server()
            else:
                self._refresh_all_sync()
                self.ui(self.load_route_data)
        self.bg(work)

    def _resolve_repo(self):
        if self._repo and (Path(self._repo) / "client" / "server.js").is_file():
            return self._repo
        repo = resolve_repo_path(self.settings.get("repoPath", ""))
        if repo:
            self._repo = repo
            if self.settings.get("repoPath") != repo:
                self.settings["repoPath"] = repo
                self._save_settings()
                self.ui(self.notify)
        return repo

    def _auto_start_server(self):
        repo = self._resolve_repo()
        if not repo:
            self.ui(lambda: (self.s.__setitem__("serverError", "未找到仓库路径：请在设置里填写仓库根目录后点“启动本地服务”。"), self.notify()))
            return
        self._launch_server(repo)

    def _launch_server(self, repo):
        self.ui(lambda: (self.s.__setitem__("serverLaunching", True), self.notify()))
        try:
            self.launcher.launch(repo, self.settings["serverURL"])
        except Exception as e:
            self.ui(lambda err=str(e): (self.s.__setitem__("serverLaunching", False),
                                        self.toast("无法自动启动本地服务", err, "warn")))
            return

        def wait():
            ready = ServerLauncher.wait_ready(self.api.base_url)
            self.ui(lambda: self.s.__setitem__("serverLaunching", False))
            self._refresh_all_sync()
            if ready:
                self.ui(lambda: self.toast("本地服务已启动", repo, "ok"))
            else:
                self.ui(lambda: self.toast("本地服务未响应", "请检查 node 与仓库路径，或在设置里手动启动", "fail"))
        self.bg(wait)

    @Slot()
    def launch_local_server(self):
        if self.s.get("serverLaunching"):
            return
        repo = self._resolve_repo()
        if not repo:
            self.toast("未找到仓库路径", "请在设置里填写 RobanLab_Doctor 的根目录", "warn")
            return
        self._launch_server(repo)

    def stop_server(self):
        try:
            self.launcher.stop()
        except Exception:
            pass

    # ------------------------------------------------------------------ toast
    def toast(self, title, message="", tone="info"):
        item = {"id": new_id(), "title": str(title or ""), "message": str(message or ""), "tone": tone}
        self.s["toasts"].append(item)
        self.notify()
        QTimer.singleShot(4500, lambda i=item["id"]: self._remove_toast(i))

    def _remove_toast(self, item_id):
        self.s["toasts"] = [t for t in self.s["toasts"] if t.get("id") != item_id]
        self.notify()

    # --------------------------------------------------------------- sessions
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
    def create_session(self, title=None):
        now = now_ms()
        session = {
            "id": new_id("session"), "serverId": None, "serverConnectKey": None,
            "title": title or "新的诊断会话", "createdAt": now, "updatedAt": now,
            "robot": None, "status": "idle", "messages": [], "lastPlan": None,
        }
        self.s["sessions"].insert(0, session)
        self.s["activeSessionID"] = session["id"]
        self.s["route"] = "chat"
        self.notify()

    @Slot(str)
    def select_session(self, sid):
        if self.session_index(sid) is None:
            return
        if self.s.get("modelBusy"):
            self.stop_model_chat()
        self.s["activeSessionID"] = sid
        idx = self.session_index(sid)
        self.s["sessions"][idx]["updatedAt"] = now_ms()
        self.s["route"] = "chat"
        self.notify()

    @Slot(str)
    def delete_session(self, sid):
        self.s["sessions"] = [x for x in self.s["sessions"] if x.get("id") != sid]
        if self.s.get("activeSessionID") == sid:
            self.s["activeSessionID"] = self.s["sessions"][0]["id"] if self.s["sessions"] else None
        if not self.s["sessions"]:
            self.create_session()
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

    # ------------------------------------------------------------- connection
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
                payload = self.api.post("/api/connect", {
                    "sessionId": server_id, "host": robot.get("host"),
                    "user": robot.get("user"), "port": robot.get("port"),
                    "proxy": robot.get("proxy"),
                })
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
                                 "proxy": proxy or None, "connectedAt": now_ms(), "sshOk": True}
                    sess["robot"] = robot
                    sess["serverConnectKey"] = f"{host}|{user}|{port}|{proxy}"
                    sess["lastPlan"] = None
                    self.s["sessions"][idx] = sess
                    self.s["connectBusy"] = False
                    self.s["sheet"] = None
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
        self.s["sheet"] = None
        self.toast("已断开", "机器人地址已从会话内存清除", "ok")
        self.notify()
        if server_id:
            self.bg(lambda: self._safe_post("/api/disconnect", {"sessionId": server_id}))

    def _safe_post(self, path, body=None):
        try:
            return self.api.post(path, body or {})
        except Exception:
            return None

    # ------------------------------------------------------------------- runs
    def _subscribe_run(self, run_id, session_id):
        cancel = threading.Event()
        self._run_cancels[run_id] = cancel

        def work():
            try:
                for event in self.api.run_events(run_id, cancel):
                    self.ui(lambda ev=event: self.apply_run_event(ev, run_id, session_id))
                    if event.get("type") == "run-end":
                        break
            except APIError as e:
                self.ui(lambda m=e.message: self.handle_stream_failure(run_id, m))
            except Exception as e:
                self.ui(lambda m=str(e): self.handle_stream_failure(run_id, m))
            finally:
                self._run_cancels.pop(run_id, None)
        self.bg(work)

    def handle_stream_failure(self, run_id, message):
        run = self.s["runs"].get(run_id)
        if not run or run.get("status") != "running":
            return
        run["status"] = "failed"
        run["error"] = "事件流已断开；请检查本地客户端服务。"
        run["endedAt"] = now_ms()
        self.set_session_status(run.get("sessionLocalID"), "failed")
        self.toast("事件流已断开", message, "fail")
        self.notify()

    def apply_run_event(self, event, run_id, session_id):
        run = self.s["runs"].get(run_id)
        if not run:
            return
        etype = event.get("type")
        if etype == "hello":
            if event.get("demo") is not None:
                run["demo"] = bool(event.get("demo")) or run.get("demo", False)
            if event.get("command"):
                run["command"] = event.get("command")
            title = event.get("taskTitle")
            if title:
                run["label"] = title
        elif etype == "rules":
            run["rules"] = {"path": event.get("path"), "sha256": event.get("sha256"), "loadedAt": event.get("loadedAt")}
        elif etype == "phase":
            pid = event.get("id")
            if pid:
                phases = run["phases"]
                phase = next((p for p in phases if p.get("id") == pid), None)
                if phase is None:
                    phase = {"id": pid, "title": event.get("title") or pid,
                             "label": event.get("label") or event.get("title") or pid,
                             "status": event.get("status") or "start", "ms": None, "error": None}
                    phases.append(phase)
                for k in ("title", "label", "status", "ms", "error"):
                    if event.get(k) is not None:
                        phase[k] = event.get(k)
        elif etype == "log":
            logs = run["logs"]
            logs.append({"id": new_id(), "ts": now_ms(), "level": event.get("level") or "info",
                         "text": str(event.get("text") or "")[:4000]})
            if len(logs) > 900:
                del logs[:len(logs) - 900]
        elif etype == "patch":
            data = event.get("data")
            if isinstance(data, dict):
                merge_run_data(run["data"], data)
                self.s["runs"][run_id] = run
                self.register_plan(run, data, session_id)
                self.notify()
                return
        elif etype == "result":
            data = event.get("data")
            run["result"] = data
            if isinstance(data, dict):
                overlay = {k: data.get(k) for k in RESULT_OVERLAY_KEYS if data.get(k) is not None}
                merge_run_data(run["data"], overlay)
                safety = data.get("safety")
                if isinstance(safety, dict):
                    self.update_plan_safety(session_id, safety)
        elif etype == "fatal":
            run["error"] = event.get("message") or "运行失败"
        elif etype == "run-end":
            run["status"] = "failed" if event.get("ok") is False else "completed"
            run["endedAt"] = now_ms()
            if event.get("error"):
                run["error"] = event.get("error")
            elif event.get("ok") is False and not run.get("error"):
                run["error"] = "运行失败"
            if event.get("exitCode") is not None:
                run["exitCode"] = event.get("exitCode")
            self.s["runs"][run_id] = run
            self.finalize(run_id, session_id)
            return
        self.s["runs"][run_id] = run
        self.notify()

    def register_plan(self, run, data, session_id):
        if run.get("demo") or run.get("confirmed"):
            return
        plans = data.get("plans")
        summary = data.get("planSummary")
        idx = self.session_index(session_id)
        if plans is not None and summary is not None and idx is not None:
            robot = self.s["sessions"][idx].get("robot") or {}
            self.s["sessions"][idx]["lastPlan"] = {
                "at": now_ms(), "host": robot.get("host"), "runID": run.get("id"),
                "plans": plans, "planSummary": summary,
                "recurrences": data.get("recurrences") or [], "safety": data.get("safety"),
            }
        elif data.get("safety") is not None:
            self.update_plan_safety(session_id, data.get("safety"))

    def update_plan_safety(self, session_id, safety):
        idx = self.session_index(session_id)
        if idx is None:
            return
        plan = self.s["sessions"][idx].get("lastPlan")
        if plan:
            plan["safety"] = safety

    def finalize(self, run_id, session_id):
        run = self.s["runs"].get(run_id)
        if not run:
            return
        self.set_session_status(session_id, "completed" if run.get("status") == "completed" else "failed")
        action = run.get("action")
        result = run.get("result")
        if action == "visual" and result is not None:
            self.s["diagnosis"]["result"] = result
            self.s["diagnosis"]["runID"] = run.get("id")
        elif action in ("calibration", "calibration-verify") and result is not None:
            self.s["calResult"] = result
        elif action == "joint-identify" and result is not None:
            self.s["identifyResult"] = result
        if self.s.get("pendingApproval"):
            self.s["pendingApproval"] = False
            idx = self.session_index(session_id)
            session = self.s["sessions"][idx] if idx is not None else None
            plan = session.get("lastPlan") if session else None
            if plan and self._plan_fresh(plan) and self._plan_ready(plan) and not self._plan_blocked(plan):
                self.s["approvalForm"] = {"checked": False, "motionAck": False, "stopPlan": ""}
                self.s["sheet"] = "approval"
            else:
                self.toast("计划不可执行", "没有可自动执行的安全计划", "warn")
        if run.get("demo") and run.get("status") == "completed":
            self.toast("演示完成", run.get("label") or "", "ok")
        self.notify()
        self.refresh_status()

    @staticmethod
    def _plan_fresh(plan):
        return bool(plan) and (now_ms() - int(plan.get("at") or 0)) < 20 * 60 * 1000

    @staticmethod
    def _plan_ready(plan):
        return any(p.get("status") == "ready" for p in (plan.get("plans") or []))

    @staticmethod
    def _plan_blocked(plan):
        safety = plan.get("safety") or {}
        return safety.get("approved") is False or bool(safety.get("violations"))

    @Slot(str, str, 'QVariant', 'QVariant', str)
    def start_action_run(self, action, mode=None, params=None, approval=None, scenario=None):
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "同一时间只允许一个机器人任务", "warn")
            return
        session = self.active_session()
        if not session:
            return
        needs_robot = action not in ("demo", "visual")
        if needs_robot and not session.get("robot"):
            self.toast("请先连接机器人", "登记地址后才能运行该任务", "warn")
            self.open_connect()
            return
        att = self.s.get("attention") or {}
        if needs_robot and att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        sid = session["id"]
        settings = {"concurrency": self.settings.get("concurrency", 3)}

        def work():
            try:
                server_id = self._ensure_server_session_ready(sid)
                body = {
                    "sessionId": server_id, "action": action, "mode": mode,
                    "params": params, "approval": approval, "scenario": scenario,
                    "settings": settings,
                }
                try:
                    response = self.api.post("/api/runs", body)
                except APIError as e:
                    if e.status == 404:
                        idx = self.session_index(sid)
                        if idx is not None:
                            self.s["sessions"][idx]["serverId"] = None
                            self.s["sessions"][idx]["serverConnectKey"] = None
                        server_id = self._ensure_server_session_ready(sid)
                        body["sessionId"] = server_id
                        response = self.api.post("/api/runs", body)
                    else:
                        raise
                run_id = response.get("runId")
                label = response.get("label") or action
                demo = bool(response.get("demo")) if response.get("demo") is not None else action == "demo"

                def apply():
                    run = {
                        "id": run_id, "sessionLocalID": sid, "label": label, "action": action,
                        "command": mode or action, "mode": mode, "demo": demo,
                        "confirmed": bool(approval and approval.get("confirmRepair") is True),
                        "status": "running", "startedAt": now_ms(), "endedAt": None,
                        "phases": [], "logs": [], "data": {}, "result": None,
                        "error": None, "exitCode": None, "rules": None,
                    }
                    self.s["runs"][run_id] = run
                    self.s["currentRunID"] = run_id
                    self.append_to_session(sid, {"type": "run", "runId": run_id})
                    self.set_session_status(sid, "running")
                    if approval and approval.get("confirmRepair") is True:
                        idx = self.session_index(sid)
                        if idx is not None:
                            self.s["sessions"][idx]["lastPlan"] = None
                    self.notify()
                    self._subscribe_run(run_id, sid)
                self.ui(apply)
            except APIError as e:
                self.ui(lambda err=e: self.handle_start_error(err))
            except Exception as e:
                self.ui(lambda err=str(e): self.toast("启动失败", err, "fail"))
        self.bg(work)

    def handle_start_error(self, error):
        code = error.code or ""
        if code.startswith("PLAN_") or code in ("NO_READY_PLAN", "SAFETY_BLOCKED"):
            self.toast("计划不可用", error.message, "warn")
            if self.s.get("pendingApproval"):
                self.s["pendingApproval"] = False
                self.start_action_run("workflow", "plan")
            return
        if code in ("CONFIRM_REQUIRED", "MOTION_APPROVAL_REQUIRED", "STOP_PLAN_REQUIRED"):
            self.toast("确认信息不完整", error.message, "warn")
        else:
            self.toast("启动失败", error.message, "fail")

    # -------------------------------------------------------------- approval
    @Slot(str, str, str)
    def approval_field_changed(self, field, value, checked):
        # 兼容 QML 直接调用：field in checked/motionAck/stopPlan
        pass

    @Slot(str, 'QVariant')
    def set_approval_field(self, field, value):
        if field in ("checked", "motionAck", "stopPlan"):
            self.s["approvalForm"][field] = value
            self.notify()

    @Slot()
    def request_approval(self):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        plan = session.get("lastPlan")
        if plan and self._plan_fresh(plan) and self._plan_ready(plan) and not self._plan_blocked(plan):
            self.s["approvalForm"] = {"checked": False, "motionAck": False, "stopPlan": ""}
            self.s["sheet"] = "approval"
            self.notify()
        else:
            self.s["pendingApproval"] = True
            self.start_action_run("workflow", "plan")

    @Slot()
    def confirm_approval(self):
        plan = (self.active_session() or {}).get("lastPlan")
        if not plan:
            self.s["sheet"] = None
            self.toast("计划已失效", "请重新运行只读计划", "warn")
            return
        if self._plan_blocked(plan):
            self.toast("安全审查未通过", "不能执行该计划", "fail")
            return
        if not self._plan_fresh(plan):
            self.s["sheet"] = None
            self.toast("计划已过期", "请重新运行只读计划", "warn")
            return
        form = self.s.get("approvalForm") or {}
        if not form.get("checked"):
            self.toast("请先勾选确认", "需要明确理解动作与影响", "warn")
            return
        motion = ((plan.get("safety") or {}).get("motionActions") or [])
        if motion:
            if not form.get("motionAck"):
                self.toast("需要逐次运动批准", "该计划包含运动动作", "warn")
                return
            if len(str(form.get("stopPlan") or "").strip()) < 6:
                self.toast("请填写立即停止方式", "至少 6 个字符；关闭网页/断开 SSH 不算停止", "warn")
                return
        approval = {
            "checked": True, "confirmRepair": True,
            "motionAck": True if motion else None,
            "motionApproved": True if motion else None,
            "stopPlan": form.get("stopPlan") if motion else None,
            "controlApproved": None,
        }
        self.s["sheet"] = None
        self.start_action_run("workflow", "auto", approval=approval)

    @Slot(str, 'QVariant')
    def request_control(self, phase, joint_id=None):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        self.s["controlChecked"] = False
        self.s["controlRequest"] = {"id": new_id(), "phase": phase, "jointId": joint_id}
        self.s["sheet"] = "control"
        self.notify()

    @Slot()
    def confirm_control(self):
        if not self.s.get("controlChecked"):
            self.toast("请先勾选批准", "控制读需要逐次批准", "warn")
            return
        req = self.s.get("controlRequest") or {}
        self.s["sheet"] = None
        if self.s.get("route") == "diagnosis":
            # 从现场实测结果页批准控制读后，切回对话让用户直接看到读数结果
            self.s["route"] = "chat"
        params = {"phase": req.get("phase") or "baseline"}
        if req.get("jointId") is not None:
            params["jointId"] = req.get("jointId")
        self.start_action_run("joint-identify", params=params, approval={"controlApproved": True})

    @Slot()
    def request_cancel_run(self):
        self.s["sheet"] = "confirmStop"
        self.notify()

    @Slot()
    def cancel_active_run(self):
        run = next((r for r in self.s["runs"].values() if r.get("status") == "running"), None)
        if not run:
            return
        self.s["sheet"] = None
        cancel = self._run_cancels.get(run["id"])
        if cancel:
            cancel.set()
        self.toast("已停止本地进程", "机器人端已排队的指令可能继续执行，请现场确认", "warn")
        self.notify()
        self.bg(lambda rid=run["id"]: self._safe_post(f"/api/runs/{rid}/cancel", {}))

    # --------------------------------------------------------------- composer
    @Slot(str)
    def set_composer_text(self, text):
        self.s["composerText"] = text or ""
        self.notify()

    @Slot(str, 'QVariant')
    def set_ui(self, key, value):
        if key in ("kbQuery", "kbSegment", "reportFilter", "reportQuery", "calVerifyJoint",
                   "calVerifyOffset", "identifyJoint", "controlChecked", "connectHost", "connectUser",
                   "connectPort", "connectProxy", "connectAck", "inspectorVisible", "calTab"):
            self.s[key] = value
            self.notify()

    @Slot(str, 'QVariant')
    def set_form_field(self, which, field, value):
        if which == "calibration" and field in self.s["calibrationForm"]:
            self.s["calibrationForm"][field] = value
        elif which == "diagnosis" and field in self.s["diagnosis"]:
            self.s["diagnosis"][field] = value
        elif which == "approval" and field in self.s["approvalForm"]:
            self.s["approvalForm"][field] = value
        else:
            return
        self.notify()

    @Slot(str, result="QVariantList")
    def slash_matches(self, query):
        return slash_matches(query)

    @Slot(str, result="QVariant")
    def intent_meta(self, text):
        ms = self.s.get("modelStatus") or {}
        if ms.get("configured") and not (text or "").startswith("/"):
            return {"label": "模型", "tone": "violet", "symbol": "sparkles"}
        if not (text or "").strip():
            return {"label": "只读", "tone": "muted", "symbol": "lock.open"}
        it = infer_intent(text)
        return {"label": intent_label(it), "tone": intent_tone(it), "symbol": "lock.open"}

    @Slot(str, result="QVariantList")
    def markdown_blocks(self, source):
        return parse_markdown(source)

    @Slot()
    def focus_composer(self):
        self.s["composerFocusToken"] = int(self.s.get("composerFocusToken") or 0) + 1
        self.focusComposer.emit()
        self.notify()

    @Slot()
    def send_composer_message(self):
        text = str(self.s.get("composerText") or "").strip()
        pending = self.s.get("pendingImages") or []
        if not text and not pending:
            return
        if self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前运行结束", "warn")
            return
        if self.s.get("modelBusy"):
            self.toast("模型正在回复", "请先等回复结束或停止", "warn")
            return
        self.s["composerText"] = ""
        if pending:
            self.s["diagnosis"]["images"].extend(pending)
            self.s["pendingImages"] = []
            if text:
                desc = self.s["diagnosis"].get("description") or ""
                self.s["diagnosis"]["description"] = (desc + "\n" + text) if desc else text
            self.s["route"] = "diagnosis"
            self.notify()
            self.load_route_data()
            return
        sid = self.s.get("activeSessionID")
        if not sid:
            return
        self.append_to_session(sid, {"type": "user", "text": text})
        self.rename_session_if_default(sid, text)
        if text.startswith("/"):
            self.notify()
            self.execute_slash(text)
            return
        if re.search(r"模型设置|接入模型|API\s*Key|apiKey", text, re.I):
            self.s["sheet"] = "model"
            self.notify()
            return
        ip = extract_ipv4(text)
        sess = self.active_session() or {}
        connected = bool(sess.get("robot"))
        if connected and self.s.get("hasRunningRun"):
            self.toast("已有任务在运行", "请等待当前运行结束", "warn")
            return
        ms = self.s.get("modelStatus") or {}
        model_ready = bool(ms.get("configured"))
        if looks_like_problem(text) and (ip or connected or not is_question_like(text)):
            # 已配置模型：交给 Agent 自主调查（robot_exec SSH / 靶向实测 / 只读工作流 / 代码诊断），
            # 不再直接落入固定的 visual 脚本；若消息带了新的机器人地址且尚未连接，仍先做只读
            # SSH 验证自动连接，连接成功后进入模型对话由 Agent 决定下一步实测。
            if model_ready:
                robot = sess.get("robot") or {}
                if ip and (not connected or robot.get("host") != ip):
                    clean = strip_ipv4(text).strip() or "用户描述了机器人问题"
                    self._connect_for_live(sess["id"], ip, clean, then_model=True)
                else:
                    self.notify()
                    self.send_model_chat(text)
                return
            self._begin_live_diagnosis(text, ip)
            return
        if model_ready:
            self.notify()
            self.send_model_chat(text)
            return
        self.notify()
        self.handle_intent(infer_intent(text))

    # ------------------------------------------------------- 描述问题 → 自动连接 → 实测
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
                    robot = (payload.get("session") or {}).get("robot") if isinstance(payload, dict) else None
                    if not robot:
                        robot = {"host": ip, "user": user, "port": port,
                                 "proxy": None, "connectedAt": now_ms(), "sshOk": True}
                    sess["robot"] = robot
                    sess["serverConnectKey"] = f"{ip}|{user}|{port}|"
                    sess["lastPlan"] = None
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

    def execute_slash(self, text):
        name = text[1:].split(" ", 1)[0] if len(text) > 1 else ""
        if name == "probe":
            self.start_action_run("workflow", "probe")
            return
        cmd = command_named(name)
        if not cmd:
            self.append_note(f"未知命令 /{name}。可以试试 /selfcheck、/plan、/auto、/calibrate、/diagnose。")
            return
        run = cmd.get("run")
        if run == "selfcheck":
            self.start_action_run("workflow", "selfcheck")
        elif run == "plan":
            self.start_action_run("workflow", "plan")
        elif run == "auto":
            self.start_action_run("workflow", "auto")
        elif run == "approval":
            self.request_approval()
        elif run == "calibrate":
            self.go_calibration("calibrate")
        elif run == "identify":
            self.go_calibration("identify")
        elif run == "diagnosis":
            self.navigate("diagnosis")
        elif run == "reports":
            self.navigate("reports")
        elif run == "kb":
            self.navigate("kb")
        elif run == "safety":
            self.navigate("safety")
        elif run == "connect":
            self.open_connect()
        elif run == "demo":
            self.start_action_run("demo", scenario="camera")
        elif run == "model":
            self.s["sheet"] = "model"
            self.notify()
        else:
            self.append_note(f"未实现的命令 /{name}")

    @Slot('QVariant')
    def handle_intent(self, intent_obj):
        if not isinstance(intent_obj, dict):
            return
        kind = intent_obj.get("kind")
        if kind == "workflow":
            mode = intent_obj.get("mode") or "selfcheck"
            session = self.active_session()
            if intent_obj.get("requiresRobot") and not (session and session.get("robot")):
                self.open_connect(pending_intent=intent_obj)
                return
            self.start_action_run("workflow", mode)
        elif kind == "approval":
            self.request_approval()
        elif kind == "navigate":
            page = intent_obj.get("page")
            if page == "calibration":
                self.go_calibration(intent_obj.get("tab") or "calibrate")
            elif page:
                self.navigate(page)
        elif kind == "connect":
            self.open_connect()
        elif kind == "demo":
            self.start_action_run("demo", scenario="camera")
        elif kind == "model":
            self.s["sheet"] = "model"
            self.notify()
        elif kind == "cancel":
            self.request_cancel_run()
        elif kind == "chat":
            self.append_note("你好！我是本地诊断助手。\n\n" + SUGGESTION_TEXT)
        else:
            self.append_note(SUGGESTION_TEXT)

    # ---------------------------------------------------------------- routing
    @Slot(str)
    def navigate(self, page):
        self.s["route"] = page
        self.s["sheet"] = None
        self.notify()
        self.bg(self._load_route_data_sync)

    @Slot(str)
    def go_calibration(self, tab):
        self.s["calTab"] = tab or "calibrate"
        self.navigate("calibration")

    def _load_route_data_sync(self):
        route = self.s.get("route")
        if route == "kb":
            if self.s.get("kb") is None:
                self._load_kb_sync(False)
        elif route == "reports":
            items = self.s.get("reports") or []
            if not items:
                items = self._load_reports_sync()
            if self.s.get("reportID") is None and items:
                self._load_report_sync(items[0]["id"])
        elif route == "calibration":
            if self.s.get("calibrationData") is None:
                self._load_calibration_sync(False)

    @Slot()
    def load_route_data(self):
        self.bg(self._load_route_data_sync)

    # -------------------------------------------------------------- readonly
    def _load_kb_sync(self, force=False):
        if self.s.get("kb") is not None and not force:
            return
        try:
            payload = self.api.get("/api/kb")
            self.ui(lambda p=payload: (self.s.__setitem__("kb", p), self.notify()))
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("知识库加载失败", err, "fail"))

    @Slot()
    @Slot(bool)
    def load_kb(self, force=False):
        self.bg(lambda f=force: self._load_kb_sync(f))

    @Slot(str, str, str, str)
    def fleet_action(self, operation, value, host, password):
        if self.s.get("fleetBusy"):
            return
        previous = self.s.get("fleetResult") or {}
        self.s.update(fleetBusy=True, fleetMessage="", fleetResult={})
        self.notify()

        def finish(message, result=None, robots=None):
            if robots is not None:
                self.s["fleetRobots"] = robots
            self.s.update(fleetBusy=False, fleetMessage=message, fleetResult=result or {})
            self.notify()

        def task():
            try:
                if operation == "list":
                    data = self.api.get("/api/fleet")
                    self.ui(lambda: finish("", robots=data["robots"]))
                elif operation == "add":
                    from ipaddress import IPv4Address
                    data = self.api.post("/api/fleet/robot", {
                        "id": value.strip(), "host": str(IPv4Address(host.strip())), "createOnly": True})
                    self.ui(lambda: finish("已登记", robots=data["fleet"]["robots"]))
                elif operation == "compare":
                    data = self.api.post("/api/fleet/compare", {
                        "robotIds": json.loads(value), "password": password}, timeout=3900)
                    self.ui(lambda: finish(data.get("reason", "") + data.get("reportWarning", ""), data))
                elif operation == "repair" and value == previous.get("planId"):
                    candidate = previous["candidate"]
                    data = self.api.post("/api/fleet/compare/repair", {
                        "planId": value, "robotId": candidate["robotId"], "action": candidate["action"],
                        "confirm": True, "password": password}, timeout=4200)
                    status = "复检通过" if data["verified"] else "未通过复检，请人工检查"
                    details = " · ".join(t["id"] + " " + t["status"] for t in data["targets"])
                    record = "已记录经验" if data["recorded"] else "经验未写入"
                    message = f'{data["robotId"]}  {status} · {record}\n{details}'
                    self.ui(lambda: finish(message + data.get("reportWarning", "")))
                else:
                    self.ui(lambda: finish("操作已失效，请重新对比"))
            except Exception as exc:
                prefix = "请先核实设备状态，勿重复操作。" if operation == "repair" else ""
                self.ui(lambda msg=prefix + str(exc): finish(msg))

        self.bg(task)

    def _load_reports_sync(self):
        try:
            payload = self.api.get("/api/reports")
            items = payload.get("reports") or []
            self.ui(lambda p=items: (self.s.__setitem__("reports", p), self.notify()))
            return items
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("报告加载失败", err, "fail"))
            return []

    @Slot()
    @Slot(bool)
    def load_reports(self, force=False):
        self.bg(self._load_reports_sync)

    def _load_report_sync(self, rid):
        self.ui(lambda: (self.s.__setitem__("reportID", rid), self.s.__setitem__("reportContent", None), self.notify()))
        try:
            payload = self.api.get("/api/report", {"id": rid})
            def apply():
                if self.s.get("reportID") == rid:
                    self.s["reportContent"] = payload
                    self.notify()
            self.ui(apply)
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("报告读取失败", err, "fail"))

    @Slot(str)
    def load_report(self, rid):
        self.bg(lambda r=rid: self._load_report_sync(r))

    def _load_calibration_sync(self, force=False):
        if self.s.get("calibrationData") is not None and not force:
            return
        try:
            payload = self.api.get("/api/calibration")
            self.ui(lambda p=payload: (self.s.__setitem__("calibrationData", p), self.notify()))
        except Exception as e:
            self.ui(lambda err=str(e): self.toast("标定产物加载失败", err, "fail"))

    @Slot()
    @Slot(bool)
    def load_calibration(self, force=False):
        self.bg(lambda f=force: self._load_calibration_sync(f))

    @Slot(str)
    def open_artifact(self, path):
        self.s["artifactPath"] = path or ""
        self.s["artifactText"] = ""
        self.s["artifactError"] = None
        self.s["sheet"] = "artifact"
        self.notify()

        def work():
            try:
                payload = self.api.get("/api/artifact", {"path": path})
                def apply():
                    self.s["artifactPath"] = payload.get("path") or path
                    self.s["artifactText"] = payload.get("text") or ""
                    self.s["artifactError"] = None
                    self.notify()
                self.ui(apply)
            except Exception as e:
                self.ui(lambda err=str(e): (self.s.__setitem__("artifactError", err), self.notify()))
        self.bg(work)

    @Slot('QVariant')
    def open_case(self, item):
        self.s["selectedCase"] = item
        self.s["sheet"] = "caseDetail"
        self.notify()

    @Slot()
    def refresh_kb_payload(self):
        self.load_kb(True)

    @Slot(str, result=str)
    def image_url(self, path):
        try:
            return self.api.image_url(str(path or ""))
        except Exception:
            return ""

    @Slot(str)
    def copy_to_pasteboard(self, text):
        try:
            cb = QGuiApplication.clipboard()
            if cb:
                cb.setText(str(text or ""))
            self.toast("已复制", "", "ok")
        except Exception:
            self.toast("复制失败", "", "fail")

    # ------------------------------------------------------------- calibration
    @Slot()
    def submit_calibration(self):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        form = self.s["calibrationForm"]
        try:
            expected = float(str(form.get("expectedAngle") or "").strip())
        except Exception:
            self.toast("请填写期望角度", "", "warn")
            return
        params = {
            "jointId": form.get("jointId", 7), "layer": form.get("layer", "pose"),
            "expectedAngle": expected, "sign": form.get("sign", 1),
        }
        note = str(form.get("note") or "").strip()
        if note:
            params["note"] = note
        capture = form.get("capture") or ""
        if capture:
            params["capture"] = capture
        else:
            try:
                actual = float(str(form.get("actualAngle") or "").strip())
            except Exception:
                self.toast("请填写实际角度或选择 capture JSON", "", "warn")
                return
            params["actualAngle"] = actual
        self.start_action_run("calibration", params=params)

    @Slot()
    def submit_calibration_verify(self):
        att = self.s.get("attention") or {}
        if att.get("ok") is not True:
            self.toast("ATTENTION 不可读取", "所有机器人操作已被阻止", "fail")
            return
        session = self.active_session()
        if not session or not session.get("robot"):
            self.toast("请先连接机器人", "", "warn")
            self.open_connect()
            return
        try:
            joint = int(str(self.s.get("calVerifyJoint") or "").strip())
            if joint < 1 or joint > 22:
                raise ValueError
        except Exception:
            self.toast("关节 ID 必须是 1–22", "", "warn")
            return
        try:
            offset = float(str(self.s.get("calVerifyOffset") or "").strip())
        except Exception:
            self.toast("请填写期望 offset", "", "warn")
            return
        self.start_action_run("calibration-verify", params={"jointId": joint, "expectedOffset": offset})

    @Slot(str)
    def start_identify(self, phase):
        joint = None
        try:
            if str(self.s.get("identifyJoint") or "").strip():
                joint = int(str(self.s["identifyJoint"]).strip())
        except Exception:
            joint = None
        self.request_control(phase, joint if phase == "zero" else None)

    # ---------------------------------------------------------------- visual
    @Slot()
    def reset_diag_result(self):
        self.s["diagnosis"]["result"] = None
        self.s["diagnosis"]["runID"] = None
        self.notify()

    def _image_from_path(self, path):
        p = str(path or "")
        if p.startswith("file:"):
            try:
                p = unquote(urlparse(p).path)
                if re.match(r"^/[A-Za-z]:", p):
                    p = p[1:]
            except Exception:
                pass
        p = os.path.abspath(p)
        ext = Path(p).suffix.lower()
        mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext)
        if not mime:
            return None
        try:
            data = Path(p).read_bytes()
        except Exception:
            return None
        b64 = base64.b64encode(data).decode("ascii")
        return {"id": new_id(), "name": os.path.basename(p), "mime": mime,
                "dataUrl": f"data:{mime};base64,{b64}"}

    @Slot('QVariantList')
    def add_pending_images(self, paths):
        added = []
        for p in paths or []:
            item = self._image_from_path(p)
            if item:
                added.append(item)
            else:
                self.toast("读取图片失败", str(p), "fail")
        if added:
            self.s["pendingImages"].extend(added)
            self.notify()

    @Slot('QVariantList')
    def add_diagnosis_images(self, paths):
        added = []
        for p in paths or []:
            item = self._image_from_path(p)
            if item:
                added.append(item)
            else:
                self.toast("不支持的图片格式", "只支持 PNG / JPEG / WebP", "warn")
        if added:
            self.s["diagnosis"]["images"].extend(added)
            self.notify()

    @Slot(str)
    def remove_pending_image(self, image_id):
        self.s["pendingImages"] = [x for x in self.s["pendingImages"] if x.get("id") != image_id]
        self.notify()

    @Slot(str)
    def remove_diagnosis_image(self, image_id):
        self.s["diagnosis"]["images"] = [x for x in self.s["diagnosis"]["images"] if x.get("id") != image_id]
        self.notify()

    def _split_lines(self, text):
        return [x.strip() for x in str(text or "").split("\n") if x.strip()]

    def _observation_strings(self):
        d = self.s["diagnosis"]
        mapping = [
            ("scene", "obsScene"), ("robotPose", "obsRobotPose"), ("affectedPart", "obsAffectedPart"),
            ("cables", "obsCables"), ("connectors", "obsConnectors"), ("leds", "obsLeds"),
            ("screenText", "obsScreenText"), ("damage", "obsDamage"),
        ]
        out = {}
        for key, field in mapping:
            val = str(d.get(field) or "").strip()
            if val:
                out[key] = val
        return out

    def _has_observations(self):
        d = self.s["diagnosis"]
        return bool(self._observation_strings()) or bool(self._split_lines(d.get("obsFacts"))) or bool(self._split_lines(d.get("obsUncertain")))

    def _build_observations(self):
        d = self.s["diagnosis"]
        obs = dict(self._observation_strings())
        facts = self._split_lines(d.get("obsFacts"))
        if facts:
            obs["visibleFacts"] = facts
        uncertain = self._split_lines(d.get("obsUncertain"))
        if uncertain:
            obs["uncertainties"] = uncertain
        return obs

    @Slot()
    def submit_visual_diagnosis(self):
        d = self.s["diagnosis"]
        if d.get("submitting"):
            return
        desc = str(d.get("description") or "").strip()
        images = list(d.get("images") or [])
        if not desc and not images:
            self.toast("请填写描述或添加一张图片", "", "warn")
            return
        d["submitting"] = True
        self.notify()

        def work():
            image_paths = []
            try:
                for img in images:
                    payload = self.api.post("/api/uploads", {
                        "name": img.get("name"), "mime": img.get("mime"), "data": img.get("dataUrl"),
                    })
                    if not payload.get("path"):
                        raise APIError("上传未返回路径")
                    image_paths.append(payload["path"])
                obs_path = None
                if self._has_observations():
                    payload = self.api.post("/api/observations", {"observations": self._build_observations()})
                    if not payload.get("path"):
                        raise APIError("观察未返回路径")
                    obs_path = payload["path"]
            except APIError as e:
                self.ui(lambda err=e.message: (self.s["diagnosis"].__setitem__("submitting", False),
                                               self.notify(), self.toast("图片上传失败", err, "fail")))
                return
            params = {"part": d.get("part") or "arm"}
            if desc:
                params["description"] = desc
            if d.get("since"):
                params["since"] = d["since"]
            if d.get("recent"):
                params["recent"] = d["recent"]
            if d.get("error"):
                params["error"] = d["error"]
            if image_paths:
                params["images"] = image_paths
            if obs_path:
                params["observations"] = obs_path

            def start():
                self.s["diagnosis"]["submitting"] = False
                self.notify()
                self.start_action_run("visual", params=params)
                self.load_calibration(True)
            self.ui(start)
        self.bg(work)

    # ----------------------------------------------------------------- model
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

    def _update_model_message(self, message_id, fn):
        session = self.active_session()
        if not session:
            return
        for item in session.get("messages", []):
            if item.get("type") == "model":
                msg = item.get("message") or {}
                if msg.get("id") == message_id:
                    fn(msg)
                    return

    def _build_model_history(self, fallback_text):
        session = self.active_session()
        items = []
        if session:
            for item in session.get("messages", []):
                if item.get("type") == "user":
                    clean = str(item.get("text") or "").strip()
                    if clean:
                        items.append({"role": "user", "content": self._redact_ips(clean)[:6000]})
                elif item.get("type") == "model":
                    msg = item.get("message") or {}
                    clean = str(msg.get("text") or "").strip()
                    if clean and not msg.get("error"):
                        items.append({"role": "assistant", "content": clean[:6000]})
        if len(items) > 16:
            items = items[-16:]
        while items and items[0].get("role") != "user":
            items.pop(0)
        if not items or items[-1].get("role") != "user":
            items.append({"role": "user", "content": self._redact_ips(fallback_text or "")[:6000]})
        return items

    def _latest_completed_run(self):
        aid = self.s.get("activeSessionID")
        vals = [r for r in self.s["runs"].values() if r.get("sessionLocalID") == aid and r.get("status") == "completed"]
        if not vals:
            return None
        return max(vals, key=lambda r: r.get("startedAt") or 0)

    def _build_model_context(self):
        ctx = {"attention_ok": (self.s.get("attention") or {}).get("ok") is True}
        sha = (self.s.get("attention") or {}).get("sha256")
        if sha:
            ctx["attention_sha256"] = sha
        session = self.active_session()
        ctx["connected"] = bool(session and session.get("robot"))
        ms = self.s.get("modelStatus") or {}
        if ms.get("model"):
            ctx["model"] = ms["model"]
        run = self._latest_completed_run()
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
    def send_model_chat(self, text):
        ms = self.s.get("modelStatus") or {}
        if not ms.get("configured"):
            self.s["sheet"] = "model"
            self.notify()
            return
        if self.s.get("modelBusy"):
            self.toast("模型正在回复", "请等上一轮结束或先停止", "warn")
            return
        session = self.active_session()
        if not session:
            return
        msg_id = str(uuid.uuid4())
        message = {"id": msg_id, "text": "", "thinking": "", "tools": [], "proposal": None,
                   "notices": [], "error": None, "streaming": True}
        self.append_to_session(session["id"], {"type": "model", "message": message})
        self.s["modelBusy"] = True
        self.notify()
        history = self._build_model_history(text)
        context = self._build_model_context()
        sid = session["id"]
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
                for event in self.api.chat(body, cancel, holder):
                    self.ui(lambda ev=event: self.apply_chat(ev, msg_id))
                    if event.get("type") == "done":
                        break
            except Exception as e:
                if not cancel.is_set():
                    self.ui(lambda err=str(e): self._update_model_message(msg_id, lambda m: m.__setitem__("error", err)))
            def finish():
                self._update_model_message(msg_id, lambda m: m.__setitem__("streaming", False))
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

    def apply_chat(self, event, message_id):
        etype = event.get("type")
        if etype == "delta":
            self._update_model_message(message_id, lambda m: m.__setitem__("text", (m.get("text") or "") + (event.get("text") or "")))
        elif etype == "thinking":
            self._update_model_message(message_id, lambda m: m.__setitem__("thinking", (m.get("thinking") or "") + (event.get("text") or "")))
        elif etype == "tool_start":
            def add(m):
                m.setdefault("tools", []).append({
                    "name": event.get("name") or "tool",
                    "label": event.get("label") or event.get("name") or "工具",
                    "ok": None, "summary": None,
                })
            self._update_model_message(message_id, add)
        elif etype == "tool_done":
            def done(m):
                tools = m.setdefault("tools", [])
                for i in range(len(tools) - 1, -1, -1):
                    if tools[i].get("name") == (event.get("name") or "") and tools[i].get("ok") is None:
                        tools[i]["ok"] = event.get("ok")
                        tools[i]["summary"] = event.get("summary")
                        break
            self._update_model_message(message_id, done)
        elif etype == "proposal":
            params = event.get("params") or {}
            desc = params.get("description") if isinstance(params, dict) else None
            target_path = params.get("targetPath") if isinstance(params, dict) else None
            edits = params.get("edits") if isinstance(params, dict) else None
            cmd = params.get("command") if isinstance(params, dict) else None
            def prop(m):
                m["proposal"] = {
                    "action": event.get("action") or "", "label": event.get("label"),
                    "button": event.get("button"), "safe": event.get("safe"),
                    "reason": event.get("reason"), "description": desc,
                    "targetPath": target_path, "edits": edits, "command": cmd,
                }
            self._update_model_message(message_id, prop)
        elif etype == "notice":
            self._update_model_message(message_id, lambda m: m.setdefault("notices", []).append(event.get("text") or ""))
        elif etype == "error":
            self._update_model_message(message_id, lambda m: m.__setitem__("error", event.get("message") or "模型调用失败"))
        elif etype == "done":
            self._update_model_message(message_id, lambda m: m.__setitem__("streaming", False))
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
            if proposal.get("description"):
                self.s["diagnosis"]["description"] = proposal["description"]
            self.navigate("diagnosis")
        elif action == "demo":
            self.start_action_run("demo", scenario="camera")
        elif action == "connect_robot":
            self.open_connect()
        elif action == "open_kb":
            self.navigate("kb")
        elif action == "open_reports":
            self.navigate("reports")
        elif action == "open_safety":
            self.navigate("safety")

    # ------------------------------------------------ 高危命令人工确认（exec_confirm）
    def _exec_state(self):
        ec = self.s.get("execConfirm")
        if not isinstance(ec, dict):
            ec = self._empty_exec_confirm()
            self.s["execConfirm"] = ec
        return ec

    @Slot('QVariant')
    def open_exec_confirm(self, proposal):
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

    # ------------------------------------------------ 学生代码受控修复（code_repair）
    def _code_state(self):
        cr = self.s.get("codeRepair")
        if not isinstance(cr, dict):
            cr = self._empty_code_repair()
            self.s["codeRepair"] = cr
        return cr

    def _code_with_session(self, fn):
        """执行依赖服务端会话的代码修复请求；仅当 404 来自会话过期时重建并重试一次。"""
        session = self.active_session()
        if not session:
            raise APIError("本地会话不存在")
        sid = session["id"]
        server_id = self._ensure_server_session_ready(sid)
        try:
            return fn(server_id)
        except APIError as e:
            if e.status == 404 and not e.code:
                idx = self.session_index(sid)
                if idx is not None:
                    self.s["sessions"][idx]["serverId"] = None
                    self.s["sessions"][idx]["serverConnectKey"] = None
                server_id = self._ensure_server_session_ready(sid)
                return fn(server_id)
            raise

    def _code_fail(self, gen, message):
        if gen != self._code_repair_gen:
            return
        cr = self._code_state()
        cr["busy"] = False
        cr["error"] = message
        self.notify()

    @Slot('QVariant')
    def open_code_repair(self, proposal):
        if not isinstance(proposal, dict):
            return
        target = str(proposal.get("targetPath") or "").strip()
        if not target:
            self.toast("缺少目标脚本路径", "模型动作卡没有给出 targetPath，无法预览补丁", "warn")
            return
        edits = []
        raw_edits = proposal.get("edits")
        if isinstance(raw_edits, (list, tuple)):
            for e in raw_edits[:12]:
                if isinstance(e, dict) and isinstance(e.get("oldText"), str) and isinstance(e.get("newText"), str):
                    item = {"oldText": e.get("oldText"), "newText": e.get("newText")}
                    if isinstance(e.get("replaceAll"), bool):
                        item["replaceAll"] = e.get("replaceAll")
                    edits.append(item)
        elif raw_edits is not None and hasattr(raw_edits, "__len__") and not isinstance(raw_edits, (str, dict)):
            for e in list(raw_edits)[:12]:
                if isinstance(e, dict) and isinstance(e.get("oldText"), str) and isinstance(e.get("newText"), str):
                    edits.append({"oldText": e.get("oldText"), "newText": e.get("newText")})
        self._code_repair_gen += 1
        cr = self._code_state()
        cr.update({
            "targetPath": target, "resolvedMode": "", "edits": edits,
            "reason": str(proposal.get("reason") or ""), "planId": None,
            "preview": None, "apply": None, "rollback": None,
            "pendingRollback": None, "busy": False, "error": None,
        })
        self.s["sheet"] = "codeRepair"
        if not edits:
            cr["error"] = "模型没有给出具体替换内容（edits）。请让模型先只读检查脚本并给出最小替换，再重新提议。"
            self.notify()
            return
        self.notify()
        self._run_code_preview_async()

    @Slot()
    def run_code_preview(self):
        if self._code_state().get("busy"):
            return
        self._run_code_preview_async()

    def _run_code_preview_async(self):
        cr = self._code_state()
        if cr.get("busy") or not cr.get("targetPath"):
            return
        edits = list(cr.get("edits") or [])
        if not edits:
            cr["error"] = "没有可预览的替换内容（edits）。"
            self.notify()
            return
        gen = self._code_repair_gen
        target = str(cr.get("targetPath") or "")
        reason = str(cr.get("reason") or "")
        cr.update({"busy": True, "error": None, "planId": None, "preview": None,
                   "apply": None, "rollback": None, "pendingRollback": None})
        self.notify()

        def work():
            try:
                body = {"targetPath": target, "mode": "auto", "edits": edits}
                if reason:
                    body["reason"] = reason

                def call(sid):
                    req = dict(body)
                    req["sessionId"] = sid
                    return self.api.post("/api/code/preview", req, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["planId"] = payload.get("planId") if isinstance(payload, dict) else None
                    preview = payload.get("preview") if isinstance(payload, dict) else None
                    cur["preview"] = preview
                    if isinstance(preview, dict):
                        if preview.get("mode"):
                            cur["resolvedMode"] = preview["mode"]
                        if preview.get("targetPath"):
                            cur["targetPath"] = preview["targetPath"]
                    self.notify()
                    self.load_code_backups()

                self.ui(done)
            except APIError as e:
                self.ui(lambda err=e.message, g=gen: self._code_fail(g, err))
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    @Slot()
    def apply_code_repair(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        preview = cr.get("preview") or {}
        plan_id = cr.get("planId")
        if not isinstance(preview, dict) or not plan_id:
            cr["error"] = "没有有效的补丁预览计划，请先重新预览。"
            self.notify()
            return
        if preview.get("canApply") is not True:
            cr["error"] = "当前补丁未通过预检，服务端会拒绝写入。"
            self.notify()
            return
        gen = self._code_repair_gen
        base_hash = preview.get("baseHash")
        cr["busy"] = True
        cr["error"] = None
        cr["pendingRollback"] = None
        self.notify()

        def work():
            try:
                def call(sid):
                    return self.api.post("/api/code/apply", {
                        "sessionId": sid, "planId": plan_id,
                        "expectedBaseHash": base_hash, "confirm": True,
                    }, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    apply = payload.get("apply") if isinstance(payload, dict) else None
                    cur["apply"] = apply
                    cur["planId"] = None
                    cur["preview"] = None
                    cur["rollback"] = None
                    if isinstance(apply, dict):
                        if apply.get("targetPath"):
                            cur["targetPath"] = apply["targetPath"]
                        if apply.get("mode"):
                            cur["resolvedMode"] = apply["mode"]
                        vs = apply.get("verificationStatus")
                        if vs == "static_verified":
                            self.toast("补丁已写入", "静态复测通过；不会自动运行脚本，请现场验证后再运行", "ok")
                        elif vs == "partial_motion_unverified":
                            self.toast("补丁已写入", "静态复测通过，但脚本涉及运动；不会自动运行", "warn")
                        elif vs == "static_failed":
                            self.toast("补丁已写入但复测未通过",
                                       "已自动回滚" if apply.get("autoRolledBack") is True else "请检查结果并决定是否回滚", "fail")
                        else:
                            self.toast("补丁已写入", str(apply.get("status") or ""), "ok")
                    else:
                        self.toast("补丁已写入", "", "ok")
                    self.notify()
                    self.load_code_backups()
                    self.load_reports(True)

                self.ui(done)
            except APIError as e:
                def fail(err=e, g=gen):
                    if g != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["error"] = err.message
                    if err.code == "CLIENT_TIMEOUT":
                        # 请求超时但服务端可能已写入：撤掉一次性计划按钮，刷新备份让用户核对，避免重复提交。
                        cur["planId"] = None
                        cur["preview"] = None
                        self.toast("写入请求超时", "服务端可能已完成写入；请刷新备份确认，不要重复提交", "warn")
                        self.notify()
                        self.load_code_backups()
                        self.load_reports(True)
                    else:
                        self.toast("写入失败", err.message, "fail")
                        self.notify()
                self.ui(fail)
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    @Slot()
    def load_code_backups(self):
        cr = self._code_state()
        target = str(cr.get("targetPath") or "")
        if not target:
            return
        gen = self._code_repair_gen

        def work():
            try:
                def call(sid):
                    return self.api.get("/api/code/backups", {"sessionId": sid, "targetPath": target}, timeout=30)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    if cur.get("targetPath") == target:
                        cur["backups"] = payload.get("backups") or [] if isinstance(payload, dict) else []
                        self.notify()

                self.ui(done)
            except Exception:
                pass

        self.bg(work)

    @Slot('QVariant')
    def request_code_rollback(self, backup):
        if not isinstance(backup, dict):
            return
        cr = self._code_state()
        cr["pendingRollback"] = backup
        cr["error"] = None
        self.notify()

    @Slot()
    def cancel_code_rollback(self):
        cr = self._code_state()
        cr["pendingRollback"] = None
        self.notify()

    @Slot()
    def confirm_code_rollback(self):
        cr = self._code_state()
        if cr.get("busy"):
            return
        backup = cr.get("pendingRollback") or {}
        if not isinstance(backup, dict):
            return
        backup_path = str(backup.get("backupPath") or "")
        target = str(backup.get("targetPath") or cr.get("targetPath") or "")
        if not backup_path or not target:
            cr["error"] = "备份记录缺少路径，无法回滚。"
            self.notify()
            return
        mode = backup.get("mode") or cr.get("resolvedMode") or None
        gen = self._code_repair_gen
        cr["busy"] = True
        cr["error"] = None
        self.notify()

        def work():
            try:
                def call(sid):
                    body = {"sessionId": sid, "targetPath": target, "backupPath": backup_path, "confirm": True}
                    if mode:
                        body["mode"] = mode
                    return self.api.post("/api/code/rollback", body, timeout=120)

                payload = self._code_with_session(call)

                def done():
                    if gen != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["rollback"] = payload.get("rollback") if isinstance(payload, dict) else None
                    cur["pendingRollback"] = None
                    cur["apply"] = None
                    cur["preview"] = None
                    cur["planId"] = None
                    self.toast("已回滚到备份", os.path.basename(backup_path) or backup_path, "ok")
                    self.notify()
                    self.load_code_backups()
                    self.load_reports(True)

                self.ui(done)
            except APIError as e:
                def fail(err=e, g=gen):
                    if g != self._code_repair_gen:
                        return
                    cur = self._code_state()
                    cur["busy"] = False
                    cur["error"] = err.message
                    self.toast("回滚失败", err.message, "fail")
                    self.notify()
                self.ui(fail)
            except Exception as e:
                self.ui(lambda err=str(e), g=gen: self._code_fail(g, err))

        self.bg(work)

    # ------------------------------------------------------------- confirms
    @Slot()
    def perform_pending_confirmation(self):
        kind = self.s.get("sheet")
        if kind == "confirmStop":
            self.cancel_active_run()
        elif kind == "confirmDisconnect":
            self.disconnect_robot()
        elif kind == "confirmClearKey":
            self.s["sheet"] = None
            self.notify()
            self.clear_model_key()
        elif kind == "confirmResetSettings":
            self.s["sheet"] = None
            self.reset_settings()
        else:
            self.s["sheet"] = None
            self.notify()

    @Slot(str)
    def open_sheet(self, kind):
        self.s["sheet"] = kind or None
        self.notify()

    @Slot()
    @Slot(str)
    def close_sheet(self, *_):
        self.s["sheet"] = None
        self.notify()

    @Slot(bool)
    def set_inspector_visible(self, visible):
        self.s["inspectorVisible"] = bool(visible)
        self.notify()

    @Slot('QVariant')
    def set_selected_case(self, item):
        self.s["selectedCase"] = item
        self.notify()
