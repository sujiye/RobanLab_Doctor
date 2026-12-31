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
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const REPO = path.join(__dirname, '..', '..');
const MODEL_TEST_KEY = 'sk-integration-test-should-never-leak-0123456789';
const CODE_SANDBOX_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-client-code-test-'));
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-client-data-test-'));

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

copyDirRecursive(path.join(REPO, 'kb'), path.join(TEST_DATA_DIR, 'kb'));
fs.mkdirSync(path.join(TEST_DATA_DIR, 'reports'), { recursive: true });
fs.writeFileSync(
  path.join(TEST_DATA_DIR, 'reports', 'roban-selfcheck-sample.md'),
  '# Roban 自检报告（测试样例）\n\n- 状态：OK\n',
  'utf8'
);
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
      ROBAN_DATA_DIR: TEST_DATA_DIR,
      CLIENT_CODE_LOCAL_ROOTS: CODE_SANDBOX_DIR,
      CLIENT_CODE_NO_REPORT: '1',
      ROBAN_MODEL_BASE_URL: 'https://api.deepseek.com/anthropic',
      ROBAN_MODEL: 'deepseek-flash[1m]',
      ROBAN_MODEL_API_KEY: '',
      DEEPSEEK_API_KEY: '',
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
  try { fs.rmSync(CODE_SANDBOX_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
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

test('学生代码修复后端 API：inspect → preview → 门禁校验 → apply → backups → rollback 完整闭环', async () => {
  const scriptPath = path.join(CODE_SANDBOX_DIR, 'student_cam.py');
  const original = [
    'import json',
    'CAM_TOPIC = "/chin_cam/image"',
    'def get_topic():',
    '    return CAM_TOPIC',
    ''
  ].join('\n');
  fs.writeFileSync(scriptPath, original, 'utf8');

  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'code-api-test' }));
  const sessionId = created.data.session.id;

  // 1. 代码修复已取消目录白名单限制：允许检查白名单外脚本；敏感文件仍被阻断
  const outside = await readJson(await jsonRequest('/api/code/inspect', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: path.join(REPO, 'package.json'),
    allowedRoots: [CODE_SANDBOX_DIR]
  }));
  assert.equal(outside.status, 200, JSON.stringify(outside.data));
  assert.equal(outside.data.ok, true);
  assert.equal(outside.data.inspection.targetPath, path.resolve(REPO, 'package.json'));
  const forbidden = await readJson(await jsonRequest('/api/code/inspect', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: path.join(REPO, 'offset.yaml')
  }));
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.data.code, 'FORBIDDEN_PATH');

  // 2. 只读静态检查捕获 ROS 话题拼写错误
  const inspected = await readJson(await jsonRequest('/api/code/inspect', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: scriptPath
  }));
  assert.equal(inspected.status, 200);
  assert.equal(inspected.data.inspection.summary.status, 'FAIL');
  const baseHash = inspected.data.inspection.baseHash;

  // 3. 未先 preview 直接 apply 必须被 428 PLAN_REQUIRED 拦下
  const noPlan = await readJson(await jsonRequest('/api/code/apply', 'POST', {
    sessionId,
    planId: 'non-existent',
    confirm: true
  }));
  assert.equal(noPlan.status, 428);
  assert.equal(noPlan.data.code, 'PLAN_REQUIRED');

  // 4. preview 生成 planId 与 Unified Diff，不写文件
  const edits = [{ oldText: 'CAM_TOPIC = "/chin_cam/image"', newText: 'CAM_TOPIC = "/chin_camera/image"' }];
  const preview = await readJson(await jsonRequest('/api/code/preview', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: scriptPath,
    edits,
    reason: '修正下巴相机话题名'
  }));
  assert.equal(preview.status, 200);
  assert.ok(preview.data.planId);
  assert.equal(preview.data.preview.canApply, true);
  assert.match(preview.data.preview.diff.unified, /\+CAM_TOPIC = "\/chin_camera\/image"/);
  assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);

  // 5. 未 confirm=true 时拒绝 apply
  const noConfirm = await readJson(await jsonRequest('/api/code/apply', 'POST', {
    sessionId,
    planId: preview.data.planId,
    confirm: false
  }));
  assert.equal(noConfirm.status, 428);
  assert.equal(noConfirm.data.code, 'CONFIRM_REQUIRED');

  // 6. 确认 apply：写入补丁、备份、复测通过
  const applied = await readJson(await jsonRequest('/api/code/apply', 'POST', {
    sessionId,
    planId: preview.data.planId,
    expectedBaseHash: baseHash,
    confirm: true
  }));
  assert.equal(applied.status, 200);
  assert.equal(applied.data.apply.verificationStatus, 'static_verified');
  assert.equal(applied.data.apply.delta.afterBlockingCount, 0);
  assert.match(fs.readFileSync(scriptPath, 'utf8'), /\/chin_camera\/image/);

  // 7. 同一 planId 一次性消费，重复提交被 428 拒绝
  const reused = await readJson(await jsonRequest('/api/code/apply', 'POST', {
    sessionId,
    planId: preview.data.planId,
    confirm: true
  }));
  assert.equal(reused.status, 428);
  assert.equal(reused.data.code, 'PLAN_REQUIRED');

  // 8. 查询备份列表并执行回滚
  const backups = await readJson(await fetch(`${base}/api/code/backups?sessionId=${encodeURIComponent(sessionId)}`));
  assert.equal(backups.status, 200);
  assert.equal(backups.data.backups.length, 1);
  const backupPath = backups.data.backups[0].backupPath;

  const rolled = await readJson(await jsonRequest('/api/code/rollback', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: scriptPath,
    backupPath,
    confirm: true
  }));
  assert.equal(rolled.status, 200);
  assert.equal(rolled.data.rollback.restoredHash, baseHash);
  assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);
});

test('DeepSeek 类 Agent 诊断 API：/api/code/diagnose → generate-fix 预检 planId → /api/code/apply 确认落盘', async () => {
  const scriptPath = path.join(CODE_SANDBOX_DIR, 'agent_demo.py');
  const original = 'import json\nTOPIC = "/chin_cam/image"\ndef run():\n    return TOPIC\n';
  fs.writeFileSync(scriptPath, original, 'utf8');

  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'code-agent-api' }));
  const sessionId = created.data.session.id;

  // 1. 未配置模型 Key 时返回 428 MODEL_NOT_CONFIGURED
  const noKey = await readJson(await jsonRequest('/api/code/diagnose', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: scriptPath,
    symptom: '下巴相机没图像'
  }));
  assert.equal(noKey.status, 428);
  assert.equal(noKey.data.code, 'MODEL_NOT_CONFIGURED');

  // 2. 启动本地模拟 DeepSeek Anthropic 端点，走完整真实 HTTP 诊断 → 自动生成 planId → apply → rollback
  let round = 0;
  const mockDs = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      round += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (round === 2) {
        res.end(JSON.stringify({
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: 'tu_1',
            name: 'preview_code_patch',
            input: {
              reason: 'Agent 修复下巴相机话题拼写',
              edits: [{ oldText: 'TOPIC = "/chin_cam/image"', newText: 'TOPIC = "/chin_camera/image"' }]
            }
          }],
          usage: { input_tokens: 200, output_tokens: 50 }
        }));
        return;
      }
      res.end(JSON.stringify({
        stop_reason: 'tool_use',
        content: [{
          type: 'tool_use',
          id: 'tu_2',
          name: 'finish_diagnosis',
          input: {
            faultCategory: round === 1 ? 'student_software' : 'insufficient_evidence',
            confidence: 'confirmed',
            summary: round === 1 ? '脚本第 2 行话题拼写错误' : '静态检查已通过',
            nextSteps: ['点击确认应用补丁']
          }
        }],
        usage: { input_tokens: 240, output_tokens: 60 }
      }));
    });
  });
  await new Promise((resolve) => mockDs.listen(0, '127.0.0.1', resolve));
  const mockPort = mockDs.address().port;

  try {
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    const diag = await readJson(await jsonRequest('/api/code/diagnose', 'POST', {
      sessionId,
      mode: 'local',
      targetPath: scriptPath,
      symptom: '下巴相机收不到图像'
    }));
    assert.equal(diag.status, 200);
    assert.equal(diag.data.agent.diagnosis.faultCategory, 'student_software');
    assert.equal('planId' in diag.data, false);
    assert.equal('proposedPatch' in diag.data.agent, false);
    assert.doesNotMatch(JSON.stringify(diag.data), /sk-integration-test/);
    // 诊断阶段绝不改写原文件
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);

    const generate = () => jsonRequest('/api/code/generate-fix', 'POST', {
      sessionId, mode: 'local', targetPath: scriptPath, diagnosis: diag.data.agent.diagnosis
    }).then(readJson);
    fs.writeFileSync(scriptPath, original + '# changed\n');
    assert.equal((await generate()).data.code, 'HASH_MISMATCH');
    fs.writeFileSync(scriptPath, original);
    const generated = await generate();
    assert.equal(generated.status, 200);
    assert.ok(generated.data.planId);
    assert.equal(generated.data.fixer.proposedPatch.preview.canApply, true);
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);
    const applied = await readJson(await jsonRequest('/api/code/apply', 'POST', {
      sessionId,
      planId: generated.data.planId,
      recheckAfterApply: true,
      confirm: true
    }));
    assert.equal(applied.status, 200);
    assert.equal(applied.data.apply.verificationStatus, 'static_verified');
    assert.match(fs.readFileSync(scriptPath, 'utf8'), /\/chin_camera\/image/);
    assert.equal(applied.data.postFixDiagnosis.diagnosis.shouldRepairCode, false);
    assert.equal(applied.data.postFixDiagnosis.inspection.baseHash, applied.data.apply.newHash);
    assert.equal((await generate()).data.code, 'NOT_STUDENT_SOFTWARE');
    assert.equal(round, 3);
    const replay = await jsonRequest('/api/code/apply', 'POST', {
      sessionId, planId: generated.data.planId, confirm: true
    });
    assert.equal(replay.status, 428);
    const rollback = await jsonRequest('/api/code/rollback', 'POST', {
      sessionId, mode: 'local', targetPath: scriptPath, backupPath: applied.data.backup.backupPath, confirm: true
    });
    assert.equal(rollback.status, 200);
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mockDs.close();
  }
});

