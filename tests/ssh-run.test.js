'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeInput } = require('../skills/ssh-run.js');

test('远端 stdin 脚本统一使用 LF', () => {
  assert.equal(normalizeInput('echo A\r\nhostname\r\n'), 'echo A\nhostname\n');
  assert.equal(normalizeInput('one\rtwo\r\nthree\n'), 'one\ntwo\nthree\n');
  assert.equal(normalizeInput(null), '');
  assert.equal(normalizeInput(undefined), '');
  assert.equal(normalizeInput(''), '');
});
