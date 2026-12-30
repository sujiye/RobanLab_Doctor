'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const knowledgeEngine = require('../skills/knowledge-engine.js');
const telemetry = require('../skills/knowledge-telemetry.js');
const repair = require('../skills/repair.js');
const selfcheck = require('../skills/selfcheck.js');
const diagnose = require('../skills/diagnose.js');
const matching = require('../skills/knowledge/matching.js');
const baselineChecks = require('../skills/diagnostics/baseline-checks.js');
const { evaluate: evaluateLive } = require('../skills/diagnostics/probe-results.js');

const REPO = path.resolve(__dirname, '..');

test('知识库目录课程过滤：隐藏 roban_unknown 与 project_design 并保留完整 K1/K3 来源映射', () => {
  const full = knowledgeEngine.getCatalog({});
  const course = knowledgeEngine.getCatalog({ scope: 'course' });

  assert.equal(full.K1.robotProfiles.length, 3);
  assert.equal(course.K1.robotProfiles.length, 2);
  assert.ok(course.K1.robotProfiles.every((p) => p.profileId !== 'roban_unknown'));
  assert.equal(course.K1.rosNodes.length, 8);
  assert.equal(course.K1.interfaces.length, 17);
  assert.equal(course.K2.experiments.length, 8);
  assert.equal(course.K3.documents.length, 17);
  assert.ok(course.K3.documents.every((d) => d.sourceKind !== 'project_design'));
  assert.ok(course.K3.totalChunks < full.K3.totalChunks, '课程目录 totalChunks 不得计入项目设计文档分块');

  const zeroDoc = course.K3.documents.find((d) => d.doc === 'Roban零点调试-1-');
  assert.ok(zeroDoc, '应包含 Roban零点调试-1-');
  assert.equal(zeroDoc.hasPdf, true);
  assert.equal(zeroDoc.pdfRelPath, 'manuals/pdf/Roban零点调试(1).pdf');
});

