'use strict';
/**
 * joint-positions —— 刷新并读取 22 个关节的实测角度。
 *
 * 背景：GetJointAngle 返回 ServoStore.angle 缓存；BodyHub 只在进入 preReady 时
 * 调用 ReadJointValue() 刷新。手动转动关节后，必须先做一次
 * StateJump setStatus -> reset 的状态机往返，才能让缓存反映实测位置。
 *
 * 这是一个“控制读”：不运动、不改扭矩，但会短暂占用 BodyHub 状态机。
 * 必须由用户逐次批准（controlApproved=true），并在脚本退出时确保 reset。
 */

const sshRun = require('./ssh-run.js');
const safety = require('./safety.js');

const id = 'joint-positions';
const title = '刷新并读取关节实测角度';
const description = '短暂占用 BodyHub 状态机触发实测位置刷新，读取 22 个关节角；不运动';
const inputs = {
  controlApproved: 'boolean，用户是否批准这次控制读',
  timeoutMs: 'number，默认 60000'
};

const SERVO_IDS = '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]';

const REFRESH_SCRIPT = `
export ROS_MASTER_URI="\${ROS_MASTER_URI:-http://localhost:11311}"
for distro in kinetic noetic melodic; do
  if [ -f "/opt/ros/$distro/setup.bash" ]; then
    . "/opt/ros/$distro/setup.bash"
    break
  fi
done
for ws in "$HOME/robot_ros_application/catkin_ws/devel/setup.bash" "$HOME/robot_ros_application_newest/catkin_ws/devel/setup.bash"; do
  if [ -f "$ws" ]; then
    . "$ws"
    break
  fi
done

SERVO_IDS='${SERVO_IDS}'
STATE="$(timeout 5 rosservice call /MediumSize/BodyHub/GetStatus 'str: joint-read' 2>/dev/null | awk '/^data:/{gsub(/"/,"",$2); print $2; exit}')"
MASTER="$(timeout 5 rosservice call /MediumSize/BodyHub/GetMasterID 'str: joint-read' 2>/dev/null | awk '/^data:/{print $2; exit}')"
echo "BEFORE_STATE=$STATE"
echo "BEFORE_MASTER=$MASTER"

if [ "$STATE" != "preReady" ] || [ "$MASTER" != "0" ]; then
  echo "REFRESH_STATUS=aborted_precondition"
  exit 5
fi

OWNED=0
cleanup_release() {
  if [ "$OWNED" = "1" ]; then
    CUR_M="$(timeout 5 rosservice call /MediumSize/BodyHub/GetMasterID 'str: joint-read' 2>/dev/null | awk '/^data:/{print $2; exit}')"
    if [ "$CUR_M" = "99" ]; then
      timeout 5 rosservice call /MediumSize/BodyHub/StateJump 99 reset >/dev/null 2>&1
    fi
  fi
}
trap cleanup_release EXIT

SET_RESULT="$(timeout 5 rosservice call /MediumSize/BodyHub/StateJump 99 setStatus 2>&1)"
echo "SET_RESULT=$(printf '%s' "$SET_RESULT" | tr '\\n' ' ')"
SET_STATE_RES="$(printf '%s\n' "$SET_RESULT" | sed -n 's/.*stateRes:[[:space:]]*\\([^[:space:]]*\\).*/\\1/p' | head -1)"
MID_MASTER="$(timeout 5 rosservice call /MediumSize/BodyHub/GetMasterID 'str: joint-read' 2>/dev/null | awk '/^data:/{print $2; exit}')"
echo "MID_MASTER=$MID_MASTER"
if [ "$MID_MASTER" = "99" ]; then
  OWNED=1
fi
if [ "$SET_STATE_RES" != "22" ] || [ "$MID_MASTER" != "99" ]; then
  cleanup_release
  OWNED=0
  trap - EXIT
  echo "REFRESH_STATUS=set_status_failed"
  exit 7
fi

sleep 0.3
RESET_RESULT="$(timeout 5 rosservice call /MediumSize/BodyHub/StateJump 99 reset 2>&1)"
RESET_STATE_RES="$(printf '%s\n' "$RESET_RESULT" | sed -n 's/.*stateRes:[[:space:]]*\\([^[:space:]]*\\).*/\\1/p' | head -1)"
if [ "$RESET_STATE_RES" = "21" ]; then
  OWNED=0
  trap - EXIT
fi
echo "RESET_RESULT=$(printf '%s' "$RESET_RESULT" | tr '\\n' ' ')"
sleep 0.5

ANGLES="$(timeout 5 rosservice call /MediumSize/BodyHub/GetJointAngle "$SERVO_IDS" 22 2>/dev/null | head -1)"
AFTER_MASTER="$(timeout 5 rosservice call /MediumSize/BodyHub/GetMasterID 'str: joint-read' 2>/dev/null | awk '/^data:/{print $2; exit}')"
AFTER_STATE="$(timeout 5 rosservice call /MediumSize/BodyHub/GetStatus 'str: joint-read' 2>/dev/null | awk '/^data:/{gsub(/"/,"",$2); print $2; exit}')"

echo "ANGLES=$ANGLES"
echo "AFTER_MASTER=$AFTER_MASTER"
echo "AFTER_STATE=$AFTER_STATE"
if [ "$RESET_STATE_RES" != "21" ] || [ "$AFTER_MASTER" != "0" ] || [ "$AFTER_STATE" != "preReady" ]; then
  echo "REFRESH_STATUS=release_failed"
  exit 6
fi
ANGLE_COUNT="$(printf '%s' "$ANGLES" | grep -oE -- '-?[0-9]+(\\.[0-9]+)?' | wc -l | tr -d ' ')"
echo "ANGLE_COUNT=$ANGLE_COUNT"
if [ "$ANGLE_COUNT" -ge 22 ]; then
  echo "REFRESH_STATUS=ok"
else
  echo "REFRESH_STATUS=read_failed"
  exit 8
fi
`;

