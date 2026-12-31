# -*- coding: utf-8 -*-
"""Offline regression suite for the RobanLab Doctor Windows native frontend architecture refactor."""
import os
import re
import sys
from pathlib import Path
from unittest.mock import patch

os.environ.update(QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software", QML_DISABLE_DISK_CACHE="1")
from PySide6.QtCore import QUrl
from PySide6.QtQuickControls2 import QQuickStyle
from PySide6.QtQuickWidgets import QQuickWidget
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "py"))
from formatting import Fmt
from state import AppState
from theme import Palette


class RefactorStubAPI:
    base_url = "http://127.0.0.1:8790"

    def __init__(self, *args, **kwargs):
        self.calls = []
        self.fleet_robots = [
            {
                "id": "R01", "name": "一号机", "host": "192.0.2.11",
                "disabledJointIds": [],
                "lastSelfcheck": {"status": "ok", "staleForCurrentHost": False},
            }
        ]
        self.next_execute_result = None

    def image_url(self, path):
        return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"

    def get(self, path, query=None, timeout=30):
        self.calls.append(("GET", path, dict(query or {})))
        if path == "/api/fleet":
            return {"robots": [dict(r) for r in self.fleet_robots], "summary": {"total": len(self.fleet_robots), "healthy": 1}}
        if path == "/api/motion/registry":
            return {
                "joints": [{"id": i, "label": f"J{i}", "group": "head", "skeleton": {"parent": 0, "length": 0.03}} for i in range(1, 23)],
                "cases": [
                    {"testId": "CP-HEAD-SWEEP", "title": "头部扫描", "jointIds": [21, 22], "testedJointIds": [21, 22], "requiresSuspension": False},
                    {"testId": "CP-ARMS-FULL", "title": "双臂联动", "jointIds": [13, 14], "testedJointIds": [13, 14], "requiresSuspension": False},
                ],
            }
        return {}

    def post(self, path, body=None, timeout=30):
        body = dict(body or {})
        self.calls.append(("POST", path, body))
        if path == "/api/sessions":
            return {"session": {"id": "srv-insp-1"}}
        if path == "/api/connect":
            return {"ok": True, "session": {"id": "srv-insp-1", "robot": {"host": body["host"], "user": "lemon", "port": 22, "sshOk": True}}}
        if path == "/api/uploads":
            return {"ok": True, "path": "diagnosis/images/ui-test.png", "name": "ui-test.png", "bytes": 68}
        if path == "/api/motion/plan-suite":
            return {
                "inspectionId": "insp-real-001",
                "disabledJointIds": list(body.get("disabledJointIds") or []),
                "steps": [
                    {"stepNo": 1, "testId": "CP-HEAD-SWEEP", "title": "头部扫描", "jointIds": [21, 22], "testedJointIds": [21, 22], "requiresSuspension": False},
                    {"stepNo": 2, "testId": "CP-ARMS-FULL", "title": "双臂联动", "jointIds": [13, 14], "testedJointIds": [13, 14], "requiresSuspension": False},
                ],
                "suspendedUpgradeSteps": [],
                "manualOrRepair": [],
            }
        if path == "/api/motion/prepare":
            tid = body.get("testId") or "CP-HEAD-SWEEP"
            return {
                "motionPlanId": f"mplan-{tid}",
                "mode": body.get("mode", "remote"),
                "trajectoryHash": f"hash-{tid}",
                "disabledJointIds": [],
                "requiredApprovals": {"suspensionRequired": False, "commissioningRequired": False, "suspensionKeys": []},
                "testCase": {
                    "testId": tid, "title": "头部扫描" if tid == "CP-HEAD-SWEEP" else "双臂联动",
                    "jointIds": [21, 22], "testedJointIds": [21, 22],
                    "requiresSuspension": False, "lifecycle": "simulation_checked", "allowCommissioning": True,
                    "durationSec": 4, "trajectorySpec": {"amplitudeDeg": 15, "maxSpeedDegPerSec": 15},
                },
                "schematicFrames": [{"t": 0.0, "joints": [[0, 0, 0]] * 22}, {"t": 1.0, "joints": [[0, 0, 0.1]] * 22}],
                "previewFrames": [],
                "phaseTimeline": [{"label": "展开", "startSec": 0, "reachSec": 0.5, "holdEndSec": 1.0}],
            }
        if path == "/api/motion/execute":
            if self.next_execute_result is not None:
                res = self.next_execute_result
                self.next_execute_result = None
                return res
            return {
                "executionId": f"exec-{body.get('testId')}",
                "testId": body.get("testId"),
                "mode": body.get("mode"),
                "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
                "result": {"errors": [], "stoppedSafely": True, "cancelled": False, "controlReleased": True},
            }
        if path == "/api/motion/observe":
            obs = body.get("observation") or {}
            verdict = "pass" if obs.get("physicalMotionMatchesPreview") is True else "abnormal"
            return {
                "executionId": body.get("executionId"),
                "evaluation": {"verdict": verdict, "triage": "normal" if verdict == "pass" else "suspected_device", "reasons": []},
            }
        if path == "/api/motion/cancel":
            return {"ok": True, "cancelState": "cancel_requested"}
        if path == "/api/fleet/report":
            return {
                "ok": True, "robotId": body.get("robotId"), "overallStatus": "通过",
                "recommendation": "软硬件正常，可用于课程实验。",
                "reportPath": "reports/fleet/acceptance-R01.md", "markdown": "# 验收报告\n正常",
            }
        if path == "/api/runs":
            return {"runId": "run-demo-1", "label": "演示运行", "demo": body.get("action") == "demo"}
        return {}

    def run_events(self, run_id, cancel):
        return iter([])

    def chat(self, body, cancel, holder):
        self.calls.append(("CHAT", "/api/chat", body))
        yield {
            "type": "widget",
            "widget": {
                "id": "w-vis-1",
                "kind": "visual_evidence",
                "title": "视觉分析 · 已分析 1 张现场图",
                "images": [{"path": "diagnosis/images/ui-test.png", "name": "ui-test.png"}],
                "observations": ["右膝屈曲明显大于左膝"],
                "hypotheses": ["可能存在零位偏移或执行偏差"],
                "nextChecks": ["执行标准站立轨迹核对"],
                "testId": "CP-HEAD-SWEEP",
            },
        }
        yield {"type": "delta", "text": "已完成现场图像分析。"}
        yield {"type": "done", "ok": True}


