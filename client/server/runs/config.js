'use strict';

const path = require('path');
const fs = require('fs');
const { PLAN_TTL_MS, DATA_ROOT } = require('../config.js');
const { within, dataPath } = require('../paths.js');
const { planForRobot } = require('../robots.js');

function assertPlanFresh(session, robot) {
  const plan = planForRobot(session, robot);
  if (!plan || !plan.planSummary) {
    throw Object.assign(new Error('执行前必须先完成一次只读修复计划（dry-run）'), {
      statusCode: 428,
      code: 'PLAN_REQUIRED'
    });
  }
  if (Date.now() - plan.at > PLAN_TTL_MS) {
    throw Object.assign(new Error('上次修复计划已超过 20 分钟，请重新运行计划'), {
      statusCode: 428,
      code: 'PLAN_EXPIRED'
    });
  }
  if (!robot || plan.host !== robot.host) {
    throw Object.assign(new Error('修复计划与当前机器人地址不一致，请重新计划'), {
      statusCode: 409,
      code: 'PLAN_HOST_MISMATCH'
    });
  }
  if (!plan.planSummary.ready) {
    throw Object.assign(new Error('当前计划没有可自动执行的修复单元'), {
      statusCode: 409,
      code: 'NO_READY_PLAN'
    });
  }
  if (plan.safety && plan.safety.violations && plan.safety.violations.length) {
    throw Object.assign(new Error('安全审查存在违规，不能执行修复'), {
      statusCode: 409,
      code: 'SAFETY_BLOCKED'
    });
  }
}

function parseWorkflowMode(body) {
  const allowed = ['probe', 'selfcheck', 'diagnose', 'all', 'plan', 'repair', 'verify', 'auto'];
  const mode = String(body.mode || 'selfcheck');
  if (!allowed.includes(mode)) throw Object.assign(new Error('不支持的模式'), { statusCode: 400 });
  return mode;
}

function normalizePathInput(value, roots) {
  let text = String(value || '').trim().replace(/\\/g, '/');
  if (!text) return null;
  if (path.isAbsolute(text)) {
    const resolved = path.resolve(text);
    if (!roots.some((root) => within(root, resolved))) {
      throw Object.assign(new Error('文件路径不在允许的目录内'), { statusCode: 400 });
    }
    return resolved;
  }
  const resolved = path.resolve(DATA_ROOT, text);
  if (!roots.some((root) => within(root, resolved))) {
    throw Object.assign(new Error('文件路径不在允许的目录内'), { statusCode: 400 });
  }
  return resolved;
}

