'use strict';

/**
 * LX Music 音源兼容层 + 在线音源目录单测
 *
 * 覆盖：
 *   - 格式识别 / 元数据解析 / LX 专用静态分析
 *   - vm 沙箱 lx API（request 回调、inited 声明、事件请求）
 *   - lanyue 歌曲 → LX musicInfo / 音质映射
 *   - 管理器：LX 源安装、启停、删除、重启恢复、在线目录一键安装
 *   - 取流集成：内置平台失败后 LX 同平台兜底
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  isLxScript,
  parseLxMeta,
  scanLxScript,
  buildLxRuntime,
  buildLxMusicInfo,
  pickLxQuality,
} = require('../src/api/sourcePlugins/lxCompat');
const {
  resolveLxUrl,
  clearLxProviders,
  listLxProviderIds,
  extFromLxUrl,
} = require('../src/api/sourcePlugins/lxProviders');
const { SourcePluginManager } = require('../src/api/sourcePlugins/manager');
const { createLxSearchPlugin, createLxProxySearchPlugin, encodeLxSongId, decodeLxSongId } = require('../src/api/sourcePlugins/lxSearchPlugin');
const { LX_CATALOG } = require('../src/api/sourcePlugins/lxCatalog');
const { PluginRegistry } = require('../src/api/pluginRegistry');
const { createResolveTrackService } = require('../src/api/services/resolveTrackService');
const { resolveSearchPageSize, singleSourceHasMore } = require('../src/api/services/aggregateSearch');

const LX_FIXTURE = `/*!
 * @name 测试 LX 音源
 * @description 单测用 LX 格式音源
 * @version v1.2.3
 * @author tester
 * @homepage https://example.com/lx
 */