test('标准运动 HTTP 预演、一次性审批、观察与机器人切换', async () => {
  const request = async (url,body) => readJson(await jsonRequest('/api/'+url,body ? 'POST':'GET',body));
  const sessionId = (await request('sessions',{})).data.session.id;
  const post = (name,body) => request('motion/'+name,{sessionId,...body});
  const registry = await request('motion/registry');
  assert.equal(registry.data.joints.length,22);
  assert.equal(registry.data.coverage.hardwareApprovedCoverage,0);
  assert.ok((await request('motion/case?id=SJ-21')).data.previewFrames.length > 1);
  // 参数化只读预演：合法参数生效，非法/非有限/越界参数明确返回 400
  const scaledCase = await request('motion/case?id=CP-ARMS-FULL&scale=0.5&speedDegPerSec=12');
  assert.equal(scaledCase.status, 200);
  assert.equal(scaledCase.data.plan.scale, 0.5);
  assert.equal((await request('motion/case?id=SJ-21&amplitudeDeg=abc')).status, 400);
  assert.equal((await request('motion/case?id=SJ-21&speedDegPerSec=Infinity')).status, 400);
  assert.equal((await request('motion/case?id=SJ-21&amplitudeDeg=999')).status, 400);
  const approved = {confirm:true,motionApproved:true,stopPlan:'现场急停',operatorPresent:true,
    workspaceClear:true,supportConfirmed:true,mode:'simulate'};
  assert.equal((await post('prepare',{testId:'SJ-21',params:{amplitudeDeg:100}})).status,400);
  assert.equal((await post('execute',approved)).status,428);
  const arms = {testId:'CP-ARMS-FULL',params:{scale:.5}};
  assert.equal((await post('prepare',{...arms,disabledJointIds:[14]})).status,409);
  const half = (await post('prepare',arms)).data;
  assert.equal(half.plan.scale,.5);
  const attempt = {...approved,motionPlanId:half.motionPlanId};
  assert.equal((await post('execute',{...attempt,disabledJointIds:[14]})).status,409);
  assert.equal((await post('execute',{...attempt,params:{scale:1}})).status,409);
  const legRes = await post('prepare',{testId:'CP-LEGS-ROLL-YAW-SUSPENDED'});
  assert.equal(legRes.status,200);
  const leg = legRes.data;
  assert.equal((await post('execute',{...approved,motionPlanId:leg.motionPlanId})).status,428);
  const {motionPlanId} = (await post('prepare',{testId:'SJ-21'})).data;
  const input = {...approved,motionPlanId};
  assert.equal((await post('execute',{...input,motionApproved:false})).status,428);
  assert.equal((await post('execute',{...input,stopPlan:' '})).status,428);
  const result = await post('execute',input);
  assert.equal(result.status,200);
  assert.equal(result.data.verdict,'inconclusive');
  assert.equal((await post('execute',input)).status,428);
  const observed = await post('observe',{executionId:result.data.executionId,
    observation:{physicalMotionMatchesPreview:true,directionCorrect:true}});
  assert.equal(observed.data.verdict,'pass');
  const history = await request('motion/executions?sessionId='+sessionId);
  assert.equal(history.data.executions[0].triage,'student_software');
  for (const action of ['connect','disconnect']) {
    const p = (await post('prepare',{testId:'SJ-22'})).data;
    await request(action,{sessionId,host:'example.invalid'});
    assert.equal((await post('execute',{...approved,motionPlanId:p.motionPlanId})).status,409);
  }
});

