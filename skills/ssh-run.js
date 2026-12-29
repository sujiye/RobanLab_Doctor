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

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const safety = require('./safety.js');

const ASKPASS_SCRIPT = path.join(
  __dirname,
  '..',
  'tools',
  process.platform === 'win32' ? 'ssh-askpass.cmd' : 'ssh-askpass.sh'
);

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
  const hasPassword = Boolean(remote.password);
  const args = [];
  if (hasPassword) {
    // 内存级临时密码认证（仅在明确提供 remote.password 时启用，绝不落盘）
    args.push(
      '-o', 'BatchMode=no',
      '-o', 'PreferredAuthentications=publickey,password',
      '-o', 'KbdInteractiveAuthentication=no',
      '-o', 'NumberOfPasswordPrompts=1'
    );
    if (remote.forcePassword === true) {
      args.push('-o', 'PubkeyAuthentication=no');
    }
  } else {
    args.push('-o', 'BatchMode=yes');
  }
  args.push(
    '-o', 'ConnectTimeout=8',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'LogLevel=ERROR'
  );
  if (remote.port) args.push('-p', String(remote.port));
  if (remote.proxy) {
    args.push('-o', `ProxyCommand=nc -X 5 -x ${remote.proxy} %h %p`);
  }
  args.push(`${remote.user || 'lemon'}@${remote.host}`, command);
  return args;
}

function resolveAskpassScript() {
  // Windows OpenSSH 的 posix_spawnp/CreateProcessW 对含中文的 SSH_ASKPASS 路径会报 error:2，
  // 因此在 Windows 或路径含非 ASCII 字符时，把不含密码的轻量启动脚本落到系统临时目录。
  if (process.platform === 'win32' || /[^\x20-\x7e]/.test(ASKPASS_SCRIPT)) {
    const ext = process.platform === 'win32' ? '.cmd' : '.sh';
    const tmpPath = path.join(os.tmpdir(), `roban-ssh-askpass${ext}`);
    const content = process.platform === 'win32'
      ? '@echo off\r\nsetlocal\r\nset "NODE_BIN=%_ROBAN_NODE_BIN%"\r\nif "%NODE_BIN%"=="" set "NODE_BIN=node"\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%NODE_BIN%" -e "process.stdout.write((process.env._ROBAN_ASKPASS_SECRET || \'\') + \'\\n\')"\r\n'
      : '#!/usr/bin/env sh\nprintf \'%s\\n\' "${_ROBAN_ASKPASS_SECRET:-}"\n';
    try {
      if (!fs.existsSync(tmpPath) || fs.readFileSync(tmpPath, 'utf8') !== content) {
        fs.writeFileSync(tmpPath, content, { encoding: 'ascii', mode: 0o700 });
      }
      if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o700);
      return tmpPath;
    } catch (_) {
      /* fallback to repo path */
    }
  }
  if (process.platform !== 'win32') {
    try { fs.chmodSync(ASKPASS_SCRIPT, 0o700); } catch (_) { /* ignore */ }
  }
  return ASKPASS_SCRIPT;
}

function buildSshEnv(remote) {
  const env = { ...process.env };
  delete env._ROBAN_ASKPASS_SECRET;
  if (remote && remote.password) {
    env.SSH_ASKPASS = resolveAskpassScript();
    env.SSH_ASKPASS_REQUIRE = 'force';
    env.DISPLAY = env.DISPLAY || 'roban:0';
    env._ROBAN_ASKPASS_SECRET = String(remote.password);
    env._ROBAN_NODE_BIN = process.execPath;
  }
  return env;
}

function ensureLocalPublicKey() {
  const sshDir = path.join(os.homedir(), '.ssh');
  const candidates = [
    path.join(sshDir, 'id_ed25519.pub'),
    path.join(sshDir, 'id_rsa.pub')
  ];
  for (const pubPath of candidates) {
    if (fs.existsSync(pubPath)) {
      const text = fs.readFileSync(pubPath, 'utf8').trim();
      if (text) return { pubPath, publicKey: text, generated: false };
    }
  }
  fs.mkdirSync(sshDir, { recursive: true });
  const keyPath = path.join(sshDir, 'id_ed25519');
  const gen = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', 'robanlab-doctor'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000
  });
  if (gen.error || gen.status !== 0) {
    throw new Error(`自动生成本机 SSH 密钥失败：${(gen.stderr || (gen.error && gen.error.message) || '').trim()}`);
  }
  const pubPath = `${keyPath}.pub`;
  const text = fs.readFileSync(pubPath, 'utf8').trim();
  return { pubPath, publicKey: text, generated: true };
}

