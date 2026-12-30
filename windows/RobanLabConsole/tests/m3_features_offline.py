# -*- coding: utf-8 -*-
"""Offline verification for M3 Windows native frontend features matching exact backend schemas."""
import os
import sys
from pathlib import Path
from unittest.mock import patch

os.environ.update(QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software", QML_DISABLE_DISK_CACHE="1")
_win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
if _win_fonts.is_dir():
    os.environ.setdefault("QT_QPA_FONTDIR", str(_win_fonts))
from PySide6.QtCore import QObject, QPoint, Qt, QUrl, QtMsgType, qInstallMessageHandler
from PySide6.QtQuickControls2 import QQuickStyle
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "py"))
from api import APIError
from formatting import Fmt
from state import AppState
from theme import Palette

SUSP_KEYS = [
    "dynamicLoadApproved", "anchorInspected", "legClearance", "cablesClear",
    "stableSuspension", "supervisorAndEmergencyStop", "suspendedOnly",
]


class StubAPI:
    base_url = "http://127.0.0.1:8790"

    def __init__(self, *args, **kwargs):
        self.calls = []
        self.disconnect_conflict = False
        self.host_key_changed = True
        self.diagnosed_paths = set()
        self.next_exec_result = None
        self.fleet_keep_j14 = False
        self.fleet_get_fail = False
        self.fleet_raw_override = None
        self.fleet_robots_live = [
            {"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14],
             "lastSelfcheck": {"status": "ok", "staleForCurrentHost": True}},
            {"id": "R02", "name": "二号机", "host": "192.0.2.12", "disabledJointIds": []},
        ]

    def image_url(self, path):
        return f"{self.base_url}/api/image?path={path}"

    def get(self, path, query=None, timeout=30):
        self.calls.append(("GET", path, dict(query or {})))
        if path == "/api/fleet":
            if self.fleet_get_fail:
                raise APIError("模拟台账接口不可达", status=503, code="FLEET_UNAVAILABLE")
            if self.fleet_raw_override is not None:
                return self.fleet_raw_override
            return {"robots": [dict(r) for r in self.fleet_robots_live]}
        if path.startswith("/api/sessions/"):
            return {"session": {"id": "srv-1", "robot": {"host": "192.0.2.11", "port": 22}}}
        if path == "/api/knowledge/heatmap":
            return {
                "axes": {"rows": [{"id": "K3", "label": "官方手册", "shortLabel": "K3 手册"}],
                         "cols": [{"id": "camera", "label": "相机"}]},
                "matrix": [{"rowId": "K3", "colId": "camera", "calls": 3, "hits": 3, "citations": 5, "hitRate": 100, "intensity": 1.0,
                            "topCitations": [{"targetId": "doc-cam", "targetTitle": "下巴相机排查", "calls": 3, "pages": [12, 15]}]}],
                "layerSummary": [{"layer": "K3", "calls": 3, "hits": 3, "citations": 5, "hitRate": 100}],
                "topItems": [{"id": "doc-cam", "title": "下巴相机排查", "layer": "K3", "calls": 5, "hits": 5, "pages": [12, 15]}],
                "recentCitations": [{"ts": "2026-12-29T10:00:00Z", "layer": "K3", "targetId": "doc-cam", "targetTitle": "下巴相机排查", "page": 12, "hit": True, "domainLabel": "相机", "caller": "api_search", "query": "下巴相机"}],
                "totals": {"totalCalls": 3, "totalHits": 3, "totalCitations": 5, "hitRate": 100, "activeLayers": 1, "uniqueTargets": 1, "maxCellCalls": 3},
            }
        if path == "/api/knowledge/catalog":
            return {"counts": {"k1Profiles": 2, "k2Experiments": 6, "k3Docs": 12, "k4Cases": 9}}
        if path == "/api/knowledge/search":
            q = (query or {}).get("q", "")
            if q == "__FORCE_ERR__":
                raise APIError("模拟检索服务异常", status=500, code="SEARCH_ERR")
            return {"query": q, "domain": "camera", "layers": {
                "K3": [{"id": "doc-cam", "title": q or "下巴相机排查", "snippet": "检查 USB 节点与摄像头帧率", "score": 9.2, "page": 12}]
            }}
        if path == "/api/report" and (query or {}).get("id") == "err-report":
            raise APIError("模拟报告读取失败", status=500, code="REPORT_ERR")
        if path == "/api/kb":
            return {"cases": [], "events": [], "summary": {"cases": 0}}
        if path == "/api/code/backups":
            return {"backups": [{"backupPath": "/tmp/demo.bak", "targetPath": "/tmp/demo.py", "mode": "remote", "robotAlias": (query or {}).get("robot")}]}
        if path == "/api/motion/case":
            return {"testCase": {"testId": (query or {}).get("id", "CP-HEAD-SWEEP"), "jointIds": [21, 22], "lifecycle": "hardware_approved"},
                    "schematicFrames": [], "previewFrames": [], "phaseTimeline": []}
        if path == "/api/motion/executions":
            return {"executions": [], "persistedExecutions": []}
        return {}

    def post(self, path, body=None, timeout=30):
        body = dict(body or {})
        self.calls.append(("POST", path, body))
        if path == "/api/sessions":
            return {"session": {"id": "srv-1"}}
        if path == "/api/connect":
            if self.host_key_changed and not body.get("resetHostKey"):
                # 真实服务端返回 oldFingerprints[] / newFingerprints[]
                raise APIError("目标主机当前指纹与台账记录不一致", status=409, code="SSH_HOST_KEY_CHANGED", data={
                    "robotId": body.get("robotId") or "R01",
                    "host": body["host"],
                    "port": body.get("port", 22),
                    "oldFingerprints": [{"fingerprint": "SHA256:OLD1", "keyType": "recorded"}],
                    "newFingerprints": [{"fingerprint": "SHA256:NEW2", "keyType": "ED25519"}],
                })
            return {"ok": True, "keyInstalled": bool(body.get("installKey")),
                    "session": {"id": "srv-1", "robot": {"host": body["host"], "user": body.get("user", "lemon"),
                                                         "port": body.get("port", 22), "robotId": body.get("robotId"),
                                                         "sshOk": True, "authMode": "password_memory" if (body.get("password") and not body.get("installKey")) else "key"}}}
        if path == "/api/disconnect":
            if self.disconnect_conflict:
                raise APIError("机器人正在执行运动测试，禁止断开", status=409, code="MOTION_BUSY")
            return {"ok": True}
        if path == "/api/motion/prepare":
            if body.get("testId") == "CP-ARMS-FULL":
                raise APIError("关节 J14 已隔离", status=409, code="FAULT_CONFLICT", data={
                    "recommendedAlternatives": [{"testId": "CP-ARM-RIGHT-NO-ABD", "title": "右臂免外展降级测试", "reason": "绕过 J14", "requiresSuspension": False}]
                })
            # 真实服务端返回对象结构 requiredApprovals
            return {
                "motionPlanId": "plan-m3-1", "mode": body.get("mode", "remote"), "trajectoryHash": "hash-1",
                "testCase": {"testId": body.get("testId"), "jointIds": [1, 2], "lifecycle": "simulation_checked",
                             "allowCommissioning": True, "requiresSuspension": True},
                "requiredApprovals": {
                    "suspensionRequired": True,
                    "commissioningRequired": True,
                    "suspensionKeys": list(SUSP_KEYS),
                },
                "suspensionKeys": list(SUSP_KEYS),
                "schematicFrames": [], "previewFrames": [], "plan": {"samples": [], "timeoutSec": 20, "jointIds": [1, 2]},
            }
        if path == "/api/motion/execute":
            if self.next_exec_result is not None:
                return self.next_exec_result
            return {
                "executionId": "exec-1", "testId": body.get("testId"), "mode": body.get("mode"),
                "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
                "result": {"errors": ["CANCELLED"], "stoppedSafely": False, "cancelled": True,
                           "cancelState": "executor_stopped", "controlReleased": False},
            }
        if path == "/api/motion/cancel":
            # 真实服务端返回 cancel_requested
            return {"ok": True, "cancelState": "cancel_requested", "message": "已发出取消请求，等待执行器停止"}
        if path == "/api/code/inspect":
            # 真实服务端返回 inspection，且 action-frames.js 使用 severity: "blocking"
            return {"ok": True, "inspection": {
                "targetPath": body["targetPath"], "mode": "local",
                "actionAnalysis": {"totalCalls": 1, "totalFrames": 5, "blockingCount": 2,
                                   "findings": [{"ruleId": "ACTION-JOINT-LIMIT", "severity": "blocking", "line": 12, "jointId": 14, "message": "J14 90° 超出软限位"}]}
            }}
        if path == "/api/code/diagnose":
            self.diagnosed_paths.add(body["targetPath"])
            return {"ok": True, "agent": {"diagnosis": {"faultCategory": "software_bug"}}}
        if path == "/api/code/generate-fix":
            if body.get("taskMode") == "repair" and body["targetPath"] not in self.diagnosed_paths:
                raise APIError("请先对当前文件执行诊断", status=428, code="DIAGNOSIS_REQUIRED")
            # 真实服务端返回 fixer.proposedPatch.{preview,edits,reason}
            return {
                "ok": True, "planId": "cp-1", "taskMode": body.get("taskMode"),
                "fixer": {
                    "status": "ready",
                    "proposedPatch": {
                        "targetPath": body["targetPath"],
                        "reason": "按需求增加日志" if body.get("taskMode") == "modify" else "修正超限角度",
                        "edits": [{"oldText": "a", "newText": "b"}],
                        "preview": {
                            "status": "ready", "canApply": True, "mode": "local", "targetPath": body["targetPath"],
                            "baseHash": "1111", "proposedHash": "2222",
                            "diff": {"unified": "--- a\n+++ b\n-a\n+b", "added": 1, "removed": 1, "hunks": 1},
                        },
                    },
                },
            }
        if path == "/api/motion/confirm-faults":
            # 模拟真实后端：保留台账固有故障关节（如 R01 的 J14）减去 clearJointIds 并合入 confirmedJointIds
            r01 = next((r for r in self.fleet_robots_live if r["id"] == "R01"), None)
            base = set((r01 or {}).get("disabledJointIds") or []) if self.fleet_keep_j14 else set()
            cleared = set(body.get("clearJointIds") or [])
            confirmed = set(body.get("confirmedJointIds") or [])
            eff = sorted((base - cleared) | confirmed)
            saved = bool(body.get("saveToFleet"))
            if saved and r01 is not None:
                r01["disabledJointIds"] = list(eff)
            return {"ok": True, "effectiveDisabledJointIds": eff, "clearJointIds": list(body.get("clearJointIds") or []), "savedToFleet": saved}
        if path == "/api/motion/clear-confirmation":
            return {"ok": True, "effectiveDisabledJointIds": []}
        if path == "/api/motion/plan":
            return {"steps": [], "summary": {}}
        if path == "/api/fleet/robot":
            return {"ok": True, "fleet": {"robots": [{"id": body["id"], "name": body.get("name", body["id"]), "host": body["host"], "disabledJointIds": [14]}]}}
        if path == "/api/ssh/bootstrap":
            # 真实 ssh-run.js 返回 alreadyInstalled: false 表示本次新安装
            return {"ok": True, "alreadyInstalled": False, "verifiedKeyAuth": True}
        return {"ok": True}


