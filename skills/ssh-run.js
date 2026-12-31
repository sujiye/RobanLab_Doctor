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

function knownHostsPath() {
  return process.env.ROBAN_KNOWN_HOSTS
    ? path.resolve(process.env.ROBAN_KNOWN_HOSTS)
    : path.join(os.homedir(), '.ssh', 'known_hosts');
}

function knownHostTarget(host, port = 22) {
  return Number(port) && Number(port) !== 22 ? `[${host}]:${port}` : String(host);
}

function resolveSiblingSshTool(envKey, fallbackName) {
  if (process.env[envKey]) return process.env[envKey];
  const sshBin = process.env.ROBAN_SSH_BIN;
  if (sshBin && /[\\/]/.test(sshBin)) {
    const dir = path.dirname(sshBin);
    const names = process.platform === 'win32'
      ? [`${fallbackName}.exe`, fallbackName]
      : [fallbackName];
    for (const name of names) {
      const cand = path.join(dir, name);
      try {
        if (fs.existsSync(cand)) return cand;
      } catch (_) { /* ignore */ }
    }
  }
  return fallbackName;
}

function sshKeygenBinary() {
  return resolveSiblingSshTool('ROBAN_SSH_KEYGEN_BIN', 'ssh-keygen');
}

function sshKeyscanBinary() {
  return resolveSiblingSshTool('ROBAN_SSH_KEYSCAN_BIN', 'ssh-keyscan');
}

function validateProxySpec(proxy) {
  const text = String(proxy == null ? '' : proxy).trim();
  const m = /^([A-Za-z0-9][A-Za-z0-9.-]{0,252}):(\d{1,5})$/.exec(text);
  const port = m ? Number(m[2]) : NaN;
  if (!m || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`非法的 SSH 代理地址（应为 host:port，端口 1–65535）：${text}`);
  }
  return `${m[1]}:${port}`;
}

function resolveProxyCommand(proxy, { platform = process.platform, sshBin = process.env.ROBAN_SSH_BIN, existsSync = fs.existsSync } = {}) {
  const safeProxy = validateProxySpec(proxy);
  if (platform === 'win32') {
    const candidates = [];
    if (sshBin && /[\\/]/.test(sshBin)) {
      const binDir = path.dirname(sshBin);
      candidates.push(
        path.join(binDir, 'connect.exe'),
        path.resolve(binDir, '..', '..', 'mingw64', 'bin', 'connect.exe'),
        path.resolve(binDir, '..', 'mingw64', 'bin', 'connect.exe')
      );
    }
    for (const base of [
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git'),
      process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Git'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git')
    ].filter(Boolean)) {
      candidates.push(path.join(base, 'mingw64', 'bin', 'connect.exe'));
    }
    const found = candidates.find((cand) => {
      try { return existsSync(cand); } catch (_) { return false; }
    });
    if (found) {
      // 统一使用正斜杠且含空格路径用双引号，同时兼容 Win32-OpenSSH (cmd/CreateProcessW) 与 Git MSYS2 ssh.exe (/bin/sh)
      const posixPath = String(found).replace(/\\/g, '/');
      if (/[\x00-\x1f\x7f"$`]/.test(posixPath)) {
        throw new Error(`非法的 ProxyCommand 可执行文件路径：${posixPath}`);
      }
      const safeCmd = /^[A-Za-z0-9._:/-]+$/.test(posixPath) ? posixPath : `"${posixPath}"`;
      return `${safeCmd} -S ${safeProxy} %h %p`;
    }
  }
  return `nc -X 5 -x ${safeProxy} %h %p`;
}

function resolveToolCommand(bin, args) {
  if (typeof bin === 'string' && /\.m?cjs$|\.js$/i.test(bin)) {
    return { cmd: process.execPath, args: [bin, ...args] };
  }
  return { cmd: bin, args };
}

function spawnToolSync(bin, args, opts) {
  const resolved = resolveToolCommand(bin, args);
  return spawnSync(resolved.cmd, resolved.args, opts);
}

