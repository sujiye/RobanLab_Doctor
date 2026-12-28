'use strict';

const path = require('path');
const { app } = require('electron');
const fs = require('fs');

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

function saveWindowState(mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.getNormalBounds();
    fs.writeFileSync(windowStateFile(), JSON.stringify({
      ...bounds,
      maximized: mainWindow.isMaximized()
    }), 'utf8');
  } catch (_) { /* userData may be read-only; not fatal */ }
}

module.exports = { loadWindowState, saveWindowState };
