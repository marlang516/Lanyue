'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '..');
const LOCAL_ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const ROOT_TMP_MAIN = path.join(ROOT, '.lanyue-e2e-main.cjs');
const CTRL_FILES = new WeakMap();

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-e2e-'));
  const userData = path.join(dir, 'userData');
  const musicDir = path.join(dir, 'music');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(musicDir, { recursive: true });
  return { root: dir, userData, musicDir };
}

/** 生成一段合法 16-bit 单声道 PCM WAV（正弦波），零外部二进制夹具，music-metadata 与 <audio> 均可读 */
function writeSineWav(filePath, freq = 440, seconds = 8, sampleRate = 22050) {
  const samples = Math.floor(sampleRate * seconds);
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.4 * 32767);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

/**
 * 启动真实 Electron 应用（Vite 构建出的 dist/main/index.js），在应用启动前装原生对话框拦截。
 * 根目录临时入口文件保证 app.getAppPath() === 仓库根（与 npm start 行为完全一致）。
 */
async function launchApp(reuse = null) {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'main', 'index.js'))) {
    throw new Error('缺少 dist/main/index.js —— 请先运行 npm run build');
  }
  if (!fs.existsSync(LOCAL_ELECTRON)) {
    throw new Error('E2E Electron 二进制不存在: ' + LOCAL_ELECTRON + '（请确认 electron postinstall 未跳过下载）');
  }
  fs.writeFileSync(ROOT_TMP_MAIN, "'use strict'; require('./e2e/launcher-runtime.cjs');\n", 'utf8');

  const sb = reuse || makeSandbox();
  const env = { ...process.env };
  // 宿主（如 Electron 桌面端 WorkBuddy）可能注入 ELECTRON_RUN_AS_NODE=1，必须剥掉让应用作为 GUI 跑
  delete env.ELECTRON_RUN_AS_NODE;
  const ctrlFile = path.join(sb.root, 'dialog-control.json');
  env.LANYUE_E2E_DIALOG_CTRL = ctrlFile;
  fs.writeFileSync(ctrlFile, '{}', 'utf8');

  const args = [
    ROOT_TMP_MAIN,
    `--user-data-dir=${sb.userData}`,
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--autoplay-policy=no-user-gesture-required',
  ];
  const electronApp = await electron.launch({
    executablePath: LOCAL_ELECTRON,
    args,
    cwd: ROOT,
    env,
    timeout: 60_000,
  });

  const page = await electronApp.firstWindow({ timeout: 45_000 });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String((err && err.message) || err)));

  CTRL_FILES.set(electronApp, ctrlFile);
  return {
    electronApp,
    page,
    sandbox: sb,
    pageErrors,
    async close() {
      try {
        await electronApp.close();
      } catch (_e) {
        try { electronApp.process().kill(); } catch (_e2) { /* ignore */ }
      }
    },
    cleanupSandbox() {
      try { fs.rmSync(sb.root, { recursive: true, force: true }); } catch (_e) { /* 尽力清理临时目录 */ }
    },
  };
}

/** 控制目录选择桩的返回值（空串/未设 = 用户取消），由 launcher-runtime 在调用时刻读取 */
function mockOpenDirectory(electronApp, dirPath) {
  const f = CTRL_FILES.get(electronApp);
  if (!f) throw new Error('mockOpenDirectory: 未找到该实例的控制文件');
  let cur = {}; try { cur = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_e) { /* 读旧控制文件失败时从空对象开始 */ }
  fs.writeFileSync(f, JSON.stringify({ ...cur, openDir: dirPath || '' }), 'utf8');
}

/** 控制保存对话框桩的返回值（空串/未设 = 用户取消） */
function mockSaveDialog(electronApp, filePath) {
  const f = CTRL_FILES.get(electronApp);
  if (!f) throw new Error('mockSaveDialog: 未找到该实例的控制文件');
  let cur = {}; try { cur = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_e) { /* 读旧控制文件失败时从空对象开始 */ }
  fs.writeFileSync(f, JSON.stringify({ ...cur, saveFile: filePath || '' }), 'utf8');
}

module.exports = { launchApp, makeSandbox, writeSineWav, mockOpenDirectory, mockSaveDialog };
