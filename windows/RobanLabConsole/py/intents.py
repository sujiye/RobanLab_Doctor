# -*- coding: utf-8 -*-
"""意图解析与快捷动作：与 SwiftUI 版 Intents.swift 对齐。"""
import re

QUICK_ACTIONS = [
    {
        "id": "selfcheck", "label": "一键综合体检", "detail": "检查系统状态、传感器与标准关节运动，自动同步实验室台账并生成验收记录",
        "symbol": "stethoscope", "slash": "/selfcheck",
        "intent": {"kind": "inspection"},
    },
    {
        "id": "troubleshoot", "label": "实验排障", "detail": "描述现象或上传现场照片，结合课程知识库与现场实测定位软硬件故障",
        "symbol": "camera", "slash": "/diagnose",
        "intent": {"kind": "troubleshoot"},
    },
    {
        "id": "code", "label": "脚本检查与修改", "detail": "指定机器人端或本地 Python 脚本，检查语法与动作帧安全，预览差异后受控修改",
        "symbol": "terminal", "slash": "/code",
        "intent": {"kind": "code_repair"},
    },
]

SLASH_COMMANDS = [
    {"name": "selfcheck", "detail": "只读自检与归因", "symbol": "stethoscope", "run": "selfcheck"},
    {"name": "plan", "detail": "故障分组与知识库修复建议", "symbol": "book", "run": "plan"},
    {"name": "auto", "detail": "先预演修复方案，确认后执行并复检", "symbol": "checkmark.shield", "run": "auto"},
    {"name": "repair", "detail": "确认并执行已生成的修复计划", "symbol": "bolt", "run": "approval"},
    {"name": "calibrate", "detail": "零位标定与偏移补丁生成", "symbol": "slider.horizontal.3", "run": "calibrate"},
    {"name": "identify", "detail": "手动转动识别关节 ID", "symbol": "cpu", "run": "identify"},
    {"name": "diagnose", "detail": "视觉与现场描述联合诊断", "symbol": "camera", "run": "diagnosis"},
    {"name": "code", "detail": "学生代码静态检查、修复与按需求修改", "symbol": "terminal", "run": "code"},
    {"name": "motion", "detail": "22 关节标准运动测试与降级验机", "symbol": "activity", "run": "motion"},
    {"name": "fleet", "detail": "实验室台账、多机对比与批量体检", "symbol": "network", "run": "fleet"},
    {"name": "report", "detail": "打开历史报告与多机对比", "symbol": "doc.text", "run": "reports"},
    {"name": "kb", "detail": "浏览四层知识库与调用热力图", "symbol": "book", "run": "kb"},
    {"name": "safety", "detail": "查看操作安全须知", "symbol": "shield", "run": "safety"},
    {"name": "connect", "detail": "连接机器人或从台账选择设备", "symbol": "wifi", "run": "connect"},
    {"name": "demo", "detail": "运行一次本地演示流程", "symbol": "sparkle", "run": "demo"},
    {"name": "model", "detail": "模型与 API Key 设置", "symbol": "slider.horizontal.3", "run": "model"},
]


def intent(kind, mode=None, page=None, tab=None, requires_robot=False, origin=None):
    return {
        "kind": kind, "mode": mode, "page": page, "tab": tab,
        "requiresRobot": bool(requires_robot), "origin": origin,
    }


def slash_matches(query):
    text = query or ""
    if text.startswith("/"):
        text = text[1:]
    lowered = text.lower()
    if not lowered:
        return list(SLASH_COMMANDS)
    return [c for c in SLASH_COMMANDS if c["name"].lower().startswith(lowered) or text in c["detail"]]


SLASH_ALIASES = {
    "apply": "repair",
    "visual": "diagnose",
    "code-repair": "code",
    "modify": "code",
    "reports": "report",
}


def command_named(name):
    text = (name or "").lstrip("/").strip().lower()
    canonical = SLASH_ALIASES.get(text, text)
    for c in SLASH_COMMANDS:
        if c["name"] == canonical:
            return c
    return None


