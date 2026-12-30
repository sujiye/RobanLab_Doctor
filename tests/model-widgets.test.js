'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createToolExecutor } = require('../client/model/tools.js');
const { buildWidget } = require('../client/model/widgets.js');
const { createChat } = require('../client/model/chat.js');
const { ACTIONS, TOOLS, TOOL_LABELS } = require('../client/model/catalog.js');

const REDACT_IP = (text) => String(text).replace(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '[REDACTED_IP]');
const ATTENTION = () => ({ ok: true, sha256: 'test-sha', markdown: '' });

function executor(deps = {}) {
  return createToolExecutor(deps, ATTENTION, REDACT_IP);
}

test('render_widget：仅支持活动窗口的客户端可调用', async () => {
  const exec = executor();
  await assert.rejects(
    () => exec('render_widget', { kind: 'choices', options: ['是', '否'] }, '', {}),
    (error) => error.code === 'WIDGET_UNSUPPORTED' && error.status === 400
  );
});

test('choices 窗口：规范化字符串/对象选项并拒绝非法输入', async () => {
  const exec = executor();
  const out = await exec('render_widget', {
    kind: 'choices',
    question: '要隔离哪些关节？',
    options: ['右臂', { label: '左腿', value: '左腿膝关节' }, '右臂']
  }, '', { supportsWidgets: true });
  assert.match(out.widget.id, /^w-[0-9a-f]{12}$/);
  assert.equal(out.widget.kind, 'choices');
  assert.equal(out.widget.title, '需要你选择');
  assert.equal(out.widget.question, '要隔离哪些关节？');
  assert.deepEqual(out.widget.options, [
    { label: '右臂', value: '右臂' },
    { label: '左腿', value: '左腿膝关节' }
  ]);
  assert.equal(out.result.kind, 'choices');
  assert.equal(out.result.options.length, 2);
  assert.match(out.result.note, /可点击按钮/);
  // 选项历史文本不应泄露到 widget 之外；工具返回包含提示。
  assert.equal(out.widget.options[1].value, '左腿膝关节');

  await assert.rejects(
    () => exec('render_widget', { kind: 'choices' }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400 && /options/.test(error.message)
  );
  await assert.rejects(
    () => exec('render_widget', { kind: 'choices', options: ['只有一个'] }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400
  );
  await assert.rejects(
    () => exec('render_widget', { kind: 'choices', options: ['1', '2', '3', '4', '5', '6'] }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400
  );
  await assert.rejects(
    () => exec('render_widget', { kind: 'choices', options: ['重复', '重复'] }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400
  );
  await assert.rejects(
    () => exec('render_widget', { kind: 'choices', options: ['x'.repeat(81), 'ok'] }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400
  );
  await assert.rejects(
    () => exec('render_widget', { kind: 'unknown_kind' }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400
  );
});

test('motion_panel 窗口：真实 skill 生成降级验机队列，未知用例报错', async () => {
  const exec = executor({});
  const out = await exec('render_widget', {
    kind: 'motion_panel',
    disabledJointIds: [3, 99, 'x', 3],
    supportMode: 'ground_then_suspended',
    faultText: '左腿抬不起来'
  }, '', { supportsWidgets: true });
  assert.equal(out.widget.kind, 'motion_panel');
  assert.equal(out.widget.title, '运动测试规划');
  assert.deepEqual(out.widget.disabledJointIds, [3]);
  assert.equal(out.widget.supportMode, 'ground_then_suspended');
  assert.equal(out.widget.faultText, '左腿抬不起来');
  assert.ok(out.widget.testId && typeof out.widget.testId === 'string');
  assert.equal(out.result.kind, 'motion_panel');
  assert.equal(out.result.testId, out.widget.testId);
  assert.ok(Array.isArray(out.result.steps) && out.result.steps.length > 0);
  assert.ok(out.result.steps.every((step) => typeof step.testId === 'string'));
  assert.ok(out.result.caseMeta && out.result.caseMeta.testId === out.widget.testId);
  assert.match(out.result.note, /不执行运动/);
  assert.match(out.result.note, /不要声称已经执行/);

  await assert.rejects(
    () => exec('render_widget', { kind: 'motion_panel', testId: 'NOPE-999' }, '', { supportsWidgets: true }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400 && /未知运动用例编号/.test(error.message)
  );
});

test('motion_panel 窗口：使用注入的 planMotionSuite 并保留会话与合并隔离关节', async () => {
  let seen = null;
  const exec = executor({
    planMotionSuite: (args, sessionId) => {
      seen = { args, sessionId };
      return {
        robotId: 'RB-01',
        disabledJointIds: [3, 4],
        supportMode: args.supportMode,
        steps: [{
          stepNo: 1,
          testId: 'CP-HEAD-SWEEP',
          title: '头部左右+俯仰联动',
          group: 'head',
          jointIds: [21, 22],
          testedJointIds: [21, 22],
          requiresSuspension: false,
          degraded: false,
          decisionReason: '先做头部联动确认。'
        }],
        manualOrRepair: [{ jointId: 3, reason: '需现场检查' }],
        needsSuspension: false
      };
    }
  });
  const out = await exec('render_widget', { kind: 'motion_panel', disabledJointIds: [3], supportMode: 'standing' }, 'sess-1', { supportsWidgets: true });
  assert.deepEqual(seen, { args: { disabledJointIds: [3], supportMode: 'standing' }, sessionId: 'sess-1' });
  assert.deepEqual(out.widget.disabledJointIds, [3, 4]);
  assert.equal(out.widget.supportMode, 'standing');
  assert.equal(out.widget.testId, 'CP-HEAD-SWEEP');
  assert.equal(out.result.robotId, 'RB-01');
  assert.equal(out.result.steps.length, 1);
  assert.equal(out.result.steps[0].decisionReason, '先做头部联动确认。');
  assert.deepEqual(out.result.manualOrRepair, [{ jointId: 3, title: '', reason: '需现场检查' }]);
});

test('fleet_panel 窗口：工具结果脱敏且 WIDGET 不含设备/IP；未知 robotId 报错', async () => {
  const fleet = {
    summary: { total: 1, healthy: 1, warn: 0, fail: 0, unreachable: 0, withDisabledJoints: 1 },
    robots: [{
      id: 'RB-01',
      name: '一号机',
      model: 'Roban 2.0',
      host: '192.168.10.20',
      user: 'lemon',
      port: 22,
      notes: '实验室 A 区，旧地址 10.0.0.8',
      disabledJointIds: [3, 3],
      lastSelfcheck: { status: 'ok', at: '2026-12-01T00:00:00.000Z' },
      lastMotion: null,
      lastVerifiedAt: '2026-12-01T00:00:00.000Z'
    }]
  };
  const exec = executor({ listFleet: () => fleet });
  const out = await exec('render_widget', { kind: 'fleet_panel' }, 'sess-1', { supportsWidgets: true });
  assert.equal(out.widget.kind, 'fleet_panel');
  assert.equal(out.widget.title, '实验室台账');
  assert.equal(out.widget.robotId, null);
  assert.equal(Object.prototype.hasOwnProperty.call(out.widget, 'robots'), false);
  assert.equal(out.result.kind, 'fleet_panel');
  assert.equal(out.result.robots.length, 1);
  assert.equal(out.result.robots[0].id, 'RB-01');
  assert.equal(out.result.robots[0].status, 'ok');
  assert.deepEqual(out.result.robots[0].disabledJointIds, [3]);
  const serialized = JSON.stringify(out.result);
  assert.doesNotMatch(serialized, /192\.168\.10\.20/);
  assert.doesNotMatch(serialized, /10\.0\.0\.8/);
  assert.doesNotMatch(serialized, /"user"|"port"|"host"|lemon/);
  assert.match(serialized, /\[REDACTED_IP\]/);
  assert.match(out.result.note, /不得声称已修改台账/);

  const focused = await exec('render_widget', { kind: 'fleet_panel', robotId: 'RB-01' }, 'sess-1', { supportsWidgets: true });
  assert.equal(focused.widget.robotId, 'RB-01');
  assert.equal(focused.result.focusRobotId, 'RB-01');

  await assert.rejects(
    () => exec('render_widget', { kind: 'fleet_panel', robotId: 'RB-99' }, 'sess-1', { supportsWidgets: true }),
    (error) => error.code === 'WIDGET_UNKNOWN_ROBOT' && error.status === 400 && /台账中不存在机器人编号：RB-99/.test(error.message)
  );
});

test('catalog 暴露 render_widget 与 fleet_manage', () => {
  assert.ok(TOOLS.some((tool) => tool.name === 'render_widget'));
  const tool = TOOLS.find((item) => item.name === 'render_widget');
  assert.deepEqual(tool.input_schema.properties.kind.enum, ['motion_panel', 'fleet_panel', 'choices', 'visual_evidence']);
  assert.deepEqual(tool.input_schema.required, ['kind']);
  assert.equal(TOOL_LABELS.render_widget, '展示交互窗口');
  assert.deepEqual(ACTIONS.fleet_manage, { label: '实验室台账', button: '打开台账管理', safe: true });
});

test('render_widget：visual_evidence 仅允许引用本轮真实附件并校验观察项', async () => {
  const exec = executor();
  await assert.rejects(
    () => exec('render_widget', {
      kind: 'visual_evidence',
      observations: ['右膝微屈']
    }, 'sess-1', { supportsWidgets: true, turnAttachments: [] }),
    (error) => error.code === 'INVALID_WIDGET' && error.status === 400
  );

  const realAtts = [{ path: 'diagnosis/images/ui-1.png', name: 'stand.png' }];
  const out = await exec('render_widget', {
    kind: 'visual_evidence',
    observations: ['右膝屈曲明显大于左膝'],
    hypotheses: ['可能存在姿态映射或关节执行偏差'],
    nextChecks: ['对照标准站立轨迹并读取关节反馈'],
    imagePaths: ['diagnosis/images/ui-1.png', 'diagnosis/images/fake.png'],
    testId: 'CP-HEAD-SWEEP'
  }, 'sess-1', { supportsWidgets: true, turnAttachments: realAtts });

  assert.equal(out.widget.kind, 'visual_evidence');
  assert.deepEqual(out.widget.images, [{ path: 'diagnosis/images/ui-1.png', name: 'stand.png' }]);
  assert.equal(out.widget.testId, 'CP-HEAD-SWEEP');
  assert.equal(out.result.imageCount, 1);
});

test('createChat：支持活动窗口时发送 widget 事件并继续完成回答', async () => {
  let round = 0;
  let firstTools = null;
  let firstSystem = '';
  const events = [];
  const streamChat = createChat({
    currentKey: () => 'test-key',
    settings: { model: 'test-model', baseUrl: 'https://api.deepseek.com/anthropic' },
    getAttention: ATTENTION,
    redactIps: REDACT_IP,
    executeTool: async (name, input, sessionId, opts) => {
      if (name !== 'render_widget') throw new Error('unexpected tool');
      assert.equal(opts.supportsWidgets, true);
      return buildWidget(input, {}, sessionId, { redactIps: REDACT_IP });
    },
    requestStream: async ({ tools, system }) => {
      round += 1;
      if (round === 1) {
        firstTools = tools;
        firstSystem = system;
        return {
          content: [{
            type: 'tool_use',
            id: 'call_1',
            name: 'render_widget',
            input: { kind: 'choices', options: ['是', '否'], question: '继续吗？' }
          }],
          stopReason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
        };
      }
      return {
        content: [{ type: 'text', text: '已展示选项，请点选。' }],
        stopReason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
      };
    }
  });
  const result = await streamChat({
    body: { messages: [{ role: 'user', content: '帮我选一下' }], context: { supportsWidgets: true } },
    send: (event) => events.push(event),
    signal: new AbortController().signal
  });
  assert.equal(result.ok, true);
  assert.equal(round, 2);
  assert.ok(firstTools.some((tool) => tool.name === 'render_widget'));
  assert.match(firstSystem, /render_widget/);
  const widgetEvents = events.filter((event) => event.type === 'widget');
  assert.equal(widgetEvents.length, 1);
  assert.match(widgetEvents[0].widget.id, /^w-[0-9a-f]{12}$/);
  assert.equal(widgetEvents[0].widget.kind, 'choices');
  assert.deepEqual(widgetEvents[0].widget.options.map((option) => option.label), ['是', '否']);
  const done = events.find((event) => event.type === 'tool_done' && event.name === 'render_widget');
  assert.equal(done.ok, true);
  assert.equal(done.summary, '已展示 2 个可点击选项');
});

test('createChat：每次回复最多发送 3 个 widget，第 4 个对模型标记 widgetOmitted', async () => {
  let round = 0;
  let toolResults = null;
  const events = [];
  const streamChat = createChat({
    currentKey: () => 'test-key',
    settings: { model: 'test-model', baseUrl: 'https://api.deepseek.com/anthropic' },
    getAttention: ATTENTION,
    redactIps: REDACT_IP,
    executeTool: async (name, input) => ({
      widget: { id: `w-${String(input.index).padStart(12, '0')}`, kind: 'choices', title: 't', options: [{ label: 'a', value: 'a' }, { label: 'b', value: 'b' }] },
      result: { kind: 'choices', options: [{ label: 'a', value: 'a' }, { label: 'b', value: 'b' }], note: 'ok' }
    }),
    requestStream: async ({ messages }) => {
      round += 1;
      if (round === 1) {
        return {
          content: [1, 2, 3, 4].map((index) => ({
            type: 'tool_use',
            id: `call_${index}`,
            name: 'render_widget',
            input: { kind: 'choices', options: ['a', 'b'], index }
          })),
          stopReason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
        };
      }
      const last = messages[messages.length - 1];
      toolResults = last && Array.isArray(last.content) ? last.content : null;
      return {
        content: [{ type: 'text', text: '完成' }],
        stopReason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
      };
    }
  });
  await streamChat({
    body: { messages: [{ role: 'user', content: '多窗口' }], context: { supportsWidgets: true } },
    send: (event) => events.push(event),
    signal: new AbortController().signal
  });
  const widgetEvents = events.filter((event) => event.type === 'widget');
  assert.equal(widgetEvents.length, 3);
  assert.equal(new Set(widgetEvents.map((event) => event.widget.id)).size, 3);
  assert.ok(Array.isArray(toolResults) && toolResults.length === 4);
  assert.doesNotMatch(String(toolResults[2].content), /widgetOmitted/);
  assert.match(String(toolResults[3].content), /"widgetOmitted":true/);
});

test('createChat：不支持活动窗口的客户端不提供 render_widget，提示词不含该工具', async () => {
  let seenTools = null;
  let seenSystem = '';
  const streamChat = createChat({
    currentKey: () => 'test-key',
    settings: { model: 'test-model', baseUrl: 'https://api.deepseek.com/anthropic' },
    getAttention: ATTENTION,
    redactIps: REDACT_IP,
    executeTool: async () => ({ ok: true }),
    requestStream: async ({ tools, system }) => {
      seenTools = tools;
      seenSystem = system;
      return {
        content: [{ type: 'text', text: '普通回答' }],
        stopReason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
      };
    }
  });
  const result = await streamChat({
    body: { messages: [{ role: 'user', content: '你好' }], context: {} },
    send: () => {},
    signal: new AbortController().signal
  });
  assert.equal(result.ok, true);
  assert.ok(Array.isArray(seenTools));
  assert.equal(seenTools.some((tool) => tool.name === 'render_widget'), false);
  assert.doesNotMatch(seenSystem, /render_widget/);
  assert.match(seenSystem, /fleet_manage/);
});

test('createChat：非支持客户端硬调用 render_widget 时 executor 拒绝并回传错误', async () => {
  const exec = executor({});
  let round = 0;
  let captured = null;
  const events = [];
  const streamChat = createChat({
    currentKey: () => 'test-key',
    settings: { model: 'test-model', baseUrl: 'https://api.deepseek.com/anthropic' },
    getAttention: ATTENTION,
    redactIps: REDACT_IP,
    executeTool: (name, input, sessionId, opts) => exec(name, input, sessionId, opts),
    requestStream: async ({ messages }) => {
      round += 1;
      if (round === 1) {
        return {
          content: [{ type: 'tool_use', id: 'call_1', name: 'render_widget', input: { kind: 'choices', options: ['a', 'b'] } }],
          stopReason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
        };
      }
      captured = messages[messages.length - 1];
      return {
        content: [{ type: 'text', text: '无法展示窗口' }],
        stopReason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0 }
      };
    }
  });
  const result = await streamChat({
    body: { messages: [{ role: 'user', content: '显示窗口' }], context: {} },
    send: (event) => events.push(event),
    signal: new AbortController().signal
  });
  assert.equal(result.ok, true);
  assert.equal(events.filter((event) => event.type === 'widget').length, 0);
  const done = events.find((event) => event.type === 'tool_done' && event.name === 'render_widget');
  assert.equal(done.ok, false);
  assert.match(done.summary, /不支持活动窗口/);
  assert.ok(captured && /不支持活动窗口/.test(JSON.stringify(captured)));
});