test('分层知识库 HTTP API：/api/knowledge/catalog、/search 与 /heatmap 闭环及参数校验', async () => {
  const catalog = await readJson(await jsonRequest('/api/knowledge/catalog', 'GET'));
  assert.equal(catalog.status, 200);
  assert.equal(catalog.data.ok, true);
  assert.equal(catalog.data.layers.length, 4);
  assert.ok(catalog.data.K1.robotProfiles.length >= 2);
  assert.ok(catalog.data.K2.experiments.length >= 7);
  assert.ok(catalog.data.K3.officialManualsCount >= 10);
  assert.ok(catalog.data.K3.sourceDigestsCount >= 4);

  const missingQ = await readJson(await jsonRequest('/api/knowledge/search', 'GET'));
  assert.equal(missingQ.status, 400);

  const badLayer = await readJson(await jsonRequest('/api/knowledge/heatmap?layer=INVALID', 'GET'));
  assert.equal(badLayer.status, 400);

  const badDays = await readJson(await jsonRequest('/api/knowledge/heatmap?days=-3', 'GET'));
  assert.equal(badDays.status, 400);

  const floatDays = await readJson(await jsonRequest('/api/knowledge/heatmap?days=0.2', 'GET'));
  assert.equal(floatDays.status, 400);

  const badLayers = await readJson(await jsonRequest('/api/knowledge/search?q=BodyHub&layers=BAD', 'GET'));
  assert.equal(badLayers.status, 400);

  const badLimit = await readJson(await jsonRequest('/api/knowledge/search?q=BodyHub&limit=bad', 'GET'));
  assert.equal(badLimit.status, 400);

  const floatLimit = await readJson(await jsonRequest('/api/knowledge/search?q=BodyHub&limit=1.2', 'GET'));
  assert.equal(floatLimit.status, 400);

  const beforeMap = await readJson(await jsonRequest('/api/knowledge/heatmap', 'GET'));
  assert.equal(beforeMap.status, 200);
  const beforeCalls = beforeMap.data.totals.totalCalls;

  // 带明文凭据（含中文 JSON 键、中文引号与转义引号）的 HTTP 搜索必须完整脱敏，热力图不得回显明文
  const search1 = await readJson(await jsonRequest('/api/knowledge/search?q=' + encodeURIComponent('下巴相机 黑屏 password="DEMO secret" 密码：“CN_QUOTE_PASS” {"密码":"CnPass123","password":"Esc\\"PartTwo"}'), 'GET'));
  assert.equal(search1.status, 200);
  assert.equal(search1.data.domain, 'camera');
  assert.ok(search1.data.layers.K3.length >= 1);
  assert.ok(search1.data.layers.K4.length >= 1);

  // limit=25 与底层 searchManuals 上限一致
  const searchMax = await readJson(await jsonRequest('/api/knowledge/search?layers=K3&q=BodyHub&limit=25&recordTelemetry=0', 'GET'));
  assert.equal(searchMax.status, 200);
  assert.ok(searchMax.data.layers.K3.length > 20 && searchMax.data.layers.K3.length <= 25);

  const search2 = await readJson(await jsonRequest('/api/knowledge/search?q=' + encodeURIComponent('GetServoPositionAll'), 'GET'));
  assert.equal(search2.status, 200);
  assert.ok(search2.data.layers.K1.length >= 1);
  assert.ok(search2.data.layers.K3.some((h) => h.sourceKind === 'source_digest'));

  const afterMap = await readJson(await jsonRequest('/api/knowledge/heatmap', 'GET'));
  assert.equal(afterMap.status, 200);
  assert.ok(afterMap.data.totals.totalCalls > beforeCalls);
  assert.equal(afterMap.data.axes.rows.length, 4);
  assert.equal(afterMap.data.axes.cols.length, 9);
  assert.ok(afterMap.data.matrix.some((cell) => cell.colId === 'camera' && cell.calls > 0));
  assert.ok(afterMap.data.recentCitations.length >= 2);
  const mapJson = JSON.stringify(afterMap.data);
  assert.ok(!mapJson.includes('DEMO secret'), '热力图不得回显带引号明文密码');
  assert.ok(!mapJson.includes('CN_QUOTE_PASS'), '热力图不得回显中文引号密码');
  assert.ok(!mapJson.includes('CnPass123'), '热力图不得回显中文 JSON 键密码');
  assert.ok(!mapJson.includes('PartTwo'), '热力图不得回显含转义引号的密码');

  // 课程视图过滤 + 精确原文接口 /api/knowledge/item 闭环
  const courseCatalog = await readJson(await jsonRequest('/api/knowledge/catalog?scope=course', 'GET'));
  assert.equal(courseCatalog.status, 200);
  assert.equal(courseCatalog.data.K1.robotProfiles.length, 2);
  assert.equal(courseCatalog.data.K3.documents.length, 17);
  assert.ok(courseCatalog.data.K3.documents.every((d) => d.sourceKind !== 'project_design'));

  const k3Item = await readJson(await jsonRequest('/api/knowledge/item?layer=K3&id=' + encodeURIComponent('Roban零点调试-1-') + '&page=2&courseOnly=1', 'GET'));
  assert.equal(k3Item.status, 200);
  assert.equal(k3Item.data.navigation.page, 2);
  assert.ok(k3Item.data.sources.some((s) => s.kind === 'pdf' && s.relativePath === 'manuals/pdf/Roban零点调试(1).pdf'));

  const hiddenProj = await readJson(await jsonRequest('/api/knowledge/item?layer=K3&id=' + encodeURIComponent('RobanLab_Doctor_技术调研报告_v1.0') + '&courseOnly=1', 'GET'));
  assert.equal(hiddenProj.status, 404);

  const badPage = await readJson(await jsonRequest('/api/knowledge/item?layer=K3&id=INDEX&page=0', 'GET'));
  assert.equal(badPage.status, 400);

  const badGroup = await readJson(await jsonRequest('/api/knowledge/heatmap?callerGroup=invalid', 'GET'));
  assert.equal(badGroup.status, 400);
});

test('ROBAN_KB_DIR 环境变量优先级高于 ROBAN_DATA_DIR/kb', async () => {
  const customKb = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-custom-kb-'));
  const customData = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-custom-data-'));
  copyDirRecursive(path.join(REPO, 'kb', 'cases'), path.join(customKb, 'cases'));
  let proc = null;
  try {
    proc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
      cwd: REPO,
      env: {
        ...process.env,
        CLIENT_PORT: '0',
        CLIENT_HOST: '127.0.0.1',
        ROBAN_CONNECT_CHECK: '0',
        ROBAN_DATA_DIR: customData,
        ROBAN_KB_DIR: customKb
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const urlBase = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('子服务启动超时')), 10000);
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        const m = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(t);
          rl.close();
          resolve(`http://127.0.0.1:${m[1]}`);
        }
      });
    });
    const res = await fetch(`${urlBase}/api/knowledge/search?q=${encodeURIComponent('零点 备份')}`);
    assert.equal(res.status, 200);
    assert.equal(fs.existsSync(path.join(customKb, 'knowledge-usage.jsonl')), true);
    assert.equal(fs.existsSync(path.join(customData, 'kb', 'knowledge-usage.jsonl')), false);
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(customKb, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    try { fs.rmSync(customData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

/* ------------------- 对话 Agent 自主调查（DSH 式工具循环） ------------------- */

function startAgentModelMock() {
  const state = { chatQueue: [], chatRequests: [], plainRequests: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk.toString(); });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (_) { /* ignore */ }
      if (body.stream === true) {
        state.chatRequests.push(body);
        const turn = state.chatQueue.shift() || { text: '（脚本回合已用尽）' };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } });
        let index = 0;
        const textChunks = Array.isArray(turn.deltas) ? turn.deltas : (turn.text ? [turn.text] : []);
        if (textChunks.length) {
          send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
          for (const chunk of textChunks) {
            send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: chunk } });
          }
          send({ type: 'content_block_stop', index });
          index += 1;
        }
        for (const call of turn.tools || []) {
          send({
            type: 'content_block_start', index,
            content_block: { type: 'tool_use', id: call.id || `toolu_${index}`, name: call.name, input: {} }
          });
          send({
            type: 'content_block_delta', index,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input || {}) }
          });
          send({ type: 'content_block_stop', index });
          index += 1;
        }
        const hasTools = Array.isArray(turn.tools) && turn.tools.length > 0;
        send({
          type: 'message_delta',
          delta: { stop_reason: hasTools ? 'tool_use' : 'end_turn' },
          usage: { output_tokens: 20 }
        });
        send({ type: 'message_stop' });
        res.end();
        return;
      }
      state.plainRequests.push(body);
      const toolNames = (body.tools || []).map((tool) => tool.name);
      let payload;
      if (toolNames.includes('finish_diagnosis')) {
        payload = {
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use', id: 'tu_diag', name: 'finish_diagnosis',
            input: {
              faultCategory: 'student_software', confidence: 'confirmed',
              summary: '脚本第 2 行话题拼写错误（/chin_cam/image）',
              rootCauses: [{ cause: '话题拼写错误', category: 'student_software', evidence: 'line 2' }],
              evidenceRefs: ['line 2: TOPIC = "/chin_cam/image"'],
              nextSteps: ['应用最小补丁改为 /chin_camera/image']
            }
          }],
          usage: { input_tokens: 100, output_tokens: 30 }
        };
      } else if (toolNames.includes('preview_code_patch')) {
        payload = {
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use', id: 'tu_fix', name: 'preview_code_patch',
            input: {
              reason: '修复下巴相机话题拼写',
              edits: [{ oldText: 'TOPIC = "/chin_cam/image"', newText: 'TOPIC = "/chin_camera/image"' }]
            }
          }],
          usage: { input_tokens: 100, output_tokens: 30 }
        };
      } else {
        payload = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  return { state, server };
}

async function readSseEvents(response) {
  const text = await response.text();
  const events = [];
  for (const block of text.split(/\r?\n\r?\n+/)) {
    const line = block.split(/\r?\n/).find((item) => item.startsWith('data: '));
    if (!line) continue;
    try { events.push(JSON.parse(line.slice(6))); } catch (_) { /* ignore */ }
  }
  return { events, text };
}

