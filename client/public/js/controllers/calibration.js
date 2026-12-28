import { api } from '../api.js';
import { state, ensureSession } from '../store.js';
import { dom, renderPageOnly } from './view.js';
import { toast, openConnectModal, openControlModal } from './overlays.js';
import { startActionRun } from './runs.js';
import { go } from './navigation.js';

/* --------------------------- calibration ------------------------------- */

function syncCalFormFromDom() {
  dom.viewport.querySelectorAll('[data-cal-field]').forEach((field) => {
    const key = field.dataset.calField;
    if (!key) return;
    state.calForm[key] = field.type === 'number' ? field.value : field.value;
  });
}

async function handleCalibrationSubmit() {
  const session = ensureSession();
  if (!session.robot) {
    toast('零位标定需要连接机器人（只读 offset 与生成补丁）。', { type: 'warn' });
    openConnectModal(session);
    return;
  }
  syncCalFormFromDom();
  const jointId = Number(state.calForm.jointId);
  const expected = Number(state.calForm.expectedAngle);
  const actual = state.calForm.actualAngle === '' ? NaN : Number(state.calForm.actualAngle);
  const capture = state.calCapture || '';
  if (!Number.isInteger(jointId) || jointId < 1 || jointId > 22) {
    toast('请选择 1–22 的关节。', { type: 'warn' });
    return;
  }
  if (!Number.isFinite(expected)) {
    toast('请填写期望角度。', { type: 'warn' });
    return;
  }
  if (!capture && !Number.isFinite(actual)) {
    toast('请填写实际角度，或选择手机测量 capture JSON。', { type: 'warn' });
    return;
  }
  if (state.calRunning) return;
  state.calRunning = true;
  renderPageOnly();
  const params = {
    jointId,
    layer: state.calForm.layer,
    expectedAngle: expected,
    actualAngle: Number.isFinite(actual) ? actual : undefined,
    capture: capture || undefined,
    sign: Number(state.calForm.sign) === -1 ? -1 : 1,
    note: state.calForm.note || ''
  };
  const run = await startActionRun({
    action: 'calibration',
    params,
    userText: `零位标定 ID${jointId}（期望 ${expected}°，${capture ? '手机 capture' : `实测 ${actual}°`}）`,
    label: `零位标定 · ID${jointId}`
  });
  if (!run) {
    state.calRunning = false;
    renderPageOnly();
  }
}

async function handleCalibrationVerifySubmit() {
  const session = ensureSession();
  if (!session.robot) {
    toast('复检需要连接机器人。', { type: 'warn' });
    openConnectModal(session);
    return;
  }
  const input = dom.viewport.querySelector('[data-cal-verify-offset]');
  const expectedOffset = Number(input ? input.value : state.calVerify.offset);
  if (!Number.isFinite(expectedOffset)) {
    toast('请填写候选 offset。', { type: 'warn' });
    return;
  }
  state.calVerify.offset = expectedOffset;
  const jointInput = dom.viewport.querySelector('[data-cal-verify-joint]');
  const jointId = Number(jointInput ? jointInput.value : (state.calVerify.jointId || state.calForm.jointId));
  if (!Number.isInteger(jointId) || jointId < 1 || jointId > 22) {
    toast('复检需要 1–22 的关节 ID。', { type: 'warn' });
    return;
  }
  state.calVerify.jointId = jointId;
  const run = await startActionRun({
    action: 'calibration-verify',
    params: { jointId, layer: state.calForm.layer, expectedOffset },
    userText: `复检 ID${jointId} offset（期望 ${expectedOffset}°）`,
    label: `复检 ID${jointId} offset`
  });
  if (run) toast('已开始只读复检 offset。', { type: 'info' });
}

async function handleCaptureSelection(select) {
  state.calCapture = String(select.value || '');
  if (!state.calCapture) return;
  try {
    const data = await api.artifact(state.calCapture);
    const record = JSON.parse(data.text);
    const angle = Number(record.angleDeg);
    if (Number.isFinite(angle)) {
      state.calForm.actualAngle = angle;
      const input = dom.viewport.querySelector('[data-cal-field="actualAngle"]');
      if (input) input.value = angle;
      toast(`已从 capture 读取实际角度 ${angle}°。请由你确认测量结果。`, { type: 'info' });
    }
  } catch (error) {
    toast(`读取 capture 失败：${error.message}`, { type: 'error' });
  }
}

function handleGotoCalibrationVerify(joint, offset) {
  state.calTab = 'calibrate';
  state.calForm.jointId = Number(joint) || state.calForm.jointId;
  state.calVerify.offset = offset || '';
  go('calibration', { tab: 'calibrate' });
  toast('先手动 apply 并重启 BodyHub，再在这里复检。', { type: 'info', timeout: 6000 });
}

/* --------------------------- joint identify ---------------------------- */

function openIdentifyControl(phase, presetJoint) {
  const session = ensureSession();
  if (!session.robot) {
    toast('控制读需要先连接机器人。', { type: 'warn' });
    openConnectModal(session);
    return;
  }
  let jointId = presetJoint != null ? Number(presetJoint) : state.identify.jointId;
  if (phase === 'zero') {
    const input = dom.viewport.querySelector('[data-identify-joint]');
    const value = input ? Number(input.value) : Number(jointId);
    if (!Number.isInteger(value) || value < 1 || value > 22) {
      toast('请先填写 1–22 的关节 ID。', { type: 'warn' });
      return;
    }
    jointId = value;
    state.identify.jointId = value;
  }
  openControlModal(session, { phase, jointId });
}

function handleIdentifyToCalibration(joint, angle) {
  state.calTab = 'calibrate';
  state.calForm.jointId = Number(joint) || state.calForm.jointId;
  state.calForm.expectedAngle = 0;
  state.calForm.actualAngle = Number(angle);
  state.calForm.sign = -1;
  state.calForm.note = `手动转动识别 ID${joint} 后零点标定`;
  go('calibration', { tab: 'calibrate' });
  toast('已带入 zeroAngle 与 sign=-1，请确认后生成候选 offset。', { type: 'info' });
}

export {
  handleGotoCalibrationVerify, openIdentifyControl, handleIdentifyToCalibration,
  handleCalibrationSubmit, handleCalibrationVerifySubmit, handleCaptureSelection
};
