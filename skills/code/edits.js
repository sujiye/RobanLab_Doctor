'use strict';

const common = require('../code-common.js');

function applyEditsToContent(original, edits, newContent) {
  if (typeof newContent === 'string') {
    return newContent;
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    throw common.makeError('必须提供 edits（非空数组）或 newContent', 'EMPTY_PATCH_SPEC', 400);
  }
  let current = String(original);
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    if (!edit || typeof edit.oldText !== 'string' || !edit.oldText.length) {
      throw common.makeError(`edits[${i}].oldText 必须为非空字符串`, 'INVALID_EDIT', 400);
    }
    if (typeof edit.newText !== 'string') {
      throw common.makeError(`edits[${i}].newText 必须为字符串`, 'INVALID_EDIT', 400);
    }
    const occurrences = current.split(edit.oldText).length - 1;
    if (occurrences === 0) {
      throw common.makeError(
        `edits[${i}] 未在原文件中找到匹配文本，请重新检查文件内容后生成补丁`,
        'EDIT_TARGET_NOT_FOUND',
        409,
        { editIndex: i }
      );
    }
    if (occurrences > 1 && edit.replaceAll !== true) {
      throw common.makeError(
        `edits[${i}] 在原文件中命中 ${occurrences} 处，请提供更多上下文或显式设置 replaceAll=true`,
        'EDIT_TARGET_AMBIGUOUS',
        409,
        { editIndex: i, occurrences }
      );
    }
    current = edit.replaceAll === true
      ? current.split(edit.oldText).join(edit.newText)
      : current.replace(edit.oldText, edit.newText);
  }
  return current;
}

function diffForbiddenHits(beforeRisk, afterRisk) {
  // 使用多重集计数而非 Set，防止复制已有禁止调用绕过新增禁止内容检测。
  const beforeCounts = new Map();
  for (const h of (beforeRisk && beforeRisk.forbiddenHits) || []) {
    const k = `${h.id}:${h.snippet}`;
    beforeCounts.set(k, (beforeCounts.get(k) || 0) + 1);
  }
  const added = [];
  for (const h of (afterRisk && afterRisk.forbiddenHits) || []) {
    const k = `${h.id}:${h.snippet}`;
    const remain = beforeCounts.get(k) || 0;
    if (remain > 0) beforeCounts.set(k, remain - 1);
    else added.push(h);
  }
  return added;
}

function summarizeFindingDelta(beforeFindings = [], afterFindings = []) {
  const beforeBlocking = beforeFindings.filter((f) => f.severity === 'blocking');
  const afterBlocking = afterFindings.filter((f) => f.severity === 'blocking');
  const afterIds = new Set(afterFindings.map((f) => f.id));
  const beforeIds = new Set(beforeFindings.map((f) => f.id));

  return {
    beforeBlockingCount: beforeBlocking.length,
    afterBlockingCount: afterBlocking.length,
    fixedFindings: beforeFindings.filter((f) => !afterIds.has(f.id)).map((f) => ({ id: f.id, message: f.message })),
    remainingBlocking: afterBlocking.map((f) => ({ id: f.id, line: f.line, message: f.message })),
    newFindings: afterFindings.filter((f) => !beforeIds.has(f.id) && f.severity !== 'info').map((f) => ({ id: f.id, line: f.line, message: f.message }))
  };
}

module.exports = { applyEditsToContent, diffForbiddenHits, summarizeFindingDelta };
