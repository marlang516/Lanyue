/**
 * pref 键的双向对账 —— 白名单既不是垃圾场，也不是许愿单
 *
 * src/main/ipc/prefs.js 的头注释自己写着「键全集 = 主进程 prefs.get() 读取的键 ∪
 * 渲染层 getPref/setPref 使用的键」，可这行承诺历来只有一个方向有人看守
 * （test/prefs-whitelist.test.js 钉「渲染层会写的键必须在白名单」）。反方向没人管，
 * 白名单就只进不出，实测两类漂移同时存在：
 *
 *  A 幽灵键（能写成功、没有任何人读）：downloadQuality / autoPlay / showLyrics /
 *    miniPlayerAlwaysOnTop —— 四枚从 v2 首个提交（4d06dbc）就挂在白名单里，界面上
 *    从没长出过对应控件。set-pref 对它们返回 true，等于对调用方承诺「设置已保存」，
 *    而这件事永远不会发生；老备份里的这些键还会被导入重新装回 prefs.json。
 *  B 死旋钮（有人读、没人能写）：**曾经**是 subscriptionCheckIntervalHours —— 主进程
 *    每次算检查间隔都读它，但它不在白名单 ⇒ 渲染层任何写法都被拒，只有测试能直接塞进
 *    prefs。用户看到的就是「订阅永远每 6 小时查一次，想改改不了」。
 *    订阅功能连同「订阅新歌检查间隔」这一档已在阶段 1 整条删除，死旋钮随之消失：
 *    既没人读它，也没人能写它，它连白名单都不在。
 *
 * 本文件把两个方向同时钉住，并给扫描器配自测：扫描器一旦坏掉，这两枚钉会永远绿着，
 * 那比没有钉更糟。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('os');
const path = require('node:path');

const prefs = require('../src/utils/prefs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'musicdl-prefs189-'));
prefs.init(TMP);

const { ALLOWED_PREF_KEYS, READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');
const cloudSync = require('../src/main/ipc/cloudSync');

const ROOT = path.join(__dirname, '..');
const { readSettingsView, isSettingsViewPath } = require('./helpers/settingsViewSource.js');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');

test.after(() => {
  prefs.destroy();
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ── 扫描器 ─────────────────────────────────────────────

function read(rel) {
  // 设置视图已拆成多文件：读到 settings 相关路径时返回整视图（兼容层 + 子模块）源码
  if (isSettingsViewPath(rel)) return readSettingsView();
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

// 反向钉一律扫去掉注释后的代码：本文件要拿"删掉了哪些键"写进注释，连注释一起扫会被自己打红
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, ent.name);
    if (ent.isDirectory()) walk(rel, out);
    // 扫描面必须覆盖新渲染层：旧层（src/renderer/js）删除后，消费方大量搬到了
    // .ts/.vue 里（stores/*.ts、core/*.ts、views/*.vue），只扫 .js/.html/.json
    // 会把活键误判成幽灵键。
    else if (/\.(js|ts|vue|html|json)$/.test(ent.name)) out.push(rel);
  }
  return out;
}

/** 白名单声明字面量（它自己当然"引用"了每个键，必须摘掉再扫）
 *  两张表都要摘：只摘写侧的话，读侧声明本身就是每个读键的"消费方"，
 *  幽灵键永远抓不出来（这就是旧层删除后这枚钉一度空转的原因）。 */
const WHITELIST_DECL = /const (?:ALLOWED|READABLE)_PREF_KEYS = new Set\(\[[\s\S]*?\]\);/g;

/** 全仓可扫面：去掉注释的代码；prefs.js 额外去掉白名单声明本身 */
function codeBlobs() {
  const blobs = {};
  for (const rel of walk('src')) {
    let code = stripComments(read(rel));
    if (rel === 'src/main/ipc/prefs.js') code = code.replace(WHITELIST_DECL, '');
    blobs[rel] = code;
  }
  return blobs;
}

/** 白名单里没有任何消费方的键：k 在所有代码文件里都不再以带引号字面量出现。
 *  带引号才算 —— 渲染层那些 `downloadQuality: (q) => …` 是右键菜单的回调选项名，与 pref 无关。 */
function ghostKeys(keys, blobs = codeBlobs()) {
  return keys.filter((k) => !Object.values(blobs).some((code) => new RegExp(`['"]${k}['"]`).test(code)));
}

