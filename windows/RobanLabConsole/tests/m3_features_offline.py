# -*- coding: utf-8 -*-
"""Offline verification for M3 Windows native frontend features matching exact backend schemas."""
import os
import sys
from pathlib import Path
from unittest.mock import patch

os.environ.update(QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software", QML_DISABLE_DISK_CACHE="1")
from PySide6.QtCore import QUrl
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

    def image_url(self, path):
        return f"{self.base_url}/api/image?path={path}"

    def get(self, path, query=None, timeout=30):
        self.calls.append(("GET", path, dict(query or {})))
        if path == "/api/fleet":
            return {"robots": [
                {"id": "R01", "name": "一号机", "host": "192.0.2.11", "disabledJointIds": [14],
                 "lastSelfcheck": {"status": "ok", "staleForCurrentHost": True}},
                {"id": "R02", "name": "二号机", "host": "192.0.2.12", "disabledJointIds": []},
            ]}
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
            return {"query": q, "domain": "camera", "layers": {
                "K3": [{"id": "doc-cam", "title": q or "下巴相机排查", "snippet": "检查 USB 节点与摄像头帧率", "score": 9.2, "page": 12}]
            }}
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
    # 执行中即使 prepared=None，独立取消按钮必须可见
    st.s["motion"]["executing"] = True
    st.s["motion"]["prepared"] = None
    st.s["motion"]["executingTestId"] = "CP-HEAD-SWEEP"
    st.navigate("motion")
    QTest.qWait(180)
    cancel_btn = view.rootObject().findChild(object, "motionCancelBtn")
    assert cancel_btn is not None and cancel_btn.isVisible(), "执行中即使 prepared 为空，取消按钮也必须可见"
    st.s["motion"]["executing"] = False
    for sheet in ("connect", "codeRepair"):
        st.s["sheet"] = sheet
        st.notify()
        QTest.qWait(150)
    st.s["sheet"] = None
    for route in ("kb", "diagnosis", "calibration", "reports"):
        st.navigate(route)
        QTest.qWait(150)
    errors = [w for w in warnings if any(k in w for k in ("ReferenceError", "TypeError", "is not a type"))]
    assert not errors, errors
    print(f"PASS: M3 real-contract offline verification passed ({len(warnings)} benign Qt warnings)")
    view.close()
    view.deleteLater()
    app.processEvents()


if __name__ == "__main__":
    main()
