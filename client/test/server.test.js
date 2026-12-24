'use strict';
/**
 * 客户端服务集成测试（零 npm 依赖，node:test）。
 *
 * 只使用演示模式 / 假地址验证：
 *   - 静态页面与 API 可用；
 *   - 确认执行必须先有计划（428 PLAN_REQUIRED）；
 *   - 控制读必须逐次批准（428 CONTROL_APPROVAL_REQUIRED）；
 *   - 同一时间只允许一个任务（409 RUN_IN_PROGRESS）；
 *   - 演示 NDJSON → SSE 的完整事件流；
 *   - 报告路径穿越被拒绝；知识库不含原始 IP；
 *   - 模型配置只在服务进程内存，响应/页面不回显 API Key。
 *
 * 不会连接机器人，不会写报告/知识库，也不会调用真实模型端点。
 * 测试服务显式清空模型环境变量，避免误用开发机上的真实 Key。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const REPO = path.join(__dirname, '..', '..');
const MODEL_TEST_KEY = 'sk-integration-test-should-never-leak-0123456789';
let child = null;
let base = '';
let stderr = '';

function jsonRequest(url, method, body) {
  return fetch(base + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
}

async function readJson(response) {
  const data = await response.json();
  return { status: response.status, data };
}

before(async () => {
  child = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
    cwd: REPO,
    env: {
      ...process.env,
      CLIENT_PORT: '0',
      CLIENT_HOST: '127.0.0.1',
      // 单元测试不发起真实 SSH；连接验证由桌面/真实环境验收。
      ROBAN_CONNECT_CHECK: '0',
      ROBAN_MODEL_BASE_URL: 'https://api.deepseek.com/anthropic',
      ROBAN_MODEL: 'deepseek-flash[1m]',
      ROBAN_MODEL_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_API_KEY: '',
      api_key: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`客户端服务启动超时\n${stderr}`));
    }, 12000);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const match = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        rl.close();
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`客户端服务提前退出：${code}\n${stderr}`));
    });
  });
});

after(() => {
  if (child && !child.killed) {
    try { child.kill(); } catch (_) { /* ignore */ }
  }
});

test('静态页面与安全规则 API 可用', async () => {
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /RobanLab Doctor/);
  assert.match(html, /id="composer-host"/);

  const status = await readJson(await fetch(base + '/api/status'));
  assert.equal(status.status, 200);
  assert.equal(status.data.ok, true);
  assert.equal(status.data.safety.ok, true);
  assert.equal(status.data.activeRun, null);

  const attention = await readJson(await fetch(base + '/api/attention'));
  assert.equal(attention.status, 200);
  assert.equal(attention.data.ok, true);
  assert.match(attention.data.markdown, /ATTENTION/);
  assert.equal(attention.data.sha256.length, 64);
});

test('模型配置只保存在服务进程内存，响应与页面不回显 API Key', async () => {
  const initial = await readJson(await fetch(base + '/api/model'));
  assert.equal(initial.status, 200);
  assert.equal(initial.data.ok, true);
  assert.equal(initial.data.model.configured, false);
  assert.equal(initial.data.model.source, 'none');

  const unconfigured = await readJson(await jsonRequest('/api/chat', 'POST', {
    messages: [{ role: 'user', content: 'ping' }]
  }));
  assert.equal(unconfigured.status, 428);
  assert.equal(unconfigured.data.code, 'MODEL_NOT_CONFIGURED');

  const configured = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: MODEL_TEST_KEY,
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash[1m]'
  }));
  assert.equal(configured.status, 200);
  assert.equal(configured.data.model.configured, true);
  assert.equal(configured.data.model.source, 'memory');
  assert.equal(configured.data.model.memoryKeyActive, true);
  assert.doesNotMatch(JSON.stringify(configured.data), /sk-integration-test/);

  const status = await readJson(await fetch(base + '/api/status'));
  assert.equal(status.status, 200);
  assert.equal(status.data.model.configured, true);
  assert.equal(status.data.model.source, 'memory');
  assert.doesNotMatch(JSON.stringify(status.data), /sk-integration-test/);

  const page = await fetch(base + '/');
  assert.doesNotMatch(await page.text(), /sk-integration-test/);

  const cleared = await readJson(await jsonRequest('/api/model/clear', 'POST', {}));
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.model.configured, false);
  assert.equal(cleared.data.model.memoryKeyActive, false);
  assert.doesNotMatch(JSON.stringify(cleared.data), /sk-integration-test/);
});

test('模型配置拒绝不安全端点与非法密钥', async () => {
  const insecure = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: MODEL_TEST_KEY,
    baseUrl: 'http://evil.example/anthropic',
    model: 'deepseek-flash[1m]'
  }));
  assert.equal(insecure.status, 400);

  const credentials = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: MODEL_TEST_KEY,
    baseUrl: 'https://user:pass@api.deepseek.com/anthropic',
    model: 'deepseek-flash[1m]'
  }));
  assert.equal(credentials.status, 400);

  const newline = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: 'bad\nkey',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash[1m]'
  }));
  assert.equal(newline.status, 400);

  const nonAscii = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: 'sk-模型-key',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash[1m]'
  }));
  assert.equal(nonAscii.status, 400);
  assert.match(nonAscii.data.error, /ASCII|中文/i);

  const blankModel = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: MODEL_TEST_KEY,
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: '   '
  }));
  assert.equal(blankModel.status, 400);

  const after = await readJson(await fetch(base + '/api/model'));
  assert.equal(after.data.model.configured, false);
  assert.equal(after.data.model.memoryKeyActive, false);
});

