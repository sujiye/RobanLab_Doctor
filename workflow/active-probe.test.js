'use strict';
/**
 * active-probe 单测（不连机器人）。
 * 运行：node --test workflow/active-probe.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const activeProbe = require('../skills/active-probe.js');
const generalWorkflow = require('../workflow/general-diagnosis-workflow.js');

test('selectTests：按描述症状选择针对性实测', () => {
  const arm = activeProbe.selectTests({ description: '右臂抬不起来，关节没反应' });
  assert.ok(arm.tests.includes('joints'));
  assert.ok(arm.tests.includes('servo_scan'));
  assert.ok(arm.tests.includes('bodyhub'));
  assert.equal(arm.redFlags, false);

  const cam = activeProbe.selectTests({ description: '相机黑屏没有画面' });
  assert.ok(cam.tests.includes('camera_chin'));
  assert.ok(cam.tests.includes('camera_realsense'));

  const chin = activeProbe.selectTests({ description: '下巴相机画面黑屏' });
  assert.ok(chin.tests.includes('camera_chin'));
  assert.ok(!chin.tests.includes('camera_realsense'));

  const audio = activeProbe.selectTests({ description: '麦克风听不到，语音没反应' });
  assert.deepEqual(audio.tests, ['audio']);

  const battery = activeProbe.selectTests({ description: '电池续航很短，电压掉得快' });
  assert.deepEqual(battery.tests, ['battery']);

  const generic = activeProbe.selectTests({ description: '机器人整体不太对劲' });
  assert.ok(generic.tests.includes('bodyhub'));
  assert.ok(generic.tests.includes('joints'));
  assert.ok(generic.tests.includes('nodes'));
});

test('红旗描述：不选择也不发送任何远程指令', async () => {
  const sel = activeProbe.selectTests({ description: '关节冒烟而且有焦味' });
  assert.equal(sel.redFlags, true);
  assert.deepEqual(sel.tests, []);
  let called = false;
  const ctx = {
    log() {},
    remote: { host: '192.0.2.10', user: 'lemon', port: 22 },
    fs
  };
  // run 在红旗时必须短路，不触发 ssh-run（这里用假 ctx 也不会走到 ssh）
  const out = await activeProbe.run(ctx, { description: '关节冒烟而且有焦味', checks: [{ id: 'ssh', status: 'ok' }] });
  assert.equal(out.activeTests.skipped, true);
  assert.equal(out.activeTests.reason, 'red_flags');
  assert.ok(out.activeTests.steps[0].detail.includes('断电'));
  assert.equal(called, false);
});

function syntheticRaw() {
  return {
    LIVE_HOST: 'roban-demo',
    LIVE_TIME: '2026-12-17 10:00:00 +0800',
    LIVE_BH_STATE: 'preReady',
    LIVE_BH_POSE_QUEUE: '0',
    LIVE_BH_JOINT_QUEUE: '0',
    LIVE_BH_MASTER_ID: '0',
    LIVE_JOINT_ANGLES: '[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0, 16.0, 17.0, 18.0, 19.0, 20.0, 21.0, 22.0]',
    LIVE_JOINT_COUNT: '22',
    LIVE_TEMPS: '[36, 37, 0, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56]',
    LIVE_SERVO_SCAN: '[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]',
    LIVE_USB_CAM: 'OK',
    LIVE_VIDEO_NODES: '3',
    LIVE_REALSENSE_USB: 'OK',
    LIVE_CHIN_NODE: 'OK',
    LIVE_CHIN_HZ: '15.0',
    LIVE_CHIN_FRAME: 'height=480; width=640; encoding="rgb8"; step=1920; ',
    LIVE_REALSENSE_NODE: 'OK',
    LIVE_REALSENSE_HZ: '30.0',
    LIVE_REALSENSE_FRAME: 'height=480; width=640; encoding="rgb8"; ',
    LIVE_AUDIO_NODES: '/ros_aiui_node',
    LIVE_AUDIO_TOPICS: '/micarrays/wakeup',
    LIVE_WAKEUP_HZ: 'NO_DATA',
    LIVE_WAKEUP_SAMPLE: 'data: [0, 1]',
    LIVE_SND_DEVICES: 'controlC0,pcmC0D0c',
    LIVE_BH_MASTER_ID2: '0',
    LIVE_IMU_HZ: '50.0',
    LIVE_SENSOR_TEMP_HZ: '1.0',
    LIVE_BAT_VOLTAGE: '12.60',
    LIVE_BAT_PERCENTAGE: '85.0',
    LIVE_BAT_CURRENT: '1.20',
    LIVE_FOOT_TOPICS: '/foot_pressure/left,/foot_pressure/right',
    LIVE_FOOT_0_TOPIC: '/foot_pressure/left',
    LIVE_FOOT_0_SAMPLE: 'data: [1, 2, 3]',
    LIVE_ROS_MASTER: 'OK',
    LIVE_NODES: '/rosout,/BodyHubNodeNew',
    LIVE_ROSLOG_ERROR_COUNT: '0',
    LIVE_ROSLOG_ERRORS: 'NONE',
    LIVE_ROSLOG_DEAD_COUNT: '0',
    LIVE_ROSLOG_DEAD: 'NONE',
    LIVE_UPTIME: 'up_2_days',
    LIVE_LOADAVG: '0.5,0.4,0.3',
    LIVE_MEM_AVAIL_MB: '2048',
    LIVE_DISK_PCT: '37'
  };
}

test('evaluate：全部实测项（正常数据）', () => {
  const raw = syntheticRaw();
  const blocks = {
    imu: 'header: \n  seq: 1\norientation: \n  x: 0.0\n  y: 0.0\n  z: 0.0\n  w: 1.0\nangular_velocity: \n  x: 0.0\n  y: 0.0\n  z: 0.0\nlinear_acceleration: \n  x: 0.0\n  y: 0.0\n  z: 9.81\n',
    sensorTemp: 'temperature: 36.5\ndata: [35, 36]'
  };
  const tests = ['bodyhub', 'joints', 'servo_scan', 'camera_chin', 'camera_realsense', 'audio', 'imu', 'sensor_temp', 'battery', 'foot', 'nodes', 'roslog', 'host'];
  const out = activeProbe.evaluate(raw, tests, { blocks });
  const byId = Object.fromEntries(out.checks.map((c) => [c.id, c]));
  assert.equal(byId.live_bodyhub.status, 'ok');
  assert.equal(byId.live_joints.status, 'warn'); // 温度 0 读数
  assert.equal(byId.live_servo_scan.status, 'ok');
  assert.equal(byId.live_camera_chin.status, 'ok');
  assert.ok(byId.live_camera_chin.detail.includes('640×480 rgb8'));
  assert.equal(byId.live_camera_realsense.status, 'ok');
  assert.equal(byId.live_audio.status, 'ok');
  assert.equal(byId.live_imu.status, 'ok');
  assert.ok(byId.live_imu.detail.includes('9.81'));
  assert.equal(byId.live_sensor_temp.status, 'ok');
  assert.equal(byId.live_battery.status, 'ok');
  assert.equal(byId.live_foot.status, 'ok');
  assert.equal(byId.live_nodes.status, 'warn'); // 缺少期望节点（合成数据只有 2 个）
  assert.equal(byId.live_roslog.status, 'ok');
  assert.equal(byId.live_host.status, 'ok');
  assert.equal(out.steps.length, tests.length);
});

test('evaluate：相机黑屏/节点失联与电池低电压判据', () => {
  const raw = Object.assign(syntheticRaw(), {
    LIVE_CHIN_NODE: 'UNREACHABLE',
    LIVE_CHIN_HZ: 'NO_DATA',
    LIVE_CHIN_FRAME: 'NO_DATA',
    LIVE_USB_CAM: 'MISSING',
    LIVE_REALSENSE_NODE: 'UNREACHABLE',
    LIVE_REALSENSE_HZ: 'NO_DATA',
    LIVE_REALSENSE_FRAME: 'NO_DATA',
    LIVE_REALSENSE_USB: 'MISSING',
    LIVE_BAT_VOLTAGE: '10.2',
    LIVE_BH_STATE: 'error',
    LIVE_SERVO_SCAN: 'SKIPPED_STATE_error'
  });
  const out = activeProbe.evaluate(raw, ['bodyhub', 'camera_chin', 'camera_realsense', 'battery', 'servo_scan'], {});
  const byId = Object.fromEntries(out.checks.map((c) => [c.id, c]));
  assert.equal(byId.live_bodyhub.status, 'fail');
  assert.equal(byId.live_camera_chin.status, 'fail');
  assert.equal(byId.live_camera_realsense.status, 'fail');
  assert.equal(byId.live_battery.status, 'fail');
  assert.equal(byId.live_servo_scan.status, 'unknown');
});

test('extractBlock / frameSummary', () => {
  const stdout = 'A=1\nLIVE_IMU_BEGIN\norientation:\n  x: 0.1\nLIVE_IMU_END\nB=2\n';
  assert.ok(activeProbe.extractBlock(stdout, 'LIVE_IMU').includes('orientation:'));
  assert.equal(activeProbe.frameSummary('height=480; width=640; encoding="rgb8"; '), '640×480 rgb8');
  assert.equal(activeProbe.frameSummary('NO_DATA'), '');
});

test('通用诊断 workflow 包含现场实测步骤（在 selfcheck 与 hypotheses 之间）', () => {
  const ids = generalWorkflow.STEPS.map((s) => s.id);
  const iSelf = ids.indexOf('selfcheck');
  const iActive = ids.indexOf('active');
  const iHyp = ids.indexOf('hypotheses');
  assert.ok(iActive > iSelf && iActive < iHyp);
  const step = generalWorkflow.STEPS[iActive];
  assert.equal(step.skill, 'active-probe');
  assert.equal(step.when({}, { skipProbe: true }), false);
  assert.equal(step.when({}, { probe: { sshOk: false } }), false);
  assert.equal(step.when({}, { probe: { sshOk: true } }), true);
});

test('active-tests.sh 模板只含只读命令，不含运动/重启/写入', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'templates', 'active-tests.sh'), 'utf8');
  assert.ok(script.includes('ACTIVE_TESTS'));
  for (const forbidden of ['StateJump', 'SetServoTarPosition', 'SyncWrite', 'roslaunch ', 'reboot', 'shutdown', 'killall', 'rostopic pub', 'Torque_Enable']) {
    const code = script.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    assert.ok(!code.includes(forbidden), `模板不应包含 ${forbidden}`);
  }
});
