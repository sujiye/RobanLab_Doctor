'use strict';

const CLIENT_USER_AGENT = 'RobanLabConsole/1.0';
// OpenCode Go 要求每个请求携带稳定的 x-opencode-session；无会话时使用进程级回退值。
const SESSION_FALLBACK = `ses_robanlab_${Math.random().toString(36).slice(2, 12)}`;

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/\u0000/g, '').slice(0, max);
}

function normalizeBaseUrl(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) throw httpError(400, '模型 Base URL 不能为空');
  if (text.length > 500) throw httpError(400, '模型 Base URL 过长');
  let url;
  try {
    url = new URL(text);
  } catch (_) {
    throw httpError(400, '模型 Base URL 不是合法 URL');
  }
  if (url.username || url.password) throw httpError(400, '模型 Base URL 不能包含用户名或密码');
  if (url.search || url.hash) throw httpError(400, '模型 Base URL 不能包含查询参数或锚点');
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw httpError(400, '模型 Base URL 必须使用 HTTPS（仅 localhost 可用 HTTP）');
  }
  // DeepSeek 的 Anthropic 兼容端点在 /anthropic 下；只填域名会请求
  // https://api.deepseek.com/v1/messages 并得到误导性的 404。
  if (url.hostname.toLowerCase() === 'api.deepseek.com' && (!url.pathname || url.pathname === '/')) {
    url.pathname = '/anthropic';
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

function messagesEndpoint(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(base)) return base;
  if (/\/v1$/i.test(base)) return `${base}/messages`;
  return `${base}/v1/messages`;
}

function authStyleFor(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return /(^|\.)anthropic\.com$/.test(host) ? 'x-api-key' : 'bearer';
  } catch (_) {
    return 'bearer';
  }
}

function isAsciiToken(value) {
  // HTTP header 只能承载可见 ASCII；中文/全角字符会让 fetch 抛出 ByteString 错误。
  return /^[\x21-\x7E]+$/.test(String(value || ''));
}

function buildHeaders(style, key, extra = {}) {
  if (!isAsciiToken(key)) {
    throw httpError(400, 'API Key 只能包含可见 ASCII 字符（英文、数字、符号）；请重新复制密钥。', 'INVALID_API_KEY');
  }
  const headers = {
    'anthropic-version': '2023-06-01',
    'content-type': 'application/json',
    'user-agent': CLIENT_USER_AGENT,
    ...extra
  };
  if (style === 'x-api-key') headers['x-api-key'] = key;
  else headers.Authorization = `Bearer ${key}`;
  return headers;
}

/// OpenCode Console / Go 网关要求稳定的会话 ID（Go 强制要求）。
/// 只对 opencode.ai 的端点附带该头，其它服务商不受影响。
function opencodeSessionHeaders(baseUrl, sessionId) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (!(host === 'opencode.ai' || host.endsWith('.opencode.ai'))) return {};
    const cleaned = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
    const token = cleaned
      ? (cleaned.startsWith('ses_') ? cleaned : `ses_${cleaned}`)
      : SESSION_FALLBACK;
    return { 'x-opencode-session': token };
  } catch (_) {
    return {};
  }
}

function providerLabel(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes('deepseek')) return 'DeepSeek';
    if (host.includes('anthropic')) return 'Claude';
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return '本地模型';
    return host;
  } catch (_) {
    return '模型';
  }
}

function endpointHint(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'api.deepseek.com' || host.endsWith('.deepseek.com')) {
      return 'DeepSeek 的 Anthropic 兼容 Base URL 应为 https://api.deepseek.com/anthropic（不要只填 https://api.deepseek.com）。';
    }
  } catch (_) { /* fall through */ }
  return '请检查 Base URL 是否包含服务商要求的路径（例如 /anthropic 或 /v1），以及模型名是否正确。';
}

function makeAbort(parentSignal, timeoutMs, message) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort(new Error(message || '模型请求超时'));
    } catch (_) {
      controller.abort();
    }
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => {
    try { controller.abort(); } catch (_) { /* ignore */ }
  };
  if (parentSignal) {
    if (parentSignal.aborted) onAbort();
    else parentSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
    }
  };
}

async function readErrorBody(response, key, hint) {
  let text = '';
  try {
    text = await response.text();
  } catch (_) { /* ignore */ }
  let message = text;
  try {
    const data = JSON.parse(text);
    message = (data && data.error && (data.error.message || data.error)) || data.message || text;
  } catch (_) { /* use text */ }
  message = String(message || '').slice(0, 700);
  if (key) message = message.split(key).join('[REDACTED]');
  if (response.status === 404 && hint) {
    message = `${message || 'Not Found'}。${hint}`;
  }
  return message || `模型接口返回 HTTP ${response.status}`;
}

function jsonPreview(value, max) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (_) {
    text = String(value);
  }
  return cleanText(text, max);
}

module.exports = {
  httpError, cleanText, jsonPreview, isAsciiToken, messagesEndpoint, authStyleFor,
  opencodeSessionHeaders, makeAbort, buildHeaders, readErrorBody, endpointHint,
  providerLabel, normalizeBaseUrl
};
