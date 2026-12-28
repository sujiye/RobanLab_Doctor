'use strict';

const path = require('path');
const { makeCtx } = require('../harness-adapter.example.js');

const VERSION = '1.0.0';
const STARTED_AT = Date.now();
let seq = 0;
const progress = { phase: null };

const PHASE_LABELS = {
  safety: '安全审查',
  probe: '只读探测',
  selfcheck: '规则自检',
  active: '现场实测',
  baseline: '官方基线',
  diagnose: '归因分析',
  plan: '修复规划',
  'safety-review': '安全检查',
  repair: '修复执行',
  verify: '复检',
  learn: '经验回写',
  report: '生成报告',
  intake: '症状结构化',
  visual: '视觉证据',
  hypotheses: '多证据归因',
  measure: '测量偏差',
  prepare: '生成补丁',
  'control-read': '控制读'
};

function emit(event) {
  const payload = { v: 1, seq: (seq += 1), ts: new Date().toISOString(), ...event };
  try {
    process.stdout.write(JSON.stringify(payload) + '\n');
  } catch (_) {
    /* 客户端断开时不必崩溃 */
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dataDir(name) {
  const override = process.env[`ROBAN_${name.toUpperCase()}_DIR`];
  return override ? path.resolve(override) : path.join(__dirname, '../..', name);
}

function fatal(message, exitCode = 1) {
  emit({ type: 'fatal', message: String(message || '未知错误') });
  emit({ type: 'done', ok: false, exitCode, durationMs: Date.now() - STARTED_AT });
  process.exitCode = exitCode;
}

function logLevel(text) {
  const value = String(text || '');
  if (/\[(fatal|error|fail|blocked)\]/i.test(value) || /error/i.test(value)) return 'error';
  if (/\[(warn|manual)\]/i.test(value) || /warn/i.test(value)) return 'warn';
  return 'info';
}

function redactHost(text) {
  // 客户端事件不携带机器人地址；如果 skill 日志里意外出现，也统一去掉。
  return String(text || '').replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<robot>');
}

function makeEventCtx() {
  const ctx = makeCtx({ quiet: true });
  ctx.log = (msg, data) => {
    const text = data === undefined ? String(msg) : `${msg} ${JSON.stringify(data)}`;
    emit({
      type: 'log',
      level: logLevel(text),
      phase: progress.phase,
      text: redactHost(text).slice(0, 4000)
    });
  };
  return ctx;
}

module.exports = { emit, PHASE_LABELS, progress, fatal, makeEventCtx, VERSION, STARTED_AT, dataDir, sleep };
