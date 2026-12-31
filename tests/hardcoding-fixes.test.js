'use strict';
/**
 * 全仓硬编码专项修复（P0 + P1）独立回归测试。
 * 运行：node --test tests/hardcoding-fixes.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { spawnSync } = require('node:child_process');
const REPO = path.resolve(__dirname, '..');

const selfcheck = require('../skills/selfcheck.js');
const probeResults = require('../skills/diagnostics/probe-results.js');
const calibrationPlan = require('../skills/calibration-plan.js');
const calibrationOffset = require('../skills/calibration-offset.js');
const calibrationVerify = require('../skills/calibration-verify.js');
const sshRun = require('../skills/ssh-run.js');
const robotRead = require('../skills/robot-read.js');
const fleetCompare = require('../workflow/fleet-compare.js');
const motionRun = require('../skills/motion-run.js');
const classification = require('../skills/commands/classification.js');
const { createPromptBuilder } = require('../client/model/prompt.js');
const officialBaseline = require('../skills/official-baseline.js');
const codePaths = require('../skills/code/paths.js');

test('P0-1 & P1-5：active-probe 节点实测兼容 Roban 2.0 /BodyHubNode 且 STATE_LEVEL 覆盖 external_control', () => {
  const nodesRoban2 = selfcheck.EXPECTED_NODES.map((n) => (n === '/BodyHubNodeNew' ? '/BodyHubNode' : n));
  const out = probeResults.evaluate(
    { LIVE_ROS_MASTER: 'OK', LIVE_NODES: nodesRoban2.join(','), LIVE_BH_STATE: 'external_control', LIVE_BH_MASTER_ID: '0', LIVE_BH_POSE_QUEUE: '0', LIVE_BH_JOINT_QUEUE: '0' },
    ['nodes', 'bodyhub'],
    {}
  );
  const byId = Object.fromEntries(out.checks.map((c) => [c.id, c]));
  assert.equal(byId.live_nodes.status, 'ok', 'Roban 2.0 使用 /BodyHubNode 时不得误报缺 /BodyHubNodeNew');
  assert.deepEqual(byId.live_nodes.evidence.missing, []);
  assert.equal(byId.live_bodyhub.status, 'warn', 'external_control（状态 29）应判为 warn 而非 unknown');

  // 真正缺少 BodyHub 节点时仍应报告缺失，即使传入过期在线 probe 也不得掩盖故障
  const withoutBh = selfcheck.EXPECTED_NODES.filter((n) => n !== '/BodyHubNodeNew');
  const missOut = probeResults.evaluate(
    { LIVE_ROS_MASTER: 'OK', LIVE_NODES: withoutBh.join(','), LIVE_BH_STATE: 'UNKNOWN' },
    ['nodes'],
    { probe: { bodyhubState: 'preReady', bodyhubServices: 12 } }
  );
  const missCheck = missOut.checks.find((c) => c.id === 'live_nodes');
  assert.equal(missCheck.status, 'warn');
  assert.ok(missCheck.evidence.missing.includes('/BodyHubNodeNew'));
});

test('P0-2：零位标定不再硬编码 /home/lemon 与单一 robot_ros_application，支持自定义用户/端口/_newest', async () => {
  assert.doesNotMatch(calibrationPlan.LAYER_PATH.pose, /\/home\/lemon/);
  assert.doesNotMatch(calibrationPlan.LAYER_PATH.pack, /\/home\/lemon/);
  const packScript = calibrationPlan.buildReadLayerScript('pack');
  assert.match(packScript, /\$HOME\/robot_ros_application\/catkin_ws\/src\/bodyhub_new\/config\/offset\.yaml/);
  assert.match(packScript, /\$HOME\/robot_ros_application_newest\/catkin_ws\/src\/bodyhub_new\/config\/offset\.yaml/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-cal-hc-'));
  const origRun = sshRun.run;
  let lastCall = null;
  sshRun.run = async (_ctx, opts) => {
    lastCall = opts;
    return {
      code: 0,
      stdout: '__ROBAN_OFFSET_PATH__=/home/alice/robot_ros_application_newest/catkin_ws/src/bodyhub_new/config/offset.yaml\noffset:\n  ID7: 2.5\n',
      stderr: ''
    };
  };
  try {
    const ctx = { log() {}, fs, remote: { host: '192.0.2.50', user: 'alice', port: 2222 } };
    const off = await calibrationOffset.run(ctx, {
      jointId: 7,
      layer: 'pack',
      delta: 1.5,
      sign: 1,
      calibrationDir: tmpDir
    });
    assert.equal(lastCall.command, 'bash -s');
    assert.equal(off.remotePath, '/home/alice/robot_ros_application_newest/catkin_ws/src/bodyhub_new/config/offset.yaml');
    assert.equal(off.candidateOffset, 4);
    assert.match(off.applyCommand, /scp -P 2222 /);
    assert.match(off.applyCommand, /ssh -p 2222 alice@<ROBOT_IP>/);
    const scriptText = fs.readFileSync(off.applyScriptPath, 'utf8');
    assert.ok(scriptText.includes("TARGET='/home/alice/robot_ros_application_newest/catkin_ws/src/bodyhub_new/config/offset.yaml'"));
    assert.doesNotMatch(scriptText, /\/home\/lemon/);

    const ver = await calibrationVerify.run(ctx, { jointId: 7, layer: 'pack', expectedOffset: 2.5 });
    assert.equal(ver.remotePath, '/home/alice/robot_ros_application_newest/catkin_ws/src/bodyhub_new/config/offset.yaml');
    assert.equal(ver.matches, true);

    // 边界：非法用户名/非法端口拒绝，含反斜杠的远端路径不写入裸 TARGET 而是回退候选探测
    await assert.rejects(
      () => calibrationOffset.run({ log() {}, fs, remote: { host: '192.0.2.50', user: 'bad;rm -rf /', port: 22 } }, {
        jointId: 7, layer: 'pack', delta: 1, sign: 1, calibrationDir: tmpDir
      }),
      /非法的 SSH 用户名/
    );
    await assert.rejects(
      () => calibrationOffset.run({ log() {}, fs, remote: { host: '192.0.2.50', user: 'alice', port: 70000 } }, {
        jointId: 7, layer: 'pack', delta: 1, sign: 1, calibrationDir: tmpDir
      }),
      /非法的 SSH 端口/
    );
    sshRun.run = async () => ({
      code: 0,
      stdout: '__ROBAN_OFFSET_PATH__=/home/alice/bad\\path/offset.yaml\noffset:\n  ID7: 2.5\n',
      stderr: ''
    });
    const bsOff = await calibrationOffset.run(ctx, {
      jointId: 7, layer: 'pack', delta: 1, sign: 1, calibrationDir: tmpDir
    });
    const bsScript = fs.readFileSync(bsOff.applyScriptPath, 'utf8');
    assert.match(bsScript, /for cand in /);
    assert.doesNotMatch(bsScript, /bad\\path/);
  } finally {
    sshRun.run = origRun;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0-3：robot_exec 远端初始化脚本同时兼容 robot_ros_application 与 _newest 并包含 set +u', () => {
  const script = robotRead.buildRemoteScript('rostopic list', 10);
  assert.match(script, /^set \+u/m);
  assert.match(script, /robot_ros_application\/catkin_ws\/devel\/setup\.bash/);
  assert.match(script, /robot_ros_application_newest\/catkin_ws\/devel\/setup\.bash/);
});

test('P0-4：fleet-compare 放行 Roban 2.0 同型组，仍拦截异型混组与 UNKNOWN', () => {
  const makeSample = (id, model, bad) => ({
    id,
    probe: {
      sshOk: true, robotModel: model, usbCam: 'OK', chinLaunch: 'OK',
      masterId: 0, bodyhubState: 'preReady', uptimeSeconds: 360
    },
    checks: Object.entries({
      camera_chin: bad ? 'fail' : 'ok',
      chin_camera_node: bad ? 'warn' : 'ok',
      bodyhub_queues: 'ok',
      ros_master: 'ok',
      expected_nodes: 'ok',
      servo_temperature: 'ok',
      battery_voltage: 'ok'
    }).map(([cid, status]) => ({ id: cid, status })),
    plans: [{
      component: 'camera.chin',
      status: 'ready',
      autoRepairable: true,
      playbook: [{ action: 'restart-chin-camera' }],
      unit: { checks: ['camera_chin', 'chin_camera_node'], generatedPlaybook: [] }
    }]
  });

  const roban2Group = fleetCompare.compare([makeSample('R1', 'Roban 2.0', true), makeSample('R2', 'Roban 2.0', false)]);
  assert.ok(roban2Group.candidate, `Roban 2.0 同型组应允许生成相机修复候选，实际 reason=${roban2Group.reason}`);
  assert.equal(roban2Group.candidate.robotId, 'R1');

  const mixedGroup = fleetCompare.compare([makeSample('R1', 'Roban 1.0', true), makeSample('R2', 'Roban 2.0', false)]);
  assert.equal(mixedGroup.candidate, null, '异型混组必须拦截');

  const unknownGroup = fleetCompare.compare([makeSample('R1', 'UNKNOWN', true), makeSample('R2', 'UNKNOWN', false)]);
  assert.equal(unknownGroup.candidate, null, 'UNKNOWN 机型组必须拦截');
});

test('P0-5：package_native.py 不再硬编码 E:\\node\\node.EXE 个人路径', () => {
  const src = fs.readFileSync(path.join(REPO, 'windows', 'RobanLabConsole', 'package_native.py'), 'utf8');
  assert.doesNotMatch(src, /E:\\node|E:\/node/i);
  assert.match(src, /def _find_node\(/);
  assert.match(src, /shutil\.which\("node"\)/);
});

test('P0-6：motion-run 远端与本机 Python 解释器具备完整回退链，且急停脚本不因缺 Python 提前退出', () => {
  const snippet = motionRun.ROS_SETUP_SNIPPET.join('\n');
  assert.match(snippet, /ROS_DISTRO:-.*noetic/);
  assert.match(snippet, /command -v python3/);
  assert.match(snippet, /command -v python/);
  assert.doesNotMatch(snippet, /exit 127/, 'ROS_SETUP_SNIPPET 不得在急停前提前 exit 127');

  const execScript = motionRun.remoteScript({ executionId: 'e1' });
  assert.match(execScript, /if \[ -z "\$py" \]; then echo "NO_PYTHON" >&2; exit 127; fi/);
  const stopScript = motionRun.remoteStopScript('e1');
  assert.doesNotMatch(stopScript, /exit 127/, '急停脚本必须先写取消标记并执行 StateJump stop/reset');
  assert.match(stopScript, /if \[ -n "\$py" \]; then/);

  const prev = process.env.ROBAN_PYTHON_BIN;
  process.env.ROBAN_PYTHON_BIN = '/custom/bin/python3';
  try {
    const resolved = motionRun.resolveLocalPython();
    assert.deepEqual(resolved, { bin: '/custom/bin/python3', prefixArgs: [] });
  } finally {
    if (prev === undefined) delete process.env.ROBAN_PYTHON_BIN;
    else process.env.ROBAN_PYTHON_BIN = prev;
  }
});

test('P1-2：robot_exec 命令分级覆盖绝对与相对路径的 robot_ros_application_newest 厂商脚本审批', () => {
  const r1 = classification.classifyCommand('python ~/robot_ros_application/catkin_ws/src/demo.py');
  const r2 = classification.classifyCommand('python3 ~/robot_ros_application_newest/catkin_ws/src/demo.py');
  const r3 = classification.classifyCommand('python3 robot_ros_application_newest/catkin_ws/src/demo.py');
  assert.equal(r1.tier, 'approval');
  assert.equal(r2.tier, 'approval');
  assert.equal(r3.tier, 'approval');
});

test('P1-3：Agent 与代码诊断提示词兼容 Roban 1.0/2.0，不再写死单一 Ubuntu 16.04 + Kinetic', () => {
  const builder = createPromptBuilder((x) => String(x));
  const sysPrompt = builder.buildSystemPrompt({}, { sha256: 'abc' });
  assert.match(sysPrompt, /Roban 1\.0/);
  assert.match(sysPrompt, /Roban 2\.0/);
  assert.match(sysPrompt, /Noetic/);

  const codeDiagSrc = fs.readFileSync(path.join(REPO, 'skills', 'code-diagnose.js'), 'utf8');
  assert.match(codeDiagSrc, /Roban 1\.0\/2\.0/);
  assert.match(codeDiagSrc, /Noetic/);
});

test('P1-4：official-baseline 同样校验 Roban 2.0 与 ROS Noetic 一致性', () => {
  const mismatches = officialBaseline.compare(
    { robotModel: 'Roban 2.0', osRelease: 'Ubuntu 20.04.6 LTS', rosDistro: 'kinetic' },
    {},
    null
  );
  const rosCheck = mismatches.find((m) => m.item === 'ROS 版本与机型');
  assert.ok(rosCheck, 'Roban 2.0 实测为 kinetic 时必须产生 ROS 版本与机型告警');
  assert.equal(rosCheck.status, 'warn');
  assert.match(rosCheck.statement, /Roban 2\.0.*noetic/i);

  const okMismatches = officialBaseline.compare(
    { robotModel: 'Roban 2.0', osRelease: 'Ubuntu 20.04.6 LTS', rosDistro: 'noetic' },
    {},
    null
  );
  assert.equal(okMismatches.find((m) => m.item === 'ROS 版本与机型'), undefined);
});

test('P1-6：非 lemon 用户的默认远端白名单包含全部标准子目录', () => {
  const prev = process.env.ROBAN_CODE_ALLOWLIST;
  delete process.env.ROBAN_CODE_ALLOWLIST;
  try {
    const list = codePaths.getDefaultRemoteAllowlist('roban2');
    for (const sub of [
      'student_ws',
      'experiments',
      'roban_experiments',
      'workspace',
      'catkin_ws/src',
      'robot_ros_application/catkin_ws/src/ros_actions_node/scripts',
      'robot_ros_application_newest/catkin_ws/src/ros_actions_node/scripts'
    ]) {
      assert.ok(list.includes(`/home/roban2/${sub}`), `缺少 /home/roban2/${sub}`);
    }
  } finally {
    if (prev !== undefined) process.env.ROBAN_CODE_ALLOWLIST = prev;
  }
});

test('P1-7：ssh-run 同目录工具解析与 Windows SOCKS5 connect.exe 代理优先解析', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roban-ssh-sib-'));
  const prevBin = process.env.ROBAN_SSH_BIN;
  const prevKg = process.env.ROBAN_SSH_KEYGEN_BIN;
  const prevKs = process.env.ROBAN_SSH_KEYSCAN_BIN;
  try {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const fakeSsh = path.join(tmpDir, `ssh${ext}`);
    const fakeKg = path.join(tmpDir, `ssh-keygen${ext}`);
    const fakeKs = path.join(tmpDir, `ssh-keyscan${ext}`);
    fs.writeFileSync(fakeSsh, '', 'utf8');
    fs.writeFileSync(fakeKg, '', 'utf8');
    fs.writeFileSync(fakeKs, '', 'utf8');

    process.env.ROBAN_SSH_BIN = fakeSsh;
    delete process.env.ROBAN_SSH_KEYGEN_BIN;
    delete process.env.ROBAN_SSH_KEYSCAN_BIN;

    assert.equal(sshRun.sshKeygenBinary(), fakeKg);
    assert.equal(sshRun.sshKeyscanBinary(), fakeKs);

    // Windows 下检测到 Git connect.exe（含空格默认安装路径）时必须转为正斜杠并使用双引号，同时兼容 Win32-OpenSSH 与 MSYS2 ssh.exe
    const spaceProxy = sshRun.resolveProxyCommand('127.0.0.1:7890', {
      platform: 'win32',
      sshBin: 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
      existsSync: (p) => p.replace(/\\/g, '/').toLowerCase().endsWith('/program files/git/mingw64/bin/connect.exe')
    });
    assert.ok(!spaceProxy.includes('\\'), 'Windows connect.exe 路径必须转为正斜杠');
    assert.ok(!spaceProxy.includes("'"), 'Win32-OpenSSH 不支持单引号路径，含空格路径必须使用双引号');
    assert.match(spaceProxy, /^"[^"]*\/Program Files\/Git\/mingw64\/bin\/connect\.exe" -S 127\.0\.0\.1:7890 %h %p$/i);

    // 无空格路径且含反斜杠的场景同样输出纯正斜杠无冗余引号
    const noSpaceProxy = sshRun.resolveProxyCommand('127.0.0.1:7890', {
      platform: 'win32',
      sshBin: 'D:\\Git\\usr\\bin\\ssh.exe',
      existsSync: (p) => p.replace(/\\/g, '/').toLowerCase().endsWith('/git/mingw64/bin/connect.exe')
    });
    assert.ok(!noSpaceProxy.includes('\\'));
    assert.match(noSpaceProxy, /^[^"']*\/connect\.exe -S 127\.0\.0\.1:7890 %h %p$/);

    // 非法 proxy（含注入字符或非法端口）必须拒绝
    assert.throws(() => sshRun.resolveProxyCommand('127.0.0.1:7890;whoami'), /非法的 SSH 代理地址/);
    assert.throws(() => sshRun.resolveProxyCommand('127.0.0.1:70000'), /非法的 SSH 代理地址/);

    // 非 Windows 保持 nc -X 5
    const posixProxy = sshRun.resolveProxyCommand('127.0.0.1:7890', { platform: 'linux' });
    assert.equal(posixProxy, 'nc -X 5 -x 127.0.0.1:7890 %h %p');
  } finally {
    if (prevBin === undefined) delete process.env.ROBAN_SSH_BIN; else process.env.ROBAN_SSH_BIN = prevBin;
    if (prevKg === undefined) delete process.env.ROBAN_SSH_KEYGEN_BIN; else process.env.ROBAN_SSH_KEYGEN_BIN = prevKg;
    if (prevKs === undefined) delete process.env.ROBAN_SSH_KEYSCAN_BIN; else process.env.ROBAN_SSH_KEYSCAN_BIN = prevKs;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0-1 & P1-5（selfcheck 单源导出）：findMissingExpectedNodes 与 STATE_LEVEL 覆盖 external_control', () => {
  assert.equal(typeof selfcheck.findMissingExpectedNodes, 'function');
  assert.equal(selfcheck.STATE_LEVEL.external_control, 'warn');
  assert.equal(probeResults.evaluate({ LIVE_BH_STATE: 'external_control', LIVE_BH_MASTER_ID: '0', LIVE_BH_POSE_QUEUE: '0', LIVE_BH_JOINT_QUEUE: '0' }, ['bodyhub'], {}).checks[0].status, 'warn');

  const nodes2 = selfcheck.EXPECTED_NODES.map((n) => (n === '/BodyHubNodeNew' ? '/BodyHubNode' : n));
  assert.deepEqual(selfcheck.findMissingExpectedNodes(nodes2), []);

  const sc = selfcheck.evaluate({
    sshOk: true,
    rosMaster: 'OK',
    nodes: nodes2,
    uptimeSeconds: 300,
    diskUsedPct: 30,
    bodyhubState: 'external_control',
    bodyhubServices: 5,
    masterId: 0,
    poseQueue: 0,
    jointQueue: 0,
    jointCount: 22,
    temperatures: [35],
    tempZeroIds: [],
    servoScanIds: Array.from({ length: 22 }, (_, i) => i + 1),
    servoScanRaw: '1..22',
    usbServo: 'OK',
    usbCam: 'OK',
    chinCameraNode: 'OK',
    realsenseNode: 'OK',
    rates: { cameraColor: 30, chinCamera: 25, battery: 1, imuTorso: null, sensorTemperature: null },
    battery: { voltage: 12.2 },
    logs: { dxlBulkReadErrors: 0, deadProcesses: 0, masterUnreachableLogs: 0 },
    ntpSynced: 'yes'
  });
  assert.equal(sc.checks.find((c) => c.id === 'bodyhub_state').status, 'warn');
  assert.equal(sc.checks.find((c) => c.id === 'expected_nodes').status, 'ok');
});

test('P0-5 & P1-1（server_launcher.py）：移除 E:/node 硬编码并实测目录递归 mtime 扫描与忽略规则', () => {
  const src = fs.readFileSync(path.join(REPO, 'windows', 'RobanLabConsole', 'py', 'server_launcher.py'), 'utf8');
  assert.doesNotMatch(src, /Path\("E:\/node"\)|E:\\node/i);
  assert.match(src, /BACKEND_WATCH_DIRS\s*=/);
  assert.match(src, /BACKEND_WATCH_IGNORE_DIRS\s*=/);
  assert.match(src, /os\.walk\(base\)/);

  const py = motionRun.resolveLocalPython();
  const pyCode = [
    'import os, sys, tempfile, time',
    'from pathlib import Path',
    `sys.path.insert(0, ${JSON.stringify(path.join(REPO, 'windows', 'RobanLabConsole', 'py'))})`,
    'import server_launcher as sl',
    'assert ("skills", "motion-run.js") in sl.BACKEND_WATCH_FILES',
    'assert ("tools", "motion_executor.py") in sl.BACKEND_WATCH_FILES',
    'with tempfile.TemporaryDirectory() as td:',
    '    root = Path(td)',
    '    (root / "tools" / "sub").mkdir(parents=True)',
    '    (root / "skills" / "tests").mkdir(parents=True)',
    '    (root / "skills" / "__pycache__").mkdir(parents=True)',
    '    f_core = root / "tools" / "sub" / "helper.py"',
    '    f_core.write_text("x=1\\n", encoding="utf-8")',
    '    t1 = time.time() - 100',
    '    os.utime(f_core, (t1, t1))',
    '    m1 = sl.local_backend_mtime_ms(root)',
    '    assert abs(m1 - t1 * 1000.0) < 2000',
    '    t_future = time.time() + 500',
    '    for p in (root / "skills" / "a.test.js", root / "skills" / "b.test.py", root / "skills" / "tests" / "c.js", root / "skills" / "__pycache__" / "d.py"):',
    '        p.write_text("x\\n", encoding="utf-8")',
    '        os.utime(p, (t_future, t_future))',
    '    assert abs(sl.local_backend_mtime_ms(root) - m1) < 1.0',
    '    os.utime(f_core, (t_future, t_future))',
    '    assert sl.is_local_server_stale("http://127.0.0.1:8790", {"repo": root.name, "startedAt": m1}, root) is True',
    'print("PY_OK")'
  ].join('\n');
  const res = spawnSync(py.bin, [...py.prefixArgs, '-c', pyCode], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(res.status, 0, `Python 实测失败: ${res.stderr || res.stdout}`);
  assert.match(res.stdout, /PY_OK/);
});

