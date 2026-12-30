/**
 * 全局快捷键可自定义 —— 白名单、默认态、去重与三侧对账
 *
 * 改造前的真实状态（src/main/index.js:388）：四枚媒体键写死在函数体里的字面量数组，
 * 设置页只有一枚「全局媒体键」总开关。用户能做的一切是「全用」或「全不用」：
 * 键盘没有媒体键的人（绝大多数笔记本）拿不到任何便利，想让 ⏯ 让位给别人的人只能整个关掉。
 *
 * 本文件钉住这个功能的四条不变量：
 *  A 判据只有一处：accelerator 白名单、目标清单、默认值、去重规则全在 src/shared/accelerators.js，
 *    主进程不再持有第二份（T9 直接查源码里不许再出现媒体键字面量）。
 *  B 升级不改变行为：默认映射逐字复现改造前那三枚绑定（T2）。
 *  C 白名单侧对齐：pref 键必须在 set-pref 白名单里，否则是只能读不能改的死旋钮。
 *  D 文案有键：新增的中文都走词典，zh/en 成对（T8）。
 *
 * 旧渲染层整层删除后撤掉的两侧（index.html 的下拉项 / settings.js 的 prefs 表）：
 * 新渲染层（app/）目前没有全局快捷键的自定义界面，这两条「渲染层侧」已无处可钉；
 * 主进程与 shared 判据之家的不变量不受影响，全部保留。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MODULE_REL = 'src/shared/accelerators.js';
const { readSettingsView, isSettingsViewPath } = require('./helpers/settingsViewSource.js');

function read(rel) {
  // 设置视图已拆成多文件：读到 settings 相关路径时返回整视图（兼容层 + 子模块）源码
  if (isSettingsViewPath(rel)) return readSettingsView();
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

function exists(rel) {
  try { return fs.statSync(path.join(ROOT, rel)).isFile(); } catch (_e) { return false; }
}

/** 去掉块注释与行注释：对账一律看真代码，注释里举的例子不许算数 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

/** 懒加载：模块不存在时给出的是「还没有这个文件」，而不是 require 抛栈把后面的钉一起吞掉 */
function acc() {
  assert.ok(exists(MODULE_REL), `缺模块 ${MODULE_REL}：全局快捷键的判据之家还没落地`);
  delete require.cache[require.resolve('../' + MODULE_REL)];
  return require('../' + MODULE_REL);
}

// ── A：模块形状 ────────────────────────────────────────

test(' 模块导出齐全（白名单/目标清单/归一/读绑定/默认 prefs）', () => {
  const m = acc();
  for (const name of ['ALLOWED_ACCELERATORS', 'UNBOUND', 'SHORTCUT_TARGETS',
    'normalizeAccelerator', 'readBindings', 'defaultShortcutPrefs']) {
    assert.ok(name in m, `未导出 ${name}`);
  }
  assert.ok(Array.isArray(m.ALLOWED_ACCELERATORS) && m.ALLOWED_ACCELERATORS.length >= 4);
  assert.strictEqual(m.UNBOUND, '', '未绑定必须用空串：它同时是 <option value=""> 的形状');
});

/** prefs.get 形态的取值器：主进程侧就是这个签名，测试用同一签名免得测两遍 */
function prefSource(map) {
  return (key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);
}

// ── B：升级即刻的行为等价 ──────────────────────────────

test(' 默认映射逐字复现改造前写死的那三枚媒体键', () => {
  const m = acc();
  // 全新安装：prefs 里什么都没有，取值器一律回 undefined
  const got = m.readBindings(() => undefined);
  assert.deepStrictEqual(got, [
    { accelerator: 'MediaPlayPause', id: 'playPause', channel: 'tray-toggle-play' },
    { accelerator: 'MediaPreviousTrack', id: 'prev', channel: 'tray-prev' },
    { accelerator: 'MediaNextTrack', id: 'next', channel: 'tray-next' },
  ], '默认态必须与升级前一模一样：用户没动过设置就不许感到行为变了（显示/隐藏窗口默认不抢键）');
});

