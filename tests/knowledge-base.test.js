'use strict';
/**
 * 分层领域知识库（K1–K4）、多关键词检索、调用埋点与热力图回归测试（零 npm 依赖）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const engine = require('../skills/knowledge-engine.js');
const telemetry = require('../skills/knowledge-telemetry.js');
const officialBaseline = require('../skills/official-baseline.js');
const codeInspect = require('../skills/code-inspect.js');
const kb = require('../skills/kb.js');
const deepseekClient = require('../skills/deepseek-client.js');
const { createModelService, TOOLS } = require('../client/model.js');

function makeTempKbDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-kb-test-'));
  fs.mkdirSync(path.join(dir, 'cases'), { recursive: true });
  for (const name of fs.readdirSync(path.join(REPO, 'kb', 'cases')).filter((f) => f.endsWith('.json'))) {
    fs.copyFileSync(path.join(REPO, 'kb', 'cases', name), path.join(dir, 'cases', name));
  }
  return dir;
}

test('K1 结构化设备档案按机型/ROS 精确匹配，且明确标注接口副作用', () => {
  const r1 = engine.resolveRobotProfile({ robotModel: 'Roban 1.0', osRelease: 'Ubuntu 16.04.7 LTS', rosDistro: 'kinetic' });
  assert.equal(r1.profile.profileId, 'roban_1_0');
  assert.equal(r1.profile.softwareBaseline.preferredPython, 'python');
  assert.ok(r1.profile.hardwareBaseline.depthCamera.usbIds.includes('8086:0b07'));

  const r2 = engine.resolveRobotProfile({ osRelease: 'Ubuntu 20.04 LTS', rosDistro: 'noetic' });
  assert.equal(r2.profile.profileId, 'roban_2_0');
  assert.equal(r2.profile.softwareBaseline.preferredPython, 'python3');

  const unk = engine.resolveRobotProfile({ robotModel: 'UNKNOWN' });
  assert.equal(unk.profile.profileId, 'roban_unknown');
  assert.equal(unk.conflict, false);

  // 机型与系统版本冲突时不应静默按数组顺序选错，应标记 conflict 并回退未知档案
  const conflict = engine.resolveRobotProfile({ robotModel: 'Roban 2.0', osRelease: 'Ubuntu 16.04.7 LTS' });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.profile.profileId, 'roban_unknown');
  assert.deepEqual(conflict.matchedProfiles.sort(), ['roban_1_0', 'roban_2_0']);

  // BodyHub 状态机真值：stop 经 stoping 回到 ready（保留控制权），reset 才回 preReady 并清零 masterID
  assert.match(r1.stateMachine.enums['25'].meaning, /ready/);
  assert.match(r1.stateMachine.enums['25'].meaning, /reset/);
  assert.match(r1.stateMachine.transitions.stop, /ready/);
  assert.match(r1.stateMachine.transitions.reset, /preReady/);

  const getJoint = r1.interfaces.find((i) => i.name === '/MediumSize/BodyHub/GetJointAngle');
  const getPos = r1.interfaces.find((i) => i.name === '/MediumSize/BodyHub/DirectMethod/GetServoPositionAll');
  const setLock = r1.interfaces.find((i) => i.name === '/MediumSize/BodyHub/DirectMethod/SetServoLockState');
  assert.equal(getJoint.dataSource, 'software_cache');
  assert.equal(getPos.sideEffectClass, 'state_affecting');
  assert.equal(setLock.sideEffectClass, 'forbidden_auto');
});

test('K2 课程实验档案覆盖视觉/关节/语音/IMU/仿真并支持自然语言检索', () => {
  const list = engine.listExperimentProfiles();
  assert.ok(list.length >= 7);
  const vision = engine.getExperimentProfile('vision_servo_color_ball');
  assert.ok(vision);
  assert.ok(vision.requiredChecks.includes('camera_chin'));
  assert.ok(vision.keyTopics.includes('/chin_camera/image'));

  const hits = engine.searchK2('红球 颜色识别 踢球', { recordTelemetry: false });
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].id, 'vision_servo_color_ball');

  const voiceHits = engine.searchK2('麦克风 唤醒 AIUI', { recordTelemetry: false });
  assert.ok(voiceHits.length >= 1);
  assert.equal(voiceHits[0].id, 'voice_speech_interaction');
});

test('K3 多关键词中英文检索：支持分词打分排序、源码摘要命中与官方/项目文档区分', () => {
  // 1) 旧版精确子串匹配返回 0 条的典型多词中文查询
  const chinRes = engine.searchManuals('下巴相机 黑屏', { limit: 6, recordTelemetry: false });
  assert.ok(chinRes.hits.length >= 1, '“下巴相机 黑屏”应能命中结果');
  assert.notEqual(chinRes.hits[0].sourceKind, 'project_design', '运维查询首位不应是本项目方案报告');

  // 2) 零点备份：应命中官方零点/镜像/教员手册并带页码
  const zpRes = engine.searchManuals('零点 备份', { limit: 6, recordTelemetry: false });
  assert.ok(zpRes.hits.length >= 2);
  assert.ok(zpRes.hits.some((h) => h.sourceKind === 'official_manual' && Number.isInteger(h.page)));

  // 3) 精确技术标识符：GetServoPositionAll 应命中 BodyHub 源码摘要
  const posRes = engine.searchManuals('GetServoPositionAll', { limit: 6, recordTelemetry: false });
  assert.ok(posRes.hits.length >= 1);
  assert.equal(posRes.hits[0].doc, 'bodyhub_new-control-interfaces');
  assert.equal(posRes.hits[0].sourceKind, 'source_digest');
  assert.match(posRes.hits[0].snippet, /directOperate/i);

  // 4) RealSense D435 旧系统 USB 设备号
  const usbRes = engine.searchManuals('8086:0b07 RealSense', { limit: 5, recordTelemetry: false });
  assert.ok(usbRes.hits.length >= 1);
  assert.match(usbRes.hits[0].snippet, /8086:0b07/);

  // 5) 代码块内命令也能搜到（如 lightdm.conf / offset.yaml）
  const lightdmRes = engine.searchManuals('lightdm.conf autologin-user-timeout', { limit: 5, recordTelemetry: false });
  assert.ok(lightdmRes.hits.length >= 1);
  assert.ok(lightdmRes.hits.some((h) => h.doc.includes('开机无法自动进入系统') && h.page === 1));

  // 6) deepseek-client 的 searchManualsLocal / searchKbLocal 已委托给新引擎
  const viaClient = deepseekClient.searchManualsLocal('BodyHub 控制权', { limit: 4, recordTelemetry: false });
  assert.ok(viaClient.hits.length >= 1);
  const viaKb = deepseekClient.searchKbLocal('下巴相机 启动', { recordTelemetry: false });
  assert.ok(viaKb.matches.length >= 1);
  assert.equal(viaKb.matches[0].id, 'camera-chin-startup-order');
});

test('跨层统一检索 searchKnowledge 与 Context Manager assembleContext', () => {
  const dir = makeTempKbDir();
  try {
    const res = engine.searchKnowledge('下巴相机 黑屏', {
      kbDir: dir,
      caller: 'test_unified',
      recordTelemetry: true
    });
    assert.equal(res.domain, 'camera');
    assert.ok(res.layers.K2.length >= 1);
    assert.ok(res.layers.K3.length >= 1);
    assert.ok(res.layers.K4.length >= 1);
    assert.ok(res.citations.length >= 3);

    const ctxObj = engine.assembleContext({
      stage: 'S1',
      symptom: '运行红球检测脚本时下巴相机无画面',
      robotModel: 'Roban 1.0',
      rosDistro: 'kinetic',
      kbDir: dir,
      caller: 'test_ctx',
      recordTelemetry: true
    });
    assert.equal(ctxObj.robotProfile.profileId, 'roban_1_0');
    assert.equal(ctxObj.experimentProfile.id, 'vision_servo_color_ball');
    assert.ok(ctxObj.manualExcerpts.length >= 1);
    assert.ok(ctxObj.relatedCases.length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('全链路 K1–K4 埋点聚合热力图 + IP/密钥/密码强制脱敏', async () => {
  const dir = makeTempKbDir();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-kb-code-'));
  try {
    // K1: official-baseline 埋点
    await officialBaseline.run(
      { log: () => {}, kbDir: dir },
      {
        probe: {
          robotModel: 'Roban 1.0',
          osRelease: 'Ubuntu 16.04',
          rosDistro: 'kinetic',
          jointCount: 22,
          usb: { realsense: 'OK', deviceCount: 5 },
          uptimeSeconds: 300,
          zeroPoint: { officialOffset: 'OK', officialOffsetLines: 25 },
          boot: { startScript: 'OK', roscoreProcs: 1 },
          diskUsedPct: 45,
          battery: { voltage: 11.8, percentage: 0 }
        },
        checks: []
      }
    );

    // K1: code-inspect ROS 话题纠错埋点
    const samplePy = path.join(sandbox, 'demo_cam.py');
    fs.writeFileSync(
      samplePy,
      'import rospy\nrospy.Subscriber("/chin_camera/imge", object)\nrospy.ServiceProxy("/MediumSize/BodyHub/GetStatus", object)\n',
      'utf8'
    );
    await codeInspect.run(
      { log: () => {}, kbDir: dir },
      { targetPath: samplePy, mode: 'local', allowedRoots: [sandbox] }
    );

    // K2 + K3 + K4: 统一检索（故意包含 IP、紧邻字符 IP、带引号密码、中文密码、API Key 以验证强制脱敏）
    engine.searchKnowledge('x192.0.2.1x 192.168.10.22 下巴相机 黑屏 sk-testleak1234567890 password="DEMO secret" 密码：MyCnPass', {
      kbDir: dir,
      caller: 'chat_model',
      recordTelemetry: true
    });

    // 写入一条 2099 年未来时间戳事件，验证 days 窗口会过滤异常未来时间
    telemetry.recordUsage(
      { ts: '2099-01-01T00:00:00.000Z', layer: 'K3', targetId: 'future-doc', targetTitle: '未来时间测试', domain: 'general', caller: 'test', hit: true },
      { kbDir: dir, force: true }
    );

    // K4: kb.planForUnit 命中埋点
    kb.planForUnit(
      dir,
      {
        id: 'unit-camera-chin',
        title: '下巴相机无数据',
        component: 'camera.chin',
        checks: ['camera_chin', 'chin_camera_node'],
        findings: [{ statement: '下巴相机 chin_camera 失联' }],
        autoRepairable: true,
        preconditions: { bodyhubState: ['preReady', 'pause'], masterId: 0, usbCam: 'OK' }
      },
      { usbCam: 'OK', chinCameraNode: 'UNREACHABLE', bodyhubState: 'preReady', masterId: 0 }
    );

    // 验证落盘 JSONL 零敏感信息泄漏
    const usageFile = telemetry.resolveUsageFile({ kbDir: dir });
    const rawLog = fs.readFileSync(usageFile, 'utf8');
    assert.ok(!rawLog.includes('192.168.10.22'), '埋点日志不得包含原始 IP');
    assert.ok(!rawLog.includes('192.0.2.1'), '紧邻字符的 IPv4 也必须脱敏');
    assert.ok(!rawLog.includes('sk-testleak1234567890'), '埋点日志不得包含 API Key');
    assert.ok(!rawLog.includes('DEMO secret'), '带引号密码不得泄漏');
    assert.ok(!rawLog.includes('MyCnPass'), '中文密码字段不得泄漏');
    assert.ok(rawLog.includes('[REDACTED_IP]'));
    assert.ok(rawLog.includes('[REDACTED_KEY]'));

    // 验证热力图聚合结构与 days 窗口过滤未来时间
    const heatmap = telemetry.buildHeatmap({ kbDir: dir, days: 1, limit: 30 });
    assert.equal(heatmap.axes.rows.length, 4);
    assert.equal(heatmap.axes.cols.length, 9);
    assert.equal(heatmap.matrix.length, 36);
    assert.equal(heatmap.totals.activeLayers, 4, '应同时记录 K1/K2/K3/K4 四层调用');
    assert.ok(heatmap.totals.totalCalls >= 10);
    assert.ok(heatmap.topItems.length >= 4);
    assert.ok(heatmap.recentCitations.length >= 4);
    assert.ok(!heatmap.recentCitations.some((c) => c.targetId === 'future-doc'), 'days=1 应过滤 2099 年未来记录');

    // 验证按层过滤
    const k3Only = telemetry.buildHeatmap({ kbDir: dir, layer: 'K3' });
    assert.equal(k3Only.totals.activeLayers, 1);
    assert.ok(k3Only.recentCitations.every((c) => c.layer === 'K3'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('主对话模型工具注册并可端到端调用 search_manuals / get_knowledge_profile / search_kb', async () => {
  const http = require('http');
  const toolNames = TOOLS.map((t) => t.name);
  assert.ok(toolNames.includes('search_manuals'));
  assert.ok(toolNames.includes('get_knowledge_profile'));
  assert.ok(toolNames.includes('search_kb'));

  const dir = makeTempKbDir();
  let round = 0;
  let capturedToolResults = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      round += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const writeEv = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (round === 1) {
        writeEv({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 5 } } });
        writeEv({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu_1', name: 'search_manuals', input: {} }
        });
        writeEv({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify({ query: '零点 备份', limit: 3 }) }
        });
        writeEv({ type: 'content_block_stop', index: 0 });
        writeEv({
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'tu_2', name: 'get_knowledge_profile', input: {} }
        });
        writeEv({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify({ robotModel: 'Roban 1.0', query: '视觉伺服 红球' }) }
        });
        writeEv({ type: 'content_block_stop', index: 1 });
        writeEv({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } });
      } else {
        const lastMsg = payload.messages[payload.messages.length - 1];
        capturedToolResults = Array.isArray(lastMsg.content) ? lastMsg.content : [];
        writeEv({ type: 'message_start', message: { usage: { input_tokens: 30, output_tokens: 10 } } });
        writeEv({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        writeEv({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '已查阅《Roban查零点步骤》p.1 与视觉伺服档案。' } });
        writeEv({ type: 'content_block_stop', index: 0 });
        writeEv({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 25 } });
      }
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const service = createModelService({
      searchManuals: ({ query, doc, limit, caller }) =>
        engine.searchManuals(query, { doc, limit, caller, kbDir: dir }),
      searchKb: ({ query, limit, caller }) =>
        engine.searchKbCases(query, { limit, caller, kbDir: dir }),
      getKnowledgeProfile: ({ robotModel, experimentId, query, caller }) => {
        const k1 = engine.resolveRobotProfile({ robotModel, caller, recordTelemetry: true, kbDir: dir });
        return {
          K1: {
            profile: k1.profile,
            conflict: k1.conflict,
            stateMachine: k1.stateMachine,
            interfaces: (k1.interfaces || []).slice(0, 8)
          },
          K2: engine.searchK2(query || experimentId || '', { limit: 2, caller, recordTelemetry: true, kbDir: dir })
        };
      },
      getAttention: () => ({ ok: true, sha256: 'test-sha', markdown: '# ATTENTION' })
    });
    service.configure({
      baseUrl: `http://127.0.0.1:${port}/anthropic`,
      model: 'mock-deepseek',
      apiKey: 'sk-mock-key-123456'
    });

    const events = [];
    const out = await service.streamChat({
      body: { messages: [{ role: 'user', content: '零点怎么备份？视觉伺服需要检查什么？' }] },
      send: (ev) => events.push(ev)
    });
    assert.equal(out.ok, true);
    assert.equal(round, 2);
    assert.equal(capturedToolResults.length, 2);
    const manualToolOut = JSON.parse(capturedToolResults[0].content);
    const profileToolOut = JSON.parse(capturedToolResults[1].content);
    assert.ok(manualToolOut.hits.length >= 1);
    assert.equal(profileToolOut.K1.profile.profileId, 'roban_1_0');
    assert.ok(profileToolOut.K2.some((e) => e.id === 'vision_servo_color_ball'));
    assert.ok(events.some((e) => e.type === 'tool_done' && e.name === 'search_manuals' && e.ok === true));

    const heatmap = telemetry.buildHeatmap({ kbDir: dir });
    assert.ok(heatmap.totals.totalCalls >= 3);
    assert.ok(heatmap.layerSummary.find((l) => l.layer === 'K3').calls >= 1);
    assert.ok(heatmap.layerSummary.find((l) => l.layer === 'K2').calls >= 1);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tools/manual_search.py 支持中文多关键词排序检索、索引一致与参数校验', () => {
  const pyBin = process.platform === 'win32' ? 'python' : 'python3';
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  const res = spawnSync(
    pyBin,
    [path.join(REPO, 'tools', 'manual_search.py'), '零点 备份', '--json', '--limit', '5'],
    { encoding: 'utf8', env, timeout: 15000 }
  );
  assert.equal(res.status, 0, `manual_search.py 失败：${res.stderr}`);
  const hits = JSON.parse(res.stdout);
  assert.ok(Array.isArray(hits) && hits.length >= 1);
  assert.ok(hits[0].score > 0);
  assert.ok(hits.some((h) => h.doc.includes('零点') || h.doc.includes('镜像') || h.doc.includes('教员')));

  // --pages-only 也受 --limit 限制
  const po = spawnSync(
    pyBin,
    [path.join(REPO, 'tools', 'manual_search.py'), '零点', '--pages-only', '--limit', '1'],
    { encoding: 'utf8', env, timeout: 15000 }
  );
  assert.equal(po.status, 0);
  assert.equal(po.stdout.trim().split(/\r?\n/).filter(Boolean).length, 1);

  // 负数 --limit 应返回非零退出码
  const neg = spawnSync(
    pyBin,
    [path.join(REPO, 'tools', 'manual_search.py'), '零点', '--limit', '-1'],
    { encoding: 'utf8', env, timeout: 15000 }
  );
  assert.notEqual(neg.status, 0);

  // 与 JS 引擎一致：roscore 应能命中 CHEATSHEET
  const rosRes = spawnSync(
    pyBin,
    [path.join(REPO, 'tools', 'manual_search.py'), 'roscore', '--json', '--limit', '3'],
    { encoding: 'utf8', env, timeout: 15000 }
  );
  assert.equal(rosRes.status, 0);
  const rosHits = JSON.parse(rosRes.stdout);
  assert.ok(rosHits.length >= 1);
});

test('新增知识库文件零 IP/密码/密钥泄漏，且 Windows 打包清单已纳入新资产', () => {
  const filesToAudit = [
    path.join(REPO, 'knowledge', 'robot-profiles.json'),
    path.join(REPO, 'knowledge', 'experiment-profiles.json'),
    ...fs
      .readdirSync(path.join(REPO, 'knowledge', 'source-digests'))
      .filter((f) => f.endsWith('.md'))
      .map((f) => path.join(REPO, 'knowledge', 'source-digests', f))
  ];
  const leakRe = /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b|sk-[A-Za-z0-9]{10,}|BEGIN [A-Z ]*PRIVATE KEY/i;
  for (const file of filesToAudit) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(!leakRe.test(content), `检测到敏感信息泄漏：${file}`);
  }

  const packScript = fs.readFileSync(path.join(REPO, 'windows', 'RobanLabConsole', 'package_native.py'), 'utf8');
  assert.match(packScript, /robot-profiles\.json/);
  assert.match(packScript, /experiment-profiles\.json/);
  assert.match(packScript, /source-digests/);
});
