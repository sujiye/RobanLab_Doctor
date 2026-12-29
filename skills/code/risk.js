'use strict';

const MOTION_API_PATTERNS = [
  { id: 'state_jump', re: /StateJump\b/i, severity: 'high', forbiddenInNewPatch: false, label: 'BodyHub 状态切换 StateJump' },
  { id: 'servo_lock', re: /SetServoLockState|Torque_Enable\s*=\s*0/i, severity: 'critical', forbiddenInNewPatch: true, label: '舵机力矩/卸力控制' },
  { id: 'servo_target', re: /SetServoTarPosition|SyncWrite|InstWrite/i, severity: 'high', forbiddenInNewPatch: false, label: '舵机目标位置/寄存器直写' },
  { id: 'motion_topic', re: /\/MediumSize\/BodyHub\/(jointControl|MotoPosition|HeadPosition)|\/gaitCommand|\/VirtualPanel|\/cmd_vel/i, severity: 'high', forbiddenInNewPatch: false, label: '运动控制话题发布' },
  { id: 'action_client', re: /\b(?:client_action|action_client)\.action\s*\(/, severity: 'high', forbiddenInNewPatch: false, label: '课程动作帧序列 client_action.action' },
  { id: 'motion_helper', re: /\b(set_joint_position|set_arm_mode|walking_send|bodyhub_walk|ActionPlayer|JointControlPoint)\b/, severity: 'medium', forbiddenInNewPatch: false, label: '课程运动辅助接口' }
];

const PATCH_FORBIDDEN_CONTENT_PATTERNS = [
  { id: 'system_reboot', re: /\b(reboot|shutdown|poweroff)\b/i, reason: '补丁不得引入重启/关机命令' },
  { id: 'kill_ros', re: /killall\s+(roslaunch|roscore|rosmaster)|rosnode\s+kill/i, reason: '补丁不得引入终止 ROS 核心节点命令' },
  { id: 'write_offset', re: /offset\.yaml|dxlInitPose\.yaml/i, reason: '补丁不得触碰零位配置文件 offset.yaml / dxlInitPose.yaml' },
  { id: 'torque_disable', re: /SetServoLockState\w*\s*\([^)]*\b0\b|Torque_Enable\s*[:=]\s*0/i, reason: '补丁不得引入关节卸力/断电调用' }
];

/* --------------------- Motion & Safety Code Scanner -------------------- */

function scanMotionRisk(source) {
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  const hits = [];
  const forbiddenHits = [];

  lines.forEach((lineText, idx) => {
    const codePart = lineText.replace(/#.*$/, '');
    if (!codePart.trim()) return;
    for (const rule of MOTION_API_PATTERNS) {
      if (rule.re.test(codePart)) {
        hits.push({
          line: idx + 1,
          id: rule.id,
          severity: rule.severity,
          label: rule.label,
          snippet: codePart.trim().slice(0, 140)
        });
      }
    }
    for (const rule of PATCH_FORBIDDEN_CONTENT_PATTERNS) {
      if (rule.re.test(codePart)) {
        forbiddenHits.push({
          line: idx + 1,
          id: rule.id,
          reason: rule.reason,
          snippet: codePart.trim().slice(0, 140)
        });
      }
    }
  });

  return {
    involvesMotion: hits.length > 0,
    hits,
    forbiddenHits
  };
}

module.exports = { scanMotionRisk };