test('DeepSeek 根地址自动补全 /anthropic', async () => {
  const saved = await readJson(await jsonRequest('/api/model/config', 'POST', {
    apiKey: MODEL_TEST_KEY,
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash'
  }));
  assert.equal(saved.status, 200);
  assert.equal(saved.data.model.baseUrl, 'https://api.deepseek.com/anthropic');
  assert.equal(saved.data.model.baseHost, 'api.deepseek.com');
  assert.equal(saved.data.model.model, 'deepseek-flash');

  const status = await readJson(await fetch(base + '/api/model'));
  assert.equal(status.data.model.baseUrl, 'https://api.deepseek.com/anthropic');

  const cleared = await readJson(await jsonRequest('/api/model/clear', 'POST', {}));
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.model.configured, false);
});

test('执行修复必须先在服务端存在有效计划', async () => {
  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'integration-test' }));
  assert.equal(created.status, 201);
  const sessionId = created.data.session.id;

  const connected = await readJson(await jsonRequest('/api/connect', 'POST', {
    sessionId,
    host: '192.0.2.10',
    user: 'lemon',
    port: 22
  }));
  assert.equal(connected.status, 200);
  assert.equal(connected.data.session.robot.host, '192.0.2.10');
  // 测试服务关闭了真实 SSH 验证，因此这里是“已登记但未验证”。
  assert.equal(connected.data.session.robot.sshOk, null);

  const confirm = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId,
    action: 'workflow',
    mode: 'auto',
    approval: { confirmRepair: true, checked: true }
  }));
  assert.equal(confirm.status, 428);
  assert.equal(confirm.data.code, 'PLAN_REQUIRED');

  const badHost = await readJson(await jsonRequest('/api/connect', 'POST', {
    sessionId,
    host: '-oProxyCommand=calc.exe',
    user: 'lemon',
    port: 22
  }));
  assert.equal(badHost.status, 400);

  const badProxy = await readJson(await jsonRequest('/api/connect', 'POST', {
    sessionId,
    host: '192.0.2.10',
    user: 'lemon',
    port: 22,
    proxy: '-oProxyCommand=calc.exe'
  }));
  assert.equal(badProxy.status, 400);
  assert.match(badProxy.data.error, /host:port/);
});

test('控制读必须逐次批准', async () => {
  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'control-test' }));
  const sessionId = created.data.session.id;
  await jsonRequest('/api/connect', 'POST', { sessionId, host: '192.0.2.11' });

  const run = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId,
    action: 'joint-identify',
    params: { phase: 'baseline' },
    approval: {}
  }));
  assert.equal(run.status, 428);
  assert.equal(run.data.code, 'CONTROL_APPROVAL_REQUIRED');
});

test('演示事件流完整，且同一时间只允许一个任务', async () => {
  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'demo-test' }));
  const sessionId = created.data.session.id;

  const first = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId,
    action: 'demo',
    scenario: 'camera'
  }));
  assert.equal(first.status, 202);
  assert.equal(first.data.ok, true);
  assert.equal(first.data.demo, true);

  const second = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId,
    action: 'demo',
    scenario: 'healthy'
  }));
  assert.equal(second.status, 409);
  assert.equal(second.data.code, 'RUN_IN_PROGRESS');

  const stream = await fetch(`${base}/api/runs/${first.data.runId}/events`);
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type') || '', /text\/event-stream/);
  const raw = await stream.text();
  const events = raw
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));

  assert.ok(events.some((event) => event.type === 'rules'));
  assert.ok(events.some((event) => event.type === 'phase' && event.id === 'selfcheck' && event.status === 'done'));
  const result = events.find((event) => event.type === 'result');
  assert.ok(result);
  assert.equal(result.data.demo, true);
  assert.ok(Array.isArray(result.data.checks) && result.data.checks.length >= 20);
  assert.ok(result.data.plans.length >= 1);
  assert.equal(result.data.reportPath, null);

  const end = events.find((event) => event.type === 'run-end');
  assert.ok(end);
  assert.equal(end.ok, true);

  const status = await readJson(await fetch(base + '/api/status'));
  assert.equal(status.data.activeRun, null);
});

test('报告路径穿越被拒绝，知识库展示已脱敏', async () => {
  const traversal = await fetch(base + '/api/report?id=' + encodeURIComponent('../package.json'));
  assert.equal(traversal.status, 400);

  const kbResponse = await fetch(base + '/api/kb');
  assert.equal(kbResponse.status, 200);
  const kb = await kbResponse.json();
  assert.ok(kb.cases.length >= 5);
  const text = JSON.stringify(kb);
  assert.doesNotMatch(text, /\b(?:\d{1,3}\.){3}\d{1,3}\b/);

  const reports = await readJson(await fetch(base + '/api/reports'));
  assert.equal(reports.status, 200);
  assert.ok(reports.data.reports.length >= 1);
  const id = reports.data.reports[0].id;
  const report = await readJson(await fetch(base + '/api/report?id=' + encodeURIComponent(id)));
  assert.equal(report.status, 200);
  assert.ok(report.data.markdown.length > 0);
});

test('未知 action 不会变成任意命令执行', async () => {
  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'unknown-action' }));
  const sessionId = created.data.session.id;
  const run = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId,
    action: 'shell',
    params: { command: 'whoami' }
  }));
  assert.equal(run.status, 400);
});

test('跨站 POST 被 Origin 检查拒绝', async () => {
  const response = await fetch(base + '/api/sessions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil.example'
    },
    body: JSON.stringify({ title: 'csrf' })
  });
  assert.equal(response.status, 403);
  const data = await response.json();
  assert.match(data.error, /跨站/);
});
