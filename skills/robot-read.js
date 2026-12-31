'use strict';

const sshRun = require('./ssh-run.js');
const safety = require('./safety.js');
const { classifyCommand, makeErr, READONLY_SERVICES } = require('./commands/classification.js');
const { splitShellSegments, shellTokens } = require('./commands/tokenizer.js');

/**
 * robot-read —— Agent 的机器人 SSH 执行通道（全权限 + 风险分级）。
 *
 * 原则（2026-12-28 调整）：
 *   - 模型原则上拥有完整的读取、修改与运行权限：允许管道、引号、重定向、grep/sed/python/shell 脚本、
 *     在非敏感目录写文件/改学生代码/运行实验脚本等；不再按「命令白名单」或全文关键词粗暴拦截。
 *   - 只有真正的高危操作才需要人工同意：返回 APPROVAL_REQUIRED + 风险原因，由模型调用
 *     propose_action(action="exec_confirm", command=..., reason=...) 生成确认动作卡，
 *     用户在客户端勾选确认后由 /api/robot/exec（confirm=true）执行同一命令。
 *   - ATTENTION 明确禁止 Agent 自行执行的操作（重启/关机/杀 ROS 核心进程/卸力/写舵机寄存器/
 *     写 offset.yaml 等零位与系统配置/改 ATTENTION 本身）仍返回 ATTENTION_FORBIDDEN，只能由用户手动执行。
 *   - 风险分类只看「真正会执行的命令位置」：grep 的搜索模式、echo 的文本、cat 的内容不再触发误报。
 *   - 所有命令经 `ssh <robot> bash -s` 发送脚本：先 source ROS 环境（同 probe/active-tests），
 *     再用 `timeout -k 2 <秒> bash -s <<'EOF'` 包住用户命令；输出截断并做 IPv4 脱敏。
 */


const id = 'robot-read';
const title = '机器人 SSH 执行（Agent 工具，高危需人工批准）';
const description = '在当前会话已连接的机器人上执行任意 shell 命令（读/改/运行）；高危操作需人工确认';
const inputs = {
  command: 'string，要执行的完整 shell 命令或脚本（允许管道/重定向/引号；多行脚本亦可）',
  timeoutMs: 'number，可选，默认 15000，范围 3000–60000',
  approved: 'boolean，仅 /api/robot/exec 在用户确认后传入；模型工具不得自行传 true'
};


const DEFAULT_TIMEOUT_MS = 15000;
const MAX_STDOUT_CHARS = 6000;
const MAX_STDERR_CHARS = 1500;


function validateCommand(command) {
  try {
    const risk = classifyCommand(command);
    return { ok: true, ...risk };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code || 'INVALID_COMMAND' };
  }
}

function pickDelimiter(command) {
  let delimiter = '__ROBAN_AGENT_CMD_7f3c__';
  let n = 0;
  while (command.includes(delimiter)) {
    n += 1;
    delimiter = `__ROBAN_AGENT_CMD_7f3c_${n}__`;
  }
  return delimiter;
}

/**
 * 远端 bash -s 脚本：先加载 ROS 环境（与 templates/probe.sh、active-tests.sh 相同路径），
 * 再把用户命令放进 `timeout -k 2 <秒> bash -s <<'EOF'` 中执行（支持任意管道/引号/多行脚本）。
 */
function buildRemoteScript(command, seconds) {
  const delimiter = pickDelimiter(String(command || ''));
  return [
    'set +u',
    'export ROS_MASTER_URI="${ROS_MASTER_URI:-http://localhost:11311}"',
    'for distro in kinetic noetic melodic; do',
    '  if [ -f "/opt/ros/$distro/setup.bash" ]; then . "/opt/ros/$distro/setup.bash" 2>/dev/null; break; fi',
    'done',
    'for ws in "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" "$HOME/robot_ros_application_newest/catkin_ws/devel/setup.bash"; do',
    '  if [ -f "$ws" ]; then . "$ws" 2>/dev/null; break; fi',
    'done',
    'if command -v timeout >/dev/null 2>&1; then',
    `  timeout -k 2 ${seconds} bash -s <<'${delimiter}'`,
    String(command || ''),
    delimiter,
    'else',
    `  bash -s <<'${delimiter}'`,
    String(command || ''),
    delimiter,
    'fi',
    ''
  ].join('\n');
}

function clip(text, max) {
  const value = String(text == null ? '' : text);
  if (value.length <= max) return { text: value, truncated: false };
  return { text: value.slice(0, max) + `\n...（已截断，原长度 ${value.length} 字符）`, truncated: true };
}

