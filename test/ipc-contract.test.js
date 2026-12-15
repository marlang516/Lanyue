/**
 * IPC 契约一致性测试（常驻版，取代一次性 scripts/audit-ipc.js）
 *
 * 守护三条不变量：
 *   1. 契约自身合法（方向/窗口/参数规格结构正确）
 *   2. 实现 ↔ 契约不漂移：主进程注册与 webContents.send 的每个通道都
 *      必须声明在契约里；契约里声明的 invoke/send/receive 也必须有实现
 *   3. 渲染层只能看到契约允许的面：musicAPI 方法、兼容桥与二级窗口
 *      miniAPI 的字面通道引用逐一对照契约白名单
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { CHANNELS, METHODS, EVENTS, channelsFor, normalizeArgs, buildContractArg } = require('../src/shared/ipcContract');

const MAIN_INVOKE  = channelsFor('main', 'invoke');
const MAIN_SEND    = channelsFor('main', 'send');
const MAIN_RECEIVE = channelsFor('main', 'receive');
const SEC_SEND     = channelsFor('secondary', 'send');
const SEC_RECEIVE  = channelsFor('secondary', 'receive');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|html)$/.test(p)) out.push(p);
  }
  return out;
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 去掉整行注释后的代码文本（保留行号结构无关，仅供匹配） */
function codeOnly(src) {
  return src.split('\n').filter(l => {
    const t0 = l.trim();
    return !(t0.startsWith('//') || t0.startsWith('*') || t0.startsWith('/*'));
  }).join('\n');
}

const mainFiles = walk(path.join(ROOT, 'src', 'main'))
  .filter(f => !/[\\/]preload(-secondary)?\.js$/.test(f));
const rendererFiles = walk(path.join(ROOT, 'src', 'renderer'));

// ── 收集实现侧清单 ──────────────────────────────────────────

const registeredHandle = new Set(); // handle('ch') / ipcHandle('ch')
const registeredOn = new Set();     // on('ch') / ipcOn('ch')
const sentChannels = new Set();     // webContents.send / safeSend
const rawIpcMain = [];              // 架构违规：绕过 register.js 的裸 ipcMain

