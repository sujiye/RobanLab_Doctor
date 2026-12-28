'use strict';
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

const safety = require('./safety.js');
const sshRun = require('./ssh-run.js');

const id = 'robot-read';
const title = '机器人 SSH 执行（Agent 工具，高危需人工批准）';
const description = '在当前会话已连接的机器人上执行任意 shell 命令（读/改/运行）；高危操作需人工确认';
const inputs = {
  command: 'string，要执行的完整 shell 命令或脚本（允许管道/重定向/引号；多行脚本亦可）',
  timeoutMs: 'number，可选，默认 15000，范围 3000–60000',
  approved: 'boolean，仅 /api/robot/exec 在用户确认后传入；模型工具不得自行传 true'
};

const MAX_COMMAND_CHARS = 8000;
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_STDOUT_CHARS = 6000;
const MAX_STDERR_CHARS = 1500;

// 明确只读的 ROS 服务（含常见前缀启发式见 isReadonlyService）。
const READONLY_SERVICES = new Set([
  '/MediumSize/BodyHub/GetStatus',
  '/MediumSize/BodyHub/GetMasterID',
  '/MediumSize/BodyHub/GetJointAngle',
  '/MediumSize/BodyHub/PresentTemperature',
  '/MediumSize/BodyHub/ScanServo',
  '/rosout/get_loggers'
]);

// 运动/状态切换/舵机写入相关的 API 模式（用于内联 python/bash、services、topics 的风险判断）。
const FORBIDDEN_API_RE = /(setservolockstate|set\s*servo\s*lock|setservotarposition|syncwrite|instwrite|writeregister|torque[_ ]?enable\s*[:=]?\s*0|dxlinitpose)/i;
const MOTION_API_RE = /(statejump|setservotarposition|motoposition|headposition|jointcontrol|gaitcommand|cmd_vel|\/joint\/angle\/target|\/virtualpanel|directmethod\/(?!get))|(?:syncwrite|instwrite)/i;
const MOTION_TOPIC_RE = /(\/MediumSize\/BodyHub\/(MotoPosition|HeadPosition|jointControl|Status|ServoPositions)|\/gaitCommand|\/cmd_vel|\/joint\/angle\/(target|measure)|\/IK\/state|\/VirtualPanel)/i;
const SENSITIVE_READ_RE = /(\.ssh(\/|$)|id_rsa|id_ed25519|authorized_keys|\.env(\.|$|\/)|shadow|sudoers|\.bash_history|\.netrc|\.git-credentials|environ\b|credentials|private[_-]?key)/i;
const SENSITIVE_WRITE_RE = /(offset\.yaml|dxlinitpose\.yaml|\.lejuconfig|sensornameid\.yaml|udev|firmware|attention\.md|attention\/|\.ssh(\/|$)|authorized_keys|\/etc(\/|$)|\/opt\/ros(\/|$)|\/usr(\/|$)|\/boot(\/|$)|\/lib(\/|$)|\/sys(\/|$)|\/proc(\/|$)|\/dev(\/|$)|\/sbin(\/|$)|\/bin(\/|$)|roslaunch|roscore)/i;
const VENDOR_WRITE_RE = /((^|\/)bodyhub(_new)?(\/|$)|dynamixelsdk|ikmodule|gaitcommander|robot_ros_application|catkin_ws\/src)/i;
const ROBOT_SERVICE_RE = /(bodyhub|leju|roscore|rosmaster|roslaunch|robot|robot_ros_application|dynamixel)/i;
const PACKAGE_MANAGER_RE = /^(apt|apt-get|aptitude|dpkg|pip|pip3|conda|npm|yarn|snap|rpm|yum)$/i;
const READONLY_SCAN_BINS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'zgrep', 'git-grep']);
const READONLY_BINS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'zgrep',
  'stat', 'file', 'find', 'df', 'free', 'ps', 'pgrep', 'lsof', 'nproc', 'sensors', 'lsb_release',
  'lsusb', 'lsblk', 'dmesg', 'journalctl', 'ip', 'ifconfig', 'hostname', 'uptime', 'date', 'uname',
  'id', 'whoami', 'which', 'whereis', 'readlink', 'realpath', 'getent', 'echo', 'printf', 'env',
  'printenv', 'pwd', 'true', 'false', 'test', '[', 'sort', 'uniq', 'cut', 'tr', 'nl', 'awk', 'sed',
  'less', 'more', 'strings', 'xxd', 'od', 'md5sum', 'sha1sum', 'sha256sum', 'basename', 'dirname',
  'diff', 'cmp', 'comm', 'wc', 'tree', 'du', 'alias', 'type', 'history'
]);
const WRITE_BINS = new Set(['cp', 'mv', 'rm', 'rmdir', 'mkdir', 'touch', 'tee', 'dd', 'truncate', 'ln', 'install', 'patch', 'rsync', 'unzip', 'tar', 'gzip', 'gunzip']);
const SHELL_BINS = new Set(['bash', 'sh', 'zsh', 'dash', 'python', 'python2', 'python3', 'node', 'perl', 'ruby', 'php']);

