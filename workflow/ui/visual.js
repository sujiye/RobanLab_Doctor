'use strict';

const safety = require('../../skills/safety.js');
const fs = require('fs');
const path = require('path');
const generalWorkflow = require('../general-diagnosis-workflow.js');
const { makeEventCtx, dataDir, emit, fatal, VERSION, STARTED_AT } = require('./events.js');
const { executeSteps } = require('./runner.js');
const { finalResult } = require('./results.js');

async function runVisual(flags) {
  const ctx = makeEventCtx();
  ctx.diagnosisDir = dataDir('diagnosis');
  const rules = safety.loadRules({ fs });
  emit({
    type: 'rules',
    path: path.basename(rules.path),
    sha256: rules.sha256,
    loadedAt: rules.loadedAt
  });

  const description = typeof flags.description === 'string' ? flags.description : '';
  const images = Array.isArray(flags.image) ? flags.image : flags.image ? [flags.image] : [];
  const captures = Array.isArray(flags.capture) ? flags.capture : flags.capture ? [flags.capture] : [];
  if (!description && !images.length && !captures.length) {
    fatal('视觉诊断至少需要描述或一张图片。', 2);
    return;
  }

  let visionObservations = null;
  if (flags.observations) {
    const file = path.isAbsolute(flags.observations)
      ? flags.observations
      : path.resolve(process.cwd(), flags.observations);
    visionObservations = JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  emit({
    type: 'hello',
    command: 'visual',
    task: 'roban-general-diagnosis',
    taskTitle: '泛用视觉诊断',
    demo: false,
    requiresHost: false,
    version: VERSION
  });

  const task = generalWorkflow.TASKS['roban-general-diagnosis'];
  const state = {
    description,
    part: flags.part || null,
    since: flags.since || null,
    recentChanges: flags.recent || null,
    errorText: flags.error || null,
    images,
    captures,
    visionObservations,
    diagnosisDir: ctx.diagnosisDir,
    confirmRepair: flags.confirm === true,
    skipProbe: !ctx.remote.host
  };
  if (ctx.remote.host) {
    ctx.log('[visual] 检测到机器人地址，将追加只读 probe/selfcheck');
  } else {
    ctx.log('[visual] 没有机器人地址，只基于描述/图片/视觉观察诊断');
  }
  await executeSteps({
    ctx,
    task,
    steps: generalWorkflow.STEPS,
    state,
    until: 'report'
  });
  emit({ type: 'result', data: finalResult(state, { command: 'visual', mode: 'visual' }) });
  emit({ type: 'done', ok: true, exitCode: 0, durationMs: Date.now() - STARTED_AT });
}

module.exports = { runVisual };
