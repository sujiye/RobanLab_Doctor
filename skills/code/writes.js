'use strict';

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

module.exports = { atomicLocalWrite, buildRemoteRollbackScript, buildRemoteAtomicApplyScript };