function unique(list) {
  return [...new Set(list.filter(Boolean))];
}

function addReason(state, tier, reason) {
  const rank = { normal: 0, approval: 1, forbidden: 2 };
  if (rank[tier] > rank[state.tier]) state.tier = tier;
  if (reason && !state.reasons.includes(reason)) state.reasons.push(reason);
}

/**
 * 轻量 shell 拆分：按 ; && || | 换行 括号 拆分简单命令（引号内的分隔符不拆）。
 * 同时识别后台执行 & 与命令替换 $(...) / `...`。
 */
function splitShellSegments(command) {
  const text = String(command == null ? '' : command);
  const segments = [];
  const operators = [];
  let buf = '';
  let quote = null;
  let substitution = false;
  let i = 0;
  const push = (op) => {
    const value = buf.trim();
    if (value) {
      segments.push(value);
      operators.push(op || ';');
    }
    buf = '';
  };
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote !== "'" && i + 1 < text.length) {
        buf += ch + text[i + 1];
        i += 2;
        continue;
      }
      buf += ch;
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      buf += ch + text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '#' && (buf === '' || /\s$/.test(buf))) {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '$' && text[i + 1] === '(') substitution = true;
    if (ch === '`') substitution = true;
    if (ch === ';' || ch === '\n') {
      push(';');
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (text[i + 1] === '|') { push('||'); i += 2; } else { push('|'); i += text[i + 1] === '&' ? 2 : 1; }
      continue;
    }
    if (ch === '&') {
      if (text[i + 1] === '&') { push('&&'); i += 2; continue; }
      if (text[i + 1] === '>') { buf += ch; i += 1; continue; }
      if (buf.endsWith('>') || buf.endsWith('<')) { buf += ch; i += 1; continue; }
      push('&');
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      push(';');
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  push('');
  return { segments, operators, substitution };
}

/** 引号感知的简单分词（去掉引号、处理反斜杠转义）。 */
function shellTokens(segment) {
  const text = String(segment || '');
  const out = [];
  let cur = '';
  let has = false;
  let quote = null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote !== "'" && i + 1 < text.length) {
        cur += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) { quote = null; i += 1; continue; }
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; i += 1; continue; }
    if (ch === '\\' && i + 1 < text.length) { cur += text[i + 1]; has = true; i += 2; continue; }
    if (/\s/.test(ch)) {
      if (cur || has) { out.push(cur); cur = ''; has = false; }
      i += 1;
      continue;
    }
    cur += ch;
    has = true;
    i += 1;
  }
  if (cur || has) out.push(cur);
  return out;
}

function stripRedirections(segment) {
  // 返回重定向目标列表，并把重定向片段从命令文本中剔除，避免目标被当成参数。
  const targets = [];
  const cleaned = String(segment || '').replace(
    /(?:^|\s)(?:\d*>>?|\d*>&\d+|&>>?|\d*<<?)\s*([^\s;|&]+)/g,
    (match, target) => {
      if (target && !/^\d+$/.test(target)) targets.push(target);
      return ' ';
    }
  );
  return { cleaned: cleaned.trim(), targets };
}

function baseName(token) {
  const value = String(token || '');
  return value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value;
}

