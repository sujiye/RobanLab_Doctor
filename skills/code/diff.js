'use strict';

/* ----------------------------- Unified Diff ---------------------------- */

function splitLines(text) {
  if (!text) return [];
  const normalized = String(text).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function computeLineOps(oldLines, newLines) {
  const m = oldLines.length;
  const n = newLines.length;

  // 裁剪前后相同行，加速常规小改动的 Diff 计算
  let start = 0;
  while (start < m && start < n && oldLines[start] === newLines[start]) start += 1;
  let endOld = m - 1;
  let endNew = n - 1;
  while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) {
    endOld -= 1;
    endNew -= 1;
  }

  const ops = [];
  for (let i = 0; i < start; i += 1) ops.push({ type: 'equal', line: oldLines[i] });

  const midOld = oldLines.slice(start, endOld + 1);
  const midNew = newLines.slice(start, endNew + 1);
  const mo = midOld.length;
  const mn = midNew.length;

  if (mo * mn <= 400000) {
    // 经典 LCS 动态规划
    const dp = Array.from({ length: mo + 1 }, () => new Int32Array(mn + 1));
    for (let i = mo - 1; i >= 0; i -= 1) {
      for (let j = mn - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    let i = 0;
    let j = 0;
    while (i < mo && j < mn) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'equal', line: midOld[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', line: midOld[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: midNew[j] });
        j += 1;
      }
    }
    while (i < mo) { ops.push({ type: 'del', line: midOld[i] }); i += 1; }
    while (j < mn) { ops.push({ type: 'add', line: midNew[j] }); j += 1; }
  } else {
    // 超大块退化为块替换，防止内存爆炸
    for (const line of midOld) ops.push({ type: 'del', line });
    for (const line of midNew) ops.push({ type: 'add', line });
  }

  for (let i = endOld + 1; i < m; i += 1) ops.push({ type: 'equal', line: oldLines[i] });
  return ops;
}

function createUnifiedDiff(oldText, newText, fileLabel = 'script.py', contextLines = 3) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const ops = computeLineOps(oldLines, newLines);

  let added = 0;
  let removed = 0;
  let oldLineNo = 1;
  let newLineNo = 1;
  const annotated = ops.map((op) => {
    const entry = { ...op, oldNo: oldLineNo, newNo: newLineNo };
    if (op.type === 'equal') { oldLineNo += 1; newLineNo += 1; }
    else if (op.type === 'del') { removed += 1; oldLineNo += 1; }
    else if (op.type === 'add') { added += 1; newLineNo += 1; }
    return entry;
  });

  const changeIndices = [];
  for (let idx = 0; idx < annotated.length; idx += 1) {
    if (annotated[idx].type !== 'equal') changeIndices.push(idx);
  }
  if (!changeIndices.length) {
    return { unified: '', added: 0, removed: 0, hunks: 0 };
  }

  // 将临近的改动合并为标准 hunk
  const ranges = [];
  for (const idx of changeIndices) {
    const from = Math.max(0, idx - contextLines);
    const to = Math.min(annotated.length - 1, idx + contextLines);
    if (!ranges.length || from > ranges[ranges.length - 1].to + 1) {
      ranges.push({ from, to });
    } else {
      ranges[ranges.length - 1].to = Math.max(ranges[ranges.length - 1].to, to);
    }
  }

  const out = [`--- a/${fileLabel}`, `+++ b/${fileLabel}`];
  for (const range of ranges) {
    const slice = annotated.slice(range.from, range.to + 1);
    const oldStart = slice[0].oldNo;
    const newStart = slice[0].newNo;
    const oldCount = slice.filter((item) => item.type !== 'add').length;
    const newCount = slice.filter((item) => item.type !== 'del').length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const item of slice) {
      if (item.type === 'equal') out.push(` ${item.line}`);
      else if (item.type === 'del') out.push(`-${item.line}`);
      else out.push(`+${item.line}`);
    }
  }

  return {
    unified: out.join('\n') + '\n',
    added,
    removed,
    hunks: ranges.length
  };
}

module.exports = { createUnifiedDiff };
