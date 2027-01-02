'use strict';

/**
 * FR-C3：beta opt-in 更新通道 + 回滚 SOP 的验收守卫
 *
 * 验收要求拆成三层：
 *   1. `[自]` autoUpdater 配置封装单测：开关开/关与降级保护
 *      —— src/main/updateChannel.js 的纯函数 + 经 IPC 处理器落到 autoUpdater 的真实接线；
 *   2. `[自]` 「开启开关的实例检测到 beta、默认实例检测不到」的行为验证：
 *      不靠 mock 假版本比较逻辑，而是直接驱动 electron-updater 真实的 GitHubProvider
 *      （离线注入假 executor 提供 releases.atom / latest / latest.yml），
 *      再用真实的 AppUpdater.prototype.isUpdateAvailable 做版本判定；
 *   3. 文档/UI/白名单/发版流水线的漂移守护：中文提示语含「不会自动降级安装」、
 *      偏好键在读写白名单且属于可携偏好（随备份往返）、RELEASING.md 有灰度节奏
 *      与撤回 SOP（明确 electron-updater 不支持远程卸载）、release.yml 仍按版本
 *      形态判 prerelease。
 *
 * 边界（如实记录）：仓库当前没有已发布的真实 beta tag，因此「用真实 beta tag 跑
 * 两个实例」这一条 `[复]` 验收尚未在真机执行；本文件用发版流水线同构的
 * atom + latest.yml 资产布局做离线等价验证，真实 beta 发布后应按 docs/RELEASING.md
 * 的节奏补一次真机验证。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

// semver 必须取 electron-updater 自己依赖的那一份：AppUpdater.isUpdateAvailable 会用
// 这份 semver 重新 parse updateInfo.version 再和 currentVersion（SemVer 实例）比较，
// 顶层 hoisted 的另一份 semver 传进去会被判成 "Got type object"。
const semver = require(require.resolve('semver', {
  paths: [path.dirname(require.resolve('electron-updater'))],
}));

// 真实 electron-updater 组件（在拦截 Module._load 之前加载，拿到的必须是真库）
const { GitHubProvider } = require('electron-updater/out/providers/GitHubProvider');
const { AppUpdater } = require('electron-updater/out/AppUpdater');
const { HttpError } = require('builder-util-runtime');

const { BETA_PREF_KEY, isPrereleaseVersion, resolveUpdateChannel, applyUpdateChannel } =
  require('../src/main/updateChannel');

// ── 1. 纯函数：开关开/关与降级保护 ─────────────────────────

test('默认（开关关）：allowPrerelease=false，稳定通道永不放行预发布', () => {
  for (const currentVersion of ['1.2.1', '1.2.2-beta.1', '']) {
    const s = resolveUpdateChannel({ betaOptIn: false, currentVersion });
    assert.equal(s.beta, false);
    assert.equal(s.allowPrerelease, false, `关开关必须 allowPrerelease=false（current=${currentVersion}）`);
    assert.equal(s.allowDowngrade, false);
  }
});

test('开关开：allowPrerelease=true，但 allowDowngrade 仍恒为 false', () => {
  const s = resolveUpdateChannel({ betaOptIn: true, currentVersion: '1.2.1' });
  assert.equal(s.beta, true);
  assert.equal(s.allowPrerelease, true);
  assert.equal(s.allowDowngrade, false, '允许预发布 ≠ 允许降级：降级保护不可顺手打开');
});

test('脏入参不炸：undefined / null / 非对象按关闭处理', () => {
  for (const bad of [undefined, null, 0, 'x', {}]) {
    const s = resolveUpdateChannel(bad);
    assert.equal(s.allowPrerelease, false);
    assert.equal(s.allowDowngrade, false);
  }
});

test('预发布版本形态判定：beta/rc 认，稳定/垃圾不认', () => {
  for (const v of ['1.2.2-beta.1', 'v1.3.0-beta.12', '1.2.2-rc.1', '1.2.2-alpha.1+build5']) {
    assert.equal(isPrereleaseVersion(v), true, `${v} 应判为预发布`);
  }
  for (const v of ['1.2.2', 'v1.2.14', '', null, undefined, 'not-a-version', '1.2', '1.2.2.3']) {
    assert.equal(isPrereleaseVersion(v), false, `${String(v)} 不应判为预发布`);
  }
});

test('applyUpdateChannel：把状态写到 autoUpdater 实例上，返回状态', () => {
  const fake = { allowPrerelease: true, allowDowngrade: true };
  const off = applyUpdateChannel(fake, { betaOptIn: false, currentVersion: '1.2.2-beta.1' });
  assert.equal(fake.allowPrerelease, false);
  assert.equal(fake.allowDowngrade, false, '关开关时把可能被置 true 的 allowDowngrade 纠回 false');
  assert.equal(off.currentIsPrerelease, true);

  const on = applyUpdateChannel(fake, { betaOptIn: true, currentVersion: '1.2.2-beta.1' });
  assert.equal(fake.allowPrerelease, true);
  assert.equal(fake.allowDowngrade, false);
  assert.equal(on.beta, true);
});

// ── 2. 真实 provider 行为：开关开的实例检测到 beta，默认实例检测不到 ──

const OWNER = 'lan-yue-test';
const REPO = 'Lanyue';
const BASE = `https://github.com/${OWNER}/${REPO}/releases`;

function atomFeed(tags) {
  const entries = tags.map((tag) => [
    '  <entry>',
    `    <title>揽乐 ${tag}</title>`,
    `    <link rel="alternate" type="text/html" href="https://github.com/${OWNER}/${REPO}/releases/tag/${tag}"/>`,
    '    <content>notes</content>',
    '  </entry>',
  ].join('\n')).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n${entries}\n</feed>`;
}

function ymlFor(version) {
  // 与 release.yml + build/config.cjs 的产物同构：publish.channel 保持默认 latest，
  // 因此预发布 Release 里的元数据文件名也是 latest.yml（GitHubProvider 在 beta.yml
  // 404 时会按 allowPrerelease=true 回退读 latest.yml）。
  return [
    `version: ${version}`,
    'files:',
    `  - url: Lanyue-Setup-${version}.exe`,
    '    sha512: AAAA',
    '    size: 1',
    `path: Lanyue-Setup-${version}.exe`,
    'sha512: AAAA',
    "releaseDate: '2026-12-26T00:00:00.000Z'",
    '',
  ].join('\n');
}

/** 模拟 GitHub Releases：atom 第一条是刚发布的 beta 预发布，latest API 跳过它 */
function makeGithubRoutes() {
  return {
    [`${BASE}.atom`]: atomFeed(['v1.2.2-beta.1', 'v1.2.1']),
    [`${BASE}/latest`]: JSON.stringify({ tag_name: 'v1.2.1' }),
    [`${BASE}/download/v1.2.2-beta.1/latest.yml`]: ymlFor('1.2.2-beta.1'),
    [`${BASE}/download/v1.2.1/latest.yml`]: ymlFor('1.2.1'),
  };
}

