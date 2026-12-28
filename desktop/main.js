'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { prepareDataDir, prepareSshBin } = require('./workspace.js');
const { loadWindowState, saveWindowState } = require('./window-state.js');
const { external, buildMenu } = require('./menu.js');

/**
 * RobanLab Doctor Desktop
 *
 * Electron 只负责窗口、菜单和进程生命周期；诊断、门禁、API Key 与模型代理
 * 仍然在 client/server.js 的本地进程中运行，不在渲染进程里获得 Node 能力。
 */

const APP_NAME = 'RobanLab Doctor';
const IS_DEV = !app.isPackaged;
const ICON = path.join(__dirname, 'assets', 'icon.png');

let mainWindow = null;
let serverInfo = null;
let serverModule = null;
let confirmedQuit = false;
let cleaningUp = false;

app.setName(APP_NAME);

function server() {
  if (!serverModule) {
    serverModule = require(path.join(__dirname, '..', 'client', 'server.js'));
  }
  return serverModule;
}
function localOrigin() {
  if (!serverInfo) return null;
  try { return new URL(serverInfo.url).origin; } catch (_) { return null; }
}

function isLocalUrl(url) {
  const origin = localOrigin();
  if (!origin) return false;
  try { return new URL(url).origin === origin; } catch (_) { return false; }
}

function activeRunWarning() {
  if (!serverInfo) return null;
  try {
    return server().runtimeStatus().activeRun;
  } catch (_) {
    return null;
  }
}

function confirmExit() {
  const run = activeRunWarning();
  if (!run) return true;
  const options = {
    type: 'warning',
    title: '仍有机器人任务在运行',
    message: '当前有任务在本地运行，确定退出客户端？',
    detail: [
      `任务：${run.label || '机器人任务'}`,
      '',
      '退出客户端只会终止本地进程，不等于机器人停止。',
      '机器人端已经排队的指令可能继续执行；如涉及运动，请先使用现场硬件急停或断电。'
    ].join('\n'),
    buttons: ['取消', '仍然退出'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  try {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const choice = parent
      ? dialog.showMessageBoxSync(parent, options)
      : dialog.showMessageBoxSync(options);
    return choice === 1;
  } catch (error) {
    console.error('[desktop] 退出警告无法显示，已取消退出：', error.message);
    return false;
  }
}

async function createWindow() {
  confirmedQuit = false;
  const dataDir = prepareDataDir();
  if (IS_DEV) console.log(`[desktop] data: ${dataDir || path.join(__dirname, '..')}`);
  serverInfo = await server().startServer({ port: 0, host: '127.0.0.1', quiet: true });
  if (IS_DEV) console.log(`[desktop] local server: ${serverInfo.url}`);

  const state = loadWindowState();
  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    title: APP_NAME,
    backgroundColor: '#f2f2ec',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    autoHideMenuBar: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: IS_DEV
    }
  });

  if (state.maximized) mainWindow.maximize();

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!isLocalUrl(url)) external(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isLocalUrl(url)) return;
    event.preventDefault();
    external(url);
  });

  // 本地工具不需要摄像头/麦克风/定位等浏览器权限。
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  mainWindow.on('close', (event) => {
    if (confirmedQuit) return;
    if (!confirmExit()) {
      event.preventDefault();
      return;
    }
    confirmedQuit = true;
    saveWindowState(mainWindow);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(serverInfo.url);
}

async function shutdown() {
  if (cleaningUp) return;
  cleaningUp = true;
  try { await server().stopServer(); } catch (_) { /* ignore */ }
  serverInfo = null;
  cleaningUp = false;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady()
    .then(async () => {
      buildMenu({ appName: APP_NAME, isDev: IS_DEV, currentWindow: () => mainWindow });
      const sshBin = prepareSshBin();
      if (IS_DEV) console.log(`[desktop] ssh: ${sshBin || 'system PATH'}`);
      await createWindow();
    })
    .catch((error) => {
      dialog.showErrorBox('无法启动 RobanLab Doctor', error && error.message ? error.message : String(error));
      app.quit();
    });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow().catch((error) => {
      dialog.showErrorBox('无法重新打开窗口', error && error.message ? error.message : String(error));
      app.quit();
    });
  }
});

app.on('before-quit', (event) => {
  if (confirmedQuit) return;
  if (!confirmExit()) {
    event.preventDefault();
    return;
  }
  confirmedQuit = true;
  saveWindowState(mainWindow);
});

app.on('will-quit', (event) => {
  if (!serverInfo || cleaningUp) return;
  event.preventDefault();
  shutdown().finally(() => {
    serverInfo = null;
    app.quit();
  });
});