test(' 每个目标的默认值都在白名单里（未绑定除外）', () => {
  const m = acc();
  const bad = m.SHORTCUT_TARGETS
    .filter((t) => t.default !== m.UNBOUND && !m.ALLOWED_ACCELERATORS.includes(t.default))
    .map((t) => `${t.id}=${t.default}`);
  assert.deepStrictEqual(bad, [], '默认值不在白名单 = 出厂即归一，界面与注册行为对不上：' + bad.join(', '));
});

test(' 默认 prefs 表每次都是新对象（防止调用方就地改坏出厂值）', () => {
  const m = acc();
  const a = m.defaultShortcutPrefs();
  a[m.SHORTCUT_TARGETS[0].prefKey] = 'Ctrl+Alt+Space';
  assert.notStrictEqual(m.defaultShortcutPrefs(), a, 'defaultShortcutPrefs 返回了同一个对象');
  assert.ok(m.SHORTCUT_TARGETS.every((t) => t.prefKey in m.defaultShortcutPrefs()));
});

// ── 归一：外部数据（备份导入/手改 prefs.json）不得越界 ──

test(' 归一只放行白名单与未绑定，其余回落该目标默认值', () => {
  const m = acc();
  assert.strictEqual(m.normalizeAccelerator('Ctrl+Alt+Space', 'MediaPlayPause'), 'Ctrl+Alt+Space');
  assert.strictEqual(m.normalizeAccelerator(m.UNBOUND, 'MediaPlayPause'), m.UNBOUND,
    '主动解绑是合法意图，不能被回落成默认键盖掉');
  for (const junk of [undefined, null, 0, {}, [], 'MediaPlayPause ', 'mediaplaypause', 'Ctrl+Alt+', '  ']) {
    assert.strictEqual(m.normalizeAccelerator(junk, 'MediaNextTrack'), 'MediaNextTrack',
      '垃圾值 ' + JSON.stringify(junk) + ' 应回落默认：不能把用户的其它键抢掉');
  }
});

test(' 一枚键只能有一个动作：按目标清单顺序先到先得', () => {
  const m = acc();
  const [playPause, prev, next] = m.SHORTCUT_TARGETS;
  const prefs = m.defaultShortcutPrefs();
  // 把「上一首」「下一首」都指向同一枚键：只有清单里靠前的那个拿得到
  prefs[prev.prefKey] = 'Ctrl+Alt+Space';
  prefs[next.prefKey] = 'Ctrl+Alt+Space';
  const got = m.readBindings(prefSource(prefs));
  const dupes = got.filter((b) => b.accelerator === 'Ctrl+Alt+Space');
  assert.strictEqual(dupes.length, 1, '同一 accelerator 注册两次：Electron 会把第二次的回调静默吞掉');
  assert.strictEqual(dupes[0].id, prev.id);
  assert.ok(got.some((b) => b.id === playPause.id));
});

test(' 解绑与垃圾值混合输入不崩、顺序稳定', () => {
  const m = acc();
  const prefs = { [m.SHORTCUT_TARGETS[0].prefKey]: m.UNBOUND, [m.SHORTCUT_TARGETS[2].prefKey]: 42 };
  const got = m.readBindings(prefSource(prefs));
  assert.deepStrictEqual(got.map((b) => b.id), ['prev', 'next'],
    'playPause 被解绑应缺席；next 拿到垃圾值应回落默认键后仍在场');
});

// ── C：三侧对账 ────────────────────────────────────────

test(' 四个 pref 键都在 set-pref 白名单里（否则是只能读不能改的死旋钮）', () => {
  const m = acc();
  const { ALLOWED_PREF_KEYS } = require('../src/main/ipc/prefs');
  const bad = m.SHORTCUT_TARGETS.filter((t) => !ALLOWED_PREF_KEYS.has(t.prefKey)).map((t) => t.prefKey);
  assert.deepStrictEqual(bad, [], '这些键渲染层写不进去：' + bad.join(', '));
});

