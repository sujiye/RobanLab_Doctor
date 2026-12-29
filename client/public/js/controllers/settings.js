import { state, saveSettings, ensureSession } from '../store.js';
import { toast, closeOverlay } from './overlays.js';
import { setConnectBusy, connectRobot, connectErrorText } from './connection.js';
import { renderAll } from './view.js';
import { dispatchIntent } from './intents.js';

/* --------------------------- connect / settings ------------------------ */

async function handleConnectForm(form) {
  const data = new FormData(form);
  const host = String(data.get('host') || '').trim();
  const user = String(data.get('user') || state.settings.sshUser).trim();
  const port = Number(data.get('port') || state.settings.sshPort);
  const proxy = String(data.get('proxy') || '').trim();
  const password = String(data.get('password') || '');
  const installKeyBox = form.querySelector('[name="installKey"]');
  const installKey = Boolean(installKeyBox && installKeyBox.checked && password);
  const ack = form.querySelector('[name="ack"]');
  if (!host) { toast('请填写机器人 IP。', { type: 'warn' }); return; }
  if (ack && !ack.checked) { toast('请先确认这是机器人当前地址。', { type: 'warn' }); return; }

  const session = ensureSession();
  const pending = state.pendingIntent;
  setConnectBusy(form, true);
  try {
    await connectRobot(session, { host, user, port, proxy, password, installKey });
    saveSettings({ sshUser: user, sshPort: port });
    state.pendingIntent = null;
    closeOverlay({ preservePending: true });
    renderAll();
    if (password && installKey) {
      toast(`SSH 已验证：${host}，已安装本机公钥，下次可免密连接。`, { type: 'ok', title: 'SSH 已验证' });
    } else if (password) {
      toast(`SSH 已验证：${host}。地址与临时密码只保存在本次会话内存。`, { type: 'ok', title: 'SSH 已验证' });
    } else {
      toast(`SSH 已验证：${host}。地址只保存在本次会话内存。`, { type: 'ok', title: 'SSH 已验证' });
    }
    if (pending) {
      await dispatchIntent(pending.intent, { userText: pending.userText || '' });
    }
  } catch (error) {
    toast(connectErrorText(error), { type: 'error', title: 'SSH 连接失败', timeout: 12000 });
  } finally {
    setConnectBusy(form, false);
  }
}

async function handleQuickConnect(form) {
  const data = new FormData(form);
  const host = String(data.get('host') || '').trim();
  if (!host) { toast('请填写机器人 IP。', { type: 'warn' }); return; }
  const session = ensureSession();
  setConnectBusy(form, true);
  try {
    await connectRobot(session, {
      host,
      user: state.settings.sshUser,
      port: state.settings.sshPort,
      proxy: ''
    });
    renderAll();
    toast(`SSH 已验证：${host}，开始只读自检。`, { type: 'ok', title: 'SSH 已验证' });
    await dispatchIntent(
      { kind: 'workflow', mode: 'selfcheck', requiresRobot: true },
      { userText: '只读自检' }
    );
  } catch (error) {
    toast(connectErrorText(error), { type: 'error', title: 'SSH 连接失败', timeout: 12000 });
  } finally {
    setConnectBusy(form, false);
  }
}

function handleSettingsSubmit(form) {
  const data = new FormData(form);
  saveSettings({
    theme: String(data.get('theme') || 'dark'),
    sshUser: String(data.get('sshUser') || 'lemon'),
    sshPort: Number(data.get('sshPort') || 22),
    concurrency: Number(data.get('concurrency') || 3)
  });
  closeOverlay({ preservePending: true });
  renderAll();
  toast('设置已保存。机器人 IP 不在本地偏好中。', { type: 'ok' });
}

export { handleConnectForm, handleQuickConnect, handleSettingsSubmit };
