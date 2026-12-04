/**
 * prefs 白名单漂移守护
 *
 * set-pref 有键白名单（src/main/ipc/prefs.js，H9 防任意键注入），但白名单是手写的：
 * 渲染层新增一个偏好键却忘了登记时，写入会被主进程静默拒绝（只打一行 warn），
 * 表现就是「这个设置重启就失效」。 勘探一次就抓出 9 个这类键
 * （fadeInMs / perSourceConcurrency / maxAttempts / autoLyric / autoCover …）。
 * 本测试把「渲染层会写的键」扫出来跟白名单对账，从此这类漂移当场变红。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { ALLOWED_PREF_KEYS, READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');
const prefsUtils = require('../src/utils/prefs');

const RENDERER = path.join(__dirname, '../src/renderer');
// 设置视图已拆成多文件：GENERAL_PREFS 登记表住在 views/settings/general.js；
// 统一从聚合助手取「整视图」源码，避免测试焊死在某一个物理文件上。
const { readSettingsView } = require('./helpers/settingsViewSource.js');

/** 主进程内部维护、不经 set-pref 的键（与 quality.test.js 同口径） */
const MAIN_INTERNAL_KEYS = new Set(['userPlaylists', 'activeDownloadTemplate']);

function walkRendererSources(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkRendererSources(p, out);
    else if (/\.(js|ts|vue)$/.test(ent.name)) out.push(p);
  }
  return out;
}

/**
 * 旧设置页的 GENERAL_PREFS 登记表（键经 cfg.key 传入，扫不出调用点，单独并进来）。
 * 旧渲染层整层删除后，这张登记表已不存在（新设置页在 src/renderer/app/，
 * 走 stores/settings.ts 的字面量 getPref/setPref，已被上面的扫描覆盖）。
 * 登记表若将来回来，这段会自动把它并进来，所以这里只做「有就并、没有就跳过」。
 */