class SyncState(AppState):
    def _load_settings(self):
        return {}

    def bg(self, fn):
        fn()


def check_qml_hygiene():
    refactored = [
        "Main.qml",
        "components/Sidebar.qml",
        "components/Topbar.qml",
        "components/Inspector.qml",
        "components/ChatView.qml",
        "components/Welcome.qml",
        "components/Composer.qml",
        "components/UserBubble.qml",
        "components/ResultCard.qml",
        "components/ResultCards.qml",
        "components/PlanCard.qml",
        "components/VerdictCard.qml",
        "components/ChecksCard.qml",
        "components/DiagnosisCard.qml",
        "components/RepairCard.qml",
        "components/SafetyCard.qml",
        "components/ReportCard.qml",
        "components/RunCard.qml",
        "components/RunMessage.qml",
        "components/ModelMessage.qml",
        "components/ProposalCard.qml",
        "components/InspectionCard.qml",
        "sheets/SettingsBody.qml",
    ]
    for rel in refactored:
        src = (ROOT / "qml" / rel).read_text(encoding="utf-8")
        tiny = [int(x) for x in re.findall(r"font\.pixelSize:\s*(\d+)", src) if int(x) < 12]
        assert not tiny, f"{rel} 存在小于 12px 的字号: {tiny}"
        assert "Array.isArray(" not in src, f"{rel} 禁止使用 Array.isArray，应使用 L.list(...)"

    topbar = (ROOT / "qml/components/Topbar.qml").read_text(encoding="utf-8")
    assert "代码检查" not in topbar and "open_code_repair_proactive" not in topbar
    settings = (ROOT / "qml/sheets/SettingsBody.qml").read_text(encoding="utf-8")
    assert "连接默认值" in settings and "任务执行" in settings and "本地服务" in settings
    assert "深色战术" not in settings and 'open_sheet("model")' not in settings
    plan = (ROOT / "qml/components/PlanCard.qml").read_text(encoding="utf-8")
    assert "root.ready.length > 0 && !root.demo" in plan