function isReadonlyService(service) {
  const name = String(service || '');
  if (!name) return false;
  if (READONLY_SERVICES.has(name)) return true;
  if (/\/(Get|List|Describe|Has|Search|Query|Read|Lookup)[A-Za-z0-9_]*$/.test(name)) return true;
  if (/^\/rosapi\//.test(name)) return true;
  return false;
}

function checkTargetPathWritable(target, state) {
  const value = String(target || '');
  if (!value || value === '/dev/null' || value === '-' || /^&\d+$/.test(value)) return;
  if (SENSITIVE_WRITE_RE.test(value) || /^\/$/.test(value) || /^\/\*$/.test(value)) {
    addReason(state, 'forbidden', `禁止自动写入/修改受保护路径：${value}（零位/系统配置/安全规则/ROS 核心目录只能由用户手动修改）`);
    return;
  }
  if (VENDOR_WRITE_RE.test(value)) {
    addReason(state, 'approval', `修改机器人厂商/实验框架/工作空间文件需要人工确认：${value}`);
  }
}

function analyzeSegment(rawSegment, state, isFirst) {
  const { cleaned, targets } = stripRedirections(rawSegment);
  for (const target of targets) checkTargetPathWritable(target, state);
  if (!cleaned) return;

  const tokens = shellTokens(cleaned);
  if (!tokens.length) return;

  // 去掉前置环境变量赋值、shell 结构关键字与常见包装命令
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx += 1;
  while (idx < tokens.length && ['do', 'then', 'else', 'elif', 'if', 'while', 'for', 'case', 'time', '!', '{', '}', '(', 'command', 'builtin'].includes(tokens[idx])) idx += 1;
  if (idx >= tokens.length) return;

  let privileged = false;
  while (idx < tokens.length) {
    const word = baseName(tokens[idx]);
    if (word === 'sudo' || word === 'su') {
      privileged = true;
      idx += 1;
      while (idx < tokens.length && tokens[idx].startsWith('-')) {
        if (['-u', '-g', '-C', '-h', '-p'].includes(tokens[idx])) idx += 2; else idx += 1;
      }
      continue;
    }
    if (['timeout', 'nice', 'nohup', 'stdbuf', 'setsid', 'ionice', 'chrt', 'taskset'].includes(word)) {
      if (word === 'nohup' || word === 'setsid') addReason(state, 'approval', '后台/脱离会话运行命令需要人工确认');
      idx += 1;
      while (idx < tokens.length && (tokens[idx].startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(tokens[idx]))) idx += 1;
      continue;
    }
    if (word === 'env') {
      idx += 1;
      while (idx < tokens.length && (tokens[idx].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]))) idx += 1;
      continue;
    }
    if (word === 'command' || word === 'exec') { idx += 1; continue; }
    break;
  }
  if (idx >= tokens.length) return;
  if (privileged) addReason(state, 'approval', 'sudo/提权命令需要人工确认');
  const cmd = baseName(tokens[idx]);
  const args = tokens.slice(idx + 1);
  const lowerArgs = args.map((arg) => String(arg).toLowerCase());

  // 全局文本（仅对真正执行的命令做敏感 API 检查；grep/echo 等先放行跳过）
  const joinedArgs = args.join(' ');

  if (cmd === 'xargs') {
    // xargs grep/cat/... 属于只读批处理：按被调用命令判断，不把搜索模式当关键词
    let xi = 0;
    while (xi < args.length && args[xi].startsWith('-')) {
      if (['-I', '-i', '-n', '-P', '-L', '-d', '-E', '-s'].includes(args[xi])) xi += 2; else xi += 1;
    }
    const sub = baseName(args[xi] || '');
    if (READONLY_SCAN_BINS.has(sub) || READONLY_BINS.has(sub)) return;
    if (sub === 'sh' || sub === 'bash') return;
    addReason(state, 'approval', 'xargs 批量执行非只读命令需要人工确认');
    return;
  }

  // 读取型扫描器：不把搜索模式当命令关键词
  if (READONLY_SCAN_BINS.has(cmd) || (cmd === 'git' && (args[0] || '').toLowerCase() === 'grep')) {
    if (cmd === 'grep' || cmd === 'egrep' || cmd === 'fgrep' || cmd === 'zgrep') {
      const pathArgs = args.filter((arg) => !arg.startsWith('-') && (/^[~./]/.test(arg) || arg.includes('/')));
      if (pathArgs.some((arg) => SENSITIVE_READ_RE.test(arg))) {
        addReason(state, 'forbidden', '禁止读取 SSH 私钥/凭据/系统密码文件');
      }
    }
    return;
  }
  if (cmd === 'git' || cmd === 'cd' || cmd === 'export' || cmd === 'unset' || cmd === 'source' || cmd === '.') {
    return;
  }

  // 密钥读取保护（读取命令）
  if (READONLY_BINS.has(cmd)) {
    if (args.some((arg) => /^[~./]/.test(arg) && SENSITIVE_READ_RE.test(arg))) {
      addReason(state, 'forbidden', '禁止读取 SSH 私钥/凭据/系统密码文件');
    }
    if (cmd === 'sed' && args.some((arg) => arg === '-i' || /^-[a-zA-Z]*i/.test(arg) || arg === '--in-place')) {
      const sedTargets = args.filter((arg) => !arg.startsWith('-'));
      for (const target of sedTargets.slice(1)) checkTargetPathWritable(target, state);
    }
    if (['find'].includes(cmd)) {
      if (args.some((arg) => arg === '-delete' || arg === '-exec' || arg === '-execdir' || arg === '-ok')) {
        addReason(state, 'approval', 'find -delete / -exec 会修改或执行文件，需要人工确认');
      }
    }
    if (cmd === 'date' && args.some((arg) => arg === '-s' || /^--set/.test(arg))) {
      addReason(state, 'approval', '修改系统时间需要人工确认');
    }
    if (cmd === 'journalctl' && !args.some((arg) => /^(-n|--lines|-u|--unit|--since|-p|--priority)/.test(arg))) {
      // 由 run() 统一限时；不在这里改命令文本
    }
    return;
  }

  if (WRITE_BINS.has(cmd)) {
    if (cmd === 'dd' || cmd === 'mkfs' || cmd === 'fdisk' || cmd === 'parted') {
      addReason(state, 'forbidden', '磁盘/分区级别操作会影响机器人系统，禁止 Agent 执行');
    }
    const pathArgs = args.filter((arg) => !arg.startsWith('-'));
    for (const target of pathArgs) {
      if (['cp', 'mv', 'install', 'ln', 'rsync'].includes(cmd) && target === args[args.length - 1]) continue; // 目标在下面单独查
      if (cmd === 'tee' || cmd === 'touch' || cmd === 'mkdir' || cmd === 'rm' || cmd === 'rmdir' || cmd === 'truncate' || cmd === 'patch') {
        checkTargetPathWritable(target, state);
      }
    }
    if (['cp', 'mv', 'install', 'ln', 'rsync'].includes(cmd)) {
      const dest = args.filter((arg) => !arg.startsWith('-')).slice(-1)[0];
      if (dest) checkTargetPathWritable(dest, state);
    }
    return;
  }

  if (cmd === 'rosparam') {
    const sub = (lowerArgs[0] || '');
    if (['get', 'list', 'search', 'dump'].includes(sub)) return;
    addReason(state, 'approval', `rosparam ${sub || ''} 会修改 ROS 参数，需要人工确认`);
    return;
  }
  if (cmd === 'rostopic') {
    const sub = (lowerArgs[0] || '');
    if (sub === 'pub') {
      const topic = args[1] || '';
      if (MOTION_TOPIC_RE.test(joinedArgs)) {
        addReason(state, 'approval', `向运动/控制话题发布消息（${topic || '未知话题'}）需要人工逐次批准，并说明立即停止方式`);
      } else {
        addReason(state, 'approval', 'rostopic pub 会向机器人写入消息/可能触发节点动作，需要人工确认');
      }
      return;
    }
    if (['list', 'type', 'info', 'hz', 'echo', 'bw', 'delay', 'find', 'args'].includes(sub)) return;
    addReason(state, 'approval', `rostopic ${sub || ''} 需要人工确认`);
    return;
  }
  if (cmd === 'rosnode') {
    const sub = (lowerArgs[0] || '');
    if (sub === 'kill') {
      addReason(state, 'forbidden', 'ATTENTION 规则 3：rosnode kill / 终止 ROS 节点只能由用户手动处理');
      return;
    }
    return;
  }
  if (cmd === 'rosservice') {
    const sub = (lowerArgs[0] || '');
    if (sub !== 'call') return; // list/type/info/find/args 只读
    const service = args[1] || '';
    const serviceArgs = args.slice(2).join(' ');
    if (FORBIDDEN_API_RE.test(`${service} ${serviceArgs}`)) {
      addReason(state, 'forbidden', `ATTENTION 规则 3：${service} 涉及舵机力矩/目标位置/寄存器/零位写入，只能由用户手动执行`);
      return;
    }
    if (/statejump/i.test(service) || /statejump/i.test(serviceArgs)) {
      addReason(state, 'approval', 'StateJump 状态机切换需要人工逐次批准（确认机器人已支撑、preReady、masterID=0，并保证 reset 释放）');
      return;
    }
    if (/\/DirectMethod\/(GetServoPositionAll|GetServoLockStateAll)/i.test(service)) {
      addReason(state, 'approval', 'DirectMethod 读取会切换 BodyHub 状态机（属于控制读性质），需要人工确认');
      return;
    }
    if (/directmethod/i.test(service) && !/Get/i.test(service)) {
      addReason(state, 'approval', 'DirectMethod 写入类服务需要人工确认');
      return;
    }
    if (!isReadonlyService(service)) {
      addReason(state, 'approval', `rosservice call ${service || '(未知服务)'} 不是已知只读服务，可能改变机器人状态，需要人工确认`);
    }
    return;
  }
  if (cmd === 'roslaunch' || cmd === 'rosrun') {
    addReason(state, 'approval', `${cmd} 会启动 ROS 节点/可能控制机器人，需要人工确认`);
    return;
  }
  if (cmd === 'systemctl' || cmd === 'service') {
    const action = cmd === 'service' ? (args[1] || '').toLowerCase() : (lowerArgs[0] || '');
    const unit = cmd === 'service' ? (args[0] || '') : (args[1] || args[0] || '');
    if (['status', 'is-active', 'is-enabled', 'is-failed', 'show', 'cat', 'list-units', 'list-unit-files', 'list-timers'].includes(action)) return;
    if (cmd === 'service' && action === 'status') return;
    if (ROBOT_SERVICE_RE.test(unit) && ['restart', 'stop', 'start', 'reload', 'kill'].includes(action)) {
      addReason(state, 'forbidden', `ATTENTION 规则 3：禁止自行重启/停止机器人相关服务（${unit}），只能建议用户手动处理`);
      return;
    }
    addReason(state, 'approval', `修改系统服务状态（${cmd} ${action} ${unit}）需要人工确认`);
    return;
  }
  if (cmd === 'reboot' || cmd === 'shutdown' || cmd === 'poweroff' || cmd === 'halt' || cmd === 'init' || cmd === 'telinit') {
    addReason(state, 'forbidden', 'ATTENTION 规则 3：禁止自行重启或关闭机器人');
    return;
  }
  if (cmd === 'kill' || cmd === 'pkill' || cmd === 'killall' || cmd === 'xkill') {
    addReason(state, 'forbidden', 'ATTENTION 规则 3：禁止自行终止 ROS 进程/机器人进程（kill/pkill/killall），只能建议用户手动处理');
    return;
  }
  if (cmd === 'chmod' || cmd === 'chown' || cmd === 'chgrp' || cmd === 'setfacl') {
    const paths = args.filter((arg) => !arg.startsWith('-') && arg.includes('/'));
    for (const target of paths) checkTargetPathWritable(target, state);
    return;
  }
  if (PACKAGE_MANAGER_RE.test(cmd)) {
    const sub = (lowerArgs[0] || '');
    if (['list', 'show', 'search', 'info', 'freeze', 'check', '--version', '-v', 'version'].includes(sub) || sub === 'a' && false) return;
    if (sub === '' || ['install', 'remove', 'uninstall', 'upgrade', 'update', 'dist-upgrade', 'purge', 'autoremove', 'download'].includes(sub)) {
      addReason(state, 'approval', `安装/卸载/升级软件包（${cmd} ${sub}）会改变机器人运行环境，需要人工确认`);
    }
    return;
  }
  if (cmd === 'v4l2-ctl') {
    if (args.some((arg) => /^(-c|--set)/i.test(arg))) {
      addReason(state, 'approval', '修改摄像头参数（v4l2-ctl --set/-c）需要人工确认');
    }
    return;
  }
  if (SHELL_BINS.has(cmd)) {
    // 内联脚本：bash/sh 递归分级；python 等检查脚本内容里的运动/禁止 API
    const inlineIdx = args.findIndex((arg) => ['-c', '-e', '--eval', '-p', '-E'].includes(arg));
    const scriptText = inlineIdx >= 0 ? args.slice(inlineIdx + 1).join(' ') : '';
    if (scriptText) {
      if (['bash', 'sh', 'zsh', 'dash'].includes(cmd)) {
        try {
          const inner = classifyCommand(scriptText);
          if (inner.tier === 'forbidden') addReason(state, 'forbidden', '内联 shell 脚本包含 ATTENTION 规则 3 禁止的操作，只能由用户手动执行');
          else if (inner.tier === 'approval') addReason(state, 'approval', '内联 shell 脚本包含需要人工批准的高危操作');
        } catch (_) { /* ignore */ }
        return;
      }
      if (FORBIDDEN_API_RE.test(scriptText)) {
        addReason(state, 'forbidden', '内联脚本包含 ATTENTION 规则 3 禁止的舵机/零位写入操作，只能由用户手动执行');
      } else if (MOTION_API_RE.test(scriptText) || (/\bpub\b/.test(scriptText) && /rostopic/i.test(scriptText))) {
        addReason(state, 'approval', '内联脚本包含运动/状态切换相关调用，需要人工确认并说明停止方式');
      }
      return;
    }
    // 运行脚本文件：机器人厂商代码/系统路径下的脚本需要审批
    const scriptPath = args.find((arg) => !arg.startsWith('-'));
    if (scriptPath) {
      if (/^\/opt\/ros|\/etc\/|\/usr\//i.test(scriptPath)) {
        addReason(state, 'approval', `运行系统/ROS 目录下脚本（${scriptPath}）需要人工确认`);
      } else if (/\/robot_ros_application\/|\/bodyhub(_new)?\//i.test(scriptPath)) {
        addReason(state, 'approval', `运行机器人厂商控制包内脚本（${scriptPath}）可能驱动关节，需要人工确认`);
      }
    }
    return;
  }

  // 未识别的命令：默认允许（模型拥有完整运行权限）；但如果参数明文包含运动/舵机 API 关键字（例如直接执行的工具），提升为审批
  if (FORBIDDEN_API_RE.test(joinedArgs)) {
    addReason(state, 'forbidden', '命令参数包含舵机力矩/目标位置/零位写入关键字，只能由用户手动执行');
    return;
  }
  if (MOTION_API_RE.test(joinedArgs) && !READONLY_BINS.has(cmd)) {
    addReason(state, 'approval', '命令参数包含运动/状态切换相关调用，需要人工确认');
    return;
  }
}

