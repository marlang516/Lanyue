/**
 * ReplayGain 响度均衡：纯计算 + 音频图接线 + 元数据读取 + 设置入口。
 *
 * 钉住的行为：
 *   - 关 / 单曲 / 专辑 / 智能 四种模式的选取语义（缺标签不猜、智能优先单曲回退专辑）
 *   - 非法 / 缺失标签不炸，极端 dB 钳制，正负增益换算，峰值限制防削波
 *   - 音频图里的 ReplayGain 增益节点与 EQ 链互不覆盖，池内两槽各自独立
 *   - 本地扫描能从 ID3 TXXX 读出 ReplayGain 四个字段
 *   - 设置页 / 播放条徽标 / prefs 读白名单 / 中英文词条已接通
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const rg = await import('../src/renderer/app/core/replayGain.ts');
const { createAudioPool } = await import('../src/renderer/app/core/audioPool.ts');
const { createAudibleSlots } = await import('../src/renderer/app/core/wire.ts');
const { readAudioMetadata, clearMetaCache } = await import('../src/utils/localLibrary.js');

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

function close(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: 期望 ${expected}，实际 ${actual}`);
}

// ── 纯计算 ──────────────────────────────────────────────

test('模式归一化：只认 off/track/album/smart，坏值退回 off', () => {
  assert.equal(rg.normalizeReplayGainMode('track'), 'track');
  assert.equal(rg.normalizeReplayGainMode(' ALBUM '), 'album');
  assert.equal(rg.normalizeReplayGainMode('smart'), 'smart');
  assert.equal(rg.normalizeReplayGainMode('off'), 'off');
  for (const bad of ['', 'normalize', 'constructor', 'toString', '__proto__', null, undefined, 42, {}, []]) {
    assert.equal(rg.normalizeReplayGainMode(bad), 'off', `${String(bad)} 应退回 off`);
  }
});

test('增益 / 峰值解析：数字、dB 字符串、music-metadata 的 {dB,ratio} 都认；非法值当缺失', () => {
  assert.equal(rg.parseGainDb(-7.53), -7.53);
  assert.equal(rg.parseGainDb('-7.53 dB'), -7.53);
  assert.equal(rg.parseGainDb('+3.1'), 3.1);
  assert.equal(rg.parseGainDb({ dB: -5.2, ratio: 0.3 }), -5.2);
  close(rg.parseGainDb({ ratio: 0.5 }), -6.0206, '只有 ratio 时按 20log10 换算');
  for (const bad of ['', 'abc', 'NaN', NaN, Infinity, null, undefined, {}, []]) {
    assert.equal(rg.parseGainDb(bad), null, `${String(bad)} 应被视为缺失`);
  }
  assert.equal(rg.parseGainDb(999), 30, '极端正增益钳到上限');
  assert.equal(rg.parseGainDb(-999), -30, '极端负增益钳到下限');

  assert.equal(rg.parsePeak(0.988), 0.988);
  assert.equal(rg.parsePeak('0.977'), 0.977);
  assert.equal(rg.parsePeak({ ratio: 0.9, dB: -0.9 }), 0.9);
  for (const bad of [0, -1, NaN, Infinity, 'abc', null, undefined, {}]) {
    assert.equal(rg.parsePeak(bad), null, `非法峰值 ${String(bad)} 应被视为缺失`);
  }
});

test('四种模式：单曲/专辑严格用各自标签，智能优先单曲再回退专辑，关恒为 1', () => {
  const full = {
    replayGainTrackDb: -6,
    replayGainAlbumDb: -3,
    replayGainTrackPeak: 0.9,
    replayGainAlbumPeak: 0.95,
  };
  close(rg.replayGainLinear('off', full), 1, '关模式不调整');
  close(rg.replayGainLinear('track', full), Math.pow(10, -6 / 20), '单曲增益');
  close(rg.replayGainLinear('album', full), Math.pow(10, -3 / 20), '专辑增益');
  close(rg.replayGainLinear('smart', full), Math.pow(10, -6 / 20), '智能优先单曲');

  const albumOnly = { replayGainAlbumDb: -3, replayGainAlbumPeak: 0.95 };
  assert.equal(rg.replayGainLinear('track', albumOnly), 1, '单曲模式缺单曲标签不调整');
  close(rg.replayGainLinear('album', albumOnly), Math.pow(10, -3 / 20), '专辑模式用专辑标签');
  close(rg.replayGainLinear('smart', albumOnly), Math.pow(10, -3 / 20), '智能回退专辑标签');

  const trackOnly = { replayGainTrackDb: -6 };
  close(rg.replayGainLinear('track', trackOnly), Math.pow(10, -6 / 20));
  assert.equal(rg.replayGainLinear('album', trackOnly), 1, '专辑模式缺专辑标签不调整');
  close(rg.replayGainLinear('smart', trackOnly), Math.pow(10, -6 / 20));

  const none = {};
  for (const mode of ['off', 'track', 'album', 'smart']) {
    assert.equal(rg.replayGainLinear(mode, none), 1, `${mode} 无标签保持 1`);
  }
});

test('非法/缺失标签：字符串脏值不炸，换算结果仍为 1', () => {
  const dirty = {
    replayGainTrackDb: 'not-a-number',
    replayGainAlbumDb: NaN,
    replayGainTrackPeak: -0.5,
    replayGainAlbumPeak: 'abc',
  };
  assert.equal(rg.effectiveReplayGainDb('track', dirty), null);
  assert.equal(rg.replayGainLinear('smart', dirty), 1);
  assert.equal(rg.replayGainLinear('track', null), 1);
  assert.equal(rg.replayGainLinear('track', undefined), 1);
  assert.equal(rg.replayGainLinear('track', 'oops'), 1);
});

test('峰值限制：正增益会把峰值顶过 1 时按 1/peak 钳制，负增益不受影响', () => {
  close(rg.replayGainLinear('track', { replayGainTrackDb: 6, replayGainTrackPeak: 0.8 }), 1 / 0.8, '1.995×0.8>1 → 1.25');
  close(rg.replayGainLinear('track', { replayGainTrackDb: 6, replayGainTrackPeak: 0.4 }), Math.pow(10, 6 / 20),
    '峰值够低时保留完整正增益');
  close(rg.replayGainLinear('track', { replayGainTrackDb: -12, replayGainTrackPeak: 2 }), Math.pow(10, -12 / 20),
    '负增益不会被峰值限制反向抬高');
  close(rg.replayGainLinear('track', { replayGainTrackDb: 6 }), Math.pow(10, 6 / 20),
    '缺峰值标签时不猜，保留增益本身');
  close(
    rg.replayGainLinear('album', { replayGainAlbumDb: 6, replayGainAlbumPeak: 0.8 }),
    1 / 0.8,
    '专辑模式按专辑峰值钳制',
  );
});

test('有效增益与徽标判定：没选到增益就不算生效', () => {
  const s = { replayGainTrackDb: -4.5 };
  assert.equal(rg.effectiveReplayGainDb('track', s), -4.5);
  assert.equal(rg.effectiveReplayGainDb('album', s), null);
  assert.equal(rg.replayGainActiveFor('track', s), true);
  assert.equal(rg.replayGainActiveFor('album', s), false);
  assert.equal(rg.replayGainActiveFor('off', s), false);
  assert.equal(rg.replayGainActiveFor('smart', {}), false);
});

// ── 音频图 ──────────────────────────────────────────────

function fakeGraphContext() {
  const state = { gains: [], filters: [], sources: [] };
  return {
    state,
    factory() {
      return {
        state: 'running',
        destination: { id: 'dest' },
        resume() { return Promise.resolve(); },
        createMediaElementSource(el) {
          const src = { el, connect() {} };
          state.sources.push(src);
          return src;
        },
        createGain() {
          const node = { gain: { value: 1 }, connect() {} };
          state.gains.push(node);
          return node;
        },
        createBiquadFilter() {
          const node = { type: '', frequency: { value: 0 }, Q: { value: 1 }, gain: { value: 0 }, connect() {} };
          state.filters.push(node);
          return node;
        },
        createAnalyser() {
          return {
            fftSize: 0,
            frequencyBinCount: 128,
            smoothingTimeConstant: 0,
            connect() {},
            getByteFrequencyData() {},
          };
        },
      };
    },
  };
}

function fakeEl(id) {
  return {
    id,
    src: '',
    volume: 1,
    muted: false,
    paused: true,
    error: null,
    preload: '',
    pause() {},
    play() { this.paused = false; return Promise.resolve(); },
    load() {},
  };
}

test('音频图：ReplayGain 增益写入独立节点，与 EQ 的 preamp / 滤波器互不覆盖', async () => {
  const eq = await import('../src/renderer/app/core/eq.ts');
  const el = fakeEl('primary');
  const ctx = fakeGraphContext();
  const pool = createAudioPool({ elements: { primary: el }, audioContextFactory: ctx.factory });

  // 增益为 1 时不建图（无谓的 WebAudio 路由）
  pool.applyReplayGain('primary', 1, { ensure: true });
  assert.equal(ctx.state.gains.length, 0, '线性增益为 1 不建图');

  // 非 1 增益：ensure 触发建图并写入节点
  pool.applyReplayGain('primary', 0.5, { ensure: true });
  const graph = pool.getGraph('primary');
  assert.ok(graph && graph.replayGain, '图里有 replayGain 节点');
  assert.equal(graph.replayGain.gain.value, 0.5);
  assert.equal(graph.preamp.gain.value, 1, '未开 EQ 时 preamp 保持 1');

  // 更新增益是即时改节点值，不重建图
  pool.applyReplayGain('primary', 2);
  assert.equal(graph.replayGain.gain.value, 2);

  // 叠 EQ：滤波器与 preamp trim 写入，ReplayGain 不受影响
  pool.applyEq(eq.EQ_PRESETS.bass, false, { ensure: true });
  assert.deepEqual(graph.filters.map((f) => f.gain.value), [6, 3, -1, -1, 0]);
  assert.equal(graph.replayGain.gain.value, 2, 'EQ 操作不冲掉 ReplayGain 增益');
});

test('音频图：先记增益后建图会镜像；池内两槽各自独立；坏增益归一为 1', () => {
  const ctx = fakeGraphContext();
  const pool = createAudioPool({
    elements: { primary: fakeEl('primary'), secondary: fakeEl('secondary') },
    audioContextFactory: ctx.factory,
  });

  // 先写期望值但不建图
  pool.applyReplayGain('primary', 0.25);
  assert.equal(ctx.state.gains.length, 0, '不带 ensure 不触发建图');
  const g1 = pool.getGraph('primary');
  assert.equal(g1.replayGain.gain.value, 0.25, '建图时镜像已记下的增益');

  pool.attach('extra', fakeEl('extra'));
  pool.applyReplayGain('extra', 3, { ensure: true });
  assert.equal(pool.getGraph('extra').replayGain.gain.value, 3);
  assert.equal(g1.replayGain.gain.value, 0.25, '另一槽的增益互不影响');

  // 非法值归一为 1
  pool.applyReplayGain('primary', NaN);
  assert.equal(g1.replayGain.gain.value, 1);
  pool.applyReplayGain('primary', -2);
  assert.equal(g1.replayGain.gain.value, 1);
});

test('wire 槽：池未建前的 ReplayGain 会被记住，attach 后生效', () => {
  const ctx = fakeGraphContext();
  const slots = createAudibleSlots({ audioContextFactory: ctx.factory });
  slots.applyReplayGain('live', 0.5, { ensure: true });
  const el = fakeEl('live');
  assert.equal(slots.attach('live', el), true);
  slots.applyReplayGain('live', 0.5, { ensure: true });
  assert.equal(ctx.state.gains.length, 2, 'preamp + replayGain 两个增益节点');
  assert.equal(ctx.state.gains[1].gain.value, 0.5);
});

// ── 本地元数据读取 ──────────────────────────────────────

function synchsafe(n) {
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}

function id3Frame(id, body) {
  const b = Buffer.alloc(10 + body.length);
  b.write(id, 0, 'ascii');
  b.writeUInt32BE(body.length, 4);
  body.copy(b, 10);
  return b;
}

function txxxFrame(desc, val) {
  const body = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(desc, 'latin1'),
    Buffer.from([0]),
    Buffer.from(val, 'latin1'),
  ]);
  return id3Frame('TXXX', body);
}

/** 合成带 ID3v2.3 TXXX ReplayGain 帧的最小 MP3（music-metadata 能直接解析） */
function makeTaggedMp3(entries) {
  const frames = Buffer.concat(entries.map(([d, v]) => txxxFrame(d, v)));
  const header = Buffer.concat([Buffer.from('ID3', 'ascii'), Buffer.from([3, 0, 0]), synchsafe(frames.length)]);
  const audio = Buffer.alloc(417 * 4);
  for (let i = 0; i < 4; i++) {
    const o = i * 417;
    audio[o] = 0xff; audio[o + 1] = 0xfb; audio[o + 2] = 0x90; audio[o + 3] = 0x00;
  }
  return Buffer.concat([header, frames, audio]);
}