function clearKnownHost(host, port = 22) {
  const target = Number(port) && Number(port) !== 22 ? `[${host}]:${port}` : String(host);
  spawnSync('ssh-keygen', ['-R', target], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
}

async function bootstrapKey(ctx, { password, resetHostKey = false } = {}) {
  if (!ctx || !ctx.remote || !ctx.remote.host) {
    throw new Error('缺少目标机器人地址 ctx.remote.host');
  }
  if (resetHostKey) clearKnownHost(ctx.remote.host, ctx.remote.port || 22);
  const keyInfo = ensureLocalPublicKey();

  // 先尝试免密验证，已免密则无需再用密码安装。
  const preCheck = await run(
    { ...ctx, remote: { ...ctx.remote, password: null } },
    { command: 'hostname', timeoutMs: 12000 }
  );
  if (preCheck.code === 0) {
    return {
      ok: true,
      alreadyInstalled: true,
      hostname: preCheck.stdout.trim(),
      pubPath: keyInfo.pubPath,
      generated: keyInfo.generated
    };
  }
  if (!password) {
    throw new Error('目标机器人尚未配置免密公钥，需要提供一次性 SSH 密码以安装公钥');
  }
  const pubB64 = Buffer.from(keyInfo.publicKey + '\n', 'utf8').toString('base64');
  const installScript = [
    'set -e',
    'mkdir -p "$HOME/.ssh"',
    'chmod 700 "$HOME/.ssh"',
    'touch "$HOME/.ssh/authorized_keys"',
    'chmod 600 "$HOME/.ssh/authorized_keys"',
    `PUB_LINE="$(printf '%s' ${shQuote(pubB64)} | base64 -d)"`,
    'if ! grep -qxF "$PUB_LINE" "$HOME/.ssh/authorized_keys"; then',
    '  printf \'%s\\n\' "$PUB_LINE" >> "$HOME/.ssh/authorized_keys"',
    'fi',
    'hostname'
  ].join('\n');

  const installRes = await run(
    { ...ctx, remote: { ...ctx.remote, password } },
    { command: 'bash -s', input: installScript, timeoutMs: 20000 }
  );
  if (installRes.code !== 0) {
    const hint = failureHint(installRes.stderr);
    throw new Error(`安装 SSH 公钥失败${hint ? `（${hint}）` : ''}：${installRes.stderr.trim().slice(-300)}`);
  }

  // 立即用纯免密模式复核，确保后续不再依赖密码。
  const verifyRes = await run(
    { ...ctx, remote: { ...ctx.remote, password: null } },
    { command: 'hostname', timeoutMs: 12000 }
  );
  if (verifyRes.code !== 0) {
    throw new Error(`公钥已写入但免密复核失败：${verifyRes.stderr.trim().slice(-300)}`);
  }
  return {
    ok: true,
    alreadyInstalled: false,
    hostname: verifyRes.stdout.trim(),
    pubPath: keyInfo.pubPath,
    generated: keyInfo.generated
  };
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

async function run(ctx, { command, input = null, timeoutMs = 60000, signal = null } = {}) {
  if (!command) throw new Error('ssh-run 需要 command');
  if (!ctx || !ctx.remote) throw new Error('ctx.remote 未配置');
  const abortSignal = signal || ctx.signal || null;
  if (abortSignal && abortSignal.aborted) {
    throw Object.assign(new Error('ssh-run 已取消'), { code: 'ABORTED' });
  }

  // 每次真正发起远程命令前都重新读取 ATTENTION；缺失/为空会直接抛错。
  const rules = safety.loadRules(ctx);
  if (typeof ctx.log === 'function') ctx.log(
    `[safety] ATTENTION ${rules.path} sha256=${rules.sha256.slice(0, 12)} ` +
    `at=${rules.loadedAt}`
  );
  const bin = sshBinary();
  if (typeof ctx.log === 'function') ctx.log(`[ssh] ${String(command).slice(0, 120)}`);
  const stdin = normalizeInput(input);
  const env = buildSshEnv(ctx.remote);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, sshArgs(ctx.remote, command), {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let settled = false;
    let stdinError = null;
    let killEscalation = null;
    const onAbort = () => {
      try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
      killEscalation = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      }, 1500);
      killEscalation.unref?.();
    };
    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(reject, new Error(`ssh-run 超时（${timeoutMs}ms）：${String(command).slice(0, 80)}`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', (err) => {
      // SSH 提前断开或子进程退出会关闭管道，写入长脚本时触发 EOF/EPIPE；
      // 交由 close 事件返回实际退出码与 stderr，避免未捕获错误终止进程。
      if (err && (err.code === 'EPIPE' || err.code === 'EOF' || err.code === 'ERR_STREAM_DESTROYED')) {
        return;
      }
      stdinError = err;
    });
    child.on('error', (err) => {
      finish(reject, new Error(`无法启动 SSH 客户端（${bin}）：${err.message}`));
    });
    child.on('close', (code) => {
      if (abortSignal && abortSignal.aborted) {
        finish(reject, Object.assign(new Error('ssh-run 已取消'), { code: 'ABORTED', stdout, stderr }));
        return;
      }
      if (stdinError && code === 0) {
        finish(reject, new Error(`写入 SSH 标准输入失败：${stdinError.message}`));
        return;
      }
      finish(resolve, { code, stdout, stderr });
    });
    if (stdin.length > 0) {
      child.stdin.end(stdin);
    } else {
      child.stdin.end();
    }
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
  shQuote, normalizeInput, sshBinary, failureHint,
  sshArgs, ensureLocalPublicKey, clearKnownHost, bootstrapKey
};
