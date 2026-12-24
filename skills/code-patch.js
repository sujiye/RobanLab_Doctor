'use strict';
/**
 * code-patch —— 学生实验脚本受控补丁预演、备份写入、静态复测与一键回滚（R0/R1）。
 *
 * 三种操作：
 *   - preview（默认，R0 只读）：在内存中计算补丁、生成 Unified Diff、执行静态语法预检与高危扫描，不写磁盘；
 *   - apply（R1 受控写）：必须 confirm=true + expectedBaseHash 匹配 + 语法预检通过 + 无新增禁止调用；
 *       自动在目标目录 .roban-doctor-backups/ 创建时间戳备份，原子写入后立刻调用 code-inspect 复测；
 *       若脚本涉及运动，复测状态标记为 partial_motion_unverified，绝不自动运行运动脚本；
 *   - rollback（R1 受控恢复）：必须 confirm=true，从 .roban-doctor-backups/ 原子恢复并复检。
 */

const fsDefault = require('fs');
const path = require('path');
const safety = require('./safety.js');
const sshRun = require('./ssh-run.js');
const common = require('./code-common.js');
const codeInspect = require('./code-inspect.js');

const id = 'code-patch';
const title = '学生实验脚本受控补丁与回滚（R0/R1）';
const description = '生成 Diff 预演、校验 baseHash、备份并原子写入补丁、静态复测及回滚';
const inputs = {
  operation: 'string，preview | apply | rollback，默认 preview',
  targetPath: 'string，白名单内的学生实验脚本路径',
  mode: 'string，auto | local | remote，默认 auto',
  allowedRoots: 'string[]，可选，覆盖允许的根目录白名单',
  expectedBaseHash: 'string，apply 必填，防并发覆盖的原始 SHA-256',
  edits: 'Array<{oldText, newText, replaceAll?}>，增量替换列表（与 newContent 二选一）',
  newContent: 'string，完整替换内容（与 edits 二选一）',
  confirm: 'boolean，apply/rollback 必须为 true',
  reason: 'string，本次修改说明',
  backupPath: 'string，rollback 必填的备份文件路径',
  allowInvalidSyntax: 'boolean，默认 false；阻止写入语法错误的 Python/JSON',
  autoRollbackOnVerifyFail: 'boolean，默认 false；复测失败时是否自动回滚',
  pythonBin: 'string，可选，指定目标 Python 解释器'
};

function applyEditsToContent(original, edits, newContent) {
  if (typeof newContent === 'string') {
    return newContent;
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    throw common.makeError('必须提供 edits（非空数组）或 newContent', 'EMPTY_PATCH_SPEC', 400);
  }
  let current = String(original);
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    if (!edit || typeof edit.oldText !== 'string' || !edit.oldText.length) {
      throw common.makeError(`edits[${i}].oldText 必须为非空字符串`, 'INVALID_EDIT', 400);
    }
    if (typeof edit.newText !== 'string') {
      throw common.makeError(`edits[${i}].newText 必须为字符串`, 'INVALID_EDIT', 400);
    }
    const occurrences = current.split(edit.oldText).length - 1;
    if (occurrences === 0) {
      throw common.makeError(
        `edits[${i}] 未在原文件中找到匹配文本，请重新检查文件内容后生成补丁`,
        'EDIT_TARGET_NOT_FOUND',
        409,
        { editIndex: i }
      );
    }
    if (occurrences > 1 && edit.replaceAll !== true) {
      throw common.makeError(
        `edits[${i}] 在原文件中命中 ${occurrences} 处，请提供更多上下文或显式设置 replaceAll=true`,
        'EDIT_TARGET_AMBIGUOUS',
        409,
        { editIndex: i, occurrences }
      );
    }
    current = edit.replaceAll === true
      ? current.split(edit.oldText).join(edit.newText)
      : current.replace(edit.oldText, edit.newText);
  }
  return current;
}