/**
 * 对命令做风险分级：normal（直接执行）/ approval（需人工批准）/ forbidden（ATTENTION 禁止，只能人工处理）。
 */
function classifyCommand(command) {
  const text = String(command == null ? '' : command).trim();
  if (!text) throw makeErr('缺少 command', 'INVALID_COMMAND', 400);
  if (text.length > MAX_COMMAND_CHARS) throw makeErr(`命令过长（最多 ${MAX_COMMAND_CHARS} 字符）`, 'INVALID_COMMAND', 400);
  const state = { tier: 'normal', reasons: [] };
  const parsed = splitShellSegments(text);
  if (parsed.substitution) {
    addReason(state, 'approval', '命令包含 $(...) 或反引号命令替换/嵌套执行，需要人工确认其实际执行内容');
  }
  if (parsed.operators.includes('&')) {
    addReason(state, 'approval', '命令包含后台执行（&），可能留下常驻进程/持续动作，需要人工确认');
  }
  let first = true;
  for (const segment of parsed.segments) {
    analyzeSegment(segment, state, first);
    first = false;
  }
  return { tier: state.tier, reasons: unique(state.reasons), command: text };
}

function makeErr(message, code = 'ROBOT_EXEC_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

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
    'export ROS_MASTER_URI="${ROS_MASTER_URI:-http://localhost:11311}"',
    'for distro in kinetic noetic melodic; do',
    '  if [ -f "/opt/ros/$distro/setup.bash" ]; then . "/opt/ros/$distro/setup.bash" 2>/dev/null; break; fi',
    'done',
    'if [ -f "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" ]; then . "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" 2>/dev/null; fi',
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