INSPECTION_CMD_RE = re.compile(
    r"综合体检|全面体检|全身体检|整机体检|功能自检|综合自检|健康检查|整机检测|全身检查|全身检测|"
    r"全面检查|整体检查|完整检查|整机检查|功能检查|功能检测|一键.{0,6}(?:体检|自检|检查|检测)|"
    r"(?:做|来|跑|开始|执行|进行|启动|发起|帮我|帮忙|给我|我要|我想).{0,8}(?:体检|自检)|"
    r"(?:帮我|请|帮忙|给|对)?\s*(?:检查|检测)(?:一下|下)?(?:机器人|设备)(?:整体|状态|情况)?[。.!！\s]*$|"
    r"^(?:给|对|帮我把)?(?:机器人|设备)(?:做|来|进行|开始)?(?:一次|一个|一下)?(?:检查|检测|体检|自检)(?:一下|下)?[。.!！\s]*$|"
    r"^(?:体检|自检)(?:一下|下)?[。.!！\s]*$",
    re.I,
)
TROUBLESHOOT_CMD_RE = re.compile(
    r"^(?:(?:请|帮我|帮忙|给我|我要|我想|麻烦)\s*)?"
    r"(?:(?:做|进行|开始|进入|打开|启动|来|使用)\s*)?"
    r"(?:(?:一次|一个|一下)\s*)?"
    r"(?:(?:实验|故障|异常|机器人|设备|问题)*)\s*(?:排障|排查)\s*"
    r"(?:一下|下|故障|问题|机器人|设备|实验)?[。.!！\s]*$",
    re.I,
)
CODE_CMD_RE = re.compile(
    r"代码\s*(?:修复|修改|检查|审查|诊断|优化)|脚本\s*(?:检查|修复|修改|审查|诊断|优化)|"
    r"(?:检查|修复|修改|审查|诊断|优化|查看|看看|看一下|看下|改|修).{0,40}\.py\b|"
    r"\.py\b.{0,24}(?:检查|修复|修改|审查|优化|改|修|报错|出错)|"
    r"(?:检查|修复|修改|审查|诊断|优化|查看|看看|看一下|看下|改|修).{0,12}(?:代码|脚本)|"
    r"(?:代码|脚本|程序).{0,8}(?:修复|修改|检查|审查|诊断|优化|报错|出错|异常|错误)|"
    r"学生代码|动作帧.{0,4}(?:超限|检查|修改)|按需求修改",
    re.I,
)
CODE_TARGET_RE = re.compile(r"[A-Za-z0-9_~][A-Za-z0-9_./\\\-]*\.py\b")


def extract_code_target(text):
    """从自然语言里提取第一个 .py 脚本路径，供代码修复面板预填。"""
    m = CODE_TARGET_RE.search(str(text or ""))
    if not m:
        return ""
    return m.group(0).strip("`'\"")


def infer(raw):
    text = (raw or "").strip()
    if not text:
        return intent("empty")
    if text == "/":
        return intent("command")
    if text.startswith("/"):
        first = text[1:].split(" ", 1)[0].lower()
        if first in ("selfcheck", "plan", "auto", "probe"):
            return intent("workflow", mode=first, requires_robot=True, origin="slash")
        if first in ("repair", "apply"):
            return intent("approval", requires_robot=True, origin="slash")
        if first == "calibrate":
            return intent("navigate", page="calibration", tab="calibrate", origin="slash")
        if first == "identify":
            return intent("navigate", page="calibration", tab="identify", origin="slash")
        if first in ("diagnose", "visual"):
            return intent("navigate", page="diagnosis", origin="slash")
        if first in ("code", "code-repair", "modify"):
            return intent("code_repair", origin="slash")
        if first == "motion":
            return intent("navigate", page="motion", origin="slash")
        if first in ("fleet", "ledger"):
            return intent("navigate", page="fleet", origin="slash")
        if first in ("report", "reports"):
            return intent("navigate", page="reports", origin="slash")
        if first == "kb":
            return intent("navigate", page="kb", origin="slash")
        if first == "safety":
            return intent("navigate", page="safety", origin="slash")
        if first == "connect":
            return intent("connect", origin="slash")
        if first == "demo":
            return intent("demo", origin="slash")
        if first == "model":
            return intent("model", origin="slash")
        return intent("unknown", origin="slash")

    def rx(pattern, flags=0):
        return re.search(pattern, text, flags) is not None

    if rx(r"取消|停止运行|停止任务|停一下"):
        return intent("cancel")
    if rx(r"模型设置|接入模型|API\s*Key|apiKey", re.I):
        return intent("model")
    if rx(r"演示|demo", re.I):
        return intent("demo")
    # 三个首页功能组件的自然语言入口：综合体检 / 实验排障 / 脚本检查与修改
    if INSPECTION_CMD_RE.search(text):
        return intent("inspection")
    if TROUBLESHOOT_CMD_RE.search(text):
        return intent("troubleshoot")
    if rx(r"视觉|看图|图片|照片|摄像头|画面|拍一张"):
        return intent("navigate", page="diagnosis")
    if CODE_CMD_RE.search(text):
        it = intent("code_repair")
        target = extract_code_target(text)
        if target:
            it["targetPath"] = target
        return it
    if rx(r"台账|实验室.*(设备|机器人)|批量体检|多机.*(对比|比较)|验收报告|fleet", re.I):
        return intent("navigate", page="fleet")
    if rx(r"运动测试|动作测试|关节运动|测关节|3d\s*预演|降级验机", re.I):
        return intent("navigate", page="motion")
    if rx(r"关节.*识别|识别.*关节|不知道.*(id|编号)|哪个关节", re.I):
        return intent("navigate", page="calibration", tab="identify")
    if rx(r"标定|零点|零位|offset", re.I):
        return intent("navigate", page="calibration", tab="calibrate")
    if rx(r"确认执行|真正修复|开始修复|执行修复|真修|帮我修|修复一下|apply", re.I):
        return intent("approval", requires_robot=True)
    if rx(r"修复|自动修复|repair", re.I):
        return intent("workflow", mode="auto", requires_robot=True)
    if rx(r"计划|plan|知识库.*(修|方案)", re.I):
        return intent("workflow", mode="plan", requires_robot=True)
    if rx(r"自检|检查|体检|状态|健康|诊断"):
        return intent("workflow", mode="selfcheck", requires_robot=True)
    if rx(r"报告|历史记录|上次"):
        return intent("navigate", page="reports")
    if rx(r"知识库|案例|经验|kb", re.I):
        return intent("navigate", page="kb")
    if rx(r"安全|规则|attention", re.I):
        return intent("navigate", page="safety")
    if rx(r"连接|ip|地址|机器人地址", re.I):
        return intent("connect")
    if rx(r"^(你好|hi|hello|嗨|在吗)[!！。\s]*$", re.I):
        return intent("chat")
    return intent("unknown")


