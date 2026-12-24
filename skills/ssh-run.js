'use strict';
/**
 * ssh-run —— 通过 SSH 在机器人上执行命令（默认密钥认证，无明文口令）。
 *
 * 约定：
 *   ctx.remote = { host, user='lemon', port=22, proxy? }
 *   ctx.log(msg, data?) 可选
 *
 * 用法：
 *   await sshRun.run(ctx, { command: 'hostname' });
 *   await sshRun.run(ctx, { command: 'bash -s', input: script }); // 长脚本走 stdin
 *
 * 为什么长脚本走 stdin：避免 shell 引号转义和命令行长度限制；probe/repair 都这样做。
 */

const { spawn } = require('child_process');
const safety = require('./safety.js');

const id = 'ssh-run';
const title = '机器人 SSH 执行（密钥认证）';
const description = '返回 {code, stdout, stderr}；只读命令默认直接执行，写操作由上层确认';
const inputs = {
  command: 'string，远程执行的命令；长脚本建议用 bash -s',
  input: 'string|null，可选，写入远程 stdin 的内容',
  timeoutMs: 'number，默认 60000'
};

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function sshArgs(remote, command) {
  if (!remote || !remote.host) {
    throw new Error('ctx.remote.host 未配置：请让用户提供当前机器人 IP（不得从知识库/历史记录读取）');
  }
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=8',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'LogLevel=ERROR'
  ];
  if (remote.port) args.push('-p', String(remote.port));
  if (remote.proxy) {
    args.push('-o', `ProxyCommand=nc -X 5 -x ${remote.proxy} %h %p`);
  }
  args.push(`${remote.user || 'lemon'}@${remote.host}`, command);
  return args;
}

function normalizeInput(input) {
  // Windows 工作区可能把模板 checkout 成 CRLF；远端 Linux bash 会把 \r
  // 当成命令的一部分并报 `$'\r': command not found`。所有 stdin 脚本统一成 LF。
  return input == null ? '' : String(input).replace(/\r\n?/g, '\n');
}

function sshBinary() {
  // 桌面版可用 ROBAN_SSH_BIN 指定 Git for Windows 等兼容的 OpenSSH；
  // 默认仍使用系统 PATH 里的 ssh。
  return process.env.ROBAN_SSH_BIN || 'ssh';
}

function failureHint(stderr) {
  const text = String(stderr || '').toLowerCase();
  if (/timed out|timeout|operation timed out|connection timed out/.test(text)) {
    return '连接超时：检查机器人是否开机、IP 是否为当前地址、电脑与机器人是否在同一网络';
  }
  if (/connection refused/.test(text)) {
    return '连接被拒绝：检查机器人 sshd 是否运行、SSH 端口是否正确';
  }
  if (/permission denied|no supported authentication|publickey/.test(text)) {
    return '认证失败：检查 SSH 用户、私钥和机器人 authorized_keys';
  }
  if (/host key verification failed|remote host identification has changed/.test(text)) {
    return '主机密钥校验失败：机器人可能重装或该 IP 已被其它设备占用，请人工核对 known_hosts';
  }
  if (/could not resolve hostname|name or service not known/.test(text)) {
    return '无法解析主机名：请填写当前机器人 IP';
  }
  if (/no matching host key|no matching key exchange|kex_exchange_identification|algorithm negotiation/.test(text)) {
    return 'SSH 算法/握手不兼容：确认端口是 SSH，必要时改用兼容的 OpenSSH 客户端';
  }
  return '';
}

async function run(ctx, { command, input = null, timeoutMs = 60000 } = {}) {
  if (!command) throw new Error('ssh-run 需要 command');
  if (!ctx || !ctx.remote) throw new Error('ctx.remote 未配置');

  // 每次真正发起远程命令前都重新读取 ATTENTION；缺失/为空会直接抛错。
  const rules = safety.loadRules(ctx);
  if (typeof ctx.log === 'function') ctx.log(
    `[safety] ATTENTION ${rules.path} sha256=${rules.sha256.slice(0, 12)} ` +
    `at=${rules.loadedAt}`
  );
  const bin = sshBinary();
  if (typeof ctx.log === 'function') ctx.log(`[ssh] ${String(command).slice(0, 120)}`);
  const stdin = normalizeInput(input);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, sshArgs(ctx.remote, command), {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`ssh-run 超时（${timeoutMs}ms）：${String(command).slice(0, 80)}`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 SSH 客户端（${bin}）：${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

async function must(ctx, command, opts = {}) {
  const res = await run(ctx, { command, ...opts });
  if (res.code !== 0) {
    throw new Error(
      `远程命令失败(code=${res.code}): ${command}\n${res.stderr.slice(-2000)}`
    );
  }
  return res.stdout;
}

module.exports = {
  id, title, description, inputs, run, must,
  shQuote, normalizeInput, sshBinary, failureHint
};
