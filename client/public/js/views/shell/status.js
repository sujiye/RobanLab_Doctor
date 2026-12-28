import { esc } from '../../util.js';
import { icon } from '../../icons.js';
import { intentLabel, intentTone } from '../../intents.js';

/* ---------------------------- shared bits ------------------------------ */

function latestRunOf(state, session) {
  if (!session || !session.runIds || !session.runIds.length) return null;
  for (let i = session.runIds.length - 1; i >= 0; i -= 1) {
    const run = state.runs.get(session.runIds[i]);
    if (run) return run;
  }
  return null;
}

function latestProbeOf(state, session, { includeDemo = false } = {}) {
  if (!session || !session.runIds) return null;
  for (let i = session.runIds.length - 1; i >= 0; i -= 1) {
    const run = state.runs.get(session.runIds[i]);
    if (!run) continue;
    // 演示证据是合成的，不能用来宣称已连上真实机器人。
    if (!includeDemo && run.demo === true) continue;
    if (run.result && run.result.probe) return run.result.probe;
    if (run.patch && run.patch.probe) return run.patch.probe;
  }
  return null;
}

function attentionOk(state) {
  return Boolean(state.attention && state.attention.ok);
}

function runStateClass(run) {
  if (!run) return 'idle';
  if (run.status === 'running') return 'running';
  if (run.status === 'failed') return 'fail';
  if (run.status === 'completed') return 'ok';
  return 'idle';
}

function robotStateLabel(session, state) {
  const probe = latestProbeOf(state, session);
  if (!session || !session.robot) return '未连接';
  if (probe && probe.sshOk === false) return 'SSH 失败';
  if (session.robot.sshOk === false) return 'SSH 失败';
  if (probe && probe.bodyhubState) return probe.bodyhubState;
  if (session.robot.sshOk === true) return 'SSH 已验证';
  return '待验证';
}

function bodyhubDotClass(label) {
  if (['preReady', 'pause', 'SSH 已验证'].includes(label)) return 'ok';
  if (['error', 'SSH 失败'].includes(label)) return 'fail';
  if (label === '未连接') return '';
  return 'warn';
}

function modePillHtml(intent) {
  return `<span class="mode-pill ${intentTone(intent)}" id="composer-mode">${icon('command', 'xs')}${esc(intentLabel(intent))}</span>`;
}

export { latestRunOf, latestProbeOf, modePillHtml, attentionOk, robotStateLabel, bodyhubDotClass };
