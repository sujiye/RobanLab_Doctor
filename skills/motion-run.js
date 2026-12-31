'use strict';
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const ssh = require('./ssh-run');
const gate = require('./motion-gate');
const safety = require('./safety');
const { joints: JOINT_MAP } = require('../motion/joint-map.json');
const file = path.join(__dirname, '..', 'tools', 'motion_executor.py');
const INIT_ANGLES_22 = JOINT_MAP.map((j) => Number(j.initPoseDeg || 0));

const ROS_SETUP_SNIPPET = [
  'set +u',
  'export ROS_MASTER_URI="${ROS_MASTER_URI:-http://localhost:11311}"',
  'for setup in /opt/ros/kinetic/setup.bash /opt/ros/melodic/setup.bash /opt/ros/noetic/setup.bash; do',
  '  if [ -f "$setup" ]; then . "$setup" >&2 || exit 1; break; fi',
  'done',
  'for ws in "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" "$HOME/robot_ros_application_newest/catkin_ws/devel/setup.bash"; do',
  '  if [ -f "$ws" ]; then . "$ws" >&2 || exit 1; break; fi',
  'done',
  'py=""',
  'if [ "${ROS_PYTHON_VERSION:-}" = 3 ] || [ "${ROS_DISTRO:-}" = "noetic" ]; then',
  '  if command -v python3 >/dev/null 2>&1; then py=python3; elif command -v python >/dev/null 2>&1; then py=python; fi',
  'elif [ "${ROS_DISTRO:-}" = "kinetic" ] || [ "${ROS_DISTRO:-}" = "melodic" ]; then',
  '  if command -v python >/dev/null 2>&1; then py=python; elif command -v python3 >/dev/null 2>&1; then py=python3; fi',
  'elif command -v python3 >/dev/null 2>&1; then py=python3;',
  'elif command -v python >/dev/null 2>&1; then py=python; fi'
];

let _cachedLocalPython = null;
function resolveLocalPython() {
  const override = String(process.env.ROBAN_PYTHON_BIN || '').trim();
  if (override) return { bin: override, prefixArgs: [] };
  if (_cachedLocalPython) return _cachedLocalPython;
  const candidates = process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python'];
  for (const bin of candidates) {
    try {
      const args = bin === 'py' ? ['-3', '--version'] : ['--version'];
      const probe = spawnSync(bin, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });
      if (!probe.error && probe.status === 0) {
        _cachedLocalPython = { bin, prefixArgs: bin === 'py' ? ['-3'] : [] };
        return _cachedLocalPython;
      }
    } catch (_) { /* try next */ }
  }
  return { bin: process.platform === 'win32' ? 'python' : 'python3', prefixArgs: [] };
}

