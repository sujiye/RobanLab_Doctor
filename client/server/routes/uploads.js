'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readJson, sendError, sendJson } = require('../http/json.js');
const { MAX_UPLOAD } = require('../config.js');
const { detectCompleteImageFormat } = require('../http/images.js');
const { dataPath, dataRel } = require('../paths.js');

// Base64 编码会使二进制数据膨胀约 4/3，JSON 请求体上限按此留足字段与编码余量。
const MAX_UPLOAD_JSON = Math.ceil((MAX_UPLOAD * 4) / 3) + 64 * 1024;

async function handleUploads(req, res, url) {
  const { pathname } = url;
  if (req.method === 'POST' && pathname === '/api/uploads') {
    const body = await readJson(req, MAX_UPLOAD_JSON);
    const mime = String(body.mime || '');
    const match = mime.match(/^image\/(png|jpeg|jpg|webp)$/i);
    if (!match) {
      sendError(res, 400, '只支持 PNG / JPEG / WebP 图片');
      return true;
    }
    const raw = String(body.data || '').replace(/^data:image\/[^;]+;base64,/, '').replace(/\s+/g, '');
    if (!raw || raw.length > MAX_UPLOAD * 1.4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
      sendError(res, 400, '图片 Base64 数据不合法或过大');
      return true;
    }
    const buffer = Buffer.from(raw, 'base64');
    if (!buffer.length || buffer.length > MAX_UPLOAD) {
      sendError(res, 413, '图片为空或过大');
      return true;
    }
    const declaredExt = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const detectedExt = detectCompleteImageFormat(buffer);
    if (!detectedExt || detectedExt !== declaredExt) {
      sendError(res, 400, '文件内容不是完整有效的 PNG / JPEG / WebP 图片，或与声明的 MIME 类型不符');
      return true;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const nonce = crypto.randomBytes(3).toString('hex');
    const base = String(body.name || 'image').replace(/\.[^.]+$/, '').replace(/[^\w一-龥-]+/g, '-').slice(0, 40) || 'image';
    const dir = dataPath('diagnosis', 'images');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `ui-${stamp}-${nonce}-${base}.${detectedExt}`);
    fs.writeFileSync(file, buffer, { flag: 'wx' });
    sendJson(res, 200, {
      ok: true,
      path: dataRel(file),
      name: path.basename(file),
      bytes: buffer.length
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/observations') {
    const body = await readJson(req);
    const observations = body.observations;
    if (!observations || typeof observations !== 'object' || Array.isArray(observations)) {
      sendError(res, 400, 'observations 必须是 JSON 对象');
      return true;
    }
    const dir = dataPath('diagnosis');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const nonce = crypto.randomBytes(3).toString('hex');
    const file = path.join(dir, `vision-observations.ui-${stamp}-${nonce}.json`);
    fs.writeFileSync(file, JSON.stringify(observations, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    sendJson(res, 200, { ok: true, path: dataRel(file) });
    return true;
  }

  /* ------------------ 学生实验代码诊断与受控修复 API ------------------ */
}

module.exports = { handleUploads };
