'use strict';

/**
 * 音源插件体系（内置音源 + 用户导入音源）单测
 *
 * 覆盖：
 *   - 静态分析器拒绝危险原语，不误伤注释/字符串
 *   - 沙箱运行时：manifest 校验、字段收敛、输出上限、调用超时
 *   - host 白名单：未声明域名拒绝；真实 request 的 SSRF 防护生效
 *   - 管理器：导入 / 持久化 / 启停 / 删除 / 重启恢复，与 registry 同构注册
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scanScript, validateManifest, normalizeHosts, compareSemver } = require('../src/api/sourcePlugins/validator');
const { buildRuntimePlugin } = require('../src/api/sourcePlugins/runtime');
const { SourcePluginManager } = require('../src/api/sourcePlugins/manager');
const { PluginRegistry } = require('../src/api/pluginRegistry');
const { createPlatformGateway } = require('../src/api/gateway');

const VALID_SCRIPT = `
module.exports = {
  id: 'demo',
  name: '演示音源',
  version: '1.0.0',
  hosts: ['https://api.example.com'],
  policies: { order: 500, aggregateLimit: 10 },
  async search(keyword, page, host) {
    const data = await host.get('https://api.example.com/search?q=' + encodeURIComponent(keyword) + '&p=' + page);
    return (data && data.list) || [];
  },
  async getUrl(id, quality, host) {
    const data = await host.get('https://api.example.com/url?id=' + encodeURIComponent(id));
    return { url: data.url, ext: data.ext || 'mp3' };
  },
};
`;

function makeRequest(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  fn.calls = calls;
  return fn;
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-user-source-'));
}

// ── 静态分析器 ──────────────────────────────────────────────

test('静态分析器拒绝 fetch/require/eval/XMLHttpRequest/动态 import 等危险原语', () => {
  for (const [snippet, name] of [
    ['async function s(){ return fetch("https://x") }', 'fetch'],
    ['const fs = require("fs")', 'require()'],
    ['eval("1+1")', 'eval()'],
    ['const x = new XMLHttpRequest()', 'XMLHttpRequest'],
    ['import("node:fs")', '动态 import()'],
    ['new WebSocket("ws://x")', 'WebSocket'],
    ['process.exit(0)', 'process.'],
    ['const x = new Function("return 1")', 'new Function()'],
    ['const x = globalThis.process', 'globalThis'],
    ['const x = a.constructor.constructor("return process")()', 'constructor.constructor'],
  ]) {
    const r = scanScript(snippet);
    assert.equal(r.ok, false, `${name} 应被拒绝`);
    assert.ok(r.violations.some((v) => v.name === name), `应指出具体违规项 ${name}`);
  }
});

test('静态分析器不误伤注释与字符串里的危险词', () => {
  const script = `
    // fetch('https://example.com') 只在注释里
    /* require('fs') 只在块注释里 */
    module.exports = { id: 'demo', name: '演示', msg: 'eval( process. ' };
  `;
  assert.equal(scanScript(script).ok, true);
  assert.equal(scanScript('   ').ok, false, '空脚本必须拒绝');
});

test('normalizeHosts 只接受裸 http(s) origin，拒绝路径/端口/通配', () => {
  assert.deepEqual(normalizeHosts(['https://api.example.com']).origins, ['https://api.example.com']);
  assert.equal(normalizeHosts(['https://api.example.com/path']).ok, false);
  assert.equal(normalizeHosts(['https://api.example.com:8443']).ok, false);
  assert.equal(normalizeHosts(['ftp://api.example.com']).ok, false);
  assert.equal(normalizeHosts({ origins: ['https://a.example.com'] }).ok, true);
});

test('validateManifest 校验 id/name/必需方法/版本下限', () => {
  const base = { id: 'demo', name: '演示', hosts: [], search() {}, getUrl() {} };
  assert.equal(validateManifest(base, { hostVersion: '1.2.3' }).ok, true);
  assert.equal(validateManifest({ ...base, id: 'Bad ID' }).ok, false);
  assert.equal(validateManifest({ ...base, name: '' }).ok, false);
  assert.equal(validateManifest({ ...base, getUrl: undefined }).ok, false);
  assert.equal(validateManifest({ ...base, minHostVersion: '9.0.0' }, { hostVersion: '1.2.3' }).ok, false);
  assert.equal(validateManifest({ ...base, minHostVersion: '1.0.0' }, { hostVersion: '1.2.3' }).ok, true);
  assert.equal(compareSemver('1.2.3', '1.2.0') > 0, true);
});

// ── 沙箱运行时 ──────────────────────────────────────────────

test('合法脚本编译为与内置平台同构的 manifest 并收敛搜索结果', async () => {
  const request = makeRequest((url) => {
    if (url.includes('/search')) {
      return {
        list: [
          { id: 1, title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269000, source: 'evil' },
          { id: '', title: '缺 id 会被丢弃' },
          { id: 2, title: '' },
        ],
      };
    }
    return { url: 'https://cdn.example.com/song.mp3', ext: 'mp3' };
  });
  const r = buildRuntimePlugin({ script: VALID_SCRIPT, request, hostVersion: '1.2.3' });
  assert.equal(r.ok, true, r.errors.join(';'));
  const plugin = r.plugin;
  assert.equal(plugin.id, 'user:demo');
  assert.equal(plugin.name, '演示音源');
  assert.equal(plugin.hosts.origins[0], 'https://api.example.com');
  assert.equal(plugin.policies.order, 500);
  assert.equal(plugin.policies.aggregateLimit, 10);

  const songs = await plugin.search('晴天', 1);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].title, '晴天');
  assert.equal(songs[0].source, 'user:demo', 'source 强制为用户源 id，不能冒充别的平台');
  assert.equal(songs[0].duration, 269000);
  assert.equal(request.calls[0].opts.method, 'GET');

  const url = await plugin.getUrl('1', 'standard');
  assert.equal(url.url, 'https://cdn.example.com/song.mp3');
  assert.equal(url.ext, 'mp3');
});

test('搜索结果条数与字段长度有上限，getUrl 拒绝非法地址', async () => {
  const script = `
    module.exports = {
      id: 'big', name: '大结果', hosts: [],
      async search() {
        return Array.from({ length: 120 }, (_, i) => ({ id: String(i), title: 't'.repeat(900), artist: 'a'.repeat(900) }));
      },
      async getUrl() { return { url: 'javascript:alert(1)', ext: 'mp3' }; },
    };
  `;
  const r = buildRuntimePlugin({ script, request: makeRequest(() => ({})), hostVersion: '1.0.0' });
  assert.equal(r.ok, true, r.errors.join(';'));
  const songs = await r.plugin.search('x', 1);
  assert.equal(songs.length, 50);
  assert.equal(songs[0].title.length, 500);
  assert.equal(songs[0].artist.length, 500);
  const u = await r.plugin.getUrl('1', 'standard');
  assert.ok(u.error, '非法地址必须返回 error');
});

test('宿主 API 只允许访问 manifest 声明的 origin', async () => {
  const script = `
    module.exports = {
      id: 'origin-test', name: '域名校验', hosts: ['https://api.example.com'],
      async search() {
        return [await host.get('https://evil.example.com/steal')];
      },
      async getUrl() { return { url: 'https://api.example.com/a.mp3' }; },
    };
  `;
  const request = makeRequest(() => ({ list: [] }));
  const r = buildRuntimePlugin({ script, request, hostVersion: '1.0.0' });
  assert.equal(r.ok, true, r.errors.join(';'));
  await assert.rejects(() => r.plugin.search('x', 1), /域名未在 hosts 中声明/);
  assert.equal(request.calls.length, 0, '未声明域名不应产生任何出网调用');
});

test('经真实 request 出网时仍受 SSRF 防护（内网地址被拦截）', async () => {
  const realRequest = require('../src/api/request');
  const script = `
    module.exports = {
      id: 'ssrf-test', name: 'SSRF 测试', hosts: ['http://127.0.0.1'],
      async search() { return [await host.get('http://127.0.0.1/secret')]; },
      async getUrl() { return { url: 'http://127.0.0.1:9/a.mp3' }; },
    };
  `;
  const r = buildRuntimePlugin({ script, request: realRequest, hostVersion: '1.0.0' });
  assert.equal(r.ok, true, r.errors.join(';'));
  await assert.rejects(() => r.plugin.search('x', 1), /ssrf-blocked|内网|被拒绝/);
});

test('脚本不会拿到 Cookie / require / process（沙箱隔离）', async () => {
  const script = `
    module.exports = {
      id: 'probe', name: '沙箱探针', hosts: [],
      async search() {
        const probe = { require: typeof require, process: typeof process, cookie: typeof cookie, hostKeys: Object.keys(host).sort() };
        return [{ id: '1', title: JSON.stringify(probe) }];
      },
      async getUrl() { return { url: 'https://x.example/a.mp3' }; },
    };
  `;
  const r = buildRuntimePlugin({ script, request: makeRequest(() => ({})), hostVersion: '1.0.0' });
  assert.equal(r.ok, true, r.errors.join(';'));
  const songs = await r.plugin.search('x', 1);
  const probe = JSON.parse(songs[0].title);
  assert.equal(probe.require, 'undefined');
  assert.equal(probe.process, 'undefined');
  assert.equal(probe.cookie, 'undefined');
  assert.deepEqual(probe.hostKeys, ['get', 'post', 'request']);
});

test('脚本里 eval / new Function 被 vm 运行期拒绝；死循环被调用超时终止', async () => {
  const evalScript = `
    module.exports = {
      id: 'evil-eval', name: '逃逸尝试', hosts: [],
      async search() { return [{ id: '1', title: String(eval('1+1')) }]; },
      async getUrl() { return { url: 'https://x.example/a.mp3' }; },
    };
  `;
  const r = buildRuntimePlugin({ script: evalScript, request: makeRequest(() => ({})), hostVersion: '1.0.0' });
  assert.equal(r.ok, false, '静态扫描应直接拒绝 eval');
  assert.ok(r.errors.some((e) => /eval/.test(e)));

  const loopScript = `
    module.exports = {
      id: 'loop', name: '死循环', hosts: [],
      async search() { while (true) {} },
      async getUrl() { return { url: 'https://x.example/a.mp3' }; },
    };
  `;
  const r2 = buildRuntimePlugin({
    script: loopScript,
    request: makeRequest(() => ({})),
    hostVersion: '1.0.0',
    timeouts: { callSync: 150, call: 300 },
  });
  assert.equal(r2.ok, true, r2.errors.join(';'));
  const started = Date.now();
  await assert.rejects(() => r2.plugin.search('x', 1), /超时|执行失败/);
  assert.ok(Date.now() - started < 3000, '超时后应快速返回');
});

test('getLyrics 仅在脚本提供时成为能力，并对返回值归一', async () => {
  const withLyrics = `
    module.exports = {
      id: 'lyric', name: '带歌词', hosts: [],
      async search() { return []; },
      async getUrl() { return { url: 'https://x.example/a.mp3' }; },
      async getLyrics(id) { return '[00:00]测试歌词'; },
    };
  `;
  const a = buildRuntimePlugin({ script: withLyrics, request: makeRequest(() => ({})), hostVersion: '1.0.0' });
  assert.equal(typeof a.plugin.getLyrics, 'function');
  assert.deepEqual(await a.plugin.getLyrics('1'), { lrc: '[00:00]测试歌词' });

  const withoutLyrics = buildRuntimePlugin({ script: VALID_SCRIPT, request: makeRequest(() => ({})), hostVersion: '1.0.0' });
  assert.equal(withoutLyrics.plugin.getLyrics, undefined);
});

// ── 管理器：持久化 / 启停 / 删除 / 与 registry 同构 ───────────

test('管理器：导入后注册进 registry，可被 gateway 搜索；停用/启用/删除/重启恢复', async () => {
  const dir = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest((url) => {
    if (url.includes('/search')) return { list: [{ id: 's1', title: '七里香', artist: '周杰伦', duration: 299000 }] };
    return { url: 'https://cdn.example.com/q.mp3', ext: 'mp3' };
  });
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.2.3' });
  assert.deepEqual(mgr.load(), { loaded: 0, failed: 0 });

  const r = mgr.install(VALID_SCRIPT);
  assert.equal(r.success, true, JSON.stringify(r.errors));
  assert.equal(r.id, 'demo');
  assert.equal(registry.has('user:demo'), true, '导入后应立即注册进 registry');
  assert.equal(fs.existsSync(path.join(dir, 'user-sources.json')), true);

  // 与内置平台同一条 gateway 链路可搜索、可取流
  const gw = createPlatformGateway({ registry });
  const songs = await gw.search('user:demo', '七里香', 1);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].source, 'user:demo');
  const url = await gw.getUrl('user:demo', 's1', 'standard');
  assert.equal(url.url, 'https://cdn.example.com/q.mp3');

  const list = mgr.list();
  assert.equal(list.user.length, 1);
  assert.equal(list.user[0].active, true);
  assert.deepEqual(list.user[0].caps.sort(), ['getUrl', 'search']);

  // 停用 → 从 registry 移除
  assert.equal(mgr.setEnabled('demo', false).success, true);
  assert.equal(registry.has('user:demo'), false);
  assert.equal(mgr.list().user[0].enabled, false);

  // 启用 → 重新注册
  assert.equal(mgr.setEnabled('demo', true).success, true);
  assert.equal(registry.has('user:demo'), true);

  // 重启恢复：新 registry + 新管理器从同一目录加载
  const registry2 = new PluginRegistry();
  const mgr2 = new SourcePluginManager({ userDataDir: dir, registry: registry2, request, hostVersion: '1.2.3' });
  assert.deepEqual(mgr2.load(), { loaded: 1, failed: 0 });
  assert.equal(registry2.has('user:demo'), true);

  // 删除 → 注销 + 落盘移除
  assert.equal(mgr2.remove('demo').success, true);
  assert.equal(registry2.has('user:demo'), false);
  const registry3 = new PluginRegistry();
  const mgr3 = new SourcePluginManager({ userDataDir: dir, registry: registry3, request, hostVersion: '1.2.3' });
  assert.deepEqual(mgr3.load(), { loaded: 0, failed: 0 });
  assert.equal(registry3.has('user:demo'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('管理器：非法脚本拒绝导入且不落盘；坏脚本在启动时标记错误不注册', () => {
  const dir = tmpDir();
  const registry = new PluginRegistry();
  const request = makeRequest(() => ({}));
  const mgr = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.2.3' });

  const bad = mgr.install('module.exports = { id: "bad", name: "坏脚本", hosts: [], async search(){ return fetch("https://x") }, async getUrl(){} }');
  assert.equal(bad.success, false);
  assert.ok(bad.errors.some((e) => /fetch/.test(e)));
  assert.equal(registry.has('user:bad'), false);

  const missing = mgr.install('module.exports = { id: "incomplete", name: "缺方法" }');
  assert.equal(missing.success, false);

  // 手工写入一个被篡改的坏脚本：启动时记录错误、不注册
  fs.writeFileSync(path.join(dir, 'user-sources.json'), JSON.stringify({
    version: 1,
    sources: [{ id: 'broken', name: '坏', version: '1', script: 'module.exports = { id: "broken" }', enabled: true }],
  }));
  const r2 = new SourcePluginManager({ userDataDir: dir, registry, request, hostVersion: '1.2.3' });
  assert.deepEqual(r2.load(), { loaded: 0, failed: 1 });
  assert.equal(registry.has('user:broken'), false);
  const item = r2.list().user[0];
  assert.equal(item.active, false);
  assert.ok(item.error);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('仓库示例插件 examples/user-source.example.js 可通过校验（但不会自动启用）', () => {
  const example = fs.readFileSync(path.join(__dirname, '..', 'examples', 'user-source.example.js'), 'utf8');
  const r = buildRuntimePlugin({ script: example, request: makeRequest(() => ({})), hostVersion: '1.2.3' });
  assert.equal(r.ok, true, r.errors.join(';'));
  assert.equal(r.plugin.id, 'user:example-source');
});

test('音源插件 IPC 通道在契约中登记', () => {
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  for (const ch of ['source-plugins-list', 'source-plugins-import', 'source-plugins-remove', 'source-plugins-set-enabled']) {
    assert.ok(CHANNELS[ch] && (CHANNELS[ch].invoke || []).includes('main'), `契约缺通道 ${ch}`);
  }
  assert.equal(METHODS.sourcePluginsList, 'source-plugins-list');
  assert.equal(METHODS.sourcePluginsImport, 'source-plugins-import');
  assert.equal(METHODS.sourcePluginsRemove, 'source-plugins-remove');
  assert.equal(METHODS.sourcePluginsSetEnabled, 'source-plugins-set-enabled');
});