for (const f of mainFiles) {
  const src = codeOnly(fs.readFileSync(f, 'utf8'));
  for (const m of src.matchAll(/(?:^|[^.\w])(?:ipcHandle|handle)\(\s*['"]([\w-]+)['"]/g)) registeredHandle.add(m[1]);
  for (const m of src.matchAll(/(?:^|[^.\w])(?:ipcOn|on)\(\s*['"]([\w-]+)['"]/g)) registeredOn.add(m[1]);
  for (const m of src.matchAll(/webContents\.send\(\s*['"]([\w-]+)['"]|(^|[^.\w])safeSend\(\s*['"]([\w-]+)['"]/g)) {
    sentChannels.add(m[1] || m[3]);
  }
  if (!f.endsWith(path.join('ipc', 'register.js'))) {
    for (const m of src.matchAll(/ipcMain\.(handle|on)(?:Once)?\(/g)) rawIpcMain.push(`${path.relative(ROOT, f)}: ipcMain.${m[1]}`);
  }
}

// ── 1. 契约自身 ─────────────────────────────────────────────

test('契约结构合法（方向、窗口、参数规格）', () => {
  const WINS = new Set(['main', 'secondary']);
  for (const [ch, e] of Object.entries(CHANNELS)) {
    const dirs = ['invoke', 'send', 'receive'].filter(d => (e[d] || []).length);
    assert.ok(dirs.length, `${ch}: 至少声明一个方向`);
    for (const d of dirs) {
      for (const w of e[d]) assert.ok(WINS.has(w), `${ch}.${d}: 未知窗口 ${w}`);
    }
    if (e.args) {
      assert.ok(Array.isArray(e.args) && e.args.length > 0, `${ch}: args 必须是非空数组`);
      for (const a of e.args) {
        assert.ok(Array.isArray(a) && typeof a[0] === 'string' && a[1] && typeof a[1].k === 'string',
          `${ch}: 参数规格必须是 [名称, {k}]，得到 ${JSON.stringify(a)}`);
      }
    }
  }
  // 每个 METHODS/EVENTS 引用的通道必须存在且方向正确
  for (const [m, ch] of Object.entries(METHODS)) {
    const e = CHANNELS[ch];
    assert.ok(e, `METHODS.${m} 指向未登记通道 ${ch}`);
    assert.ok((e.invoke || []).includes('main') || (e.send || []).includes('main'),
      `METHODS.${m} → ${ch} 必须是 main 的 invoke 或 send`);
  }
  for (const [m, ch] of Object.entries(EVENTS)) {
    assert.ok((CHANNELS[ch]?.receive || []).includes('main'), `EVENTS.${m} → ${ch} 必须是 main receive`);
  }
});

test('通道数量钉死（意外增删即失败，逼迫改动者过目契约）', () => {
  // 阶段 1 共摘掉 25 条 invoke 通道（每一条都必须连同实现一起消失）：
  //   AI 音乐 7（生成/中断/生成歌词/翻译歌词/历史 3 条）、大模型厂商 2（config/save）、
  //   应用内 AI 助手 3（tools/plan/tool-call）、AI 关联 4（get-song-story / get-taste-profile /
  //   smart-playlist-generate / playlist-audit）、订阅 6（subscribe-*）、转码 2（convert-audio /
  //   cancel-convert-audio）、AI 自然语言找歌 1（nl-search-music）。
  assert.strictEqual(MAIN_INVOKE.size, 90);
  assert.strictEqual(MAIN_SEND.size, 16);
  assert.strictEqual(MAIN_RECEIVE.size, 23); // 阶段 1 摘掉 2 条（subscriptions-updated / convert-audio-progress），阶段 1b 再摘掉 1 条（sleep-timer：睡眠定时随旧层一起放弃）
  assert.strictEqual(SEC_SEND.size, 8); // +desktop-stage-hit（舞台关闭钮的点击孔，仅 secondary）
  assert.strictEqual(SEC_RECEIVE.size, 2);
  assert.strictEqual(Object.keys(METHODS).length, 91); // 阶段 1 摘掉 21 个方法（mcp-* 走 ipcRenderer.invoke，不进 METHODS 语法糖）
});

test('僵尸通道已清除：flush 走 main 直调，扫描进度无人订阅不再空发', () => {
  for (const ch of ['flush-prefs', 'flush-history', 'library-scan-progress']) {
    assert.ok(!CHANNELS[ch], `僵尸通道 ${ch} 应已删除`);
  }
  for (const m of ['windowToggleFullscreen', 'closeDesktopLyric']) {
    assert.ok(!METHODS[m], `死 METHODS 键 ${m} 应已删除`);
  }
  const fsp = require('node:fs');
  const read = (p) => fsp.readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', p), 'utf8');
  assert.doesNotMatch(read('ipc/prefs.js'), /handle\('flush-prefs'/);
  assert.doesNotMatch(read('ipc/history.js'), /handle\('flush-history'/);
  assert.doesNotMatch(read('ipc/library/scan.js'), /library-scan-progress/,
    '无人订阅的进度推送应连发送点一起删，而不是只删契约');
});

// ── 2. 实现 ↔ 契约 ──────────────────────────────────────────

test('主进程注册的通道全部在契约中声明且方向正确', () => {
  for (const ch of registeredHandle) {
    assert.ok(CHANNELS[ch], `handle('${ch}') 未声明在契约`);
    assert.ok((CHANNELS[ch].invoke || []).includes('main'), `handle('${ch}') 但契约未声明 invoke:main`);
  }
  for (const ch of registeredOn) {
    assert.ok(CHANNELS[ch], `on('${ch}') 未声明在契约`);
    assert.ok((CHANNELS[ch].send || []).length, `on('${ch}') 但契约未声明 send`);
  }
});

test('契约的 invoke/send(main) 通道全部有人注册（消灭静默失踪）', () => {
  const missing = [];
  for (const [ch, e] of Object.entries(CHANNELS)) {
    if ((e.invoke || []).includes('main') && !registeredHandle.has(ch)) missing.push(ch);
    if ((e.send || []).length && !registeredOn.has(ch)) missing.push(ch);
  }
  assert.deepStrictEqual(missing, [], `契约通道无人注册: ${missing.join(', ')}`);
});

test('主进程 send 到渲染层的通道都在某个窗口的 receive 清单', () => {
  const bad = [...sentChannels].filter(ch => !(CHANNELS[ch]?.receive || []).length);
  assert.deepStrictEqual(bad, [], `send 了未声明 receive 的通道: ${bad.join(', ')}`);
});

test('契约 receive 通道都有真实发送方（无死事件）', () => {
  const allReceive = new Set([...MAIN_RECEIVE, ...SEC_RECEIVE]);
  const dead = [...allReceive].filter(ch => !sentChannels.has(ch));
  assert.deepStrictEqual(dead, [], `无人发送的 receive 通道: ${dead.join(', ')}`);
});

test('禁止绕过 register.js 裸用 ipcMain.handle/on（统一契约入口）', () => {
  assert.deepStrictEqual(rawIpcMain, [], `发现裸 ipcMain 注册:\n${rawIpcMain.join('\n')}`);
});

// ── 3. 渲染层可见面 ─────────────────────────────────────────

test('渲染层 musicAPI 调用的方法都存在（METHODS/EVENTS/基座）', () => {
  const known = new Set([...Object.keys(METHODS), ...Object.keys(EVENTS), 'invoke', 'version', 'on']);
  const missing = new Set();
  for (const f of rendererFiles) {
    const src = codeOnly(fs.readFileSync(f, 'utf8'));
    for (const m of src.matchAll(/\b(?:window\.)?(?:musicAPI|api)\.(\w+)\s*\(/g)) {
      if (!known.has(m[1])) missing.add(m[1]);
    }
  }
  assert.deepStrictEqual([...missing], [], `渲染层调用了 preload 未暴露的方法: ${[...missing].join(', ')}`);
});

test('渲染层兼容桥 ipcRenderer.invoke/send/on 字面通道都在主窗口契约内', () => {
  const offenders = [];
  for (const f of rendererFiles) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bipcRenderer\.(invoke|send|on)\(\s*['"]([\w-]+)['"]/g)) {
      const [, kind, ch] = m;
      const wl = kind === 'invoke' ? MAIN_INVOKE : kind === 'send' ? MAIN_SEND : MAIN_RECEIVE;
      if (!wl.has(ch)) offenders.push(`${path.relative(ROOT, f)}: ${kind}('${ch}')`);
    }
  }
  assert.deepStrictEqual(offenders, []);
});

test('二级窗口页面（mini/lyric）只使用 secondary 契约通道', () => {
  const pages = ['src/renderer/mini-player.html', 'src/renderer/desktop-lyric.html'];
  const offenders = [];
  for (const p of pages) {
    const src = read(p);
    for (const m of src.matchAll(/miniAPI\.send\(\s*['"]([\w-]+)['"]/g)) {
      if (!SEC_SEND.has(m[1])) offenders.push(`${p}: send('${m[1]}')`);
    }
    for (const m of src.matchAll(/miniAPI\.on\(\s*['"]([\w-]+)['"]/g)) {
      if (!SEC_RECEIVE.has(m[1])) offenders.push(`${p}: on('${m[1]}')`);
    }
  }
  assert.deepStrictEqual(offenders, []);
});

// ── 4. normalizeArgs 单元 ───────────────────────────────────

test('normalizeArgs: 位置参数钳制与默认值', () => {
  assert.deepStrictEqual(
    normalizeArgs('search-music', ['关键词', 'qq', '99999']),
    { ok: true, args: ['关键词', 'qq', 1000] });
  assert.deepStrictEqual(
    normalizeArgs('search-music', []),
    { ok: true, args: [undefined, undefined, 1] });
  assert.deepStrictEqual(
    normalizeArgs('get-download-url', [123, 'qq', 'bogus']),
    { ok: true, args: [123, 'qq', 'standard'] });
});

test('normalizeArgs: 对象/数组形态归一（旧 shim 的替代）', () => {
  assert.deepStrictEqual(
    normalizeArgs('write-local-lrc', [{ filePath: 'a.lrc', lrc: '[00:00]x' }]),
    { ok: true, args: ['a.lrc', '[00:00]x'] });
  assert.deepStrictEqual(
    normalizeArgs('rename-file', [['a', 'b']]),
    { ok: true, args: ['a', 'b'] });
});

test('normalizeArgs: 形状非法统一拒绝', () => {
  assert.strictEqual(normalizeArgs('add-to-queue', ['nope']).ok, false);
  assert.strictEqual(normalizeArgs('batch-fetch-lyrics', ['nope']).ok, false);
  // str 拒绝对象；但允许数字被 String 化
  assert.strictEqual(normalizeArgs('open-external', [{ a: 1 }]).ok, false);
  assert.strictEqual(normalizeArgs('get-pref', [42]).args[0], '42');
});

test('normalizeArgs: 未声明 args 的通道原样透传', () => {
  assert.deepStrictEqual(normalizeArgs('get-version', [1, 2, 3]), { ok: true, args: [1, 2, 3] });
});

test('normalizeArgs: 单数组形态不误伤 arr 型首参', () => {
  // batch-fetch-lyrics 首参本身就是数组：不能把它摊平成多个位置参数
  assert.deepStrictEqual(
    normalizeArgs('batch-fetch-lyrics', [[{ id: 1 }]]),
    { ok: true, args: [[{ id: 1 }]] });
});

// ── 4b. 字段级 shape（save-download-template.template 样板） ──
// template 会被整体持久化并 merge 进既有记录，因此比 obj 多一道字段白名单。
// 其余 obj 通道保持原语义（只判「是不是对象」），这条用例同时钉住两端。

test('normalizeArgs: save-download-template 的 template 走字段级 shape', () => {
  // 合法字段原样通过（不复制、不改写）
  const good = { id: 'tpl_1', name: '按歌手', path: '{artist}/{album}' };
  const ok = normalizeArgs('save-download-template', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 白名单外字段：拒绝，且错误里带通道名与字段名（不然用户/日志无从定位）
  const unknown = normalizeArgs('save-download-template', [{ name: 'x', path: 'y', evil: 1 }]);
  assert.strictEqual(unknown.ok, false);
  assert.match(unknown.error, /save-download-template/);
  assert.match(unknown.error, /evil/);

  // 字段类型不符：同样拒绝，不静默 String 化后落库
  const badType = normalizeArgs('save-download-template', [{ name: 42, path: 'y' }]);
  assert.strictEqual(badType.ok, false);
  assert.match(badType.error, /name/);

  // 对照组：其余 obj 通道仍是「只判对象」，多出来的键不拒绝
  assert.deepStrictEqual(normalizeArgs('save-user-playlist', [{ id: 'pl_1', name: 'x', extra: true }]),
    { ok: true, args: [{ id: 'pl_1', name: 'x', extra: true }] });
});

// ── 4c. 字段级 shape（批次1新增：mcp-audit / get-download-url-smart / check-local-exists） ──
// 合法字段原样通过；白名单外字段与类型不符均拒绝，错误带通道名与字段名。
// 其余 obj 通道保持原语义（只判「是不是对象」），下方对照组同时钉住。

test('normalizeArgs: mcp-audit 的 opts 走字段级 shape', () => {
  // 合法字段原样通过（不复制、不改写）
  const good = { limit: 200 };
  const ok = normalizeArgs('mcp-audit', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 白名单外字段：拒绝，且错误里带通道名与字段名
  const unknown = normalizeArgs('mcp-audit', [{ limit: 100, evil: 1 }]);
  assert.strictEqual(unknown.ok, false);
  assert.match(unknown.error, /mcp-audit/);
  assert.match(unknown.error, /evil/);

  // 字段类型不符：拒绝
  const badType = normalizeArgs('mcp-audit', [{ limit: 'abc' }]);
  assert.strictEqual(badType.ok, false);
  assert.match(badType.error, /limit/);
});

test('normalizeArgs: get-download-url-smart 的 options 走字段级 shape', () => {
  // 合法对象原样通过（不复制、不改写）
  const good = { allowToggleSource: true, isRefresh: false };
  const ok = normalizeArgs('get-download-url-smart', [{ id: 1 }, 'lossless', good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[2], good);

  // 白名单外字段：拒绝，且错误带通道名与字段名
  const unknown = normalizeArgs('get-download-url-smart', [{ id: 1 }, 'lossless', { allowToggleSource: true, evil: 1 }]);
  assert.strictEqual(unknown.ok, false);
  assert.match(unknown.error, /get-download-url-smart/);
  assert.match(unknown.error, /evil/);

  // 字段类型不符：拒绝
  const badType = normalizeArgs('get-download-url-smart', [{ id: 1 }, 'lossless', { allowToggleSource: 'yes' }]);
  assert.strictEqual(badType.ok, false);
  assert.match(badType.error, /allowToggleSource/);

  // 非对象应被拒绝
  const notObj = normalizeArgs('get-download-url-smart', [{ id: 1 }, 'lossless', 'not-object']);
  assert.strictEqual(notObj.ok, false);
});

// ── 4d. 字段级 shape（批次2：mcp-set-config / cloud-sync-config-set / update-id3-tags） ──
// 这三个写通道原先是 t.shape({ fields: {} }) 开放对象（等价 t.obj），统一钳制偏浅。
// 现在按 handler 实际读取 / 落库的字段开白名单：合法字段原样通过，未知字段与类型不符
// 在进 handler 前就拒绝；required 留空，缺字段的产品级提示仍由 handler 回。

test('normalizeArgs: mcp-set-config 的 cfg 走字段级 shape', () => {
  const good = { enabled: true, port: 42000, rotateToken: false };
  const ok = normalizeArgs('mcp-set-config', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 增量更新：只带部分字段 / 空对象都合法（handler 按存在的键写）
  assert.strictEqual(normalizeArgs('mcp-set-config', [{ port: 9000 }]).ok, true);
  assert.strictEqual(normalizeArgs('mcp-set-config', [{ rotateToken: true }]).ok, true);
  assert.strictEqual(normalizeArgs('mcp-set-config', [{}]).ok, true);

  const unknown = normalizeArgs('mcp-set-config', [{ enabled: true, evil: 1 }]);
  assert.strictEqual(unknown.ok, false);
  assert.match(unknown.error, /mcp-set-config/);
  assert.match(unknown.error, /evil/);

  // port 必须是数字（shape 字段只判不转，不静默把 "42000" 数字符串化）
  const badPort = normalizeArgs('mcp-set-config', [{ port: '42000' }]);
  assert.strictEqual(badPort.ok, false);
  assert.match(badPort.error, /port/);

  const badEnabled = normalizeArgs('mcp-set-config', [{ enabled: 'yes' }]);
  assert.strictEqual(badEnabled.ok, false);
  assert.match(badEnabled.error, /enabled/);
});

test('normalizeArgs: cloud-sync-config-set 的 cfg 走字段级 shape', () => {
  const good = { url: 'https://dav.example.com/remote.php/dav', user: 'alice', pass: 'secret', allowInsecure: false };
  const ok = normalizeArgs('cloud-sync-config-set', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 部分字段 / 空对象合法：缺 pass 表示保持原密码、空串表示清除，语义在 handler
  assert.strictEqual(normalizeArgs('cloud-sync-config-set', [{ url: 'http://127.0.0.1:8080' }]).ok, true);
  assert.strictEqual(normalizeArgs('cloud-sync-config-set', [{}]).ok, true);

  // hasPass / lastSyncAt 是 config-get 的只读回显，不是写入字段：整包回传也拒绝，
  // 避免读接口的派生字段被当成配置落库。
  const echo = normalizeArgs('cloud-sync-config-set', [{ url: 'https://x', hasPass: true, lastSyncAt: 1 }]);
  assert.strictEqual(echo.ok, false);
  assert.match(echo.error, /cloud-sync-config-set/);
  assert.match(echo.error, /hasPass|lastSyncAt/);

  const badAllow = normalizeArgs('cloud-sync-config-set', [{ allowInsecure: 1 }]);
  assert.strictEqual(badAllow.ok, false);
  assert.match(badAllow.error, /allowInsecure/);

  const badUrl = normalizeArgs('cloud-sync-config-set', [{ url: 42 }]);
  assert.strictEqual(badUrl.ok, false);
  assert.match(badUrl.error, /url/);
});

test('normalizeArgs: update-id3-tags 的 tags 走字段级 shape', () => {
  const good = { title: '歌名', artist: '歌手', album: '专辑', year: '2024', genre: 'Rock' };
  const ok = normalizeArgs('update-id3-tags', ['F:/Music/a.mp3', good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[1], good);

  // year 跨 string|number：domain 用 String(year) 归一，数字年份不能被契约误拒
  assert.strictEqual(normalizeArgs('update-id3-tags', ['F:/a.mp3', { year: 2024 }]).ok, true);
  // 只改一个字段 / 空 tags 也合法
  assert.strictEqual(normalizeArgs('update-id3-tags', ['F:/a.mp3', { title: 'x' }]).ok, true);
  assert.strictEqual(normalizeArgs('update-id3-tags', ['F:/a.mp3', {}]).ok, true);

  const unknown = normalizeArgs('update-id3-tags', ['F:/a.mp3', { title: 'x', evil: 1 }]);
  assert.strictEqual(unknown.ok, false);
  assert.match(unknown.error, /update-id3-tags/);
  assert.match(unknown.error, /evil/);

  const badTitle = normalizeArgs('update-id3-tags', ['F:/a.mp3', { title: 42 }]);
  assert.strictEqual(badTitle.ok, false);
  assert.match(badTitle.error, /title/);

  const badArtist = normalizeArgs('update-id3-tags', ['F:/a.mp3', { artist: 123 }]);
  assert.strictEqual(badArtist.ok, false);
  assert.match(badArtist.error, /artist/);
});

test('bridge.gen.d.ts 的 updateId3Tags 与契约字段级 shape 一致（不再是开放 Record）', () => {
  const dts = fs.readFileSync(path.join(ROOT, 'src/renderer/app/core/bridge.gen.d.ts'), 'utf8');
  const spec = CHANNELS['update-id3-tags'].args[1][1];
  assert.strictEqual(spec.k, 'shape');
  assert.deepStrictEqual(Object.keys(spec.fields).sort(), ['album', 'artist', 'genre', 'title', 'year']);
  assert.match(
    dts,
    /"updateId3Tags": \(filePath\?: string, tags\?: \{ "title"\?: string; "artist"\?: string; "album"\?: string; "year"\?: unknown; "genre"\?: string \}\) => Promise<unknown>;/,
  );
  assert.doesNotMatch(dts, /"updateId3Tags": \(filePath\?: string, tags\?: Record</);
});

test('normalizeArgs: check-local-exists 的 payload 走字段级 shape', () => {
  // 合法字段原样通过（不复制、不改写）
  const good = { saveDir: 'C:/music', items: [1, 2, 3] };
  const ok = normalizeArgs('check-local-exists', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 白名单外字段：拒绝，且错误里带通道名与字段名
  const unknown = normalizeArgs('check-local-exists', [{ saveDir: 'C:/music', items: [], evil: 1 }]);
  assert.strictEqual(unknown.ok, false);
  assert.match(unknown.error, /check-local-exists/);
  assert.match(unknown.error, /evil/);

  // 字段类型不符：拒绝
  const badType = normalizeArgs('check-local-exists', [{ saveDir: 123, items: [] }]);
  assert.strictEqual(badType.ok, false);
  assert.match(badType.error, /saveDir/);
});

// 对照组：其余 obj 通道仍是「只判对象」，多出来的键不拒绝
// （add-playlist-to-queue/export-playlist 已在批次 1 升为 shape，不再在此对照组）
test('normalizeArgs: 其余 obj 通道仍只判对象（批次1对照）', () => {
  // save-user-playlist 仍走 t.obj()：白名单外字段不拒绝
  const r1 = normalizeArgs('save-user-playlist', [{ id: 'pl_1', name: 'x', extra: true }]);
  assert.strictEqual(r1.ok, true);
  assert.deepStrictEqual(r1.args[0], { id: 'pl_1', name: 'x', extra: true });
  const r2 = normalizeArgs('save-user-playlist', [{ id: 1, extra: true }]);
  assert.strictEqual(r2.ok, true);
  assert.deepStrictEqual(r2.args[0], { id: 1, extra: true });
});

// ── 4d. 字段级 shape（批次2新增：save-user-playlist / aggregate-cross-source） ──
// 合法字段原样通过；白名单外字段与类型不符均拒绝，错误带通道名与字段名。
// required 缺失拒绝（save-user-playlist 的 name）。其余 obj 通道保持原语义（只判「是不是对象」）。
// （这一组原来还有 convert-audio —— 转码功能整体删除后，那条通道与它的参数规格
//  都不复存在了，所以这里只剩今天仍然活着的 obj 通道。）

test('normalizeArgs: save-user-playlist 的 playlist 走 t.obj()（只判对象）', () => {
  // 合法对象原样通过（不复制、不改写）
  const good = { id: 'pl_1', name: '我的歌单', desc: '心情放松', cover: 'http://x/cover.png', songs: [{ id: 1 }] };
  const ok = normalizeArgs('save-user-playlist', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 白名单外字段不拒绝（t.obj() 只判是不是对象）
  const unknown = normalizeArgs('save-user-playlist', [{ name: 'x', evil: 1 }]);
  assert.strictEqual(unknown.ok, true);
  assert.deepStrictEqual(unknown.args[0], { name: 'x', evil: 1 });

  // 字段类型不符不拒绝（t.obj() 不做字段级校验）
  const badType = normalizeArgs('save-user-playlist', [{ name: 'x', songs: 'not-array' }]);
  assert.strictEqual(badType.ok, true);
  assert.deepStrictEqual(badType.args[0], { name: 'x', songs: 'not-array' });

  // required 缺失不拒绝（t.obj() 不做 required 校验）
  const missing = normalizeArgs('save-user-playlist', [{ id: 'pl_1' }]);
  assert.strictEqual(missing.ok, true);
  assert.deepStrictEqual(missing.args[0], { id: 'pl_1' });

  // 非对象应被拒绝
  const notObj = normalizeArgs('save-user-playlist', ['not-object']);
  assert.strictEqual(notObj.ok, false);
});

test('normalizeArgs: aggregate-cross-source 的 opts 走 t.obj()（只判对象）', () => {
  // 合法对象原样通过（不复制、不改写）
  const good = { sources: ['qq', 'wy'], playlists: ['p1', 'p2'], markDuplicates: true, includeLocal: false, orderMerged: true };
  const ok = normalizeArgs('aggregate-cross-source', [good]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.args[0], good);

  // 白名单外字段不拒绝（t.obj() 只判是不是对象）
  const unknown = normalizeArgs('aggregate-cross-source', [{ sources: ['qq'], evil: 1 }]);
  assert.strictEqual(unknown.ok, true);
  assert.deepStrictEqual(unknown.args[0], { sources: ['qq'], evil: 1 });

  // 字段类型不符不拒绝（t.obj() 不做字段级校验）
  const badType = normalizeArgs('aggregate-cross-source', [{ sources: 'qq', playlists: [] }]);
  assert.strictEqual(badType.ok, true);
  assert.deepStrictEqual(badType.args[0], { sources: 'qq', playlists: [] });

  // required 缺失不拒绝（t.obj() 不做 required 校验）
  const empty = normalizeArgs('aggregate-cross-source', [{}]);
  assert.strictEqual(empty.ok, true);
  assert.deepStrictEqual(empty.args[0], {});

  // 非对象应被拒绝
  const notObj = normalizeArgs('aggregate-cross-source', ['not-object']);
  assert.strictEqual(notObj.ok, false);
});

// 对照组：其余 obj 通道仍只判对象，多出来的键不拒绝
// （add-playlist-to-queue/export-playlist/query-history 已在批次 1 升为 shape，不再在此对照组）
test('normalizeArgs: 其余 obj 通道仍只判对象（批次2对照）', () => {
  // save-user-playlist 仍走 t.obj()：白名单外字段不拒绝
  assert.deepStrictEqual(normalizeArgs('save-user-playlist', [{ payload: { a: 1 }, extra: true }]),
    { ok: true, args: [{ payload: { a: 1 }, extra: true }] });
  assert.deepStrictEqual(normalizeArgs('save-user-playlist', [{ params: { x: 1 }, extra: true }]),
    { ok: true, args: [{ params: { x: 1 }, extra: true }] });
  assert.deepStrictEqual(normalizeArgs('save-user-playlist', [{ opts: { a: 1 }, extra: true }]),
    { ok: true, args: [{ opts: { a: 1 }, extra: true }] });
  assert.deepStrictEqual(normalizeArgs('ai-provider-save', [{ patch: { a: 1 }, extra: true }]),
    { ok: true, args: [{ patch: { a: 1 }, extra: true }] });
});

// ── 5. argv 注入链路（sandbox preload 不能 require 应用文件）──

test('preload 源码禁止 require 应用相对路径（只允许 electron 内置）', () => {
  const preloads = ['src/main/preload.js', 'src/main/preload-secondary.js'];
  const offenders = [];
  for (const p of preloads) {
    const src = codeOnly(read(p));
    for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (m[1].startsWith('.') || m[1].startsWith('/') || (!m[1].startsWith('electron') && !m[1].startsWith('node:'))) {
        offenders.push(`${p}: require('${m[1]}')`);
      }
    }
    assert.ok(/--ipc-contract=/.test(src), `${p} 必须从 process.argv 解析 --ipc-contract`);
  }
  assert.deepStrictEqual(offenders, [], `sandbox 下 preload require 应用文件会 module not found:\n${offenders.join('\n')}`);
});

test('buildContractArg 序列化结果与 channelsFor 一致（注入即契约）', () => {
  for (const win of ['main', 'secondary']) {
    const arg = buildContractArg(win);
    assert.ok(arg.startsWith('--ipc-contract='), `${win}: 必须是 --ipc-contract=<json> 形态`);
    const payload = JSON.parse(arg.slice('--ipc-contract='.length));
    assert.deepStrictEqual(new Set(payload.invoke), channelsFor(win, 'invoke'));
    assert.deepStrictEqual(new Set(payload.send), channelsFor(win, 'send'));
    assert.deepStrictEqual(new Set(payload.receive), channelsFor(win, 'receive'));
    if (win === 'main') {
      assert.deepStrictEqual(payload.methods, METHODS);
      assert.deepStrictEqual(payload.events, EVENTS);
    } else {
      // 二级窗口不带方法表：miniAPI 只有 send/on，攻击面不随 METHODS 膨胀
      assert.deepStrictEqual(payload.methods, {});
      assert.deepStrictEqual(payload.events, {});
    }
  }
});

test('主进程窗口创建处都注入 additionalArguments（漏注入=preload 直接瘫）', () => {
  // M2-T5：主窗口创建已迁至 createWindow.js，main 契约注入也一并迁移
  const createSrc = read('src/main/createWindow.js');
  const windowSrc = read('src/main/ipc/window.js');
  assert.ok(/buildContractArg\('main'\)/.test(createSrc), 'createWindow.js createWindow 未注入 main 契约');
  assert.strictEqual((windowSrc.match(/buildContractArg\('secondary'\)/g) || []).length, 2,
    'window.js 迷你播放器与桌面歌词两处都要注入 secondary 契约');
});

// ── 6. 未映射通道显式豁免白名单（M2-T2） ────────────────────
// CHANNELS 中存在但不在 METHODS ∪ EVENTS 的通道：渲染层无统一 camelCase
// 方法名/事件订阅名，现状通过 ipcRenderer.invoke/send/on 字面通道或
// 二级窗口 miniAPI 直接访问。新增通道若漏声明到 METHODS/EVENTS 且未
// 加入本白名单，测试失败，逼迫改动者过目契约。
const UNMAPPED_ALLOWLIST = new Set([
  // 云同步：渲染层通过 ipcRenderer.invoke 字面通道调用，无 musicAPI 语法糖
  'cloud-sync-config-get',
  'cloud-sync-config-set',
  'cloud-sync-now',
  // MCP 本地服务：设置页/调试面板直接 invoke，无 musicAPI 语法糖
  'mcp-status',
  'mcp-set-config',
  'mcp-audit',
  'mcp-audit-clear',
  'mcp-connect-snippet',
  // 桌面歌词/迷你播放器控制：二级窗口通过 miniAPI.send 字面通道或主进程内部协调，无主窗口 musicAPI 方法
  'desktop-lyric-close',
  'desktop-lyric-lock',
  'desktop-lyric-set-ignore-mouse',
  'desktop-stage-hit',
  'mini-close',
  // 桌面歌词数据推送：仅 secondary 窗口 receive，主窗口无对应 onXxx 订阅
  'desktop-lyric-data',
  // 主进程 → 渲染层事件：由快捷键/定时器触发，渲染层用 ipcRenderer.on 字面监听，无 EVENTS 语法糖
  'focus-search',
  // 自动更新事件：渲染层用 ipcRenderer.on 字面监听，无 EVENTS 语法糖
  'update-available',
  'update-not-available',
  'update-download-progress',
  'update-downloaded',
  'update-error',
]);

test('未映射通道必须在显式豁免白名单中（新增通道漏声明即失败）', () => {
  const mapped = new Set([...Object.values(METHODS), ...Object.values(EVENTS)]);
  const unmapped = Object.keys(CHANNELS).filter((ch) => !mapped.has(ch));

  // 白名单外不得有未映射通道
  const unexpected = unmapped.filter((ch) => !UNMAPPED_ALLOWLIST.has(ch));
  assert.deepStrictEqual(
    unexpected,
    [],
    `发现未在 METHODS/EVENTS 且不在 UNMAPPED_ALLOWLIST 的通道: ${unexpected.join(', ')}\n` +
      '请在 src/shared/ipcContract.js 中补充 METHODS/EVENTS 映射，或在 test/ipc-contract.test.js 的 UNMAPPED_ALLOWLIST 中显式豁免并注明原因。'
  );

  // 白名单内不得有已映射通道（防止白名单腐化）
  const stale = [...UNMAPPED_ALLOWLIST].filter((ch) => mapped.has(ch));
  assert.deepStrictEqual(
    stale,
    [],
    `UNMAPPED_ALLOWLIST 中存在已映射到 METHODS/EVENTS 的通道（应移出白名单）: ${stale.join(', ')}`
  );

  // 白名单内通道必须真实存在于契约
  const phantom = [...UNMAPPED_ALLOWLIST].filter((ch) => !CHANNELS[ch]);
  assert.deepStrictEqual(
    phantom,
    [],
    `UNMAPPED_ALLOWLIST 中存在契约里不存在的通道: ${phantom.join(', ')}`
  );

  // 数量钉死：意外增删即失败
  // 25 → 21：应用内 AI 助手（3 条）与 AI 智能歌单（1 条）这 4 条通道随对应功能整体删除，
  // 契约里已不存在，白名单里留着就是「豁免了一个不存在的通道」。
  // 21 → 20：sleep-timer 随旧渲染层整层删除下线（契约里已不存在），
  // 白名单里同样要跟着删 —— 豁免一个不存在的通道等于给幽灵开口子。
  assert.strictEqual(unmapped.length, 20, `未映射通道数量应为 20，实际 ${unmapped.length}: ${unmapped.join(', ')}`);
  assert.strictEqual(UNMAPPED_ALLOWLIST.size, 20);
});
