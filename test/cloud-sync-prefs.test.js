/**
 * 云同步可导入键 ⊆ set-pref 白名单（跨切面的一条不变量）
 *
 * 为什么它独立成一个文件：
 *   它原来住在 test/quality.test.js —— 那个文件整体测的是**旧渲染层**的
 *   分平台音质（src/renderer/js/quality.js），随旧渲染层整层删除而下线。
 *   但这一条不是音质的：它断言「备份里能出现的每个用户键，都过得去
 *   set-pref 白名单」，而 set-pref 对未列出的键是**静默拒绝**（只记一行日志）。
 *   最坑的表现正是「设置页写了、主进程不落盘、界面还显示成功」。
 *
 *   它看着像恒真式：IMPORTABLE_PREF_KEYS 是从 ALLOWED_PREF_KEYS 派生的。
 *   恒真不是因为这条没意义，而是因为**曾经** cloudSync.js 手抄过一份字面量清单，
 *   每加一个设置键就漂移一次（备份里明明存着「换源排除平台 / 歌词逐曲覆写 / 倍速」，
 *   导入时被静默丢弃，换机恢复完用户只看到"设置少了一半"）。
 *   这条钉就是防那份手抄清单回来的。
 *
 * 口径：主进程内部维护、不经 set-pref 的数据键（歌单 / 下载模板）不算漂移。
 */
const test = require('node:test');
const assert = require('node:assert');

const prefsMod = require('../src/main/ipc/prefs');
const cloudSyncMod = require('../src/main/ipc/cloudSync');
const { ALLOWED_PREF_KEYS } = prefsMod;
const { IMPORTABLE_PREF_KEYS } = cloudSyncMod;

/** 主进程内部维护的数据键：云同步单独收集/回写，不走 set-pref，故不必进白名单 */
const MAIN_INTERNAL_KEYS = new Set(['userPlaylists', 'activeDownloadTemplate']);

test('云同步可导入键 ⊆ prefs 白名单 ∪ 主进程内部键（防静默拒绝）', () => {
  const missing = [];
  for (const key of IMPORTABLE_PREF_KEYS) {
    if (!ALLOWED_PREF_KEYS.has(key) && !MAIN_INTERNAL_KEYS.has(key)) missing.push(key);
  }
  assert.deepEqual(missing, [], '这些键能导入却过不了 set-pref 白名单，渲染层写入会被静默丢弃: ' + missing.join(', '));
});