def label(intent_obj):
    kind = intent_obj.get("kind")
    if kind == "empty":
        return "安全优先"
    if kind == "command":
        return "命令"
    if kind == "model":
        return "模型设置"
    if kind == "inspection":
        return "综合体检"
    if kind == "troubleshoot":
        return "实验排障"
    if kind == "workflow":
        mode = intent_obj.get("mode")
        if mode == "selfcheck":
            return "只读"
        if mode == "probe":
            return "只读 · 探测"
        if mode == "plan":
            return "只读 · 计划"
        if mode == "auto":
            return "修复 · 安全演练"
        return "只读"
    if kind == "approval":
        return "修复 · 需确认"
    if kind == "code_repair":
        return "代码修改"
    if kind == "navigate":
        page = intent_obj.get("page")
        return {"calibration": "零位标定", "diagnosis": "视觉诊断", "motion": "运动测试",
                "kb": "知识库", "reports": "报告", "fleet": "实验室台账", "safety": "安全须知"}.get(page, "页面")
    if kind == "demo":
        return "演示"
    if kind == "connect":
        return "连接"
    if kind == "cancel":
        return "取消"
    if kind == "chat":
        return "对话"
    return "未识别"


def intent_tone(intent_obj):
    kind = intent_obj.get("kind")
    if kind == "approval":
        return "orange"
    if kind == "workflow" and intent_obj.get("mode") == "auto":
        return "violet"
    if kind == "navigate" and intent_obj.get("page") in ("calibration", "diagnosis", "motion", "fleet"):
        return "violet"
    if kind in ("code_repair", "inspection", "troubleshoot"):
        return "violet"
    if kind == "empty":
        return "muted"
    return "muted"


# ---------------------------------------------------------------- 现场实测触发
IPV4_RE = re.compile(
    r"(?<![\d.])((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})(?![\d.])"
)

PROBLEM_RE = re.compile(
    r"冒烟|焦味|异味|发烫|过热|火花|跌落|摔倒|不动|没反应|没有反应|卡住|卡顿|抖动|异响|下垂|抬不起|动不了|"
    r"失灵|坏了|故障|异常|报错|错误|黑屏|花屏|没画面|没有画面|无图像|连不上|断网|充不上|掉电|站不稳|"
    r"听不到|不工作|无法|不能|没数据|无数据|不准|偏移|不对劲|问题|不转|不走|没力气|无力|发烫"
)

QUESTION_RE = re.compile(r"怎么|如何|为什么|为啥|什么|原理|教程|介绍|说明|能不能|可以吗|是否|区别|吗[?？]?$|[?？]")


def extract_ipv4(text):
    m = IPV4_RE.search(str(text or ""))
    return m.group(1) if m else ""


def strip_ipv4(text):
    out = IPV4_RE.sub(" ", str(text or ""))
    out = re.sub(r"\s+", " ", out).strip()
    out = re.sub(r"^[，,。.:：;；、\s]+", "", out).strip()
    return out


def looks_like_problem(text):
    return bool(PROBLEM_RE.search(str(text or "")))


def is_question_like(text):
    t = str(text or "").strip()
    return bool(QUESTION_RE.search(t)) or t.endswith("？") or t.endswith("?")