function sanitizeExecToken(id) {
  const clean = String(id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return clean || 'default';
}

function pidFilePath(executionId) {
  return `/tmp/roban_motion_${sanitizeExecToken(executionId)}.pid`;
}

function cancelFilePath(executionId) {
  return `/tmp/roban_motion_cancel_${sanitizeExecToken(executionId)}`;
}

function buildRemoteExecutorScript(plan, modeFlag = '--ros') {
  const source = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  const hasId = Boolean(plan && plan.executionId);
  const token = hasId ? sanitizeExecToken(plan.executionId) : null;
  const pidFile = hasId ? pidFilePath(plan.executionId) : null;
  const cancelFile = hasId ? cancelFilePath(plan.executionId) : null;
  const lines = [...ROS_SETUP_SNIPPET];
  if (pidFile && cancelFile) {
    lines.push(`export ROBAN_PIDFILE='${pidFile}'`);
    lines.push(`export ROBAN_CANCELFILE='${cancelFile}'`);
    lines.push('printf \'%s\\n\' "$$" > "$ROBAN_PIDFILE"');
  }
  const execArg = token ? ` --execution-id '${token}'` : '';
  lines.push('if [ -z "$py" ]; then echo "NO_PYTHON" >&2; exit 127; fi');
  // Keep large plans off argv. The here-document delimiter cannot occur in base64.
  lines.push(
    `exec "$py" - ${modeFlag}${execArg} <<'ROBAN_EXECUTOR'`,
    source.replace("if __name__ == '__main__':", [
      'import io, base64',
      "sys.stdin = io.StringIO(base64.b64decode('" + Buffer.from(JSON.stringify(plan)).toString('base64') + "').decode('utf-8'))",
      "if __name__ == '__main__':"
    ].join('\n')),
    'ROBAN_EXECUTOR',
    ''
  );
  return lines.join('\n');
}

function remoteScript(plan) {
  return buildRemoteExecutorScript(plan, '--ros');
}

function remoteResetScript(plan) {
  return buildRemoteExecutorScript(plan, '--ros-reset');
}

/**
 * 生成远端精准停机脚本：
 * 1) 优先写入按 executionId 命名的取消标记文件（防止早于执行器启动的停止请求漏停）；
 * 2) 发送 SIGTERM 与 SIGKILL 前均通过 /proc/$PID/cmdline 核验包含 python 且包含本次 --execution-id <token>，绝不误杀其他进程；
 * 3) 每次 StateJump 98（stop 与 reset）前均重新核验 GetMasterID == 98，绝不触碰其他主控，也绝不在停机时回零；
 * 4) 回报真实停机后的 status / masterId / 队列长度 / 当前关节角。
 */
function remoteStopScript(executionId) {
  const token = sanitizeExecToken(executionId);
  const pidFile = pidFilePath(executionId);
  const cancelFile = cancelFilePath(executionId);
  return [
    ...ROS_SETUP_SNIPPET,
    `EXEC_TOKEN='${token}'`,
    `PIDFILE='${pidFile}'`,
    `CANCELFILE='${cancelFile}'`,
    'CANCEL_MARKED=0',
    'if touch "$CANCELFILE" 2>/dev/null; then CANCEL_MARKED=1; fi',
    'PID_FOUND=0',
    'PID_SIGNALED=0',
    'PID_EXITED=0',
    'verify_exec_pid() {',
    '  _p="$1"',
    '  [ -n "$_p" ] && kill -0 "$_p" 2>/dev/null || return 1',
    '  _cmd="$(tr \'\\0\' \' \' < "/proc/$_p/cmdline" 2>/dev/null || ps -p "$_p" -o args= 2>/dev/null || true)"',
    '  case "$_cmd" in',
    '    *roslaunch*|*roscore*|*rosmaster*|*bodyhub*) return 1 ;;',
    '  esac',
    '  case "$_cmd" in',
    '    *python*"--execution-id"*"$EXEC_TOKEN"*) return 0 ;;',
    '    *) return 1 ;;',
    '  esac',
    '}',
    'if [ -f "$PIDFILE" ]; then',
    '  PID="$(tr -cd \'0-9\' < "$PIDFILE" | head -c 16)"',
    '  if verify_exec_pid "$PID"; then',
    '    PID_FOUND=1',
    '    kill -TERM "$PID" 2>/dev/null && PID_SIGNALED=1',
    '    i=0',
    '    while [ "$i" -lt 15 ]; do',
    '      if ! kill -0 "$PID" 2>/dev/null; then PID_EXITED=1; break; fi',
    '      sleep 0.1',
    '      i=$((i + 1))',
    '    done',
    '    if [ "$PID_EXITED" = "0" ] && verify_exec_pid "$PID"; then',
    '      kill -KILL "$PID" 2>/dev/null || true',
    '      sleep 0.2',
    '      if ! kill -0 "$PID" 2>/dev/null; then PID_EXITED=1; fi',
    '      rm -f "$PIDFILE"',
    '    fi',
    '  else',
    '    rm -f "$PIDFILE"',
    '  fi',
    'fi',
    'MASTER_BEFORE_STOP="$(timeout 2 rosservice call /MediumSize/BodyHub/GetMasterID \'str: stop\' 2>/dev/null | awk \'/^data:/{print $2; exit}\')"',
    'if [ "$MASTER_BEFORE_STOP" = "98" ]; then',
    '  timeout 3 rosservice call /MediumSize/BodyHub/StateJump 98 stop >/dev/null 2>&1 || true',
    'fi',
    'MASTER_BEFORE_RESET="$(timeout 2 rosservice call /MediumSize/BodyHub/GetMasterID \'str: stop\' 2>/dev/null | awk \'/^data:/{print $2; exit}\')"',
    'if [ "$MASTER_BEFORE_RESET" = "98" ]; then',
    '  timeout 3 rosservice call /MediumSize/BodyHub/StateJump 98 reset >/dev/null 2>&1 || true',
    'fi',
    'STATUS_RAW="$(timeout 2 rosservice call /MediumSize/BodyHub/GetStatus \'str: stop\' 2>/dev/null || true)"',
    'AFTER_STATUS="$(printf \'%s\\n\' "$STATUS_RAW" | awk \'/^data:/{gsub(/"/,"",$2); print $2; exit}\')"',
    'JOINT_Q="$(printf \'%s\\n\' "$STATUS_RAW" | awk \'/^jointQueueSize:/{print $2; exit}\')"',
    'POSE_Q="$(printf \'%s\\n\' "$STATUS_RAW" | awk \'/^poseQueueSize:/{print $2; exit}\')"',
    'AFTER_MASTER="$(timeout 2 rosservice call /MediumSize/BodyHub/GetMasterID \'str: stop\' 2>/dev/null | awk \'/^data:/{print $2; exit}\')"',
    'ANGLES_RAW="$(timeout 2 rosservice call /MediumSize/BodyHub/GetJointAngle \'[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]\' 22 2>/dev/null | head -1 || true)"',
    'if [ -n "$py" ]; then',
    'ROBAN_PID_FOUND="$PID_FOUND" ROBAN_PID_SIGNALED="$PID_SIGNALED" ROBAN_PID_EXITED="$PID_EXITED" ROBAN_CANCEL_MARKED="$CANCEL_MARKED" \\',
    'ROBAN_AFTER_STATUS="$AFTER_STATUS" ROBAN_AFTER_MASTER="$AFTER_MASTER" ROBAN_JOINT_Q="$JOINT_Q" ROBAN_POSE_Q="$POSE_Q" ROBAN_ANGLES="$ANGLES_RAW" \\',
    '"$py" - <<\'ROBAN_STOP_FMT\'',
    'import json, os, re',
    'def as_int(v):',
    '    try: return int(v)',
    '    except Exception: return None',
    'angles = None',
    'raw = os.environ.get("ROBAN_ANGLES") or ""',
    'm = re.search(r"\\[([^\\]]+)\\]", raw)',
    'if m:',
    '    try:',
    '        vals = [float(x.strip()) for x in m.group(1).split(",") if x.strip()]',
    '        if len(vals) == 22: angles = vals',
    '    except Exception: pass',
    'out = {',
    '    "pidFound": os.environ.get("ROBAN_PID_FOUND") == "1",',
    '    "pidSignaled": os.environ.get("ROBAN_PID_SIGNALED") == "1",',
    '    "pidExited": os.environ.get("ROBAN_PID_EXITED") == "1",',
    '    "cancelMarked": os.environ.get("ROBAN_CANCEL_MARKED") == "1",',
    '    "status": (os.environ.get("ROBAN_AFTER_STATUS") or "").strip() or None,',
    '    "masterId": as_int(os.environ.get("ROBAN_AFTER_MASTER")),',
    '    "jointQueueSize": as_int(os.environ.get("ROBAN_JOINT_Q")),',
    '    "poseQueueSize": as_int(os.environ.get("ROBAN_POSE_Q")),',
    '    "angles": angles',
    '}',
    'print("ROBAN_STOP_JSON=" + json.dumps(out))',
    'ROBAN_STOP_FMT',
    'else',
    '  echo "NO_PYTHON" >&2',
    'fi',
    ''
  ].join('\n');
}

function computeMaxInitOffsetDeg(angles, disabledJointIds = []) {
  if (!Array.isArray(angles) || angles.length !== 22 || !angles.every((v) => Number.isFinite(v))) {
    return null;
  }
  const disabledSet = new Set(
    (Array.isArray(disabledJointIds) ? disabledJointIds : [])
      .map((x) => Number(x))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 22)
  );
  let maxOff = 0;
  for (let i = 0; i < 22; i += 1) {
    if (disabledSet.has(i + 1)) continue;
    const diff = Math.abs(angles[i] - INIT_ANGLES_22[i]);
    if (diff > maxOff) maxOff = diff;
  }
  return Number(maxOff.toFixed(2));
}

