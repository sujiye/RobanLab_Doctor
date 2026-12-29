'use strict';

const crypto = require('crypto');
const codeInspect = require('../code-inspect.js');
const sshRun = require('../ssh-run.js');
const path = require('path');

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

function sameFileIdentity(a, b) {
  if (!a || !b) return false;
  if (typeof a.ino !== 'number' || typeof b.ino !== 'number' || a.ino === 0 || b.ino === 0) {
    return false;
  }
  if (a.ino !== b.ino) return false;
  if (typeof a.dev === 'number' && typeof b.dev === 'number' && a.dev !== b.dev) return false;
  return true;
}

function isSafeSingleRegularFile(st) {
  if (!st) return false;
  if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) return false;
  if (typeof st.isFile === 'function' && !st.isFile()) return false;
  if (typeof st.nlink === 'number' && st.nlink > 1) return false;
  return true;
}

function atomicLocalWrite(fs, targetPath, content, options = {}) {
  const dir = path.dirname(targetPath);
  const nonce = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.roban-patch-${process.pid}-${Date.now()}-${nonce}.tmp`);
  const statFn = typeof fs.lstatSync === 'function' ? fs.lstatSync.bind(fs) : fs.statSync.bind(fs);
  const expectedCurrentHash = options && options.expectedCurrentHash ? String(options.expectedCurrentHash) : null;
  let beforeStat = null;
  let fileMode = null;
  try {
    beforeStat = statFn(targetPath);
    fileMode = beforeStat && typeof beforeStat.mode === 'number' ? beforeStat.mode : null;
  } catch (_) { /* target may not exist yet */ }

  let tmpOwned = false;
  let tmpStat = null;
  let clearedReadOnly = false;
  let renamed = false;

  const verifyBeforeRename = () => {
    if (!expectedCurrentHash) return;
    const curBuf = fs.readFileSync(targetPath);
    const curHash = crypto.createHash('sha256').update(curBuf).digest('hex');
    if (curHash !== expectedCurrentHash) {
      const err = new Error(
        `写入替换前检测到目标文件已被外部修改（预期 ${expectedCurrentHash.slice(0, 12)}，实际 ${curHash.slice(0, 12)}），已中止覆盖`
      );
      err.code = 'POST_WRITE_HASH_MISMATCH';
      err.statusCode = 409;
      err.extra = { expectedHash: expectedCurrentHash, actualHash: curHash, committed: true };
      throw err;
    }
  };

  try {
    if (typeof fs.openSync === 'function' && typeof fs.closeSync === 'function') {
      const fd = fs.openSync(tmpPath, 'wx');
      tmpOwned = true;
      try {
        if (fileMode != null && process.platform !== 'win32') {
          if (typeof fs.fchmodSync === 'function') {
            fs.fchmodSync(fd, fileMode);
          } else if (typeof fs.chmodSync === 'function') {
            fs.chmodSync(tmpPath, fileMode);
          }
        }
        if (Buffer.isBuffer(content)) {
          fs.writeFileSync(fd, content);
        } else {
          fs.writeFileSync(fd, content, 'utf8');
        }
        if (typeof fs.fstatSync === 'function') {
          try { tmpStat = fs.fstatSync(fd); } catch (_) { tmpStat = null; }
        }
      } finally {
        fs.closeSync(fd);
      }
    } else {
      try {
        fs.writeFileSync(tmpPath, content, Buffer.isBuffer(content) ? { flag: 'wx' } : { encoding: 'utf8', flag: 'wx' });
        tmpOwned = true;
      } catch (writeErr) {
        if (!writeErr || writeErr.code !== 'EEXIST') {
          tmpOwned = true;
        }
        throw writeErr;
      }
      if (fileMode != null && process.platform !== 'win32' && typeof fs.chmodSync === 'function') {
        fs.chmodSync(tmpPath, fileMode);
      }
      try { tmpStat = statFn(tmpPath); } catch (_) { tmpStat = null; }
    }

    const wasWinReadOnly = process.platform === 'win32' && fileMode != null && (fileMode & 0o200) === 0;
    try {
      verifyBeforeRename();
      fs.renameSync(tmpPath, targetPath);
      renamed = true;
      tmpOwned = false;
    } catch (renameErr) {
      if (!wasWinReadOnly || (renameErr.code !== 'EPERM' && renameErr.code !== 'EACCES') ||
          typeof fs.chmodSync !== 'function') {
        throw renameErr;
      }
      const liveStat = statFn(targetPath);
      if (!isSafeSingleRegularFile(beforeStat) || !isSafeSingleRegularFile(liveStat) ||
          !sameFileIdentity(beforeStat, liveStat)) {
        throw renameErr;
      }
      fs.chmodSync(targetPath, fileMode | 0o200);
      clearedReadOnly = true;
      verifyBeforeRename();
      fs.renameSync(tmpPath, targetPath);
      renamed = true;
      tmpOwned = false;
    }

    let modeRestored = !wasWinReadOnly;
    let modeWarning = null;
    let identityMismatch = false;

    if (wasWinReadOnly && typeof fs.chmodSync === 'function') {
      try {
        if (!tmpStat) {
          modeRestored = false;
          modeWarning = '补丁内容已写入，但无法确认临时文件身份，已跳过只读权限恢复。';
        } else {
          const postStat = statFn(targetPath);
          if (!isSafeSingleRegularFile(postStat) || !sameFileIdentity(tmpStat, postStat)) {
            identityMismatch = true;
            modeRestored = false;
            modeWarning = '补丁提交后目标文件身份发生变化，已跳过权限恢复。';
          } else {
            fs.chmodSync(targetPath, fileMode);
            modeRestored = true;
          }
        }
      } catch (restoreErr) {
        modeRestored = false;
        modeWarning = `补丁内容已写入，但恢复只读权限失败：${restoreErr && restoreErr.message ? restoreErr.message : String(restoreErr)}`;
      }
    }

    return { modeRestored, modeWarning, identityMismatch };
  } catch (err) {
    if (clearedReadOnly && !renamed && typeof fs.chmodSync === 'function') {
      try {
        const curStat = statFn(targetPath);
        if (isSafeSingleRegularFile(curStat) && sameFileIdentity(beforeStat, curStat)) {
          fs.chmodSync(targetPath, fileMode);
        }
      } catch (_) { /* ignore restore error */ }
    }
    if (tmpOwned && typeof fs.unlinkSync === 'function') {
      try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore cleanup error */ }
    }
    throw err;
  }
}

module.exports = { atomicLocalWrite, buildRemoteRollbackScript, buildRemoteAtomicApplyScript };
