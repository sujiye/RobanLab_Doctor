'use strict';

const { MAX_BODY } = require('../config.js');

function jsonHead(headers = {}) {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  };
}

function sendJson(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, jsonHead({ 'Content-Length': Buffer.byteLength(data) }));
  res.end(data);
}

function sendError(res, code, message, extra = {}) {
  sendJson(res, code, { ok: false, error: message, ...extra });
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413, expected: true }));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJson(req, limit = MAX_BODY) {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch (_) {
    throw Object.assign(new Error('JSON 格式错误'), { statusCode: 400 });
  }
}

module.exports = { sendError, sendJson, readJson };
