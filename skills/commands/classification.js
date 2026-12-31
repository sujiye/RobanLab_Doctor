'use strict';

const { stripRedirections, shellTokens, baseName, splitShellSegments } = require('./tokenizer.js');

const MAX_COMMAND_CHARS = 8000;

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
      } else if (/(?:^|\/)(?:robot_ros_application(?:_newest)?|bodyhub(?:_new)?)\//i.test(scriptPath)) {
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

module.exports = { classifyCommand, makeErr, READONLY_SERVICES };
