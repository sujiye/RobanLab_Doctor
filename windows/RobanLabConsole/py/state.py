"""QML entry point. All controllers share this QObject and its UI thread dispatcher."""
import os
import threading
import traceback
from pathlib import Path
from PySide6.QtCore import QObject, Property, Signal, QTimer, QThread, Qt
from api import APIClient
from formatting import now_ms
from intents import QUICK_ACTIONS, SLASH_COMMANDS
from server_launcher import ServerLauncher
from console_state.shared import DEFAULT_SETTINGS, SUGGESTION_TEXT, RUN_DATA_KEYS, RESULT_OVERLAY_KEYS, new_id, sanitize_settings, merge_run_data
from console_state.settings import SettingsMixin
from console_state.service import ServiceMixin
from console_state.sessions import SessionsMixin
from console_state.connection import ConnectionMixin
from console_state.runs import RunsMixin
from console_state.approval import ApprovalMixin
from console_state.composer import ComposerMixin
from console_state.live_diagnosis import LiveDiagnosisMixin
from console_state.pages import PagesMixin
from console_state.fleet import FleetMixin
from console_state.calibration import CalibrationMixin
from console_state.visual import VisualMixin
from console_state.model import ModelMixin
from console_state.commands import CommandsMixin
from console_state.code_repair import CodeRepairMixin


class AppState(
    QObject,
    SettingsMixin,
    ServiceMixin,
    SessionsMixin,
    ConnectionMixin,
    RunsMixin,
    ApprovalMixin,
    ComposerMixin,
    LiveDiagnosisMixin,
    PagesMixin,
    FleetMixin,
    CalibrationMixin,
    VisualMixin,
    ModelMixin,
    CommandsMixin,
    CodeRepairMixin,
):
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

    # ------------------------------------------------------------------ toast
    def toast(self, title, message="", tone="info"):
        item = {"id": new_id(), "title": str(title or ""), "message": str(message or ""), "tone": tone}
        self.s["toasts"].append(item)
        self.notify()
        QTimer.singleShot(4500, lambda i=item["id"]: self._remove_toast(i))

    def _remove_toast(self, item_id):
        self.s["toasts"] = [t for t in self.s["toasts"] if t.get("id") != item_id]
        self.notify()
