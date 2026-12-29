'use strict';

const common = require('./code-common.js');
const safety = require('./safety.js');
const fsDefault = require('fs');
const sshRun = require('./ssh-run.js');
const codeInspect = require('./code-inspect.js');
const path = require('path');
const { atomicLocalWrite, buildRemoteRollbackScript, buildRemoteAtomicApplyScript } = require('./code/writes.js');
const { applyEditsToContent, diffForbiddenHits, summarizeFindingDelta } = require('./code/edits.js');
const { runPreflightAnalysis } = require('./code/preflight.js');
const actionFrames = require('./code/action-frames.js');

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
    const rollbackWarnings = [];

    if (mode === 'local') {
      const fs = (safeCtx && safeCtx.fs) || fsDefault;
      if (!fs.existsSync(validatedBackup) || !fs.statSync(validatedBackup).isFile()) {
        throw common.makeError(`备份文件不存在：${validatedBackup}`, 'BACKUP_NOT_FOUND', 404);
      }
      if (input.expectedCurrentHash) {
        const liveCurrentHash = common.sha256(fs.readFileSync(pathCheck.normalized));
        if (liveCurrentHash !== input.expectedCurrentHash) {
          throw common.makeError(
            `自动回滚写入前检测到目标文件已被外部修改（预期 ${String(input.expectedCurrentHash).slice(0, 12)}，实际 ${liveCurrentHash.slice(0, 12)}），已中止回滚覆盖并保留备份`,
            'POST_WRITE_HASH_MISMATCH',
            409,
            {
              expectedHash: input.expectedCurrentHash,
              actualHash: liveCurrentHash,
              backupPath: validatedBackup,
              committed: true
            }
          );
        }
      }
      const backupBuf = fs.readFileSync(validatedBackup);
      const expectedRestoredHash = common.sha256(backupBuf);
      const writeMeta = atomicLocalWrite(fs, pathCheck.normalized, backupBuf, {
        expectedCurrentHash: input.expectedCurrentHash || null
      }) || {};
      if (writeMeta.modeWarning) {
        rollbackWarnings.push(writeMeta.modeWarning);
      }
      restoredHash = common.sha256(fs.readFileSync(pathCheck.normalized));
      if (writeMeta.identityMismatch || restoredHash !== expectedRestoredHash) {
        throw common.makeError(
          `回滚落盘后目标文件与备份内容不一致（预期 ${expectedRestoredHash.slice(0, 12)}，实际 ${restoredHash.slice(0, 12)}）`,
          'POST_WRITE_HASH_MISMATCH',
          409,
          { expectedHash: expectedRestoredHash, actualHash: restoredHash, backupPath: validatedBackup, committed: true }
        );
      }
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
      warnings: rollbackWarnings,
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
  const preflight = await runPreflightAnalysis(safeCtx, mode, pathCheck.ext, patchedContent, pathCheck.normalized, pythonBin);
  const preflightSyntax = preflight.syntax;
  const afterActionAnalysis = preflight.actionAnalysis;
  const afterMotionRisk = common.scanMotionRisk(patchedContent);
  if (afterActionAnalysis && afterActionAnalysis.hasActionCalls) {
    afterMotionRisk.involvesMotion = true;
  }
  const newForbiddenHits = diffForbiddenHits(inspectBefore.motionRisk, afterMotionRisk);
  const newActionBlocking = actionFrames.diffNewActionBlocking(inspectBefore.actionAnalysis, afterActionAnalysis);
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
  if (newActionBlocking.length) {
    preflightWarnings.push(`补丁新增危险动作帧错误：${newActionBlocking.map((h) => h.message).join('；')}`);
  }

  if (operation === 'preview') {
    const blockedStatus = newForbiddenHits.length > 0
      ? 'blocked_forbidden'
      : (preflightSyntax && preflightSyntax.ok !== true
        ? 'blocked_syntax'
        : (newActionBlocking.length > 0 ? 'blocked_motion_limit' : 'ready'));
    const out = {
      ok: true,
      operation: 'preview',
      status: blockedStatus,
      canApply: blockedStatus === 'ready',
      mode,
      targetPath: pathCheck.normalized,
      baseHash: inspectBefore.baseHash,
      proposedHash,
      candidateBackupPath,
      reason: String(input.reason || '').trim(),
      diff,
      preflightSyntax,
      actionAnalysis: afterActionAnalysis,
      newActionBlocking,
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
  if (newActionBlocking.length > 0) {
    throw common.makeError(
      `补丁新增越界或非法动作帧，已阻止写入：${newActionBlocking.map((h) => h.message).join('；')}`,
      'UNSAFE_ACTION_PATCH',
      422,
      { newActionBlocking }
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
  let newHash = null;
  let localWriteMeta = null;

  if (mode === 'local') {
    const fs = (safeCtx && safeCtx.fs) || fsDefault;
    // 写入前以原始字节复核编码与哈希，防止非 UTF-8 文件被破坏及降低 TOCTOU 窗口
    const liveBuf = fs.readFileSync(pathCheck.normalized);
    const liveContent = liveBuf.toString('utf8');
    if (Buffer.compare(Buffer.from(liveContent, 'utf8'), liveBuf) !== 0) {
      throw common.makeError(
        '目标文件包含非 UTF-8 字节序列（如 GBK 编码），为防止破坏原文件编码已拒绝自动写入；请先转换为 UTF-8 后重试',
        'NON_UTF8_FILE',
        422
      );
    }
    if (common.sha256(liveBuf) !== input.expectedBaseHash) {
      throw common.makeError('目标文件在写入前已被外部修改，已中止应用', 'HASH_MISMATCH', 409);
    }
    fs.mkdirSync(path.dirname(actualBackupPath), { recursive: true });
    if (fs.existsSync(actualBackupPath)) {
      const existingBakBuf = fs.readFileSync(actualBackupPath);
      if (Buffer.compare(existingBakBuf, liveBuf) !== 0) {
        const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
        actualBackupPath = actualBackupPath.replace(/\.bak$/, `.${suffix}.bak`);
        fs.writeFileSync(actualBackupPath, liveBuf, { flag: 'wx' });
      }
    } else {
      fs.writeFileSync(actualBackupPath, liveBuf, { flag: 'wx' });
    }
    localWriteMeta = atomicLocalWrite(fs, pathCheck.normalized, patchedContent) || {};
    if (localWriteMeta.modeWarning) {
      preflightWarnings.push(localWriteMeta.modeWarning);
    }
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

  // 写入已提交：此后任何读回、哈希校验或静态复测异常都必须携带 backupPath 与 committed 标记，确保调用方登记备份
  let inspectAfter;
  let delta;
  let verificationStatus = 'static_verified';
  let autoRolledBack = false;
  try {
    if (mode === 'local') {
      const fs = (safeCtx && safeCtx.fs) || fsDefault;
      newHash = common.sha256(fs.readFileSync(pathCheck.normalized));
      if ((localWriteMeta && localWriteMeta.identityMismatch) || newHash !== proposedHash) {
        throw common.makeError(
          `补丁落盘后目标文件内容与预期哈希不一致（预期 ${proposedHash.slice(0, 12)}，实际 ${newHash.slice(0, 12)}），备份已保留于 ${actualBackupPath}`,
          'POST_WRITE_HASH_MISMATCH',
          409,
          {
            expectedHash: proposedHash,
            actualHash: newHash,
            backupPath: actualBackupPath,
            baseHash: inspectBefore.baseHash,
            targetPath: pathCheck.normalized,
            identityMismatch: Boolean(localWriteMeta && localWriteMeta.identityMismatch),
            committed: true
          }
        );
      }
    }

    // 写入后立刻静态复测
    inspectAfter = await codeInspect.run(safeCtx, {
      targetPath: pathCheck.normalized,
      mode,
      allowedRoots: pathCheck.allowedRoots,
      pythonBin
    });
    const postInspectHash = mode === 'local'
      ? common.sha256(((safeCtx && safeCtx.fs) || fsDefault).readFileSync(pathCheck.normalized))
      : inspectAfter.baseHash;
    if ((inspectAfter.baseHash && newHash && inspectAfter.baseHash !== newHash) ||
        (postInspectHash && newHash && postInspectHash !== newHash)) {
      const observedHash = (postInspectHash && postInspectHash !== newHash) ? postInspectHash : inspectAfter.baseHash;
      throw common.makeError(
        `静态复测期间目标文件已被外部修改（提交哈希 ${newHash.slice(0, 12)}，当前哈希 ${observedHash.slice(0, 12)}），已中止复测结论与自动回滚并保留备份`,
        'POST_WRITE_HASH_MISMATCH',
        409,
        {
          expectedHash: newHash,
          actualHash: observedHash,
          backupPath: actualBackupPath,
          baseHash: inspectBefore.baseHash,
          targetPath: pathCheck.normalized,
          committed: true
        }
      );
    }
    delta = summarizeFindingDelta(inspectBefore.findings, inspectAfter.findings);

    if (inspectAfter.syntax.ok === false || delta.afterBlockingCount > 0) {
      verificationStatus = 'static_failed';
    } else if (inspectAfter.motionRisk.involvesMotion) {
      verificationStatus = 'partial_motion_unverified';
    }

    if (verificationStatus === 'static_failed' && input.autoRollbackOnVerifyFail === true) {
      await run(safeCtx, {
        operation: 'rollback',
        targetPath: pathCheck.normalized,
        backupPath: actualBackupPath,
        expectedCurrentHash: mode === 'local' ? newHash : undefined,
        mode,
        allowedRoots: pathCheck.allowedRoots,
        confirm: true,
        pythonBin
      });
      autoRolledBack = true;
    }
  } catch (postErr) {
    if (postErr && typeof postErr === 'object') {
      postErr.extra = {
        ...(postErr.extra || {}),
        backupPath: actualBackupPath,
        baseHash: inspectBefore.baseHash,
        targetPath: pathCheck.normalized,
        actualHash: (postErr.extra && postErr.extra.actualHash !== undefined) ? postErr.extra.actualHash : newHash,
        committed: true
      };
    }
    throw postErr;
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
