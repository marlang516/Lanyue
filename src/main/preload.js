const { contextBridge, ipcRenderer, webUtils } = require('electron');
// IPC 契约由主进程经 webPreferences.additionalArguments 序列化注入
// （见 src/shared/ipcContract.js buildContractArg）。sandbox preload 运行时
// 不能 require 应用相对路径，argv 是保持单一事实源的传递方式。
const logger = {
  warn: (...args) => console.warn('[揽乐][preload]', ...args),
};

const raw = process.argv.find(a => a.startsWith('--ipc-contract='));
if (!raw) {
  // 不静默降级为无白名单：宁可窗口明确报错也不暴露未校验的桥
  console.error('[揽乐][preload] 缺少 --ipc-contract 参数，musicAPI 不可用（检查主进程 additionalArguments 注入）');
}
const contract = raw ? JSON.parse(raw.slice('--ipc-contract='.length)) : { invoke: [], send: [], receive: [], methods: {}, events: {} };

// ── 白名单（派生，不再手工维护） ──────────────────────────────
const SAFE_CHANNELS_SEND    = new Set(contract.send);
const SAFE_CHANNELS_RECEIVE = new Set(contract.receive);
const SAFE_CHANNELS_INVOKE  = new Set(contract.invoke);

// ── 传输层信封解包 ────────────────────────────────────────────
// 主进程 register.js 把所有 invoke 结果包成 {envKey:1, ok, data|error}；
// 这里还原为迁移前的直连语义：ok → data（含历史遗留的 resolved {error}值），
// !ok → 抛错，让 ipcRenderer.invoke 的 Promise 拒绝，渲染层 try/catch 不变。
const ENV_KEY = contract.envKey || '__ipcEnv';
function unwrap(res) {
  if (res && typeof res === 'object' && res[ENV_KEY] === 1) {
    if (res.ok) return res.data;
    throw new Error(res.error || 'IPC 调用失败');
  }
  return res;
}

// ── 核心 musicAPI（渲染层 → 主进程的 IPC 桥）────────────
// 方向判定来自契约的 invoke 清单；不在其中且是 send 通道的走 ipcRenderer.send
// （send-only 通道走 invoke 会无人应答、Promise 永远 pending）。
function makeApiMethod(ipcChannel) {
  if (!SAFE_CHANNELS_INVOKE.has(ipcChannel) && SAFE_CHANNELS_SEND.has(ipcChannel)) {
    return (...args) => ipcRenderer.send(ipcChannel, ...args);
  }
  return (...args) => ipcRenderer.invoke(ipcChannel, ...args).then(unwrap);
}

/**
 * 固定通道也要过白名单：miniAPI / window* / version 曾直接调 ipcRenderer，
 * 绕过了「通道由契约派生」这条纪律（n-6）。这里统一收口，固定通道只是
 * 白名单里的普通成员，不再是例外。
 */
function guardedInvoke(channel, ...args) {
  if (!SAFE_CHANNELS_INVOKE.has(channel)) {
    logger.warn('[preload] 未授权的 IPC 通道:', channel);
    return Promise.reject(new Error(`未授权的 IPC 通道: ${channel}`));
  }
  return ipcRenderer.invoke(channel, ...args).then(unwrap);
}

function guardedSend(channel, ...args) {
  if (!SAFE_CHANNELS_SEND.has(channel)) {
    logger.warn('[preload] 未授权的 IPC 通道:', channel);
    return;
  }
  ipcRenderer.send(channel, ...args);
}

const _musicApiBase = {
  invoke: guardedInvoke,
  get version() { return guardedInvoke('get-version'); },
};

// 从 METHODS 批量生成调用方法（渲染层 camelCase → 契约通道）
for (const [name, channel] of Object.entries(contract.methods)) {
  _musicApiBase[name] = makeApiMethod(channel);
}

// 拖拽进窗口的 File → 本机绝对路径（Electron 32 起 File.path 被移除，
// 只能用 preload 里的 webUtils.getPathForFile）。无效对象返回空串。
_musicApiBase.getPathForFile = (file) => {
  try {
    const p = webUtils.getPathForFile(file);
    return typeof p === 'string' ? p : '';
  } catch (_e) {
    return '';
  }
};

// 从 EVENTS 批量生成订阅方法。返回值是退订函数：视图/模块销毁时调用它，
// 避免窗口重建或模块重复执行时监听器线性增长（2026-10-13 复审 P2-16）。
for (const [name, channel] of Object.entries(contract.events)) {
  _musicApiBase[name] = (cb) => {
    const handler = (_, d) => cb(d);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('musicAPI', _musicApiBase);

// ── ipcRenderer 桥（src/renderer/app/core/bridge.ts 的 invoke 直连通道使用）────────
contextBridge.exposeInMainWorld('ipcRenderer', {
  on(channel, callback) {
    if (!SAFE_CHANNELS_RECEIVE.has(channel)) return () => {};
    const handler = (_, data) => callback(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  invoke: guardedInvoke,
  send: guardedSend,
});

contextBridge.exposeInMainWorld('miniAPI', {
  send: guardedSend,
  on(channel, callback) {
    if (!SAFE_CHANNELS_RECEIVE.has(channel)) return () => {};
    const handler = (_, data) => callback(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  windowClose() { guardedSend('window-close'); },
  windowMinimize() { guardedSend('window-minimize'); },
  windowMaximize() { guardedSend('window-maximize'); },
  get version() { return guardedInvoke('get-version'); },
  getVersion() { return guardedInvoke('get-version'); },
});