def main():
    check_qml_hygiene()

    QQuickStyle.setStyle("Basic")
    app = QApplication([])
    palette, fmt = Palette(), Fmt()
    with patch("state.APIClient", RefactorStubAPI), patch("state.ServerLauncher"):
        st = SyncState(palette)

    # 1. 默认状态：Inspector 收起，侧栏展开可折叠
    assert st.s["inspectorVisible"] is False
    assert st.s["sidebarCollapsed"] is False
    st.toggle_sidebar()
    assert st.s["sidebarCollapsed"] is True
    st.toggle_sidebar()
    assert st.s["sidebarCollapsed"] is False

    # 2. Demo 隔离：真实会话连接机器人后点演示 -> 自动开独立演示会话，不污染 lastPlan.safety 与 _latest_completed_run
    real_sess = st.active_session()
    real_sid = real_sess["id"]
    real_sess["robot"] = {"host": "192.0.2.11", "user": "lemon", "port": 22, "sshOk": True}
    real_sess["robots"] = [dict(real_sess["robot"])]
    real_sess["lastPlan"] = {"at": 1, "safety": {"approved": True}}
    st.start_action_run("demo", "", None, None, "camera")
    demo_sess = st.active_session()
    assert demo_sess["id"] != real_sid and demo_sess.get("isDemo") is True
    assert demo_sess.get("robot") is None
    st.apply_run_event({"type": "result", "data": {"demo": True, "safety": {"approved": False}}}, "run-demo-1", real_sid)
    assert real_sess["lastPlan"]["safety"]["approved"] is True, "Demo 结果不得覆盖真实会话计划安全状态"
    st.s["runs"]["run-demo-1"]["status"] = "completed"
    st.s["runs"]["run-demo-1"]["demo"] = True
    assert st._latest_completed_run() is None, "Demo 运行不得进入模型上下文"

    # 3. 切回真实会话：测试多模态图片对话 + visual_evidence 卡片
    st.select_session(real_sid)
    st.s["modelStatus"] = {"configured": True, "model": "deepseek-flash[1m]"}
    st.s["pendingImages"] = [{"id": "img-1", "name": "stand.png", "mime": "image/png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"}]
    st.set_composer_text("帮我看看这张站立照片")
    st.send_composer_message()
    assert st.s["route"] == "chat"
    chat_calls = [c for c in st.api.calls if c[0] == "CHAT"]
    assert chat_calls and chat_calls[-1][2].get("attachments")[0]["path"] == "diagnosis/images/ui-test.png"
    model_msgs = [m["message"] for m in real_sess["messages"] if m.get("type") == "model"]
    assert model_msgs and model_msgs[-1]["widgets"][0]["kind"] == "visual_evidence"

    # 4. 会话内综合体检：阶段一静态自检自动落盘 -> 回读台账确认 synced -> 只读规划与预演（不提前写批次）-> 阶段一可手动刷新 -> 阶段二执行运动并自动/手动覆盖更新同一份验收报告
    st.api.calls.clear()
    stage1_acc = {
        "robotId": "R01", "host": "192.0.2.10", "overallStatus": "验机进行中",
        "recommendation": "软件静态自检已完成，待补齐运动检测。",
        "reportPath": "reports/fleet/acceptance-R01.md",
        "markdown": "# Roban 单机综合验收报告 · R01\n\n## 二、静态自检摘要\n",
    }
    fake_selfcheck_run = {
        "id": "run-sc-1", "sessionLocalID": real_sid, "action": "workflow", "mode": "selfcheck",
        "demo": False, "status": "completed",
        "result": {
            "summary": {"ok": 20, "warn": 0, "fail": 0, "unknown": 0},
            "probe": {"sshOk": True},
            "fleetRobotId": "R01",
            "acceptanceReport": stage1_acc,
        },
    }
    st.s["runs"]["run-sc-1"] = fake_selfcheck_run
    st._on_selfcheck_finished_for_inspection(real_sid, fake_selfcheck_run)
    insp = st.s["inspections"].get(real_sid)
    assert insp is not None and insp["fleetSyncState"] == "synced"
    assert insp["report"] and insp["report"]["reportPath"] == "reports/fleet/acceptance-R01.md"
    assert insp["reportStage"] == "static", "静态自检完成后应立即保留阶段一自动落盘报告"
    # P1 #5: 仅只读规划，不得提前创建正式台账批次
    boot_plan_calls = [c for c in st.api.calls if c[1] == "/api/motion/plan-suite"]
    assert boot_plan_calls and boot_plan_calls[-1][2].get("readOnly") is True and not boot_plan_calls[-1][2].get("newInspection")
    assert insp["inspectionId"] is None
    assert len(insp["steps"]) == 2 and insp["prepared"]["testCase"]["testId"] == "CP-HEAD-SWEEP"
    assert st.s["motion"]["prepared"] is None, "会话综合体检不得污染 MotionPage 的全局 state.motion"

    # 阶段一手动刷新软件阶段报告（不传 inspectionId）
    st.api.calls.clear()
    st.inspection_generate_report(real_sid)
    s1_rep_calls = [c for c in st.api.calls if c[1] == "/api/fleet/report"]
    assert s1_rep_calls and "inspectionId" not in s1_rep_calls[-1][2] and insp["reportStage"] == "static"

    # 执行第 1 步（此时才创建正式 inspectionId）并提交正常观察 -> 自动准备第 2 步
    st.inspection_execute_current(real_sid)
    assert insp["inspectionId"] == "insp-real-001"
    assert insp["pendingObserveStep"]["testId"] == "CP-HEAD-SWEEP"
    st.inspection_submit_observation(real_sid, "normal", {})
    assert insp["currentIndex"] == 1 and insp["prepared"]["testCase"]["testId"] == "CP-ARMS-FULL"

    # 第 2 步模拟控制权未释放 -> 必须立即停止自动推进并提示 halted
    st.api.next_execute_result = {
        "executionId": "exec-CP-ARMS-FULL", "testId": "CP-ARMS-FULL", "mode": "remote",
        "evaluation": {"verdict": "inconclusive", "triage": "insufficient_evidence", "reasons": []},
        "result": {"errors": [], "stoppedSafely": False, "cancelled": False, "controlReleased": False},
    }
    st.inspection_execute_current(real_sid)
    assert insp["halted"] is True and insp["pendingObserveStep"] is None

    # P0 #1 & #2: 跨会话取消精准绑定 + MotionPage 双向互斥 + 取消失败恢复重试能力
    st.s["activeInspectionMotion"] = {
        "executing": True, "canceling": False, "cancelRequested": False, "cancelState": None,
        "localSessionId": real_sid, "serverSessionId": "srv-insp-1",
        "motionPlanId": "mplan-CP-ARMS-FULL", "testId": "CP-ARMS-FULL", "stepTitle": "双臂联动", "mode": "remote",
    }
    st.s["motion"]["selectedCaseId"] = "CP-HEAD-SWEEP"
    st.s["motion"]["mode"] = "simulate"
    st.motion_run()
    assert st.s["motion"]["executing"] is False and st.s["motion"]["preparing"] is False, "体检实机运动中必须阻止 MotionPage 启动"

    # 反向并发回归：MotionPage 处于 preparing 时 hasRunningRun=True 阻止体检执行，且 on_prepared 前若体检已运行严禁派发 /execute
    st.s["activeInspectionMotion"] = None
    insp["halted"] = False
    insp["prepared"] = {
        "motionPlanId": "mplan-CP-ARMS-FULL", "mode": "remote", "trajectoryHash": "hash-arms",
        "testCase": {"testId": "CP-ARMS-FULL", "requiresSuspension": False},
        "requiredApprovals": {"suspensionRequired": False, "commissioningRequired": False, "suspensionKeys": []},
        "disabledJointIds": [],
    }
    st.s["motion"]["selectedCaseId"] = "CP-HEAD-SWEEP"
    st.s["motion"]["mode"] = "simulate"
    st.api.calls.clear()
    orig_bg = st.bg
    queued_motion = []
    st.bg = lambda fn: queued_motion.append(fn)
    st.motion_run()
    st.bg = orig_bg
    assert st.s["motion"]["preparing"] is True and st.s["hasRunningRun"] is True, "MotionPage preparing 必须纳入 hasRunningRun 互斥"
    st.inspection_execute_current(real_sid)
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), "MotionPage preparing 期间严禁启动体检执行"
    insp["halted"] = True
    insp["prepared"] = None
    # 模拟在 on_prepared 回调前 activeInspectionMotion 已进入执行态，on_prepared 必须二次核验并中止派发 /execute
    orig_ui = st.ui
    deferred_ui = []
    st.ui = lambda fn: deferred_ui.append(fn)
    for fn in queued_motion:
        fn()
    st.ui = orig_ui
    st.s["activeInspectionMotion"] = {
        "executing": True, "canceling": False, "cancelRequested": False, "cancelState": None,
        "localSessionId": real_sid, "serverSessionId": "srv-insp-1",
        "motionPlanId": "mplan-CP-ARMS-FULL", "testId": "CP-ARMS-FULL", "stepTitle": "双臂联动", "mode": "remote",
    }
    for fn in deferred_ui:
        fn()
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), f"体检执行中 on_prepared 严禁派发 /execute：{st.api.calls}"
    assert st.s["motion"]["executing"] is False and st.s["motion"]["preparing"] is False

    st.select_session(demo_sess["id"])
    st.inspection_cancel_active()
    cancel_calls = [c for c in st.api.calls if c[1] == "/api/motion/cancel"]
    assert cancel_calls and cancel_calls[-1][2]["sessionId"] == "srv-insp-1" and cancel_calls[-1][2]["motionPlanId"] == "mplan-CP-ARMS-FULL"

    # 取消接口异常时必须恢复 canceling=False 以便用户重试
    from api import APIError
    orig_post = st.api.post
    def fail_cancel(path, body=None, timeout=30):
        if path == "/api/motion/cancel":
            raise APIError("模拟网络超时", status=503, code="TIMEOUT")
        return orig_post(path, body, timeout)
    st.api.post = fail_cancel
    st.s["activeInspectionMotion"]["canceling"] = False
    st.inspection_cancel_active()
    assert st.s["activeInspectionMotion"]["canceling"] is False and st.s["activeInspectionMotion"]["cancelState"] == "cancel_failed"
    st.api.post = orig_post
    st.s["activeInspectionMotion"] = None

    # P1 #8: Demo 会话发起真实连接时必须新建真实会话，保持 Demo 隔离
    st.select_session(demo_sess["id"])
    st.s["connectHost"] = "192.0.2.11"
    st.s["connectUser"] = "lemon"
    st.s["connectPort"] = "22"
    st.s["connectAck"] = True
    st.connect_robot()
    connected_sess = st.active_session()
    assert connected_sess["id"] != demo_sess["id"] and connected_sess.get("isDemo") is False
    assert demo_sess.get("robot") is None and demo_sess.get("isDemo") is True

    # P1 #7: 阶段二更新正式验收报告（携带本次 inspectionId），切换模式立即清空旧报告
    st.select_session(real_sid)
    st.api.calls.clear()
    st.inspection_generate_report(real_sid)
    s2_rep_calls = [c for c in st.api.calls if c[1] == "/api/fleet/report"]
    assert s2_rep_calls and s2_rep_calls[-1][2].get("inspectionId") == "insp-real-001"
    assert insp["report"] and insp["report"]["reportPath"] == "reports/fleet/acceptance-R01.md"
    assert insp["reportStage"] == "motion"

    # 验证点击「打开全文」可正确跳转到报告页面并选中对应报告
    st.s["reportFilter"] = "diagnosis"
    st.s["reportQuery"] = "旧筛选词"
    st.open_report(insp["report"]["reportPath"], "# R01 验收报告")
    assert st.s["route"] == "reports" and st.s["sheet"] is None
    assert st.s["reportID"] == "reports/fleet/acceptance-R01.md"
    assert st.s["reportFilter"] == "all" and st.s["reportQuery"] == ""
    assert st.s["reportContent"] and "R01" in st.s["reportContent"]["markdown"]
    st.navigate("chat")

    # 切换仿真模式：清空旧报告、使用 readOnly=True 不创建台账批次、支持整套仿真自动演练
    st.api.calls.clear()
    st.inspection_set_mode(real_sid, "simulate")
    assert insp["report"] is None, "切换模式必须清空旧实机验收报告"
    plan_calls = [c for c in st.api.calls if c[1] == "/api/motion/plan-suite"]
    assert plan_calls and plan_calls[-1][2].get("readOnly") is True and "newInspection" not in plan_calls[-1][2]
    assert insp["inspectionId"] is None
    st.inspection_run_all_sim(real_sid)
    assert len(insp["stepResults"]) == 2 and all(v.get("verdict") == "pass" for v in insp["stepResults"].values())

    # P2 #10: 全部步骤完成后重新选择任意步骤，可恢复执行区并重新准备
    st.inspection_select_step(real_sid, 0)
    assert insp["retesting"] is True and insp["prepared"]["testCase"]["testId"] == "CP-HEAD-SWEEP"

    # 收口回归 A (P0): 切换支撑工况立即失效旧计划/预演，重新规划失败后不可执行旧动作
    st.inspection_set_mode(real_sid, "remote")
    assert insp["supportMode"] == "standing" and insp["prepared"] is not None
    orig_post_plan = st.api.post
    def fail_plan_suite(path, body=None, timeout=30):
        if path == "/api/motion/plan-suite":
            raise APIError("模拟工况重新规划失败", status=500, code="PLAN_FAILED")
        return orig_post_plan(path, body, timeout)
    st.api.post = fail_plan_suite
    old_ver = int(insp.get("planVersion") or 0)
    st.inspection_set_support_mode(real_sid, "suspended")
    assert insp["supportMode"] == "suspended" and int(insp["planVersion"]) > old_ver
    assert insp["planning"] is False and insp["steps"] == [] and insp["prepared"] is None and insp["preview"] is None
    st.api.calls.clear()
    st.inspection_execute_current(real_sid)
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), "重新规划失败后严禁执行旧动作"
    # 即使被注入旧版本的 prepared，也必须被执行入口校验拦截
    insp["prepared"] = {"motionPlanId": "stale-plan", "_planVersion": old_ver, "_mode": "remote", "_supportMode": "standing", "testCase": {"testId": "CP-HEAD-SWEEP"}}
    st.inspection_execute_current(real_sid)
    assert insp["prepared"] is None and not any(c[1] == "/api/motion/execute" for c in st.api.calls)
    st.api.post = orig_post_plan
    # 失败后允许再次点击当前工况重新规划恢复
    st.inspection_set_support_mode(real_sid, "suspended")
    assert len(insp["steps"]) == 2 and insp["prepared"] is not None

    # 收口回归 B: 首次执行启动前即取消 -> 中止下发且 inspectionId 保持空 -> 刷新报告只按阶段一（不传 inspectionId）
    st.api.calls.clear()
    orig_bg_cancel = st.bg
    pending_exec_jobs = []
    st.bg = lambda fn: pending_exec_jobs.append(fn)
    st.inspection_execute_current(real_sid)
    assert st.s["activeInspectionMotion"] and st.s["activeInspectionMotion"]["serverSessionId"] == ""
    st.inspection_cancel_active()
    st.bg = orig_bg_cancel
    while pending_exec_jobs:
        pending_exec_jobs.pop(0)()
    assert insp["halted"] is True and insp["inspectionId"] is None
    assert not any(c[1] == "/api/motion/execute" for c in st.api.calls), "启动前取消不得向服务端下发执行"
    st.api.calls.clear()
    st.inspection_generate_report(real_sid)
    pre_cancel_rep_calls = [c for c in st.api.calls if c[1] == "/api/fleet/report"]
    assert pre_cancel_rep_calls and "inspectionId" not in pre_cancel_rep_calls[-1][2] and insp["reportStage"] == "static"

    # 收口回归 B2: 阶段一刷新报告在途时启动阶段二运动 -> reportLoading 必须复位且终态自动更新不丢失
    st.inspection_set_support_mode(real_sid, "standing")
    st.api.next_execute_result = None
    orig_bg_race = st.bg
    stage1_rep_jobs = []
    st.bg = lambda fn: stage1_rep_jobs.append(fn)
    st.inspection_generate_report(real_sid)
    assert insp["reportLoading"] is True
    st.bg = orig_bg_race
    # 阶段一报告请求未返回前启动第 1 步运动（分配新 inspectionId）
    st.inspection_execute_current(real_sid)
    assert insp["inspectionId"] == "insp-real-001" and insp["reportLoading"] is False, "分配新批次时必须复位旧阶段一 reportLoading"
    # 过期阶段一回调稍后到达 -> 必须被丢弃且不得卡死 reportLoading
    while stage1_rep_jobs:
        stage1_rep_jobs.pop(0)()
    assert insp["reportLoading"] is False
    st.inspection_submit_observation(real_sid, "normal", {})
    st.inspection_execute_current(real_sid)
    st.api.calls.clear()
    st.inspection_submit_observation(real_sid, "normal", {})
    auto_rep_calls = [c for c in st.api.calls if c[1] == "/api/fleet/report"]
    assert auto_rep_calls and auto_rep_calls[-1][2].get("inspectionId") == "insp-real-001" and insp["reportStage"] == "motion"

    # 收口回归 C (P1): 实机提交观察期间切换模式 -> 过期观察回调不得写入新仿真规划的 stepResults
    st.inspection_select_step(real_sid, 0)
    st.api.next_execute_result = None
    st.inspection_execute_current(real_sid)
    assert insp["pendingObserveStep"] and insp["pendingObserveStep"]["testId"] == "CP-HEAD-SWEEP"
    orig_bg_obs = st.bg
    obs_jobs = []
    st.bg = lambda fn: obs_jobs.append(fn)
    st.inspection_submit_observation(real_sid, "normal", {})
    assert insp["observing"] is True
    st.bg = orig_bg_obs
    # 在观察请求尚未返回前切换至仿真模式
    st.inspection_set_mode(real_sid, "simulate")
    assert insp["mode"] == "simulate" and insp["stepResults"] == {} and insp["observing"] is False
    # 延迟的旧实机观察回调现在返回 -> 必须被 planVersion/obs_gen 丢弃
    while obs_jobs:
        obs_jobs.pop(0)()
    assert insp["stepResults"] == {}, "过期观察回调不得写入新规划的 stepResults"

    # P1 #3: 图片上传期间切换会话，模型回复与附件严格留在原发起会话 A
    sess_a = st.create_session("会话A", inherit_robot=False, is_demo=False)
    sess_b = st.create_session("会话B", inherit_robot=False, is_demo=False)
    st.select_session(sess_a["id"])
    st.s["modelStatus"] = {"configured": True, "model": "deepseek-flash[1m]"}
    st.s["pendingImages"] = [{"id": "img-a", "name": "a.png", "mime": "image/png", "dataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"}]
    st.set_composer_text("A会话的图片问题")
    # 在上传后、分发前切到 B 会话
    orig_bg = st.bg
    deferred = []
    st.bg = lambda fn: deferred.append(fn)
    st.send_composer_message()
    assert st.s["uploadingImages"] is True
    st.select_session(sess_b["id"])
    st.bg = orig_bg
    while deferred:
        fn = deferred.pop(0)
        fn()
    assert st.s["uploadingImages"] is False
    assert any(m.get("type") == "model" for m in sess_a["messages"]), "上传后的模型回复必须落回原发起会话 A"
    assert not any(m.get("type") == "model" for m in sess_b["messages"]), "不得串发到切换后的会话 B"
    st.select_session(real_sid)

    # 验证「描述问题」入口：空输入自动预填可编辑引导前缀并触发聚焦，已有输入不覆盖
    st.set_composer_text("")
    focus_hits = []
    st.focusComposer.connect(lambda: focus_hits.append(True))
    st.start_troubleshoot_prompt()
    assert st.composerText == "我的机器人实验时遇到异常：" and len(focus_hits) == 1
    st.set_composer_text("右腿舵机抖动")
    st.start_troubleshoot_prompt()
    assert st.composerText == "右腿舵机抖动" and len(focus_hits) == 2
    st.set_composer_text("")

    # 5. 实际 QML 渲染校验（包含新卡片、视觉证据、UserBubble 缩略图与 InspectionCard，零 Qt 警告）
    view = QQuickWidget()
    view.setResizeMode(QQuickWidget.SizeRootObjectToView)
    view.resize(1380, 900)
    warnings = []
    view.engine().setOutputWarningsToStandardError(False)
    view.engine().warnings.connect(lambda errs: warnings.extend(e.description() for e in errs))
    for name, obj in {"app": st, "pal": palette, "fmt": fmt}.items():
        view.rootContext().setContextProperty(name, obj)
    view.setSource(QUrl.fromLocalFile(str(ROOT / "qml/Main.qml")))
    view.show()
    QTest.qWait(300)
    assert view.rootObject(), warnings
    st.select_session(demo_sess["id"])
    QTest.qWait(200)
    st.select_session(real_sid)
    QTest.qWait(200)
    errors = [w for w in warnings if any(k in w for k in ("ReferenceError", "TypeError", "is not a type", "Binding loop", "Detected anchors"))]
    assert not errors, errors
    if warnings:
        for w in warnings:
            print("QT_WARN:", w)
    view.close()
    view.deleteLater()
    app.processEvents()
    print(f"PASS: frontend_refactor_offline ({len(warnings)} Qt warnings)")


if __name__ == "__main__":
    main()