function makeExecutor(routes) {
  return {
    requests: [],
    async request(options) {
      const key = `${options.protocol}//${options.hostname}${options.path}`;
      this.requests.push(key);
      const hit = routes[key];
      if (typeof hit === 'string') return hit;
      if (hit === 404 || hit === undefined) throw new HttpError(404);
      throw new Error(`unexpected status for ${key}`);
    },
  };
}

/**
 * 驱动真实的 electron-updater GitHubProvider + isUpdateAvailable 判定。
 * @param {{ currentVersion: string, betaOptIn: boolean, allowDowngradeOverride?: boolean }} opts
 */
async function checkAgainstFakeGithub(opts) {
  // 继承 AppUpdater.prototype：isUpdateSupported / isUserWithinRollout 是原型上的
  // getter（读 _isUpdateSupported / _isUserWithinRollout），isUpdateAvailable 也是
  // 真实原型方法 —— 这样跑的就是 electron-updater 自己的版本判定，而不是抄一遍。
  const updater = Object.assign(Object.create(AppUpdater.prototype), {
    channel: undefined,
    currentVersion: semver.parse(opts.currentVersion),
    fullChangelog: false,
    allowPrerelease: false,
    allowDowngrade: false,
    _isUpdateSupported: () => true,
    _isUserWithinRollout: () => true,
  });
  applyUpdateChannel(updater, { betaOptIn: opts.betaOptIn, currentVersion: opts.currentVersion });
  if (opts.allowDowngradeOverride === true) updater.allowDowngrade = true; // 否定对照用

  const executor = makeExecutor(makeGithubRoutes());
  const provider = new GitHubProvider(
    { provider: 'github', owner: OWNER, repo: REPO },
    updater,
    { executor, platform: 'win32' },
  );
  const info = await provider.getLatestVersion();
  const available = await updater.isUpdateAvailable(info);
  return { info, available, requests: executor.requests };
}

test('默认实例（开关关）检测不到 beta：解析到 v1.2.1 且判定无更新', async () => {
  const r = await checkAgainstFakeGithub({ currentVersion: '1.2.1', betaOptIn: false });
  assert.equal(r.info.version, '1.2.1', '稳定通道只能读到正式版');
  assert.equal(r.available, false);
  assert.ok(!r.requests.some((u) => u.includes('1.2.2-beta.1')),
    '关闭开关时不应向预发布 Release 发起任何请求');
});