function parseRemoteStopStdout(stdout, { disabledJointIds = [] } = {}) {
  const lines = String(stdout || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('ROBAN_STOP_JSON=')) {
      try {
        const parsed = JSON.parse(line.slice('ROBAN_STOP_JSON='.length));
        if (parsed && typeof parsed === 'object') {
          const postState = {};
          if (parsed.status) postState.status = parsed.status;
          if (typeof parsed.masterId === 'number') postState.masterId = parsed.masterId;
          if (typeof parsed.jointQueueSize === 'number') postState.jointQueueSize = parsed.jointQueueSize;
          if (typeof parsed.poseQueueSize === 'number') postState.poseQueueSize = parsed.poseQueueSize;
          if (Array.isArray(parsed.angles) && parsed.angles.length === 22 && parsed.angles.every((v) => Number.isFinite(v))) {
            postState.angles = parsed.angles;
            const maxOff = computeMaxInitOffsetDeg(parsed.angles, disabledJointIds);
            if (maxOff !== null) postState.maxInitOffsetDeg = maxOff;
          }
          const pidFound = Boolean(parsed.pidFound);
          const pidSignaled = Boolean(parsed.pidSignaled);
          const pidExited = Boolean(parsed.pidExited);
          const cancelMarked = Boolean(parsed.cancelMarked);
          const hasState = postState.status !== undefined || postState.masterId !== undefined;
          const bodyhubReleased = postState.masterId === 0 && postState.status === 'preReady';
          const executorStopped = !pidFound || pidExited;
          const stopEvidenceConfirmed = pidExited || cancelMarked;
          let controlReleased = null;
          if (hasState) {
            if (!bodyhubReleased) {
              controlReleased = false;
            } else if (executorStopped && stopEvidenceConfirmed) {
              controlReleased = true;
            } else {
              // BodyHub 暂显示空闲，但执行器未确认退出或未写入取消标记，保留未知态要求现场核对
              controlReleased = null;
            }
          }
          return {
            ok: true,
            pidFound,
            pidSignaled,
            pidExited,
            cancelMarked,
            executorStopped,
            hasState,
            controlReleased,
            postState
          };
        }
      } catch (_) { /* ignore */ }
    }
  }
  return { ok: false, pidFound: false, pidSignaled: false, pidExited: false, cancelMarked: false, executorStopped: false, hasState: false, controlReleased: null, postState: {} };
}

