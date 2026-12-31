'use strict';

const { failureHint: sshFailureHint } = require('./ssh-run.js');
const { officialBaselineChecks, BOOT_GRACE_SECONDS } = require('./diagnostics/baseline-checks.js');

/**
 * selfcheck —— 把 env-probe 的原始数据转成可审计的检查项。
 *
 * 判定原则：
 *  - 没有数据 ≠ 正常，标 UNKNOWN；
 *  - BodyHub 话题是事件式发布，短窗口无消息不能直接判故障；
 *  - GetJointAngle 是软件缓存角，不是电机实测；
 *  - 温度 0 是无读数，不是 0°C；电池用电压，不用 percentage。
 */

const id = 'selfcheck';
const title = '规则化自检判定';
const description = '返回 checks[] 与 ok/warn/fail/unknown 汇总';
const inputs = { probe: 'env-probe 的输出对象' };

const EXPECTED_NODES = [
  '/BodyHubNodeNew',
  '/SensorHubNode',
  '/camera/realsense2_camera',
  '/camera/realsense2_camera_manager',
  '/head_toward_sound',
  '/ik_module_node',
  '/joystick_handle_node',
  '/keyboards_node',
  '/mqtt_node',
  '/ros_aiui_node',
  '/ros_broadcast_node',
  '/ros_color_node',
  '/ros_face_node',
  '/ros_gesture_node',
  '/ros_label_node',
  '/ros_msg_node',
  '/ros_socket_node',
  '/rosout',
  '/slam_mapping_node',
  '/vision_node',
  '/web_video_server',
  '/chin_camera'
];

const SERVO_IDS = Array.from({ length: 22 }, (_, i) => i + 1);

const STATE_LEVEL = {
  init: 'warn',
  preReady: 'ok',
  ready: 'warn',
  running: 'warn',
  pause: 'ok',
  stoping: 'warn',
  error: 'fail',
  directOperate: 'warn',
  walking: 'warn',
  external_control: 'warn'
};

function findMissingExpectedNodes(nodes = [], { bodyhubState = 'UNKNOWN', bodyhubServices = 0 } = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const hasBodyhubNode = list.some((n) => /^\/BodyHubNode(?:New)?$/i.test(n)) ||
    Boolean(bodyhubState && bodyhubState !== 'UNKNOWN' && (bodyhubServices || 0) > 0);
  return EXPECTED_NODES.filter((n) => {
    if (n === '/BodyHubNodeNew') return !hasBodyhubNode;
    return !list.includes(n);
  });
}

function add(checks, checkId, status, detail, evidence) {
  const item = { id: checkId, status, detail };
  if (evidence !== undefined) item.evidence = evidence;
  checks.push(item);
}

function rateCheck(checks, checkId, rate, okMin, label) {
  if (rate === null || rate === undefined) {
    add(checks, checkId, 'unknown', `${label}：无数据`);
  } else if (rate >= okMin) {
    add(checks, checkId, 'ok', `${label}：${rate.toFixed(1)} Hz`);
  } else {
    add(checks, checkId, 'warn', `${label}：仅 ${rate.toFixed(1)} Hz`);
  }
}

