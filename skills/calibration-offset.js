'use strict';
/**
 * calibration-offset —— 读取当前 offset、计算候选值、生成备份/补丁/apply 脚本。
 *
 * 本 skill 不写机器人上的 offset，不重启 BodyHub，不移动关节。
 * apply 脚本必须由用户在机器人上手动运行。
 */

const fsDefault = require('fs');
const path = require('path');
const sshRun = require('./ssh-run.js');
const { LAYER_PATH, LAYER_CANDIDATES, buildReadLayerScript, parseReadLayerOutput } = require('./calibration-plan.js');

const id = 'calibration-offset';
const title = '候选零位 offset 与人工补丁';
const description = '读取当前 offset，生成候选值、备份、patch 和人工 apply 脚本';
const inputs = {
  jointId: 'number，1–22',
  layer: 'pose 或 pack',
  delta: 'number，实际角度 - 期望角度',
  sign: 'number，1 或 -1',
  calibrationDir: 'string，默认 ./calibration'
};

function parseOffset(text, jointId) {
  const re = new RegExp(`^\\s*ID${jointId}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)\\s*$`, 'm');
  const match = String(text).match(re);
  return match ? Number(match[1]) : null;
}

function round4(value) {
  return Number(Number(value).toFixed(4));
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

async function run(ctx, {
  jointId,
  layer = 'pose',
  delta,
  sign = 1,
  calibrationDir
} = {}) {
  const idNum = Number(jointId);
  if (!Number.isInteger(idNum) || idNum < 1 || idNum > 22) {
    throw new Error('jointId 必须是 1–22 的整数');
  }
  if (!LAYER_PATH[layer]) throw new Error('layer 只能是 pose 或 pack');
  const deltaNum = Number(delta);
  if (!Number.isFinite(deltaNum)) throw new Error('delta 必须是数字');
  const signNum = sign === -1 ? -1 : 1;

  const fallbackPath = LAYER_PATH[layer];
  const read = await sshRun.run(ctx, { command: 'bash -s', input: buildReadLayerScript(layer) });
  if (read.code !== 0) {
    throw new Error(`读取 ${fallbackPath} 失败：${read.stderr.slice(-1000)}`);
  }

  const { resolvedPath: remotePath, content: offsetContent } = parseReadLayerOutput(read.stdout, fallbackPath);
  const current = parseOffset(offsetContent, idNum);
  if (current === null) {
    throw new Error(`在 ${remotePath} 中找不到 ID${idNum} 的 offset 行`);
  }

  const candidate = round4(current + signNum * deltaNum);
  const warnings = [];
  if (Math.abs(candidate) > 360) {
    warnings.push(`候选 offset ${candidate} 超出 ±360°，请确认角度/方向/层是否选错。`);
  }

  const fs = ctx.fs || fsDefault;
  const baseDir = calibrationDir || path.join(process.cwd(), 'calibration');
  const stamp = timestamp();
  const backupDir = path.join(baseDir, 'backups');
  const patchDir = path.join(baseDir, 'patches');
  const scriptDir = path.join(baseDir, 'scripts');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(patchDir, { recursive: true });
  fs.mkdirSync(scriptDir, { recursive: true });

  const backupPath = path.join(backupDir, `offset-${layer}-${stamp}.yaml`);
  fs.writeFileSync(backupPath, offsetContent, 'utf8');

  const patchPath = path.join(patchDir, `offset-${layer}-ID${idNum}-${stamp}.patch`);
  const patch = [
    `--- ${remotePath}`,
    `+++ ${remotePath} (proposed)`,
    `@@ ID${idNum} @@`,
    `-  ID${idNum}: ${current}`,
    `+  ID${idNum}: ${candidate}`,
    ''
  ].join('\n');
  fs.writeFileSync(patchPath, patch, 'utf8');

  const applyScriptPath = path.join(scriptDir, `apply-offset-${layer}-ID${idNum}-${stamp}.sh`);
  const hasConcreteAbsPath = typeof remotePath === 'string' && remotePath.startsWith('/') && !/[\x00-\x1f\x7f"'`$\\]/.test(remotePath);
  const targetResolveLines = hasConcreteAbsPath
    ? [`TARGET=${sshRun.shQuote(remotePath)}`]
    : [
        'TARGET=""',
        `for cand in ${LAYER_CANDIDATES[layer].map((c) => `"${c}"`).join(' ')}; do`,
        '  if [ -f "$cand" ]; then TARGET="$cand"; break; fi',
        'done',
        `if [ -z "$TARGET" ]; then echo "未找到 ${layer} 层 offset.yaml" >&2; exit 1; fi`
      ];
  const applyScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    ...targetResolveLines,
    `BACKUP="\${TARGET}.bak-${stamp}"`,
    'cp "$TARGET" "$BACKUP"',
    `sed -i "s/^\\([[:space:]]*ID${idNum}[[:space:]]*:\\).*/\\1 ${candidate}/" "$TARGET"`,
    `echo "backup: $BACKUP"`,
    `grep -E "^[[:space:]]*ID${idNum}[[:space:]]*:" "$TARGET"`,
    'echo "offset applied. 现在请手动重启 BodyHub（或按厂家流程重新加载 offset），再运行 calibrate-verify。"',
    ''
  ].join('\n');
  fs.writeFileSync(applyScriptPath, applyScript, { mode: 0o755 });
  try { fs.chmodSync(applyScriptPath, 0o755); } catch (_) { /* ignore */ }

  const rawUser = ctx && ctx.remote && ctx.remote.user !== undefined ? String(ctx.remote.user).trim() : 'lemon';
  const remoteUser = rawUser || 'lemon';
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(remoteUser)) {
    throw new Error(`非法的 SSH 用户名：${remoteUser}`);
  }
  const hasPort = ctx && ctx.remote && ctx.remote.port !== undefined && ctx.remote.port !== null && ctx.remote.port !== '';
  const remotePort = hasPort ? Number(ctx.remote.port) : 22;
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
    throw new Error(`非法的 SSH 端口：${ctx && ctx.remote ? ctx.remote.port : remotePort}`);
  }
  const scpPortArg = remotePort !== 22 ? `-P ${remotePort} ` : '';
  const sshPortArg = remotePort !== 22 ? `-p ${remotePort} ` : '';
  const safeLocalScript = sshRun.shQuote(applyScriptPath);
  const scriptBase = path.basename(applyScriptPath);

  const result = {
    jointId: idNum,
    layer,
    remotePath,
    currentOffset: current,
    delta: deltaNum,
    sign: signNum,
    candidateOffset: candidate,
    warnings,
    backupPath,
    patchPath,
    applyScriptPath,
    applyCommand: `scp ${scpPortArg}${safeLocalScript} ${remoteUser}@<ROBOT_IP>:/tmp/ && ssh ${sshPortArg}${remoteUser}@<ROBOT_IP> 'bash /tmp/${scriptBase}'`,
    policy: 'agent 不执行 apply；必须由用户手动运行并手动重启 BodyHub'
  };

  ctx.log(
    `[calibration-offset] ID${idNum} ${layer}: ${current} -> ${candidate} ` +
    `(delta=${deltaNum}, sign=${signNum})`
  );
  for (const warning of warnings) ctx.log(`[calibration-offset][warn] ${warning}`);
  return { state: { calibrationOffset: result }, ...result };
}

module.exports = { id, title, description, inputs, run, parseOffset, LAYER_PATH };
