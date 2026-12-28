'use strict';

/* ----------------- DeepSeek DSML 工具调用兜底解析 -----------------
 * 网关偶尔把模型的多工具调用以 DeepSeek DSML 标记原样放进 text 内容
 * （形如 "< | DSML | calls> < | DSML | invoke name=\"...\"> ..."），而不是
 * Anthropic tool_use 块。若把它当普通文本，Agent 会在调查中途停住。
 * 这里在流式输出时屏蔽 DSML 片段，并在流结束后恢复成 tool_use 继续循环。
 */
// 网关可能下发的 DSML 标记（实测常见形态：<｜｜DSML｜｜ calls>，即 DSML 两侧各有 0~2 个竖线/全角竖线，
// 标签名与参数前可能带空格；兼容 <｜DSML｜calls>、<|DSML|calls> 等变体）。
const DSML_TAG_SOURCE = '<\\s*(\\/?)\\s*[|｜]*\\s*DSML\\s*[|｜]*\\s*(function_calls|calls|invoke|parameter)\\b([^>]*)>';
const DSML_OPEN_RE = /<\s*[|｜]*\s*DSML\s*[|｜]*\s*(?:function_)?calls\b[^>]*>/i;
const DSML_CLOSE_RE = /<\s*\/\s*[|｜]*\s*DSML\s*[|｜]*\s*(?:function_)?calls\s*>/i;
const DSML_OPEN_TOKENS = [
  '<|dsml|calls>', '<|dsml|function_calls>', '<｜dsml｜calls>', '<｜dsml｜function_calls>',
  '<||dsml||calls>', '<||dsml||function_calls>', '<｜｜dsml｜｜calls>', '<｜｜dsml｜｜function_calls>'
];

function dsmlAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(raw || '')))) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

/**
 * 从一段文本里解析 DSML 工具调用并返回去掉 DSML 片段后的文本。
 * 兼容 <|DSML|calls>、<｜DSML｜calls>（DeepSeek 特殊 token 的常见渲染形式）以及
 * 标签前后/斜杠周围带空格的变体；参数 string="true" 保持字符串，其余尝试 JSON 解析。
 */
function parseDsmlToolCalls(text) {
  const source = String(text == null ? '' : text);
  if (!/DSML/i.test(source)) return { found: false, text: source, calls: [] };
  const tagRe = new RegExp(DSML_TAG_SOURCE, 'gi');
  let m;
  let firstOpen = -1;
  let regionEnd = -1;
  let inCalls = false;
  let current = null;
  let param = null;
  const calls = [];
  while ((m = tagRe.exec(source))) {
    const closing = m[1] === '/';
    const name = m[2].toLowerCase().replace(/^function_/, '');
    const attrs = dsmlAttrs(m[3]);
    if (name === 'calls') {
      if (!closing) {
        if (!inCalls) {
          inCalls = true;
          if (firstOpen < 0) firstOpen = m.index;
        }
      } else if (inCalls) {
        inCalls = false;
        regionEnd = m.index + m[0].length;
      }
      continue;
    }
    if (!inCalls) continue;
    if (name === 'invoke') {
      if (!closing) {
        current = { name: String(attrs.name || '').trim(), input: {}, closed: false };
        param = null;
      } else if (current) {
        current.closed = true;
        if (current.name) {
          calls.push({ name: current.name, input: current.input });
        }
        current = null;
        param = null;
      }
    } else if (name === 'parameter') {
      if (!closing) {
        if (current && attrs.name) {
          param = {
            name: String(attrs.name),
            isString: String(attrs.string || '').toLowerCase() === 'true',
            start: m.index + m[0].length
          };
        }
      } else if (current && param) {
        let rawVal = source.slice(param.start, m.index);
        if (rawVal.startsWith('\n')) rawVal = rawVal.slice(1);
        if (rawVal.endsWith('\n')) rawVal = rawVal.slice(0, -1);
        let value = rawVal;
        if (!param.isString) {
          const trimmed = rawVal.trim();
          if (trimmed) {
            try { value = JSON.parse(trimmed); } catch (_) { value = rawVal; }
          }
        }
        current.input[param.name] = value;
        param = null;
      }
    }
  }
  if (firstOpen < 0) return { found: false, text: source, calls: [] };
  const end = regionEnd > firstOpen ? regionEnd : source.length;
  return {
    found: true,
    text: source.slice(0, firstOpen) + source.slice(end),
    calls
  };
}

function holdBackPartialDsml(text) {
  const value = String(text == null ? '' : text);
  const idx = value.lastIndexOf('<');
  if (idx < 0) return value;
  const suffix = value.slice(idx);
  if (suffix.length > 48) return value;
  const compact = suffix.replace(/\s+/g, '').toLowerCase();
  if (!compact || !compact.startsWith('<')) return value;
  if (DSML_OPEN_TOKENS.some((token) => token.startsWith(compact))) return value.slice(0, idx);
  return value;
}

/** 流式安全文本：去掉完整 DSML 块，并扣住尚未闭合/尚未收全的 DSML 起始标记。 */
function cleanStreamText(raw) {
  let out = '';
  let rest = String(raw == null ? '' : raw);
  while (rest) {
    const open = DSML_OPEN_RE.exec(rest);
    if (!open) {
      out += rest;
      rest = '';
      break;
    }
    out += rest.slice(0, open.index);
    const afterOpen = rest.slice(open.index + open[0].length);
    const close = DSML_CLOSE_RE.exec(afterOpen);
    if (!close) {
      // DSML 块尚未闭合：后续内容全部扣住，等流结束后统一解析
      return holdBackPartialDsml(out);
    }
    rest = afterOpen.slice(close.index + close[0].length);
  }
  return holdBackPartialDsml(out);
}

/** 把 content 中 text 块里的 DSML 工具调用恢复成 tool_use 块。 */
function recoverDsmlInContent(content) {
  const texts = (content || []).filter((block) => block && block.type === 'text' && typeof block.text === 'string');
  if (!texts.length) return { content, calls: [] };
  const joined = texts.map((block) => block.text).join('');
  const parsed = parseDsmlToolCalls(joined);
  if (!parsed.found) return { content, calls: [] };
  const out = [];
  let insertedText = false;
  for (const block of content) {
    if (block && block.type === 'text') {
      if (!insertedText) {
        if (parsed.text) out.push({ type: 'text', text: parsed.text });
        insertedText = true;
      }
    } else {
      out.push(block);
    }
  }
  const stamp = Date.now().toString(36);
  const calls = parsed.calls.map((call, index) => ({
    type: 'tool_use',
    id: `dsml_${stamp}_${index}`,
    name: call.name,
    input: call.input && typeof call.input === 'object' ? call.input : {}
  }));
  out.push(...calls);
  return { content: out, calls };
}

module.exports = { cleanStreamText, recoverDsmlInContent, parseDsmlToolCalls };