function parseNumbers(text) {
  const src = String(text || '').trim();
  if (!src) return [];
  // 严格要求完整的单组方括号数组（如 "getData: [0.0, ...]" 或 "[0.0, ...]"），不允许尾部追加额外数值或省略方括号
  if (src.indexOf('[') === -1 || src.indexOf(']') === -1) return [];
  if (src.indexOf('[') !== src.lastIndexOf('[') || src.indexOf(']') !== src.lastIndexOf(']')) return [];
  const bracketMatch = src.match(/^[^\[\]]*\[([^\[\]]*)\]$/);
  if (!bracketMatch) return [];
  const body = bracketMatch[1].trim();
  if (!body) return [];
  const parts = body.split(',');
  const nums = parts.map((raw) => {
    const s = raw.trim();
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) ? Number(s) : NaN;
  });
  return nums.every((n) => Number.isFinite(n)) ? nums : [];
}

function parseKv(text) {
  const raw = {};
  for (const line of String(text).split('\n')) {
    if (!line.includes('=')) continue;
    const i = line.indexOf('=');
    const key = line.slice(0, i).trim();
    if (/^[A-Z][A-Za-z0-9_]*$/.test(key)) raw[key] = line.slice(i + 1).trim();
  }
  return raw;
}

function parseStateRes(text) {
  const matches = [...String(text || '').matchAll(/\bstateRes\s*:\s*([^\s,;]+)/g)];
  if (matches.length !== 1) return null;
  const val = matches[0][1];
  return /^-?\d+$/.test(val) ? Number(val) : null;
}

async function refreshAndRead(ctx, { controlApproved = false, timeoutMs = 60000 } = {}) {
  const gate = safety.reviewActions(['refresh-joint-positions'], {
    ctx,
    execute: true,
    controlApproved: controlApproved === true || ctx.controlApproved === true
  });
  if (!gate.approved) {
    const reason = gate.violations.map((item) => item.reason).join('；');
    ctx.log(`[joint-positions][safety-block] ${reason}`);
    return { status: 'blocked', reason, safety: gate };
  }

  const res = await sshRun.run(ctx, {
    command: 'bash -s',
    input: REFRESH_SCRIPT,
    timeoutMs
  });
  const raw = parseKv(res.stdout + '\n' + res.stderr);
  const parsedValues = parseNumbers(raw.ANGLES);
  const values = parsedValues.length === 22 ? parsedValues : [];
  const setResult = raw.SET_RESULT || '';
  const resetResult = raw.RESET_RESULT || '';
  const setOk = parseStateRes(setResult) === 22 && raw.MID_MASTER === '99';
  const releasedOk = parseStateRes(resetResult) === 21 && raw.AFTER_MASTER === '0' && raw.AFTER_STATE === 'preReady';
  const anglesOk = parsedValues.length === 22 && parsedValues.every((v) => Number.isFinite(v));

  let status = raw.REFRESH_STATUS || '';
  if (!status || status === 'ok') {
    if (res.code !== 0) status = 'failed';
    else if (!setOk) status = 'set_status_failed';
    else if (!releasedOk) status = 'release_failed';
    else if (!anglesOk) status = 'read_failed';
    else status = 'ok';
  }

  const result = {
    status,
    values,
    count: values.length,
    beforeState: raw.BEFORE_STATE || 'UNKNOWN',
    beforeMaster: raw.BEFORE_MASTER,
    midMaster: raw.MID_MASTER,
    afterState: raw.AFTER_STATE || 'UNKNOWN',
    afterMaster: raw.AFTER_MASTER,
    setResult,
    resetResult,
    safety: gate,
    exitCode: res.code
  };

  ctx.log(
    `[joint-positions] status=${status} count=${values.length} ` +
    `state=${result.afterState} master=${result.afterMaster}`
  );
  return result;
}

async function run(ctx, input = {}) {
  const result = await refreshAndRead(ctx, input);
  return { state: { jointPositions: result }, ...result };
}

module.exports = {
  id, title, description, inputs, run,
  refreshAndRead, parseKv, parseNumbers, REFRESH_SCRIPT
};