test('开启开关的实例检测到 beta：解析到 v1.2.2-beta.1 且判定有更新', async () => {
  const r = await checkAgainstFakeGithub({ currentVersion: '1.2.1', betaOptIn: true });
  assert.equal(r.info.version, '1.2.2-beta.1', '开启 beta 后应从 atom 首条解析到预发布');
  assert.equal(r.available, true);
  assert.ok(semver.gt('1.2.2-beta.1', '1.2.1'));
});

test('beta 用户已在最新预发布上：不再重复提示更新', async () => {
  const r = await checkAgainstFakeGithub({ currentVersion: '1.2.2-beta.1', betaOptIn: true });
  assert.equal(r.info.version, '1.2.2-beta.1');
  assert.equal(r.available, false);
});

test('降级保护：从更高预发布版切回稳定通道，不会把更低的稳定版当更新推回来', async () => {
  const r = await checkAgainstFakeGithub({ currentVersion: '1.2.2-beta.1', betaOptIn: false });
  assert.equal(r.info.version, '1.2.1', '稳定通道解析到当前最新稳定版');
  assert.equal(r.available, false, 'allowDowngrade=false 时 1.2.1 < 1.2.2-beta.1 不算更新');

  // 否定对照：同一个 updateInfo，只把 allowDowngrade 打开就会变成「可更新」——
  // 证明上面的 false 真的是降级保护位在起作用，而不是这个模拟本身恒 false。
  const neg = await checkAgainstFakeGithub({
    currentVersion: '1.2.2-beta.1', betaOptIn: false, allowDowngradeOverride: true,
  });
  assert.equal(neg.available, true, 'allowDowngrade=true 时才会出现自动降级，故必须恒 false');
});

// ── 3. 经 IPC 处理器落到 autoUpdater + prefs 的真实接线 ─────────

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-beta-channel-'));
const prefs = require('../src/utils/prefs');
prefs.init(TMP);

const autoUpdater = new EventEmitter();
let _channel;
Object.defineProperty(autoUpdater, 'channel', {
  get() { return _channel; },
  // 与真实 AppUpdater 的 channel setter 同构：赋值会把 allowDowngrade 置 true
  set(v) { _channel = v; autoUpdater.allowDowngrade = true; },
});
autoUpdater.allowPrerelease = false;
autoUpdater.allowDowngrade = false;
autoUpdater.currentVersion = { version: '1.2.1' };
let checkCalls = 0;
autoUpdater.checkForUpdates = async () => {
  checkCalls += 1;
  return { isUpdateAvailable: false };
};
autoUpdater.downloadUpdate = async () => [];
autoUpdater.quitAndInstall = () => {};
autoUpdater.setFeedURL = () => {};

const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: { handle() {}, on() {} },
      BrowserWindow: { getAllWindows: () => [] },
      app: { getVersion: () => '1.2.1' },
    };
  }
  if (request === 'electron-updater') return { autoUpdater };
  return originalLoad(request, parent, isMain);
};

const { getInvokeHandler } = require('../src/main/ipc/register');
require('../src/main/updater');
Module._load = originalLoad;

const getChannel = getInvokeHandler('get-update-channel');
const setChannel = getInvokeHandler('set-update-channel');
const checkUpdate = getInvokeHandler('check-for-update');

