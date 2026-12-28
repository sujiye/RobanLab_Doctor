import { api } from '../api.js';
import { setRobot } from '../store.js';

/* ---------------------------- server session --------------------------- */

function robotKeyOf(robot) {
  if (!robot) return null;
  return [robot.host, robot.user || 'lemon', robot.port || 22, robot.proxy || ''].join('|');
}

async function validateServerSession(session) {
  if (!session || !session.serverId) return;
  try {
    const payload = await api.getSession(session.serverId);
    const server = payload && payload.session ? payload.session : null;
    if (!server) {
      session.serverId = null;
      session.serverRobotKey = null;
      return;
    }
    const robot = session.robot;
    const serverRobot = server.robot || null;
    if (robot && (!serverRobot || serverRobot.host !== robot.host || serverRobot.port !== robot.port)) {
      session.serverRobotKey = null;
    }
  } catch (error) {
    if (error && error.status === 404) {
      // 服务端重启或空闲过期后内存会话已清空；下次请求前重建，避免旧 id 让工具拿不到机器人上下文。
      session.serverId = null;
      session.serverRobotKey = null;
    }
    // 校验本身网络失败时不强制重建，保留原 id 让实际请求返回真实错误。
  }
}

async function ensureServerSession(session) {
  await validateServerSession(session);
  if (!session.serverId) {
    const created = await api.createSession(session.title);
    session.serverId = created.session.id;
    session.serverRobotKey = null;
  }
  if (session.robot) {
    const key = robotKeyOf(session.robot);
    if (session.serverRobotKey !== key) {
      await api.connect({
        sessionId: session.serverId,
        host: session.robot.host,
        user: session.robot.user,
        port: session.robot.port,
        proxy: session.robot.proxy || ''
      });
      session.serverRobotKey = key;
    }
  } else if (session.serverRobotKey) {
    try {
      await api.disconnect(session.serverId);
    } catch (_) { /* ignore */ }
    session.serverRobotKey = null;
  }
  return session.serverId;
}

async function connectRobot(session, data) {
  if (!session.serverId) {
    const created = await api.createSession(session.title);
    session.serverId = created.session.id;
    session.serverRobotKey = null;
  }
  const connected = await api.connect({
    sessionId: session.serverId,
    host: data.host,
    user: data.user,
    port: data.port,
    proxy: data.proxy || ''
  });
  const applied = connected && connected.session && connected.session.robot
    ? connected.session.robot
    : data;
  session.serverRobotKey = robotKeyOf(applied);
  setRobot(session, applied);
  return applied;
}

function setConnectBusy(form, busy) {
  if (!form) return;
  const submit = form.querySelector('button[type="submit"]')
    || (form.id ? document.querySelector(`button[form="${CSS.escape(form.id)}"]`) : null);
  if (!submit) return;
  if (busy) {
    submit.dataset.originalHtml = submit.innerHTML;
    submit.disabled = true;
    submit.textContent = '连接中…';
  } else {
    submit.disabled = false;
    if (submit.dataset.originalHtml) {
      submit.innerHTML = submit.dataset.originalHtml;
      delete submit.dataset.originalHtml;
    }
  }
}

function connectErrorText(error) {
  const tail = error && error.data && Array.isArray(error.data.stderrTail)
    ? error.data.stderrTail.filter(Boolean).join(' / ')
    : '';
  return tail ? `${error.message}（${tail}）` : (error.message || 'SSH 连接失败');
}

export {
  ensureServerSession, validateServerSession, connectRobot, setConnectBusy,
  connectErrorText
};
