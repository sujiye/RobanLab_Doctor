#!/usr/bin/env node
'use strict';
/**
 * Roban 实验室机器人批量/单台 SSH 免密公钥部署工具（零第三方依赖）。
 *
 * 用法：
 *   node tools/setup-ssh-keys.js --host <ROBOT_IP>
 *   node tools/setup-ssh-keys.js --hosts <IP1>,<IP2>,... [--user lemon] [--port 22]
 *   node tools/setup-ssh-keys.js --file robots.txt          # 每行一个 IP（或 "编号 IP"）
 *   node tools/setup-ssh-keys.js --from-fleet               # 从 fleet/robots.json 读取全部台账设备
 *
 * 密码来源：优先读取环境变量 ROBAN_SSH_PASSWORD，否则交互式提示输入（不写入任何文件或日志）。
 * 附加选项：--reset-host-key（清理旧 known_hosts 冲突）、--concurrency <1-8>（默认 4）
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const sshRun = require('../skills/ssh-run.js');

const REPO = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = {
    hosts: [],
    file: '',
    fromFleet: false,
    user: process.env.ROBAN_USER || 'lemon',
    port: Number(process.env.ROBAN_PORT || 22),
    resetHostKey: false,
    expectedFingerprint: '',
    concurrency: 4
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--host' && argv[i + 1]) {
      out.hosts.push({ id: '', host: argv[++i].trim() });
    } else if (a === '--hosts' && argv[i + 1]) {
      for (const h of argv[++i].split(',').map((s) => s.trim()).filter(Boolean)) {
        out.hosts.push({ id: '', host: h });
      }
    } else if (a === '--file' && argv[i + 1]) {
      out.file = argv[++i];
    } else if (a === '--from-fleet') {
      out.fromFleet = true;
    } else if (a === '--user' && argv[i + 1]) {
      out.user = argv[++i].trim();
    } else if (a === '--port' && argv[i + 1]) {
      out.port = Number(argv[++i]);
    } else if (a === '--reset-host-key') {
      out.resetHostKey = true;
    } else if (a === '--expected-fingerprint' && argv[i + 1]) {
      out.expectedFingerprint = argv[++i].trim();
    } else if (a === '--concurrency' && argv[i + 1]) {
      out.concurrency = Math.max(1, Math.min(8, Number(argv[++i]) || 4));
    } else if (a === '--help' || a === '-h') {
      out.help = true;
    }
  }
  return out;
}

function loadTargetsFromFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  if (filePath.toLowerCase().endsWith('.json')) {
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : (data.robots || []);
    return list
      .filter((item) => item && item.host)
      .map((item) => ({
        id: item.id || '',
        host: String(item.host).trim(),
        user: item.user || undefined,
        port: item.port || undefined
      }));
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const clean = line.replace(/#.*$/, '').trim();
    if (!clean) continue;
    const parts = clean.split(/[\s,]+/).filter(Boolean);
    if (parts.length === 1) out.push({ id: '', host: parts[0] });
    else out.push({ id: parts[0], host: parts[1] });
  }
  return out;
}

function promptPassword(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.stdoutMuted = true;
    rl._writeToOutput = function writeMuted(str) {
      if (rl.stdoutMuted) rl.output.write('');
      else rl.output.write(str);
    };
    process.stdout.write(promptText);
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log([
      '用法:',
      '  node tools/setup-ssh-keys.js --host <ROBOT_IP>',
      '  node tools/setup-ssh-keys.js --hosts <IP1>,<IP2>,...',
      '  node tools/setup-ssh-keys.js --file <robots.txt|robots.json>',
      '  node tools/setup-ssh-keys.js --from-fleet',
      '选项:',
      '  --user <lemon> --port <22> --reset-host-key --concurrency <4>',
      '说明: 密码仅存内存不落盘，支持环境变量 ROBAN_SSH_PASSWORD 或交互式输入。'
    ].join('\n'));
    return;
  }

  let targets = [...opts.hosts];
  if (opts.file) targets.push(...loadTargetsFromFile(path.resolve(opts.file)));
  if (opts.fromFleet) {
    const dataRoot = process.env.ROBAN_DATA_DIR ? path.resolve(process.env.ROBAN_DATA_DIR) : REPO;
    const fleetFile = path.join(dataRoot, 'fleet', 'robots.json');
    if (fs.existsSync(fleetFile)) {
      targets.push(...loadTargetsFromFile(fleetFile));
    }
  }
  // 按 host 去重
  const seen = new Set();
  targets = targets.filter((t) => {
    if (!t.host || seen.has(t.host)) return false;
    seen.add(t.host);
    return true;
  });

  if (!targets.length) {
    console.error('未提供目标机器人 IP。可用 --host、--hosts、--file 或 --from-fleet 指定。');
    process.exitCode = 2;
    return;
  }

  let interactiveResetConfirmed = false;
  if (opts.resetHostKey && !opts.expectedFingerprint) {
    if (!process.stdin.isTTY) {
      console.error('非交互模式使用 --reset-host-key 时必须提供 --expected-fingerprint <SHA256:...>');
      process.exitCode = 2;
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) => {
      rl.question('确认人工核对目标主机后刷新 known_hosts 记录？请输入 yes 继续：', (ans) => {
        rl.close();
        resolve(String(ans || '').trim().toLowerCase());
      });
    });
    if (answer !== 'yes') {
      console.error('已取消主机密钥刷新。');
      process.exitCode = 1;
      return;
    }
    interactiveResetConfirmed = true;
  }

  let password = process.env.ROBAN_SSH_PASSWORD || '';
  if (!password && process.stdin.isTTY) {
    password = await promptPassword('请输入实验室机器人统一 SSH 密码（不回显，仅用于本次安装公钥）：');
  }

  const keyInfo = sshRun.ensureLocalPublicKey();
  console.log(`[ssh-bootstrap] 本机公钥: ${keyInfo.pubPath}${keyInfo.generated ? '（已自动生成）' : ''}`);
  console.log(`[ssh-bootstrap] 目标台数: ${targets.length}，并发: ${opts.concurrency}`);

  const results = await runPool(targets, opts.concurrency, async (target) => {
    const started = Date.now();
    const ctx = {
      fs,
      log: () => {},
      remote: {
        host: target.host,
        user: target.user || opts.user,
        port: target.port || opts.port
      }
    };
    try {
      const res = await sshRun.bootstrapKey(ctx, {
        password,
        resetHostKey: opts.resetHostKey,
        expectedFingerprint: opts.expectedFingerprint || null,
        requireFingerprint: !interactiveResetConfirmed
      });
      const tag = res.alreadyInstalled ? 'ALREADY_OK' : 'INSTALLED';
      console.log(`  [OK] ${target.id || target.host} -> ${res.hostname} (${tag}, ${Date.now() - started}ms)`);
      return { ok: true, id: target.id, tag, hostname: res.hostname, ms: Date.now() - started };
    } catch (err) {
      console.log(`  [FAIL] ${target.id || target.host} -> ${err.message}`);
      return { ok: false, id: target.id, error: err.message, ms: Date.now() - started };
    }
  });

  const okCount = results.filter((r) => r.ok).length;
  console.log(`\n完成：成功 ${okCount}/${results.length}`);
  if (okCount !== results.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[fatal]', err.message);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, loadTargetsFromFile };