test('对话 Agent 自主多轮调查：读仓库 → 学生代码诊断 Agent → 手册 → 提议 code_repair（未写文件）', async () => {
  const scriptPath = path.join(CODE_SANDBOX_DIR, 'agent_loop_demo.py');
  const original = 'import json\nTOPIC = "/chin_cam/image"\ndef run():\n    return TOPIC\n';
  fs.writeFileSync(scriptPath, original, 'utf8');
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'agent-loop' }));
    const sessionId = created.data.session.id;
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    mock.state.chatQueue.push(
      { tools: [{ name: 'read_repo_file', input: { path: 'skills/robot-read.js', startLine: 1, endLine: 12 } }] },
      { tools: [{ name: 'diagnose_student_code', input: { targetPath: scriptPath, symptom: '下巴相机没图像' } }] },
      { tools: [{ name: 'search_manuals', input: { query: 'chin_camera', limit: 3 } }] },
      {
        tools: [{
          name: 'propose_action',
          input: {
            action: 'code_repair',
            reason: '修复下巴相机话题拼写',
            targetPath: scriptPath,
            edits: [{ oldText: 'TOPIC = "/chin_cam/image"', newText: 'TOPIC = "/chin_camera/image"' }]
          }
        }]
      }
    );

    const response = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '学生脚本 agent_loop_demo.py 下巴相机没图像，帮我看看' }],
      context: { robot: { connected: false } }
    });
    assert.equal(response.status, 200);
    const { events, text } = await readSseEvents(response);
    const starts = events.filter((ev) => ev.type === 'tool_start');
    const dones = events.filter((ev) => ev.type === 'tool_done');
    const proposalEvent = events.find((ev) => ev.type === 'proposal');
    assert.deepEqual(starts.map((ev) => ev.name), ['read_repo_file', 'diagnose_student_code', 'search_manuals']);
    assert.equal(dones.length, 3);
    assert.ok(dones.every((ev) => ev.ok === true), JSON.stringify(dones));
    assert.match(dones[0].summary, /skills\/robot-read\.js/);
    assert.match(dones[1].summary, /student_software/);
    assert.match(dones[1].summary, /已生成补丁草案/);
    assert.match(dones[2].summary, /手册.*片段/);
    assert.ok(proposalEvent, '应收到 propose_action 动作卡');
    assert.equal(proposalEvent.action, 'code_repair');
    assert.equal(proposalEvent.params.targetPath, scriptPath);
    assert.equal(proposalEvent.params.edits[0].newText, 'TOPIC = "/chin_camera/image"');
    // 文件在用户确认写入前保持不变
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), original);
    // 模型确实多轮（>旧上限 3）拿到工具结果；本轮共 4 次模型请求
    assert.equal(mock.state.chatRequests.length, 4);
    assert.match(JSON.stringify(mock.state.chatRequests[1].messages), /robot-read\.js/);
    assert.match(JSON.stringify(mock.state.chatRequests[2].messages), /student_software/);
    assert.match(JSON.stringify(mock.state.chatRequests[3].messages), /chin_camera\/image/);
    // 学生代码诊断 Agent 与补丁生成器各自调用了模型（非流式）
    assert.ok(mock.state.plainRequests.length >= 2);
    assert.doesNotMatch(text, /sk-integration-test/);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('Agent 工具边界：路径穿越 / 未连接机器人 / 非法工作流模式被拒绝，高风险描述阻断远程工具', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'agent-guard' }));
    const sessionId = created.data.session.id;
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    mock.state.chatQueue.push(
      { tools: [{ name: 'read_repo_file', input: { path: '../../.env' } }] },
      { tools: [{ name: 'robot_run_tests', input: { tests: ['joints'] } }] },
      { tools: [{ name: 'robot_ssh_read', input: { command: 'rostopic list' } }] },
      { tools: [{ name: 'run_diagnosis_workflow', input: { mode: 'selfcheck' } }] },
      { tools: [{ name: 'run_diagnosis_workflow', input: { mode: 'confirm' } }] },
      { text: '当前会话未连接机器人，无法自动取证实测；请先连接机器人后再诊断。' }
    );
    const response = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '机器人不动了，帮我看看' }],
      context: { robot: { connected: false } }
    });
    assert.equal(response.status, 200);
    const { events } = await readSseEvents(response);
    const dones = events.filter((ev) => ev.type === 'tool_done');
    assert.equal(dones.length, 5);
    assert.ok(dones.every((ev) => ev.ok === false), JSON.stringify(dones));
    assert.match(dones[0].summary, /路径不合法/);
    assert.match(dones[1].summary, /尚未连接机器人/);
    assert.match(dones[2].summary, /尚未连接机器人/);
    assert.match(dones[3].summary, /尚未连接机器人/);
    assert.match(dones[4].summary, /不支持的只读工作流模式/);
    assert.equal(events.some((ev) => ev.type === 'proposal'), false);
    assert.equal(mock.state.chatRequests.length, 6);
    assert.ok(events.some((ev) => ev.type === 'delta' && /未连接机器人/.test(ev.text)));

    // 高风险描述：即使模型尝试调用机器人工具，也在服务端被拦截
    mock.state.chatQueue.push(
      { tools: [{ name: 'robot_run_tests', input: { tests: ['joints'] } }] },
      { text: '检测到冒烟/焦味等高风险信号：请立即停止机器人并人工断电检查。' }
    );
    const red = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '机器人关节冒烟了还有焦味' }],
      context: { robot: { connected: false } }
    });
    const redEvents = (await readSseEvents(red)).events;
    const redDone = redEvents.find((ev) => ev.type === 'tool_done');
    assert.equal(redDone.ok, false);
    assert.match(redDone.summary, /高风险信号/);
    const lastChatRequest = mock.state.chatRequests[mock.state.chatRequests.length - 1];
    assert.match(JSON.stringify(lastChatRequest.messages), /高风险信号/);
    assert.equal(redEvents.some((ev) => ev.type === 'proposal'), false);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('Agent 自主运行只读工作流：selfcheck 完成并返回证据（TEST-NET 不可达地址，不接触真实机器人）', {
  skip: require('child_process').spawnSync('ssh', ['-V'], { windowsHide: true }).error ? '本机没有 ssh 客户端' : false
}, async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'agent-workflow' }));
    const sessionId = created.data.session.id;
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);
    // TEST-NET-1（RFC 5737）保留地址：不会有真实机器人；ROBAN_CONNECT_CHECK=0 时直接登记会话地址
    const connected = await jsonRequest('/api/connect', 'POST', { sessionId, host: '192.0.2.10', user: 'lemon', port: 22 });
    assert.equal(connected.status, 200);

    mock.state.chatQueue.push(
      { tools: [{ name: 'run_diagnosis_workflow', input: { mode: 'selfcheck', reason: '先做一次只读自检' } }] },
      { text: '自检已完成：SSH 连接超时，未取得远程数据，请检查机器人电源与网络。' }
    );
    const response = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '帮我检查一下机器人状态' }],
      context: { robot: { connected: true } }
    });
    assert.equal(response.status, 200);
    const { events } = await readSseEvents(response);
    const done = events.find((ev) => ev.type === 'tool_done' && ev.name === 'run_diagnosis_workflow');
    assert.ok(done, '应收到 run_diagnosis_workflow 的 tool_done');
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.match(done.summary, /selfcheck/);
    assert.match(done.summary, /fail 1/);
    // 模型下一轮收到的是紧凑证据，且机器人地址不进模型上下文/工具结果
    const second = JSON.stringify(mock.state.chatRequests[1].messages);
    assert.match(second, /\\"checks\\"/);
    assert.match(second, /SSH 连接失败/);
    assert.doesNotMatch(second, /192\.0\.2\.10/);
    // 第二次模型请求收到的工具结果包含结构化证据，且无地址泄漏
    assert.equal(mock.state.chatRequests.length, 2);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('网关把 DSML 工具调用当普通文本返回时：流式屏蔽并从 text 恢复为工具调用继续 Agent 循环', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'agent-dsml' }));
    const sessionId = created.data.session.id;
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);
    const body = '<|DSML|calls><|DSML|invoke name="read_repo_file"><|DSML|parameter name="path" string="true">README.md</|DSML|parameter></|DSML|invoke></|DSML|calls>';
    mock.state.chatQueue.push(
      {
        deltas: [
          '我先确认仓库说明。\n<|DS',
          'ML|cal',
          'ls>' + body.slice(body.indexOf('<|DSML|invoke'))
        ]
      },
      { text: '已读取 README：这是 RobanLab Doctor 项目。' }
    );
    const response = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '读一下 README 并总结' }],
      context: {}
    });
    assert.equal(response.status, 200);
    const { events } = await readSseEvents(response);
    let streamed = '';
    for (const ev of events) if (ev.type === 'delta') streamed += ev.text;
    assert.doesNotMatch(streamed, /DSML/);
    assert.match(streamed, /我先确认仓库说明/);
    assert.match(streamed, /已读取 README/);
    const starts = events.filter((ev) => ev.type === 'tool_start');
    assert.deepEqual(starts.map((ev) => ev.name), ['read_repo_file']);
    const done = events.find((ev) => ev.type === 'tool_done' && ev.name === 'read_repo_file');
    assert.ok(done && done.ok === true, JSON.stringify(done));
    assert.equal(mock.state.chatRequests.length, 2);
    const second = JSON.stringify(mock.state.chatRequests[1].messages);
    assert.match(second, /RobanLab Doctor/);
    assert.doesNotMatch(streamed, /sk-integration-test/);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('robot_exec 全权限分级：grep 不再被关键词误拦，高危转 exec_confirm 动作卡；/api/robot/exec 必须 confirm=true', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'agent-exec' }));
    const sessionId = created.data.session.id;
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    // 接口门禁：无 confirm 拒绝；无机器人拒绝
    const noConfirm = await readJson(await jsonRequest('/api/robot/exec', 'POST', { sessionId, command: 'id' }));
    assert.equal(noConfirm.status, 428);
    assert.equal(noConfirm.data.code, 'CONFIRM_REQUIRED');
    const noRobot = await readJson(await jsonRequest('/api/robot/exec', 'POST', { sessionId, command: 'id', confirm: true }));
    assert.equal(noRobot.status, 409);
    assert.equal(noRobot.data.code, 'ROBOT_NOT_CONNECTED');

    const grepCmd = 'grep -rn "StateJump\\|reboot" /home/lemon/student_ws/a.py | head -5';
    const stateJump = "rosservice call /MediumSize/BodyHub/StateJump '99 setStatus'";
    mock.state.chatQueue.push(
      { tools: [{ name: 'robot_exec', input: { command: grepCmd, reason: '搜索源码' } }] },
      { tools: [{ name: 'robot_exec', input: { command: 'reboot', reason: '尝试重启' } }] },
      { tools: [{ name: 'robot_exec', input: { command: stateJump, reason: '尝试状态切换' } }] },
      { tools: [{ name: 'propose_action', input: { action: 'exec_confirm', command: stateJump, reason: '状态机切换需要人工批准' } }] }
    );
    const response = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '帮我排查右臂不动，可以读代码也可以运行命令' }],
      context: {}
    });
    assert.equal(response.status, 200);
    const { events } = await readSseEvents(response);
    const dones = events.filter((ev) => ev.type === 'tool_done');
    assert.equal(dones.length, 3);
    // 1) grep 带关键字/管道：不再被判为关键词违规，而是正常通过风险分级后提示未连接机器人
    assert.match(dones[0].summary, /尚未连接机器人/);
    assert.doesNotMatch(dones[0].summary, /关键词|白名单/);
    // 2) reboot：ATTENTION 禁止（即使批准也不执行）
    assert.match(dones[1].summary, /ATTENTION 禁止/);
    // 3) StateJump：需人工批准
    assert.match(dones[2].summary, /需人工批准/);
    const secondReq = JSON.stringify(mock.state.chatRequests[1].messages);
    assert.match(secondReq, /尚未连接机器人/);
    const thirdReq = JSON.stringify(mock.state.chatRequests[2].messages);
    assert.match(thirdReq, /ATTENTION_FORBIDDEN/);
    const fourthReq = JSON.stringify(mock.state.chatRequests[3].messages);
    assert.match(fourthReq, /APPROVAL_REQUIRED/);
    const proposalEvent = events.find((ev) => ev.type === 'proposal');
    assert.ok(proposalEvent, '应收到 exec_confirm 动作卡');
    assert.equal(proposalEvent.action, 'exec_confirm');
    assert.equal(proposalEvent.params.command, stateJump);
    assert.equal(proposalEvent.safe, false);
    // 模型请求里从未包含 API Key
    assert.doesNotMatch(JSON.stringify(mock.state.chatRequests), /sk-integration-test/);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

