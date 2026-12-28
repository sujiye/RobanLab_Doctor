import uuid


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
