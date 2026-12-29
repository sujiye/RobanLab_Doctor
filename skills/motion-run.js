'use strict';
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const path = require('node:path');
const ssh = require('./ssh-run');
const gate = require('./motion-gate');
const file = path.join(__dirname, '..', 'tools', 'motion_executor.py');

function remoteScript(plan) {
  const source = fs.readFileSync(file,'utf8').replace(/\r\n?/g,'\n');
  // Keep large plans off argv. The here-document delimiter cannot occur in base64.
  return [
    'for setup in /opt/ros/kinetic/setup.bash /opt/ros/melodic/setup.bash /opt/ros/noetic/setup.bash; do',
    '  if [ -f "$setup" ]; then . "$setup" >&2 || exit 1; break; fi',
    'done',
    'for ws in "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" "$HOME/robot_ros_application_newest/catkin_ws/devel/setup.bash"; do',
    '  if [ -f "$ws" ]; then . "$ws" >&2 || exit 1; break; fi',
    'done',
    'py=python; if [ "${ROS_PYTHON_VERSION:-}" = 3 ]; then py=python3; fi',
    'exec "$py" - --ros <<\'ROBAN_EXECUTOR\'',
    source.replace("if __name__ == '__main__':", [
      'import io, base64',
      "sys.stdin = io.StringIO(base64.b64decode('" + Buffer.from(JSON.stringify(plan)).toString('base64') + "').decode('utf-8'))",
      "if __name__ == '__main__':"
    ].join('\n')),
    'ROBAN_EXECUTOR',''
  ].join('\n');
}
function simulate(plan, fault = 'normal', { signal = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(Object.assign(new Error('motion-sim 已取消'), { code: 'ABORTED' }));
      return;
    }
    const child = spawn(process.platform === 'win32' ? 'python' : 'python3',
      [file, '--simulate', '--fault', fault], { windowsHide: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let settled = false;
    let killEscalation = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
      killEscalation = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      }, 1500);
      killEscalation.unref?.();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
      finish(reject, new Error('SIMULATE_TIMEOUT'));
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => finish(reject, err));
    child.stdin.on('error', err => {
      if (err && (err.code === 'EPIPE' || err.code === 'EOF' || err.code === 'ERR_STREAM_DESTROYED')) return;
      finish(reject, err);
    });
    child.on('close', code => {
      if (signal && signal.aborted) {
        finish(reject, Object.assign(new Error('motion-sim 已取消'), { code: 'ABORTED', stdout, stderr }));
        return;
      }
      finish(resolve, { code, stdout, stderr });
    });
    child.stdin.end(JSON.stringify(plan));
  });
}

function deriveCancelMetadata(output, { remote, aborted = false } = {}) {
  const errors = Array.isArray(output && output.errors) ? output.errors : [];
  const post = (output && output.postState) || {};
  const stateStr = post.status || post.bodyhubState || null;
  const hasCancelled = aborted || errors.includes('CANCELLED');
  if (!hasCancelled) {
    const released = remote
      ? (post.masterId === 0 && stateStr === 'preReady' ? true : (post.masterId !== undefined || stateStr !== null ? false : null))
      : true;
    return { cancelled: false, cancelState: null, controlReleased: released };
  }
  if (!remote) {
    return { cancelled: true, cancelState: 'executor_stopped', controlReleased: true };
  }
  if (post.masterId === 0 && stateStr === 'preReady' && output.stoppedSafely === true) {
    return { cancelled: true, cancelState: 'control_released', controlReleased: true };
  }
  if (post.masterId !== undefined || stateStr !== null) {
    return { cancelled: true, cancelState: 'executor_stopped', controlReleased: false };
  }
  return { cancelled: true, cancelState: 'stop_unconfirmed_check_on_site', controlReleased: null };
}

async function run(ctx, input) {
  const { plan } = gate.run(ctx, input);
  if (input.debug === true) plan.debug = true;
  plan.executionId = input.executionId;
  const disabled = gate.collectDisabled(ctx.disabledJointIds, input.prepared?.disabledJointIds, input.approval?.disabledJointIds);
  if (disabled.length > 0) plan.disabledJointIds = disabled;
  if (input.approval?.allowOffsetDisabledJoints === true) plan.allowOffsetDisabledJoints = true;
  const remote = input.approval.mode === 'remote';
  const abortSignal = input.signal || ctx.signal || null;
  try {
    const res = remote
      ? await (ctx.sshRun || ssh).run(ctx, {
        command: 'bash -s', input: remoteScript(plan), timeoutMs: (plan.timeoutSec + 15) * 1000, signal: abortSignal
      })
      : await (ctx.simulateMotion || simulate)(plan, input.approval.fault, { signal: abortSignal });
    if (res.code !== 0) throw Error('EXECUTOR_FAILED');
    const output = JSON.parse(res.stdout);
    if (!Array.isArray(output.errors) || !Array.isArray(output.feedbackSeries) ||
        !Array.isArray(output.targetSeries)) throw Error('INVALID_EXECUTOR_RESPONSE');
    const meta = deriveCancelMetadata(output, { remote, aborted: Boolean(abortSignal && abortSignal.aborted) });
    return { ...output, ...meta };
  } catch (err) {
    if (err && err.code === 'ABORTED') {
      if (!remote) {
        return {
          errors: ['CANCELLED'],
          cancelled: true,
          cancelState: 'executor_stopped',
          controlReleased: true,
          stoppedSafely: true,
          preflight: {},
          postState: {},
          feedbackSeries: [],
          targetSeries: [],
          feedbackSource: null
        };
      }
      return {
        errors: ['CANCELLED', 'REMOTE_STOP_REQUIRES_SITE_CHECK'],
        cancelled: true,
        cancelState: 'stop_unconfirmed_check_on_site',
        controlReleased: null,
        stoppedSafely: false,
        preflight: {},
        postState: {},
        feedbackSeries: [],
        targetSeries: [],
        feedbackSource: null
      };
    }
    return {
      errors: [remote ? 'REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE' : err.message],
      cancelled: false,
      cancelState: remote ? 'stop_unconfirmed_check_on_site' : null,
      controlReleased: remote ? null : false,
      stoppedSafely: false,
      preflight: {},
      postState: {},
      feedbackSeries: [],
      targetSeries: [],
      feedbackSource: null
    };
  }
}
module.exports = {id:'motion-run', title:'标准轨迹执行', description:'执行经门禁检查的标准轨迹并采集证据', inputs:{prepared:'object',approval:'object',executionId:'string'}, level:'L3', run, simulate, remoteScript};
