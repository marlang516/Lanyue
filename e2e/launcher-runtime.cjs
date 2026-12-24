'use strict';

/** E2E 启动运行时：在真实 dist/main/index.js 之前加载，仅拦截原生文件对话框，按控制 JSON 文件返回值 */
const path = require('node:path');
const fs = require('node:fs');
const { dialog } = require('electron');

const CTRL_FILE = process.env.LANYUE_E2E_DIALOG_CTRL || '';
function readCtrl() {
  try {
    if (!CTRL_FILE || !fs.existsSync(CTRL_FILE)) return {};
    return JSON.parse(fs.readFileSync(CTRL_FILE, 'utf8')) || {};
  } catch (_e) {
    return {};
  }
}

dialog.showOpenDialog = async () => {
  const chosen = String(readCtrl().openDir || '');
  if (!chosen || chosen === '__CANCEL__') return { canceled: true, filePaths: [] };
  return { canceled: false, filePaths: [chosen] };
};

dialog.showSaveDialog = async () => {
  const target = String(readCtrl().saveFile || '');
  if (!target || target === '__CANCEL__') return { canceled: true, filePath: '' };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  return { canceled: false, filePath: target };
};

require(path.resolve(__dirname, '..', 'dist', 'main', 'index.js'));
