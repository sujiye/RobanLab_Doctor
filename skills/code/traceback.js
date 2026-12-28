'use strict';

/* -------------------------- Traceback Parser --------------------------- */

function parseTraceback(rawText, targetBasename = '') {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const frames = [];
  const frameRe = /^\s*File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?$/;

  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(frameRe);
    if (m) {
      const codeLine = lines[i + 1] && !lines[i + 1].trim().startsWith('File ') ? lines[i + 1].trim() : '';
      frames.push({
        file: m[1],
        line: Number(m[2]),
        func: m[3] ? m[3].trim() : null,
        code: codeLine,
        matchesTarget: Boolean(targetBasename && m[1].replace(/\\/g, '/').endsWith(`/${targetBasename}`) || m[1] === targetBasename)
      });
    }
  }

  let errorType = null;
  let errorMessage = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const errMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning))(?::\s*(.*))?$/);
    if (errMatch) {
      errorType = errMatch[1];
      errorMessage = errMatch[2] || '';
      break;
    }
  }

  return {
    hasTraceback: frames.length > 0 || Boolean(errorType),
    errorType,
    errorMessage,
    frames,
    tail: lines.slice(-20).join('\n')
  };
}

module.exports = { parseTraceback };
