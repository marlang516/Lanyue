/**
 * 心动模式接线守卫
 *
 * 分两层：
 *   1. 纯逻辑（heartbeatPick.js）：去重 / 缺字段丢弃 / 瘦身白名单；
 *   2. 接线：契约 ↔ IPC 注册 ↔ 渲染层队尾钩子 ↔ 设置页开关 ↔ 语言包。
 *
 * 为什么要有第 2 层：心动模式的失败方式全是「静默不生效」——
 * 通道没注册、prefs 键没进设置表、i18n 缺键、player 队尾没接上，
 * 任一环漏了都不报错，只是永远不续播。这里让每环都有一条断言。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettingsStore } from './helpers/settingsStoreSource.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

test('契约：generate-heartbeat 已声明且导出 camelCase 方法', () => {
  const contract = read('src/shared/ipcContract.js');
  assert.match(contract, /'generate-heartbeat':\s*\{/, '通道必须写进 CHANNELS');
  assert.match(contract, /generateHeartbeat:\s*'generate-heartbeat'/, 'METHODS 必须导出渲染层方法');
  assert.match(contract, /currentSong:\s*t\.shape\(/, 'currentSong 用嵌套 shape 校验');
  assert.match(contract, /exclude:\s*t\.arr\(/, 'exclude 必须有数组上限');
});

test('契约：嵌套 shape 递归校验（非法嵌套必须被拒）', () => {
  const contract = read('src/shared/ipcContract.js');
  assert.match(contract, /case 'shape': return coerceShape\(spec, v\) === v;/, 'shapeFieldMatches 要递归支持 shape');
});

test('主进程：IPC 模块注册通道，装配根注入红心与网关', () => {
  const ipc = read('src/main/ipc/heartbeat.js');
  assert.match(ipc, /handle\('generate-heartbeat'/, '必须走 register.handle（契约校验 + 来源闸）');
  assert.match(ipc, /heartbeatEngine\.generate\(/, 'IPC 只做装配，算法在 utils/heartbeatEngine');

  const assembly = read('src/main/ipc/index.js');
  assert.match(assembly, /ipcHeartbeat\.register\(\{/, '装配根必须调用 heartbeat.register');
  assert.match(assembly, /ensureFavorites\(playlistInfra\.prefs\.loadUserPlaylists\(\)\)/, '红心种子必须来自同一份 prefs 适配器');
  assert.match(assembly, /gateway: require\('\.\.\/\.\.\/api\/recommendations'\)/, '网关复用 recommendations 单例');

  const main = read('src/main/index.js');
  assert.match(main, /require\('\.\/ipc\/heartbeat'\)/, 'main 必须加载 heartbeat 域模块');
  // 装配根的参数串以前是「ipcPlaylistAudit, ipcHeartbeat, createSubscriptions」——
  // 歌单语义运维（playlist-audit）与订阅两个域随功能整体删除后，只剩 ipcHeartbeat。
  // 这里钉的是「heartbeat 域模块确实被传进装配根」：少了它，心动模式就没人装配。
  const call = main.match(/registerAllIpc\(\{([\s\S]*?)\n\s*\}\);/);
  assert.ok(call, 'main 必须调 registerAllIpc');
  assert.match(call[1], /\bipcHeartbeat\b/, 'heartbeat 域模块必须传进 registerAllIpcHandlers');
});

// ── 渲染层接线（2026-12-04 迁到新层路径）────────────────────────
// 旧渲染层删除后，心动模式在新层仍是一条完整链路：
// 队尾钩子（stores/player.ts）→ 偏好键（stores/settings.ts）→ 设置页开关
// （views/SettingsView.vue）→ 语言包（core/lang/*.json）。
// 任何一环漏了都不报错，只是永远不续播 —— 这正是这条守卫要罩住的东西。

test('preload：事件订阅返回退订函数（窗口重建不累积监听器）', () => {
  const preload = read('src/main/preload.js');
  // 2026-10-13 复审 P2-16：订阅方法只 on 不退订的话，窗口重建一次就多一批监听器。
  assert.match(preload, /return \(\) => ipcRenderer\.removeListener\(channel, handler\)/,
    '订阅必须返回退订函数（窗口重建不累积监听器）');
});

test('渲染层：队尾钩子经 core/heartbeatPick 取歌，经契约通道问主进程要', () => {
  const player = read('src/renderer/app/stores/player.ts');
  assert.match(player, /from '\.\.\/core\/heartbeatPick'/, '取歌判据只能住在共享内核 core/heartbeatPick.ts');
  assert.match(player, /pickHeartbeatSongs\(/, '队尾追加必须用内核的去重判据');
  assert.match(player, /slimHeartbeatSong\(/, '发给主进程的曲目要瘦身');
  assert.match(player, /'generateHeartbeat'/, '相似歌只能问主进程要（渲染层不自己算）');
  assert.match(player, /HEARTBEAT_PREF_KEY = 'heartbeatEnabled'/, '开关键只有一个家');
});

test('设置页：心动模式开关写进同一个偏好键', () => {
  const settings = readSettingsStore();
  const view = read('src/renderer/app/views/SettingsView.vue');
  const prefs = read('src/shared/prefSchema.mjs');
  assert.match(settings, /changeHeartbeat/, '设置页动作必须走 store 的写手');
  assert.match(settings, /setPref\('heartbeatEnabled'/, '写的键就是队列读的那个键');
  assert.match(view, /changeHeartbeat/, '设置页要接上这个动作');
  assert.match(view, /settings\.heartbeatEnabled/, '开关的勾选态读同一个状态');
  assert.match(prefs, /heartbeatEnabled:/, '键必须在 set-pref 白名单里（漏了就是静默拒绝）');
});

test('语言包：心动模式词条中英齐备', () => {
  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  for (const k of ['settings.general.heartbeat', 'heartbeat.added']) {
    assert.ok(zh[k], 'zh 缺词条：' + k);
    assert.ok(en[k], 'en 缺词条：' + k);
  }
  assert.match(zh['heartbeat.added'], /\{n\}/, '追加条数用占位符，不许拼死在词条里');
  assert.match(en['heartbeat.added'], /\{n\}/, '占位符两侧必须同集合');
});