function diffForbiddenHits(beforeRisk, afterRisk) {
  const beforeKeys = new Set(
    ((beforeRisk && beforeRisk.forbiddenHits) || []).map((h) => `${h.id}:${h.snippet}`)
  );
  return ((afterRisk && afterRisk.forbiddenHits) || []).filter(
    (h) => !beforeKeys.has(`${h.id}:${h.snippet}`)
  );
}

async function runRemoteSyntaxCheck(ctx, source, targetPath, pythonBin) {
  const srcB64 = Buffer.from(source, 'utf8').toString('base64');
  const script = codeInspect.buildRemotePythonExecBlock('analyze', [
    `export ROBAN_SCRIPT_PATH=${sshRun.shQuote(targetPath)}`,
    `export SRC_B64=${sshRun.shQuote(srcB64)}`,
    `PREFERRED_PY=${sshRun.shQuote(pythonBin || '')}`
  ]);

  const exec = ctx.sshRun || sshRun;
  const res = await exec.run(ctx, { command: 'bash -s', input: script, timeoutMs: 20000 });
  if (res.code !== 0) {
    return { ok: null, errorType: 'RemoteSyntaxCheckError', line: null, message: (res.stderr || '').slice(0, 200) };
  }
  try {
    const parsed = JSON.parse(String(res.stdout || '').trim());
    return parsed.syntax || { ok: null, message: '未返回语法状态' };
  } catch (err) {
    return { ok: null, errorType: 'ParseError', line: null, message: err.message };
  }
}

async function runPreflightSyntax(ctx, mode, ext, patchedContent, targetPath, pythonBin) {
  if (ext === '.py') {
    if (mode === 'local') {
      const analysis = codeInspect.runLocalPythonAnalysis(patchedContent, targetPath, pythonBin);
      return analysis.syntax;
    }
    return runRemoteSyntaxCheck(ctx, patchedContent, targetPath, pythonBin);
  }
  if (ext === '.json') {
    try {
      JSON.parse(patchedContent);
      return { ok: true, errorType: null, line: null, offset: null, message: null, text: null };
    } catch (err) {
      return { ok: false, errorType: 'JSONSyntaxError', line: null, offset: null, message: err.message, text: null };
    }
  }
  return { ok: true, errorType: null, line: null, offset: null, message: null, text: null };
}

function buildRemoteAtomicApplyScript({ targetPath, backupPath, expectedBaseHash, newContent, allowedRoots }) {
  const rootsJson = JSON.stringify(allowedRoots || []);
  const contentB64 = Buffer.from(newContent, 'utf8').toString('base64');
  return codeInspect.buildRemotePythonExecBlock('apply', [
    `export TARGET_PATH=${sshRun.shQuote(targetPath)}`,
    `export BACKUP_PATH=${sshRun.shQuote(backupPath)}`,
    `export EXPECTED_HASH=${sshRun.shQuote(expectedBaseHash)}`,
    `export ALLOWED_ROOTS_JSON=${sshRun.shQuote(rootsJson)}`,
    `export NEW_CONTENT_B64=${sshRun.shQuote(contentB64)}`
  ]);
}

function buildRemoteRollbackScript({ targetPath, backupPath, allowedRoots }) {
  const rootsJson = JSON.stringify(allowedRoots || []);
  return codeInspect.buildRemotePythonExecBlock('rollback', [
    `export TARGET_PATH=${sshRun.shQuote(targetPath)}`,
    `export BACKUP_PATH=${sshRun.shQuote(backupPath)}`,
    `export ALLOWED_ROOTS_JSON=${sshRun.shQuote(rootsJson)}`
  ]);
}