test.after(() => {
  prefs.destroy();
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('set-update-channel(true)：落 prefs + allowPrerelease=true + 不放开降级', async () => {
  const r = await setChannel({}, true);
  assert.equal(r.success, true);
  assert.equal(r.beta, true);
  assert.equal(r.allowPrerelease, true);
  assert.equal(r.allowDowngrade, false);
  assert.equal(autoUpdater.allowPrerelease, true);
  assert.equal(autoUpdater.allowDowngrade, false);
  assert.equal(prefs.get(BETA_PREF_KEY, false), true, '偏好必须持久化（默认关）');

  prefs.flush();
  const onDisk = JSON.parse(fs.readFileSync(path.join(TMP, 'prefs.json'), 'utf8'));
  assert.equal(onDisk.betaUpdatesEnabled, true, '重启后开关状态应从 prefs.json 读回');
});

test('set-update-channel(false)：恢复稳定通道，allowPrerelease=false 且降级保护仍在', async () => {
  autoUpdater.allowDowngrade = true; // 模拟被镜像兜底 / channel setter 置 true 后的脏状态
  const r = await setChannel({}, false);
  assert.equal(r.success, true);
  assert.equal(r.beta, false);
  assert.equal(r.allowPrerelease, false);
  assert.equal(r.allowDowngrade, false);
  assert.equal(autoUpdater.allowPrerelease, false);
  assert.equal(autoUpdater.allowDowngrade, false);
  assert.equal(prefs.get(BETA_PREF_KEY, false), false);
});

test('get-update-channel：如实回读当前偏好与降级保护状态', async () => {
  await setChannel({}, true);
  const s1 = await getChannel();
  assert.deepEqual(
    { beta: s1.beta, allowPrerelease: s1.allowPrerelease, allowDowngrade: s1.allowDowngrade },
    { beta: true, allowPrerelease: true, allowDowngrade: false },
  );
  await setChannel({}, false);
  const s2 = await getChannel();
  assert.deepEqual(
    { beta: s2.beta, allowPrerelease: s2.allowPrerelease, allowDowngrade: s2.allowDowngrade },
    { beta: false, allowPrerelease: false, allowDowngrade: false },
  );
});

test('每次检查前重落定：channel setter 把 allowDowngrade 洗成 true 后仍被按回 false', async () => {
  await setChannel({}, false);
  autoUpdater.channel = 'latest'; // 与镜像兜底路径一样：经 setter 把 allowDowngrade 置 true
  assert.equal(autoUpdater.allowDowngrade, true, '前置条件：setter 确实把降级保护洗掉了');
  const before = checkCalls;
  const r = await checkUpdate();
  assert.equal(r.success, true);
  assert.equal(checkCalls, before + 1);
  assert.equal(autoUpdater.allowDowngrade, false, '检查入口必须重新落定 allowDowngrade=false');
  assert.equal(autoUpdater.allowPrerelease, false);
});

test('偏好持久化键在读写白名单里，且可携（备份导出/导入往返不丢）', () => {
  const { ALLOWED_PREF_KEYS, READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');
  const cloudSync = require('../src/main/ipc/cloudSync');
  assert.ok(ALLOWED_PREF_KEYS.has(BETA_PREF_KEY), '写侧白名单缺 betaUpdatesEnabled');
  assert.ok(READABLE_PREF_KEYS.has(BETA_PREF_KEY), '读侧白名单缺 betaUpdatesEnabled');
  // 非凭证、不绑定本机路径 ⇒ 不该进不可携清单；NONPORTABLE 规则核对：
  assert.ok(!cloudSync.NONPORTABLE_PREF_KEYS.has(BETA_PREF_KEY),
    '参与 beta 更新是可携偏好，不该被 NONPORTABLE_PREF_KEYS 剔除');
  assert.ok(cloudSync.IMPORTABLE_PREF_KEYS.has(BETA_PREF_KEY));
  const { kept } = cloudSync.pickExportablePrefs({
    [BETA_PREF_KEY]: true,
    mcpToken: 'enc:v1:bogus',
  });
  assert.equal(kept.betaUpdatesEnabled, true);
  assert.ok(!('mcpToken' in kept), '凭证键照旧剔除，不能因为新增偏好放宽白名单');
  const back = cloudSync.pickImportablePrefs(kept);
  assert.equal(back.kept.betaUpdatesEnabled, true, '换机恢复后 beta 开关应保留');
});

// ── 4. 漂移守护：契约 / 主进程接线 / UI / 文案 / 文档 / 流水线 ──

test('IPC 契约与主进程注册对齐（get/set-update-channel）', () => {
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  assert.ok(CHANNELS['get-update-channel'] && CHANNELS['get-update-channel'].invoke, '契约缺 get-update-channel');
  assert.ok(CHANNELS['set-update-channel'] && CHANNELS['set-update-channel'].invoke, '契约缺 set-update-channel');
  assert.equal(METHODS.getUpdateChannel, 'get-update-channel');
  assert.equal(METHODS.setUpdateChannel, 'set-update-channel');
  const ups = read('src/main/updater.js');
  assert.ok(ups.includes("handle('get-update-channel'"), '主进程未注册 get-update-channel');
  assert.ok(ups.includes("handle('set-update-channel'"), '主进程未注册 set-update-channel');
});

test('主进程接线：initUpdater 与检查入口都重新落定通道，镜像兜底后按回降级保护', () => {
  const ups = read('src/main/updater.js');
  const initFn = ups.slice(ups.indexOf('function initUpdater'));
  assert.ok(initFn.includes('applyChannelFromPrefs()'), 'initUpdater 启动自检前必须落定通道开关');
  assert.ok(ups.includes('applyUpdateChannel(autoUpdater, {'), '必须经 updateChannel.applyUpdateChannel 落定');
  const mirrorFn = ups.slice(ups.indexOf('async function tryMirrorFeeds'), ups.indexOf('// ── IPC 端点'));
  assert.ok(mirrorFn.includes('autoUpdater.allowDowngrade = false'),
    'useMirrorFeed 会经 channel setter 打开 allowDowngrade，切换后必须立刻按回 false');
  const checkFn = ups.slice(ups.indexOf("handle('check-for-update'"), ups.indexOf("handle('download-update'"));
  assert.ok(checkFn.includes('applyChannelFromPrefs()'), '每次检查前都应按偏好重落定通道开关');
});

test('设置 → 关于：有「参与测试版（beta）更新」开关（默认关）且关闭提示如实', () => {
  const view = read('src/renderer/app/views/SettingsView.vue');
  const aboutIdx = view.indexOf('<!-- 关于 -->');
  const betaIdx = view.indexOf('settings.about.betaTitle');
  assert.ok(aboutIdx > -1 && betaIdx > aboutIdx, 'beta 开关必须挂在「关于」页');
  assert.ok(view.includes('changeBetaUpdates(true)') && view.includes('changeBetaUpdates(false)'),
    '开关的两个档位都要接到 changeBetaUpdates');
  assert.ok(view.includes('settings.channelMsg'), '切换通道后的提示（含「不会自动降级」）必须展示在关于页');

  const store = readSettingsStore();
  assert.ok(store.includes("getPrefBool('betaUpdatesEnabled', false)"), '开关状态默认关并从偏好读回');
  assert.ok(store.includes("'setUpdateChannel'"), '切换开关必须走主进程 IPC 落定 autoUpdater');
  assert.ok(store.includes('settings.about.betaOffNotice'), '关闭提示文案键必须在 store 里被消费');

  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  for (const k of ['betaTitle', 'betaHint', 'betaOnNotice', 'betaOffNotice', 'betaSwitchFailed']) {
    const key = `settings.about.${k}`;
    assert.ok(typeof zh[key] === 'string' && zh[key].trim(), `zh.json 缺 ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].trim(), `en.json 缺 ${key}`);
  }
  assert.match(zh['settings.about.betaOffNotice'], /已切回稳定通道/, '关闭提示必须说明已切回稳定通道');
  assert.match(zh['settings.about.betaOffNotice'], /不会自动降级安装/, '关闭提示必须说明不会自动降级安装');
  assert.match(en['settings.about.betaOffNotice'], /stable channel/i);
  assert.match(en['settings.about.betaOffNotice'], /not be downgraded/i);
  assert.match(zh['settings.about.betaTitle'], /beta/i, '开关名称应让用户看出是 beta 通道');
});

test('docs/RELEASING.md：beta 灰度节奏、hotfix SLA 与撤回/回滚 SOP 齐备', () => {
  const rel = read('docs/RELEASING.md');
  assert.match(rel, /X\.Y\.Z-beta\.N/, '缺少 -beta.N 预发布版本形态说明');
  assert.match(rel, /pre-release/, '必须说明预发布标成 GitHub pre-release');
  assert.match(rel, /≥ ?48h/, '缺少灰度观察 ≥48h（建议值）');
  assert.match(rel, /≤ ?24h/, '缺少 P0 hotfix SLA ≤24h');
  assert.match(rel, /electron-updater 不支持远程卸载/, '撤回 SOP 必须写明 electron-updater 不支持远程卸载');
  assert.match(rel, /X\.Y\.\(Z\+1\)/, '缺少「发布 X.Y.(Z+1) 回滚版」的回滚路径');
  assert.match(rel, /删除 Release 及资产|改为 \*\*pre-release\*\*/, '缺少 GitHub 侧撤回/删除资产止血步骤');
  assert.match(rel, /参与测试版（beta）更新/, '文档必须点明 beta 通道开关入口，便于维护者解释给用户');
});

test('release.yml：仍按版本形态判 prerelease，且提示语区分稳定/预发布分发范围', () => {
  const wf = read('.github/workflows/release.yml');
  assert.ok(wf.includes("prerelease: ${{ needs.verify-version.outputs.channel == 'prerelease' }}"),
    '草稿 Release 的 prerelease 必须继续由 channel 决定（写死 false 会把 beta 推给全员）');
  assert.ok(wf.includes('RELEASE_CHANNEL'), '收尾提示必须按 channel 分支');
  assert.ok(wf.includes('只有开启「参与测试版（beta）更新」的用户会收到'), '预发布提示需如实说明只推给 beta 开关用户');
});