function buildRunConfig(session, body, robot) {
  const action = String(body.action || 'workflow');
  if (robot === undefined) robot = session.robot;
  const settings = body.settings || {};
  const approval = body.approval || {};

  if (action === 'demo') {
    const scenario = body.scenario === 'healthy' ? 'healthy' : 'camera';
    return {
      action,
      command: 'demo',
      label: scenario === 'healthy' ? '演示 · 健康基线' : '演示 · 下巴相机故障',
      demo: true,
      args: ['demo', '--scenario', scenario],
      settings,
      approval: {}
    };
  }

  if (action === 'workflow') {
    if (!robot) throw Object.assign(new Error('请先连接机器人'), { statusCode: 400, code: 'NO_ROBOT' });
    const mode = parseWorkflowMode(body);
    const wantsConfirm = mode === 'auto' && approval.confirmRepair === true;
    const args = [mode];
    if (wantsConfirm) {
      if (approval.checked !== true) {
        throw Object.assign(new Error('执行修复需要用户明确勾选确认'), { statusCode: 428, code: 'CONFIRM_REQUIRED' });
      }
      assertPlanFresh(session, robot);
      const motion = (planForRobot(session, robot)?.safety?.motionActions) || [];
      if (motion.length > 0) {
        if (approval.motionAck !== true) {
          throw Object.assign(new Error('该计划包含运动动作，需要逐次运动批准'), {
            statusCode: 428,
            code: 'MOTION_APPROVAL_REQUIRED'
          });
        }
        if (!String(approval.stopPlan || '').trim()) {
          throw Object.assign(new Error('运动执行前必须填写立即停止方式'), {
            statusCode: 428,
            code: 'STOP_PLAN_REQUIRED'
          });
        }
      }
      args.push('--confirm');
      if (approval.motionApproved === true) args.push('--motion-approved');
    }
    const labels = {
      probe: '只读探测',
      selfcheck: '只读自检',
      diagnose: '只读诊断',
      all: '完整自检报告',
      plan: '修复计划',
      repair: '修复阶段（dry-run）',
      verify: '修复与复检',
      auto: wantsConfirm ? '执行修复（已确认）' : '自动修复（dry-run）'
    };
    return {
      action,
      command: mode,
      label: labels[mode] || mode,
      demo: false,
      args,
      settings,
      approval
    };
  }

  if (action === 'calibration' || action === 'calibration-verify') {
    if (!robot) throw Object.assign(new Error('请先连接机器人'), { statusCode: 400, code: 'NO_ROBOT' });
    const jointId = Number(body.params && body.params.jointId);
    if (!Number.isInteger(jointId) || jointId < 1 || jointId > 22) {
      throw Object.assign(new Error('关节 ID 必须是 1–22'), { statusCode: 400 });
    }
    const layer = body.params.layer === 'pack' ? 'pack' : 'pose';
    // ui-adapter.js 的标定子命令名为 calibrate / calibrate-verify，此处显式映射。
    const cliCommand = action === 'calibration' ? 'calibrate' : 'calibrate-verify';
    const args = [cliCommand, '--joint', String(jointId), '--layer', layer];
    if (action === 'calibration-verify') {
      const expectedOffset = Number(body.params.expectedOffset);
      if (!Number.isFinite(expectedOffset)) {
        throw Object.assign(new Error('复检需要候选 offset'), { statusCode: 400 });
      }
      args.push('--expected-offset', String(expectedOffset));
      return {
        action,
        command: action,
        label: `复检 ID${jointId} offset`,
        demo: false,
        args,
        settings,
        approval
      };
    }
    const expected = Number(body.params.expectedAngle);
    if (!Number.isFinite(expected)) {
      throw Object.assign(new Error('请填写期望角度'), { statusCode: 400 });
    }
    args.push('--expected-angle', String(expected));
    const capture = body.params.capture ? String(body.params.capture) : '';
    if (capture) {
      const capturePath = normalizePathInput(capture, [dataPath('calibration', 'captures')]);
      if (!capturePath || !fs.existsSync(capturePath)) {
        throw Object.assign(new Error('capture JSON 不存在'), { statusCode: 400 });
      }
      args.push('--capture', capturePath);
    } else {
      const actual = Number(body.params.actualAngle);
      if (!Number.isFinite(actual)) {
        throw Object.assign(new Error('请填写实际角度或选择 capture JSON'), { statusCode: 400 });
      }
      args.push('--actual-angle', String(actual));
    }
    const sign = Number(body.params.sign) === -1 ? -1 : 1;
    args.push('--sign', String(sign));
    if (body.params.note) args.push('--note', String(body.params.note).slice(0, 500));
    return {
      action,
      command: action,
      label: `零位标定 · ID${jointId}`,
      demo: false,
      args,
      settings,
      approval
    };
  }

  if (action === 'joint-identify') {
    if (!robot) throw Object.assign(new Error('请先连接机器人'), { statusCode: 400, code: 'NO_ROBOT' });
    const phase = String(body.params && body.params.phase);
    if (!['baseline', 'diff', 'zero'].includes(phase)) {
      throw Object.assign(new Error('阶段不合法'), { statusCode: 400 });
    }
    if (approval.controlApproved !== true) {
      throw Object.assign(new Error('控制读必须由用户逐次批准'), {
        statusCode: 428,
        code: 'CONTROL_APPROVAL_REQUIRED'
      });
    }
    const args = ['joint-identify', '--phase', phase, '--control-approved'];
    const jointId = Number(body.params.jointId);
    if (phase === 'zero' && Number.isInteger(jointId) && jointId >= 1 && jointId <= 22) {
      args.push('--joint', String(jointId));
    }
    if (body.params.expectedZero != null && Number.isFinite(Number(body.params.expectedZero))) {
      args.push('--expected-zero', String(Number(body.params.expectedZero)));
    }
    return {
      action,
      command: 'joint-identify',
      label: `关节 ID 识别 · ${phase}`,
      demo: false,
      args,
      settings,
      approval
    };
  }

  if (action === 'visual') {
    const params = body.params || {};
    const description = String(params.description || '').trim().slice(0, 3000);
    const images = Array.isArray(params.images) ? params.images : [];
    const captures = Array.isArray(params.captures) ? params.captures : [];
    if (!description && !images.length && !captures.length) {
      throw Object.assign(new Error('至少填写描述或添加一张图片'), { statusCode: 400 });
    }
    const args = ['visual'];
    if (description) args.push('--description', description);
    if (params.part) args.push('--part', String(params.part).slice(0, 60));
    if (params.since) args.push('--since', String(params.since).slice(0, 120));
    if (params.recent) args.push('--recent', String(params.recent).slice(0, 500));
    if (params.error) args.push('--error', String(params.error).slice(0, 1000));
    for (const item of images.slice(0, 6)) {
      const imagePath = normalizePathInput(item, [dataPath('diagnosis', 'images')]);
      if (imagePath && fs.existsSync(imagePath)) args.push('--image', imagePath);
    }
    for (const item of captures.slice(0, 6)) {
      const capturePath = normalizePathInput(item, [dataPath('calibration', 'captures')]);
      if (capturePath && fs.existsSync(capturePath)) args.push('--capture', capturePath);
    }
    if (params.observations) {
      const obs = normalizePathInput(params.observations, [dataPath('diagnosis')]);
      if (obs && fs.existsSync(obs)) args.push('--observations', obs);
    }
    return {
      action,
      command: 'visual',
      label: '现场实测诊断',
      demo: false,
      args,
      settings,
      approval
    };
  }

  throw Object.assign(new Error('未知操作'), { statusCode: 400 });
}

module.exports = { buildRunConfig, normalizePathInput };
