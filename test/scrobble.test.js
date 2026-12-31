/**
 * 听歌记录（Last.fm / ListenBrainz）：协议纯函数 + 主进程服务（注入 fetch）。
 *
 * 不触网：所有出网经 mock fetch，断言签名、请求形状、账号状态与错误处理；
 * 凭证明文既不进 status，也只在 SECRET_KEYS 通道里落盘。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const protocol = require('../src/main/scrobble/protocol');
const { createScrobbleService, NONPORTABLE_KEYS } = require('../src/main/scrobble/service');
const prefs = require('../src/utils/prefs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'musicdl-scrobble-'));
prefs.init(TMP);

test.after(() => {
  prefs.destroy();
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ── 协议纯函数 ─────────────────────────────────────────────

test('Last.fm 签名：按参数名升序拼接 + secret 取 md5，format/callback 不参与', () => {
  assert.equal(
    protocol.signLastfm({ method: 'auth.getToken', api_key: 'abc' }, 'secret'),
    'f86444211049e605f18c05a5964aabfc',
  );
  const a = protocol.signLastfm({ api_key: 'abc', method: 'auth.getToken', format: 'json', callback: 'x' }, 'secret');
  assert.equal(a, 'f86444211049e605f18c05a5964aabfc');
});

test('lastfmSignedParams：带 sk 与 api_sig，空值省略', () => {
  const p = protocol.lastfmSignedParams('track.scrobble', {
    artist: '周杰伦', track: '晴天', timestamp: '1700000000', album: '',
  }, { apiKey: 'k', apiSecret: 's', sessionKey: 'sk1' });
  assert.equal(p.method, 'track.scrobble');
  assert.equal(p.api_key, 'k');
  assert.equal(p.sk, 'sk1');
  assert.equal(p.track, '晴天');
  assert.equal(p.album, undefined);
  assert.equal(p.api_sig, protocol.signLastfm({ ...p, api_sig: undefined }, 's'));
});

test('Last.fm 授权页地址与 ListenBrainz 载荷形状', () => {
  const url = new URL(protocol.buildLastfmAuthUrl('key x', 'tok'));
  assert.equal(url.origin + url.pathname, 'https://www.last.fm/api/auth/');
  assert.equal(url.searchParams.get('api_key'), 'key x');
  assert.equal(url.searchParams.get('token'), 'tok');

  const ev = protocol.normalizeTrackEvent({
    type: 'scrobble', title: ' 晴天 ', artist: ' 周杰伦 ', album: '叶惠美', duration: 269.6, timestamp: 1700000000,
  });
  assert.equal(ev.title, '晴天');
  assert.equal(ev.duration, 270);
  const lb = protocol.listenbrainzPayload(ev, { version: '1.0.0' });
  assert.equal(lb.listen_type, 'single');
  assert.equal(lb.payload[0].listened_at, 1700000000);
  assert.equal(lb.payload[0].track_metadata.artist_name, '周杰伦');
  assert.equal(lb.payload[0].track_metadata.track_name, '晴天');
  assert.equal(lb.payload[0].track_metadata.release_name, '叶惠美');
  assert.equal(lb.payload[0].track_metadata.additional_info.duration_ms, 270000);

  const now = protocol.listenbrainzPayload({ ...ev, type: 'playing_now' }, {});
  assert.equal(now.listen_type, 'playing_now');
  assert.equal('listened_at' in now.payload[0], false);
});

test('normalizeTrackEvent：缺标题/歌手拒绝，脏值收成安全形状', () => {
  assert.equal(protocol.normalizeTrackEvent({ type: 'scrobble', title: '', artist: 'a' }), null);
  assert.equal(protocol.normalizeTrackEvent({ type: 'scrobble', title: 'a', artist: '  ' }), null);
  assert.equal(protocol.normalizeTrackEvent(null), null);
  const ev = protocol.normalizeTrackEvent({ type: 'weird', title: 't', artist: 'a', duration: 999999 });
  assert.equal(ev.type, 'playing_now');
  assert.equal(ev.duration, 86400);
});

// ── 服务：mock fetch ───────────────────────────────────────

function makeFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = init && init.body ? String(init.body) : '';
    const headers = (init && init.headers) || {};
    const rec = { url: String(url), method: (init && init.method) || 'GET', body, headers };
    calls.push(rec);
    const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

    if (rec.url.startsWith('https://ws.audioscrobbler.com/')) {
      const params = Object.fromEntries(new URLSearchParams(body));
      rec.params = params;
      switch (params.method) {
        case 'auth.getToken': return reply(200, { token: 'tok123' });
        case 'auth.getSession': return reply(200, { session: { name: 'alice', key: 'sess-key' } });
        case 'track.scrobble': return reply(200, { scrobbles: { '@attr': { accepted: 1 } } });
        case 'track.updateNowPlaying': return reply(200, { nowplaying: {} });
        default: return reply(200, { error: 3, message: 'Invalid Method' });
      }
    }
    if (rec.url.endsWith('/1/validate-token')) {
      const ok = headers.Authorization === 'Token good-token';
      return ok
        ? reply(200, { valid: true, user_name: 'bob' })
        : reply(401, { valid: false, error: 'Invalid authorization token.' });
    }
    if (rec.url.endsWith('/1/submit-listens')) {
      rec.json = JSON.parse(body);
      return reply(200, { status: 'ok' });
    }
    return reply(404, {});
  };
  return { fetchImpl, calls };
}

test('完整连接流程：凭据加密落盘、状态不回明文、上报带签名与 Token', async () => {
  const { fetchImpl, calls } = makeFetch();
  const service = createScrobbleService({ prefs, fetchImpl, version: '9.9.9' });

  // 保存凭据
  const saved = service.saveConfig({ lastfmApiKey: 'app-key', lastfmApiSecret: 'app-secret' });
  assert.equal(saved.ok, true);
  assert.equal(saved.status.lastfm.apiKeySet, true);
  assert.equal(saved.status.lastfm.apiSecretSet, true);
  assert.ok(!JSON.stringify(saved).includes('app-secret'), 'status 不得包含 API Secret');
  assert.equal(prefs.hasSecret('lastfmApiSecret'), true);

  // 授权开始 → 待确认 → 完成
  const start = await service.lastfmAuthStart();
  assert.equal(start.ok, true);
  assert.match(start.url, /api_key=app-key/);
  assert.match(start.url, /token=tok123/);
  assert.equal(service.status().lastfm.pendingAuth, true);
  assert.equal(calls.at(-1).params.method, 'auth.getToken');
  assert.equal(calls.at(-1).params.api_sig, protocol.signLastfm(
    { method: 'auth.getToken', api_key: 'app-key' }, 'app-secret'));

  const finish = await service.lastfmAuthFinish();
  assert.equal(finish.ok, true);
  assert.equal(finish.status.lastfm.connected, true);
  assert.equal(finish.status.lastfm.username, 'alice');
  assert.equal(service.status().lastfm.pendingAuth, false);
  assert.equal(prefs.get('lastfmSessionKey'), 'sess-key');

  // ListenBrainz：坏令牌拒绝且不落盘，好令牌通过
  const bad = await service.listenbrainzConnect('bad-token');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'LISTENBRAINZ_INVALID_TOKEN');
  assert.equal(service.status().listenbrainz.connected, false);
  const good = await service.listenbrainzConnect('good-token');
  assert.equal(good.ok, true);
  assert.equal(good.status.listenbrainz.connected, true);
  assert.equal(good.status.listenbrainz.username, 'bob');

  // 启用后上报
  service.saveConfig({ lastfmEnabled: true, listenbrainzEnabled: true });
  const nowPlaying = await service.track({
    type: 'playing_now', title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269,
  });
  assert.equal(nowPlaying.ok, true);
  const lfNow = calls.findLast((c) => c.params && c.params.method === 'track.updateNowPlaying');
  assert.ok(lfNow, '应调用 Last.fm updateNowPlaying');
  assert.equal(lfNow.params.artist, '周杰伦');
  assert.equal(lfNow.params.track, '晴天');
  assert.equal(lfNow.params.sk, 'sess-key');
  const lbNow = calls.find((c) => c.url.endsWith('/1/submit-listens') && c.json.listen_type === 'playing_now');
  assert.ok(lbNow, '应发送 ListenBrainz playing_now');
  assert.equal(lbNow.headers.Authorization, 'Token good-token');
  assert.equal(lbNow.json.listen_type, 'playing_now');
  assert.equal('listened_at' in lbNow.json.payload[0], false);

  const scrob = await service.track({
    type: 'scrobble', title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269, timestamp: 1700000000,
  });
  assert.equal(scrob.ok, true);
  const lfScrob = calls.findLast((c) => c.params && c.params.method === 'track.scrobble');
  assert.equal(lfScrob.params.timestamp, '1700000000');
  assert.equal(lfScrob.params.duration, '269');
  const lbScrob = calls.find((c) => c.url.endsWith('/1/submit-listens') && c.json.listen_type === 'single');
  assert.equal(lbScrob.json.payload[0].listened_at, 1700000000);

  // 关闭后不再出网
  const before = calls.length;
  service.saveConfig({ lastfmEnabled: false, listenbrainzEnabled: false });
  await service.track({ type: 'scrobble', title: 't', artist: 'a', timestamp: 1700000001 });
  assert.equal(calls.length, before, '关闭的提供方不得产生请求');
  assert.equal(service.status().queuePending, 0);

  // 断开
  assert.equal(service.lastfmDisconnect().status.lastfm.connected, false);
  assert.equal(service.listenbrainzDisconnect().status.listenbrainz.connected, false);
});

test('Last.fm API 错误被收成错误码，不让异常穿透上报链路', async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200, json: async () => ({ error: 9, message: 'Invalid session key' }),
  });
  prefs.set('lastfmApiKey', 'k');
  prefs.set('lastfmApiSecret', 's');
  prefs.set('lastfmSessionKey', 'bad');
  prefs.set('lastfmEnabled', true);
  prefs.set('listenbrainzEnabled', false);
  const service = createScrobbleService({ prefs, fetchImpl });
  const r = await service.track({ type: 'scrobble', title: 't', artist: 'a', timestamp: 1700000000 });
  assert.equal(r.ok, false);
  assert.equal(r.results[0].provider, 'lastfm');
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].error, 'LASTFM_API_ERROR');
  assert.equal(r.results[0].detail.apiError, 9);

  const invalid = await service.track({ type: 'scrobble', title: '', artist: 'a' });
  assert.deepEqual(invalid, { ok: false, error: 'INVALID_TRACK' });
});

test('网络异常不抛出，返回 HTTP_ERROR', async () => {
  const fetchImpl = async () => { throw new Error('ECONNRESET'); };
  prefs.set('lastfmApiKey', 'k');
  prefs.set('lastfmApiSecret', 's');
  prefs.set('lastfmSessionKey', 'sk');
  prefs.set('lastfmEnabled', true);
  const service = createScrobbleService({ prefs, fetchImpl });
  const r = await service.listenbrainzConnect('tok');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'HTTP_ERROR');
});

test('听歌记录偏好全部在备份导出排除清单里', () => {
  for (const k of ['lastfmEnabled', 'lastfmApiKey', 'lastfmApiSecret', 'lastfmSessionKey',
    'lastfmUsername', 'lastfmPendingToken', 'listenbrainzEnabled', 'listenbrainzToken',
    'listenbrainzUsername']) {
    assert.ok(NONPORTABLE_KEYS.includes(k), `${k} 必须不随备份导出`);
  }
});

test('离线失败进入持久队列，按退避时间重试，恢复后成功并清空', async () => {
  let now = 1_700_000_000_000;
  let online = false;
  const submitted = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/1/submit-listens')) {
      if (!online) throw new Error('offline');
      submitted.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  prefs.set('lastfmEnabled', false);
  prefs.set('listenbrainzEnabled', true);
  prefs.set('listenbrainzToken', 'good-token');
  prefs.set('scrobbleQueue', []);

  const service = createScrobbleService({ prefs, fetchImpl, now: () => now });
  const event = { type: 'scrobble', title: '晴天', artist: '周杰伦', timestamp: 1700000000 };
  const first = await service.track(event);
  await new Promise((r) => setImmediate(r));
  assert.equal(first.ok, false);
  assert.equal(service.status().queuePending, 1, '离线失败应进入队列');
  assert.equal(prefs.get('scrobbleQueue').length, 1, '队列必须持久化到 prefs');

  // 同一事件重复失败不重复入队
  await service.track(event);
  await new Promise((r) => setImmediate(r));
  assert.equal(service.status().queuePending, 1);

  // 未到退避时间不重发
  now += 1000;
  let r = await service.flushQueue();
  assert.equal(r.sent, 0);
  assert.equal(service.status().queuePending, 1);

  // 到点仍离线：失败，次数 +1、下次退避时间推后
  now += 60_000;
  r = await service.flushQueue();
  assert.equal(r.sent, 0);
  const queued = prefs.get('scrobbleQueue')[0];
  assert.equal(queued.attempts, 2);
  assert.ok(queued.retryAt > now, '退避时间应推后');

  // 模拟重启：新服务实例仍看得到同一条持久化队列
  const restarted = createScrobbleService({ prefs, fetchImpl, now: () => now });
  assert.equal(restarted.status().queuePending, 1);

  // 网络恢复，到点后重试成功并从队列移除
  online = true;
  now = queued.retryAt + 1;
  r = await restarted.flushQueue();
  assert.equal(r.sent, 1);
  assert.equal(restarted.status().queuePending, 0);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].payload[0].listened_at, 1700000000);
  assert.equal(submitted[0].payload[0].track_metadata.track_name, '晴天');
});

test('关闭提供方会丢弃它的离线队列（不再补发）', async () => {
  prefs.set('lastfmEnabled', false);
  prefs.set('listenbrainzEnabled', true);
  prefs.set('listenbrainzToken', 'good-token');
  prefs.set('scrobbleQueue', [{
    id: 'q1', provider: 'listenbrainz',
    event: { type: 'scrobble', title: 't', artist: 'a', timestamp: 1700000000 },
    attempts: 1, retryAt: 0, addedAt: 1,
  }]);
  const service = createScrobbleService({ prefs, fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) });
  const saved = service.saveConfig({ listenbrainzEnabled: false });
  assert.equal(saved.ok, true);
  assert.equal(service.status().queuePending, 0);
});

test('密钥不进备份导出与诊断包', () => {
  const { pickExportablePrefs } = require('../src/main/ipc/cloudSync');
  const { buildDiagnosticsText } = require('../src/utils/diagnosticsBundle');
  const raw = {
    theme: 'dark',
    lastfmEnabled: true,
    lastfmApiKey: 'K-secret-key',
    lastfmApiSecret: 'S-secret-value',
    lastfmSessionKey: 'SS-session-value',
    lastfmUsername: 'alice',
    lastfmPendingToken: 'P-pending-token',
    listenbrainzEnabled: true,
    listenbrainzToken: 'T-listenbrainz-token',
    listenbrainzUsername: 'bob',
    scrobbleQueue: [{ id: '1', provider: 'lastfm', event: { title: 't', artist: 'a', timestamp: 1 }, attempts: 1, retryAt: 2, addedAt: 1 }],
  };
  const { kept } = pickExportablePrefs(raw);
  assert.equal(kept.theme, 'dark');
  for (const k of Object.keys(raw)) {
    if (k === 'theme') continue;
    assert.equal(k in kept, false, `${k} 不得随备份导出`);
  }
  const text = buildDiagnosticsText({
    generatedAt: '2026-12-31T00:00:00Z',
    appInfo: { version: '1.0.0' },
    prefsAll: raw,
    logs: [{ label: 'app', content: 'lastfmApiSecret=S-secret-value listenbrainzToken=T-listenbrainz-token' }],
  });
  for (const secret of ['K-secret-key', 'S-secret-value', 'SS-session-value', 'P-pending-token', 'T-listenbrainz-token']) {
    assert.ok(!text.includes(secret), `诊断包泄漏了 ${secret}`);
  }
});
