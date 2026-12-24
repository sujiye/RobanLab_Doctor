'use strict';
const fsDefault = require('fs');
const path = require('path');
const safety = require('./safety.js');
const common = require('./code-common.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const MANUALS_TEXT_DIR = path.join(REPO_ROOT, 'knowledge', 'manuals', 'text');
const KB_CASES_DIR = path.join(REPO_ROOT, 'kb', 'cases');
const PAGE_RE = /^<!--\s*page\s+(\d+)\s*-->$/;
const DEFAULT_TIMEOUT_MS = 90000;
/* --------------------------- Manual & KB Search ------------------------ */

function stripMarkdown(line) {
  return String(line || '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^>\s*/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\d+\.\s+/, '')
    .trim();
}

function searchManualsLocal(query, { doc = '', limit = 6 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { query: '', hits: [] };
  if (!fsDefault.existsSync(MANUALS_TEXT_DIR)) return { query, hits: [] };

  const files = fsDefault.readdirSync(MANUALS_TEXT_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort();
  const maxHits = Math.max(1, Math.min(15, Number(limit) || 6));
  const hits = [];

  for (const file of files) {
    const stem = file.replace(/\.md$/i, '');
    if (doc && !stem.toLowerCase().includes(String(doc).toLowerCase())) continue;
    const lines = fsDefault.readFileSync(path.join(MANUALS_TEXT_DIR, file), 'utf8').split(/\r?\n/);
    let page = null;
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i].trim();
      const pageMatch = raw.match(PAGE_RE);
      if (pageMatch) {
        page = Number(pageMatch[1]);
        continue;
      }
      if (raw.startsWith('```')) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (lines[i].toLowerCase().includes(q)) {
        const lo = Math.max(0, i - 1);
        const hi = Math.min(lines.length, i + 2);
        const snippet = lines.slice(lo, hi)
          .map(stripMarkdown)
          .filter((t) => t && !t.startsWith('<!--') && t !== '---')
          .join(' ')
          .slice(0, 360);
        hits.push({ doc: stem, page, line: i + 1, snippet: safety.redactIps(snippet) });
        if (hits.length >= maxHits) return { query, hits };
      }
    }
  }
  return { query, hits };
}

function searchKbLocal(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !fsDefault.existsSync(KB_CASES_DIR)) return { query: q, matches: [] };
  const tokens = q.split(/[\s,，。;；/]+/).filter((t) => t.length >= 2);
  const files = fsDefault.readdirSync(KB_CASES_DIR).filter((f) => f.endsWith('.json')).sort();
  const scored = [];
  for (const file of files) {
    try {
      const item = JSON.parse(fsDefault.readFileSync(path.join(KB_CASES_DIR, file), 'utf8'));
      const hay = [
        item.id, item.title, item.component, item.notes,
        ...(item.checkIds || []),
        ...(item.caveats || []),
        ...((item.playbook || []).map((s) => `${s.action || ''} ${s.note || ''}`))
      ].join(' ').toLowerCase();
      let score = hay.includes(q) ? 6 : 0;
      for (const token of tokens) {
        if (hay.includes(token)) score += 2;
      }
      if (score > 0) {
        scored.push({
          score,
          item: safety.redactIps({
            id: item.id,
            title: item.title,
            component: item.component,
            autoRepairable: Boolean(item.autoRepairable),
            degraded: Boolean(item.degraded),
            notes: String(item.notes || '').slice(0, 600),
            caveats: (item.caveats || []).slice(0, 4)
          })
        });
      }
    } catch (_) { /* ignore malformed */ }
  }
  scored.sort((a, b) => b.score - a.score);
  return { query, matches: scored.slice(0, 5).map((s) => s.item) };
}

/* --------------------- Dual-Protocol DeepSeek Client ------------------- */

function detectProtocol(baseUrl, explicitProtocol) {
  if (explicitProtocol === 'anthropic' || explicitProtocol === 'openai') return explicitProtocol;
  const raw = String(baseUrl || '').toLowerCase();
  if (raw.includes('/anthropic') || raw.includes('anthropic.com') || /\/v1\/messages$/.test(raw)) {
    return 'anthropic';
  }
  return 'openai';
}

function resolveLlmConfig(inputLlm = {}, ctxLlm = {}) {
  const merged = { ...(ctxLlm || {}), ...(inputLlm || {}) };
  const apiKey = String(
    merged.apiKey ||
    process.env.ROBAN_MODEL_API_KEY ||
    process.env.DEEPSEEK_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.api_key ||
    ''
  ).trim();

  const defaultBase = process.env.DEEPSEEK_API_KEY && !process.env.ROBAN_MODEL_BASE_URL && !process.env.ANTHROPIC_BASE_URL
    ? 'https://api.deepseek.com/v1'
    : (process.env.ROBAN_MODEL_BASE_URL || process.env.ANTHROPIC_BASE_URL || 'https://api.deepseek.com/anthropic');
  const baseUrl = String(merged.baseUrl || defaultBase).trim().replace(/\/+$/, '');
  const protocol = detectProtocol(baseUrl, merged.protocol);
  const defaultModel = protocol === 'openai'
    ? (process.env.ROBAN_MODEL || process.env.DEEPSEEK_MODEL || 'deepseek-chat')
    : (process.env.ROBAN_MODEL || process.env.ANTHROPIC_MODEL || 'deepseek-flash[1m]');
  const model = String(merged.model || defaultModel).trim();
  const timeoutMs = Number(merged.timeoutMs || DEFAULT_TIMEOUT_MS);

  return { apiKey, baseUrl, protocol, model, timeoutMs };
}

function anthropicEndpoint(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(base)) return base;
  if (/\/v1$/i.test(base)) return `${base}/messages`;
  return `${base}/v1/messages`;
}

