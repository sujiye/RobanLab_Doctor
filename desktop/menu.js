'use strict';

const { app, Menu, dialog, shell } = require('electron');

function external(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(parsed.toString()).catch(() => {});
    }
  } catch (_) { /* ignore malformed URLs */ }
}

function buildMenu({ appName: APP_NAME, isDev: IS_DEV, currentWindow }) {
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
            const mainWindow = currentWindow();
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
            const mainWindow = currentWindow();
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

module.exports = { external, buildMenu };