function spawnTool(bin, args, opts) {
  const resolved = resolveToolCommand(bin, args);
  return spawn(resolved.cmd, resolved.args, opts);
}

function isHostKeyChangedError(stderr) {
  const text = String(stderr || '').toLowerCase();
  return /host key verification failed|remote host identification has changed/.test(text);
}

function parseFingerprintLines(text) {
  const out = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    let bits = null;
    let fingerprint = null;
    let keyType = null;
    // 格式 1（经典 ssh-keygen -l -f - / 旧版 -l -F）：256 SHA256:xxx host (ED25519)
    let m = /^(\d+)\s+((?:SHA256|MD5):[^\s]+)\s+.*?\(([^)]+)\)\s*$/.exec(line);
    if (m) {
      bits = Number(m[1]);
      fingerprint = m[2];
      keyType = m[3];
    } else {
      // 格式 2（Windows OpenSSH 9.5+ ssh-keygen -l -F）：host ED25519 SHA256:xxx [comment]
      m = /^\S+\s+([A-Za-z0-9@._-]+)\s+((?:SHA256|MD5):[^\s]+)(?:\s+.*)?$/.exec(line);
      if (m) {
        keyType = m[1];
        fingerprint = m[2];
      } else {
        // 兜底：任意包含 SHA256:/MD5: 的行
        m = /((?:SHA256|MD5):[^\s]+)/.exec(line);
        if (m) {
          fingerprint = m[1];
          const km = /\b(ED25519|RSA|ECDSA|DSA|SK-SSH-ED25519|SK-ECDSA)\b/i.exec(line);
          keyType = km ? km[1].toUpperCase() : 'UNKNOWN';
        }
      }
    }
    if (!fingerprint) continue;
    const key = `${fingerprint}|${keyType || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ bits, fingerprint, keyType });
  }
  return out;
}

function getKnownHostFingerprints(host, port = 22) {
  const file = knownHostsPath();
  if (!host || !fs.existsSync(file)) return [];
  const target = knownHostTarget(host, port);
  const res = spawnToolSync(sshKeygenBinary(), ['-l', '-F', target, '-f', file], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000
  });
  if (res.error || res.status !== 0) return [];
  return parseFingerprintLines(res.stdout);
}

function scanRemoteHostFingerprints(host, port = 22, { timeoutMs = 6000 } = {}) {
  if (!host) return [];
  const scanArgs = ['-T', String(Math.max(2, Math.min(10, Math.round(timeoutMs / 1000))))];
  if (Number(port) && Number(port) !== 22) scanArgs.push('-p', String(port));
  scanArgs.push(String(host));
  const scan = spawnToolSync(sshKeyscanBinary(), scanArgs, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs + 2000
  });
  if (scan.error || scan.status !== 0 || !String(scan.stdout || '').trim()) return [];
  const keyLines = String(scan.stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (!keyLines.length) return [];
  const out = [];
  const seen = new Set();
  for (const line of keyLines) {
    const fp = spawnToolSync(sshKeygenBinary(), ['-l', '-f', '-'], {
      input: line + '\n',
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    });
    if (fp.error || fp.status !== 0) continue;
    for (const parsed of parseFingerprintLines(fp.stdout)) {
      const k = `${parsed.fingerprint}|${parsed.keyType}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ ...parsed, publicKeyLine: line });
    }
  }
  return out;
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
    if (remote.keyOnly === true) {
      args.push('-o', 'PreferredAuthentications=publickey');
    }
  }
  args.push(
    '-o', 'ConnectTimeout=8',
    '-o', `StrictHostKeyChecking=${remote.strictHostKey === true ? 'yes' : 'accept-new'}`,
    '-o', 'LogLevel=ERROR'
  );
  if (remote.knownHostsFile) {
    args.push(
      '-o', `UserKnownHostsFile=${path.resolve(remote.knownHostsFile)}`,
      '-o', 'GlobalKnownHostsFile=none'
    );
  } else if (process.env.ROBAN_KNOWN_HOSTS) {
    args.push('-o', `UserKnownHostsFile=${knownHostsPath()}`);
  }
  if (remote.port) args.push('-p', String(remote.port));
  if (remote.proxy) {
    args.push('-o', `ProxyCommand=${resolveProxyCommand(remote.proxy)}`);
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
  const sshDir = process.env.ROBAN_SSH_DIR
    ? path.resolve(process.env.ROBAN_SSH_DIR)
    : path.join(os.homedir(), '.ssh');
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
  const gen = spawnToolSync(sshKeygenBinary(), ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', 'robanlab-doctor'], {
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
  const target = knownHostTarget(host, port);
  const file = knownHostsPath();
  if (!fs.existsSync(file)) {
    return { ok: true, removed: false, target, file };
  }
  const res = spawnToolSync(sshKeygenBinary(), ['-R', target, '-f', file], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000
  });
  if (res.error || res.status !== 0) {
    const detail = (res.stderr || (res.error && res.error.message) || `exit=${res.status}`).trim();
    throw Object.assign(new Error(`更新 known_hosts 失败（${target}）：${detail}`), {
      statusCode: 500,
      code: 'HOST_KEY_CLEAR_FAILED'
    });
  }
  return { ok: true, removed: true, target, file };
}