/* ------------------- 单会话多机器人（append / robot 参数 / compare_robots） ------------------- */

test('多机会话：append 连接第二台、别名稳定、替换同 host、断开单台与全部', async () => {
  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'multi-robot-session' }));
  assert.equal(created.status, 201);
  const sessionId = created.data.session.id;
  const A = '192.0.2.101';
  const B = '192.0.2.102';
  const C = '192.0.2.103';
  const D = '192.0.2.104';
  const connect = async (host, extra = {}) => readJson(await jsonRequest('/api/connect', 'POST', {
    sessionId, host, user: 'lemon', port: 22, ...extra
  }));
  const disconnect = async (extra = {}) => readJson(await jsonRequest('/api/disconnect', 'POST', { sessionId, ...extra }));

  const first = await connect(A);
  assert.equal(first.status, 200);
  assert.equal(first.data.session.robots.length, 1);
  assert.equal(first.data.session.robots[0].alias, 'robot-1');
  assert.equal(first.data.session.robot.host, A);
  assert.equal(first.data.session.robot.alias, 'robot-1');

  const second = await connect(B, { append: true });
  assert.equal(second.status, 200);
  assert.deepEqual(second.data.session.robots.map((r) => r.alias), ['robot-1', 'robot-2']);
  assert.deepEqual(second.data.session.robots.map((r) => r.host), [A, B]);
  assert.equal(second.data.session.robot.host, A, '主机器人始终是第一台');
  assert.equal(second.data.session.robots[1].sshOk, null);

  // 再次 append 同 host：原位替换，别名不变，不新增
  const refreshA = await connect(A, { append: true });
  assert.equal(refreshA.status, 200);
  assert.equal(refreshA.data.session.robots.length, 2);
  assert.equal(refreshA.data.session.robots[0].host, A);
  assert.equal(refreshA.data.session.robots[0].alias, 'robot-1');

  const third = await connect(C, { append: true });
  assert.equal(third.status, 200);
  assert.deepEqual(third.data.session.robots.map((r) => r.alias), ['robot-1', 'robot-2', 'robot-3']);

  // 断开单台：其余别名保持不变
  const removedB = await disconnect({ host: B });
  assert.equal(removedB.status, 200);
  assert.deepEqual(removedB.data.session.robots.map((r) => r.host), [A, C]);
  assert.deepEqual(removedB.data.session.robots.map((r) => r.alias), ['robot-1', 'robot-3']);

  // 再 append 新机器：复用最小可用编号 robot-2
  const addedD = await connect(D, { append: true });
  assert.equal(addedD.status, 200);
  assert.deepEqual(addedD.data.session.robots.map((r) => r.host), [A, C, D]);
  assert.deepEqual(addedD.data.session.robots.map((r) => r.alias), ['robot-1', 'robot-3', 'robot-2']);

  const missing = await disconnect({ host: '192.0.2.250' });
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, 'ROBOT_NOT_FOUND');

  // 补足到 MAX_SESSION_ROBOTS（8）台
  for (const host of ['192.0.2.105', '192.0.2.106', '192.0.2.107', '192.0.2.108', '192.0.2.109']) {
    const res = await connect(host, { append: true });
    assert.equal(res.status, 200);
  }
  const full = await readJson(await fetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}`));
  assert.equal(full.data.session.robots.length, 8);

  // 已满时替换已有 host 的 append 仍允许，别名不变
  const replaceAtLimit = await connect(A, { append: true });
  assert.equal(replaceAtLimit.status, 200);
  assert.equal(replaceAtLimit.data.session.robots.length, 8);
  assert.equal(replaceAtLimit.data.session.robots[0].alias, 'robot-1');

  // 第 9 台新机器 append → 400 TOO_MANY_ROBOTS
  const overflow = await connect('192.0.2.110', { append: true });
  assert.equal(overflow.status, 400);
  assert.equal(overflow.data.code, 'TOO_MANY_ROBOTS');

  // 不传 append 仍为单机器人替换语义（兼容单机客户端）
  const legacy = await connect(A);
  assert.equal(legacy.status, 200);
  assert.equal(legacy.data.session.robots.length, 1);
  assert.equal(legacy.data.session.robots[0].host, A);
  assert.equal(legacy.data.session.robots[0].alias, 'robot-1');
  assert.equal(legacy.data.session.robot.host, A);

  // 无参数 disconnect：断开全部
  const all = await disconnect();
  assert.equal(all.status, 200);
  assert.deepEqual(all.data.session.robots, []);
  assert.equal(all.data.session.robot, null);
});

test('多机会话：robot 参数解析与未连接/未知别名错误', async () => {
  const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'multi-robot-resolve' }));
  const sessionId = created.data.session.id;

  // 未连接任何机器人时指定 robot → 409 ROBOT_NOT_CONNECTED
  const unconnected = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId, action: 'workflow', mode: 'selfcheck', robot: 'robot-2'
  }));
  assert.equal(unconnected.status, 409);
  assert.equal(unconnected.data.code, 'ROBOT_NOT_CONNECTED');

  const A = '192.0.2.120';
  const B = '192.0.2.121';
  assert.equal((await jsonRequest('/api/connect', 'POST', { sessionId, host: A, append: true }).then(readJson)).status, 200);
  assert.equal((await jsonRequest('/api/connect', 'POST', { sessionId, host: B, append: true }).then(readJson)).status, 200);

  // 未知别名 → 409 ROBOT_NOT_FOUND 且列出可用别名（不泄露 host）
  const unknown = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId, action: 'workflow', mode: 'selfcheck', robot: 'robot-9'
  }));
  assert.equal(unknown.status, 409);
  assert.equal(unknown.data.code, 'ROBOT_NOT_FOUND');
  assert.match(unknown.data.error, /robot-1, robot-2/);
  assert.doesNotMatch(unknown.data.error, /192\.0\.2\./);

  // 不传 robot 默认主机器人 robot-1（返回 robot 字段）
  const defaultRun = await readJson(await jsonRequest('/api/runs', 'POST', {
    sessionId, action: 'workflow', mode: 'selfcheck'
  }));
  assert.equal(defaultRun.status, 202);
  assert.deepEqual(defaultRun.data.robot, { alias: 'robot-1', host: A });
  assert.ok(defaultRun.data.runId);
  // 取消子进程，释放设备锁供后续用例使用
  const cancelled = await readJson(await jsonRequest(`/api/runs/${defaultRun.data.runId}/cancel`, 'POST', {}));
  assert.equal(cancelled.status, 200);

  const execUnknown = await readJson(await jsonRequest('/api/robot/exec', 'POST', {
    sessionId, command: 'id', confirm: true, robot: 'robot-9'
  }));
  assert.equal(execUnknown.status, 409);
  assert.equal(execUnknown.data.code, 'ROBOT_NOT_FOUND');
});

test('多机 compare_robots 工具：模型上下文收到别名、工具结果含判定矩阵且无 IP 泄漏', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'multi-compare' }));
    const sessionId = created.data.session.id;
    const A = '192.0.2.10';
    const B = '192.0.2.11';
    assert.equal((await jsonRequest('/api/connect', 'POST', {
      sessionId, host: A, user: 'lemon', port: 22, append: true
    }).then(readJson)).status, 200);
    assert.equal((await jsonRequest('/api/connect', 'POST', {
      sessionId, host: B, user: 'lemon', port: 22, append: true
    }).then(readJson)).status, 200);
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    mock.state.chatQueue.push(
      { tools: [{ name: 'compare_robots', input: { focus: '相机' } }] },
      { text: '对比完成' }
    );
    const response = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: `两台机器人 ${A} 和 ${B} 对比一下` }]
    });
    assert.equal(response.status, 200);
    const { events } = await readSseEvents(response);
    const starts = events.filter((ev) => ev.type === 'tool_start');
    const done = events.find((ev) => ev.type === 'tool_done' && ev.name === 'compare_robots');
    assert.ok(starts.some((ev) => ev.name === 'compare_robots' && /多机状态对比/.test(ev.label)));
    assert.ok(done, '应收到 compare_robots 的 tool_done');
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.match(done.summary, /2 台/);
    assert.equal(done.robot, '全部');
    assert.equal(mock.state.chatRequests.length, 2);

    const first = mock.state.chatRequests[0];
    assert.match(first.system, /robot-1/);
    assert.match(first.system, /robot-2/);
    assert.match(first.system, /compare_robots/);
    const firstMessages = JSON.stringify(first.messages);
    assert.doesNotMatch(firstMessages, /192\.0\.2\.10/);
    assert.doesNotMatch(firstMessages, /192\.0\.2\.11/);
    // 第二次请求包含 compare_robots 的 tool_use 与 tool_result（判定矩阵结构）
    const secondMessages = JSON.stringify(mock.state.chatRequests[1].messages);
    assert.match(secondMessages, /compare_robots/);
    assert.match(secondMessages, /matrix/);
    assert.match(secondMessages, /unknownIds/);
    assert.match(secondMessages, /robot-1/);
    assert.match(secondMessages, /robot-2/);
    // 整个 mock 请求 JSON（system / messages / tools）不含 TEST-NET IP
    assert.doesNotMatch(JSON.stringify(mock.state.chatRequests), /192\.0\.2\.\d+/);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('多机 propose_action 透传 robot 参数', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'multi-proposal' }));
    const sessionId = created.data.session.id;
    await jsonRequest('/api/connect', 'POST', { sessionId, host: '192.0.2.130', append: true });
    await jsonRequest('/api/connect', 'POST', { sessionId, host: '192.0.2.131', append: true });
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    mock.state.chatQueue.push({
      tools: [{
        name: 'propose_action',
        input: { action: 'repair_confirm', robot: 'robot-2', reason: '为第二台机器人打开修复确认' }
      }]
    });
    const first = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '先处理第二台机器人' }]
    });
    assert.equal(first.status, 200);
    const firstProposal = (await readSseEvents(first)).events.find((ev) => ev.type === 'proposal');
    assert.ok(firstProposal, '应收到 repair_confirm 动作卡');
    assert.equal(firstProposal.action, 'repair_confirm');
    assert.equal(firstProposal.params.robot, 'robot-2');

    const command = 'sudo systemctl restart roban-demo';
    mock.state.chatQueue.push({
      tools: [{
        name: 'propose_action',
        input: { action: 'exec_confirm', command, robot: 'robot-1', reason: '这条命令需要人工批准' }
      }]
    });
    const second = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '执行刚才那条需要批准的命令' }]
    });
    assert.equal(second.status, 200);
    const secondProposal = (await readSseEvents(second)).events.find((ev) => ev.type === 'proposal');
    assert.ok(secondProposal, '应收到 exec_confirm 动作卡');
    assert.equal(secondProposal.action, 'exec_confirm');
    assert.equal(secondProposal.params.command, command);
    assert.equal(secondProposal.params.robot, 'robot-1');
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('compare_robots 占位期间：同一机器人上的 SSH 执行/代码入口/连接与断开被独占锁拒绝', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'multi-lock' }));
    const sessionId = created.data.session.id;
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);
    const host = '192.0.2.10';
    const connected = await readJson(await jsonRequest('/api/connect', 'POST', { sessionId, host, user: 'lemon', port: 22 }));
    assert.equal(connected.status, 200);

    mock.state.chatQueue.push(
      { tools: [{ name: 'compare_robots', input: {} }] },
      { text: '对比完成' }
    );
    // 读取对比进行中的独占保护：chat 请求不等待结束，先让工具进入 SSH 探测（TEST-NET 会阻塞数秒）。
    const chatPromise = jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '对比一下机器人状态' }],
      context: {}
    });
    await new Promise((resolve) => setTimeout(resolve, 700));

    const blockedExec = await readJson(await jsonRequest('/api/robot/exec', 'POST', {
      sessionId, command: 'id', confirm: true
    }));
    assert.equal(blockedExec.status, 409, JSON.stringify(blockedExec.data));
    assert.match(String(blockedExec.data.error || ''), /多机对比/);

    const blockedPreview = await readJson(await jsonRequest('/api/code/preview', 'POST', {
      sessionId, targetPath: '/home/lemon/student_ws/a.py', mode: 'remote', edits: []
    }));
    assert.equal(blockedPreview.status, 409, JSON.stringify(blockedPreview.data));
    assert.match(String(blockedPreview.data.error || ''), /多机对比/);

    const blockedConnect = await readJson(await jsonRequest('/api/connect', 'POST', {
      sessionId, host: '192.0.2.99', append: true
    }));
    assert.equal(blockedConnect.status, 409, JSON.stringify(blockedConnect.data));
    assert.equal(blockedConnect.data.code, 'RUN_IN_PROGRESS');

    const blockedDisconnect = await readJson(await jsonRequest('/api/disconnect', 'POST', {
      sessionId, host
    }));
    assert.equal(blockedDisconnect.status, 409, JSON.stringify(blockedDisconnect.data));
    assert.equal(blockedDisconnect.data.code, 'RUN_IN_PROGRESS');

    const response = await chatPromise;
    assert.equal(response.status, 200);
    const { events } = await readSseEvents(response);
    const done = events.find((ev) => ev.type === 'tool_done' && ev.name === 'compare_robots');
    assert.ok(done, '应收到 compare_robots 的 tool_done');
    assert.equal(done.ok, true, JSON.stringify(done));

    // 对比结束后锁释放：连接与断开恢复正常
    const afterDisconnect = await readJson(await jsonRequest('/api/disconnect', 'POST', { sessionId, host }));
    assert.equal(afterDisconnect.status, 200, JSON.stringify(afterDisconnect.data));
    assert.equal(afterDisconnect.data.session.robots.length, 0);
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});

test('默认连接口令：纯公钥优先且不写密码；未配公钥时按环境变量顺序尝试并支持显式密码优先', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-default-pw-'));
  const attemptLog = path.join(tmpDir, 'attempts.log');
  const fakeJs = path.join(tmpDir, 'fake-ssh.js');
  const fakeSSH = fakeJs;
  fs.writeFileSync(fakeJs, [
    "'use strict';",
    "const fs = require('fs');",
    "const args = process.argv.slice(2);",
    "const hostArg = args.find((a) => a.includes('@')) || '';",
    "const [user, host] = hostArg.split('@');",
    "const secret = process.env._ROBAN_ASKPASS_SECRET || '';",
    "const batchYes = args.includes('BatchMode=yes');",
    "fs.appendFileSync(process.env.ATTEMPT_LOG, `${user} ${host} ${batchYes ? 'KEY' : 'PWD'} ${secret}\\n`, 'utf8');",
    "if (host === '203.0.113.9') { if (batchYes) { console.log('host-key'); process.exit(0); } console.error('unexpected pwd'); process.exit(255); }",
    "if (host === '203.0.113.10') { if (secret === 'demo-pwd-2') { console.log('host-a'); process.exit(0); } console.error(`lemon@${host}: Permission denied (publickey,password).`); process.exit(255); }",
    "if (host === '203.0.113.11') { if (secret === 'demo-pwd-1') { console.log('host-b'); process.exit(0); } console.error(`lemon@${host}: Permission denied (publickey,password).`); process.exit(255); }",
    "if (host === '203.0.113.12') { console.error(`lemon@${host}: Permission denied (publickey,password).`); process.exit(255); }",
    "if (host === '203.0.113.13') { console.error(`ssh: connect to host ${host} port 22: Connection refused`); process.exit(255); }",
    "if (host === '203.0.113.14') { if (secret === 'custom-pass') { console.log('host-e'); process.exit(0); } console.error(`lemon@${host}: Permission denied (publickey,password).`); process.exit(255); }",
    "console.error('unexpected host ' + host); process.exit(255);"
  ].join('\n'), 'utf8');

  let proc = null;
  try {
    proc = spawn(process.execPath, [path.join(REPO, 'client', 'server.js')], {
      cwd: REPO,
      env: {
        ...process.env,
        CLIENT_PORT: '0',
        CLIENT_HOST: '127.0.0.1',
        ROBAN_CONNECT_CHECK: '1',
        ROBAN_SSH_BIN: fakeSSH,
        ROBAN_DEFAULT_SSH_PASSWORDS: 'demo-pwd-1,demo-pwd-2',
        ROBAN_SKIP_DOTENV: '1',
        ATTEMPT_LOG: attemptLog,
        ROBAN_DATA_DIR: path.join(tmpDir, 'data'),
        CLIENT_CODE_NO_REPORT: '1',
        ROBAN_MODEL_API_KEY: '',
        DEEPSEEK_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_API_KEY: ''
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let errOut = '';
    proc.stderr.on('data', (d) => { errOut += d.toString(); });
    const urlBase = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`默认口令测试服务启动超时\n${errOut}`)), 12000);
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        const m = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) { clearTimeout(timer); rl.close(); resolve(`http://127.0.0.1:${m[1]}`); }
      });
      proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`服务提前退出：${code}\n${errOut}`)); });
    });
    const post = async (p, body) => {
      const r = await fetch(urlBase + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) { /* ignore */ }
      return { status: r.status, json, text };
    };
    const attempts = () => fs.existsSync(attemptLog)
      ? fs.readFileSync(attemptLog, 'utf8').trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      : [];
    const clearAttempts = () => { try { fs.unlinkSync(attemptLog); } catch (_) { /* ignore */ } };

    const sessionId = (await post('/api/sessions', { title: 'default-pw' })).json.session.id;

    // 0) 纯公钥直接成功 → authMode='key'，绝不携带密码
    const k = await post('/api/connect', { sessionId, host: '203.0.113.9' });
    assert.equal(k.status, 200, k.text);
    assert.equal(k.json.session.robot.authMode, 'key');
    assert.equal(k.json.session.robot.hostname, 'host-key');
    assert.deepEqual(attempts(), ['lemon 203.0.113.9 KEY']);

    // 1) 公钥失败 + demo-pwd-1 失败 → 自动改用 demo-pwd-2 成功；默认用户 lemon；响应不回显密码
    clearAttempts();
    const a = await post('/api/connect', { sessionId, host: '203.0.113.10' });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.session.robot.sshOk, true);
    assert.equal(a.json.session.robot.user, 'lemon');
    assert.equal(a.json.session.robot.authMode, 'password_memory');
    assert.ok(!a.text.includes('demo-pwd-1') && !a.text.includes('demo-pwd-2'), '连接响应不得回显密码');
    assert.deepEqual(attempts(), [
      'lemon 203.0.113.10 KEY',
      'lemon 203.0.113.10 PWD demo-pwd-1',
      'lemon 203.0.113.10 PWD demo-pwd-2'
    ]);

    // 2) demo-pwd-1 直接成功 → 公钥后只尝试一次密码
    clearAttempts();
    const b = await post('/api/connect', { sessionId, host: '203.0.113.11', append: true });
    assert.equal(b.status, 200, b.text);
    assert.equal(b.json.session.robots.length, 2);
    assert.deepEqual(attempts(), [
      'lemon 203.0.113.11 KEY',
      'lemon 203.0.113.11 PWD demo-pwd-1'
    ]);

    // 3) 全部候选口令都不对 → 502 且提示已自动尝试本机配置的默认密码，不登记
    clearAttempts();
    const c = await post('/api/connect', { sessionId, host: '203.0.113.12', append: true });
    assert.equal(c.status, 502, c.text);
    assert.equal(c.json.code, 'SSH_CONNECT_FAILED');
    assert.match(String(c.json.error || ''), /已自动尝试本机配置的默认密码/);
    assert.deepEqual(attempts(), [
      'lemon 203.0.113.12 KEY',
      'lemon 203.0.113.12 PWD demo-pwd-1',
      'lemon 203.0.113.12 PWD demo-pwd-2'
    ]);
    const afterFail = await (await fetch(`${urlBase}/api/sessions/${sessionId}`)).json();
    assert.equal(afterFail.session.robots.length, 2, '认证失败不得登记新机器人');

    // 4) 非认证类错误（连接被拒绝）在纯公钥阶段即停止，不换密码重试
    clearAttempts();
    const d = await post('/api/connect', { sessionId, host: '203.0.113.13', append: true });
    assert.equal(d.status, 502, d.text);
    assert.deepEqual(attempts(), ['lemon 203.0.113.13 KEY']);
    assert.ok(!String(d.json.error || '').includes('已自动尝试'));

    // 5) 显式密码优先：只用显式密码，不回退默认口令
    clearAttempts();
    const e = await post('/api/connect', { sessionId, host: '203.0.113.14', append: true, password: 'custom-pass' });
    assert.equal(e.status, 200, e.text);
    assert.equal(e.json.session.robots[2].authMode, 'password_memory');
    assert.ok(!e.text.includes('custom-pass'));
    assert.deepEqual(attempts(), ['lemon 203.0.113.14 PWD custom-pass']);
    assert.equal(e.json.session.robots.length, 3);
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