const { EVENT_NAMES, request, on, send } = globalThis.lx
on(EVENT_NAMES.request, function (event) {
  return new Promise(function (resolve, reject) {
    request('https://api.example.com/url', {
      method: 'get',
      headers: { 'X-Test': '1' },
    }, function (err, resp, body) {
      if (err) return reject(err)
      if (resp.statusCode !== 200) return reject(new Error('bad status'))
      resolve(body.url + '?source=' + event.source + '&type=' + event.info.type + '&mid=' + event.info.musicInfo.songmid)
    })
  })
})
send(EVENT_NAMES.inited, {
  status: true,
  sources: {
    wy: { name: '网易', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k', 'flac'] },
    kg: { name: '酷狗', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] },
  },
})
`;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-lx-source-'));
}

function makeRequest(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  fn.calls = calls;
  return fn;
}

const okRequest = makeRequest(() => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  data: { url: 'https://cdn.example.com/song.flac' },
}));

// ── 格式识别 / 元数据 / 静态分析 ─────────────────────────────

test('isLxScript 识别 LX 格式脚本，普通自定义源不误判', () => {
  assert.equal(isLxScript(LX_FIXTURE), true);
  const custom = `module.exports = { id: 'demo', name: '演示', search() {}, getUrl() {} }`;
  assert.equal(isLxScript(custom), false);
  assert.equal(isLxScript(''), false);
});

test('parseLxMeta 解析头部元数据', () => {
  const meta = parseLxMeta(LX_FIXTURE);
  assert.equal(meta.name, '测试 LX 音源');
  assert.equal(meta.version, 'v1.2.3');
  assert.equal(meta.author, 'tester');
  assert.equal(meta.description, '单测用 LX 格式音源');
});

test('scanLxScript 放行 globalThis.lx 与无害的 Buffer/globalThis 守卫，继续拦截危险原语', () => {
  assert.equal(scanLxScript(LX_FIXTURE).ok, true);
  const guard = `${LX_FIXTURE}\nfunction f(o){ return typeof Buffer !== 'undefined' && Buffer.isBuffer(o) }\nconst g = (typeof globalThis !== 'undefined' && globalThis.X) || ''`;
  assert.equal(scanLxScript(guard).ok, true);
  for (const [snippet, name] of [
    ['const fs = require("fs")', 'require()'],
    ['eval("1")', 'eval()'],
    ['fetch("https://x")', 'fetch'],
    ['new Function("return 1")', 'new Function()'],
    ['a.constructor.constructor("return process")()', 'constructor.constructor'],
  ]) {
    const r = scanLxScript(`${LX_FIXTURE}\n${snippet}`);
    assert.equal(r.ok, false, `${name} 应被拒绝`);
    assert.ok(r.violations.some((v) => v.name === name));
  }
});

// ── 沙箱运行时 ──────────────────────────────────────────────

test('buildLxRuntime 运行 LX 脚本并声明平台/音质', () => {
  const r = buildLxRuntime({ script: LX_FIXTURE, request: okRequest, logger: null });
  assert.equal(r.ok, true, r.errors && r.errors.join(';'));
  assert.equal(r.runtime.kind, 'lx');
  assert.equal(r.runtime.name, '测试 LX 音源');
  assert.equal(r.runtime.version, 'v1.2.3');
  assert.deepEqual(Object.keys(r.runtime.platforms), ['wy', 'kg']);
  assert.deepEqual(r.runtime.platforms.wy.qualitys, ['128k', '320k', 'flac']);
});

test('LX 运行时经 lx.request 出网并回传直链，参数与音质透传', async () => {
  const req = makeRequest(() => ({
    status: 200,
    headers: {},
    data: { url: 'https://cdn.example.com/lx/song.flac' },
  }));
  const built = buildLxRuntime({ script: LX_FIXTURE, request: req, logger: null });
  assert.equal(built.ok, true);
  const url = await built.runtime.resolveUrl('wy', 'flac', { songmid: '12345', name: '晴天' });
  assert.ok(url.startsWith('https://cdn.example.com/lx/song.flac?'));
  assert.match(url, /source=wy/);
  assert.match(url, /type=flac/);
  assert.match(url, /mid=12345/);
  assert.equal(req.calls[0].url, 'https://api.example.com/url');
  assert.equal(req.calls[0].opts.fullResponse, true);
  assert.equal(req.calls[0].opts.headers['X-Test'], '1');
  built.runtime.destroy();
});

test('LX 运行时拒绝非法返回（非 http 字符串）与未声明音质', async () => {
  const bad = LX_FIXTURE.replace('body.url +', '"javascript:alert(1)" +');
  const req = makeRequest(() => ({ status: 200, headers: {}, data: { url: 'x' } }));
  // 注意：脚本用 body.url 拼接，替换后仍引用 body.url —— 构造纯返回非法值的脚本
  const invalid = LX_FIXTURE.replace(
    "resolve(body.url + '?source=' + event.source + '&type=' + event.info.type + '&mid=' + event.info.musicInfo.songmid)",
    "resolve('ftp://evil.example/x')",
  );
  assert.notEqual(bad, LX_FIXTURE);
  const built = buildLxRuntime({ script: invalid, request: req, logger: null });
  assert.equal(built.ok, true);
  await assert.rejects(() => built.runtime.resolveUrl('wy', '128k', { songmid: '1' }), /地址非法/);
  await assert.rejects(() => built.runtime.resolveUrl('kg', 'flac', { songmid: '1' }), /不支持音质/);
  await assert.rejects(() => built.runtime.resolveUrl('kw', '128k', { songmid: '1' }), /不支持平台/);
  built.runtime.destroy();
});

test('LX 脚本未发送 inited 或声明为空时编译失败', () => {
  const noInit = `${LX_FIXTURE.replace(/send\(EVENT_NAMES\.inited[\s\S]*$/, '')}`;
  const r1 = buildLxRuntime({ script: noInit, request: okRequest });
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(''), /未发送 inited/);

  const emptySrc = LX_FIXTURE.replace(/sources: \{[\s\S]*\},\n\}\)/, "sources: { xm: { type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } },\n})");
  const r2 = buildLxRuntime({ script: emptySrc, request: okRequest });
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(''), /未声明任何可用平台/);
});

test('LX 运行时对内部未处理拒绝静默（不崩宿主进程）', async () => {
  const script = `${LX_FIXTURE}
async function checkUpdate() { throw new Error('update failed') }
checkUpdate().then(function () {})
`;
  const built = buildLxRuntime({ script, request: okRequest });
  assert.equal(built.ok, true, built.errors && built.errors.join(';'));
  await new Promise((r) => setTimeout(r, 30));
  built.runtime.destroy();
});

// ── 歌曲 → musicInfo / 音质映射 ─────────────────────────────

test('buildLxMusicInfo 覆盖五个平台并正确映射 id 字段', () => {
  const base = { title: '歌', artist: '手', album: '辑', albumMid: 'am', duration: 240000, cover: 'c' };
  assert.deepEqual(buildLxMusicInfo({ ...base, source: 'netease', id: '101' }).musicInfo.songmid, '101');
  assert.equal(buildLxMusicInfo({ ...base, source: 'qq', id: 'mid1', mid: 'mid0', numId: '99' }).musicInfo.songmid, 'mid0');
  assert.equal(buildLxMusicInfo({ ...base, source: 'kuwo', id: 'MUSIC_88' }).musicInfo.rid, '88');
  const kg = buildLxMusicInfo({ ...base, source: 'kugou', id: 'h1::sq::hq' }).musicInfo;
  assert.equal(kg.hash, 'h1');
  assert.equal(kg._types.flac.hash, 'sq');
  assert.equal(kg._types['320k'].hash, 'hq');
  assert.equal(buildLxMusicInfo({ ...base, source: 'migu', id: 'mg1' }).musicInfo.copyrightId, 'mg1');
  assert.equal(buildLxMusicInfo({ ...base, source: 'bilibili', id: 'b1' }), null);
  assert.equal(buildLxMusicInfo({ ...base, source: 'netease', id: '' }), null);
});

test('pickLxQuality 按 lanyue 档位选源声明支持的最高可用 LX 音质', () => {
  assert.equal(pickLxQuality(['128k', '320k', 'flac'], 'standard'), '128k');
  assert.equal(pickLxQuality(['128k', '320k', 'flac'], 'hq'), '320k');
  assert.equal(pickLxQuality(['128k', '320k', 'flac'], 'lossless'), 'flac');
  assert.equal(pickLxQuality(['128k'], 'lossless'), '128k');
  assert.equal(pickLxQuality([], 'standard'), null);
});

test('extFromLxUrl 从路径/查询推断扩展名', () => {
  assert.equal(extFromLxUrl('https://cdn.x/a.flac?sign=1'), 'flac');
  assert.equal(extFromLxUrl('https://cdn.x/a.mp3'), 'mp3');
  assert.equal(extFromLxUrl('https://cdn.x/stream?type=flac&id=1'), 'flac');
  assert.equal(extFromLxUrl('https://cdn.x/stream'), 'mp3');
});

// ── 管理器 + LX 取流注册表 ──────────────────────────────────

test('管理器安装 LX 源：列表标记 kind/platforms、启用后参与同平台兜底、可停用/删除/重启恢复', async () => {
  clearLxProviders();
  const dir = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest((url) => {
    if (new URL(url).hostname === 'api.example.com') return { status: 200, headers: {}, data: { url: 'https://cdn.example.com/lx.mp3' } };
    return { status: 200, headers: {}, data: '' };
  });
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0' });
  const r = mgr.install(LX_FIXTURE);
  assert.equal(r.success, true, JSON.stringify(r.errors));
  assert.equal(r.kind, 'lx');

  const list = mgr.list();
  assert.equal(list.user.length, 1);
  assert.equal(list.user[0].kind, 'lx');
  assert.deepEqual(list.user[0].platforms, ['wy', 'kg']);
  assert.equal(list.user[0].active, true);
  assert.ok(list.user[0].caps.includes('getUrl'));
  assert.ok(listLxProviderIds().includes(list.user[0].id));

  const song = { id: '101', source: 'netease', title: '歌', artist: '手', duration: 200000 };
  const hit = await resolveLxUrl(song, 'hq');
  assert.ok(hit);
  assert.ok(hit.url.startsWith('https://cdn.example.com/lx.mp3?'));
  assert.match(hit.url, /type=320k/);
  assert.equal(hit.ext, 'mp3');
  assert.equal(hit.lxSource, '测试 LX 音源');
  assert.ok(await resolveLxUrl(song, 'standard'), '128k 也在源声明内，可解析');

  const unsupported = { id: '2', source: 'kuwo', title: 'x', artist: 'y' };
  assert.equal(await resolveLxUrl(unsupported, 'standard'), null);

  // 停用后不再参与
  assert.equal(mgr.setEnabled(r.id, false).success, true);
  assert.equal(await resolveLxUrl(song, 'hq'), null);
  assert.equal(mgr.setEnabled(r.id, true).success, true);
  assert.ok(await resolveLxUrl(song, 'hq'));

  // 重启恢复
  const mgr2 = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0' });
  clearLxProviders();
  const load = mgr2.load();
  assert.equal(load.loaded, 1);
  assert.equal(load.failed, 0);
  assert.ok(await resolveLxUrl(song, 'hq'));

  assert.equal(mgr2.remove(r.id).success, true);
  assert.equal(await resolveLxUrl(song, 'hq'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('管理器的在线目录：列出条目，一键安装时运行时下载并校验，拒绝 HTML 错误页', async () => {
  clearLxProviders();
  const dir = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest((url) => {
    const host = new URL(url).hostname;
    if (host === 'fastly.jsdelivr.net' || host === 'cdn.jsdelivr.net'
      || host === 'ghproxy.net' || host === 'raw.githubusercontent.com') return LX_FIXTURE;
    return { status: 200, headers: {}, data: { url: 'https://cdn.example.com/x.mp3' } };
  });
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0' });

  const entries = mgr.catalogList();
  assert.ok(entries.length >= 5);
  assert.ok(entries.every((e) => e.id && e.name && e.repo && e.branch && e.path));
  assert.equal(entries.length, 9);
  for (const e of entries) {
    assert.ok(Array.isArray(e.urls) && e.urls.length === 4);
    assert.match(e.urls[0], /^https:\/\/fastly\.jsdelivr\.net\/gh\//);
    assert.match(e.urls[1], /^https:\/\/cdn\.jsdelivr\.net\/gh\//);
    assert.match(e.urls[2], /^https:\/\/ghproxy\.net\/https:\/\/raw\.githubusercontent\.com\//);
    assert.match(e.urls[3], /^https:\/\/raw\.githubusercontent\.com\//);
    assert.equal(e.url, e.urls[0]);
  }
  assert.ok(entries.every((e) => e.installed === false));
  assert.ok(LX_CATALOG.every((e) => /^[a-z0-9-]+$/.test(e.id)));

  const target = entries[0];
  const res = await mgr.installFromCatalog(target.id);
  assert.equal(res.success, true, JSON.stringify(res.errors));
  assert.equal(res.kind, 'lx');
  assert.equal(res.id, `lx-${target.id}`);
  const after = mgr.catalogList();
  assert.equal(after.find((e) => e.id === target.id).installed, true);
  assert.ok(mgr.list().user.some((u) => u.kind === 'lx' && u.catalogId === target.id));

  // 未知条目
  const miss = await mgr.installFromCatalog('nope');
  assert.equal(miss.success, false);

  fs.rmSync(dir, { recursive: true, force: true });
  clearLxProviders();
});

test('在线目录镜像链：首个镜像失败自动切下一个，全部失败给出明确错误', async () => {
  clearLxProviders();
  const registry = new PluginRegistry();
  const dir = tmpDir();
  const seen = [];
  const request = makeRequest((url) => {
    const host = new URL(url).hostname;
    seen.push(host);
    if (host === 'fastly.jsdelivr.net') throw new Error('connect ECONNRESET');
    if (host === 'cdn.jsdelivr.net') return LX_FIXTURE;
    return 'should not reach';
  });
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0' });
  const ok = await mgr.installFromCatalog(LX_CATALOG[0].id);
  assert.equal(ok.success, true, JSON.stringify(ok.errors));
  assert.deepEqual(seen, ['fastly.jsdelivr.net', 'cdn.jsdelivr.net']);
  assert.ok(mgr.list().user.some((u) => u.catalogId === LX_CATALOG[0].id));

  // 全部镜像失败：错误里列出已尝试的镜像与原因
  const failReq = makeRequest(() => { throw new Error('ECONNRESET'); });
  const mgr2 = new SourcePluginManager({ userDataDir: tmpDir(), registry, request: failReq, hostVersion: '1.0.0' });
  const failed = await mgr2.installFromCatalog(LX_CATALOG[0].id);
  assert.equal(failed.success, false);
  const msg = failed.errors.join('');
  assert.match(msg, /已尝试 4 个镜像/);
  assert.match(msg, /fastly\.jsdelivr\.net/);
  assert.match(msg, /raw\.githubusercontent\.com/);

  // 首个镜像返回 HTML 错误页，也应继续尝试下一个
  const seen2 = [];
  const htmlThenOk = makeRequest((url) => {
    const host = new URL(url).hostname;
    seen2.push(host);
    if (host === 'fastly.jsdelivr.net') return '<!DOCTYPE html><html>error</html>';
    if (host === 'cdn.jsdelivr.net') return LX_FIXTURE;
    return '';
  });
  const mgr3 = new SourcePluginManager({ userDataDir: tmpDir(), registry, request: htmlThenOk, hostVersion: '1.0.0' });
  const ok3 = await mgr3.installFromCatalog(LX_CATALOG[0].id);
  assert.equal(ok3.success, true, JSON.stringify(ok3.errors));
  assert.deepEqual(seen2, ['fastly.jsdelivr.net', 'cdn.jsdelivr.net']);

  fs.rmSync(dir, { recursive: true, force: true });
  clearLxProviders();
});

test('在线目录安装拒绝 HTML 错误页与空响应', async () => {
  clearLxProviders();
  const registry = new PluginRegistry();
  const dir = tmpDir();
  let body = '<!DOCTYPE html><html>404</html>';
  const request = makeRequest(() => body);
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0' });
  const html = await mgr.installFromCatalog(LX_CATALOG[0].id);
  assert.equal(html.success, false);
  assert.match(html.errors.join(''), /不是脚本/);
  body = '';
  const empty = await mgr.installFromCatalog(LX_CATALOG[0].id);
  assert.equal(empty.success, false);
  assert.match(empty.errors.join(''), /空响应/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 取流服务集成 ────────────────────────────────────────────

test('内置平台取流失败后尝试 LX 同平台兜底，成功时保留原平台 id', async () => {
  const calls = [];
  const svc = createResolveTrackService({
    getUrl: async () => ({ error: '无版权', code: 'NO_COPYRIGHT' }),
    searchFn: async () => [],
    findCandidates: async () => [],
    resolveLxUrl: async (song, quality) => {
      calls.push({ song, quality });
      return { url: 'https://cdn.example.com/lx.mp3', ext: 'mp3', lxSource: '测试 LX', lxId: 'lx-test' };
    },
    sourceHealth: { recordResult() {}, rankByHealth: (x) => x },
    previewClipTtlMs: 0,
    switchDeadlineMs: 1000,
    resolveDeadlineMs: 2000,
  });
  const song = { id: '101', source: 'netease', title: '歌', artist: '手', duration: 200000 };
  const r = await svc.resolve(song, 'hq');
  assert.equal(r.url, 'https://cdn.example.com/lx.mp3');
  assert.equal(r.source, 'netease');
  assert.equal(r.fromLxSource, true);
  assert.equal(r.lxSource, '测试 LX');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].quality, 'hq');
});

test('跨源换源总开关关闭时 LX 同平台兜底仍生效', async () => {
  const svc = createResolveTrackService({
    getUrl: async () => ({ error: '无版权', code: 'NO_COPYRIGHT' }),
    searchFn: async () => [],
    findCandidates: async () => { throw new Error('不应触发跨源搜索'); },
    resolveLxUrl: async () => ({ url: 'https://cdn.example.com/lx2.mp3', ext: 'mp3', lxSource: '测试 LX' }),
    sourceHealth: { recordResult() {}, rankByHealth: (x) => x },
    fallbackEnabled: () => false,
    previewClipTtlMs: 0,
    switchDeadlineMs: 1000,
    resolveDeadlineMs: 2000,
  });
  const r = await svc.resolve({ id: '1', source: 'kuwo', title: 'a', artist: 'b' }, 'standard');
  assert.equal(r.url, 'https://cdn.example.com/lx2.mp3');
  assert.equal(r.fromLxSource, true);
});

// ── 契约 ────────────────────────────────────────────────────

test('LX 目录 IPC 通道在契约中登记', () => {
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  for (const ch of ['source-plugins-catalog-list', 'source-plugins-catalog-install']) {
    assert.ok(CHANNELS[ch] && (CHANNELS[ch].invoke || []).includes('main'), `契约缺通道 ${ch}`);
  }
  assert.equal(METHODS.sourcePluginsCatalogList, 'source-plugins-catalog-list');
  assert.equal(METHODS.sourcePluginsCatalogInstall, 'source-plugins-catalog-install');
});


// ── LX 搜索扩展（可搜索的独立 LX 音源） ─────────────────────

const LX_SEARCH_FIXTURE = `/*!
 * @name 测试 LX 搜索源
 * @version v1.0.0
 * @author tester
 */
const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, function (event) {
  if (event.action === 'search') {
    return Promise.resolve([
      { name: '晴天', singer: '周杰伦', albumName: '叶惠美', id: 'search-1', source: 'wy', interval: '04:29', img: 'https://img.example.com/1.jpg' },
      { title: '缺 id 应被丢弃' },
    ])
  }
  if (event.action === 'musicUrl') {
    const mid = event.info.musicInfo.songmid || event.info.musicInfo.id
    return Promise.resolve('https://cdn.example.com/' + mid + '.mp3')
  }
  return Promise.reject(new Error('bad action'))
})
send(EVENT_NAMES.inited, {
  status: true,
  sources: {
    wy: { name: '网易', type: 'music', actions: ['musicUrl', 'search'], qualitys: ['128k', '320k'] },
  },
})
`;

test('LX 搜索动作：识别 search/musicSearch 声明并归一化 musicInfo 形状的结果', async () => {
  const built = buildLxRuntime({ script: LX_SEARCH_FIXTURE, request: okRequest, logger: null });
  assert.equal(built.ok, true, built.errors && built.errors.join(';'));
  assert.equal(built.runtime.platforms.wy.searchAction, 'search');
  assert.equal(built.runtime.platforms.wy.canPlay, true);

  const list = await built.runtime.search('wy', '晴天', 1);
  assert.equal(list.length, 1, '缺 id 的条目被丢弃');
  assert.equal(list[0].id, 'search-1');
  assert.equal(list[0].title, '晴天');
  assert.equal(list[0].artist, '周杰伦');
  assert.equal(list[0].album, '叶惠美');
  assert.equal(list[0].duration, 269000, 'interval "04:29" 折算为毫秒');
  assert.equal(list[0].musicInfo.songmid, 'search-1');
  assert.equal(list[0].musicInfo.name, '晴天');

  // musicSearch 动作名同样支持
  const alt = LX_SEARCH_FIXTURE.replace("event.action === 'search'", "event.action === 'musicSearch'")
    .replace("actions: ['musicUrl', 'search']", "actions: ['musicUrl', 'musicSearch']");
  const built2 = buildLxRuntime({ script: alt, request: okRequest, logger: null });
  assert.equal(built2.ok, true, built2.errors && built2.errors.join(';'));
  assert.equal(built2.runtime.platforms.wy.searchAction, 'musicSearch');
  assert.equal((await built2.runtime.search('wy', '晴天', 1)).length, 1);

  await assert.rejects(() => built.runtime.search('kg', 'x', 1), /不支持平台/);
  built.runtime.destroy();
  built2.runtime.destroy();
});

test('LX 搜索歌曲 id 可内嵌并还原 musicInfo；搜索插件搜索/取流端到端可用', async () => {
  const info = { songmid: 'search-1', name: '晴天', singer: '周杰伦', id: 'search-1' };
  const id = encodeLxSongId('wy', info);
  assert.match(id, /^lxq:wy\./);
  assert.deepEqual(decodeLxSongId(id), { platform: 'wy', musicInfo: info });
  assert.equal(decodeLxSongId('not-valid'), null);
  assert.equal(decodeLxSongId('lxq:wy.@@@'), null);

  const built = buildLxRuntime({ script: LX_SEARCH_FIXTURE, request: okRequest, logger: null });
  const plugin = createLxSearchPlugin(built.runtime);
  assert.ok(plugin);
  assert.equal(plugin.id, `lx:${built.runtime.id}`);
  assert.equal(plugin.policies.fallbackSource, true);
  assert.equal(plugin.policies.aggregateLimit, 20);

  const songs = await plugin.search('晴天', 1);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].source, plugin.id);
  assert.equal(songs[0].title, '晴天');
  assert.equal(songs[0].duration, 269000);
  assert.match(songs[0].id, /^lxq:wy\./);

  const url = await plugin.getUrl(songs[0].id, 'hq');
  assert.equal(url.url, 'https://cdn.example.com/search-1.mp3');
  assert.equal(url.ext, 'mp3');
  const bad = await plugin.getUrl('garbage', 'hq');
  assert.ok(bad.error);
  built.runtime.destroy();
});

test('管理器把可搜索 LX 源注册成独立音源（进搜索/换源候选），仅取流源不注册', async () => {
  clearLxProviders();
  const tmp1 = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest(() => ({ status: 200, headers: {}, data: '' }));
  const mgr = new SourcePluginManager({ userDataDir: tmp1, registry, request, hostVersion: '1.0.0' });

  // 仅取流 LX 源（既有格式）：不注册进 pluginRegistry
  const plain = mgr.install(LX_FIXTURE);
  assert.equal(plain.success, true, JSON.stringify(plain.errors));
  assert.equal(registry.has(`lx:${plain.id}`), false);
  assert.equal(mgr.list().user.find((u) => u.id === plain.id).searchable, false);

  // 可搜索 LX 源：注册为 lx:<id>，caps 含 search/getUrl，可进换源候选
  const searched = mgr.install(LX_SEARCH_FIXTURE, { id: 'lx-testsearch' });
  assert.equal(searched.success, true, JSON.stringify(searched.errors));
  const item = mgr.list().user.find((u) => u.id === 'lx-testsearch');
  assert.equal(item.searchable, true);
  assert.deepEqual(item.searchPlatforms, ['wy']);
  assert.ok(item.caps.includes('search'));
  assert.ok(item.caps.includes('getUrl'));

  const pluginId = 'lx:lx-testsearch';
  assert.equal(registry.has(pluginId), true);
  assert.ok(registry.getFallbackSources().includes(pluginId));
  const found = await registry.get(pluginId).search('晴天', 1);
  assert.equal(found.length, 1);
  assert.equal(found[0].source, pluginId);
  const got = await registry.get(pluginId).getUrl(found[0].id, 'standard');
  assert.equal(got.url, 'https://cdn.example.com/search-1.mp3');

  // 停用/启用会同时注销/重新注册
  assert.equal(mgr.setEnabled('lx-testsearch', false).success, true);
  assert.equal(registry.has(pluginId), false);
  assert.equal(mgr.setEnabled('lx-testsearch', true).success, true);
  assert.equal(registry.has(pluginId), true);

  // 重启恢复（重新 load）后仍注册
  clearLxProviders();
  const mgr2 = new SourcePluginManager({ userDataDir: tmp1, registry, request, hostVersion: '1.0.0' });
  const loaded = mgr2.load();
  assert.equal(loaded.failed, 0);
  assert.equal(registry.has(pluginId), true);

  // 删除会同时注销搜索插件与取流提供者
  assert.equal(mgr2.remove('lx-testsearch').success, true);
  assert.equal(registry.has(pluginId), false);
  assert.equal(mgr2.remove(plain.id).success, true);
  clearLxProviders();
  fs.rmSync(tmp1, { recursive: true, force: true });
});

test('仓库示例 LX 搜索源 examples/lx-search-source.example.js 可编译并声明搜索动作', () => {
  const example = fs.readFileSync(path.join(__dirname, '..', 'examples', 'lx-search-source.example.js'), 'utf8');
  const r = buildLxRuntime({ script: example, request: makeRequest(() => ({ status: 200, headers: {}, data: { list: [] } })) });
  assert.equal(r.ok, true, r.errors && r.errors.join(';'));
  assert.equal(r.runtime.platforms.wy.searchAction, 'musicSearch');
  assert.ok(createLxSearchPlugin(r.runtime));
  r.runtime.destroy();
});


// ── 仅取流 LX 源的代理搜索插件 ─────────────────────────────

test('代理搜索插件：走内置平台搜索、结果标记为 LX 源并可直接经 LX 取流', async () => {
  const built = buildLxRuntime({ script: LX_FIXTURE, request: okRequest, logger: null });
  assert.equal(built.ok, true, built.errors && built.errors.join(';'));
  const calls = [];
  const searchFn = async (platformId, keyword, page) => {
    calls.push({ platformId, keyword, page });
    if (platformId !== 'netease') return [];
    return [
      { id: '101', source: 'netease', title: '晴天', artist: '周杰伦', album: '叶惠美', cover: 'https://img/1', duration: 269000 },
      { id: '', source: 'netease', title: '缺 id' },
    ];
  };
  const plugin = createLxProxySearchPlugin(built.runtime, { searchFn });
  assert.ok(plugin);
  assert.equal(plugin.id, `lx:${built.runtime.id}`);
  assert.equal(plugin.policies.aggregateLimit, 0, '不进入「全部」默认聚合');
  assert.equal(plugin.policies.fallbackSource, false, '不作为跨源换源候选');

  const songs = await plugin.search('晴天', 2);
  assert.deepEqual(calls, [
    { platformId: 'netease', keyword: '晴天', page: 2 },
    { platformId: 'kugou', keyword: '晴天', page: 2 },
  ]);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].source, plugin.id);
  assert.equal(songs[0].title, '晴天');
  assert.equal(songs[0].duration, 269000);
  const decoded = decodeLxSongId(songs[0].id);
  assert.equal(decoded.platform, 'wy');
  assert.equal(decoded.musicInfo.songmid, '101');

  const got = await plugin.getUrl(songs[0].id, 'hq');
  assert.ok(got.url.startsWith('https://cdn.example.com/song.flac?'));
  assert.match(got.url, /source=wy/);
  assert.match(got.url, /type=320k/);
  assert.match(got.url, /mid=101/);
  assert.equal(got.ext, 'flac');
  built.runtime.destroy();
});

test('管理器为仅取流 LX 源注册代理搜索插件，可开关并持久化；默认不参与「全部」聚合', async () => {
  clearLxProviders();
  const dir = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest((url) => {
    if (new URL(url).hostname === 'api.example.com') {
      return { status: 200, headers: {}, data: { url: 'https://cdn.example.com/fb.mp3' } };
    }
    return { status: 200, headers: {}, data: '' };
  });
  const searchFn = async (platformId, keyword) => {
    if (platformId !== 'netease') return [];
    const base = { source: 'netease', title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269000 };
    return [{ ...base, id: keyword === 'x' ? '101' : '102' }];
  };
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0', searchFn });
  const r = mgr.install(LX_FIXTURE);
  assert.equal(r.success, true, JSON.stringify(r.errors));
  const pluginId = `lx:${r.id}`;

  const item = mgr.list().user.find((u) => u.id === r.id);
  assert.equal(item.searchable, true);
  assert.equal(item.proxySearch, true);
  assert.deepEqual(item.searchPlatforms, ['wy', 'kg']);
  assert.ok(item.caps.includes('search'));
  assert.equal(mgr.list().proxySearchEnabled, true);

  assert.equal(registry.has(pluginId), true);
  assert.equal(registry.get(pluginId)._policies.aggregateLimit, 0);
  assert.equal(registry.getFallbackSources().includes(pluginId), false);
  const found = await registry.get(pluginId).search('x', 1);
  assert.equal(found.length, 1);
  assert.equal(found[0].source, pluginId);
  const got = await registry.get(pluginId).getUrl(found[0].id, 'standard');
  assert.ok(got.url.startsWith('https://cdn.example.com/fb.mp3?'));

  // 关闭开关：代理插件注销、持久化；重新开启后恢复
  const off = mgr.setProxySearchEnabled(false);
  assert.equal(off.success, true);
  assert.equal(registry.has(pluginId), false);
  assert.equal(mgr.list().user.find((u) => u.id === r.id).searchable, false);
  assert.equal(mgr.list().proxySearchEnabled, false);

  const mgr2 = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0', searchFn });
  const loaded = mgr2.load();
  assert.equal(loaded.failed, 0);
  assert.equal(mgr2.list().proxySearchEnabled, false);
  assert.equal(registry.has(pluginId), false);

  const on = mgr2.setProxySearchEnabled(true);
  assert.equal(on.success, true);
  assert.equal(registry.has(pluginId), true);
  assert.equal(mgr2.list().user.find((u) => u.id === r.id).searchable, true);

  fs.rmSync(dir, { recursive: true, force: true });
  clearLxProviders();
});

test('代理搜索不影响自带 search 的 LX 源；开关关闭时自带搜索仍注册', async () => {
  clearLxProviders();
  const dir = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest(() => ({ status: 200, headers: {}, data: '' }));
  const searchFn = async () => [];
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.0.0', searchFn });
  const r = mgr.install(LX_SEARCH_FIXTURE, { id: 'lx-direct' });
  assert.equal(r.success, true, JSON.stringify(r.errors));
  const item = mgr.list().user.find((u) => u.id === 'lx-direct');
  assert.equal(item.searchable, true);
  assert.equal(item.proxySearch, false);
  assert.equal(registry.get('lx:lx-direct')._policies.aggregateLimit, 20);
  mgr.setProxySearchEnabled(false);
  assert.equal(registry.has('lx:lx-direct'), true, '自带搜索动作的 LX 源不受代理开关影响');
  fs.rmSync(dir, { recursive: true, force: true });
  clearLxProviders();
});

test('LX 代理搜索开关 IPC 通道在契约中登记', () => {
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  assert.ok(CHANNELS['source-plugins-set-proxy-search'] && (CHANNELS['source-plugins-set-proxy-search'].invoke || []).includes('main'));
  assert.equal(METHODS.sourcePluginsSetProxySearch, 'source-plugins-set-proxy-search');
});


// ── 单源搜索翻页（hasMore 与「全部聚合」解耦） ──────────────

test('代理搜索源 aggregateLimit=0 仍按 pageSize 判定 hasMore，翻到 page=2 能带回新结果', async () => {
  const built = buildLxRuntime({ script: LX_FIXTURE, request: okRequest, logger: null });
  const searchFn = async (platformId, keyword, page) => {
    if (platformId !== 'netease') return [];
    return Array.from({ length: 20 }, (_, i) => ({
      id: `${page}-${i}`,
      source: 'netease',
      title: `第${page}页第${i}首`,
      artist: '歌手',
      album: '专辑',
      duration: 200000,
    }));
  };
  const plugin = createLxProxySearchPlugin(built.runtime, { searchFn });
  assert.equal(plugin.policies.aggregateLimit, 0);
  assert.equal(resolveSearchPageSize({ _policies: plugin.policies }), 20);
  assert.equal(singleSourceHasMore({ _policies: plugin.policies }, []), false);

  const page1 = await plugin.search('歌', 1);
  const page2 = await plugin.search('歌', 2);
  assert.equal(page1.length, 20);
  assert.equal(page2.length, 20);
  assert.equal(singleSourceHasMore({ _policies: plugin.policies }, page1), true, '满页时 hasMore=true');
  assert.notEqual(page1[0].title, page2[0].title, 'page=2 返回新一页结果');
  assert.ok(page1[0].title.startsWith('第1页'));
  assert.ok(page2[0].title.startsWith('第2页'));

  // 不满一页时没有下一页
  assert.equal(singleSourceHasMore({ _policies: plugin.policies }, page1.slice(0, 19)), false);
  built.runtime.destroy();
});

test('自带搜索的 LX 源与内置平台单源 hasMore 仍按页大小算（缺省回退 aggregateLimit）', () => {
  assert.equal(resolveSearchPageSize({ _policies: { aggregateLimit: 20, pageSize: 20 } }), 20);
  assert.equal(resolveSearchPageSize({ _policies: { aggregateLimit: 30, pageSize: 0 } }), 30);
  assert.equal(resolveSearchPageSize({ _policies: { aggregateLimit: 0, pageSize: 20 } }), 20);
  assert.equal(resolveSearchPageSize(null), 0);
  assert.equal(singleSourceHasMore({ _policies: { aggregateLimit: 30 } }, new Array(30).fill({})), true);
  assert.equal(singleSourceHasMore({ _policies: { aggregateLimit: 30 } }, new Array(29).fill({})), false);

  const built = buildLxRuntime({ script: LX_SEARCH_FIXTURE, request: okRequest, logger: null });
  const plugin = createLxSearchPlugin(built.runtime);
  assert.equal(resolveSearchPageSize({ _policies: plugin.policies }), 20);
  assert.equal(singleSourceHasMore({ _policies: plugin.policies }, new Array(20).fill({})), true);
  built.runtime.destroy();
});

// ── 畸形数据收敛（第三方 LX 源返回的脏数据不能把宿主带崩） ──

function lxFixtureReturning(action, expr, sources = `{ wy: { name: '网易', type: 'music', actions: ['musicUrl', 'search'], qualitys: ['128k', '320k'] } }`) {
  return `/*!
 * @name 畸形数据源
 */
