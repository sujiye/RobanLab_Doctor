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

  // 1. 拒绝访问白名单外路径（即便客户端尝试伪造 allowedRoots 也必须被服务端忽略）
  const outside = await readJson(await jsonRequest('/api/code/inspect', 'POST', {
    sessionId,
    mode: 'local',
    targetPath: path.join(REPO, 'package.json'),
    allowedRoots: [REPO]
  }));
  assert.equal(outside.status, 403);
  assert.equal(outside.data.code, 'PATH_NOT_ALLOWED');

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
  const leg = (await post('prepare',{testId:'SJ-01'})).data;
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
