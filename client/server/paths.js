'use strict';

const path = require('path');
const crypto = require('crypto');
const { REPO, DATA_ROOT } = require('./config.js');

function nowIso() {
  return new Date().toISOString();
}

function rel(file) {
  return path.relative(REPO, file).split(path.sep).join('/');
}

function dataPath(...parts) {
  return path.join(DATA_ROOT, ...parts);
}

function dataRel(file) {
  return path.relative(DATA_ROOT, file).split(path.sep).join('/');
}

function within(root, target) {
  const base = path.resolve(root);
  const child = path.resolve(target);
  return child === base || child.startsWith(base + path.sep);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function redactIps(value) {
  return String(value == null ? '' : value).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]');
}

module.exports = { within, nowIso, dataPath, rel, sha256, dataRel, redactIps };
