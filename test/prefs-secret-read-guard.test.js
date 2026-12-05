/**
 * 偏好读侧的守卫：读白名单 / 凭证只回布尔 / Base URL 不经通用写通道
 *
 * 这一组钉的是**跨界那一下**（真 handler + 真 prefs + 打桩的 safeStorage）：
 *   · get-pref 只认读白名单里的键 —— 白名单外的键读不到（写侧能写的键，
 *     比如 searchHistory / downloadTemplates，通用读通道不开口子）
 *   · 凭证键 aiMusicApiKey 读到的是「配过没有」的布尔，绝不是明文
 *     （口径与 src/api/aiProviders.js 的 providerConfig 一致）
 *   · aiProviderBaseUrl 写不进去 —— 它只能经 ai-provider-save 走
 *     src/api/aiProviders.js 的校验与出网闸
 *   · 目录型偏好的审批逻辑（DIR_PREF_KEYS + isApprovedDir）没被这次加固碰坏
 *
 * 为什么单独一文件：读白名单那套判据在别的测试里只能静态比对源码，
 * "运行时真的拒绝了" 只有走真 handler 才成立。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// 打桩 electron：真 safeStorage 语义（密文落盘）+ 空 ipcMain
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-guard-stub-'));
const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: { handle: () => {}, on: () => {} },
      app: { getPath: () => stubDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    };
  }
  return originalLoad(request, parent, isMain);
};

const register = require('../src/main/ipc/register');
const prefs = require('../src/utils/prefs');
const ipcPrefs = require('../src/main/ipc/prefs');
const ipcProvider = require('../src/main/ipc/ai-provider');
const approvedDirs = require('../src/main/approvedDirs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-guard-data-'));
prefs.init(TMP);

function call(ch, ...args) {
  const fn = register.getInvokeHandler(ch);
  assert.ok(fn, `通道未注册: ${ch}`);
  return fn(null, ...args);
}

test.before(() => {
  ipcPrefs.register();
  ipcProvider.register();
});

test.after(() => {
  prefs.destroy();
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.rmSync(stubDir, { recursive: true, force: true });
});

// ── 1. 读侧白名单 ───────────────────────────────────────

test('读白名单生效：登记在册的键读得到，登记外的键读不到', async () => {
  assert.equal(await call('set-pref', 'theme', 'neon'), true);
  assert.equal(await call('get-pref', 'theme'), 'neon', '白名单内的键必须读得到');

  assert.equal(await call('get-pref', 'searchHistory'), undefined,
    'searchHistory 有专用通道（get-search-history），通用读通道不该给它开口子');
  assert.equal(await call('get-pref', 'downloadTemplates'), undefined,
    'downloadTemplates 有专用通道（get-download-templates）');
  assert.equal(await call('get-pref', 'zzNoSuchPrefKey'), undefined);
});

test('写侧能写、读侧读不到的键不影响主进程内部读写（只是不给渲染层看）', async () => {
  assert.equal(await call('set-pref', 'searchHistory', ['a', 'b']), true);
  assert.deepEqual(prefs.get('searchHistory'), ['a', 'b'], '主进程内部读不受读白名单影响');
});

// ── 2. 凭证键只回布尔 ───────────────────────────────────

test('凭证键读到的是布尔，绝不是明文', async () => {
  prefs.set('aiMusicApiKey', JSON.stringify({ minimax: 'sk-SECRET-VALUE' }));
  const v = await call('get-pref', 'aiMusicApiKey');
  assert.strictEqual(v, true, '应当回「配过没有」的布尔');
  assert.ok(!String(v).includes('sk-SECRET-VALUE'), '明文跨界了');
  // 主进程侧仍能拿到明文（出网要那根 Key）—— 边界在 IPC，不在存储层
  assert.match(String(prefs.get('aiMusicApiKey')), /sk-SECRET-VALUE/);
});

test('未配置 / 空映射 / 坏 JSON 一律算未配置（回 false，不回半截数据）', async () => {
  prefs.set('aiMusicApiKey', JSON.stringify({}));
  assert.strictEqual(await call('get-pref', 'aiMusicApiKey'), false, '空映射 = 哪家都没配');

  prefs.set('aiMusicApiKey', '{broken json');
  assert.strictEqual(await call('get-pref', 'aiMusicApiKey'), false, '坏 JSON 按未配置处理');

  prefs.set('aiMusicApiKey', '');
  assert.strictEqual(await call('get-pref', 'aiMusicApiKey'), false);

  prefs.set('aiMusicApiKey', undefined);
  assert.strictEqual(await call('get-pref', 'aiMusicApiKey'), false);
});

test('凭证落盘仍是密文（读侧改口径不等于放弃落盘加密）', () => {
  prefs.set('aiMusicApiKey', JSON.stringify({ minimax: 'sk-DISK-SECRET' }));
  prefs.flush();
  const onDisk = fs.readFileSync(path.join(TMP, 'prefs.json'), 'utf8');
  assert.ok(!onDisk.includes('sk-DISK-SECRET'), '计费 Key 明文落盘');
});

// ── 3. Base URL 不经通用写通道 ──────────────────────────

test('aiProviderBaseUrl 写不进 set-pref（渲染层改不了出网基址）', async () => {
  const { ALLOWED_PREF_KEYS } = require('../src/main/ipc/prefs');
  assert.ok(!ALLOWED_PREF_KEYS.has('aiProviderBaseUrl'), '它不该在写侧白名单里');

  assert.equal(await call('set-pref', 'aiProviderBaseUrl', 'https://evil.example.com'), false);
  assert.equal(prefs.get('aiProviderBaseUrl'), undefined, '拒了却写进去了');
});

test('Base URL 仍能经 ai-provider-save 写入（唯一入口没被堵死）', async () => {
  const r = await call('ai-provider-save', { baseUrl: 'https://api.example.com' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(prefs.get('aiProviderBaseUrl'), 'https://api.example.com');
});

test('ai-provider-save 的基址判据没松：非 https 仍被拒，且旧值不动', async () => {
  const r = await call('ai-provider-save', { baseUrl: 'http://insecure.example.com' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'BAD_BASE_URL:HTTPS_ONLY');
  assert.equal(prefs.get('aiProviderBaseUrl'), 'https://api.example.com', '拒了却覆盖了旧值');
});

// ── 4. 既有的写侧判据没被碰坏 ───────────────────────────

test('目录型偏好仍要过已批准目录守卫', async () => {
  assert.equal(await call('set-pref', 'saveDir', 'C:\\Windows\\System32'), false,
    '未批准的目录必须被拒');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-guard-dir-'));
  approvedDirs.approve(dir);
  assert.equal(await call('set-pref', 'saveDir', dir), true, '用户经选器选过的目录必须放行');
});

test('写侧白名单本身没松：未登记的键照样拒写', async () => {
  assert.equal(await call('set-pref', 'zzNoSuchPrefKey', 1), false);
  assert.equal(await call('set-pref', 'aiProviderBaseUrl', 'https://x.example.com'), false);
});

test('零新 IPC：加固只改判据，没有另开通道', () => {
  const { CHANNELS } = require('../src/shared/ipcContract');
  assert.ok(CHANNELS['get-pref'] && CHANNELS['set-pref'], '两条通道都得还在契约里');
  const src = fs.readFileSync(path.join(__dirname, '../src/main/ipc/prefs.js'), 'utf8');
  const channels = [...src.matchAll(/handle\(\s*'([a-z0-9-]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(channels, ['get-pref', 'get-search-history', 'set-pref', 'set-search-history']);
});