test('本地扫描：ID3 TXXX 的 track/album gain & peak 写入歌曲元数据', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'musicdl-rg-'));
  const fp = path.join(dir, 'tagged.mp3');
  await fsp.writeFile(fp, makeTaggedMp3([
    ['replaygain_track_gain', '-7.53 dB'],
    ['replaygain_track_peak', '0.988'],
    ['replaygain_album_gain', '-5.20 dB'],
    ['replaygain_album_peak', '0.977'],
  ]));
  t.after(async () => { clearMetaCache(); await fsp.rm(dir, { recursive: true, force: true }); });

  const meta = await readAudioMetadata(fp);
  assert.equal(meta._source, 'music-metadata');
  assert.equal(meta.replayGainTrackDb, -7.53);
  assert.equal(meta.replayGainAlbumDb, -5.2);
  assert.equal(meta.replayGainTrackPeak, 0.988);
  assert.equal(meta.replayGainAlbumPeak, 0.977);

  // 读进播放器后按单曲模式能直接换算出线性增益
  close(rg.replayGainLinear('track', meta), Math.pow(10, -7.53 / 20), '扫描结果可直接用于增益换算');
});

test('本地扫描：没有 ReplayGain 标签的文件不写入这四个字段', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'musicdl-rg-'));
  const fp = path.join(dir, 'plain.mp3');
  await fsp.writeFile(fp, makeTaggedMp3([]));
  t.after(async () => { clearMetaCache(); await fsp.rm(dir, { recursive: true, force: true }); });

  const meta = await readAudioMetadata(fp);
  assert.equal('replayGainTrackDb' in meta, false);
  assert.equal('replayGainAlbumDb' in meta, false);
  assert.equal('replayGainTrackPeak' in meta, false);
  assert.equal('replayGainAlbumPeak' in meta, false);
});

