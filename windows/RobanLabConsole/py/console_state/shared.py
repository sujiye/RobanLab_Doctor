import uuid


DEFAULT_SETTINGS = {
    "theme": "light",
    "sshUser": "lemon",
    "sshPort": 22,
    "concurrency": 3,
    "serverURL": "http://127.0.0.1:8790",
    "repoPath": "",
    "recentRobotIds": [],
    "hiddenRecentIds": [],
    "lastRobotId": "",
    "autoReconnect": True,
    "lastDisconnectedByUser": False,
}

SUGGESTION_TEXT = """我可以协助完成以下工作：
· 只读自检：检查 22 个关节、BodyHub、相机、电池与系统日志
· 修复计划：分组故障并检索领域知识库
· 自动修复安全演练：完整预演修复流程，真实执行前逐次确认
· 运动测试 / 代码修复与修改 / 零位标定 / 视觉诊断

也可以直接输入 /selfcheck、/plan、/auto、/motion、/code、/calibrate 或 /diagnose。"""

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


def to_py(value):
    """将 QML 传入的 QJSValue（含嵌套容器）安全转换为原生 Python 对象。"""
    if hasattr(value, "toVariant"):
        try:
            value = value.toVariant()
        except Exception:
            pass
    if isinstance(value, dict):
        return {k: to_py(v) for k, v in value.items()}
    if isinstance(value, list):
        return [to_py(v) for v in value]
    if isinstance(value, tuple):
        return [to_py(v) for v in value]
    return value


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
    raw_recent = s.get("recentRobotIds")
    recent = []
    if isinstance(raw_recent, (list, tuple)):
        for item in raw_recent:
            rid = str(item or "").strip()
            if rid and rid not in recent:
                recent.append(rid[:40])
            if len(recent) >= 12:
                break
    s["recentRobotIds"] = recent
    raw_hidden = s.get("hiddenRecentIds")
    hidden = []
    if isinstance(raw_hidden, (list, tuple)):
        for item in raw_hidden:
            rid = str(item or "").strip()
            if rid and rid not in hidden:
                hidden.append(rid[:40])
            if len(hidden) >= 50:
                break
    s["hiddenRecentIds"] = hidden
    s["lastRobotId"] = str(s.get("lastRobotId") or "").strip()[:40]
    s["autoReconnect"] = bool(s.get("autoReconnect", True))
    s["lastDisconnectedByUser"] = bool(s.get("lastDisconnectedByUser", False))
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