/**
 * 执行机器人 SSH 命令。
 * - tier=normal：直接执行；
 * - tier=approval：只有在 input.approved === true（由用户在 /api/robot/exec 确认后传入）才执行，
 *   否则返回 APPROVAL_REQUIRED 指导模型走 exec_confirm 动作卡；
 * - tier=forbidden：永远不执行，返回 ATTENTION_FORBIDDEN（人工处理）。
 */
async function run(ctx, input = {}, deps = {}) {
  const command = String(input.command == null ? '' : input.command).trim();
  if (!command) throw makeErr('缺少 command', 'INVALID_COMMAND', 400);
  const risk = classifyCommand(command);
  if (risk.tier === 'forbidden') {
    return {
      ok: false,
      blocked: true,
      code: 'ATTENTION_FORBIDDEN',
      tier: 'forbidden',
      command,
      reasons: risk.reasons,
      guidance: '按 ATTENTION 规则 2/3，该操作只能由用户手动执行，Agent 不能执行（即使口头同意）。请向用户说明原因、支撑条件、风险与复检方法。'
    };
  }
  if (risk.tier === 'approval' && input.approved !== true) {
    return {
      ok: false,
      blocked: true,
      approvalRequired: true,
      code: 'APPROVAL_REQUIRED',
      tier: 'approval',
      command,
      reasons: risk.reasons,
      guidance: '这是需要人工批准的高风险操作。请调用 propose_action(action="exec_confirm", command=原样命令, reason=原因) 让用户在客户端确认；不要改写命令规避审批，也不要重复调用本工具。'
    };
  }
  const ssh = deps.ssh || sshRun;
  if (!ctx || !ctx.remote || !ctx.remote.host) {
    throw makeErr('当前会话尚未连接机器人：请先由用户确认并连接机器人（connect_robot），再执行命令', 'ROBOT_NOT_CONNECTED', 409);
  }
  const rules = safety.loadRules(ctx);
  if (typeof ctx.log === 'function') {
    ctx.log(`[robot-exec] tier=${risk.tier} rules=${rules.sha256.slice(0, 12)} command=${command.slice(0, 160)}`);
  }
  const requested = Number(input.timeoutMs);
  const timeoutMs = Number.isFinite(requested)
    ? Math.max(3000, Math.min(60000, Math.round(requested)))
    : DEFAULT_TIMEOUT_MS;
  const seconds = Math.max(3, Math.round(timeoutMs / 1000));
  const script = buildRemoteScript(command, seconds);
  const startedAt = Date.now();
  let res;
  try {
    res = await ssh.run(ctx, { command: 'bash -s', input: script, timeoutMs: timeoutMs + 6000 });
  } catch (err) {
    const message = safety.redactIps((err && err.message) || String(err)).slice(0, 600);
    throw makeErr(`SSH 执行失败：${message}`, 'SSH_EXEC_FAILED', 502);
  }
  const durationMs = Date.now() - startedAt;
  const rawStdout = String(res.stdout || '');
  const rawStderr = String(res.stderr || '');
  const stdout = clip(safety.redactIps(rawStdout), MAX_STDOUT_CHARS);
  const stderr = clip(safety.redactIps(rawStderr), MAX_STDERR_CHARS);
  const timedOut = res.code === 124 || res.code === 137;
  const exitCode = res.code;
  let note = '';
  if (exitCode === 255) {
    const hint = sshRun.failureHint(rawStderr);
    note = hint || 'SSH 连接失败（exit=255），请确认机器人在线且当前会话的地址是用户确认过的当前地址。';
  } else if (exitCode === 127) {
    note = '命令不存在（exit=127）。ROS 命令可直接使用命令名（服务端已自动 source ROS 环境）；其他命令请确认已安装。';
  } else if (exitCode === 126) {
    note = '命令不可执行（exit=126）：检查路径与权限。';
  } else if (timedOut) {
    note = `命令在远端被 timeout ${seconds}s 终止（对持续输出命令属正常，stdout 为终止前输出）。`;
  } else if (exitCode !== 0) {
    note = '命令返回非零退出码，stderr 可能说明原因。';
  }
  return {
    ok: exitCode === 0 || (timedOut && rawStdout.trim().length > 0),
    tier: risk.tier,
    approved: risk.tier === 'approval' ? true : undefined,
    reasons: risk.reasons,
    command,
    exitCode,
    timedOut,
    durationMs,
    stdout: stdout.text,
    stdoutTruncated: stdout.truncated,
    stderr: stderr.text,
    stderrTruncated: stderr.truncated,
    note
  };
}

module.exports = {
  id, title, description, inputs, run,
  classifyCommand, validateCommand, buildRemoteScript, splitShellSegments, shellTokens,
  READONLY_SERVICES, MAX_STDOUT_CHARS, MAX_STDERR_CHARS
};