async function stopRemote(ctx, { executionId, disabledJointIds = [], timeoutMs = 10000 } = {}) {
  const stopAc = new AbortController();
  const timer = setTimeout(() => {
    try { stopAc.abort(); } catch (_) { /* ignore */ }
  }, timeoutMs);
  try {
    const res = await (ctx.sshRun || ssh).run(ctx, {
      command: 'bash -s',
      input: remoteStopScript(executionId),
      timeoutMs,
      signal: stopAc.signal
    });
    const parsed = parseRemoteStopStdout(res && res.stdout, { disabledJointIds });
    return { ...parsed, exitCode: res ? res.code : null };
  } catch (err) {
    return {
      ok: false,
      pidFound: false,
      pidSignaled: false,
      pidExited: false,
      cancelMarked: false,
      executorStopped: false,
      hasState: false,
      controlReleased: null,
      postState: {},
      error: err ? (err.code || err.message || String(err)) : 'STOP_SSH_FAILED'
    };
  } finally {
    clearTimeout(timer);
  }
}

function spawnLocalExecutor(args, plan, { signal = null, timeoutMs = 15000, label = 'motion-sim' } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(Object.assign(new Error(`${label} 已取消`), { code: 'ABORTED' }));
      return;
    }
    const py = resolveLocalPython();
    const child = spawn(py.bin, [...py.prefixArgs, file, ...args], { windowsHide: true });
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
        finish(reject, Object.assign(new Error(`${label} 已取消`), { code: 'ABORTED', stdout, stderr }));
        return;
      }
      finish(resolve, { code, stdout, stderr });
    });
    child.stdin.end(JSON.stringify(plan));
  });
}

function simulate(plan, fault = 'normal', { signal = null, timeoutMs = 15000 } = {}) {
  return spawnLocalExecutor(['--simulate', '--fault', fault], plan, { signal, timeoutMs, label: 'motion-sim' });
}

