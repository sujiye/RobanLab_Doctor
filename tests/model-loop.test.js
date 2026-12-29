'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

delete process.env.ROBAN_AGENT_MAX_ROUNDS;
const { createChat } = require('../client/model/chat.js');

function createFake({ toolRoundsBeforeFinal, finalText = '最终结论' }) {
  let calls = 0;
  const events = [];
  const streamChat = createChat({
    currentKey: () => 'test-key',
    settings: { model: 'test-model', baseUrl: 'https://api.deepseek.com/anthropic' },
    getAttention: () => ({ ok: true, sha256: 'test-sha', markdown: '' }),
    redactIps: (text) => text,
    executeTool: async (name) => ({ name, ok: true }),
    requestStream: async ({ tools, system }) => {
      calls += 1;
      if (calls <= toolRoundsBeforeFinal) {
        assert.ok(Array.isArray(tools) && tools.length > 0, '默认不应关闭工具');
        assert.ok(!system.includes('这是最后一轮'), '默认不应注入最后一轮提示');
        return {
          content: [{ type: 'tool_use', id: `call_${calls}`, name: 'get_attention', input: {} }],
          stopReason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
        };
      }
      return {
        content: [{ type: 'text', text: finalText }],
        stopReason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
      };
    }
  });
  return {
    streamChat,
    events,
    get calls() { return calls; },
    send: (event) => events.push(event)
  };
}

test('模型工具调用默认不限制轮数：超过原 10 轮上限后继续调用直到模型给出结论', async () => {
  const fake = createFake({ toolRoundsBeforeFinal: 13 });
  const result = await fake.streamChat({
    body: { messages: [{ role: 'user', content: '检查机器人' }], context: {} },
    send: fake.send,
    signal: new AbortController().signal
  });
  assert.equal(fake.calls, 14);
  assert.equal(result.ok, true);
  assert.equal(result.stopReason, 'end_turn');
  assert.ok(!fake.events.some((e) => e.type === 'notice' && e.text.includes('达到上限')));
  assert.equal(fake.events.filter((e) => e.type === 'tool_done').length, 13);
});

test('用户停止（signal aborted）会终止无限工具循环', async () => {
  const controller = new AbortController();
  let calls = 0;
  const streamChat = createChat({
    currentKey: () => 'test-key',
    settings: { model: 'test-model', baseUrl: 'https://api.deepseek.com/anthropic' },
    getAttention: () => ({ ok: true, sha256: 'test-sha', markdown: '' }),
    redactIps: (text) => text,
    executeTool: async () => {
      controller.abort();
      return { ok: true };
    },
    requestStream: async () => {
      calls += 1;
      return {
        content: [{ type: 'tool_use', id: `call_${calls}`, name: 'get_attention', input: {} }],
        stopReason: 'tool_use',
        usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
      };
    }
  });
  const result = await streamChat({
    body: { messages: [{ role: 'user', content: '检查机器人' }], context: {} },
    send: () => {},
    signal: controller.signal
  });
  assert.equal(result.ok, false);
  assert.equal(result.stopReason, 'aborted');
  assert.equal(calls, 1);
});
