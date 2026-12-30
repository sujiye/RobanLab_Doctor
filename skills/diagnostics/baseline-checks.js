'use strict';

/* 官方基线（出处见 knowledge/INDEX.md 与 knowledge/official-baseline.json）
 *  - 《Roban机器人版本查询手册》p.1-2：Ubuntu 16.04 → Roban 1.0，20.04 → Roban 2.0；
 *    仓库时间早于 2023-11-29 需更新代码。
 *  - 《使用入门》p.12 / 《教员手册》p.4：上电约 40 s 后全舵机加锁并恢复初始站立姿态。
 *  - 《开机无法自动进入系统》p.1：lightdm 缺 autologin-user-timeout 导致开机需手动登录。
 *  - 《查零点步骤》p.1 / 《教员手册》p.37：零点参数在 ~/.lejuconfig/offset.yaml，
 *    镜像刷新前必须备份。
 *  - 《教员手册》p.59-60：开机默认调用 scripts/start.sh；缺 bodyhub/realsense 节点或
 *    "Unable to communicate with master!" 时需人工执行 start.sh（禁止自动重启）。 */
const CODE_CUTOVER_DATE = '2023-11-29';
const BOOT_GRACE_SECONDS = 120;

function officialBaselineChecks(probe) {
  const items = [];

  const model = probe.robotModel || 'UNKNOWN';
  items.push({
    id: 'robot_model',
    status: model === 'UNKNOWN' ? 'unknown' : 'ok',
    detail:
      model === 'UNKNOWN'
        ? '无法识别机型（lsb_release 无输出）'
        : `机型 ${model}（${probe.osRelease || '未知系统'}，ROS ${probe.rosDistro}）`,
    evidence: { osRelease: probe.osRelease, rosDistro: probe.rosDistro }
  });

  if (probe.rosDistro === 'UNKNOWN' || !probe.rosDistro) {
    items.push({
      id: 'ros_env',
      status: probe.rosMaster === 'OK' ? 'warn' : 'unknown',
      detail: 'ROS 环境未识别（探测脚本按 kinetic/noetic/melodic 回退，仍未找到 ROS_DISTRO）'
    });
  } else {
    items.push({
      id: 'ros_env',
      status: 'ok',
      detail: `ROS 发行版：${probe.rosDistro}`
    });
  }

  const repoDate = probe.repo && probe.repo.commitDate;
  if (probe.repo && probe.repo.dir === 'MISSING') {
    items.push({
      id: 'code_freshness',
      status: 'warn',
      detail: '没有 ~/robot_ros_application 代码仓库；官方要求程序更新（《教员手册》p.9-10）'
    });
  } else if (!repoDate) {
    items.push({
      id: 'code_freshness',
      status: 'unknown',
      detail: '无法读取代码仓库时间（git 不可用或仓库无提交）'
    });
  } else if (repoDate < CODE_CUTOVER_DATE) {
    items.push({
      id: 'code_freshness',
      status: 'warn',
      detail:
        `代码仓库时间 ${repoDate} 早于官方阈值 ${CODE_CUTOVER_DATE}，建议人工执行更新脚本（《版本查询手册》p.1）`,
      evidence: { commitDate: repoDate, commit: probe.repo.commit }
    });
  } else {
    items.push({
      id: 'code_freshness',
      status: 'ok',
      detail: `代码仓库时间 ${repoDate}，符合官方要求`,
      evidence: { commitDate: repoDate, commit: probe.repo.commit }
    });
  }

  const boot = probe.boot || {};
  if (boot.lightdm === 'MISSING') {
    items.push({
      id: 'boot_autologin',
      status: 'unknown',
      detail: '没有 /etc/lightdm/lightdm.conf，无法判断自动登录配置'
    });
  } else if (!boot.autologinUser) {
    items.push({
      id: 'boot_autologin',
      status: 'warn',
      detail:
        'lightdm 未配置 autologin-user：官方已知现象是开机后需接鼠标/键盘手动登录（《开机无法自动进入系统》p.1）',
      evidence: { autologinUser: boot.autologinUser, autologinTimeout: boot.autologinTimeout }
    });
  } else if (!boot.autologinTimeout) {
    items.push({
      id: 'boot_autologin',
      status: 'warn',
      detail:
        `autologin-user=${boot.autologinUser} 但缺少 autologin-user-timeout=0，仍可能需手动登录（《开机无法自动进入系统》p.1）`,
      evidence: { autologinUser: boot.autologinUser, autologinTimeout: boot.autologinTimeout }
    });
  } else {
    items.push({
      id: 'boot_autologin',
      status: 'ok',
      detail: `自动登录配置正常（autologin-user=${boot.autologinUser}, timeout=${boot.autologinTimeout}）`
    });
  }

  if (boot.startScript !== 'OK') {
    items.push({
      id: 'boot_autostart',
      status: 'warn',
      detail: '缺少 ~/robot_ros_application/scripts/start.sh：官方说明节点由该脚本开机启动（《教员手册》p.59）'
    });
  } else if ((boot.roscoreProcs || 0) === 0 && probe.rosMaster !== 'OK') {
    items.push({
      id: 'boot_autostart',
      status: 'fail',
      detail:
        'start.sh 存在但没有 roscore/roslaunch 进程，ROS Master 不可访问；官方处理方式是人工执行 start.sh（禁止自动重启）',
      evidence: { roscoreProcs: boot.roscoreProcs, startScript: boot.startScript }
    });
  } else {
    items.push({
      id: 'boot_autostart',
      status: 'ok',
      detail: `开机自启脚本存在，roscore/roslaunch 进程 ${boot.roscoreProcs || 0} 个`
    });
  }

  if (probe.uptimeSeconds === null || probe.uptimeSeconds === undefined) {
    items.push({ id: 'boot_window', status: 'unknown', detail: '无法读取开机运行时长' });
  } else if (probe.uptimeSeconds < BOOT_GRACE_SECONDS) {
    items.push({
      id: 'boot_window',
      status: 'warn',
      detail:
        `开机仅 ${probe.uptimeSeconds} s；官方说明上电约 40 s 后舵机加锁并恢复站立姿态，节点仍在启动中，` +
        '此刻的节点/话题缺失不能直接判故障',
      evidence: { uptimeSeconds: probe.uptimeSeconds }
    });
  } else {
    items.push({ id: 'boot_window', status: 'ok', detail: `开机运行 ${probe.uptimeSeconds} s，基线判定有效` });
  }

  const zp = probe.zeroPoint || {};
  if (zp.officialOffset === 'OK' && (zp.officialOffsetLines || 0) > 0) {
    items.push({
      id: 'zero_point_backup',
      status: 'ok',
      detail: `零点参数文件存在（~/.lejuconfig/offset.yaml，${zp.officialOffsetLines} 行）`,
      evidence: { stairOffset: zp.stairOffset }
    });
  } else if (zp.officialOffset === 'OK') {
    items.push({
      id: 'zero_point_backup',
      status: 'warn',
      detail: '~/.lejuconfig/offset.yaml 存在但为空：官方要求镜像刷新前先备份零点（《查零点步骤》p.1）'
    });
  } else {
    items.push({
      id: 'zero_point_backup',
      status: 'warn',
      detail:
        '找不到 ~/.lejuconfig/offset.yaml：零点备份缺失，镜像刷新后无法恢复零点（《查零点步骤》p.1）',
      evidence: { stairOffset: zp.stairOffset }
    });
  }

  items.push({
    id: 'realsense_usb',
    status: probe.usb && probe.usb.realsense === 'OK' ? 'ok' : 'warn',
    detail:
      probe.usb && probe.usb.realsense === 'OK'
        ? 'lsusb 看到 RealSense（官方规格：Intel RealSense D435）'
        : 'lsusb 未看到 RealSense：检查 USB3 线缆与供电（《使用入门》p.6）'
  });

  if (probe.chinLaunch === 'OK') {
    items.push({ id: 'chin_launch_path', status: 'ok', detail: '下巴相机专用 launch 文件存在（白名单重启可用）' });
  } else if (probe.rates && probe.rates.chinCamera != null && probe.rates.chinCamera >= 5) {
    items.push({
      id: 'chin_launch_path',
      status: 'warn',
      detail: '下巴相机当前出图正常，但未找到专用 chin_cam.launch（仅影响自动重启能力，不影响当前采集）'
    });
  } else {
    items.push({
      id: 'chin_launch_path',
      status: 'warn',
      detail: '未在 ~/robot_ros_application 或 ~/robot_ros_application_newest 找到下巴相机专用 launch 文件，自动重启不可用，需人工核对工作空间路径'
    });
  }

  const topics = probe.topics || {};
  const footTopics = topics.footPressure || [];
  items.push({
    id: 'official_check_coverage',
    status: footTopics.length ? 'ok' : 'unknown',
    detail: footTopics.length
      ? `官方 check 的脚底压感项有可读 topic：${footTopics.join(', ')}，可纳入自动检测`
      : '官方 check 程序的脚底压感项没有可读 topic：需人工在 VNC 终端跑 check 逐项确认（《自检手册》p.1；《教员手册》p.24）',
    evidence: {
      footTopics,
      sensorHubTopicCount: (topics.sensorHub || []).length,
      bodyhubServices: probe.bodyhubServices || 0
    }
  });

  const rates = probe.rates || {};
  const micRate = rates.micWakeup;
  if (micRate === null || micRate === undefined) {
    items.push({
      id: 'mic_array',
      status: 'unknown',
      detail: '麦克风阵列 /micarrays/wakeup 短窗口无数据（官方说明为唤醒事件式发布，6 麦克风阵列）'
    });
  } else {
    items.push({ id: 'mic_array', status: 'ok', detail: `麦克风阵列 /micarrays/wakeup：${micRate.toFixed(1)} Hz` });
  }

  const masterUnreachable = (probe.logs && probe.logs.masterUnreachableLogs) || 0;
  if (masterUnreachable > 0) {
    items.push({
      id: 'master_unreachable_logs',
      status: 'warn',
      detail:
        `日志中出现 "Unable to communicate with master" ${masterUnreachable} 次；` +
        '官方处理：人工执行 ~/robot_ros_application/scripts/start.sh（《教员手册》p.60）',
      evidence: { count: masterUnreachable }
    });
  } else {
    items.push({ id: 'master_unreachable_logs', status: 'ok', detail: '日志中未见 master 不可达报错' });
  }

  return items;
}

module.exports = { officialBaselineChecks, BOOT_GRACE_SECONDS };