const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, function (event) {
  if (event.action === '${action}') return Promise.resolve(${expr})
  return Promise.reject(new Error('bad action'))
})
send(EVENT_NAMES.inited, { status: true, sources: ${sources} })
`;
}

test('parseLxDuration / normalizeLxSearchResult：畸形条目被丢弃，脏字段降级成安全默认值', () => {
  const { normalizeLxSearchResult, parseLxDuration, buildLxMusicInfo } = require('../src/api/sourcePlugins/lxCompat');

  for (const bad of [null, undefined, 42, 'str', [], {}, { id: 'x' }, { title: '有标题没 id' }]) {
    assert.equal(normalizeLxSearchResult('wy', bad, 'netease'), null, `畸形条目应被丢弃: ${JSON.stringify(bad)}`);
  }

  assert.equal(parseLxDuration('04:29'), 269000);
  assert.equal(parseLxDuration(269), 269000, '小于 10000 的数字按秒');
  assert.equal(parseLxDuration(269000), 269000, '大数字按毫秒');
  assert.equal(parseLxDuration('不是时间'), 0);
  assert.equal(parseLxDuration(null), 0);

  const weird = normalizeLxSearchResult('wy', {
    id: ' 42 ',
    title: ' 晴天 ',
    singer: [{ name: '周杰伦' }, null, '方文山'],
    duration: '不是时间',
    cover: null,
  }, 'netease');
  assert.equal(weird.id, '42', 'id 去首尾空白');
  assert.equal(weird.title, '晴天');
  assert.equal(weird.artist, '周杰伦 / 方文山', '歌手数组拍平成字符串，空项跳过');
  assert.equal(weird.duration, 0, '非法时长按 0，不写 NaN');
  assert.equal(weird.cover, '');
  assert.equal(weird.musicInfo.songmid, '42');
  assert.equal(weird.musicInfo.name, '晴天');

  assert.equal(buildLxMusicInfo({ source: 'unknown-platform', id: '1', title: 'x' }), null);
  assert.equal(buildLxMusicInfo({ source: 'netease', id: '   ', title: 'x' }), null);
});

test('runtime.search：源返回 null / 字符串 / 非数组列表 / 脏条目时收敛为空数组或有效条目', async () => {
  for (const expr of ['null', `'oops'`, `{ list: 'not-array', songs: 123 }`]) {
    const built = buildLxRuntime({ script: lxFixtureReturning('search', expr), request: okRequest, logger: null });
    assert.equal(built.ok, true, built.errors && built.errors.join(';'));
    assert.deepEqual(await built.runtime.search('wy', '歌', 1), [], `返回值 ${expr} 应收敛为空列表`);
    built.runtime.destroy();
  }

  const mixed = `{ songs: [null, {}, { id: 'ok-1', title: '能播的', artist: '歌手', duration: 200 }, { songmid: 'mid-2', name: '缺歌手' }] }`;
  const built = buildLxRuntime({ script: lxFixtureReturning('search', mixed), request: okRequest, logger: null });
  const list = await built.runtime.search('wy', '歌', 1);
  assert.equal(list.length, 2, '只保留有 id + 标题的条目');
  assert.equal(list[0].id, 'ok-1');
  assert.equal(list[0].duration, 200000);
  assert.equal(list[1].id, 'mid-2');
  assert.equal(list[1].artist, '');
  assert.equal(list[1].musicInfo.name, '缺歌手');
  built.runtime.destroy();
});

test('runtime.resolveUrl：源返回对象 / 非 http 地址 / 超长地址都被拒，合法地址去空白后返回', async () => {
  const cases = [
    [`({ url: 'https://cdn.example.com/a.mp3' })`, /未返回直链字符串/],
    [`'javascript:alert(1)'`, /非法/],
    [`'ftp://cdn.example.com/a.mp3'`, /非法/],
    [`'https://cdn.example.com/' + 'a'.repeat(5000)`, /非法/],
  ];
  for (const [expr, pattern] of cases) {
    const built = buildLxRuntime({ script: lxFixtureReturning('musicUrl', expr), request: okRequest, logger: null });
    assert.equal(built.ok, true, built.errors && built.errors.join(';'));
    await assert.rejects(() => built.runtime.resolveUrl('wy', '128k', { songmid: 'ok-1' }), pattern, `返回值 ${expr} 应被拒`);
    built.runtime.destroy();
  }

  const okBuilt = buildLxRuntime({ script: lxFixtureReturning('musicUrl', `'  https://cdn.example.com/ok.mp3  '`), request: okRequest, logger: null });
  assert.equal(await okBuilt.runtime.resolveUrl('wy', '128k', { songmid: 'ok-1' }), 'https://cdn.example.com/ok.mp3');
  await assert.rejects(() => okBuilt.runtime.resolveUrl('kg', '128k', {}), /不支持平台/);
  await assert.rejects(() => okBuilt.runtime.resolveUrl('wy', 'flac', {}), /不支持音质/);
  okBuilt.runtime.destroy();
});

test('源声明了平台但音质/动作畸形时编译失败并给出可读原因', () => {
  const badSources = `{
    wy: { name: '网易', type: 'music', actions: ['musicUrl'], qualitys: '128k' },
    tx: { name: 'QQ', type: 'music', actions: ['lyric'], qualitys: ['128k'] },
    kg: { name: '酷狗', type: 'video', actions: ['musicUrl'], qualitys: ['128k'] },
  }`;
  const built = buildLxRuntime({ script: lxFixtureReturning('musicUrl', `'https://cdn.example.com/a.mp3'`, badSources), request: okRequest, logger: null });
  assert.equal(built.ok, false);
  assert.match((built.errors || []).join(' '), /未声明任何可用平台/);
});
