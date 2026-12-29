'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeInput, run } = require('../skills/ssh-run.js');

test('远端 stdin 脚本统一使用 LF', () => {
  assert.equal(normalizeInput('echo A\r\nhostname\r\n'), 'echo A\nhostname\n');
  assert.equal(normalizeInput('one\rtwo\r\nthree\n'), 'one\ntwo\nthree\n');
  assert.equal(normalizeInput(null), '');
  assert.equal(normalizeInput(undefined), '');
  assert.equal(normalizeInput(''), '');
});

test('SSH 提前退出且写入大块 stdin 时不触发未捕获 EOF/EPIPE 并保留 stderr', async () => {
  const prevBin = process.env.ROBAN_SSH_BIN;
  process.env.ROBAN_SSH_BIN = process.execPath;
  try {
    const res = await run(
      { remote: { host: 'example.invalid', user: 'lemon', port: 22 } },
      { command: 'bash -s', input: 'A'.repeat(2 * 1024 * 1024), timeoutMs: 5000 }
    );
    assert.notEqual(res.code, 0);
    assert.ok(res.stderr.trim().length > 0);
  } finally {
    if (prevBin === undefined) delete process.env.ROBAN_SSH_BIN;
    else process.env.ROBAN_SSH_BIN = prevBin;
  }
});

test('SSH 客户端不可启动且附带大块 stdin 时正常 reject 且不崩溃', async () => {
  const prevBin = process.env.ROBAN_SSH_BIN;
  process.env.ROBAN_SSH_BIN = 'nonexistent-roban-ssh-bin-for-test';
  try {
    await assert.rejects(
      () => run(
        { remote: { host: 'example.invalid', user: 'lemon', port: 22 } },
        { command: 'bash -s', input: 'B'.repeat(512 * 1024), timeoutMs: 5000 }
      ),
      /无法启动 SSH 客户端/
    );
  } finally {
    if (prevBin === undefined) delete process.env.ROBAN_SSH_BIN;
    else process.env.ROBAN_SSH_BIN = prevBin;
  }
});