function addGeneralPrefsKeys(keys) {
  const block = readSettingsView().match(/const GENERAL_PREFS = \{[\s\S]*?\n\};/);
  if (!block) return;
  for (const m of block[0].matchAll(/key:\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
}

/** 渲染层实际会读写 prefs 的键：字面量访问 + 设置页 GENERAL_PREFS 登记表。 */
function rendererAccessedPrefKeys() {
  const keys = new Set();
  for (const file of walkRendererSources(RENDERER)) {
    const src = fs.readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    for (const m of src.matchAll(/api\.setPref\(\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\bsetPref\(\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\bgetPref\(\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
  }
  addGeneralPrefsKeys(keys);
  return keys;
}

test('渲染层读写的每个 pref 键都在 set-pref 白名单里（否则读不到或写入后重启失效）', () => {
  const missing = [...rendererAccessedPrefKeys()]
    .filter((k) => !ALLOWED_PREF_KEYS.has(k) && !MAIN_INTERNAL_KEYS.has(k))
    .sort();
  assert.deepEqual(missing, [], '这些键未进 prefs 白名单: ' + missing.join(', '));
});

test('曾经静默被拒的设置键都已落地（随旧层删掉的除外）', () => {
  // 7f134d4 当年补录的 9 枚键里，有 7 枚（淡入淡出、自动歌词/封面、
  // 「不感兴趣」清单、歌词显隐与逐曲偏移）只属于旧渲染层，随旧层删除而消失；
  // 另两枚由主进程读，继续留在写侧白名单里。
  for (const k of ['perSourceConcurrency', 'maxAttempts']) {
    assert.ok(ALLOWED_PREF_KEYS.has(k), `${k} 未进 ALLOWED_PREF_KEYS`);
  }
  // 旧层专属的 7 枚必须已经摘净：留着就是「写得进去、读不出来」的假开关
  for (const k of ['fadeInMs', 'fadeOutMs', 'autoLyric', 'autoCover',
    'dismissedSongs', 'lyricsVisible', 'lyricOverrides']) {
    assert.ok(!ALLOWED_PREF_KEYS.has(k), `${k} 随旧层删净后不该还在白名单里`);
  }
});

// ── 读侧白名单（get-pref）───────────────────────────────
// 写侧有白名单、读侧没有，等于「写不进来的键照样读得走」：被 XSS 的渲染层能读走
// 本机 prefs.json 里的任何一项（凭证键 aiMusicApiKey 更是解回明文）。
// 读侧白名单的键必须等于渲染层**真的读**的键：少一个 = 那个设置读不回来，
// 多一个 = 白给的面子（没人读，却把一个键挂在了可读面上）。
//
// 扫描器认两种形态：字面量调用点（getPref('theme')）与键常量
// （const X = 'theme' 后 getPref(X)）；设置页 GENERAL_PREFS 的键经 cfg.key 传入，
// 扫不出调用点，单独并进来。
function rendererReadPrefKeys() {
  const sources = walkRendererSources(RENDERER).map((f) => ({
    file: f,
    src: fs.readFileSync(f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1'),
  }));
  // 键常量表：名字 → 字面量值。只收含大写字母的标识符，避开 cfg/key 这类局部变量。
  const consts = new Map();
  for (const { src } of sources) {
    for (const m of src.matchAll(/(?:export\s+)?const\s+([A-Za-z0-9_]*[A-Z][A-Za-z0-9_]*)\s*=\s*'([A-Za-z0-9_]+)'/g)) {
      if (!consts.has(m[1])) consts.set(m[1], m[2]);
    }
  }
  const keys = new Set();
  for (const { src } of sources) {
    for (const m of src.matchAll(/\bgetPref\w*\(\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\bgetPref\w*\(\s*"([A-Za-z0-9_]+)"/g)) keys.add(m[1]);
    for (const m of src.matchAll(/callSafe(?:<[^>]*>)?\(\s*'getPref'\s*,\s*\[\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\bgetPref\w*\(\s*([A-Za-z0-9_]+)/g)) {
      const v = consts.get(m[1]);
      if (v) keys.add(v);
    }
  }
  addGeneralPrefsKeys(keys);
  return keys;
}

test('渲染层读的每个 pref 键都在读侧白名单里（读不到 = 那个设置读不回来）', () => {
  const missing = [...rendererReadPrefKeys()]
    .filter((k) => !READABLE_PREF_KEYS.has(k))
    .sort();
  assert.deepEqual(missing, [], '这些键渲染层在读，却不在 get-pref 读白名单里: ' + missing.join(', '));
});

test('读侧白名单里没有幽灵键（登记了却没人读 = 把键挂在了可读面上）', () => {
  const read = rendererReadPrefKeys();
  const ghosts = [...READABLE_PREF_KEYS]
    // 凭证键是另一类东西：渲染层不读它（走 ai-provider-config 的布尔），
    // 但它必须显式登记在册，见下面那条钉。
    .filter((k) => !prefsUtils.SECRET_KEYS.has(k))
    .filter((k) => !read.has(k))
    .sort();
  assert.deepEqual(ghosts, [], '这些键在读白名单里，却没有任何渲染层调用点: ' + ghosts.join(', '));
});

test('每个凭证键都必须在读白名单里显式登记（读到的只能是布尔，不是值）', () => {
  for (const k of prefsUtils.SECRET_KEYS) {
    assert.ok(READABLE_PREF_KEYS.has(k),
      `${k} 是凭证键却没登记进读白名单：要么显式登记（只回布尔），要么让它彻底读不到`);
  }
});

test('Base URL 不经通用偏好通道流动（渲染层只走 ai-provider-* 那两条通道）', () => {
  for (const file of walkRendererSources(RENDERER)) {
    const body = fs.readFileSync(file, 'utf8');
    assert.ok(!body.includes('aiProviderBaseUrl'),
      `${file} 仍在碰 aiProviderBaseUrl：基址只能经 ai-provider-save 写入（出网闸在那条通道后面）`);
  }
});
