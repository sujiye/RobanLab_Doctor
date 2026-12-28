'use strict';

const {
  isAsciiToken, httpError, messagesEndpoint, authStyleFor, opencodeSessionHeaders,
  makeAbort, buildHeaders, readErrorBody, cleanText, endpointHint, providerLabel
} = require('./protocol.js');
const { cleanStreamText, recoverDsmlInContent } = require('./dsml.js');

const CHAT_TIMEOUT_MS = 120000;
const TEST_TIMEOUT_MS = 30000;

function createTransport({ currentKey, settings }) {
  async function fetchWithAuth({ body, key, baseUrl, sessionId, signal, timeoutMs, timeoutMessage }) {
    if (!isAsciiToken(key)) {
      throw httpError(400, 'API Key 只能包含可见 ASCII 字符（英文、数字、符号），请重新复制密钥。', 'INVALID_API_KEY');
    }
    const endpoint = messagesEndpoint(baseUrl);
    const primary = authStyleFor(baseUrl);
    const styles = [primary, primary === 'bearer' ? 'x-api-key' : 'bearer'];
    const extraHeaders = opencodeSessionHeaders(baseUrl, sessionId);
    let lastError = null;
    for (const style of styles) {
      const guard = makeAbort(signal, timeoutMs, timeoutMessage);
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: buildHeaders(style, key, extraHeaders),
          body: JSON.stringify(body),
          signal: guard.signal
        });
        if ((response.status === 401 || response.status === 403) && style === styles[0]) {
          lastError = httpError(response.status, await readErrorBody(response, key), 'MODEL_AUTH');
          guard.dispose();
          continue;
        }
        return { response, guard };
      } catch (error) {
        guard.dispose();
        if (error && error.name === 'AbortError') {
          throw httpError(408, timeoutMessage || '模型请求超时', 'MODEL_TIMEOUT');
        }
        if (/ByteString|character at index/i.test(error && error.message || '')) {
          throw httpError(400, '模型请求头包含非 ASCII 字符，请检查 API Key。', 'INVALID_API_KEY');
        }
        throw httpError(502, `无法连接模型端点：${cleanText(error.message, 300)}`, 'MODEL_NETWORK');
      }
    }
    throw lastError || httpError(401, '模型鉴权失败', 'MODEL_AUTH');
  }

  async function requestOnce({ messages, system, maxTokens, sessionId, signal, timeoutMs }) {
    const key = currentKey();
    if (!key) throw httpError(428, '模型未配置：请先在客户端填写 API Key', 'MODEL_NOT_CONFIGURED');
    const body = {
      model: settings.model,
      max_tokens: maxTokens || 512,
      system,
      messages
    };
    const { response, guard } = await fetchWithAuth({
      body,
      key,
      baseUrl: settings.baseUrl,
      sessionId,
      signal,
      timeoutMs: timeoutMs || TEST_TIMEOUT_MS,
      timeoutMessage: '模型测试超时'
    });
    try {
      if (!response.ok) {
        throw httpError(response.status, await readErrorBody(response, key, endpointHint(settings.baseUrl)), `MODEL_HTTP_${response.status}`);
      }
      const data = await response.json();
      const content = Array.isArray(data.content) ? data.content : [];
      const text = content.filter((block) => block && block.type === 'text').map((block) => block.text || '').join('');
      const thinking = content.filter((block) => block && block.type === 'thinking').map((block) => block.thinking || '').join('');
      return {
        text,
        thinking,
        stopReason: data.stop_reason || null,
        usage: data.usage || null,
        model: data.model || settings.model
      };
    } finally {
      guard.dispose();
    }
  }

  async function testConnection() {
    const started = Date.now();
    if (!currentKey()) throw httpError(428, '模型未配置：请先填写 API Key', 'MODEL_NOT_CONFIGURED');
    try {
      const result = await requestOnce({
        system: '你是连通性测试助手。只回复：OK',
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 512,
        timeoutMs: TEST_TIMEOUT_MS
      });
      const latencyMs = Date.now() - started;
      const text = (result.text || '').trim();
      settings.lastTest = {
        at: new Date().toISOString(),
        ok: true,
        latencyMs,
        model: result.model,
        note: text.slice(0, 120)
      };
      return {
        ok: true,
        latencyMs,
        model: result.model,
        provider: providerLabel(settings.baseUrl),
        text: text.slice(0, 200),
        usage: result.usage
      };
    } catch (error) {
      settings.lastTest = {
        at: new Date().toISOString(),
        ok: false,
        model: settings.model,
        error: cleanText(error.message, 300)
      };
      throw error;
    }
  }

  async function requestStream({ messages, tools, system, sessionId, signal, onText, onThinking }) {
    const key = currentKey();
    if (!key) throw httpError(428, '模型未配置：请先在客户端填写 API Key', 'MODEL_NOT_CONFIGURED');
    const body = {
      model: settings.model,
      max_tokens: 8192,
      system,
      messages,
      tools,
      stream: true
    };
    const { response, guard } = await fetchWithAuth({
      body,
      key,
      baseUrl: settings.baseUrl,
      sessionId,
      signal,
      timeoutMs: CHAT_TIMEOUT_MS,
      timeoutMessage: '模型回复超时'
    });
    try {
      if (!response.ok) {
        throw httpError(response.status, await readErrorBody(response, key, endpointHint(settings.baseUrl)), `MODEL_HTTP_${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const blocks = new Map();
      let buffer = '';
      let stopReason = null;
      let usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0 };
      // 流式文本过滤：若网关把 DSML 工具调用当 text_delta 下发，实时屏蔽这些标记。
      let rawStreamText = '';
      let emittedCleanText = '';

      const applyEvent = (event) => {
        if (!event || !event.type) return;
        if (event.type === 'message_start' && event.message) {
          const u = event.message.usage || {};
          usage.input_tokens = Number(u.input_tokens || usage.input_tokens || 0);
          usage.output_tokens = Number(u.output_tokens || usage.output_tokens || 0);
          if (u.output_tokens_details && u.output_tokens_details.thinking_tokens) {
            usage.thinking_tokens = Number(u.output_tokens_details.thinking_tokens);
          }
        } else if (event.type === 'content_block_start' && event.content_block) {
          const block = { ...event.content_block, _partial: '' };
          blocks.set(event.index, block);
        } else if (event.type === 'content_block_delta' && event.delta) {
          const block = blocks.get(event.index);
          if (!block) return;
          if (event.delta.type === 'text_delta') {
            const delta = event.delta.text || '';
            if (delta) {
              block.text = (block.text || '') + delta;
              rawStreamText += delta;
              const clean = cleanStreamText(rawStreamText);
              if (clean.length > emittedCleanText.length && clean.startsWith(emittedCleanText)) {
                const fresh = clean.slice(emittedCleanText.length);
                emittedCleanText = clean;
                onText(fresh);
              }
            }
          } else if (event.delta.type === 'thinking_delta') {
            block.thinking = (block.thinking || '') + (event.delta.thinking || '');
          } else if (event.delta.type === 'input_json_delta') {
            block._partial += event.delta.partial_json || '';
          }
        } else if (event.type === 'content_block_stop') {
          const block = blocks.get(event.index);
          if (block && block.type === 'thinking' && block.thinking && onThinking) onThinking(block.thinking);
        } else if (event.type === 'message_delta') {
          if (event.delta && event.delta.stop_reason) stopReason = event.delta.stop_reason;
          if (event.usage) {
            usage.input_tokens = Number(event.usage.input_tokens || usage.input_tokens || 0);
            usage.output_tokens = Number(event.usage.output_tokens || usage.output_tokens || 0);
            if (event.usage.output_tokens_details && event.usage.output_tokens_details.thinking_tokens) {
              usage.thinking_tokens = Number(event.usage.output_tokens_details.thinking_tokens);
            }
          }
        } else if (event.type === 'error') {
          let message = event.error && (event.error.message || event.error.type) ? (event.error.message || event.error.type) : '模型流式错误';
          message = cleanText(message, 500);
          if (currentKey()) message = message.split(currentKey()).join('[REDACTED]');
          throw httpError(502, message, 'MODEL_STREAM_ERROR');
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let match;
        while ((match = buffer.match(/\r?\n\r?\n/))) {
          const raw = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          const dataLines = raw.split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart());
          for (const data of dataLines) {
            if (!data || data === '[DONE]') continue;
            let event;
            try {
              event = JSON.parse(data);
            } catch (_) {
              continue;
            }
            applyEvent(event);
          }
        }
      }

      let content = [];
      for (const index of [...blocks.keys()].sort((a, b) => a - b)) {
        const block = blocks.get(index);
        if (!block) continue;
        if (block.type === 'text' && block.text) {
          content.push({ type: 'text', text: block.text });
        } else if (block.type === 'tool_use') {
          let input = block.input && typeof block.input === 'object' ? block.input : {};
          if (block._partial) {
            try { input = JSON.parse(block._partial); } catch (_) { /* keep */ }
          }
          content.push({ type: 'tool_use', id: block.id, name: block.name, input });
        }
      }
      // 兜底：把 text 里的 DSML 工具调用恢复成 tool_use（否则 Agent 会把它当最终回答停在半路）
      const recovered = recoverDsmlInContent(content);
      content = recovered.content;
      let finalStopReason = stopReason;
      if (recovered.calls.length > 0 && finalStopReason !== 'tool_use') finalStopReason = 'tool_use';
      // 把被流式过滤扣住、但最终属于正常文本的尾巴补发出去
      const visibleText = content
        .filter((block) => block.type === 'text')
        .map((block) => block.text || '')
        .join('');
      if (visibleText.length > emittedCleanText.length && visibleText.startsWith(emittedCleanText)) {
        const tail = visibleText.slice(emittedCleanText.length);
        emittedCleanText = visibleText;
        if (tail) onText(tail);
      }
      return {
        content,
        stopReason: finalStopReason,
        usage,
        model: settings.model,
        dsmlRecovered: recovered.calls.length
      };
    } finally {
      guard.dispose();
    }
  }

  return { testConnection, requestStream };
}

module.exports = { createTransport };
