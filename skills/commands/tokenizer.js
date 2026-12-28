'use strict';

/**
 * 轻量 shell 拆分：按 ; && || | 换行 括号 拆分简单命令（引号内的分隔符不拆）。
 * 同时识别后台执行 & 与命令替换 $(...) / `...`。
 */
function splitShellSegments(command) {
  const text = String(command == null ? '' : command);
  const segments = [];
  const operators = [];
  let buf = '';
  let quote = null;
  let substitution = false;
  let i = 0;
  const push = (op) => {
    const value = buf.trim();
    if (value) {
      segments.push(value);
      operators.push(op || ';');
    }
    buf = '';
  };
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote !== "'" && i + 1 < text.length) {
        buf += ch + text[i + 1];
        i += 2;
        continue;
      }
      buf += ch;
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      buf += ch + text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '#' && (buf === '' || /\s$/.test(buf))) {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '$' && text[i + 1] === '(') substitution = true;
    if (ch === '`') substitution = true;
    if (ch === ';' || ch === '\n') {
      push(';');
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (text[i + 1] === '|') { push('||'); i += 2; } else { push('|'); i += text[i + 1] === '&' ? 2 : 1; }
      continue;
    }
    if (ch === '&') {
      if (text[i + 1] === '&') { push('&&'); i += 2; continue; }
      if (text[i + 1] === '>') { buf += ch; i += 1; continue; }
      if (buf.endsWith('>') || buf.endsWith('<')) { buf += ch; i += 1; continue; }
      push('&');
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      push(';');
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  push('');
  return { segments, operators, substitution };
}

/** 引号感知的简单分词（去掉引号、处理反斜杠转义）。 */
function shellTokens(segment) {
  const text = String(segment || '');
  const out = [];
  let cur = '';
  let has = false;
  let quote = null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote !== "'" && i + 1 < text.length) {
        cur += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) { quote = null; i += 1; continue; }
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; i += 1; continue; }
    if (ch === '\\' && i + 1 < text.length) { cur += text[i + 1]; has = true; i += 2; continue; }
    if (/\s/.test(ch)) {
      if (cur || has) { out.push(cur); cur = ''; has = false; }
      i += 1;
      continue;
    }
    cur += ch;
    has = true;
    i += 1;
  }
  if (cur || has) out.push(cur);
  return out;
}

function stripRedirections(segment) {
  // 返回重定向目标列表，并把重定向片段从命令文本中剔除，避免目标被当成参数。
  const targets = [];
  const cleaned = String(segment || '').replace(
    /(?:^|\s)(?:\d*>>?|\d*>&\d+|&>>?|\d*<<?)\s*([^\s;|&]+)/g,
    (match, target) => {
      if (target && !/^\d+$/.test(target)) targets.push(target);
      return ' ';
    }
  );
  return { cleaned: cleaned.trim(), targets };
}

function baseName(token) {
  const value = String(token || '');
  return value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value;
}

module.exports = { stripRedirections, shellTokens, baseName, splitShellSegments };