function evaluate(probe) {
  const checks = [];
  const nodes = probe.nodes || [];
  const rates = probe.rates || {};

  // SSH 不通时，其它字段都是默认空值；继续判定会把“没读到”误报成硬件故障。
  if (probe.sshOk === false) {
    const stderr = (probe.stderrTail || []).filter(Boolean).join('\n').slice(0, 1200);
    const hint = sshFailureHint(stderr);
    add(checks, 'ssh', 'fail',
      `SSH 连接失败${hint ? `：${hint}` : ''}`,
      { exit_code: probe.sshExitCode, ...(stderr ? { stderr } : {}) });
    add(checks, 'remote_evidence', 'unknown',
      '没有取得远程数据，本次其余检查已跳过；请先修复 SSH 连通性再重新自检。');
    const summary = { ok: 0, warn: 0, fail: 1, unknown: 1 };
    return { checks, summary };
  }

  add(checks, 'ssh',
    probe.sshOk ? 'ok' : 'fail',
    probe.sshOk ? 'SSH 连接正常' : 'SSH 连接失败',
    { exit_code: probe.sshExitCode });

  // 官方基线对照：机型/版本/代码新鲜度/开机自启/零点备份/相机与麦克风硬件
  for (const item of officialBaselineChecks(probe)) checks.push(item);

  const disk = probe.diskUsedPct;
  if (disk === null) add(checks, 'disk', 'unknown', '无法读取根分区使用率');
  else if (disk >= 95) add(checks, 'disk', 'fail', `根分区使用率 ${disk}%`);
  else if (disk >= 85) add(checks, 'disk', 'warn', `根分区使用率 ${disk}%`);
  else add(checks, 'disk', 'ok', `根分区使用率 ${disk}%`);

  if (probe.rosMaster === 'OK') {
    add(checks, 'ros_master', 'ok', `ROS Master 可访问，节点 ${nodes.length} 个`);
  } else {
    add(checks, 'ros_master', 'fail', 'ROS Master 不可访问');
  }

  const missingNodes = findMissingExpectedNodes(nodes, {
    bodyhubState: probe.bodyhubState,
    bodyhubServices: probe.bodyhubServices
  });
  const justBooted =
    probe.uptimeSeconds !== null && probe.uptimeSeconds !== undefined && probe.uptimeSeconds < BOOT_GRACE_SECONDS;
  if (!probe.sshOk || probe.rosMaster !== 'OK') {
    add(checks, 'expected_nodes', 'unknown', 'ROS 图不可用，跳过节点差异检查');
  } else if (missingNodes.length && justBooted) {
    add(checks, 'expected_nodes', 'warn',
      `缺少期望节点：${missingNodes.join(', ')}；开机不足 ${BOOT_GRACE_SECONDS} s，官方说明上电约 40 s 后节点才启动，暂不判故障`,
      { missing: missingNodes, uptimeSeconds: probe.uptimeSeconds });
  } else if (missingNodes.length) {
    add(checks, 'expected_nodes', 'fail',
      '缺少期望节点：' + missingNodes.join(', '), { missing: missingNodes });
  } else {
    add(checks, 'expected_nodes', 'ok', '期望节点全部在线');
  }

  add(checks, 'bodyhub_state',
    STATE_LEVEL[probe.bodyhubState] || 'unknown',
    `BodyHub 状态机：${probe.bodyhubState}`,
    { state: probe.bodyhubState });

  if (probe.masterId === null || probe.masterId === undefined) {
    add(checks, 'bodyhub_owner', 'unknown', '无法读取控制者 ID');
  } else if (probe.masterId === 0) {
    add(checks, 'bodyhub_owner', 'ok', '当前无人占用 BodyHub');
  } else {
    add(checks, 'bodyhub_owner', 'warn',
      `BodyHub 被节点 ${probe.masterId} 占用，禁止抢占`, { master_id: probe.masterId });
  }

  if (probe.poseQueue == null || probe.jointQueue == null) {
    add(checks, 'bodyhub_queues', 'unknown', '无法读取指令队列');
  } else if (probe.poseQueue === 0 && probe.jointQueue === 0) {
    add(checks, 'bodyhub_queues', 'ok', '姿势/关节队列均为 0');
  } else {
    add(checks, 'bodyhub_queues', 'warn',
      `指令队列未清空：pose=${probe.poseQueue}, joint=${probe.jointQueue}`,
      { pose: probe.poseQueue, joint: probe.jointQueue });
  }

  if (probe.jointCount === 22) {
    add(checks, 'joint_cache', 'ok', 'GetJointAngle 返回 22 个缓存角');
  } else if (probe.jointCount > 0) {
    add(checks, 'joint_cache', 'warn',
      `GetJointAngle 只返回 ${probe.jointCount} 个值`, { count: probe.jointCount });
  } else {
    add(checks, 'joint_cache', 'fail', 'GetJointAngle 无数据');
  }

  if (!probe.servoScanRaw) {
    add(checks, 'servo_scan', 'unknown', '未执行舵机总线扫描');
  } else if (String(probe.servoScanRaw).startsWith('SKIPPED')) {
    add(checks, 'servo_scan', 'unknown', probe.servoScanRaw);
  } else if (probe.servoScanIds.length) {
    const missingIds = SERVO_IDS.filter((n) => !probe.servoScanIds.includes(n));
    if (missingIds.length) {
      add(checks, 'servo_scan', 'fail',
        '总线缺少舵机 ID：' + missingIds.join(', '),
        { found: probe.servoScanIds, missing: missingIds });
    } else {
      add(checks, 'servo_scan', 'ok', '总线扫描到 1–22 全部舵机');
    }
  } else {
    add(checks, 'servo_scan', 'fail', '舵机总线扫描无返回');
  }

  if (!probe.temperatures.length) {
    add(checks, 'servo_temperature', 'unknown', '未读取到舵机温度');
  } else {
    const present = probe.temperatures.filter((t) => t > 0);
    const peak = present.length ? Math.max(...present) : 0;
    const zeroCount = probe.temperatures.filter((t) => t === 0).length;
    if (peak >= 70) {
      add(checks, 'servo_temperature', 'fail',
        `舵机最高温度 ${peak}°C，超过 70°C`,
        { peak, zero_ids: probe.tempZeroIds });
    } else if (zeroCount) {
      add(checks, 'servo_temperature', 'warn',
        `最高 ${peak}°C；${zeroCount} 个 ID 无温度读数（0 不等于 0°C）`,
        { peak, zero_ids: probe.tempZeroIds });
    } else {
      add(checks, 'servo_temperature', 'ok', `最高 ${peak}°C`);
    }
  }

  if (probe.realsenseNode !== 'OK') {
    add(checks, 'camera_color', 'fail', 'RealSense 节点不可访问');
  } else {
    rateCheck(checks, 'camera_color', rates.cameraColor, 5, 'RealSense 彩色图');
  }

  if (probe.rosMaster !== 'OK') {
    add(checks, 'camera_chin', 'unknown', 'ROS Master 不可访问，无法判定下巴相机状态');
  } else if (rates.chinCamera == null) {
    if (justBooted) {
      add(checks, 'camera_chin', 'warn',
        `下巴相机暂未出图；开机不足 ${BOOT_GRACE_SECONDS} s，节点仍在启动中，暂不判故障`,
        { uptimeSeconds: probe.uptimeSeconds, usbCam: probe.usbCam });
    } else if (probe.usbCam !== 'OK') {
      add(checks, 'camera_chin', 'fail', '下巴相机设备 /dev/usb_cam 不存在且无图像数据');
    } else if (probe.chinCameraNode !== 'OK') {
      add(checks, 'camera_chin', 'fail',
        '下巴相机无数据且节点不可访问；/dev/usb_cam 存在时是安全重启候选');
    } else {
      add(checks, 'camera_chin', 'warn', '下巴相机节点在线但无数据');
    }
  } else {
    rateCheck(checks, 'camera_chin', rates.chinCamera, 5, '下巴相机');
  }

  rateCheck(checks, 'battery_topic', rates.battery, 0.5, '电池话题');

  add(checks, 'usb_servo_device',
    probe.usbServo === 'OK' ? 'ok' : 'fail',
    probe.usbServo === 'OK' ? '/dev/usb_servo 存在' : '/dev/usb_servo 不存在');

  add(checks, 'usb_cam_device',
    probe.usbCam === 'OK' ? 'ok' : 'warn',
    probe.usbCam === 'OK' ? '/dev/usb_cam 存在' : '/dev/usb_cam 不存在');

  const voltage = probe.battery.voltage;
  if (voltage === null) {
    add(checks, 'battery_voltage', 'unknown', '无法读取电池电压');
  } else if (voltage < 10.8) {
    add(checks, 'battery_voltage', 'fail', `电池电压 ${voltage.toFixed(1)} V，偏低`);
  } else if (voltage < 11.5) {
    add(checks, 'battery_voltage', 'warn', `电池电压 ${voltage.toFixed(1)} V`);
  } else {
    add(checks, 'battery_voltage', 'ok', `电池电压 ${voltage.toFixed(1)} V`);
  }

  if (probe.logs.dxlBulkReadErrors > 0) {
    add(checks, 'servo_bus_errors', 'warn',
      `rosout 中 dxlBulkRead 错误 ${probe.logs.dxlBulkReadErrors} 次（需看是否持续增长）`,
      { count: probe.logs.dxlBulkReadErrors });
  } else {
    add(checks, 'servo_bus_errors', 'ok', '未发现 dxlBulkRead 错误');
  }

  if (probe.logs.deadProcesses > 0) {
    add(checks, 'dead_processes', 'warn',
      `roslaunch 记录了 ${probe.logs.deadProcesses} 个进程退出`,
      { names: probe.logs.deadProcessNames });
  } else {
    add(checks, 'dead_processes', 'ok', 'roslaunch 未记录进程退出');
  }

  if (probe.ntpSynced === 'yes') add(checks, 'time_sync', 'ok', 'NTP 已同步');
  else if (probe.ntpSynced === 'no') add(checks, 'time_sync', 'warn', 'NTP 未同步');
  else add(checks, 'time_sync', 'unknown', '无法确认 NTP 状态');

  if (probe.rosMaster !== 'OK') {
    add(checks, 'chin_camera_node', 'unknown', 'ROS Master 不可访问，无法探测 /chin_camera 节点');
  } else if (probe.chinCameraNode === 'OK') {
    add(checks, 'chin_camera_node', 'ok', '/chin_camera 节点可访问');
  } else if (justBooted) {
    add(checks, 'chin_camera_node', 'warn', `/chin_camera 节点暂不可访问（开机不足 ${BOOT_GRACE_SECONDS} s，等待启动完成）`);
  } else if (rates.chinCamera != null && rates.chinCamera >= 5) {
    add(checks, 'chin_camera_node', 'warn', '/chin_camera/image 有正常数据流，但 /chin_camera 节点 ping 未响应，请复查发布者');
  } else {
    add(checks, 'chin_camera_node', 'warn', '/chin_camera 节点不可访问');
  }

  add(checks, 'realsense_node',
    probe.realsenseNode === 'OK' ? 'ok' : 'fail',
    probe.realsenseNode === 'OK'
      ? '/camera/realsense2_camera 可访问'
      : '/camera/realsense2_camera 不可访问');

  if (rates.imuTorso == null) {
    add(checks, 'imu_torso', 'unknown', 'IMU /imu/Torso：无数据（可能事件式或未接入）');
  } else {
    add(checks, 'imu_torso', 'ok', `IMU /imu/Torso：${rates.imuTorso.toFixed(1)} Hz`);
  }

  if (rates.sensorTemperature == null) {
    add(checks, 'sensor_hub_temperature', 'unknown', 'SensorHub 温度：无数据');
  } else {
    add(checks, 'sensor_hub_temperature', 'ok',
      `SensorHub 温度：${rates.sensorTemperature.toFixed(1)} Hz`);
  }

  const summary = { ok: 0, warn: 0, fail: 0, unknown: 0 };
  for (const c of checks) summary[c.status] += 1;
  return { checks, summary };
}

async function run(ctx, { probe } = {}) {
  if (!probe) throw new Error('selfcheck 需要 probe（先跑 env-probe）');
  const result = evaluate(probe);
  ctx.log(
    `[selfcheck] ok=${result.summary.ok} warn=${result.summary.warn} ` +
    `fail=${result.summary.fail} unknown=${result.summary.unknown}`
  );
  return {
    state: { checks: result.checks, summary: result.summary },
    checks: result.checks,
    summary: result.summary
  };
}

module.exports = {
  id, title, description, inputs, run, evaluate,
  EXPECTED_NODES, STATE_LEVEL, findMissingExpectedNodes
};