function summarizeFindingDelta(beforeFindings = [], afterFindings = []) {
  const beforeBlocking = beforeFindings.filter((f) => f.severity === 'blocking');
  const afterBlocking = afterFindings.filter((f) => f.severity === 'blocking');
  const afterIds = new Set(afterFindings.map((f) => f.id));
  const beforeIds = new Set(beforeFindings.map((f) => f.id));

  return {
    beforeBlockingCount: beforeBlocking.length,
    afterBlockingCount: afterBlocking.length,
    fixedFindings: beforeFindings.filter((f) => !afterIds.has(f.id)).map((f) => ({ id: f.id, message: f.message })),
    remainingBlocking: afterBlocking.map((f) => ({ id: f.id, line: f.line, message: f.message })),
    newFindings: afterFindings.filter((f) => !beforeIds.has(f.id) && f.severity !== 'info').map((f) => ({ id: f.id, line: f.line, message: f.message }))
  };
}

function atomicLocalWrite(fs, targetPath, content) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.roban-patch-${process.pid}-${Date.now()}.tmp`);
  let fileMode = null;
  try {
    fileMode = fs.statSync(targetPath).mode;
  } catch (_) { /* ignore */ }
  fs.writeFileSync(tmpPath, content, 'utf8');
  if (fileMode != null) {
    try { fs.chmodSync(tmpPath, fileMode); } catch (_) { /* ignore on Windows */ }
  }
  fs.renameSync(tmpPath, targetPath);
}

async function run(ctx, input = {}) {
  const safeCtx = ctx || { log: () => {} };
  const log = typeof safeCtx.log === 'function' ? safeCtx.log : () => {};
  const operation = input.operation || 'preview';
  if (!['preview', 'apply', 'rollback'].includes(operation)) {
    throw common.makeError(`不支持的 operation：${operation}`, 'INVALID_OPERATION', 400);
  }

  const requestedMode = input.mode || 'auto';
  const mode = requestedMode === 'auto'
    ? (safeCtx.remote && safeCtx.remote.host ? 'remote' : 'local')
    : requestedMode;
  if (mode !== 'local' && mode !== 'remote') {
    throw common.makeError(`不支持的 mode：${mode}`, 'INVALID_MODE', 400);
  }

  const user = (safeCtx.remote && safeCtx.remote.user) || 'lemon';
  const pythonBin = common.validatePythonBin(input.pythonBin);
  const allowedRoots = input.allowedRoots || safeCtx.codeAllowlist;

  // 所有写路径先严格走 patch 白名单与敏感文件阻断
  const pathCheck = common.validateTargetPath(input.targetPath, {
    mode,
    purpose: 'patch',
    allowedRoots,
    user
  });

  const actionKey = operation === 'preview'
    ? 'code-patch-preview'
    : (operation === 'apply' ? 'code-patch-apply' : 'code-patch-rollback');
  const review = safety.assertActionAllowed(safeCtx, actionKey, { execute: operation !== 'preview' });

  /* ---------------------------- ROLLBACK ---------------------------- */
  if (operation === 'rollback') {
    if (input.confirm !== true) {
      throw common.makeError('执行回滚必须显式传 confirm=true', 'CONFIRM_REQUIRED', 428);
    }
    const validatedBackup = common.validateBackupPath(pathCheck.normalized, input.backupPath, mode, user);
    let restoredHash = '';

    if (mode === 'local') {
      const fs = (safeCtx && safeCtx.fs) || fsDefault;
      if (!fs.existsSync(validatedBackup) || !fs.statSync(validatedBackup).isFile()) {
        throw common.makeError(`备份文件不存在：${validatedBackup}`, 'BACKUP_NOT_FOUND', 404);
      }
      const backupContent = fs.readFileSync(validatedBackup, 'utf8');
      atomicLocalWrite(fs, pathCheck.normalized, backupContent);
      restoredHash = common.sha256(backupContent);
    } else {
      const script = buildRemoteRollbackScript({
        targetPath: pathCheck.normalized,
        backupPath: validatedBackup,
        allowedRoots: pathCheck.allowedRoots
      });
      const exec = safeCtx.sshRun || sshRun;
      const res = await exec.run(safeCtx, { command: 'bash -s', input: script, timeoutMs: 25000 });
      if (res.code !== 0) {
        throw common.makeError(`远端回滚失败 (code=${res.code})：${(res.stderr || '').slice(0, 300)}`, 'REMOTE_ROLLBACK_FAILED', 502);
      }
      const payload = JSON.parse(String(res.stdout || '').trim());
      if (!payload.ok) {
        throw common.makeError(payload.error || '远端回滚失败', payload.code || 'REMOTE_ROLLBACK_FAILED', payload.code === 'BACKUP_NOT_FOUND' ? 404 : 400);
      }
      restoredHash = payload.restoredHash;
    }

    const verifyAfter = await codeInspect.run(safeCtx, {
      targetPath: pathCheck.normalized,
      mode,
      allowedRoots: pathCheck.allowedRoots,
      pythonBin
    });

    const out = {
      ok: true,
      operation: 'rollback',
      status: 'rolled_back',
      mode,
      targetPath: pathCheck.normalized,
      backupPath: validatedBackup,
      restoredHash,
      verifyAfter: {
        baseHash: verifyAfter.baseHash,
        summary: verifyAfter.summary,
        syntax: verifyAfter.syntax,
        findings: verifyAfter.findings
      },
      safety: { approved: review.approved, rulesSha256: review.rules.sha256 },
      rolledBackAt: new Date().toISOString()
    };
    log(`[code-patch] rollback ok file=${path.basename(pathCheck.normalized)} hash=${restoredHash.slice(0, 12)}`);
    return { state: { codePatch: out }, ...out };
  }

  /* ------------------------ PREVIEW & APPLY ------------------------- */
  const inspectBefore = await codeInspect.run(safeCtx, {
    targetPath: pathCheck.normalized,
    mode,
    allowedRoots: pathCheck.allowedRoots,
    pythonBin,
    logPath: input.logPath,
    errorText: input.errorText
  });

  if (input.expectedBaseHash && input.expectedBaseHash !== inspectBefore.baseHash) {
    throw common.makeError(
      `文件哈希已变化（期望 ${String(input.expectedBaseHash).slice(0, 12)}，实际 ${inspectBefore.baseHash.slice(0, 12)}），请重新检查后再预览/应用`,
      'HASH_MISMATCH',
      409,
      { expectedBaseHash: input.expectedBaseHash, actualBaseHash: inspectBefore.baseHash }
    );
  }

  let patchedContent = applyEditsToContent(inspectBefore.content, input.edits, input.newContent);
  if (mode === 'remote') {
    patchedContent = patchedContent.replace(/\r\n/g, '\n');
  }
  if (patchedContent === inspectBefore.content) {
    throw common.makeError('补丁内容与原文件完全一致，没有需要应用的改动', 'NO_CHANGES', 400);
  }
  // 写入后复测会按 MAX_CODE_BYTES 拒收超大文件；必须在预览/写入前就拦住，
  // 否则 apply 会先落盘再因复测 413 失败，留下未登记的改动。
  const patchedBytes = Buffer.byteLength(patchedContent, 'utf8');
  if (patchedBytes > common.MAX_CODE_BYTES) {
    throw common.makeError(
      `补丁后内容超过大小上限（${patchedBytes} > ${common.MAX_CODE_BYTES} bytes）`,
      'PATCH_TOO_LARGE',
      413
    );
  }

  const fileLabel = mode === 'remote' ? path.posix.basename(pathCheck.normalized) : path.basename(pathCheck.normalized);
  const diff = common.createUnifiedDiff(inspectBefore.content, patchedContent, fileLabel);
  const proposedHash = common.sha256(patchedContent);
  const preflightSyntax = await runPreflightSyntax(safeCtx, mode, pathCheck.ext, patchedContent, pathCheck.normalized, pythonBin);
  const afterMotionRisk = common.scanMotionRisk(patchedContent);
  const newForbiddenHits = diffForbiddenHits(inspectBefore.motionRisk, afterMotionRisk);
  const candidateBackupPath = common.buildBackupPath(pathCheck.normalized, inspectBefore.baseHash, mode);

  const preflightWarnings = [];
  if (afterMotionRisk.involvesMotion) {
    preflightWarnings.push('该脚本包含可能触发机器人运动/状态机切换的调用；应用补丁后仅执行静态复测，不会自动运行脚本。');
  }
  if (preflightSyntax && preflightSyntax.ok !== true) {
    preflightWarnings.push(`补丁后语法检查未通过：${preflightSyntax.errorType || 'SyntaxError'}${preflightSyntax.line ? `（第 ${preflightSyntax.line} 行）` : ''} ${preflightSyntax.message || ''}`);
  }
  if (newForbiddenHits.length) {
    preflightWarnings.push(`补丁试图引入禁止内容：${newForbiddenHits.map((h) => h.reason).join('；')}`);
  }

  if (operation === 'preview') {
    const out = {
      ok: true,
      operation: 'preview',
      status: newForbiddenHits.length > 0 ? 'blocked_forbidden' : (preflightSyntax && preflightSyntax.ok !== true ? 'blocked_syntax' : 'ready'),
      canApply: newForbiddenHits.length === 0 && (preflightSyntax ? preflightSyntax.ok === true : true),
      mode,
      targetPath: pathCheck.normalized,
      baseHash: inspectBefore.baseHash,
      proposedHash,
      candidateBackupPath,
      reason: String(input.reason || '').trim(),
      diff,
      preflightSyntax,
      motionRisk: {
        involvesMotion: afterMotionRisk.involvesMotion,
        hits: afterMotionRisk.hits,
        newForbiddenHits
      },
      warnings: preflightWarnings,
      beforeSummary: inspectBefore.summary,
      safety: { approved: review.approved, rulesSha256: review.rules.sha256 },
      previewedAt: new Date().toISOString()
    };
    log(`[code-patch] preview status=${out.status} file=${fileLabel} +${diff.added}/-${diff.removed}`);
    return { state: { codePatch: out }, ...out };
  }

  // operation === 'apply'
  if (input.confirm !== true) {
    throw common.makeError('写入补丁必须显式确认（confirm=true）', 'CONFIRM_REQUIRED', 428);
  }
  if (!input.expectedBaseHash) {
    throw common.makeError('写入补丁必须提供 expectedBaseHash（来自先前的只读检查或预览）', 'BASE_HASH_REQUIRED', 400);
  }
  if (newForbiddenHits.length > 0) {
    throw common.makeError(
      `补丁包含禁止自动写入的高危内容：${newForbiddenHits.map((h) => h.reason).join('；')}`,
      'FORBIDDEN_PATCH',
      403,
      { newForbiddenHits }
    );
  }
  if (preflightSyntax && preflightSyntax.ok !== true && input.allowInvalidSyntax !== true) {
    throw common.makeError(
      `补丁语法预检失败（第 ${preflightSyntax.line || '?'} 行：${preflightSyntax.message || preflightSyntax.errorType}），已阻止写入`,
      'SYNTAX_INVALID_PATCH',
      422,
      { preflightSyntax }
    );
  }

  let actualBackupPath = candidateBackupPath;
  let newHash = proposedHash;

  if (mode === 'local') {
    const fs = (safeCtx && safeCtx.fs) || fsDefault;
    // 写入前再复核一次哈希，降低 TOCTOU 窗口
    const liveContent = fs.readFileSync(pathCheck.normalized, 'utf8');
    if (common.sha256(liveContent) !== input.expectedBaseHash) {
      throw common.makeError('目标文件在写入前已被外部修改，已中止应用', 'HASH_MISMATCH', 409);
    }
    fs.mkdirSync(path.dirname(actualBackupPath), { recursive: true });
    fs.copyFileSync(pathCheck.normalized, actualBackupPath);
    atomicLocalWrite(fs, pathCheck.normalized, patchedContent);
    newHash = common.sha256(fs.readFileSync(pathCheck.normalized, 'utf8'));
  } else {
    const script = buildRemoteAtomicApplyScript({
      targetPath: pathCheck.normalized,
      backupPath: actualBackupPath,
      expectedBaseHash: input.expectedBaseHash,
      newContent: patchedContent,
      allowedRoots: pathCheck.allowedRoots
    });
    const exec = safeCtx.sshRun || sshRun;
    const res = await exec.run(safeCtx, { command: 'bash -s', input: script, timeoutMs: 25000 });
    if (res.code !== 0) {
      throw common.makeError(`远端写入补丁失败 (code=${res.code})：${(res.stderr || '').slice(0, 300)}`, 'REMOTE_APPLY_FAILED', 502);
    }
    const payload = JSON.parse(String(res.stdout || '').trim());
    if (!payload.ok) {
      const codeMap = { HASH_MISMATCH: 409, FILE_NOT_FOUND: 404, SYMLINK_ESCAPE: 403 };
      throw common.makeError(payload.error || '远端写入失败', payload.code || 'REMOTE_APPLY_FAILED', codeMap[payload.code] || 400);
    }
    actualBackupPath = payload.backupPath || actualBackupPath;
    newHash = payload.newHash || proposedHash;
  }

  // 写入后立刻静态复测
  const inspectAfter = await codeInspect.run(safeCtx, {
    targetPath: pathCheck.normalized,
    mode,
    allowedRoots: pathCheck.allowedRoots,
    pythonBin
  });
  const delta = summarizeFindingDelta(inspectBefore.findings, inspectAfter.findings);

  let verificationStatus = 'static_verified';
  if (inspectAfter.syntax.ok === false || delta.afterBlockingCount > 0) {
    verificationStatus = 'static_failed';
  } else if (inspectAfter.motionRisk.involvesMotion) {
    verificationStatus = 'partial_motion_unverified';
  }

  let autoRolledBack = false;
  if (verificationStatus === 'static_failed' && input.autoRollbackOnVerifyFail === true) {
    await run(safeCtx, {
      operation: 'rollback',
      targetPath: pathCheck.normalized,
      backupPath: actualBackupPath,
      mode,
      allowedRoots: pathCheck.allowedRoots,
      confirm: true,
      pythonBin
    });
    autoRolledBack = true;
  }

  const out = {
    ok: true,
    operation: 'apply',
    status: autoRolledBack ? 'rolled_back_after_verify_fail' : 'applied',
    mode,
    targetPath: pathCheck.normalized,
    baseHash: inspectBefore.baseHash,
    newHash,
    backupPath: actualBackupPath,
    reason: String(input.reason || '').trim(),
    diff,
    verificationStatus,
    autoRolledBack,
    delta,
    verifyBefore: {
      summary: inspectBefore.summary,
      syntax: inspectBefore.syntax,
      findings: inspectBefore.findings
    },
    verifyAfter: {
      summary: inspectAfter.summary,
      syntax: inspectAfter.syntax,
      findings: inspectAfter.findings,
      motionRisk: inspectAfter.motionRisk
    },
    warnings: preflightWarnings,
    safety: { approved: review.approved, rulesSha256: review.rules.sha256 },
    appliedAt: new Date().toISOString()
  };

  log(`[code-patch] apply file=${fileLabel} verify=${verificationStatus} backup=${path.basename(actualBackupPath)}`);
  return { state: { codePatch: out }, ...out };
}

module.exports = {
  id,
  title,
  description,
  inputs,
  run,
  applyEditsToContent,
  summarizeFindingDelta
};
