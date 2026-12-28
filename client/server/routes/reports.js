'use strict';

const fs = require('fs');
const path = require('path');
const { listReports, resolveReport, listCalibration, listImages } = require('../artifacts.js');
const { sendJson, sendError } = require('../http/json.js');
const { dataRel, dataPath } = require('../paths.js');
const { normalizePathInput } = require('../runs/config.js');
const { CONTENT_TYPES } = require('../http/files.js');

async function handleReports(req, res, url) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/reports') {
    const reports = listReports();
    sendJson(res, 200, { ok: true, reports });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/report') {
    const id = url.searchParams.get('id') || '';
    const target = resolveReport(id);
    const markdown = fs.readFileSync(target, 'utf8');
    const stat = fs.statSync(target);
    sendJson(res, 200, {
      ok: true,
      id: dataRel(target),
      markdown,
      mtime: stat.mtimeMs,
      size: stat.size
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/calibration') {
    sendJson(res, 200, {
      ok: true,
      groups: listCalibration(),
      images: listImages()
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/image') {
    const target = normalizePathInput(url.searchParams.get('path'), [
      dataPath('diagnosis', 'images'),
      dataPath('calibration', 'captures')
    ]);
    if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      sendError(res, 404, '图片不存在');
      return true;
    }
    const ext = path.extname(target).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
      sendError(res, 400, '不是图片文件');
      return true;
    }
    const data = fs.readFileSync(target);
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(data);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/artifact') {
    const target = normalizePathInput(url.searchParams.get('path'), [
      dataPath('calibration'),
      dataPath('diagnosis')
    ]);
    if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      sendError(res, 404, '文件不存在');
      return true;
    }
    const stat = fs.statSync(target);
    if (stat.size > 512 * 1024) {
      sendError(res, 413, '文件过大，请在本地查看');
      return true;
    }
    const text = fs.readFileSync(target, 'utf8');
    sendJson(res, 200, { ok: true, path: dataRel(target), text, size: stat.size, mtime: stat.mtimeMs });
    return true;
  }
}

module.exports = { handleReports };
