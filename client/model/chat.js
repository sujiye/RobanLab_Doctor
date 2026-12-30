'use strict';

const { createPromptBuilder } = require('./prompt.js');
const { httpError, providerLabel, cleanText, jsonPreview } = require('./protocol.js');
const { TOOLS, TOOL_LABELS, ROBOT_TOOLS, contextRobots } = require('./catalog.js');
const { proposalFromTool, toolSummary } = require('./proposals.js');

const MAX_TOOL_RESULT_CHARS = 9000;
const MAX_WIDGETS_PER_REPLY = 3;
// 默认不限制工具调用轮数：模型可自主持续多轮取证，直到自行给出结论/动作卡或用户点击停止。
// 仅当显式设置正整数环境变量 ROBAN_AGENT_MAX_ROUNDS 时才启用调试用的轮数上限（如 10）。
const CONFIGURED_ROUNDS = Number(process.env.ROBAN_AGENT_MAX_ROUNDS || 0);
const MAX_TOOL_ROUNDS = Number.isFinite(CONFIGURED_ROUNDS) && CONFIGURED_ROUNDS > 0
  ? Math.max(2, Math.floor(CONFIGURED_ROUNDS))
  : 0;

const TEXT_ONLY_MODEL_RE = /deepseek-v4-pro/i;
const VISION_UNSUPPORTED_ERR_RE = /unsupported\s*image|image.*not\s*support|does\s*not\s*support.*(image|vision|multimodal)|invalid.*media_type|unknown.*block.*image/i;

