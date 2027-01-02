/**
 * 下载目录（saveDir）偏好 —— 新渲染层侧的接线
 *
 * 旧渲染层整层删除后，原来那套「侧栏 vs 设置页」的位置钉（index.html 的
 * #saveDirText、styles/layout.css 的 .save-dir 规则）随之消失 —— 那些结构
 * 只存在于旧层，钉它们等于钉一个已经不在的结构。
 *
 * 现在这条偏好只有一个家：app/stores/settings.ts（读写都走 core/prefs），
 * 界面只在设置页显示，开目录按钮走 app/stores/ui.ts。
 * 保留的钉是「键名与写手」：键名仍叫 saveDir（主进程按这个名字认），
 * 写手只有一处 —— 出现第二个写手就会出现「改了不生效」的分裂。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');

const SETTINGS = readSettingsStore();
const UI = read('src/renderer/app/stores/ui.ts');
const VIEW = read('src/renderer/app/views/SettingsView.vue');

test('saveDir 偏好只有一个写手（多处写 = 改了不生效）', () => {
  const writers = [...SETTINGS.matchAll(/setPref\(\s*'saveDir'/g)].length;
  assert.strictEqual(writers, 1, `saveDir 的写点应恰好 1 处，实际 ${writers}`);
});

test('设置页读同一个 saveDir 键并显示路径', () => {
  assert.match(SETTINGS, /getPref(?:String)?\('saveDir'/, '设置 store 必须读同一个 saveDir 键');
  assert.match(VIEW, /settings\.saveDir/, '设置页必须显示 settings.saveDir');
});

test('「打开当前下载目录」读的是同一个键（不是另存一份路径）', () => {
  assert.match(UI, /getPref(?:String)?\('saveDir'/, '打开目录前必须先读 saveDir');
});