function formatKnownHostEntry(publicKeyLine, host, port = 22) {
  const parts = String(publicKeyLine || '').trim().split(/\s+/);
  if (parts.length < 3) return String(publicKeyLine || '').trim();
  const target = knownHostTarget(host, port);
  return `${target} ${parts.slice(1).join(' ')}`;
}

function pinKnownHostLine(host, port, publicKeyLine) {
  if (!publicKeyLine) return null;
  const file = knownHostsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entry = formatKnownHostEntry(publicKeyLine, host, port);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!existing.split(/\r?\n/).some((l) => l.trim() === entry)) {
    fs.appendFileSync(file, entry + '\n', { encoding: 'utf8', mode: 0o600 });
  }
  return file;
}

function createPinnedKnownHostsFile(host, port, publicKeyLine) {
  if (!publicKeyLine) return null;
  const entry = formatKnownHostEntry(publicKeyLine, host, port);
  const tmpFile = path.join(os.tmpdir(), `roban-pinned-kh-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  fs.writeFileSync(tmpFile, entry + '\n', { encoding: 'utf8', mode: 0o600 });
  return {
    file: tmpFile,
    cleanup() {
      try { fs.unlinkSync(tmpFile); } catch (_) { /* ignore */ }
    }
  };
}

function findKnownHostLineByFingerprint(host, port, expectedFingerprint) {
  const file = knownHostsPath();
  if (!host || !expectedFingerprint || !fs.existsSync(file)) return null;
  const target = knownHostTarget(host, port);
  const candidates = [];
  // 先用 ssh-keygen -F 提取匹配目标的原始公钥行（支持明文主机名与 |1| 哈希 known_hosts 记录）
  const found = spawnToolSync(sshKeygenBinary(), ['-F', target, '-f', file], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000
  });
  if (!found.error && found.status === 0 && found.stdout) {
    for (const rawLine of String(found.stdout).split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.split(/\s+/).length >= 3) candidates.push(line);
    }
  }
  // 回退扫描明文行（兼容简单测试垫片）
  if (!candidates.length) {
    const raw = fs.readFileSync(file, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const firstToken = line.split(/\s+/)[0] || '';
      const hosts = firstToken.split(',');
      if (!hosts.includes(target) && !hosts.includes(String(host))) continue;
      if (line.split(/\s+/).length >= 3) candidates.push(line);
    }
  }
  for (const line of candidates) {
    const fp = spawnToolSync(sshKeygenBinary(), ['-l', '-f', '-'], {
      input: line + '\n',
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    });
    if (fp.error || fp.status !== 0) continue;
    if (parseFingerprintLines(fp.stdout).some((item) => item.fingerprint === expectedFingerprint)) {
      return line;
    }
  }
  return null;
}

function verifyAndClearKnownHost(host, port = 22, { expectedFingerprint = null, requireFingerprint = true, proxy = null } = {}) {
  const expected = expectedFingerprint ? String(expectedFingerprint).trim() : '';
  if (requireFingerprint && !expected) {
    throw Object.assign(
      new Error('刷新主机密钥必须提供经人工核对后的新指纹（expectedFingerprint）'),
      {
        statusCode: 400,
        code: 'EXPECTED_FINGERPRINT_REQUIRED',
        extra: { host, port: Number(port) || 22 }
      }
    );
  }
  let matchedEntry = null;
  if (expected) {
    if (proxy) {
      throw Object.assign(
        new Error('SOCKS5 代理模式下无法直连扫描新主机指纹，请在可直连网络或手动更新 known_hosts 后再连接'),
        {
          statusCode: 409,
          code: 'SSH_HOST_KEY_UNVERIFIED',
          extra: { host, port: Number(port) || 22, expectedFingerprint: expected, newFingerprints: [] }
        }
      );
    }
    const scanned = scanRemoteHostFingerprints(host, port);
    matchedEntry = scanned.find((item) => item.fingerprint === expected) || null;
    if (!matchedEntry) {
      throw Object.assign(
        new Error(`远端主机当前指纹与确认值不一致（目标 ${knownHostTarget(host, port)}），已保留原有主机密钥记录`),
        {
          statusCode: 409,
          code: 'SSH_HOST_KEY_MISMATCH',
          extra: {
            host,
            port: Number(port) || 22,
            expectedFingerprint: expected,
            newFingerprints: scanned.map(({ publicKeyLine: _p, ...rest }) => rest)
          }
        }
      );
    }
  }
  const cleared = clearKnownHost(host, port);
  let pinnedFile = null;
  if (matchedEntry && matchedEntry.publicKeyLine) {
    pinKnownHostLine(host, port, matchedEntry.publicKeyLine);
    pinnedFile = createPinnedKnownHostsFile(host, port, matchedEntry.publicKeyLine);
  }
  return {
    ...cleared,
    pinnedFingerprint: matchedEntry ? matchedEntry.fingerprint : null,
    pinnedFile
  };
}

async function bootstrapKey(ctx, { password, resetHostKey = false, expectedFingerprint = null, requireFingerprint = true } = {}) {
  if (!ctx || !ctx.remote || !ctx.remote.host) {
    throw new Error('缺少目标机器人地址 ctx.remote.host');
  }
  const port = ctx.remote.port || 22;
  let strictHostKey = ctx.remote.strictHostKey === true;
  let knownHostsFile = ctx.remote.knownHostsFile || null;
  let ownPinnedFile = null;
  let pinnedFp = null;
  if (resetHostKey) {
    const cleared = verifyAndClearKnownHost(ctx.remote.host, port, {
      expectedFingerprint,
      requireFingerprint,
      proxy: ctx.remote.proxy || null
    });
    if (cleared.pinnedFingerprint) {
      strictHostKey = true;
      pinnedFp = cleared.pinnedFingerprint;
    }
    if (cleared.pinnedFile) {
      ownPinnedFile = cleared.pinnedFile;
      knownHostsFile = cleared.pinnedFile.file;
    }
  }
  const keyInfo = ensureLocalPublicKey();
  const baseRemote = {
    ...ctx.remote,
    strictHostKey,
    ...(knownHostsFile ? { knownHostsFile } : {})
  };
  try {
    // 先尝试免密验证，已免密则无需再用密码安装。
    const preCheck = await run(
      { ...ctx, remote: { ...baseRemote, password: null } },
      { command: 'hostname', timeoutMs: 12000 }
    );
    if (preCheck.code === 0) {
      const fps = getKnownHostFingerprints(ctx.remote.host, port);
      return {
        ok: true,
        alreadyInstalled: true,
        hostname: preCheck.stdout.trim(),
        hostKeyFingerprint: pinnedFp || (fps[0] ? fps[0].fingerprint : null),
        pubPath: keyInfo.pubPath,
        generated: keyInfo.generated
      };
    }
    if (isHostKeyChangedError(preCheck.stderr)) {
      throw Object.assign(
        new Error('主机密钥已变化（可能是动态 IP 更换或系统重装），请核对指纹确认后再刷新主机密钥'),
        {
          statusCode: 409,
          code: 'SSH_HOST_KEY_CHANGED',
          extra: {
            host: ctx.remote.host,
            port,
            oldFingerprints: getKnownHostFingerprints(ctx.remote.host, port),
            newFingerprints: ctx.remote.proxy
              ? []
              : scanRemoteHostFingerprints(ctx.remote.host, port).map(({ publicKeyLine: _p, ...rest }) => rest)
          }
        }
      );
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
      { ...ctx, remote: { ...baseRemote, password, forcePassword: true } },
      { command: 'bash -s', input: installScript, timeoutMs: 20000 }
    );
    if (installRes.code !== 0) {
      if (isHostKeyChangedError(installRes.stderr)) {
        throw Object.assign(
          new Error('主机密钥已变化（可能是动态 IP 更换或系统重装），请核对指纹确认后再刷新主机密钥'),
          {
            statusCode: 409,
            code: 'SSH_HOST_KEY_CHANGED',
            extra: {
              host: ctx.remote.host,
              port,
              oldFingerprints: getKnownHostFingerprints(ctx.remote.host, port),
              newFingerprints: ctx.remote.proxy
                ? []
                : scanRemoteHostFingerprints(ctx.remote.host, port).map(({ publicKeyLine: _p, ...rest }) => rest)
            }
          }
        );
      }
      const hint = failureHint(installRes.stderr);
      throw Object.assign(
        new Error(`安装 SSH 公钥失败${hint ? `（${hint}）` : ''}：${installRes.stderr.trim().slice(-300)}`),
        { code: 'SSH_KEY_INSTALL_FAILED', degradable: true }
      );
    }

    // 立即用纯免密模式复核，确保后续不再依赖密码。
    const verifyRes = await run(
      { ...ctx, remote: { ...baseRemote, password: null, keyOnly: true } },
      { command: 'hostname', timeoutMs: 12000 }
    );
    if (verifyRes.code !== 0) {
      if (isHostKeyChangedError(verifyRes.stderr)) {
        throw Object.assign(
          new Error('主机密钥已变化（可能是动态 IP 更换或系统重装），请核对指纹确认后再刷新主机密钥'),
          {
            statusCode: 409,
            code: 'SSH_HOST_KEY_CHANGED',
            extra: {
              host: ctx.remote.host,
              port,
              oldFingerprints: getKnownHostFingerprints(ctx.remote.host, port),
              newFingerprints: ctx.remote.proxy
                ? []
                : scanRemoteHostFingerprints(ctx.remote.host, port).map(({ publicKeyLine: _p, ...rest }) => rest)
            }
          }
        );
      }
      throw Object.assign(
        new Error(`公钥已写入但免密复核失败：${verifyRes.stderr.trim().slice(-300)}`),
        { code: 'SSH_KEY_VERIFY_FAILED', degradable: true }
      );
    }
    const fps = getKnownHostFingerprints(ctx.remote.host, port);
    return {
      ok: true,
      alreadyInstalled: false,
      hostname: verifyRes.stdout.trim(),
      hostKeyFingerprint: pinnedFp || (fps[0] ? fps[0].fingerprint : null),
      pubPath: keyInfo.pubPath,
      generated: keyInfo.generated
    };
  } finally {
    if (ownPinnedFile) ownPinnedFile.cleanup();
  }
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
    const child = spawnTool(bin, sshArgs(ctx.remote, command), {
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
  sshArgs, ensureLocalPublicKey, clearKnownHost, pinKnownHostLine, createPinnedKnownHostsFile,
  findKnownHostLineByFingerprint, verifyAndClearKnownHost, bootstrapKey,
  knownHostsPath, knownHostTarget, isHostKeyChangedError, parseFingerprintLines,
  getKnownHostFingerprints, scanRemoteHostFingerprints,
  sshKeygenBinary, sshKeyscanBinary, resolveProxyCommand
};