test('精确原文读取 readKnowledgeItem：覆盖 K1/K2/K3/K4、页码分页、别名映射与课程隔离', () => {
  // K1 机型（去 reviewStatus）与拦截 roban_unknown
  const k1 = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'roban_1_0', sourceKind: 'robot_profile', courseOnly: true });
  assert.equal(k1.ok, true);
  assert.equal(k1.content.format, 'k1_profile');
  assert.equal('reviewStatus' in k1.content.data, false);
  assert.equal(k1.sources[0].relativePath, 'robot-profiles.json');

  const k1Unknown = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'roban_unknown', courseOnly: true });
  assert.equal(k1Unknown.ok, false);
  assert.equal(k1Unknown.statusCode, 404);

  // K1 特殊引用 ID：ros:/chin_camera/image、bodyhub-state-21、baseline:机型识别、接口
  const k1Topic = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'ros:/chin_camera/image', courseOnly: true });
  assert.equal(k1Topic.ok, true);
  assert.equal(k1Topic.content.format, 'k1_ros_node');
  assert.equal(k1Topic.content.data.node, '/chin_camera');
  assert.equal(k1Topic.content.data.focusTopic, '/chin_camera/image');

  const k1State = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'bodyhub-state-21', courseOnly: true });
  assert.equal(k1State.ok, true);
  assert.equal(k1State.content.format, 'k1_state_machine');
  assert.equal(k1State.content.data.focusCode, '21');

  const k1BadState = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'bodyhub-state-999', courseOnly: true });
  assert.equal(k1BadState.ok, false);
  assert.equal(k1BadState.statusCode, 404);

  const k1Base = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'baseline:机型识别', courseOnly: true });
  assert.equal(k1Base.ok, true);
  assert.equal(k1Base.content.format, 'k1_baseline');
  assert.equal(k1Base.content.data.focusItem, '机型识别');

  const k1BadBase = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: 'baseline:nonexistent', courseOnly: true });
  assert.equal(k1BadBase.ok, false);
  assert.equal(k1BadBase.statusCode, 404);

  const k1Iface = knowledgeEngine.readKnowledgeItem({ layer: 'K1', id: '/MediumSize/BodyHub/StateJump', courseOnly: true });
  assert.equal(k1Iface.ok, true);
  assert.equal(k1Iface.content.format, 'k1_interface');
  assert.equal(k1Iface.content.data.riskLevel, 'R2');

  // K2 课程实验 + 关联手册解析
  const k2 = knowledgeEngine.readKnowledgeItem({ layer: 'K2', id: 'vision_servo_color_ball', courseOnly: true });
  assert.equal(k2.ok, true);
  assert.equal(k2.content.format, 'k2_experiment');
  assert.ok(k2.content.data.relatedManualDocsResolved.some((d) => d.doc === 'ROBAN机器人使用入门' && d.available));

  // K3 官方手册分页正文 + PDF 映射 + 拒绝项目设计
  const k3 = knowledgeEngine.readKnowledgeItem({ layer: 'K3', id: 'Roban零点调试-1-', page: 2, courseOnly: true });
  assert.equal(k3.ok, true);
  assert.equal(k3.content.format, 'markdown');
  assert.equal(k3.navigation.page, 2);
  assert.equal(k3.navigation.pageCount, 12);
  assert.ok(k3.sources.some((s) => s.kind === 'pdf' && s.relativePath === 'manuals/pdf/Roban零点调试(1).pdf' && s.available));
  assert.doesNotMatch(k3.content.markdown, /\.\.\/figures\//);

  // K3 官方手册第 23 页必须脱敏明文口令与 IP（断言本身不含明文凭据字面量）
  const k3Page23 = knowledgeEngine.readKnowledgeItem({ layer: 'K3', id: 'ROBAN机器人使用入门', page: 23, courseOnly: true });
  assert.equal(k3Page23.ok, true);
  const leakedSecretRe = /(?:密码|password)\s*[：:=为是]?\s*(?!\[REDACTED)[A-Za-z0-9_.-]{4,}/i;
  assert.match(k3Page23.content.markdown, /\[REDACTED/i);
  assert.match(k3Page23.content.rawText, /\[REDACTED/i);
  assert.doesNotMatch(k3Page23.content.markdown, leakedSecretRe);
  assert.doesNotMatch(k3Page23.content.rawText, leakedSecretRe);
  assert.doesNotMatch(k3Page23.content.markdown, /\b\d{1,3}(?:\.\d{1,3}){3}\b/);

  const k3Proj = knowledgeEngine.readKnowledgeItem({
    layer: 'K3',
    id: 'RobanLab_Doctor_技术调研报告_v1.0',
    courseOnly: true
  });
  assert.equal(k3Proj.ok, false);
  assert.equal(k3Proj.statusCode, 404);

  // K4 案例脱敏与源文件映射
  const k4 = knowledgeEngine.readKnowledgeItem({ layer: 'K4', id: 'camera-chin-startup-order', courseOnly: true });
  assert.equal(k4.ok, true);
  assert.equal(k4.content.format, 'k4_case');
  assert.equal(k4.sources[0].root, 'kb');
  assert.equal(k4.sources[0].relativePath, 'cases/camera-chin-startup-order.json');
});

test('热力图聚合前过滤 scope=course 与 callerGroup=chat|diagnostic', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-kb-hm-'));
  try {
    const usageFile = path.join(tmpDir, 'knowledge-usage.jsonl');
    const now = new Date().toISOString();
    const lines = [
      { ts: now, requestId: 'r1', layer: 'K3', sourceKind: 'official_manual', targetId: 'ROBAN机器人使用入门', targetTitle: '使用入门', domain: 'camera', caller: 'chat_model', query: '相机', hit: true, score: 5 },
      { ts: now, requestId: 'r2', layer: 'K3', sourceKind: 'project_design', targetId: 'RobanLab_Doctor_技术调研报告_v1.0', targetTitle: '调研报告', domain: 'general', caller: 'chat_model', query: '调研', hit: true, score: 3 },
      { ts: now, requestId: 'r3', layer: 'K1', sourceKind: 'robot_profile', targetId: 'roban_unknown', targetTitle: 'UNKNOWN', domain: 'boot_system', caller: 'official-baseline', query: 'unknown', hit: true, score: 1 },
      { ts: now, requestId: 'r4', layer: 'K4', sourceKind: 'kb_case', targetId: 'camera-chin-startup-order', targetTitle: '下巴相机', domain: 'camera', caller: 'repair-plan', query: '下巴相机', hit: true, score: 1 }
    ];
    fs.writeFileSync(usageFile, `${lines.map((x) => JSON.stringify(x)).join('\n')}\n`, 'utf8');

    const courseAll = telemetry.buildHeatmap({ usageFile, scope: 'course' });
    assert.equal(courseAll.totals.totalCitations, 2);
    assert.ok(courseAll.topItems.every((it) => it.id !== 'roban_unknown' && it.sourceKind !== 'project_design'));

    const chatOnly = telemetry.buildHeatmap({ usageFile, scope: 'course', callerGroup: 'chat' });
    assert.equal(chatOnly.totals.totalCitations, 1);
    assert.equal(chatOnly.topItems[0].id, 'ROBAN机器人使用入门');

    const diagOnly = telemetry.buildHeatmap({ usageFile, scope: 'course', callerGroup: 'diagnostic' });
    assert.equal(diagOnly.totals.totalCitations, 1);
    assert.equal(diagOnly.topItems[0].id, 'camera-chin-startup-order');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('下巴相机修复与探测脚本去除 Kinetic 与 /home/lemon 硬编码并严格校验证据', async () => {
  assert.doesNotMatch(repair.REMOTE_SCRIPT, /\/home\/lemon/);
  assert.match(repair.REMOTE_SCRIPT, /for distro in kinetic noetic melodic/);
  assert.match(repair.REMOTE_SCRIPT, /robot_ros_application_newest/);
  assert.match(repair.REMOTE_SCRIPT, /ROS_MASTER_URI/);
  assert.match(repair.REMOTE_SCRIPT, /aborted_missing_launch/);
  assert.match(repair.REMOTE_SCRIPT, /aborted_ros_env/);
  assert.match(repair.REMOTE_SCRIPT, /preReady\|pause\)/);
  assert.match(repair.REMOTE_SCRIPT, /AFTER_SAMPLES/);
  assert.match(repair.REMOTE_SCRIPT, /AFTER_MIN_RATE/);
  assert.match(repair.REMOTE_SCRIPT, /AFTER_NODE_ALIVE/);

  const probeSh = fs.readFileSync(path.join(REPO, 'templates', 'probe.sh'), 'utf8');
  assert.match(probeSh, /robot_ros_application_newest/);
  assert.match(probeSh, /CHIN_LAUNCH_PATH=/);

  // 缺少明确 REPAIR_STATUS 时不得凭 exit_code=0 误判成功
  const mockCtx = {
    log: () => {},
    runCommand: async () => ({ code: 0, stdout: 'ROS_ENV=OK\n', stderr: '' }),
    remote: { host: '192.0.2.10', user: 'lemon', port: 22 }
  };
  const res = await repair.run(mockCtx, { action: 'restart-chin-camera', confirm: false });
  assert.equal(res.status, 'failed');
  assert.equal(res.verification.passed, false);
});

test('下巴相机自检、诊断与前置条件不再在 Master 不可达、宽限期或缺少 USB/launch 时误报', () => {
  const baseProbe = {
    sshOk: true,
    rosMaster: 'FAIL',
    uptimeSeconds: 300,
    usbServo: 'OK',
    usbCam: 'OK',
    chinCameraNode: 'UNREACHABLE',
    realsenseNode: 'UNREACHABLE',
    bodyhubState: 'preReady',
    masterId: 0,
    poseQueue: 0,
    jointQueue: 0,
    jointCount: 22,
    temperatures: [],
    tempZeroIds: [],
    servoScanIds: [],
    servoScanRaw: '',
    nodes: [],
    rates: { chinCamera: null, cameraColor: null, battery: null },
    battery: { voltage: 12.1 },
    logs: { dxlBulkReadErrors: 0, deadProcesses: 0, masterUnreachableLogs: 0 },
    chinLaunch: 'OK'
  };

  // ROS Master 不可达 -> unknown 而非 fail
  const masterFailEval = selfcheck.evaluate(baseProbe);
  assert.equal(masterFailEval.checks.find((c) => c.id === 'camera_chin').status, 'unknown');
  assert.equal(masterFailEval.checks.find((c) => c.id === 'chin_camera_node').status, 'unknown');

  // 开机宽限期内 -> warn 而非 fail
  const bootEval = selfcheck.evaluate({ ...baseProbe, rosMaster: 'OK', uptimeSeconds: 45 });
  assert.equal(bootEval.checks.find((c) => c.id === 'camera_chin').status, 'warn');

  // USB 缺失 -> 输出 USB 缺失假设而非“设备节点现在存在”
  const noUsbProbe = { ...baseProbe, rosMaster: 'OK', usbCam: 'MISSING' };
  const noUsbEval = selfcheck.evaluate(noUsbProbe);
  const noUsbDiag = diagnose.build(noUsbProbe, noUsbEval.checks);
  assert.ok(noUsbDiag.hypotheses.some((h) => h.id === 'chin-camera-usb-missing'));
  assert.ok(!noUsbDiag.hypotheses.some((h) => h.id === 'chin-camera-startup-order'));
  assert.equal(noUsbDiag.repairCandidates.length, 0);

  // launch 缺失 -> 阻断自动修复计划与候选；若出图正常则明确区分仅影响自动重启
  const noLaunchProbe = { ...baseProbe, rosMaster: 'OK', usbCam: 'OK', chinLaunch: 'MISSING' };
  const noLaunchEval = selfcheck.evaluate(noLaunchProbe);
  const noLaunchDiag = diagnose.build(noLaunchProbe, noLaunchEval.checks);
  assert.equal(noLaunchDiag.repairCandidates.length, 0);
  const pre = matching.evaluatePreconditions({ bodyhubState: ['preReady'], masterId: 0, usbCam: 'OK', chinLaunch: 'OK' }, noLaunchProbe);
  assert.equal(pre.ok, false);

  const healthyNoLaunch = baselineChecks.officialBaselineChecks({ ...noLaunchProbe, rates: { chinCamera: 12.5 } });
  const launchChk = healthyNoLaunch.find((c) => c.id === 'chin_launch_path');
  assert.match(launchChk.detail, /当前出图正常/);

  // 主动实测 ROS Master 不可达 -> unknown
  const live = evaluateLive({
    LIVE_ROS_ENV: 'OK',
    LIVE_ROS_MASTER: 'FAIL',
    LIVE_USB_CAM: 'OK',
    LIVE_CHIN_NODE: 'UNREACHABLE',
    LIVE_CHIN_HZ: 'NO_DATA'
  }, ['camera_chin']);
  assert.equal(live.checks.find((c) => c.id === 'live_camera_chin').status, 'unknown');
});
