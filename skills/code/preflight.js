'use strict';

const codeInspect = require('../code-inspect.js');
const sshRun = require('../ssh-run.js');
const actionFrames = require('./action-frames.js');

async function runRemotePythonAnalyze(ctx, source, targetPath, pythonBin) {
  const srcB64 = Buffer.from(source, 'utf8').toString('base64');
  const script = codeInspect.buildRemotePythonExecBlock('analyze', [
    `export ROBAN_SCRIPT_PATH=${sshRun.shQuote(targetPath)}`,
    `export SRC_B64=${sshRun.shQuote(srcB64)}`,
    `PREFERRED_PY=${sshRun.shQuote(pythonBin || '')}`
  ]);

  const exec = ctx.sshRun || sshRun;
  const res = await exec.run(ctx, { command: 'bash -s', input: script, timeoutMs: 20000 });
  if (res.code !== 0) {
    return {
      syntax: { ok: null, errorType: 'RemoteSyntaxCheckError', line: null, message: (res.stderr || '').slice(0, 200) },
      actionAnalysis: actionFrames.analyzeActionFrames(null)
    };
  }
  try {
    const parsed = JSON.parse(String(res.stdout || '').trim());
    return {
      syntax: parsed.syntax || { ok: null, message: '未返回语法状态' },
      actionAnalysis: actionFrames.analyzeActionFrames(parsed)
    };
  } catch (err) {
    return {
      syntax: { ok: null, errorType: 'ParseError', line: null, message: err.message },
      actionAnalysis: actionFrames.analyzeActionFrames(null)
    };
  }
}

async function runPreflightAnalysis(ctx, mode, ext, patchedContent, targetPath, pythonBin) {
  if (ext === '.py') {
    if (mode === 'local') {
      const analysis = codeInspect.runLocalPythonAnalysis(patchedContent, targetPath, pythonBin);
      return {
        syntax: analysis.syntax,
        actionAnalysis: actionFrames.analyzeActionFrames(analysis)
      };
    }
    return runRemotePythonAnalyze(ctx, patchedContent, targetPath, pythonBin);
  }
  if (ext === '.json') {
    try {
      JSON.parse(patchedContent);
      return {
        syntax: { ok: true, errorType: null, line: null, offset: null, message: null, text: null },
        actionAnalysis: actionFrames.analyzeActionFrames(null)
      };
    } catch (err) {
      return {
        syntax: { ok: false, errorType: 'JSONSyntaxError', line: null, offset: null, message: err.message, text: null },
        actionAnalysis: actionFrames.analyzeActionFrames(null)
      };
    }
  }
  return {
    syntax: { ok: true, errorType: null, line: null, offset: null, message: null, text: null },
    actionAnalysis: actionFrames.analyzeActionFrames(null)
  };
}

async function runPreflightSyntax(ctx, mode, ext, patchedContent, targetPath, pythonBin) {
  const { syntax } = await runPreflightAnalysis(ctx, mode, ext, patchedContent, targetPath, pythonBin);
  return syntax;
}

module.exports = { runPreflightSyntax, runPreflightAnalysis };
