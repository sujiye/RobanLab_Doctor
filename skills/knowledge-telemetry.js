'use strict';

const { USAGE_FILENAME, resolveUsageFile, recordUsage, recordBatch, readUsageEvents } = require('./knowledge/events.js');
const { LAYERS, DOMAINS, inferDomain, scrubSecrets, normalizeEvent } = require('./knowledge/domains.js');
const { buildHeatmap } = require('./knowledge/heatmap.js');

/**
 * knowledge-telemetry —— 领域知识库调用埋点与热力图聚合底座（零 npm 依赖）。
 *
 * 职责：
 *   1) 在 K1（设备档案/官方基线/ROS 话题清单）、K2（课程实验档案）、
 *      K3（官方手册与源码摘要）、K4（历史经验案例库）的真实消费点记录轻量调用事件；
 *   2) 写入前强制按 ATTENTION 规则 1 脱敏（去除任何 IPv4、API Key、密码片段）；
 *   3) 遵守 ROBAN_KB_DIR / ROBAN_DATA_DIR，确保打包桌面端写入用户数据目录而非只读安装目录；
 *   4) 聚合输出面向前端（Windows 原生客户端 / Web）的二维调用热力图矩阵与引用溯源明细。
 */

module.exports = {
  USAGE_FILENAME,
  LAYERS,
  DOMAINS,
  resolveUsageFile,
  inferDomain,
  scrubSecrets,
  normalizeEvent,
  recordUsage,
  recordBatch,
  readUsageEvents,
  buildHeatmap
};