function attachImagesToLastUser(history, attachments) {
  if (!Array.isArray(attachments) || !attachments.length || !history.length) return history;
  const lastIdx = history.length - 1;
  const last = history[lastIdx];
  if (!last || last.role !== 'user') return history;
  const blocks = attachments.map((att) => ({
    type: 'image',
    source: {
      type: 'base64',
      media_type: att.mediaType,
      data: att.dataBase64
    }
  }));
  blocks.push({ type: 'text', text: String(last.content || '') });
  const copy = history.slice();
  copy[lastIdx] = { role: 'user', content: blocks };
  return copy;
}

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
    const resolvedAttachments = Array.isArray(body && body.resolvedAttachments) ? body.resolvedAttachments : [];
    const turnAttachments = resolvedAttachments.map((a) => ({ path: a.path, name: a.name }));
    const modelId = String(settings.model || '');
    let sendImages = resolvedAttachments.length > 0;
    if (sendImages && TEXT_ONLY_MODEL_RE.test(modelId)) {
      sendImages = false;
      send({
        type: 'notice',
        text: `当前模型（${modelId}）不支持直接读图，本轮已按文字描述继续分析；如需看图诊断，可在顶栏切换支持视觉的模型。`
      });
    }
    const robots = contextRobots(context);
    const multi = robots.length > 1;
    const supportsWidgets = context.supportsWidgets === true;
    const availableTools = supportsWidgets ? TOOLS : TOOLS.filter((tool) => tool.name !== 'render_widget');
    const primaryAlias = robots.length ? robots[0].alias : 'robot-1';
    const sessionId = body && body.sessionId ? String(body.sessionId).slice(0, 120) : '';
    const attention = getAttention();
    const system = buildSystemPrompt(context, attention);
    const started = Date.now();
    let usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0 };
    let conversation = sendImages ? attachImagesToLastUser(history, resolvedAttachments) : history;
    let stopReason = null;
    let widgetCount = 0;
    let unsupportedImageNoticed = false;
    // 最近一条用户消息纯文本：用于高风险信号门禁（冒烟/焦味等时禁止任何远程工具）。
    const userText = history.length ? String(history[history.length - 1].content || '') : '';

    send({ type: 'start', model: settings.model, provider: providerLabel(settings.baseUrl) });

    for (let round = 0; ; round += 1) {
      if (MAX_TOOL_ROUNDS > 0 && round >= MAX_TOOL_ROUNDS) break;
      if (signal && signal.aborted) {
        return { ok: false, stopReason: 'aborted', usage, durationMs: Date.now() - started };
      }
      const finalRound = MAX_TOOL_ROUNDS > 0 && round === MAX_TOOL_ROUNDS - 1;
      const closingRound = MAX_TOOL_ROUNDS > 0 && round === MAX_TOOL_ROUNDS - 2;
      const roundSystem = finalRound
        ? `${system}\n\n（这是最后一轮：工具已关闭，请基于已收集的证据直接给出最终中文回答，不要再调用工具。）`
        : closingRound
          ? `${system}\n\n（提示：下一轮将关闭工具。请在本轮集中完成必要的只读查询，并在回复中给出结论与下一步动作卡；不要再开启新的调查方向。）`
          : system;
      let result;
      try {
        result = await requestStream({
          messages: conversation,
          tools: finalRound ? undefined : availableTools,
          system: roundSystem,
          sessionId,
          signal,
          onText: (text) => send({ type: 'delta', text }),
          onThinking: (text) => send({ type: 'thinking', text: cleanText(text, 6000) })
        });
      } catch (err) {
        if (round === 0 && sendImages && (err.status === 400 || err.status === 422 || VISION_UNSUPPORTED_ERR_RE.test(String(err.message || '')))) {
          sendImages = false;
          conversation = history;
          send({
            type: 'notice',
            text: '当前模型接口暂不支持图片输入，已自动切换为文字排查；如需直接看图分析，可在顶栏切换支持视觉的模型。'
          });
          result = await requestStream({
            messages: conversation,
            tools: finalRound ? undefined : availableTools,
            system: roundSystem,
            sessionId,
            signal,
            onText: (text) => send({ type: 'delta', text }),
            onThinking: (text) => send({ type: 'thinking', text: cleanText(text, 6000) })
          });
        } else {
          throw err;
        }
      }
      if (sendImages && !unsupportedImageNoticed) {
        const joinedText = (result.content || [])
          .filter((b) => b && b.type === 'text')
          .map((b) => b.text || '')
          .join('\n');
        if (/\[Unsupported Image\]/i.test(joinedText)) {
          unsupportedImageNoticed = true;
          send({
            type: 'notice',
            text: '当前模型未识别所附图片内容，已按文字描述给出参考；可在顶栏切换支持视觉的模型后再试。'
          });
        }
      }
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
        const robotTag = multi && ROBOT_TOOLS.has(tool.name)
          ? (tool.name === 'compare_robots'
              ? (Array.isArray(tool.input && tool.input.robots) && tool.input.robots.length
                  ? String(tool.input.robots[0]) + (tool.input.robots.length > 1 ? ' 等 ' + tool.input.robots.length + ' 台' : '')
                  : '全部')
              : (tool.input && typeof tool.input.robot === 'string' && tool.input.robot.trim()
                  ? tool.input.robot.trim()
                  : primaryAlias))
          : null;
        const baseLabel = TOOL_LABELS[tool.name] || tool.name;
        const label = baseLabel + (robotTag ? ' · ' + robotTag : '');
        send({ type: 'tool_start', name: tool.name, label, robot: robotTag });
        try {
          let data = await executeTool(tool.name, tool.input, sessionId, { signal, userText, supportsWidgets, turnAttachments });
          if (data && typeof data === 'object' && data.widget && data.result) {
            const widget = data.widget;
            data = { ...data.result };
            if (widgetCount < MAX_WIDGETS_PER_REPLY) {
              widgetCount += 1;
              send({ type: 'widget', widget });
            } else {
              data.widgetOmitted = true;
            }
          }
          send({
            type: 'tool_done',
            name: tool.name,
            label,
            robot: robotTag,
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
          send({ type: 'tool_done', name: tool.name, label, robot: robotTag, ok: false, summary: message });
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