// ── 接线钉 ──────────────────────────────────────────────

test('接线钉：设置页有模式选择、播放条有 RG 徽标、prefs 两侧白名单与 i18n 齐全', async () => {
  const settingsView = read('../src/renderer/app/views/SettingsView.vue');
  const playerStore = read('../src/renderer/app/stores/player.ts');
  const playerBar = read('../src/renderer/app/components/player/PlayerBar.vue');
  const prefsMain = read('../src/main/ipc/prefs.js');
  const zh = JSON.parse(read('../src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('../src/renderer/app/core/lang/en.json'));

  assert.match(settingsView, /REPLAY_GAIN_MODES/, '设置页要列出全部模式');
  assert.match(settingsView, /setReplayGainMode\(mode\)/, '点击模式要即时应用');
  assert.match(playerBar, /replayGainActive/, '播放条徽标跟随 ReplayGain 生效态');
  assert.match(playerBar, /rg-badge/);

  assert.match(playerStore, /getPrefString\(REPLAY_GAIN_PREF_KEY/);
  assert.match(playerStore, /setPref\(REPLAY_GAIN_PREF_KEY/);
  assert.match(playerStore, /audibleSlots\.applyReplayGain\(/);

  const { WRITABLE_PREF_KEYS, READABLE_PREF_KEYS } = await import('../src/shared/prefSchema.mjs');
  assert.ok(WRITABLE_PREF_KEYS.has('replayGainMode'));
  assert.ok(READABLE_PREF_KEYS.has('replayGainMode'));
  assert.match(prefsMain, /prefSchema\.mjs/, '白名单必须从唯一 schema 派生');

  for (const k of [
    'settings.playback.replayGain',
    'settings.playback.replayGainHint',
    'settings.playback.replayGainTrack',
    'settings.playback.replayGainAlbum',
    'settings.playback.replayGainSmart',
    'player.replayGainOn',
  ]) {
    assert.ok(zh[k], `zh 缺 ${k}`);
    assert.ok(en[k], `en 缺 ${k}`);
  }
});