function openaiEndpoint(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v1$/i.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

function toOpenAiMessages(systemPrompt, conversation) {
  const out = [{ role: 'system', content: systemPrompt }];
  for (const msg of conversation) {
    if (msg.role === 'user' && typeof msg.content === 'string') {
      out.push({ role: 'user', content: msg.content });
    } else if (msg.role === 'assistant') {
      const textParts = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const toolCalls = (msg.content || [])
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({
          id: b.id,
          type: 'function',
          function: { name: b.name, arguments: JSON.stringify(b.input || {}) }
        }));
      const entry = { role: 'assistant', content: textParts || null };
      if (toolCalls.length) entry.tool_calls = toolCalls;
      out.push(entry);
    } else if (msg.role === 'user' && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          out.push({
            role: 'tool',
            tool_call_id: block.tool_use_id,
            content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content)
          });
        }
      }
    }
  }
  return out;
}

function toOpenAiTools(tools) {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.input_schema
    }
  }));
}

async function callDeepSeekTurn({ config, system, conversation, tools, forceTool }) {
  if (!config.apiKey) {
    throw common.makeError(
      '未配置 DeepSeek API Key：请先调用 /api/model/config 或设置 ROBAN_MODEL_API_KEY / DEEPSEEK_API_KEY',
      'MODEL_NOT_CONFIGURED',
      428
    );
  }
  if (!/^[\x21-\x7E]+$/.test(config.apiKey)) {
    throw common.makeError('API Key 格式非法（包含非可见 ASCII 字符）', 'INVALID_API_KEY', 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  timer.unref?.();

  try {
    let url;
    let headers;
    let payload;
    if (config.protocol === 'anthropic') {
      url = anthropicEndpoint(config.baseUrl);
      const isAnthropicHost = /(^|\.)anthropic\.com$/i.test(new URL(url).hostname);
      headers = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(isAnthropicHost ? { 'x-api-key': config.apiKey } : { Authorization: `Bearer ${config.apiKey}` })
      };
      payload = {
        model: config.model,
        max_tokens: 2048,
        temperature: 0.1,
        system,
        tools,
        ...(forceTool ? { tool_choice: { type: 'tool', name: forceTool } } : {}),
        messages: conversation
      };
    } else {
      url = openaiEndpoint(config.baseUrl);
      headers = {
        'content-type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      };
      payload = {
        model: config.model,
        max_tokens: 2048,
        temperature: 0.1,
        tools: toOpenAiTools(tools),
        tool_choice: forceTool ? { type: 'function', function: { name: forceTool } } : 'auto',
        messages: toOpenAiMessages(system, conversation)
      };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (!res.ok) {
      let errText = '';
      try { errText = await res.text(); } catch (_) { /* ignore */ }
      errText = errText.split(config.apiKey).join('[REDACTED]').slice(0, 500);
      throw common.makeError(
        `DeepSeek 接口返回 HTTP ${res.status}：${errText || res.statusText}`,
        'MODEL_HTTP_ERROR',
        res.status >= 400 && res.status < 500 ? 502 : 502
      );
    }

    const data = await res.json();
    if (config.protocol === 'anthropic') {
      const blocks = Array.isArray(data.content) ? data.content : [];
      return {
        content: blocks.filter((b) => b && (b.type === 'text' || b.type === 'tool_use')),
        stopReason: data.stop_reason || null,
        usage: {
          input_tokens: Number((data.usage && data.usage.input_tokens) || 0),
          output_tokens: Number((data.usage && data.usage.output_tokens) || 0)
        }
      };
    }

    // OpenAI Chat Completions 响应统一规整为内部 content block 格式
    const choice = (data.choices && data.choices[0]) || {};
    const msg = choice.message || {};
    const blocks = [];
    if (msg.content) blocks.push({ type: 'text', text: String(msg.content) });
    for (const tc of msg.tool_calls || []) {
      let parsedArgs = {};
      try {
        parsedArgs = tc.function && tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch (_) {
        parsedArgs = {};
      }
      blocks.push({
        type: 'tool_use',
        id: tc.id || `call_${blocks.length}`,
        name: tc.function ? tc.function.name : '',
        input: parsedArgs
      });
    }
    return {
      content: blocks,
      stopReason: choice.finish_reason === 'tool_calls' ? 'tool_use' : (choice.finish_reason || 'end_turn'),
      usage: {
        input_tokens: Number((data.usage && data.usage.prompt_tokens) || 0),
        output_tokens: Number((data.usage && data.usage.completion_tokens) || 0)
      }
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw common.makeError(`DeepSeek 调用超时（${config.timeoutMs}ms）`, 'MODEL_TIMEOUT', 504);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------- Prompt Builder -------------------------- */

function numberLines(content, maxChars = 6000) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const numbered = lines.map((line, i) => `${String(i + 1).padStart(4, ' ')} | ${line}`).join('\n');
  if (numbered.length <= maxChars) return { text: numbered, truncated: false };
  return { text: numbered.slice(0, maxChars) + '\n... (已截断)', truncated: true };
}

module.exports = { searchManualsLocal, searchKbLocal, detectProtocol, resolveLlmConfig, callDeepSeekTurn, numberLines };
