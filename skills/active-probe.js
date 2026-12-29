'use strict';

const fsDefault = require('fs');
const path = require('path');
const sshRun = require('./ssh-run.js');
const { resolveTests, selectTests, KNOWN_TESTS } = require('./diagnostics/probe-selection.js');
const { recomputeSummary, redactIp, parseRaw, extractBlock, frameSummary } = require('./diagnostics/samples.js');
const { evaluate } = require('./diagnostics/probe-results.js');

/**
 * active-probe —— 按用户描述的问题，向机器人发出“特定的只读实测指令”并给出判定。
 *
 * 和 env-probe/selfcheck 的区别：env-probe 采一份固定基线，active-probe 根据描述里的
 * 症状/部位选择针对性的 ROS 查询命令（例如相机首帧元数据、IMU 采样、电池实时值、
 * 节点/日志、关节缓存角与温度、ScanServo 等），把实测结果并入 checks/summary。
 *
 * 安全边界（与 ATTENTION/ATTENTION.md 一致）：
 *   - 只发送只读指令：不运动、不改扭矩、不调用 StateJump、不重启节点、不写机器人文件；
 *   - 出现冒烟/焦味/过热/火花/跌落等红旗描述时，不执行任何远程命令，只提示停止并人工断电；
 *   - 不抓取/保存图片，只读取首帧的 width/height/encoding 等元数据后立即截断。
 */


const id = 'active-probe';
const title = '按症状靶向实测（只读指令）';
const description = '根据问题描述选择并执行针对性的只读 ROS/系统查询命令，返回实测步骤与检查项';
const inputs = {
  description: 'string，用户原话',
  part: 'string|null，部位',
  symptom: 'symptom-intake 输出（可选）',
  probe: 'env-probe 输出（可选）',
  checks: 'selfcheck 输出（可选），会与实测检查合并并重算 summary',
  tests: 'string[]，可选：由模型/调用方显式选择实测项（覆盖按描述关键词的默认选择）'
};


async function run(ctx, input = {}) {
  const description = String(input.description || '').trim();
  const part = input.part ? String(input.part) : '';
  const priorChecks = Array.isArray(input.checks) ? input.checks : [];
  const { tests, redFlags } = resolveTests({
    description,
    part,
    symptom: input.symptom || null,
    tests: input.tests
  });

  if (redFlags) {
    const step = {
      id: 'redflag', title: '高风险描述', command: '（未发出远程指令）', status: 'fail',
      detail: '描述包含冒烟/焦味/过热/火花/跌落等高风险信号：按 ATTENTION 规则，先停止机器人并人工断电检查，禁止继续诊断或运行。'
    };
    const check = { id: 'live_redflag_blocked', status: 'fail', detail: step.detail };
    const checks = [...priorChecks, check];
    const activeTests = {
      ranAt: new Date().toISOString(),
      tests: [],
      redFlags: true,
      skipped: true,
      reason: 'red_flags',
      steps: [step],
      readings: null
    };
    ctx.log('[active-probe] red flags in description -> no remote commands sent');
    return {
      state: { activeTests, checks, summary: recomputeSummary(checks) },
      activeTests
    };
  }

  const fs = ctx.fs || fsDefault;
  const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'active-tests.sh'), 'utf8');
  const script = `ACTIVE_TESTS="${tests.join(',')}"\n${template}`;
  ctx.log(`[active-probe] tests=${tests.join(',') || 'none'} (read-only)`);

  let res;
  try {
    res = await sshRun.run(ctx, { command: 'bash -s', input: script, timeoutMs: 180000 });
  } catch (err) {
    const msg = redactIp(err && err.message ? err.message : String(err)).slice(0, 800);
    const failStep = {
      id: 'ssh', title: 'SSH 实测连接', command: 'ssh <robot> bash -s（只读实测脚本）', status: 'fail',
      detail: `现场实测指令执行失败：${msg}`
    };
    const failCheck = { id: 'live_ssh', status: 'fail', detail: failStep.detail };
    const failChecks = [...priorChecks, failCheck];
    const failActive = { ranAt: new Date().toISOString(), tests, steps: [failStep], readings: null, error: msg };
    ctx.log(`[active-probe] failed: ${msg}`);
    return {
      state: { activeTests: failActive, checks: failChecks, summary: recomputeSummary(failChecks) },
      activeTests: failActive
    };
  }
  const stdout = String(res.stdout || '');
  const stderr = String(res.stderr || '');
  const raw = parseRaw(stdout, stderr);
  const blocks = {
    imu: extractBlock(stdout, 'LIVE_IMU'),
    sensorTemp: extractBlock(stdout, 'LIVE_SENSOR_TEMP')
  };

  let steps;
  let activeChecks;
  let readings;
  const incomplete = res.code !== 0 || raw.LIVE_DONE !== 'OK';
  if (!raw.LIVE_HOST && res.code !== 0) {
    const tail = redactIp(stderr.trim().slice(-800));
    steps = [{
      id: 'ssh', title: 'SSH 实测连接', command: 'ssh <robot> bash -s（只读实测脚本）', status: 'fail',
      detail: `现场实测脚本执行失败（exit=${res.code}）${tail ? `：${tail}` : ''}`
    }];
    activeChecks = [{ id: 'live_ssh', status: 'fail', detail: steps[0].detail, evidence: { exitCode: res.code } }];
    readings = null;
  } else {
    const evaluated = evaluate(raw, tests, { probe: input.probe || null, blocks });
    steps = evaluated.steps;
    activeChecks = evaluated.checks;
    readings = evaluated.readings;
    if (incomplete) {
      const tail = redactIp(stderr.trim().slice(-400));
      const reason = res.code !== 0
        ? `现场实测脚本中途异常退出（exit=${res.code}）${tail ? `：${tail}` : ''}`
        : '现场实测脚本缺少结束标记（LIVE_DONE=OK），采集结果可能不完整';
      steps.unshift({
        id: 'ssh_incomplete',
        title: 'SSH 实测完整性',
        command: 'ssh <robot> bash -s（只读实测脚本）',
        status: 'fail',
        detail: reason
      });
      activeChecks.unshift({
        id: 'live_ssh_incomplete',
        status: 'fail',
        detail: reason,
        evidence: { exitCode: res.code, doneMarker: raw.LIVE_DONE || null }
      });
    }
  }

  const checks = [...priorChecks, ...activeChecks];
  const summary = recomputeSummary(checks);
  const activeTests = {
    ranAt: new Date().toISOString(),
    host: raw.LIVE_HOST || '',
    time: raw.LIVE_TIME || '',
    incomplete,
    exitCode: res.code,
    tests,
    steps,
    readings
  };
  ctx.log(
    `[active-probe] ran=${tests.length} steps=${steps.length} ` +
    `ok=${summary.ok} warn=${summary.warn} fail=${summary.fail} unknown=${summary.unknown}`
  );
  return {
    state: { activeTests, checks, summary },
    activeTests
  };
}

module.exports = {
  id, title, description, inputs, run,
  selectTests, resolveTests, evaluate, parseRaw, extractBlock, frameSummary, KNOWN_TESTS
};
