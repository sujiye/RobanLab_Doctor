'use strict';
/**
 * RobanLab Doctor Desktop
 *
 * Electron 只负责窗口、菜单和进程生命周期；诊断、门禁、API Key 与模型代理
 * 仍然在 client/server.js 的本地进程中运行，不在渲染进程里获得 Node 能力。
 */

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');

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

/**
 * 打包版把报告、知识库、标定与诊断产物放到用户数据目录；首次启动时从
 * 安装目录补齐种子文件。必须在 require client/server.js 之前设置环境变量。
 */
/**
 * Windows 内置 OpenSSH 与 Git for Windows 的 OpenSSH 在旧机器人上可能表现不同。
 * 优先使用用户已经验证过 SSH 的 Git OpenSSH；不存在时回退系统 PATH 的 ssh。
 * 可用 ROBAN_SSH_BIN 显式覆盖。
 */
function prepareSshBin() {
  if (process.env.ROBAN_SSH_BIN) return process.env.ROBAN_SSH_BIN;
  if (process.platform !== 'win32') return null;
  const candidates = [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'usr', 'bin', 'ssh.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Git', 'usr', 'bin', 'ssh.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'usr', 'bin', 'ssh.exe')
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found) process.env.ROBAN_SSH_BIN = found;
  return found;
}

function copyDirIfMissing(source, target) {
  // 避免在 Windows + Node 22 中文路径下使用 fs.cpSync 触发原生栈溢出（0xC0000409）。
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const srcPath = path.join(source, entry.name);
    const dstPath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyDirIfMissing(srcPath, dstPath);
    } else if (entry.isFile() && !fs.existsSync(dstPath)) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function prepareDataDir() {
  if (process.env.ROBAN_DATA_DIR) {
    const dataDir = path.resolve(process.env.ROBAN_DATA_DIR);
    fs.mkdirSync(dataDir, { recursive: true });
    return dataDir;
  }
  if (!app.isPackaged) return null;

  const dataDir = path.join(app.getPath('userData'), 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  for (const name of ['reports', 'calibration', 'diagnosis', 'kb']) {
    const source = path.join(__dirname, '..', name);
    const target = path.join(dataDir, name);
    if (!fs.existsSync(source)) continue;
    try {
      copyDirIfMissing(source, target);
    } catch (error) {
      console.warn(`[desktop] 无法初始化 ${name} 数据目录: ${error.message}`);
    }
  }
  process.env.ROBAN_DATA_DIR = dataDir;
  return dataDir;
}

function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  const fallback = { width: 1440, height: 960 };
  try {
    const saved = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    return {
      width: Math.max(1024, Number(saved.width) || fallback.width),
      height: Math.max(700, Number(saved.height) || fallback.height),
      x: Number.isInteger(saved.x) ? saved.x : undefined,
      y: Number.isInteger(saved.y) ? saved.y : undefined,
      maximized: saved.maximized === true
    };
  } catch (_) {
    return fallback;
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.getNormalBounds();
    fs.writeFileSync(windowStateFile(), JSON.stringify({
      ...bounds,
      maximized: mainWindow.isMaximized()
    }), 'utf8');
  } catch (_) { /* userData may be read-only; not fatal */ }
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

function external(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(parsed.toString()).catch(() => {});
    }
  } catch (_) { /* ignore malformed URLs */ }
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '重新载入', role: 'reload' },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    },
    {
      label: '查看',
      submenu: [
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
        ...(IS_DEV ? [{ type: 'separator' }, { label: '开发者工具', role: 'toggleDevTools' }] : [])
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '安全规则',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.executeJavaScript("location.hash = '#/safety'").catch(() => {});
            }
          }
        },
        {
          label: 'GitHub 仓库',
          click: () => external('https://github.com/sujiye/RobanLab_Doctor')
        },
        {
          label: '关于',
          click: () => {
            const options = {
              type: 'info',
              title: APP_NAME,
              message: APP_NAME,
              detail: [
                `版本 ${app.getVersion()}`,
                '本地诊断客户端 · Electron 外壳',
                '',
                '机器人连接、API Key 与模型请求都在本机 server.js 进程中；',
                '关闭窗口只会终止本地进程，不保证机器人停止。'
              ].join('\n'),
              buttons: ['好'],
              noLink: true
            };
            const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
            const promise = parent
              ? dialog.showMessageBox(parent, options)
              : dialog.showMessageBox(options);
            promise.catch(() => {});
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
    saveWindowState();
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
      buildMenu();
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
  saveWindowState();
});

app.on('will-quit', (event) => {
  if (!serverInfo || cleaningUp) return;
  event.preventDefault();
  shutdown().finally(() => {
    serverInfo = null;
    app.quit();
  });
});
