.pragma library

var planStatus = { ready: "可执行", manual: "人工", blocked: "阻止", done: "完成" };
var source = { kb: "知识库", "kb-manual": "知识库 · 人工", generated: "自行尝试", manual: "人工建议", none: "无方案", blocked: "安全阻止" };
var severity = { fail: "故障", warn: "警告", unknown: "未知", ok: "正常", critical: "严重", high: "高", medium: "中等", low: "较低" };
var mode = { probe: "只读探测", selfcheck: "只读自检", diagnose: "只读诊断", all: "完整自检报告", plan: "修复计划", repair: "修复阶段（安全演练）", verify: "修复与复检", auto: "自动修复" };
var modelSource = { env: "服务端环境变量", memory: "本次进程内存", none: "未配置" };
var confidence = { high: "高", medium: "中", low: "低" };

function planStatusText(v) { return planStatus[v] || v || "—"; }
function sourceText(v) { return source[v] || v || "—"; }
function severityText(v) { return severity[v] || v || "—"; }
function severityTone(v) { return v === "fail" ? "fail" : v === "warn" ? "warn" : v === "ok" ? "ok" : "muted"; }
function checkMeta(status) {
    switch (status) {
    case "ok": return { label: "正常", symbol: "checkmark.circle", tone: "ok" };
    case "warn": return { label: "警告", symbol: "exclamationmark.triangle", tone: "warn" };
    case "fail": return { label: "故障", symbol: "xmark.circle", tone: "fail" };
    default: return { label: "未知", symbol: "questionmark.circle", tone: "unknown" };
    }
}
function outcomeMeta(status) {
    switch (status) {
    case "success": return { label: "成功", symbol: "checkmark", tone: "ok" };
    case "failed": return { label: "失败", symbol: "xmark", tone: "fail" };
    case "blocked": return { label: "阻止", symbol: "lock", tone: "warn" };
    case "manual_required": return { label: "人工", symbol: "questionmark.circle", tone: "info" };
    case "dry_run": return { label: "安全演练", symbol: "eye", tone: "violet" };
    case "skipped": return { label: "跳过", symbol: "minus", tone: "muted" };
    default: return { label: status || "未知", symbol: "questionmark.circle", tone: "muted" };
    }
}
function confidenceText(v) { return confidence[v] || v || "—"; }
function verdictText(summary) {
    if (!summary) return "尚未完成检测";
    if ((summary.fail || 0) > 0) return "发现 " + summary.fail + " 项故障";
    if ((summary.warn || 0) > 0) return "有 " + summary.warn + " 项需要注意";
    if ((summary.unknown || 0) > 0) return "未发现明确故障";
    return "各项检查正常";
}
function verdictSub(summary) {
    if (!summary) return "";
    var total = (summary.ok || 0) + (summary.warn || 0) + (summary.fail || 0) + (summary.unknown || 0);
    if ((summary.fail || 0) > 0) return "共 " + total + " 项检查，故障需要人工确认后再执行修复。";
    if ((summary.warn || 0) > 0) return "共 " + total + " 项检查。警告项不一定会自动修复，请结合知识库与现场观察判断。";
    if ((summary.unknown || 0) > 0) return "共 " + total + " 项检查。未知项通常是事件式发布或未接入的传感器，不代表故障。";
    return "所有可判定检查项均正常。";
}
function toneColor(name) {
    var p = typeof pal !== "undefined" ? pal : null;
    if (!p) return "#888888";
    switch (name) {
    case "ok": case "success": return p.ok;
    case "warn": case "amber": return p.warn;
    case "fail": case "red": return p.red;
    case "unknown": case "blue": case "info": return p.blue;
    case "violet": return p.violet;
    case "orange": return p.orange;
    case "accent": return p.accent;
    default: return p.muted;
    }
}
function compact(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    if (Array.isArray(v) || (typeof v === "object" && typeof v.length === "number")) {
        return list(v).map(function (item) { return compact(item); }).filter(function (s) { return s.length > 0; }).join("；");
    }
    if (typeof v === "object") {
        var keyMap = {
            rosMaster: "ROS 主节点", bodyhubState: "BodyHub 状态", masterId: "控制权编号",
            requiredChecks: "必需检查项", checks: "关联检查项", expectStatus: "期望状态",
            targetChecks: "复检目标项", timeoutSec: "超时时间（秒）", retries: "重试次数",
            requiresRobotConnected: "需要已连接机器人", safeMode: "安全模式", notes: "说明"
        };
        var lines = [];
        var keys = Object.keys(v);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var val = v[k];
            if (val === null || val === undefined || val === "") continue;
            var label = keyMap[k] || k;
            var valStr = (val === true) ? "是" : (val === false ? "否" : compact(val));
            lines.push("• " + label + "：" + valStr);
        }
        return lines.join("\n");
    }
    return String(v);
}
function list(v) {
    if (v === null || v === undefined) return [];
    if (Array.isArray(v)) return v;
    if (typeof v === "object" && typeof v.length === "number") {
        var out = [];
        for (var i = 0; i < v.length; i++) out.push(v[i]);
        return out;
    }
    return [];
}
function obj(v) { return (v && typeof v === "object" && typeof v.length !== "number" && !Array.isArray(v)) ? v : {}; }