class DeferredAppState(AppState):
    """允许手动控制异步回调执行顺序，以测试乱序/迟到回调防护。"""
    def __init__(self, palette):
        self._defer_bg = False
        self._queued_bg = []
        super().__init__(palette)

    def _load_settings(self):
        return {}

    def bg(self, fn):
        if self._defer_bg:
            self._queued_bg.append(fn)
        else:
            fn()

    def flush_bg(self):
        while self._queued_bg:
            fn = self._queued_bg.pop(0)
            fn()


def main():
    qt_runtime_msgs = []
    def _qt_msg_handler(msg_type, ctx, msg):
        if msg_type in (QtMsgType.QtWarningMsg, QtMsgType.QtCriticalMsg, QtMsgType.QtFatalMsg):
            qt_runtime_msgs.append(str(msg))
    qInstallMessageHandler(_qt_msg_handler)
    QQuickStyle.setStyle("Basic")
    app = QApplication([])
    palette, fmt = Palette(), Fmt()
    with patch("state.APIClient", StubAPI), patch("state.ServerLauncher", StubAPI):
        st = DeferredAppState(palette)

    # 1. ConnectBody 无明文默认口令 + 真实 oldFingerprints[]/newFingerprints[] 解析 + 迟到 409 防护 + sshPasswordMem 不进入 QML 快照
    connect_qml = (ROOT / "qml/sheets/ConnectBody.qml").read_text(encoding="utf-8")
    assert ("soft" + "dev") not in connect_qml and "123456" not in connect_qml
    st.open_connect()
    st.select_connect_fleet_robot("R01")
    assert st.s["connectHost"] == "192.0.2.11" and st.s["connectRobotId"] == "R01"
    st.set_ui("connectInstallKey", True)
    st.set_ui("connectAck", True)
    st.connect_robot()
    ch = st.s.get("connectHostKeyChallenge")
    assert ch and ch["code"] == "SSH_HOST_KEY_CHANGED", ch
    assert ch["oldFingerprint"] == "SHA256:OLD1" and ch["newFingerprint"] == "SHA256:NEW2" and ch["canReset"] is True, ch

    # 切走 host 后，迟到的旧 409 回调不得重新写入挑战；修改端口同样清除旧指纹挑战
    st._defer_bg = True
    st.connect_robot()
    st.set_ui("connectHost", "192.0.2.99")
    assert st.s["connectHostKeyChallenge"] is None and st.s["connectAck"] is False
    st.flush_bg()
    assert st.s["connectHostKeyChallenge"] is None, "切走地址后迟到的旧 409 不得写回挑战"
    st._defer_bg = False

    # 切换台账设备必须清空旧密码、确认勾选和安装公钥勾选，防止 R01 凭据漏给 R02
    st.select_connect_fleet_robot("R01")
    st.set_ui("connectPassword", "r01-secret-temp")
    st.set_ui("connectInstallKey", True)
    st.set_ui("connectAck", True)
    st.connect_robot()
    assert st.s["connectHostKeyChallenge"] is not None
    st.set_ui("connectPort", "2222")
    assert st.s["connectHostKeyChallenge"] is None, "修改端口必须清除旧指纹挑战"
    st.select_connect_fleet_robot("R02")
    assert st.s["connectPassword"] == "" and st.s["connectAck"] is False and st.s["connectInstallKey"] is False, "切换台账设备必须隔离旧凭据与授权"

    # 正常确认指纹更新并检查 sshPasswordMem 不泄露到 stateStore.data
    st.select_connect_fleet_robot("R01")
    st.set_ui("connectPassword", "temp-mem-only-test")
    st.set_ui("connectInstallKey", False)
    st.set_ui("connectAck", True)
    st.connect_robot()
    st.confirm_reset_host_key()
    conn_calls = [c for c in st.api.calls if c[1] == "/api/connect"]
    assert conn_calls[-1][2].get("resetHostKey") is True and conn_calls[-1][2].get("expectedFingerprint") == "SHA256:NEW2"
    qml_data = st.stateStore.value("data")
    assert "sshPasswordMem" not in (qml_data.get("activeSession") or {}), "sshPasswordMem 严禁进入 QML 快照"
    assert all("sshPasswordMem" not in s for s in (qml_data.get("sessions") or [])), "sshPasswordMem 严禁进入 sessions 快照"

    # 断开遇 409 保留本地连接
    st.api.disconnect_conflict = True
    st.disconnect_robot()
    assert st.active_session()["robot"] is not None
    st.api.disconnect_conflict = False
    st.disconnect_robot()
    assert st.active_session()["robot"] is None

    # 2. KBPage: 保留 days + recordTelemetry=0 + 迟到溯源回调不得覆盖关闭状态或新查询
    st.s["kbHeatmapDays"] = "7"
    st.s["kbSearchQuery"] = "下巴相机"
    st.kb_search()
    hm_calls = [c for c in st.api.calls if c[1] == "/api/knowledge/heatmap"]
    assert hm_calls[-1][2].get("days") == "7"
    st._defer_bg = True
    st.kb_inspect_source("K3", "旧来源")
    st.kb_clear_source_detail()
    st.flush_bg()
    assert st.s["kbSourceDetail"] is None, "关闭详情后迟到的溯源响应不得重新打开"
    st._defer_bg = False

    # 3. Motion: 真实对象 requiredApprovals（7 项吊挂逐项缺失均拦截）+ executor_stopped/controlReleased=False + 迟到 cancel_requested 防护 + 执行中切换用例保留取消状态
    st.run_proposal({"action": "motion_test", "testId": "CP-ARMS-FULL", "mode": "remote"})
    st.motion_prepare()
    assert st.s["motion"]["prepareAlternatives"][0]["title"] == "右臂免外展降级测试"
    st.motion_switch_alternative("CP-ARM-RIGHT-NO-ABD")
    st.motion_prepare()
    req = st.s["motion"]["prepared"]["requiredApprovals"]
    assert isinstance(req, dict) and req["suspensionRequired"] is True and req["commissioningRequired"] is True
    for k in ("confirm", "motionApproved", "previewConfirmed", "operatorPresent", "workspaceClear", "supportConfirmed"):
        st.set_motion_ui("approval." + k, True)
    st.set_motion_ui("approval.stopPlan", "断电")
    # 缺 commissioningApproved -> 拦
    st.motion_execute()
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls)
    st.set_motion_ui("approval.commissioningApproved", True)
    # 7 项吊挂逐项缺 1 项 -> 必须全部拦住
    for omit in SUSP_KEYS:
        for sk in SUSP_KEYS:
            st.set_motion_ui("suspension." + sk, sk != omit)
        st.motion_execute()
        assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), f"缺失吊挂项 {omit} 未拦住"
    # 7 项全部勾选 -> 允许执行，且返回 executor_stopped + controlReleased=False 时正确记录未释放
    for sk in SUSP_KEYS:
        st.set_motion_ui("suspension." + sk, True)
    st.motion_execute()
    assert any(c[1] == "/api/motion/execute" for c in st.api.calls)
    assert st.s["motion"]["record"]["result"]["cancelState"] == "executor_stopped"
    assert st.s["motion"]["record"]["result"]["controlReleased"] is False
    assert any("控制权未释放" in t["title"] for t in st.s["toasts"]), st.s["toasts"]

    # P0-2 回归：cancelled=False 且 cancelState=stop_unconfirmed_check_on_site 不得误提示“运动测试已完成”
    st.s["toasts"] = []
    st.api.next_exec_result = {
        "executionId": "exec-unconf", "testId": "CP-ARM-RIGHT-NO-ABD", "mode": "remote",
        "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
        "result": {"errors": ["STOP_UNCONFIRMED"], "stoppedSafely": False, "cancelled": False,
                   "cancelState": "stop_unconfirmed_check_on_site", "controlReleased": None},
    }
    st.motion_prepare()
    for k in ("confirm", "motionApproved", "previewConfirmed", "operatorPresent", "workspaceClear", "supportConfirmed", "commissioningApproved"):
        st.set_motion_ui("approval." + k, True)
    for sk in SUSP_KEYS:
        st.set_motion_ui("suspension." + sk, True)
    st.set_motion_ui("approval.stopPlan", "断电")
    st.motion_execute()
    assert any("运动停止状态未知" in t["title"] and t["tone"] == "fail" for t in st.s["toasts"]), st.s["toasts"]
    assert not any("运动测试已完成" in t["title"] for t in st.s["toasts"]), st.s["toasts"]
    st.api.next_exec_result = None

    # P0-1(R2/R3) 回归：迟到的默认 /api/motion/case 成功或失败回调均不得覆盖/清空已准备好的自定义预演轨迹
    st.s["motion"]["registry"] = {"joints": [{"id": i, "label": f"J{i}", "skeleton": {"parent": 0, "length": 0.03}} for i in range(1, 23)], "cases": []}
    st._defer_bg = True
    st.motion_select_case("CP-HEAD-SWEEP")
    late_case_cb = st._queued_bg.pop(0)
    st._defer_bg = False
    st.s["motion"]["prepared"] = {"motionPlanId": "custom-plan", "mode": "remote", "testCase": {"testId": "CP-HEAD-SWEEP"}}
    st.s["motion"]["preview"] = {"caseId": "CP-HEAD-SWEEP", "prepared": True, "durationSec": 12.52, "frames": [{"t": 12.52}]}
    late_case_cb()
    assert st.s["motion"]["preview"]["prepared"] is True and st.s["motion"]["preview"]["durationSec"] == 12.52
    # 模拟迟到 /case 失败（超时）同样不得清空自定义预演轨迹
    orig_get = st.api.get
    def failing_case_get(path, query=None, timeout=30):
        if path == "/api/motion/case":
            raise APIError("timeout", code="CLIENT_TIMEOUT")
        return orig_get(path, query, timeout)
    st.api.get = failing_case_get
    st._load_motion_case_sync("CP-HEAD-SWEEP", case_gen=st._motion_case_gen)
    st.api.get = orig_get
    assert st.s["motion"]["preview"] is not None and st.s["motion"]["preview"]["durationSec"] == 12.52, "迟到 /case 失败不得清空自定义预演轨迹"

    # P0-2(R3) 回归：真机返回 cancelled=False, cancelState=None, controlReleased=None 必须提示停止状态未知
    st.s["toasts"] = []
    st.api.next_exec_result = {
        "executionId": "exec-rel-null", "testId": "CP-ARM-RIGHT-NO-ABD", "mode": "remote",
        "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
        "result": {"errors": [], "stoppedSafely": None, "cancelled": False,
                   "cancelState": None, "controlReleased": None},
    }
    st.motion_select_case("CP-ARM-RIGHT-NO-ABD")
    st.motion_prepare()
    for k in ("confirm", "motionApproved", "previewConfirmed", "operatorPresent", "workspaceClear", "supportConfirmed", "commissioningApproved"):
        st.set_motion_ui("approval." + k, True)
    for sk in SUSP_KEYS:
        st.set_motion_ui("suspension." + sk, True)
    st.set_motion_ui("approval.stopPlan", "断电")
    st.motion_execute()
    assert any("运动停止状态未知" in t["title"] and t["tone"] == "fail" for t in st.s["toasts"]), st.s["toasts"]
    st.api.next_exec_result = None

    # P0-1 回归：从 remote 切换至 simulate 或重新 prepare 时立即清空旧计划与审批，且 preparing 期间禁止 execute
    st.motion_prepare()
    assert st.s["motion"]["prepared"] is not None
    st.set_motion_ui("mode", "simulate")
    assert st.s["motion"]["prepared"] is None, "切换执行模式必须立即清除旧预演计划"
    exec_count_before = sum(1 for c in st.api.calls if c[1] == "/api/motion/execute")
    st._defer_bg = True
    st.motion_prepare()
    assert st.s["motion"]["preparing"] is True and st.s["motion"]["prepared"] is None
    st.motion_execute()
    assert sum(1 for c in st.api.calls if c[1] == "/api/motion/execute") == exec_count_before, "重新预演期间不得执行旧计划"
    st.flush_bg()
    assert st.s["motion"]["preparing"] is False
    st._defer_bg = False

    # 执行期间切换用例：不得清除 executingPlanId / executing，且迟到 cancel_requested 不得覆盖终态
    st._motion_exec_gen += 1
    st.s["motion"]["executing"] = True
    st.s["motion"]["executingPlanId"] = "plan-active-1"
    st.s["motion"]["executingSessionId"] = "srv-1"
    st.s["motion"]["executingTestId"] = "CP-HEAD-SWEEP"
    st.motion_select_case("CP-GRIPPERS-SYNC")
    assert st.s["motion"]["executing"] is True and st.s["motion"]["executingPlanId"] == "plan-active-1"
    st._defer_bg = True
    st.motion_cancel()
    # 模拟执行已经终结为 control_released，之后迟到的 cancel_requested 回调才回来
    st.s["motion"]["executing"] = False
    st.s["motion"]["executingPlanId"] = None
    st.s["motion"]["cancelState"] = "control_released"
    st.flush_bg()
    assert st.s["motion"]["cancelState"] == "control_released", "迟到的 cancel_requested 不得覆盖已终结的 control_released"
    st._defer_bg = False

    # 4. CodeRepair: 真实 inspection + repair 自动先调 /api/code/diagnose + fixer.proposedPatch + 改目标立即失效旧计划/备份
    st.open_code_repair_proactive()
    st.set_code_repair_field("targetPath", "/tmp/demo.py")
    st.inspect_code_target()
    assert st.s["codeRepair"]["actionAnalysis"]["blockingCount"] == 2
    st.set_code_repair_field("taskMode", "repair")
    st.generate_code_fix()
    assert any(c[1] == "/api/code/diagnose" for c in st.api.calls), "repair 模式必须先调 /api/code/diagnose"
    assert st.s["codeRepair"]["planId"] == "cp-1" and st.s["codeRepair"]["preview"]["canApply"] is True
    assert len(st.s["codeRepair"]["backups"]) == 1
    # 修改目标路径必须立即作废 planId/preview/backups 并递增代次
    st.set_code_repair_field("targetPath", "/tmp/other.py")
    assert st.s["codeRepair"]["planId"] is None and st.s["codeRepair"]["preview"] is None and st.s["codeRepair"]["backups"] == []

    # 5. Fleet: name 字段 + 省略 disabledJointIds + bootstrap
    st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "user": "lemon", "port": 22,
                            "lastSelfcheck": {"status": "ok", "staleForCurrentHost": True}}]
    st.fleet_update_host("R01", "192.0.2.99", "更新一号机")
    upd_calls = [c for c in st.api.calls if c[1] == "/api/fleet/robot"]
    assert upd_calls[-1][2].get("name") == "更新一号机" and "label" not in upd_calls[-1][2] and "disabledJointIds" not in upd_calls[-1][2]
    st.fleet_bootstrap_keys('["R01"]', "")
    assert any(c[1] == "/api/ssh/bootstrap" for c in st.api.calls)
    assert st.s["fleetBootstrapResult"][0]["detail"] == "已安装公钥并验证免密", st.s["fleetBootstrapResult"]
    code_repair_qml = (ROOT / "qml/sheets/CodeRepairBody.qml").read_text(encoding="utf-8")
    assert 'modelData.severity === "blocking"' in code_repair_qml, "CodeRepairBody 必须按 action-frames.js 的 severity==='blocking' 展示阻断"

    # 6. 主题与意图断言 + QML 离屏渲染验证（含执行中独立取消按钮可见）
    palette.set_theme("light")
    assert palette.accentFg.name().lower() == "#4c7a1e"
    palette.set_theme("dark")
    assert palette.accentFg.name().lower() == "#c5e801"
    palette.set_theme("light")
    assert st.intent_meta("/code")["label"] == "代码修改"
    assert st.intent_meta("/motion")["label"] == "运动测试"

    view = QQuickWidget()
    view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    view.resize(1360, 900)
    warnings = []
    view.engine().setOutputWarningsToStandardError(False)
    view.engine().warnings.connect(lambda errs: warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        view.rootContext().setContextProperty(name, obj)
    view.setSource(QUrl.fromLocalFile(str(ROOT / "qml/Main.qml")))
    view.show()
    assert view.rootObject(), warnings
    # 执行中即使 prepared=None，页内与跨页全局取消按钮均必须可见，全局中止条 z >= 90 高于模态 Sheet，且 hasRunningRun=True
    st.s["motion"]["executing"] = True
    st.s["motion"]["prepared"] = None
    st.s["motion"]["executingTestId"] = "CP-HEAD-SWEEP"
    st.notify()
    assert st.s["hasRunningRun"] is True, "motion.executing 时 hasRunningRun 必须为 True"
    st.navigate("motion")
    QTest.qWait(180)
    cancel_btn = view.rootObject().findChild(QObject, "motionCancelBtn")
    assert cancel_btn is not None and cancel_btn.isVisible(), "执行中即使 prepared 为空，取消按钮也必须可见"
    # 切换到知识库页面，打开模态 sourceDetailPopup 时跨页全局中止条仍居顶(Overlay.overlay, z=9999)且可真实鼠标点击触发取消
    st.navigate("kb")
    st.s["kbSourceDetail"] = {"layer": "K1", "query": "Roban 1.0", "items": [{"layer": "K1", "title": "Roban 1.0", "snippet": "测试弹窗"}], "relatedItems": [], "error": ""}
    st.s["motion"]["canceling"] = False
    st.s["motion"]["executingPlanId"] = "plan-modal-click-1"
    st.s["motion"]["executingSessionId"] = "srv-1"
    st.notify()
    QTest.qWait(180)
    global_banner = view.rootObject().findChild(QObject, "globalMotionBanner")
    global_cancel_btn = view.rootObject().findChild(QObject, "globalMotionCancelBtn")
    assert global_banner is not None and global_banner.property("z") >= 9999, f"globalMotionBanner z 必须 >= 9999，实际为 {global_banner.property('z') if global_banner else None}"
    assert global_cancel_btn is not None and global_cancel_btn.isVisible(), "模态 Popup 打开时跨页运动取消按钮必须始终可见"
    # 真实点击 Overlay.overlay 上的 globalMotionCancelBtn
    st.api.calls.clear()
    btn_pos = global_cancel_btn.mapToScene(global_cancel_btn.boundingRect().center())
    QTest.mouseClick(view, Qt.LeftButton, Qt.NoModifier, QPoint(int(btn_pos.x()), int(btn_pos.y())))
    QTest.qWait(100)
    assert any(c[1] == "/api/motion/cancel" for c in st.api.calls), "模态 Popup 打开时真实鼠标点击全局取消条必须触发 /api/motion/cancel"
    st.kb_clear_source_detail()
    # 验证 700px 窗口下 SheetHost(codeRepair) 自动避让全局中止条高度不压顶
    view.resize(1360, 700)
    st.s["sheet"] = "codeRepair"
    st.notify()
    QTest.qWait(120)
    banner_h = float(view.rootObject().property("motionBannerHeight") or 0)
    assert banner_h >= 44, banner_h
    st.s["sheet"] = None
    view.resize(1360, 900)
    st.notify()
    # P0-1 回归：单跑运动时调 cancel_active_run() 应触发 motion_cancel 并正常关闭确认弹窗
    st.s["sheet"] = "confirmStop"
    st.s["motion"]["canceling"] = False
    st.s["motion"]["executingPlanId"] = "plan-stop-1"
    st.s["motion"]["executingSessionId"] = "srv-1"
    st.api.calls.clear()
    st.cancel_active_run()
    assert st.s["sheet"] is None, "cancel_active_run 必须关闭确认弹窗"
    assert any(c[1] == "/api/motion/cancel" for c in st.api.calls), "motion.executing 时 cancel_active_run 必须触发 /api/motion/cancel"
    st.s["motion"]["executing"] = False
    st.s["motion"]["canceling"] = False
    st.s["motion"]["executingPlanId"] = None
    st.notify()
    assert st.s["hasRunningRun"] is False

    # 切换隔离关节及全部 4 条隔离变更路径均必须作废旧 prepared 并复原 preview 为默认 3D 预演
    def _seed_prepared_with_custom_preview():
        st.s["motion"]["selectedCaseId"] = "CP-HEAD-SWEEP"
        st._default_motion_preview_by_case = {
            "CP-HEAD-SWEEP": {"caseId": "CP-HEAD-SWEEP", "prepared": False, "durationSec": 22.5, "frames": []}
        }
        st.s["motion"]["preview"] = {"caseId": "CP-HEAD-SWEEP", "prepared": True, "durationSec": 12.5, "frames": []}
        st.s["motion"]["prepared"] = {"motionPlanId": "old-plan", "disabledJointIds": [14], "testCase": {"testId": "CP-HEAD-SWEEP"}}
        st.s["motion"]["approval"]["confirm"] = True
    _seed_prepared_with_custom_preview()
    st.motion_toggle_joint(4)
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["approval"]["confirm"] is False
    assert st.s["motion"]["preview"]["prepared"] is False, "作废 prepared 时必须复原默认预演 preview"

    # P0-2(1) 确认隔离
    _seed_prepared_with_custom_preview()
    st.motion_confirm_faults()
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "确认隔离必须作废旧 prepared"
    # P0-2(2) + P0-3 回归：清除临时隔离仅清除临时追加关节，严禁误解除台账固有坏关节（如 R01 的 J14）
    _seed_prepared_with_custom_preview()
    st.s["fleetRobots"] = [{"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14]}]
    st.active_session()["robot"] = {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"
    st.s["motion"]["selectedJoints"] = [4, 14]
    st.s["motion"]["confirmation"] = {"effectiveDisabledJointIds": [4, 14]}
    st.api.fleet_keep_j14 = True
    st.api.calls.clear()
    st.motion_clear_confirmation()
    clear_calls = [c for c in st.api.calls if c[1] == "/api/motion/confirm-faults"]
    assert any(c[1] == "/api/fleet" for c in st.api.calls), "已连接机器人清除临时隔离前必须实时拉取 /api/fleet"
    assert clear_calls and clear_calls[-1][2].get("clearJointIds") == [4], f"只应清除临时关节 J4，不得包含台账固有坏关节 J14：{clear_calls}"
    assert st.s["motion"]["selectedJoints"] == [14], f"清除临时隔离后必须保留服务端回填的台账故障关节 [14]，实际为 {st.s['motion']['selectedJoints']}"
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "清除隔离必须作废旧 prepared"

    # P0-3(r4-1) 回归：写入台账(saveToFleet=True)后同步刷新台账缓存，紧接着清除临时隔离绝不误清刚写入台账的关节(如 J13)
    st.s["fleetRobots"] = []  # 故意清空旧缓存
    st.s["motion"]["selectedJoints"] = [13, 14]
    st.s["motion"]["saveToFleet"] = True
    st.api.calls.clear()
    st.motion_confirm_faults()
    r01_cached = next((r for r in (st.s.get("fleetRobots") or []) if r.get("id") == "R01"), None)
    assert r01_cached and 13 in (r01_cached.get("disabledJointIds") or []), f"saveToFleet 后必须同步刷新台账缓存：{st.s.get('fleetRobots')}"
    st.s["motion"]["saveToFleet"] = False
    st.s["motion"]["selectedJoints"] = [4, 13, 14]
    st.api.calls.clear()
    st.motion_clear_confirmation()
    clear_calls2 = [c for c in st.api.calls if c[1] == "/api/motion/confirm-faults"]
    assert clear_calls2 and clear_calls2[-1][2].get("clearJointIds") == [4], f"写入台账后立即清除只应清除临时 J4，实际：{clear_calls2}"
    assert st.s["motion"]["selectedJoints"] == [13, 14], f"刚写入台账的 J13 与原有 J14 均必须保留，实际：{st.s['motion']['selectedJoints']}"

    # P0-3(r4-2) 回归：已连接机器人但 GET /api/fleet 失败时必须阻断清除并 Toast 失败，绝不以过期/空缓存误清
    st.s["motion"]["selectedJoints"] = [4, 13, 14]
    st.s["toasts"] = []
    st.api.fleet_get_fail = True
    st.api.calls.clear()
    st.motion_clear_confirmation()
    assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), "台账拉取失败时严禁调用 /api/motion/confirm-faults"
    assert st.s["motion"]["selectedJoints"] == [4, 13, 14], "台账拉取失败时不得改动 selectedJoints"
    assert st.s["motion"]["confirming"] is False, "台账拉取失败阻断后必须复位 confirming"
    assert any(t.get("tone") == "fail" and "阻断" in t.get("title", "") for t in st.s["toasts"]), st.s["toasts"]
    st.api.fleet_get_fail = False

    # P0-1(r5 + r6) 回归：robots=[None] / disabledJointIds=None / 台账缺失 / 编号地址错配 / 重复记录均严格阻断清除并复位 confirming
    for bad_payload, desc in (
        ({"robots": [None]}, "robots 含非 dict 条目"),
        ({"robots": [{"id": "R01", "host": "192.0.2.11", "disabledJointIds": None}]}, "disabledJointIds=None"),
        ({"robots": [{"id": "R02", "host": "192.0.2.12", "disabledJointIds": []}]}, "带 robotId 但台账查无此机"),
        ({"robots": [
            {"id": "R01", "host": "192.0.2.11", "disabledJointIds": [14]},
            {"id": "R01", "host": "192.0.2.99", "disabledJointIds": []},
        ]}, "台账存在重复 ID"),
    ):
        st.s["motion"]["selectedJoints"] = [4, 14]
        st.s["toasts"] = []
        st.api.fleet_raw_override = bad_payload
        st.api.calls.clear()
        st.motion_clear_confirmation()
        assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), f"{desc} 必须阻断清除"
        assert st.s["motion"]["selectedJoints"] == [4, 14], f"{desc} 不得改动 selectedJoints"
        assert st.s["motion"]["confirming"] is False, f"{desc} 阻断后必须复位 confirming"
        assert any(t.get("tone") == "fail" and "阻断" in t.get("title", "") for t in st.s["toasts"]), (desc, st.s["toasts"])

    # P0-1(r6) 错配回归：R02@.11 与台账 R02@.12 + R01@.11(J14) 错配必须阻断清除
    st.active_session()["robot"] = {"id": "R02", "robotId": "R02", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R02"
    st.api.fleet_raw_override = {"robots": [
        {"id": "R02", "host": "192.0.2.12", "disabledJointIds": []},
        {"id": "R01", "host": "192.0.2.11", "disabledJointIds": [14]},
    ]}
    st.s["motion"]["selectedJoints"] = [4, 14]
    st.s["toasts"] = []
    st.api.calls.clear()
    st.motion_clear_confirmation()
    assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), "R02@.11 与台账错配必须阻断清除"
    assert st.s["motion"]["confirming"] is False, "错配阻断后必须复位 confirming"
    assert any(t.get("tone") == "fail" and "不一致" in t.get("message", "") for t in st.s["toasts"]), st.s["toasts"]
    st.api.fleet_raw_override = None
    st.active_session()["robot"] = {"id": "R01", "robotId": "R01", "host": "192.0.2.11", "user": "lemon", "port": 22}
    st.active_session()["serverConnectKey"] = "192.0.2.11|lemon|22||R01"

    # P0-2(r6) 回归：创建服务端会话期间头部插入新本地会话 B，sessions 必须保持 [B, A] 不被旧 idx 覆盖成 [A, A]
    orig_sessions = list(st.s["sessions"])
    orig_active_id = st.s["activeSessionID"]
    sess_a = {"id": "sess-A", "title": "A", "messages": [], "robot": None, "serverId": None}
    sess_b = {"id": "sess-B", "title": "B", "messages": [], "robot": None, "serverId": None}
    st.s["sessions"] = [sess_a]
    st.s["activeSessionID"] = "sess-A"
    orig_api_post = st.api.post
    def _post_with_head_insert(path, body=None, timeout=30):
        if path == "/api/sessions":
            st.s["sessions"].insert(0, sess_b)
            return {"session": {"id": "srv-A-new"}}
        return orig_api_post(path, body, timeout)
    st.api.post = _post_with_head_insert
    new_srv_id = st._ensure_server_session_id("sess-A")
    st.api.post = orig_api_post
    assert new_srv_id == "srv-A-new"
    assert [s["id"] for s in st.s["sessions"]] == ["sess-B", "sess-A"], f"头部插入新会话后 sessions 不得被旧 idx 覆盖成 [A, A]：{[s['id'] for s in st.s['sessions']]}"
    assert st.s["sessions"][0].get("serverId") is None and st.s["sessions"][1].get("serverId") == "srv-A-new"
    st.s["sessions"] = orig_sessions
    st.s["activeSessionID"] = orig_active_id

    # P0-3(r6) 回归：self.bg 抛异常时 confirming 立即复位为 False
    orig_bg = st.bg
    def _failing_bg(fn):
        raise RuntimeError("模拟后台调度器异常")
    st.bg = _failing_bg
    st.s["motion"]["selectedJoints"] = [4, 14]
    st.motion_confirm_faults()
    assert st.s["motion"]["confirming"] is False, "motion_confirm_faults 中 self.bg 抛异常时 confirming 必须立即复位 False"
    st.motion_clear_confirmation()
    assert st.s["motion"]["confirming"] is False, "motion_clear_confirmation 中 self.bg 抛异常时 confirming 必须立即复位 False"
    st.bg = orig_bg

    # P0-2(r5) 回归：confirming=True 互斥防并发 + 清除途中切换会话不向新会话误发请求且不回写污染
    st.s["motion"]["selectedJoints"] = [4, 14]
    st._defer_bg = True
    st.api.calls.clear()
    st.motion_clear_confirmation()
    assert st.s["motion"]["confirming"] is True, "清除进行中 confirming 必须为 True"
    assert len(st._queued_bg) == 1
    # confirming=True 时并发触发 confirm / clear 均必须直接忽略
    st.motion_confirm_faults()
    st.motion_clear_confirmation()
    assert len(st._queued_bg) == 1, "confirming=True 时不得并发派发新的 confirm/clear 任务"
    # 清除任务尚未执行时切换到另一个会话，冲刷后台任务后不得向新会话发 POST，且必须复位 confirming
    orig_sid = st.s["activeSessionID"]
    st.s["sessions"].append({"id": "sess-other", "title": "其他会话", "messages": [], "robot": None, "serverId": "srv-other"})
    st.s["activeSessionID"] = "sess-other"
    st._defer_bg = False
    st.flush_bg()
    assert not any(c[1] == "/api/motion/confirm-faults" for c in st.api.calls), f"切换会话后不得向新会话发 confirm-faults：{st.api.calls}"
    assert st.s["motion"]["confirming"] is False, "切换会话中止后必须复位 confirming"
    st.s["activeSessionID"] = orig_sid
    st.s["sessions"] = [s for s in st.s["sessions"] if s.get("id") != "sess-other"]

    # 恢复 R01 模拟台账
    st.api.fleet_robots_live[0]["disabledJointIds"] = [14]
    st.api.fleet_keep_j14 = False
    st.active_session()["robot"] = None
    st.active_session()["serverConnectKey"] = None

    # P1-1 回归：切换模式或修改幅度/速度/倍率必须同步作废旧 prepared 并复原默认预演 preview
    _seed_prepared_with_custom_preview()
    st.s["motion"]["mode"] = "remote"
    st.set_motion_ui("mode", "simulate")
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "切换模式必须复原默认 preview"
    _seed_prepared_with_custom_preview()
    st.set_motion_ui("paramAmplitude", "12")
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "改幅度参数必须复原默认 preview"
    # P0-2(3) 载入历史草稿
    _seed_prepared_with_custom_preview()
    st.s["motion"]["faultDraftHistory"] = [{"draftId": "d1", "proposedJointIds": [13]}]
    st.motion_load_draft("d1")
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "载入历史草稿必须作废旧 prepared"
    # P0-2(4) 模型提案写入隔离关节
    _seed_prepared_with_custom_preview()
    st.run_proposal({"action": "motion_fault_review", "proposedJointIds": [14]})
    assert st.s["motion"]["prepared"] is None and st.s["motion"]["preview"]["prepared"] is False, "模型提案写关节必须作废旧 prepared"
    # P0-2(5) motion_execute 必须锁定 prepared.disabledJointIds 快照而非当前 selectedJoints
    st.s["motion"]["selectedJoints"] = [1, 2, 3]
    st.s["motion"]["prepared"] = {
        "motionPlanId": "snap-plan", "mode": "simulate", "disabledJointIds": [14],
        "testCase": {"testId": "CP-HEAD-SWEEP", "jointIds": [21, 22], "lifecycle": "hardware_approved", "requiresSuspension": False},
        "requiredApprovals": {"suspensionRequired": False, "commissioningRequired": False, "suspensionKeys": []},
    }
    for k in ("confirm", "motionApproved", "previewConfirmed", "operatorPresent", "workspaceClear", "supportConfirmed"):
        st.set_motion_ui("approval." + k, True)
    st.set_motion_ui("approval.stopPlan", "断电")
    st.api.calls.clear()
    st.motion_execute()
    exec_calls = [c for c in st.api.calls if c[1] == "/api/motion/execute"]
    assert exec_calls and exec_calls[-1][2].get("disabledJointIds") == [14], f"execute 必须锁定 prepared.disabledJointIds 快照，实际为 {exec_calls}"

    # P0-3 回归：K1/K2 优先展示目录本体(isPrimary=True) + 相关资料(relatedItems)；详情报错展示 error；热力图代次防覆盖；报告读取报错记录 reportError
    st.s["kbCatalog"] = {
        "K1": {"robotProfiles": [{"profileId": "roban_1_0", "robotModel": "Roban 1.0", "os": "Ubuntu 16.04", "rosDistro": "kinetic", "preferredPython": "python", "reviewStatus": "verified_with_lab_unit"}]},
        "K2": {"experiments": [{"id": "exp1", "name": "通用实验前整机只读自检", "mode": "hardware", "courseWeeks": ["第1周"], "summary": "覆盖 SSH 与 BodyHub 检查", "relatedPackages": ["bodyhub_new"]}]},
        "K3": {"documents": [{"doc": "ROBAN机器人使用入门", "title": "ROBAN机器人使用入门", "sourceKind": "official_manual", "pages": 43}]},
        "K4": {"casesCount": 6},
    }
    st.kb_inspect_source("K1", "Roban 1.0", "roban_1_0")
    sd_k1 = st.s["kbSourceDetail"]
    assert sd_k1 and sd_k1["items"] and sd_k1["items"][0].get("isPrimary") is True and "Roban 1.0" in sd_k1["items"][0]["title"], sd_k1
    st.kb_inspect_source("K2", "通用实验前整机只读自检", "exp1")
    sd_k2 = st.s["kbSourceDetail"]
    assert sd_k2 and sd_k2["items"] and sd_k2["items"][0].get("isPrimary") is True and "通用实验前整机只读自检" in sd_k2["items"][0]["title"], sd_k2
    st.kb_inspect_source("K3", "__FORCE_ERR__", "doc-err")
    sd_err = st.s["kbSourceDetail"]
    assert sd_err and sd_err.get("error"), f"K3 接口报错必须填充 kbSourceDetail.error，实际为 {sd_err}"
    st.kb_clear_source_detail()
    # 热力图窗口切换请求代次防旧响应覆盖
    st._defer_bg = True
    st.load_kb_heatmap("90")
    old_hm_cb = st._queued_bg.pop(0)
    st.load_kb_heatmap("7")
    new_hm_cb = st._queued_bg.pop(0)
    st._defer_bg = False
    new_hm_cb()
    st.s["kbHeatmap"]["_tag"] = "7d"
    old_hm_cb()
    assert st.s["kbHeatmap"].get("_tag") == "7d", "旧时间窗口的热力图响应不得覆盖新窗口"
    # P1-2 回归：旧跨层检索附带的热力图响应不得覆盖新时间窗口的热力图
    st._defer_bg = True
    st.s["kbSearchQuery"] = "下巴相机"
    st.kb_search()
    old_search_cb = st._queued_bg.pop(0)
    st.load_kb_heatmap("7")
    new_hm_cb2 = st._queued_bg.pop(0)
    st._defer_bg = False
    new_hm_cb2()
    st.s["kbHeatmap"]["_tag"] = "7d_win"
    old_search_cb()
    assert st.s["kbHeatmap"].get("_tag") == "7d_win", "旧跨层检索附带的热力图不得覆盖新时间窗口"
    # 报告读取失败写入 reportError 而非永久转圈
    st.load_report("err-report")
    assert st.s.get("reportError"), "报告加载失败必须记录 reportError"
    st.s["reportID"] = None
    st.s["reportError"] = ""

    # P0-4 回归：诊断图片严格上限 6 张
    import tempfile
    st.s["diagnosis"]["images"] = []
    st.s["toasts"] = []
    tmp_imgs = []
    with tempfile.TemporaryDirectory() as td:
        png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
        for i in range(8):
            p = Path(td) / f"img_{i}.png"
            p.write_bytes(png_bytes)
            tmp_imgs.append(str(p))
        st.add_diagnosis_images(tmp_imgs)
    assert len(st.s["diagnosis"]["images"]) == 6, f"诊断图片应严格限 6 张，实际 {len(st.s['diagnosis']['images'])}"
    assert any("最多上传 6 张" in t.get("title", "") for t in st.s["toasts"]), st.s["toasts"]
    st.s["diagnosis"]["images"] = []

    # P1-3 回归：聊天带图合并到视觉诊断页时同样执行 6 张上限截断并提示
    st.s["diagnosis"]["images"] = [{"id": f"e{i}", "name": f"e{i}.png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"} for i in range(5)]
    st.s["pendingImages"] = [{"id": f"p{i}", "name": f"p{i}.png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"} for i in range(3)]
    st.s["composerText"] = "多图上限验证"
    st.s["toasts"] = []
    st.send_composer_message()
    assert len(st.s["diagnosis"]["images"]) == 6, f"合并后诊断图片应限 6 张，实际 {len(st.s['diagnosis']['images'])}"
    assert any("最多上传 6 张" in t.get("title", "") for t in st.s["toasts"]), st.s["toasts"]
    st.s["diagnosis"]["images"] = []
    # 带图片发消息应调用 navigate('diagnosis') 更新 lastInspectRoute，斜杠别名大小写兼容
    from intents import command_named
    assert command_named("VISUAL")["run"] == "diagnosis"
    assert command_named("reports")["run"] == "reports"
    st.s["pendingImages"] = [{"id": "img1", "name": "test.png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"}]
    st.s["composerText"] = "左臂异常"
    st.send_composer_message()
    assert st.s["route"] == "diagnosis" and st.s["lastInspectRoute"] == "diagnosis"

    # 精确溯源：K3 传 doc 参数给 /api/knowledge/search
    st.api.calls.clear()
    st.kb_inspect_source("K3", "ROBAN机器人使用入门", "ROBAN机器人使用入门")
    search_calls = [c for c in st.api.calls if c[1] == "/api/knowledge/search"]
    assert search_calls and search_calls[-1][2].get("doc") == "ROBAN机器人使用入门", search_calls

    # 全站 QML -> Python @Slot 签名与参数个数完整性自动校验
    import re as _re
    mo = st.metaObject()
    slot_arities = {}
    for idx in range(mo.methodCount()):
        m_info = mo.method(idx)
        m_name = bytes(m_info.name()).decode("utf-8", "ignore")
        slot_arities.setdefault(m_name, set()).add(m_info.parameterCount())
    for qml_file in sorted((ROOT / "qml").rglob("*.qml")):
        src = qml_file.read_text(encoding="utf-8")
        for m_call in _re.finditer(r"\bapp\.([A-Za-z_][A-Za-z0-9_]*)\s*\(", src):
            fname = m_call.group(1)
            # 简单计数顶层逗号以得出实参个数
            pos = m_call.end()
            depth = 1
            in_str = None
            has_content = False
            commas = 0
            while pos < len(src) and depth > 0:
                ch = src[pos]
                if in_str:
                    if ch == "\\" and pos + 1 < len(src):
                        pos += 2
                        continue
                    if ch == in_str:
                        in_str = None
                else:
                    if ch in ("'", '"'):
                        in_str = ch
                        has_content = True
                    elif ch in "([{":
                        depth += 1
                        has_content = True
                    elif ch in ")]}":
                        depth -= 1
                    elif ch == "," and depth == 1:
                        commas += 1
                    elif not ch.isspace() and depth == 1:
                        has_content = True
                pos += 1
            argc = (commas + 1) if has_content else 0
            assert fname in slot_arities, f"{qml_file.name} 调用了未注册为 @Slot 的 app.{fname}"
            assert argc in slot_arities[fname], f"{qml_file.name} 调用 app.{fname} 传参 {argc} 个，但已注册槽参数个数为 {slot_arities[fname]}"

    # 真实 QML 脚本直接调用 set_form_field / toast / start_action_run 验证运行时绑定
    from PySide6.QtQml import QQmlComponent
    bridge_comp = QQmlComponent(view.engine())
    bridge_comp.setData(b'''
import QtQuick
QtObject {
    function runCalls() {
        app.set_form_field("diagnosis", "description", "QML_REAL_DIAG_TEXT");
        app.set_form_field("calibration", "jointId", 14);
        app.toast("QML_TOAST_TITLE", "QML_TOAST_BODY", "info");
        app.start_action_run("demo", "camera");
    }
}
''', QUrl.fromLocalFile(str(ROOT / "qml/_bridge_test.qml")))
    bridge_obj = bridge_comp.create(view.rootContext())
    assert bridge_obj is not None, bridge_comp.errorString()
    bridge_obj.runCalls()
    assert st.s["diagnosis"]["description"] == "QML_REAL_DIAG_TEXT"
    assert st.s["calibrationForm"]["jointId"] == 14
    assert any(t.get("title") == "QML_TOAST_TITLE" for t in st.s["toasts"])
    bridge_obj.deleteLater()

    # WCAG 对比度验证：faint / warn / orange / red 在浅深双主题均达标
    from PySide6.QtGui import QColor
    def _rel_lum(qcolor):
        def _lin(c):
            return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
        return 0.2126 * _lin(qcolor.redF()) + 0.7152 * _lin(qcolor.greenF()) + 0.0722 * _lin(qcolor.blueF())
    def _contrast(c1, c2):
        l1, l2 = _rel_lum(c1), _rel_lum(c2)
        hi, lo = max(l1, l2), min(l1, l2)
        return (hi + 0.05) / (lo + 0.05)
    for th in ("light", "dark"):
        palette.set_theme(th)
        assert _contrast(palette.faint, palette.panel) >= 4.5, (th, "faint/panel")
        assert _contrast(palette.faint, palette.panelAlt) >= 4.5, (th, "faint/panelAlt")
        assert _contrast(palette.warn, palette.panel) >= 4.5, (th, "warn/panel")
        assert _contrast(palette.orange, palette.panel) >= 4.5, (th, "orange/panel")
        assert _contrast(palette.red, palette.panel) >= 4.5, (th, "red/panel")
        amber_fg = palette.accentInk if th == "dark" else QColor("#ffffff")
        assert _contrast(amber_fg, palette.orange) >= 4.5, (th, "amber btn")
        danger_bg = QColor("#B83226") if th == "dark" else palette.red
        assert _contrast(QColor("#ffffff"), danger_bg) >= 4.5, (th, "danger btn")
        # P1(r4) 深/浅色热力图全区间（含 intensity=0.6）纯黑/纯白择优对比度恒 >= 4.5:1
        for intensity_i in range(0, 11):
            intensity = intensity_i / 10.0
            alpha = max(0.14, intensity * 0.8)
            comp = QColor.fromRgbF(
                palette.panel.redF() * (1 - alpha) + palette.accent.redF() * alpha,
                palette.panel.greenF() * (1 - alpha) + palette.accent.greenF() * alpha,
                palette.panel.blueF() * (1 - alpha) + palette.accent.blueF() * alpha,
            )
            best_c = max(_contrast(QColor("#000000"), comp), _contrast(QColor("#ffffff"), comp))
            assert best_c >= 4.5, (th, intensity, best_c)
    palette.set_theme("light")
    for sheet in ("connect", "codeRepair"):
        st.s["sheet"] = sheet
        st.notify()
        QTest.qWait(150)
    st.s["sheet"] = None
    # 7. 第 4 轮视觉与交互专项回归：SelectField 下拉绑定 / MotionPage Flow 无 anchors / KBPage K1-K4 目录渲染 / 导航收拢三页签 / 字体与去内部规则
    st.s["kbCatalog"] = {
        "K1": {
            "robotProfiles": [
                {"profileId": "roban_1_0", "robotModel": "Roban 1.0", "reviewStatus": "verified_with_lab_unit",
                 "os": "Ubuntu 16.04 LTS", "rosDistro": "kinetic", "preferredPython": "python"},
            ],
            "rosNodesCount": 8,
            "interfaceCount": 17,
        },
        "K2": {
            "experiments": [
                {"id": "exp1", "name": "通用实验前整机只读自检", "courseWeeks": ["第1周"], "mode": "hardware",
                 "summary": "覆盖 SSH 与 BodyHub 检查", "relatedPackages": ["bodyhub_new"]},
            ],
        },
        "K3": {
            "documents": [
                {"doc": "ROBAN机器人使用入门", "title": "ROBAN机器人使用入门", "sourceKind": "official_manual", "pages": 43, "chunks": 44},
                {"doc": "leju_lib_pkg", "title": "leju_lib_pkg 接口摘要", "sourceKind": "source_digest", "pages": 0, "chunks": 12},
            ],
            "officialManualsCount": 1,
            "sourceDigestsCount": 1,
            "projectDocsCount": 0,
        },
        "K4": {"casesCount": 6},
    }
    st.s["kb"] = {
        "summary": {"cases": 6, "learned": 1, "autoRepairable": 3, "events": 0, "degraded": 0},
        "cases": [
            {"id": f"c{i}", "title": f"测试案例 {i}", "component": "camera", "autoRepairable": i % 2 == 0, "source": "seed", "stats": {"attempts": 2, "successes": 2}}
            for i in range(1, 7)
        ],
        "events": [],
    }
    st.notify()
    for route in ("kb", "diagnosis", "calibration", "reports", "safety"):
        st.navigate(route)
        QTest.qWait(150)

    # 导航收拢：inspect 记忆上次检测与标定子页，且旧直达路由保持兼容
    st.navigate("motion")
    assert st.s["route"] == "motion" and st.s["lastInspectRoute"] == "motion"
    st.navigate("diagnosis")
    assert st.s["route"] == "diagnosis" and st.s["lastInspectRoute"] == "diagnosis"
    st.navigate("kb")
    st.navigate("inspect")
    assert st.s["route"] == "diagnosis", "点击检测与标定应回到上次停留子页"
    st.navigate("calibration")
    assert st.s["route"] == "calibration" and st.s["lastInspectRoute"] == "calibration"

    # SelectField 真实实例化 + 打开 Popup + 无效 key 反馈 + activated 单一提交
    sf_view = QQuickWidget()
    sf_view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    sf_view.resize(320, 320)
    sf_warnings = []
    sf_view.engine().setOutputWarningsToStandardError(False)
    sf_view.engine().warnings.connect(lambda errs: sf_warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        sf_view.rootContext().setContextProperty(name, obj)
    sf_host_qml = ROOT / "qml/components"
    sf_view.setSource(QUrl.fromLocalFile(str(sf_host_qml / "SelectField.qml")))
    sf_view.show()
    sf_root = sf_view.rootObject()
    assert sf_root is not None, sf_warnings
    sf_root.setProperty("options", [
        {"key": "a", "label": "选项 A"},
        {"key": "b", "label": "选项 B"},
        {"key": "c", "label": "选项 C"},
    ])
    sf_root.setProperty("currentKey", "b")
    QTest.qWait(60)
    assert sf_root.property("count") == 3, f"SelectField count 应为 3，实际为 {sf_root.property('count')}"
    assert sf_root.property("currentIndex") == 1, f"SelectField currentIndex 应为 1，实际为 {sf_root.property('currentIndex')}"
    assert sf_root.property("popupImplicitHeight") >= 90, f"SelectField Popup 高度不得塌陷，实际为 {sf_root.property('popupImplicitHeight')}"
    # 打开真实 Popup 并通过键盘交互（Down + Return）走完整 UI 选择链路
    sf_open_comp = QQmlComponent(sf_view.engine())
    sf_open_comp.setData(b'''
import QtQuick
QtObject {
    function openPopup(cb) { cb.forceActiveFocus(); cb.popup.open(); }
    function popupOpen(cb) { return cb.popup.visible; }
}
''', QUrl.fromLocalFile(str(ROOT / "qml/_open_test.qml")))
    sf_opener = sf_open_comp.create(sf_view.rootContext())
    assert sf_opener is not None, sf_open_comp.errorString()
    picked_keys = []
    sf_root.picked.connect(lambda k: picked_keys.append(k))
    sf_opener.openPopup(sf_root)
    QTest.qWait(80)
    assert sf_root.property("popupItemCount") == 3, f"SelectField 打开 Popup 后项数应为 3，实际为 {sf_root.property('popupItemCount')}"
    QTest.keyClick(sf_view, Qt.Key_Down)
    QTest.qWait(40)
    QTest.keyClick(sf_view, Qt.Key_Return)
    QTest.qWait(60)
    assert picked_keys == ["c"], f"SelectField 真实 Popup 键盘选择第 3 项应发出 picked('c')，实际为 {picked_keys}"
    sf_opener.deleteLater()
    # 未匹配非空 key 应返回 -1 并标记 invalidSelection
    sf_root.setProperty("currentKey", "missing_key")
    QTest.qWait(40)
    assert sf_root.property("currentIndex") == -1 and sf_root.property("invalidSelection") is True
    sf_view.close()
    sf_view.deleteLater()

    # 静态源码结构断言
    select_qml = (ROOT / "qml/components/SelectField.qml").read_text(encoding="utf-8")
    assert "model: root.options" in select_qml and "Segoe UI" not in select_qml and 'textRole: "label"' in select_qml
    pill_qml = (ROOT / "qml/components/Pill.qml").read_text(encoding="utf-8")
    assert "property bool uppercase: false" in pill_qml
    main_py = (ROOT / "py/main.py").read_text(encoding="utf-8")
    assert 'QFont("Microsoft YaHei UI"' in main_py and 'QQuickStyle.setStyle("Basic")' in main_py
    motion_qml = (ROOT / "qml/pages/MotionPage.qml").read_text(encoding="utf-8")
    assert "本地规则 + DeepSeek 按需复核" not in motion_qml and "本地规则" not in motion_qml
    assert "root.prepared.disabledJointIds" in motion_qml
    # 确保 Flow 直接子项中无 anchors.verticalCenter（口语示例/快捷预设已拆出 Flow）
    assert 'Text { text: "口语示例："' not in motion_qml and 'Text { text: "快捷预设："' not in motion_qml
    inspector_qml = (ROOT / "qml/components/Inspector.qml").read_text(encoding="utf-8")
    assert '["运行", "机器人"]' in inspector_qml and "服务端会话" not in inspector_qml and '"rules "' not in inspector_qml
    topbar_qml = (ROOT / "qml/components/Topbar.qml").read_text(encoding="utf-8")
    assert "安全规则 ✓" not in topbar_qml
    welcome_qml = (ROOT / "qml/components/Welcome.qml").read_text(encoding="utf-8")
    assert "IP 仅驻留内存" not in welcome_qml and "安全红线每次校验" not in welcome_qml
    kb_qml = (ROOT / "qml/pages/KBPage.qml").read_text(encoding="utf-8")
    assert "catalog.K1.robotProfiles" in kb_qml and "catalog.K2.experiments" in kb_qml and "catalog.K3.documents" in kb_qml
    assert "needs_hardware_spot_check" in kb_qml and "unverified_fallback" in kb_qml and "official_index" in kb_qml
    assert "相关度 " not in kb_qml and "searchResult.domain" not in kb_qml
    # Round 4c 静态防回归：无 ATTENTION 原文折叠、无哈希露出、无 hourglass 未注册图标、无内部路径、CaseDetailBody 隐藏降级可自动
    safety_qml = (ROOT / "qml/pages/SafetyPage.qml").read_text(encoding="utf-8")
    assert "查看完整安全操作规范原文" not in safety_qml and "attention.markdown" not in safety_qml
    exec_qml = (ROOT / "qml/sheets/ExecConfirmBody.qml").read_text(encoding="utf-8")
    assert '"hourglass"' not in exec_qml and "实时回显" not in exec_qml
    settings_qml = (ROOT / "qml/sheets/SettingsBody.qml").read_text(encoding="utf-8")
    assert '"kb/"' not in settings_qml and "calibration/reports/" not in settings_qml
    reports_qml = (ROOT / "qml/pages/ReportsPage.qml").read_text(encoding="utf-8")
    assert "calibration/reports/" not in reports_qml and "reportError" in reports_qml
    case_detail_qml = (ROOT / "qml/sheets/CaseDetailBody.qml").read_text(encoding="utf-8")
    assert "暂停自动采用" in case_detail_qml and "!(scroll.item && scroll.item.degraded === true)" in case_detail_qml
    assert "Base 哈希" not in code_repair_qml and "补丁哈希" not in code_repair_qml and "新哈希" not in code_repair_qml and "恢复哈希" not in code_repair_qml
    assert "轨迹哈希" not in motion_qml and "计划 ID" not in motion_qml

    all_warnings = warnings + sf_warnings
    assert not all_warnings, f"出现意外 Qt 警告: {all_warnings}"
    view.close()
    view.deleteLater()
    app.processEvents()
    qInstallMessageHandler(None)
    assert not qt_runtime_msgs, f"qInstallMessageHandler 捕获到意外 Qt 运行时消息: {qt_runtime_msgs}"
    print("PASS: M3+R4 real-contract offline verification passed (0 Qt warnings, 0 runtime messages)")


if __name__ == "__main__":
    main()