test('多模态对话 /api/chat：真实附件构造 image+text 块、visual_evidence 窗口、路径穿越拦截与纯文本模型降级', async () => {
  const mock = startAgentModelMock();
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.server.address().port;
  try {
    const created = await readJson(await jsonRequest('/api/sessions', 'POST', { title: 'vision-chat' }));
    const sessionId = created.data.session.id;

    // 1) 上传真实 1x1 PNG 至 diagnosis/images/
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
    const up = await readJson(await jsonRequest('/api/uploads', 'POST', {
      name: 'stand.png',
      mime: 'image/png',
      data: `data:image/png;base64,${pngBase64}`
    }));
    assert.equal(up.status, 200);
    assert.match(up.data.path, /^diagnosis\/images\//);

    // 2) 配置视觉模型并发送带附件对话 -> 服务端构造 image+text 块并触发 visual_evidence 窗口
    const cfg = await readJson(await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    }));
    assert.equal(cfg.status, 200);

    mock.state.chatQueue.push(
      {
        tools: [{
          name: 'render_widget',
          input: {
            kind: 'visual_evidence',
            observations: ['右膝比左膝弯曲更明显'],
            hypotheses: ['可能存在关节零位偏移或执行偏差'],
            nextChecks: ['核对标准站立轨迹']
          }
        }]
      },
      { text: '已结合现场照片完成初步视觉分析，请对照建议步骤进一步排查。' }
    );
    const resp = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '站立照片右腿偏弯，帮我看看' }],
      attachments: [{ path: up.data.path, name: 'stand.png', mime: 'image/png' }],
      context: { supportsWidgets: true }
    });
    assert.equal(resp.status, 200);
    const { events } = await readSseEvents(resp);
    const firstReq = mock.state.chatRequests[0];
    const lastMsg = firstReq.messages[firstReq.messages.length - 1];
    assert.ok(Array.isArray(lastMsg.content), '视觉模型应收到多模态内容块数组');
    assert.equal(lastMsg.content[0].type, 'image');
    assert.equal(lastMsg.content[0].source.media_type, 'image/png');
    assert.equal(lastMsg.content[0].source.data, pngBase64);
    assert.equal(lastMsg.content[1].type, 'text');
    const widgetEvent = events.find((ev) => ev.type === 'widget');
    assert.ok(widgetEvent && widgetEvent.widget.kind === 'visual_evidence');
    assert.equal(widgetEvent.widget.images.length, 1);
    assert.equal(widgetEvent.widget.images[0].path, up.data.path);

    // 3) 拒绝超出 diagnosis/images/ 目录的附件路径穿越
    const bad = await readJson(await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '看图' }],
      attachments: [{ path: '../README.md', name: 'bad.png', mime: 'image/png' }],
      context: { supportsWidgets: true }
    }));
    assert.equal(bad.status, 400);
    assert.equal(bad.data.code, 'INVALID_ATTACHMENT_PATH');

    // 4) 已知不支持视觉的模型（deepseek-v4-pro）：必须先发 start 再发 notice，降级后拒绝 visual_evidence 卡片
    await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-v4-pro'
    });
    mock.state.chatRequests.length = 0;
    mock.state.chatQueue.push(
      { tools: [{ name: 'render_widget', input: { kind: 'visual_evidence', observations: ['不应被接受的假视觉观察'] } }] },
      { text: '已按文字描述继续分析。' }
    );
    const proResp = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '帮我分析这张图' }],
      attachments: [{ path: up.data.path, name: 'stand.png', mime: 'image/png' }],
      context: { supportsWidgets: true }
    });
    assert.equal(proResp.status, 200);
    const proEvents = (await readSseEvents(proResp)).events;
    const startIdx = proEvents.findIndex((ev) => ev.type === 'start');
    const noticeIdx = proEvents.findIndex((ev) => ev.type === 'notice' && /不支持直接读图/.test(ev.text));
    assert.ok(startIdx >= 0 && noticeIdx > startIdx, '必须先发 start 再发降级 notice');
    assert.equal(typeof mock.state.chatRequests[0].messages[0].content, 'string');
    assert.equal(proEvents.some((ev) => ev.type === 'widget' && ev.widget.kind === 'visual_evidence'), false, '纯文本降级后不得生成 visual_evidence 卡片');
    const visToolDone = proEvents.find((ev) => ev.type === 'tool_done' && ev.name === 'render_widget');
    assert.ok(visToolDone && visToolDone.ok === false);

    // 5) 上游静默返回 [Unsupported Image] 时：丢弃占位文本、发 notice、剥离视觉上下文并执行干净的纯文本重试
    await jsonRequest('/api/model/config', 'POST', {
      apiKey: MODEL_TEST_KEY,
      baseUrl: `http://127.0.0.1:${mockPort}/anthropic`,
      model: 'deepseek-flash[1m]'
    });
    mock.state.chatRequests.length = 0;
    mock.state.chatQueue.push(
      { text: '[Unsupported Image]' },
      { text: '已切换纯文本分析完成。' }
    );
    const unsupResp = await jsonRequest('/api/chat', 'POST', {
      sessionId,
      messages: [{ role: 'user', content: '请看看右臂角度' }],
      attachments: [{ path: up.data.path, name: 'stand.png', mime: 'image/png' }],
      context: { supportsWidgets: true }
    });
    assert.equal(unsupResp.status, 200);
    const unsupEvents = (await readSseEvents(unsupResp)).events;
    const deltasText = unsupEvents.filter((ev) => ev.type === 'delta').map((ev) => ev.text).join('');
    assert.ok(!deltasText.includes('[Unsupported Image]'), '占位符文本不得拼接进最终回答');
    assert.match(deltasText, /已切换纯文本分析完成/);
    assert.ok(unsupEvents.some((ev) => ev.type === 'notice' && /未识别所附图片/.test(ev.text)));
    assert.equal(mock.state.chatRequests.length, 2);
    assert.equal(typeof mock.state.chatRequests[1].messages[0].content, 'string');

    // 6) 只读运动规划 readOnly=true 不得创建或改写台账 activeInspectionId
    const regBot = await readJson(await jsonRequest('/api/fleet/robot', 'POST', {
      id: 'R-RO-01', name: '只读规划验证机', host: '192.0.2.88', user: 'lemon', port: 22
    }));
    assert.equal(regBot.status, 200);
    const roPlan = await readJson(await jsonRequest('/api/motion/plan-suite', 'POST', {
      robotId: 'R-RO-01', supportMode: 'standing', readOnly: true
    }));
    assert.equal(roPlan.status, 200);
    assert.equal(roPlan.data.readOnly, true);
    assert.equal(roPlan.data.inspectionId, null);
    const acceptanceReport = require('../../skills/acceptance-report.js');
    const histAfterRo = acceptanceReport.readHistory(process.env.ROBAN_DATA_DIR || path.join(__dirname, '..', '..'), 'R-RO-01');
    assert.equal(histAfterRo.activeInspectionId || null, null, 'readOnly=true 规划不得写入真实台账 activeInspectionId');
  } finally {
    await jsonRequest('/api/model/clear', 'POST', {});
    mock.server.close();
  }
});