/** 主进程自己会写的键（不经 set-pref，故不必进白名单） */
function mainSelfWritten(blobs = codeBlobs()) {
  const out = new Set();
  for (const code of Object.values(blobs)) {
    for (const m of code.matchAll(/prefs\.set\(\s*'([A-Za-z0-9_]+)'/g)) out.add(m[1]);
  }
  return out;
}

/** 主进程/utils 用字面量读到的键 */
function mainReadKeys(blobs = codeBlobs()) {
  const out = new Set();
  for (const code of Object.values(blobs)) {
    for (const m of code.matchAll(/prefs\.get\(\s*'([A-Za-z0-9_]+)'/g)) out.add(m[1]);
  }
  return out;
}

/** 有人读、却没人能写的死旋钮：既不在 set-pref 白名单，主进程也不会自己写 */
function deadKnobs(blobs = codeBlobs()) {
  const selfWritten = mainSelfWritten(blobs);
  return [...mainReadKeys(blobs)].filter((k) => !ALLOWED_PREF_KEYS.has(k) && !selfWritten.has(k));
}

// ── 0. 扫描器自测（钉本身先证明自己会红）─────────────────

const GHOST4 = ['downloadQuality', 'autoPlay', 'showLyrics', 'miniPlayerAlwaysOnTop'];

test('扫描器自测：合成幽灵必被逮、真键不误逮、注释与无引号属性名不算消费方', () => {
  const blobs = {
    'a.js': `const t = 'theme'; prefs.get('afterQueueDone'); // 'autoPlay' 只在注释里
      const menu = { downloadQuality: (q) => q };`,
  };
  assert.deepEqual(ghostKeys(['theme', 'zzNoSuchPrefKey'], blobs), ['zzNoSuchPrefKey']);
  assert.deepEqual(ghostKeys(['autoPlay'], blobs), [], '注释里的字面量不能算消费方');
  assert.deepEqual(ghostKeys(['downloadQuality'], blobs), ['downloadQuality'],
    '无引号的对象属性名（右键菜单回调名）不是 pref 引用，不该把它当成消费方');
  // 真白名单里确有消费方的键，扫面必须认得（否则第 1 测会恒红在错的地方）。
  // 特意挑两枚「只在 .ts 里才有消费方」的键：旧层删除后活键大量搬进了 TS 源码，
  // 扫描面若不覆盖 .ts/.vue，这两枚会被误判成幽灵键 —— 这一条就是在钉这件事。
  assert.deepEqual(ghostKeys(['theme', 'saveDir', 'searchHistory', 'heartbeatEnabled',
    'crossfadeMs', 'singleSourceHandoff'], codeBlobs()), []);
});

test('扫描器自测：死旋钮判据既认自写键、也认白名单键，只留真空档', () => {
  const blobs = {
    'x.js': `prefs.get('userPlaylists'); prefs.set('userPlaylists', []);
             prefs.get('theme'); prefs.get('zzNeverWritten');`,
  };
  const dead = deadKnobs(blobs);
  assert.ok(dead.includes('zzNeverWritten'), '只读不写又不在白名单 = 死旋钮，必须被逮');
  assert.ok(!dead.includes('userPlaylists'), '主进程自写的键不该算死旋钮');
  assert.ok(!dead.includes('theme'), '白名单里的键有写入口，不该算死旋钮');
});

// ── 1. 两个方向的对账 ───────────────────────────────────

test('白名单里没有幽灵键：每个可写的 pref 键都有人读（头注释承诺的键全集）', () => {
  assert.deepEqual(ghostKeys([...ALLOWED_PREF_KEYS]), [],
    '这些键 set-pref 会回 true，却没有任何代码读它们 —— 要么补消费方，要么从白名单删掉');
});

test('没有死旋钮：主进程读的每个字面量键都有写入口', () => {
  assert.deepEqual(deadKnobs(), [],
    '这些键被 prefs.get 读着，却既不在 set-pref 白名单也不被主进程写入 —— 用户永远改不动它');
});

test('点名单：四枚幽灵键已从白名单删净（写了会成功、但永远不生效的假开关）', () => {
  for (const k of GHOST4) assert.ok(!ALLOWED_PREF_KEYS.has(k), `${k} 仍可写入，却无人读取`);
  const code = stripComments(read('src/main/ipc/prefs.js')).replace(WHITELIST_DECL, '');
  for (const k of GHOST4) {
    assert.ok(!new RegExp(`['"]${k}['"]`).test(code), `${k} 仍留在 prefs.js 的代码里`);
  }
});

// ── 1b. 旧渲染层删除后的幽灵键点名 ────────────────────────
// 旧层（src/renderer/js）整层删除后，下面这 18 枚键的唯一消费方随之消失：
// 它们若还留在白名单里，set-pref 会回 true，界面上却没有任何东西读它 ——
// 就是「假开关」，而且老备份里的残留值还会被导入流程装回来。
// 这里逐个点名钉住：谁也不许把它们悄悄加回来。
const GHOST_AFTER_LEGACY = [
  'afterQueueDone', 'autoCover', 'autoLyric', 'discoverLayout', 'dismissedSongs',
  'fadeInMs', 'fadeOutMs', 'firstDownloadCelebrated', 'lastSession', 'lyricFontSize',
  'lyricOverrides', 'lyricsVisible', 'playProgressMemory', 'playProgressMemoryMigrated',
  'playStats', 'qualityBySource', 'scheduledDownloads', 'welcomeSeen',
];

test('旧层删除后：18 枚幽灵键已从两张白名单里摘净', () => {
  for (const k of GHOST_AFTER_LEGACY) {
    assert.ok(!ALLOWED_PREF_KEYS.has(k), `${k} 仍可写入，却无人读取`);
    assert.ok(!READABLE_PREF_KEYS.has(k), `${k} 仍挂在可读面上`);
  }
  const code = stripComments(read('src/main/ipc/prefs.js')).replace(WHITELIST_DECL, '');
  for (const k of GHOST_AFTER_LEGACY) {
    assert.ok(!new RegExp(`['"]${k}['"]`).test(code), `${k} 仍留在 prefs.js 的代码里`);
  }
});

// ── 2. 幽灵键删掉后的边界：不能顺手把活键也删了 ──────────

test('活音质/播放键一枚不少：删幽灵不等于清库', () => {
  for (const k of ['quality', 'playbackRate', 'playerVolume', 'crossfadeMs', 'singleSourceHandoff',
    'eqBypass', 'clipboardWatch', 'heartbeatEnabled', 'recentlyPlayed', 'theme', 'language',
    'lyricOffset', 'coverParticles', 'spectrumAtmosphere']) {
    assert.ok(ALLOWED_PREF_KEYS.has(k), `${k} 是有消费方的真设置键，不该消失`);
  }
});

test('播放设置页与快捷音质控件共用 player.quality 状态', () => {
  const view = read('src/renderer/app/views/SettingsView.vue');
  for (const quality of ['standard', 'hq', 'lossless']) {
    assert.match(view, new RegExp(`player\\.quality === '${quality}'`),
      `${quality} 的设置按钮必须反映播放器当前档位`);
  }
  assert.doesNotMatch(view, /settings\.playQuality/,
    '独立的 settings.playQuality 会在播放条或搜索页改音质后显示旧值');
  const store = readSettingsStore();
  assert.doesNotMatch(store, /playQuality/,
    '设置 store 不应再维护播放器已有的音质状态副本');
});

test('导入侧真行为：老备份里的幽灵键不再被装回，正常键照旧通过', () => {
  const legacy = { theme: 'neon', autoPlay: true, showLyrics: true, downloadQuality: 'hq', miniPlayerAlwaysOnTop: true };
  const { kept, droppedDirs } = cloudSync.pickImportablePrefs(legacy);
  assert.equal(kept.theme, 'neon');
  assert.equal(droppedDirs, 0);
  for (const k of ['autoPlay', 'showLyrics', 'downloadQuality', 'miniPlayerAlwaysOnTop']) {
    assert.ok(!(k in kept), `${k} 已无消费方，备份里的残留值不该再装回 prefs.json`);
  }
});

// ── 3. 读侧白名单与写侧白名单的分工（2026-12 安全加固）──────
// 白名单原来只有一张：set-pref 的写侧。读侧（get-pref）曾经是
// `(_, key) => prefs.get(key)` —— 任意键都能读。于是「写不进来的键照样读得走」，
// 凭证键更会被解回明文递给渲染层。
// 现在两张表各管一头：写侧管「谁能改」，读侧管「谁能看」。

test('读白名单 ⊆ 写白名单：读得到的键也必须写得进去（否则是死旋钮）', () => {
  const { READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');
  const missing = [...READABLE_PREF_KEYS].filter((k) => !ALLOWED_PREF_KEYS.has(k)).sort();
  assert.deepEqual(missing, [], `这些键读得到却写不进去: ${missing.join(', ')}`);
});

test('读侧白名单独立于写侧：写白名单里的键不一定都该被读到', () => {
  const { READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');
  // 这两个键是主进程内部维护的（导入流程经 set 写），渲染层各有专用通道
  // （get-search-history / get-download-templates），通用读通道不必给它们开口子。
  for (const k of ['searchHistory', 'downloadTemplates']) {
    assert.ok(ALLOWED_PREF_KEYS.has(k), `${k} 应仍在写侧白名单里`);
    assert.ok(!READABLE_PREF_KEYS.has(k), `${k} 不该出现在通用读通道上`);
  }
});

test('凭证键（若将来新增）必须留在写侧白名单里（导入侧白名单两侧排除它的口径依赖这一点）', () => {
  // AI 音乐与大模型厂商被删后已无凭证键，这条钉暂时空跑；将来新增凭证键时它自动重新生效。
  for (const k of prefs.SECRET_KEYS) {
    assert.ok(ALLOWED_PREF_KEYS.has(k), `${k} 若不在写白名单里，导入侧的排除口径就断了`);
  }
});