function simulateReset(plan, { signal = null, timeoutMs = 15000 } = {}) {
  return spawnLocalExecutor(['--simulate-reset'], plan, { signal, timeoutMs, label: 'motion-reset-sim' });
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

/**
 * 在远端执行脚本的同时绑定真实停机链路：
 * - 若调用前 signal 已中止，直接拦截不启动主 SSH（P0-1）；
 * - 当运行中 abortSignal 触发时，通过独立旁路 SSH 写入取消标记 + 精准 PID 查杀 + 二次主控核验 StateJump(98, stop/reset)；
 * - 无论主 SSH 正常返回、非零退出（如 137）还是抛错，都必须等待并合并旁路停机结果后再返回释放运动锁（P1-3）。
 */
const PRE_LAUNCH_SSH_ERR_RE = /could not resolve|connection refused|permission denied|host key verification|no route to host|network is unreachable|authentication fail|publickey/i;
const MID_RUN_DROP_RE = /timeout|timed out|broken pipe|connection reset|connection.*closed|reset by peer|client_loop|eof|disconnect|stream/i;

function shouldTriggerDisconnectStopForError(err, startedAt) {
  if (!err || err.code === 'ABORTED') return false;
  if (['ENOENT', 'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'].includes(err.code)) return false;
  if (err.exitCode === 255 || err.code === 255) return false;
  const msg = String(err.message || '');
  if (PRE_LAUNCH_SSH_ERR_RE.test(msg)) return false;
  if (['TIMEOUT', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ERR_STREAM_DESTROYED'].includes(err.code)) return true;
  if (MID_RUN_DROP_RE.test(msg)) return true;
  return Date.now() - startedAt >= 150;
}

function shouldTriggerDisconnectStopForResult(res) {
  if (!res || res.code === 0) return false;
  const stderr = String(res.stderr || '');
  if (res.code === 255) {
    if (PRE_LAUNCH_SSH_ERR_RE.test(stderr)) return false;
    return MID_RUN_DROP_RE.test(stderr);
  }
  return true;
}

async function runRemoteWithTrueStop(ctx, { script, executionId, disabledJointIds = [], timeoutMs, signal }) {
  if (signal && signal.aborted) {
    return { preAborted: true, res: null, stopOutcome: null };
  }
  const innerAc = new AbortController();
  const stopTimeoutMs = Number.isFinite(ctx.remoteStopTimeoutMs) ? ctx.remoteStopTimeoutMs : 10000;
  const disconnectStopTimeoutMs = Math.min(stopTimeoutMs, 8000);
  const graceMs = Number.isFinite(ctx.remoteStopGraceMs) ? ctx.remoteStopGraceMs : 500;
  const startedAt = Date.now();
  let stopPromise = null;
  let stopOutcome = null;
  let graceTimer = null;
  let hardTimer = null;
  let primaryDone = false;

  const abortPrimary = () => {
    if (!primaryDone && !innerAc.signal.aborted) {
      try { innerAc.abort(); } catch (_) { /* ignore */ }
    }
  };

  const triggerRemoteStop = () => {
    if (stopPromise) return;
    hardTimer = setTimeout(abortPrimary, stopTimeoutMs + graceMs + 300);
    stopPromise = stopRemote(ctx, { executionId, disabledJointIds, timeoutMs: stopTimeoutMs })
      .then((res) => {
        stopOutcome = res;
        if (!primaryDone) {
          if (res && res.ok && res.pidExited) {
            graceTimer = setTimeout(abortPrimary, graceMs);
          } else {
            abortPrimary();
          }
        }
        return res;
      })
      .catch(() => {
        abortPrimary();
        return null;
      });
  };

  if (signal) {
    signal.addEventListener('abort', triggerRemoteStop, { once: true });
  }

  try {
    const res = await (ctx.sshRun || ssh).run(ctx, {
      command: 'bash -s',
      input: script,
      timeoutMs,
      signal: innerAc.signal
    });
    primaryDone = true;
    if (stopPromise) {
      try { stopOutcome = await stopPromise; } catch (_) { /* ignore */ }
    } else if (executionId && shouldTriggerDisconnectStopForResult(res)) {
      try {
        stopOutcome = await stopRemote(ctx, { executionId, disabledJointIds, timeoutMs: disconnectStopTimeoutMs });
      } catch (_) { /* ignore */ }
    }
    return { preAborted: false, res, stopOutcome };
  } catch (err) {
    primaryDone = true;
    if (stopPromise) {
      try { stopOutcome = await stopPromise; } catch (_) { /* ignore */ }
    } else if (executionId && shouldTriggerDisconnectStopForError(err, startedAt)) {
      try {
        stopOutcome = await stopRemote(ctx, { executionId, disabledJointIds, timeoutMs: disconnectStopTimeoutMs });
      } catch (_) { /* ignore */ }
    }
    err.remoteStopOutcome = stopOutcome;
    throw err;
  } finally {
    primaryDone = true;
    if (graceTimer) clearTimeout(graceTimer);
    if (hardTimer) clearTimeout(hardTimer);
    if (signal) signal.removeEventListener('abort', triggerRemoteStop);
  }
}

function buildAbortedRemoteResult(stopOutcome) {
  if (stopOutcome && stopOutcome.ok && stopOutcome.hasState) {
    if (stopOutcome.controlReleased === true) {
      return {
        errors: ['CANCELLED'],
        cancelled: true,
        cancelState: 'control_released',
        controlReleased: true,
        stoppedSafely: true,
        preflight: {},
        postState: stopOutcome.postState,
        feedbackSeries: [],
        targetSeries: [],
        feedbackSource: null
      };
    }
    if (stopOutcome.controlReleased === false) {
      return {
        errors: ['CANCELLED', 'CONTROL_NOT_RELEASED'],
        cancelled: true,
        cancelState: stopOutcome.executorStopped ? 'executor_stopped' : 'stop_unconfirmed_check_on_site',
        controlReleased: false,
        stoppedSafely: false,
        preflight: {},
        postState: stopOutcome.postState,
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
      postState: stopOutcome.postState,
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

function buildUnknownRemoteResult(stopOutcome) {
  if (stopOutcome && stopOutcome.ok && stopOutcome.hasState) {
    if (stopOutcome.controlReleased === true) {
      return {
        errors: ['REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE'],
        cancelled: false,
        cancelState: 'control_released',
        controlReleased: true,
        stoppedSafely: true,
        preflight: {},
        postState: stopOutcome.postState,
        feedbackSeries: [],
        targetSeries: [],
        feedbackSource: null
      };
    }
    if (stopOutcome.controlReleased === false) {
      return {
        errors: ['REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE', 'CONTROL_NOT_RELEASED'],
        cancelled: false,
        cancelState: stopOutcome.executorStopped ? 'executor_stopped' : 'stop_unconfirmed_check_on_site',
        controlReleased: false,
        stoppedSafely: false,
        preflight: {},
        postState: stopOutcome.postState,
        feedbackSeries: [],
        targetSeries: [],
        feedbackSource: null
      };
    }
    return {
      errors: ['REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE'],
      cancelled: false,
      cancelState: 'stop_unconfirmed_check_on_site',
      controlReleased: null,
      stoppedSafely: false,
      preflight: {},
      postState: stopOutcome.postState,
      feedbackSeries: [],
      targetSeries: [],
      feedbackSource: null
    };
  }
  return {
    errors: ['REMOTE_RESULT_UNKNOWN_CHECK_STOP_ON_SITE'],
    cancelled: false,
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

function mergeMainAndBypassOutcome(output, stopOutcome, { remote, aborted = false } = {}) {
  const meta = deriveCancelMetadata(output, { remote, aborted });
  if (!remote || !stopOutcome || !stopOutcome.ok) {
    return { ...output, ...meta };
  }
  const mergedPost = {
    ...(output.postState && typeof output.postState === 'object' ? output.postState : {}),
    ...(stopOutcome.postState && typeof stopOutcome.postState === 'object' ? stopOutcome.postState : {})
  };
  if (meta.controlReleased === true && output.stoppedSafely === true) {
    if (mergedPost.maxInitOffsetDeg !== undefined && !(output.postState && output.postState.maxInitOffsetDeg !== undefined)) {
      return { ...output, postState: mergedPost, ...meta };
    }
    return { ...output, ...meta };
  }
  // 主通道未确认释放，但旁路已取得可靠停机/释放证据时合并之（保持 N3 严格判据）
  if (stopOutcome.hasState && stopOutcome.controlReleased === true) {
    const isCancelled = Boolean(meta.cancelled || aborted);
    return {
      ...output,
      postState: mergedPost,
      stoppedSafely: true,
      cancelled: isCancelled,
      cancelState: isCancelled ? 'control_released' : meta.cancelState,
      controlReleased: true
    };
  }
  if (stopOutcome.hasState && stopOutcome.controlReleased === false) {
    return {
      ...output,
      postState: mergedPost,
      stoppedSafely: false,
      cancelled: Boolean(meta.cancelled || aborted),
      cancelState: stopOutcome.executorStopped ? 'executor_stopped' : 'stop_unconfirmed_check_on_site',
      controlReleased: false
    };
  }
  if (stopOutcome.hasState && stopOutcome.executorStopped === false && stopOutcome.controlReleased === null) {
    return {
      ...output,
      postState: mergedPost,
      stoppedSafely: false,
      cancelled: Boolean(meta.cancelled || aborted),
      cancelState: 'stop_unconfirmed_check_on_site',
      controlReleased: null
    };
  }
  return {
    ...output,
    ...(stopOutcome.hasState ? { postState: mergedPost } : {}),
    ...meta
  };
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
    let res;
    let stopOutcome = null;
    if (remote) {
      const outcome = await runRemoteWithTrueStop(ctx, {
        script: remoteScript(plan),
        executionId: plan.executionId,
        disabledJointIds: disabled,
        timeoutMs: (plan.timeoutSec + 15) * 1000,
        signal: abortSignal
      });
      if (outcome.preAborted) {
        return {
          errors: ['CANCELLED'],
          cancelled: true,
          cancelState: 'control_released',
          controlReleased: true,
          stoppedSafely: true,
          preflight: {},
          postState: { status: 'preReady', masterId: 0 },
          feedbackSeries: [],
          targetSeries: [],
          feedbackSource: null
        };
      }
      res = outcome.res;
      stopOutcome = outcome.stopOutcome;
    } else {
      res = await (ctx.simulateMotion || simulate)(plan, input.approval.fault, { signal: abortSignal });
    }
    if (res.code !== 0) {
      if (remote && Boolean(abortSignal && abortSignal.aborted)) {
        return buildAbortedRemoteResult(stopOutcome);
      }
      if (remote && stopOutcome) {
        return buildUnknownRemoteResult(stopOutcome);
      }
      throw Error('EXECUTOR_FAILED');
    }
    let output;
    try {
      output = JSON.parse(res.stdout);
    } catch (parseErr) {
      if (remote && Boolean(abortSignal && abortSignal.aborted)) {
        return buildAbortedRemoteResult(stopOutcome);
      }
      if (remote && stopOutcome) {
        return buildUnknownRemoteResult(stopOutcome);
      }
      throw parseErr;
    }
    if (!Array.isArray(output.errors) || !Array.isArray(output.feedbackSeries) ||
        !Array.isArray(output.targetSeries)) throw Error('INVALID_EXECUTOR_RESPONSE');
    return mergeMainAndBypassOutcome(output, stopOutcome, { remote, aborted: Boolean(abortSignal && abortSignal.aborted) });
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
      return buildAbortedRemoteResult(err.remoteStopOutcome);
    }
    if (remote && Boolean(abortSignal && abortSignal.aborted)) {
      return buildAbortedRemoteResult(err && err.remoteStopOutcome);
    }
    if (remote) {
      return buildUnknownRemoteResult(err && err.remoteStopOutcome);
    }
    return {
      errors: [err.message],
      cancelled: false,
      cancelState: null,
      controlReleased: false,
      stoppedSafely: false,
      preflight: {},
      postState: {},
      feedbackSeries: [],
      targetSeries: [],
      feedbackSource: null
    };
  }
}

async function runReset(ctx, input = {}) {
  const mode = input.mode || 'remote';
  if (!['remote', 'simulate'].includes(mode)) {
    throw Object.assign(new Error('INVALID_MODE'), { code: 'INVALID_MODE', statusCode: 400 });
  }
  const remote = mode === 'remote';
  if (remote && !ctx.remote?.host) {
    throw Object.assign(new Error('ROBOT_NOT_CONNECTED'), { code: 'ROBOT_NOT_CONNECTED', statusCode: 409 });
  }
  const stopPlan = String(input.stopPlan || '硬件急停、断电或点击立即取消运动').trim();
  const review = safety.reviewActions(['motion-reset-initial'], {
    ctx,
    motionApproved: input.confirm === true && input.safetyConfirmed === true,
    stopPlan
  });
  if (!review.approved || input.confirm !== true || input.safetyConfirmed !== true) {
    throw Object.assign(new Error('执行复位前必须勾选现场安全确认'), {
      code: 'RESET_CONFIRM_REQUIRED',
      statusCode: 428
    });
  }
  const hasCustomSpeed = input.maxSpeedDegPerSec !== undefined && input.maxSpeedDegPerSec !== null && input.maxSpeedDegPerSec !== '';
  const rawSpeed = hasCustomSpeed ? Number(input.maxSpeedDegPerSec) : null;
  if (hasCustomSpeed && (!Number.isFinite(rawSpeed) || rawSpeed < 2 || rawSpeed > 25)) {
    throw Object.assign(new Error('复位速度必须在 2–25°/s 之间'), {
      code: 'INVALID_RESET_SPEED',
      statusCode: 400
    });
  }
  const disabled = gate.collectDisabled(ctx.disabledJointIds, input.disabledJointIds);
  const executionId = input.executionId || `reset-${Date.now().toString(36)}`;
  const plan = {
    executionId,
    disabledJointIds: disabled,
    ...(rawSpeed !== null ? { maxSpeedDegPerSec: rawSpeed } : {}),
    timeoutSec: 95
  };
  if (Array.isArray(input.startAngles) && input.startAngles.length === 22) {
    plan.startAngles = input.startAngles;
  }
  const abortSignal = input.signal || ctx.signal || null;
  try {
    let res;
    let stopOutcome = null;
    if (remote) {
      const outcome = await runRemoteWithTrueStop(ctx, {
        script: remoteResetScript(plan),
        executionId,
        disabledJointIds: disabled,
        timeoutMs: 110 * 1000,
        signal: abortSignal
      });
      if (outcome.preAborted) {
        return {
          executionId,
          testId: 'MOTION-RESET',
          errors: ['CANCELLED'],
          cancelled: true,
          cancelState: 'control_released',
          controlReleased: true,
          stoppedSafely: true,
          movedJointIds: [],
          alreadyAtInit: false,
          preflight: {},
          postState: { status: 'preReady', masterId: 0 },
          feedbackSeries: [],
          targetSeries: []
        };
      }
      res = outcome.res;
      stopOutcome = outcome.stopOutcome;
    } else {
      res = await (ctx.simulateReset || simulateReset)(plan, { signal: abortSignal, timeoutMs: 25000 });
    }
    if (res.code !== 0) {
      if (remote && Boolean(abortSignal && abortSignal.aborted)) {
        return { executionId, testId: 'MOTION-RESET', movedJointIds: [], alreadyAtInit: false, ...buildAbortedRemoteResult(stopOutcome) };
      }
      if (remote && stopOutcome) {
        return { executionId, testId: 'MOTION-RESET', movedJointIds: [], alreadyAtInit: false, ...buildUnknownRemoteResult(stopOutcome) };
      }
      throw Error('RESET_EXECUTOR_FAILED');
    }
    let output;
    try {
      output = JSON.parse(res.stdout);
    } catch (parseErr) {
      if (remote && Boolean(abortSignal && abortSignal.aborted)) {
        return { executionId, testId: 'MOTION-RESET', movedJointIds: [], alreadyAtInit: false, ...buildAbortedRemoteResult(stopOutcome) };
      }
      if (remote && stopOutcome) {
        return { executionId, testId: 'MOTION-RESET', movedJointIds: [], alreadyAtInit: false, ...buildUnknownRemoteResult(stopOutcome) };
      }
      throw parseErr;
    }
    if (!Array.isArray(output.errors)) throw Error('INVALID_EXECUTOR_RESPONSE');
    return mergeMainAndBypassOutcome(output, stopOutcome, { remote, aborted: Boolean(abortSignal && abortSignal.aborted) });
  } catch (err) {
    if (err && err.code === 'ABORTED') {
      if (!remote) {
        return {
          executionId,
          testId: 'MOTION-RESET',
          errors: ['CANCELLED'],
          cancelled: true,
          cancelState: 'executor_stopped',
          controlReleased: true,
          stoppedSafely: true,
          movedJointIds: [],
          alreadyAtInit: false,
          preflight: {},
          postState: {},
          feedbackSeries: [],
          targetSeries: []
        };
      }
      return {
        executionId,
        testId: 'MOTION-RESET',
        movedJointIds: [],
        alreadyAtInit: false,
        ...buildAbortedRemoteResult(err.remoteStopOutcome)
      };
    }
    if (remote && Boolean(abortSignal && abortSignal.aborted)) {
      return {
        executionId,
        testId: 'MOTION-RESET',
        movedJointIds: [],
        alreadyAtInit: false,
        ...buildAbortedRemoteResult(err && err.remoteStopOutcome)
      };
    }
    if (remote) {
      return {
        executionId,
        testId: 'MOTION-RESET',
        movedJointIds: [],
        alreadyAtInit: false,
        ...buildUnknownRemoteResult(err && err.remoteStopOutcome)
      };
    }
    return {
      executionId,
      testId: 'MOTION-RESET',
      errors: [err.message],
      cancelled: false,
      cancelState: null,
      controlReleased: false,
      stoppedSafely: false,
      movedJointIds: [],
      alreadyAtInit: false,
      preflight: {},
      postState: {},
      feedbackSeries: [],
      targetSeries: []
    };
  }
}

module.exports = {
  id: 'motion-run',
  title: '标准轨迹执行',
  description: '执行经门禁检查的标准轨迹并采集证据',
  inputs: { prepared: 'object', approval: 'object', executionId: 'string' },
  level: 'L3',
  run,
  runReset,
  simulate,
  simulateReset,
  remoteScript,
  remoteResetScript,
  remoteStopScript,
  stopRemote,
  pidFilePath,
  cancelFilePath,
  parseRemoteStopStdout,
  ROS_SETUP_SNIPPET,
  resolveLocalPython
};