// ── D：判据之家唯一 ────────────────────────────────────

test(' 主进程不再自带第二份媒体键清单', () => {
  const m = acc();
  // 快捷键实现已从 index.js 抽到 main/globalShortcuts.js；判据之家 / 白名单
  // 不重复的约束随之钉在新模块上（主进程源码改走 shared 判据之家）。
  const code = stripComments(read('src/main/globalShortcuts.js'));
  assert.ok(/require\('\.\.\/shared\/accelerators'\)/.test(code),
    '全局快捷键模块没有走 shared 判据之家');
  const leaked = m.ALLOWED_ACCELERATORS.filter((a) => code.includes(`'${a}'`));
  assert.deepStrictEqual(leaked, [],
    '这些 accelerator 字面量又回到主进程源码了（改一处漏一处的老毛病）：' + leaked.join(', '));
});

// 旧层的「快捷键设置页」随旧层整层删掉了，新层没有这个界面 ——
// 那些词条留在语言包里就是死条目（阶段 2 的语言包守卫会把死条目判红）。
// 这里改成盯两件事：包里不再有快捷键死条目；语言包两侧始终成对。
test(' 快捷键词条不留死条目；语言包两侧始终成对（唯一事实来源）', () => {
  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  const keys = Object.keys(zh).filter((k) => /^settings\.general\.shortcut/.test(k) || k === 'settings.general.globalShortcuts');
  assert.deepStrictEqual(keys, [], '新层没有快捷键设置页，语言包里的快捷键词条是死条目：' + keys.join(', '));
  const missing = Object.keys(zh).filter((k) => typeof en[k] !== 'string' || en[k].length === 0);
  assert.deepStrictEqual(missing, [], 'en 缺这些词条：' + missing.join(', '));
  const extra = Object.keys(en).filter((k) => !(k in zh));
  assert.deepStrictEqual(extra, [], 'en 多出这些词条：' + extra.join(', '));
});

test(' 显示/隐藏窗口是主进程内动作，不借道新 IPC 通道', () => {
  const m = acc();
  const showHide = m.SHORTCUT_TARGETS.find((t) => t.id === 'showHide');
  assert.strictEqual(showHide.channel, null, 'showHide 不该有通道：它是主进程自己的窗口动作');
  const { CHANNELS } = require('../src/shared/ipcContract');
  const names = Object.keys(CHANNELS);
  const before = names.filter((c) => /shortcut/i.test(c));
  assert.deepStrictEqual(before, ['set-global-shortcuts'],
    '快捷键相关通道必须仍只有那一条既有的：' + before.join(', '));
});

// ── E：Windows 上媒体键让给 SMTC ─────────────────────────

test(' registerableBindings：Windows 跳过媒体键交给 SMTC，其它平台原样保留', () => {
  const m = acc();
  const all = m.readBindings(() => undefined);
  const win = m.registerableBindings(all, 'win32');
  assert.deepStrictEqual(win, [], 'Windows 上默认三枚媒体键应全部跳过：globalShortcut 会截断 SMTC 原生路由');
  assert.deepStrictEqual(m.registerableBindings(all, 'linux'), all, '非 Windows 维持原样');
  assert.deepStrictEqual(m.registerableBindings(all, 'darwin'), all, '非 Windows 维持原样');

  // 用户改绑成 Ctrl+Alt 组合时，Windows 上仍要注册
  const prefs = m.defaultShortcutPrefs();
  prefs[m.SHORTCUT_TARGETS[0].prefKey] = 'Ctrl+Alt+Space';
  const mixed = m.readBindings(prefSource(prefs));
  const winMixed = m.registerableBindings(mixed, 'win32');
  assert.deepStrictEqual(winMixed, [{ accelerator: 'Ctrl+Alt+Space', id: 'playPause', channel: 'tray-toggle-play' }],
    'Windows 只跳过媒体键，Ctrl+Alt 自定义键不受影响');
});
