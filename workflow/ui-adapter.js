'use strict';

const { parseArgs } = require('./ui/arguments.js');
const { runWorkflow } = require('./ui/runner.js');
const { runCalibration, runJointIdentify } = require('./ui/calibration.js');
const { runVisual } = require('./ui/visual.js');
const { runDemo } = require('./ui/demo.js');
const { fatal } = require('./ui/events.js');

/**
 * ui-adapter —— 给本地客户端用的 NDJSON 流式适配层。
 *
 * 它不改变原有 CLI / workflow 的行为，只是复用同一批 skill 与 task，
 * 把每个阶段、日志、快照和最终结果以一行一个 JSON 的形式写到 stdout，
 * 供 client/server.js 通过 SSE 转发给浏览器。
 *
 * 用法：
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js selfcheck
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js plan
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js auto [--confirm] [--motion-approved]
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js calibrate --joint 7 --expected-angle 0 --actual-angle 3.2
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js calibrate-verify --joint 7 --expected-offset 8.2
 *   ROBAN_HOST=<IP> node workflow/ui-adapter.js joint-identify --phase baseline --control-approved
 *   [ROBAN_HOST=<IP>] node workflow/ui-adapter.js visual --description "右臂抬不起来" --image a.jpg
 *   node workflow/ui-adapter.js demo --scenario camera
 *
 * 事件类型：hello / rules / phase / log / patch / result / done / fatal
 * stdout 只输出 NDJSON；诊断信息走 stderr。
 */

async function main() {
  const argv = process.argv.slice(2);
  const { positionals, flags } = parseArgs(argv);
  const command = positionals[0] || 'selfcheck';

  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
  });

  if (['selfcheck', 'probe', 'diagnose', 'all', 'plan', 'repair', 'verify', 'auto'].includes(command)) {
    await runWorkflow(command, flags);
    return;
  }
  if (command === 'calibrate' || command === 'calibrate-verify') {
    await runCalibration(command, flags);
    return;
  }
  if (command === 'joint-identify') {
    await runJointIdentify(flags);
    return;
  }
  if (command === 'visual') {
    await runVisual(flags);
    return;
  }
  if (command === 'demo') {
    await runDemo(flags);
    return;
  }
  fatal(`未知命令：${command}`, 2);
}

main().catch((err) => {
  fatal(err && err.message ? err.message : err);
  process.exitCode = 1;
});
