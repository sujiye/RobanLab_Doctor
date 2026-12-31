"""QML entry point. All controllers share this QObject and its UI thread dispatcher."""
import os
import threading
import traceback
import warnings
from pathlib import Path
from PySide6.QtCore import QCoreApplication, QObject, Property, Signal, Slot, QTimer, QThread, Qt
from PySide6.QtQml import QQmlPropertyMap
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
from console_state.motion import MotionMixin
from console_state.chat_widgets import ChatWidgetsMixin
from console_state.inspection import InspectionMixin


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
    MotionMixin,
    ChatWidgetsMixin,
    InspectionMixin,
):
    stateChanged = Signal()
    composerTextChanged = Signal()
    focusComposer = Signal()
    requestImagePicker = Signal()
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
        self._notify_timer = None
        if QCoreApplication.instance() is not None:
            t = QTimer(self)
            t.setSingleShot(True)
            t.setInterval(70)
            t.timeout.connect(self.notify)
            self._notify_timer = t
        # 一次性把整个 state 转成 QVariantMap 存入 QQmlPropertyMap；
        # QML 侧统一读 app.stateStore.data，避免每个绑定各自触发一次完整深转换。
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            self._state_store = QQmlPropertyMap(self)
        self._state_store.insert("data", {})
        self._connect_intent = None
        self._did_auto_start = False
        self._booted = False
        self._repo = None
        self._pending_live_text = None
        self._live_connecting = False
        self._code_repair_gen = 0
        self._exec_confirm_gen = 0
        self._connect_gen = 0
        self._auto_reconnect_gen = 0
        self._auto_reconnect_attempted = False
        self._connect_password = ""
        self._retry_connect_mode = None
        self._kb_source_gen = 0
        self._kb_search_gen = 0
        self._kb_item_gen = 0
        self._motion_exec_gen = 0
        self._motion_case_gen = 0
        self._motion_prep_gen = 0
        self._motion_param_timer = None

        now = now_ms()
        self.s = {
            "settings": self.settings,
            "connectedToServer": False,
            "serverError": None,
            "serverLaunching": False,
            "serverStale": False,
            "serverBase": self.api.base_url,
            "status": None,
            "attention": None,
            "modelStatus": None,
            "modelTest": None,
            "modelSaving": False,
            "modelTestBusy": False,
            "kb": None,
            "kbLoading": False,
            "kbError": "",
            "kbCatalog": None,
            "kbCatalogLoading": False,
            "kbCatalogError": "",
            "kbHeatmap": None,
            "kbHeatmapLoading": False,
            "kbHeatmapError": "",
            "kbHeatmapDays": "",
            "kbHeatmapCallerGroup": "",
            "kbSearchQuery": "",
            "kbSearchResult": None,
            "kbSearchLoading": False,
            "kbViewMode": "browse",
            "kbItem": None,
            "kbItemLoading": False,
            "kbItemError": "",
            "kbItemSelection": None,
            "kbShowRawText": False,
            "kbLocalFilesAvailable": True,
            "kbSourceDetail": None,
            "kbSourceLoading": False,
            "motion": self._empty_motion(),
            "inspections": {},
            "activeInspectionMotion": None,
            "chatWidgetStates": {},
            "chatWidgetCatalog": {"registry": None, "loading": False, "error": ""},
            "fleetSummary": {},
            "fleetOpenRequest": 0,
            "fleetFocusRobotId": "",
            "fleetRobots": [],
            "fleetBusy": False,
            "fleetMessage": "",
            "fleetResult": {},
            "fleetBatch": None,
            "fleetBootstrapResult": None,
            "fleetRegisterToken": 0,
            "fleetEditToken": 0,
            "reports": [],
            "reportContent": None,
            "reportID": None,
            "reportError": "",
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
            "lastInspectRoute": "motion",
            "calTab": "calibrate",
            "composerText": "",
            "pendingImages": [],
            "uploadingImages": False,
            "sheet": None,
            "toasts": [],
            "inspectorVisible": False,
            "sidebarCollapsed": False,
            "composerFocusToken": 0,
            "connectHost": "",
            "connectRobotId": "",
            "connectUser": "",
            "connectPort": "",
            "connectProxy": "",
            "connectPasswordClearToken": 0,
            "connectInstallKey": True,
            "connectShowPassword": False,
            "connectAuthHint": "",
            "connectMultiMode": False,
            "connectMode": "append_primary",
            "connectAck": True,
            "connectBusy": False,
            "connectHostKeyChallenge": None,
            "autoReconnecting": False,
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
            "targetPath": "", "targets": [], "resolvedMode": "", "requestedMode": "auto", "robot": None,
            "taskMode": "repair", "instruction": "", "edits": [], "reason": "",
            "planId": None, "preview": None, "apply": None, "rollback": None,
            "inspectResult": None, "actionAnalysis": None, "inspectBatch": [],
            "batchPreviews": [], "batchApplies": [],
            "backups": [], "pendingRollback": None, "busy": False, "generating": False, "error": None,
        }

    def _empty_exec_confirm(self):
        return {
            "command": "", "reason": "", "risk": [], "ack": False,
            "busy": False, "done": False, "result": None, "error": None,
        }

    def _empty_motion(self):
        return {
            "registry": None, "loading": False, "error": None,
            "selectedCaseId": None, "casePreview": None, "preview": None, "caseLoading": False,
            "faultText": "", "faultLlmMode": "auto", "supportMode": "ground_then_suspended",
            "includeHead": True, "includeArms": True, "includeLegs": True, "saveToFleet": False,
            "faultDraft": None, "faultParsing": False, "faultError": None,
            "selectedJoints": [], "confirming": False, "confirmation": None,
            "plan": None, "planning": False, "planError": None, "planJumpSeq": 0,
            "prepared": None, "preparing": False, "prepareError": None, "prepareAlternatives": [],
            "mode": "simulate", "params": {},
            "paramsLoading": False, "paramAutoClamped": False, "previewStale": False,
            "runConfirmed": False,
            "approval": {
                "confirm": False, "motionApproved": False, "previewConfirmed": False,
                "operatorPresent": False, "workspaceClear": False, "supportConfirmed": False,
                "commissioningApproved": False, "stopPlan": "", "suspension": {},
            },
            "executing": False, "canceling": False, "cancelState": None,
            "executionKind": "",
            "executingPlanId": None, "executingSessionId": None, "executingTestId": None,
            "executeError": None, "record": None,
            "resetting": False, "needsReset": False, "resetPanelOpen": False,
            "resetConfirmed": False, "resetError": None, "resetResult": None,
            "resetPlanId": None, "resetSessionId": None, "lastPostOffsetDeg": None,
            "executions": [], "persistedExecutions": [], "executionsStale": False,
            "observing": False, "observeError": None,
            "observation": {
                "physicalMotionMatchesPreview": None, "directionCorrect": None,
                "visiblePoseOffset": None, "unusualNoiseOrSlip": None,
                "inabilityToHold": None, "notes": "",
            },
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

    @Property(QObject, constant=True)
    def stateStore(self):
        return self._state_store

    @Property(str, notify=composerTextChanged)
    def composerText(self):
        return str(self.s.get("composerText") or "")

    def notify_soon(self):
        # 高频流式事件（模型 delta / 运行日志）合并刷新，避免 UI 线程被逐条重绘占满。
        t = self._notify_timer
        if t is None:
            self.notify()
            return
        if not t.isActive():
            t.start()

    @staticmethod
    def _run_summary(run):
        if not isinstance(run, dict):
            return run
        out = {k: run.get(k) for k in (
            "id", "sessionLocalID", "label", "action", "command", "mode", "status", "demo", "confirmed",
            "startedAt", "endedAt", "error", "exitCode",
        )}
        logs = run.get("logs")
        out["logCount"] = len(logs) if isinstance(logs, list) else 0
        return out

    def _view_state(self, s, active, runs, running):
        # 给 QML 的精简快照：不再把 messages/logs 重复挂在多个派生字段上，且绝不向 QML 暴露密码字段。
        view = dict(s)
        view.pop("connectPassword", None)
        view["sessions"] = [
            {k: v for k, v in sess.items() if k not in ("messages", "sshPasswordMem", "sshPasswordsMem")}
            for sess in (s.get("sessions") or []) if isinstance(sess, dict)
        ]
        view["activeSession"] = (
            {k: v for k, v in active.items() if k not in ("messages", "sshPasswordMem", "sshPasswordsMem")}
            if isinstance(active, dict) else None
        )
        view["activeMessages"] = list(active.get("messages") or []) if isinstance(active, dict) else []
        view_runs = {}
        for rid, run in runs.items():
            if isinstance(run, dict):
                r = dict(run)
                logs = run.get("logs")
                if isinstance(logs, list):
                    # QML 只展示最近 80 条日志；完整日志仍保留在 Python 侧状态里。
                    r["logs"] = logs[-80:]
                    r["logCount"] = len(logs)
                view_runs[rid] = r
            else:
                view_runs[rid] = run
        view["runs"] = view_runs
        view["runningRun"] = self._run_summary(running)
        cur = runs.get(s.get("currentRunID"))
        if isinstance(cur, dict):
            cur_view = self._run_summary(cur)
            cur_view["rules"] = cur.get("rules")
            cur_view["phases"] = cur.get("phases") or []
            cur_view["logs"] = (cur.get("logs") or [])[-30:]
        else:
            cur_view = None
        view["currentRun"] = cur_view
        view["runList"] = [self._run_summary(r) for r in runs.values()]
        return view

    def notify(self):
        t = self._notify_timer
        if t is not None and t.isActive():
            t.stop()
        s = self.s
        active = self.active_session()
        runs = s.get("runs", {})
        running = next((r for r in runs.values() if r.get("status") == "running"), None)
        motion_st = s.get("motion") or {}
        motion_busy = bool(motion_st.get("executing") or motion_st.get("preparing") or motion_st.get("resetting"))
        insp_exec = bool((s.get("activeInspectionMotion") or {}).get("executing"))
        s["activeSession"] = active
        s["hasRunningRun"] = (running is not None) or motion_busy or insp_exec
        s["runningRun"] = running
        s["currentRun"] = runs.get(s.get("currentRunID"))
        s["approvalPlan"] = active.get("lastPlan") if active else None
        ms = s.get("modelStatus")
        s["isModelConfigured"] = bool(isinstance(ms, dict) and ms.get("configured"))
        s["settings"] = self.settings
        s["serverBase"] = self.api.base_url
        s["runList"] = list(runs.values())
        store = getattr(self, "_state_store", None)
        if store is not None:
            try:
                store.insert("data", self._view_state(s, active, runs, running))
            except Exception:
                traceback.print_exc()
        self.stateChanged.emit()

    # ------------------------------------------------------------------ toast
    @Slot(str)
    @Slot(str, str)
    @Slot(str, str, str)
    def toast(self, title, message="", tone="info"):
        item = {"id": new_id(), "title": str(title or ""), "message": str(message or ""), "tone": str(tone or "info")}
        self.s["toasts"].append(item)
        self.notify()
        QTimer.singleShot(4500, lambda i=item["id"]: self._remove_toast(i))

    def _remove_toast(self, item_id):
        self.s["toasts"] = [t for t in self.s["toasts"] if t.get("id") != item_id]
        self.notify()
