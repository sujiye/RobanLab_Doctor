'use strict';

const { createPromptBuilder } = require('./prompt.js');
const { httpError, providerLabel, cleanText, jsonPreview } = require('./protocol.js');
const { TOOLS, TOOL_LABELS } = require('./catalog.js');
const { proposalFromTool, toolSummary } = require('./proposals.js');

const MAX_TOOL_RESULT_CHARS = 9000;
// Agent 自主调查需要多轮工具调用（DSH 里模型可以连续 bash/read/ssh 数十步）。
// 最后一轮不再提供工具，强制模型基于已有证据给出文字结论。
const MAX_TOOL_ROUNDS = Math.max(2, Math.min(20, Number(process.env.ROBAN_AGENT_MAX_ROUNDS) || 10));

function createChat({ currentKey, settings, getAttention, redactIps, executeTool, requestStream }) {
  const { normalizeHistory, buildSystemPrompt } = createPromptBuilder(redactIps);
  async function streamChat({ body, send, signal }) {
    if (!currentKey()) {
      throw httpError(428, '模型未配置：请先在客户端填写 API Key', 'MODEL_NOT_CONFIGURED');
    }
    const history = normalizeHistory(body && body.messages);
    const context = body && body.context && typeof body.context === 'object' && !Array.isArray(body.context)
      ? body.context
      : {};
    const sessionId = body && body.sessionId ? String(body.sessionId).slice(0, 120) : '';
    const attention = getAttention();
    const system = buildSystemPrompt(context, attention);
    const started = Date.now();
    let usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0 };
    let conversation = history;
    let stopReason = null;
    // 最近一条用户消息：用于高风险信号门禁（冒烟/焦味等时禁止任何远程工具）。
    const userText = history.length ? String(history[history.length - 1].content || '') : '';

    send({ type: 'start', model: settings.model, provider: providerLabel(settings.baseUrl) });

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const finalRound = round === MAX_TOOL_ROUNDS - 1;
      const closingRound = round === MAX_TOOL_ROUNDS - 2;
      const roundSystem = finalRound
        ? `${system}\n\n（这是最后一轮：工具已关闭，请基于已收集的证据直接给出最终中文回答，不要再调用工具。）`
        : closingRound
          ? `${system}\n\n（提示：下一轮将关闭工具。请在本轮集中完成必要的只读查询，并在回复中给出结论与下一步动作卡；不要再开启新的调查方向。）`
          : system;
      const result = await requestStream({
        messages: conversation,
        tools: finalRound ? undefined : TOOLS,
        system: roundSystem,
        sessionId,
        signal,
        onText: (text) => send({ type: 'delta', text }),
        onThinking: (text) => send({ type: 'thinking', text: cleanText(text, 6000) })
      });
      usage.input_tokens += Number(result.usage.input_tokens || 0);
      usage.output_tokens += Number(result.usage.output_tokens || 0);
      usage.thinking_tokens += Number(result.usage.thinking_tokens || 0);
      stopReason = result.stopReason;

      const toolUses = result.content.filter((block) => block.type === 'tool_use');
      const proposalUse = toolUses.find((block) => block.name === 'propose_action');
      if (proposalUse) {
        let proposal;
        try {
          proposal = proposalFromTool(proposalUse.input);
        } catch (error) {
          send({ type: 'error', message: error.message, code: error.code || 'INVALID_ACTION' });
          return { ok: false, stopReason, usage, durationMs: Date.now() - started };
        }
        send({ type: 'proposal', ...proposal });
        return {
          ok: true,
          stopReason,
          usage,
          durationMs: Date.now() - started,
          proposal
        };
      }

      if (stopReason !== 'tool_use' || toolUses.length === 0) {
        return { ok: true, stopReason, usage, durationMs: Date.now() - started };
      }

      const toolResults = [];
      for (const tool of toolUses) {
        if (signal && signal.aborted) break;
        const label = TOOL_LABELS[tool.name] || tool.name;
        send({ type: 'tool_start', name: tool.name, label });
        try {
          const data = await executeTool(tool.name, tool.input, sessionId, { signal, userText });
          send({
            type: 'tool_done',
            name: tool.name,
            label,
            ok: true,
            summary: toolSummary(tool.name, data)
          });
          toolResults.push({
            type: 'tool_result',
            tool_use_id: tool.id,
            content: jsonPreview(data, MAX_TOOL_RESULT_CHARS)
          });
        } catch (error) {
          const message = cleanText(redactIps(error.message || '工具执行失败'), 500);
          send({ type: 'tool_done', name: tool.name, label, ok: false, summary: message });
          toolResults.push({
            type: 'tool_result',
            tool_use_id: tool.id,
            is_error: true,
            content: message
          });
        }
      }
      if (signal && signal.aborted) {
        return { ok: false, stopReason: 'aborted', usage, durationMs: Date.now() - started };
      }

      const assistantContent = result.content
        .filter((block) => block.type === 'text' || block.type === 'tool_use')
        .map((block) => block.type === 'text'
          ? { type: 'text', text: block.text }
          : { type: 'tool_use', id: block.id, name: block.name, input: block.input });
      conversation = [
        ...conversation,
        { role: 'assistant', content: assistantContent },
        { role: 'user', content: toolResults }
      ];
    }

    send({ type: 'notice', text: '模型工具调用达到上限，已停止本轮；请缩小问题再试。' });
    return {
      ok: true,
      stopReason: 'tool_rounds_exceeded',
      usage,
      durationMs: Date.now() - started
    };
  }

  return streamChat;
}

module.exports = { createChat };
