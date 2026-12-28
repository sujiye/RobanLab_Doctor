'use strict';

// Deliberately no listener, SSH, workflow runner, child process or real model.
// Evaluate only the HTTP layer, with deterministic stubs at its I/O boundaries.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');

function offlineServer() {
  const root = path.resolve(__dirname, '..', 'client');
  const cache = new Map();
  const fake = {
    http: { createServer: handler => handler },
    path, crypto,
    fs: { existsSync: () => false, readdirSync: () => [], readFileSync: () => '# Test rules' },
    child_process: {}, readline: {},
    'workflow/fleet-operations.js': { groupLock: () => null, operations: () => ({}) },
    'workflow/fleet-compare.js': { createFleetCompare: () => ({}) },
    'skills/fleet-registry.js': { list: () => ({ robots: [], summary: { total: 0 } }) },
    'skills/knowledge-engine.js': { getCatalog: () => ({ documents: [] }) },
    'client/model.js': { createModelService: () => ({ status: () => ({ configured: false }) }) }
  };
  const context = vm.createContext({ URL, Buffer, process: { env: {}, version: 'test', platform: 'test' } });
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} };
    cache.set(filename, mod);
    const local = name => {
      if (Object.hasOwn(fake, name)) return fake[name];
      const target = path.resolve(path.dirname(filename), name);
      const key = path.relative(path.dirname(root), target).split(path.sep).join('/');
      if (Object.hasOwn(fake, key)) return fake[key];
      if (key === 'skills' || /^(skills|workflow)\//.test(key)) return Object.freeze({});
      if (!key.startsWith('client/server/')) throw Error('Unexpected dependency ' + name);
      return load(target);
    };
    const source = fs.readFileSync(filename, 'utf8');
    vm.runInContext('(function(module, require, __dirname){\n' + source + '\n})', context,
      { filename })(mod, local, path.dirname(filename));
    return mod.exports;
  }
  const { server } = load(path.join(root, 'server.js'));
  return async (url, body, headers = {}) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
    Object.assign(req, { url, method: body === undefined ? 'GET' : 'POST', headers });
    const response = {};
    await server(req, {
      writeHead(code) { response.status = code; },
      end(data) { response.data = JSON.parse(data); }
    });
    return response;
  };
}

test('HTTP contract: dispatch, no real I/O, 404 and cross-origin protection', async () => {
  const request = offlineServer();
  const status = await request('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.busy, false);
  assert.equal(status.data.activeMotion, null);
  assert.equal(status.data.counts.sessions, 0);
  assert.equal((await request('/api/not-found')).status, 404);
  assert.equal((await request('/api/sessions', '{}', { origin: 'https://foreign.invalid' })).status, 403);
  assert.equal((await request('/api/sessions', 'invalid')).status, 400);
  assert.equal((await request('/api/fleet')).data.summary.total, 0);
  assert.equal((await request('/api/fleet/compare', '{}')).status, 415);
  assert.equal((await request('/api/model')).data.model.configured, false);
  assert.deepEqual((await request('/api/reports')).data.reports, []);
});

test('HTTP contract: session creation, lookup and isolation', async () => {
  const request = offlineServer();
  const created = await request('/api/sessions', JSON.stringify({ title: '离线会话' }));
  assert.equal(created.status, 201);
  const { id } = created.data.session;
  assert.ok(id);
  assert.equal((await request('/api/session?id=' + id)).data.session.title, '离线会话');
  assert.equal((await request('/api/sessions/' + id)).data.session.id, id);
  assert.equal((await request('/api/status')).data.counts.sessions, 1);
  assert.equal((await request('/api/sessions/missing')).status, 404);
  assert.equal((await offlineServer()('/api/sessions/' + id)).status, 404);
});
