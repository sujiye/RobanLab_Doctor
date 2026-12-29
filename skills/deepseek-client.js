'use strict';
const common = require('./code-common.js');
const knowledgeEngine = require('./knowledge-engine.js');

const DEFAULT_TIMEOUT_MS = 90000;
/* --------------------------- Manual & KB Search ------------------------ */

function searchManualsLocal(query, opts = {}) {
  return knowledgeEngine.searchManuals(query, {
    doc: opts.doc || '',
    limit: opts.limit || 6,
    includeProjectDocs: opts.includeProjectDocs,
    includeQuickIndex: opts.includeQuickIndex,
    includeSourceDigests: opts.includeSourceDigests,
    caller: opts.caller || 'searchManualsLocal',
    domain: opts.domain,
    kbDir: opts.kbDir,
    usageFile: opts.usageFile,
    recordTelemetry: opts.recordTelemetry
  });
}

function searchKbLocal(query, opts = {}) {
  return knowledgeEngine.searchKbCases(query, {
    limit: opts.limit || 5,
    caller: opts.caller || 'searchKbLocal',
    domain: opts.domain,
    kbDir: opts.kbDir,
    usageFile: opts.usageFile,
    recordTelemetry: opts.recordTelemetry
  });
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
  const sessionId = String(merged.sessionId || '').slice(0, 120);

  return { apiKey, baseUrl, protocol, model, timeoutMs, sessionId };
}

/**
 * OpenCode Console / Go 网关强制要求稳定的 x-opencode-session 头（与 client/model.js 一致）。
 * 只对 opencode.ai 域名附带；DeepSeek 官方 / Anthropic 官方端点不受影响。
 */
const OPENCODE_FALLBACK_SESSION = `ses_robanlab_${Math.random().toString(36).slice(2, 12)}`;

function opencodeSessionHeaders(baseUrl, sessionId) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (!(host === 'opencode.ai' || host.endsWith('.opencode.ai'))) return {};
    const cleaned = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
    const token = cleaned
      ? (cleaned.startsWith('ses_') ? cleaned : `ses_${cleaned}`)
      : OPENCODE_FALLBACK_SESSION;
    return { 'x-opencode-session': token };
  } catch (_) {
    return {};
  }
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
    const providerHeaders = {
      'user-agent': 'RobanLabConsole/1.0',
      ...opencodeSessionHeaders(config.baseUrl, config.sessionId)
    };
    const hasTools = Array.isArray(tools) && tools.length > 0;
    if (config.protocol === 'anthropic') {
      url = anthropicEndpoint(config.baseUrl);
      const isAnthropicHost = /(^|\.)anthropic\.com$/i.test(new URL(url).hostname);
      headers = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(isAnthropicHost ? { 'x-api-key': config.apiKey } : { Authorization: `Bearer ${config.apiKey}` }),
        ...providerHeaders
      };
      payload = {
        model: config.model,
        max_tokens: 2048,
        temperature: 0.1,
        system,
        ...(hasTools ? { tools } : {}),
        ...(hasTools && forceTool ? { tool_choice: { type: 'tool', name: forceTool } } : {}),
        messages: conversation
      };
    } else {
      url = openaiEndpoint(config.baseUrl);
      headers = {
        'content-type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        ...providerHeaders
      };
      payload = {
        model: config.model,
        max_tokens: 2048,
        temperature: 0.1,
        ...(hasTools ? {
          tools: toOpenAiTools(tools),
          tool_choice: forceTool ? { type: 'function', function: { name: forceTool } } : 'auto'
        } : {}),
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

module.exports = { searchManualsLocal, searchKbLocal, detectProtocol, resolveLlmConfig, callDeepSeekTurn, numberLines, opencodeSessionHeaders };
