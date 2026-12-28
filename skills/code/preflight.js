'use strict';

const codeInspect = require('../code-inspect.js');
const sshRun = require('../ssh-run.js');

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

module.exports = { runPreflightSyntax };
