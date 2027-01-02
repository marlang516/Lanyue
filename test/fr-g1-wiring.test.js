'use strict';

/**
 * FR-G1 断链产品闭环守卫（R-05 / R-06 / R-07 / R-08 / R-10）
 *
 *   R-05 WebDAV 云同步设置面板：设置 → 高级有配置面，经 cloud-sync-config-get/set/now 三条契约通道；
 *   R-06 源可用性实测探测入口：设置 → 账号有探测按钮，经 probe-sources 通道；
 *   R-07 跨源「我的歌」入口：收藏歌单可切跨源合并视图，走 aggregate-cross-source；
 *   R-08 全源搜索合并的可解释 UI：同曲徽标（答案见 SongTable）+ 合并展示开关 + 失败源提示保留；
 *   R-10 废弃链路孤儿清理：userSourceValidator / hostApi 已删除且源码不再引用。
 *
 * 兼做 i18n 键齐备与占位符一致的局部核对（全量核对在 test/renderer-i18n.test.js / toast-i18n.test.js）。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));

test('R-05：WebDAV 面板接线（契约通道 + 设置 store + 高级页表单）', () => {
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  for (const ch of ['cloud-sync-config-get', 'cloud-sync-config-set', 'cloud-sync-now']) {
    assert.ok(CHANNELS[ch] && (CHANNELS[ch].invoke || []).includes('main'), `契约缺通道 ${ch}`);
  }
  assert.equal(METHODS.cloudSyncConfigGet, 'cloud-sync-config-get');
  assert.equal(METHODS.cloudSyncConfigSet, 'cloud-sync-config-set');
  assert.equal(METHODS.cloudSyncNow, 'cloud-sync-now');

  const store = readSettingsStore();
  assert.match(store, /'cloudSyncConfigGet'/, 'store 未读 WebDAV 配置');
  assert.match(store, /'cloudSyncConfigSet'/, 'store 未保存 WebDAV 配置');
  assert.match(store, /startJobSession\(/, 'store 未通过统一 job 会话触发立即同步');
  assert.match(store, /'cloud-sync'/, 'store 未请求 cloud-sync 任务');
  assert.match(store, /cancelWebdavSync/, '同步进行中应提供取消入口');
  assert.match(store, /SECRET_STORAGE_UNAVAILABLE/, '密码安全存储不可用错误必须被识别并给用户可读文案');
  assert.match(store, /INSECURE_HTTP_NEEDS_GRANT|webdavInsecureNeedsGrant/, '明文 HTTP 需原生授权错误必须被识别');
  assert.match(store, /settings\.webdav\.passDraft/, '密码草稿字段必须存在（留空=保持原密码）');

  const view = read('src/renderer/app/views/SettingsView.vue');
  for (const token of [
    'settings.advanced.webdavTitle',
    'saveWebdav',
    'syncWebdav',
    'cancelWebdavSync',
    'v-model="settings.webdav.url"',
    'v-model="settings.webdav.user"',
    'v-model="settings.webdav.passDraft"',
    'settings.webdav.allowInsecure',
  ]) {
    assert.ok(view.includes(token), `设置页 WebDAV 面板缺少 ${token}`);
  }
  // 明文 HTTP 开关必须说明「非回环会弹原生确认」，不能诱导用户以为静默放行
  assert.match(zh['settings.advanced.webdavAllowInsecureHint'], /原生确认/);
  assert.match(zh['settings.advanced.webdavHint'], /安全存储/);
});

test('R-06：源可用性实测入口（按钮 → job 化 probe-sources → 逐源结果展示 + 取消）', () => {
  const store = readSettingsStore();
  const jobCore = read('src/renderer/app/core/job.ts');
  assert.match(store, /startJobSession\(/, 'settings store 未通过统一 job 会话启动探测');
  assert.match(store, /'probe-sources'/, 'settings store 未请求 probe-sources 任务');
  assert.match(jobCore, /'startJob'/, 'job 会话未调用 job-start');
  assert.match(jobCore, /'cancelJob'/, 'job 会话缺少取消任务入口');
  assert.match(jobCore, /onJobProgress/, 'job 会话未订阅进度事件');
  assert.match(jobCore, /onJobFinished/, 'job 会话未订阅终态事件');
  assert.match(store, /runSourceProbe/);
  assert.match(store, /cancelSourceProbe/);
  const view = read('src/renderer/app/views/SettingsView.vue');
  assert.match(view, /@click="runSourceProbe"/, '账号页缺少探测按钮');
  assert.match(view, /@click="cancelSourceProbe"/, '探测进行中应提供取消按钮');
  assert.match(view, /settings\.probeResults/, '探测结果必须展示出来');
  assert.match(view, /probeOk/, '应区分可用/不可用');
  assert.match(view, /probeFail/);
  // 探测只是样本，不应在 UI/文案里宣称会改真实下载排序
  assert.match(zh['settings.accounts.probeHint'], /探测样本|不影响真实下载排序/);
});

test('R-07：跨源「我的歌」入口（收藏歌单 + aggregate-cross-source）', () => {
  const store = read('src/renderer/app/stores/playlist.ts');
  assert.match(store, /'aggregateCrossSource'/, '歌单 store 未调用跨源聚合通道');
  assert.match(store, /markDuplicates:\s*true/, '聚合必须标记同曲重复（徽标才有依据）');
  assert.match(store, /orderMerged:\s*true/, '聚合应按推荐音源重排代表条目');
  assert.match(store, /toggleAggregateFavorites/);
  assert.match(store, /FAVORITES_ID/, '跨源合并仅限收藏歌单入口');
  const view = read('src/renderer/app/views/PlaylistView.vue');
  assert.match(view, /toggleAggregateFavorites/, '歌单页缺少跨源合并开关');
  assert.match(view, /playlists\.aggregate\.active\s*\?\s*playlists\.aggregate\.songs/, '激活聚合时应改看聚合列表');
  assert.match(view, /pl\.aggregatePartial/, '拉取失败的源必须如实告知（聚合失败隔离）');
});

test('R-08：全源搜索合并的可解释 UI（徽标 + 合并开关 + 失败源提示）', () => {
  const search = read('src/renderer/app/stores/search.ts');
  assert.match(search, /mergedOnly/, 'search store 缺少合并同曲开关');
  assert.match(search, /_primary\s*!==\s*false/, '合并展示应按 _primary !== false 保留代表条目（与主进程标记语义一致）');
  const sv = read('src/renderer/app/views/SearchView.vue');
  assert.match(sv, /search\.mergedOnly/, '搜索页缺少合并同曲开关');
  assert.match(sv, /search\.failedSources\.length/, '部分源失败提示不得丢失');
  assert.match(sv, /aggregate\.mergedOnly/);
  const table = read('src/renderer/app/components/data/SongTable.vue');
  assert.match(table, /_dupOf/, '同曲徽标依赖后端 _dupOf 标记');
  assert.match(table, /aggregate\.dupBadge/);
  assert.match(table, /_variant\s*===\s*true/, '同曲版别（时长不同）应可解释展示');
  assert.match(table, /_hasLocal\s*===\s*true/, '本地已有标记应可解释展示');
  assert.match(zh['aggregate.dupHint'], /\{n\} 个平台/, '徽标提示应说明同曲跨平台数');
});

test('R-05/R-06/R-07/R-08 新词条中英齐备且占位符一致', () => {
  const keys = [
    'settings.advanced.webdavAllowInsecure', 'settings.advanced.webdavAllowInsecureHint',
    'settings.advanced.webdavHint', 'settings.advanced.webdavInsecureDenied',
    'settings.advanced.webdavInsecureNeedsGrant', 'settings.advanced.webdavLastSync',
    'settings.advanced.webdavNeverSynced', 'settings.advanced.webdavPass',
    'settings.advanced.webdavPassSaved', 'settings.advanced.webdavSave',
    'settings.advanced.webdavSaveFailed', 'settings.advanced.webdavSaved',
    'settings.advanced.webdavSecretUnavailable', 'settings.advanced.webdavSyncFailed',
    'settings.advanced.webdavSyncNow', 'settings.advanced.webdavSynced',
    'settings.advanced.webdavSyncing', 'settings.advanced.webdavTitle',
    'settings.advanced.webdavUnknownError', 'settings.advanced.webdavUrl', 'settings.advanced.webdavUser',
    'settings.accounts.probeDone', 'settings.accounts.probeEmpty', 'settings.accounts.probeFail',
    'settings.accounts.probeHint', 'settings.accounts.probeOk', 'settings.accounts.probeRun',
    'settings.accounts.probeRunning', 'settings.accounts.probeTitle',
    'aggregate.dupBadge', 'aggregate.dupHint', 'aggregate.localBadge',
    'aggregate.mergedOnly', 'aggregate.mergedOnlyHint', 'aggregate.variantBadge', 'aggregate.variantHint',
    'pl.aggregateFailed', 'pl.aggregateHint', 'pl.aggregateLoading',
    'pl.aggregatePartial', 'pl.aggregateToggle',
  ];
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const k of keys) {
    assert.ok(typeof zh[k] === 'string' && zh[k].trim(), `zh.json 缺 ${k}`);
    assert.ok(typeof en[k] === 'string' && en[k].trim(), `en.json 缺 ${k}`);
    assert.equal(ph(zh[k]), ph(en[k]), `${k} 两侧占位符不一致`);
  }
});

test('R-10：废弃的用户音源沙箱链路已从运行时与测试中清理', () => {
  for (const rel of [
    'src/main/userSourceValidator.js',
    'src/api/userSources/hostApi.js',
    'test/userSourceValidator.test.js',
    'test/hostApi.test.js',
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} 已无运行时引用，应已删除（R-10）`);
  }
  // 源码与测试里不得再出现这两条链路的 require/import（文档可留历史）
  const hits = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git') continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(p); continue; }
      if (!/\.(js|cjs|mjs|ts|vue)$/.test(ent.name)) continue;
      const rel = path.relative(ROOT, p).replace(/\\/g, '/');
      const src = fs.readFileSync(p, 'utf8');
      if (/userSourceValidator|userSources\/hostApi|require\([^)]*hostApi/.test(src)) hits.push(rel);
    }
  })(path.join(ROOT, 'src'));
  assert.deepEqual(hits, [], '仍有源码引用已删除的孤儿链路：\n' + hits.join('\n'));
});
