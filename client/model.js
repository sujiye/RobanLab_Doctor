'use strict';

const { normalizeBaseUrl, cleanText, providerLabel, httpError, isAsciiToken, messagesEndpoint } = require('./model/protocol.js');
const { createTransport } = require('./model/transport.js');
const { createToolExecutor } = require('./model/tools.js');
const { createChat } = require('./model/chat.js');
const { ACTIONS, TOOLS } = require('./model/catalog.js');
const { parseDsmlToolCalls, cleanStreamText, recoverDsmlInContent } = require('./model/dsml.js');

/**
 * client/model.js —— 本地客户端的模型代理层（零 npm 依赖）。
 *
 * 设计边界：
 *   - API Key 只在本地服务进程内存（或服务端环境变量）中，不写磁盘、不返回浏览器；
 *   - 工具目录和调用分派分别由 model/catalog.js 和 model/tools.js 管理；
 *   - 模型的 robot_exec 调用不携带人工批准，远端执行仍由服务端分级检查；
 *   - 工具结果按“证据”处理并做 IPv4 脱敏，防止历史 IP 被当成当前地址。
 *
 * 兼容 Anthropic Messages API 风格的端点；本机验证过 DeepSeek
 * `https://api.deepseek.com/anthropic`（Bearer 鉴权 + SSE + tool_use）。
 */

const ENV_BASE_URL =
  process.env.ROBAN_MODEL_BASE_URL ||
  process.env.ANTHROPIC_BASE_URL ||
  'https://api.deepseek.com/anthropic';
const ENV_MODEL =
  process.env.ROBAN_MODEL ||
  process.env.ANTHROPIC_MODEL ||
  'deepseek-flash[1m]';
const ENV_KEY =
  process.env.ROBAN_MODEL_API_KEY ||
  process.env.DEEPSEEK_API_KEY ||
  process.env.ANTHROPIC_AUTH_TOKEN ||
  process.env.ANTHROPIC_API_KEY ||
  process.env.api_key ||
  '';

function createModelService(deps = {}) {
  const getAttention = deps.getAttention || (() => ({ ok: false, markdown: '' }));
  const redactIps = deps.redactIps || ((value) => String(value == null ? '' : value));

  const settings = {
    baseUrl: (() => {
      try { return normalizeBaseUrl(ENV_BASE_URL); } catch (_) { return 'https://api.deepseek.com/anthropic'; }
    })(),
    model: cleanText(ENV_MODEL || 'deepseek-flash[1m]', 100),
    memoryKey: '',
    updatedAt: null,
    lastTest: null
  };

  function currentKey() {
    return settings.memoryKey || ENV_KEY;
  }

  function source() {
    if (settings.memoryKey) return 'memory';
    if (ENV_KEY) return 'env';
    return 'none';
  }

  function status() {
    const key = currentKey();
    return {
      configured: Boolean(key),
      source: source(),
      provider: providerLabel(settings.baseUrl),
      model: settings.model,
      baseUrl: settings.baseUrl,
      baseHost: (() => {
        try { return new URL(settings.baseUrl).host; } catch (_) { return ''; }
      })(),
      envAvailable: Boolean(ENV_KEY),
      memoryKeyActive: Boolean(settings.memoryKey),
      updatedAt: settings.updatedAt,
      lastTest: settings.lastTest
    };
  }

  function configure(body = {}) {
    let nextBase = settings.baseUrl;
    let nextModel = settings.model;
    let nextKey = settings.memoryKey;
    if (body.baseUrl != null) nextBase = normalizeBaseUrl(body.baseUrl);
    if (body.model != null) {
      const model = cleanText(body.model, 100).trim();
      if (!model) throw httpError(400, '模型名称不能为空');
      if (/[\s\u0000-\u001f]/.test(model)) throw httpError(400, '模型名称不能包含空白或控制字符');
      nextModel = model;
    }
    if (body.apiKey != null) {
      const apiKey = String(body.apiKey).trim();
      if (apiKey.length > 400) throw httpError(400, 'API Key 过长');
      if (apiKey && !isAsciiToken(apiKey)) {
        throw httpError(400, 'API Key 只能包含可见 ASCII 字符（英文、数字、符号）；检测到中文、全角或空白字符，请重新复制密钥。', 'INVALID_API_KEY');
      }
      if (apiKey) nextKey = apiKey;
    }
    settings.baseUrl = nextBase;
    settings.model = nextModel;
    settings.memoryKey = nextKey;
    settings.updatedAt = new Date().toISOString();
    settings.lastTest = null;
    return status();
  }

  function clearKey() {
    settings.memoryKey = '';
    settings.updatedAt = new Date().toISOString();
    settings.lastTest = null;
    return status();
  }

  const { testConnection, requestStream } = createTransport({ currentKey, settings });
  const executeTool = createToolExecutor(deps, getAttention, redactIps);
  const streamChat = createChat({ currentKey, settings, getAttention, redactIps, executeTool, requestStream });

  function getRuntimeCredentials() {
    // 聊天仍使用 Messages 接口。代码技能在仅配置 DeepSeek 密钥时使用 OpenAI 兼容接口。
    if (!settings.updatedAt && process.env.DEEPSEEK_API_KEY && !process.env.ROBAN_MODEL_API_KEY &&
        !process.env.ROBAN_MODEL_BASE_URL && !process.env.ANTHROPIC_BASE_URL) {
      return { apiKey: currentKey(), baseUrl: 'https://api.deepseek.com/v1',
        model: process.env.ROBAN_MODEL || process.env.DEEPSEEK_MODEL || 'deepseek-chat' };
    }
    // 仅供服务端内部调用（例如 /api/code/diagnose 复用当前已配置密钥），绝不返回给浏览器。
    return {
      apiKey: currentKey(),
      baseUrl: settings.baseUrl,
      model: settings.model
    };
  }

  return {
    status,
    configure,
    clearKey,
    testConnection,
    streamChat,
    getRuntimeCredentials,
    hasKey: () => Boolean(currentKey()),
    actions: ACTIONS,
    tools: TOOLS
  };
}

module.exports = {
  createModelService,
  normalizeBaseUrl,
  messagesEndpoint,
  providerLabel,
  ACTIONS,
  TOOLS,
  parseDsmlToolCalls,
  cleanStreamText,
  recoverDsmlInContent
};
