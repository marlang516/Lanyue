/**
 * EQ 均衡器：纯逻辑 + 音频图接线 + 设置界面入口。
 *
 * 旧层删除后，core/eqBands.ts 与 audioPool.ts 的滤波链还在，但增益从未被写入、
 * prefs 三键也没进读白名单，新渲染层没有任何 EQ 控件 —— 写了却用户看不到。
 * 本文件钉住恢复后的行为：预设/换算规则与旧层一致、曲线真的写进滤波器、
 * 设置页和播放条有入口。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const eq = await import('../src/renderer/app/core/eq.ts');
const { createAudioPool } = await import('../src/renderer/app/core/audioPool.ts');
const { createAudibleSlots } = await import('../src/renderer/app/core/wire.ts');

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

function fakeGraphContext() {
  const filters = [];
  const preamps = [];
  return {
    filters,
    preamps,
    factory() {
      return {
        state: 'running',
        destination: { id: 'dest' },
        resume() { return Promise.resolve(); },
        createMediaElementSource() { return { connect() {} }; },
        createGain() {
          const node = { gain: { value: 1 }, connect() {} };
          preamps.push(node);
          return node;
        },
        createBiquadFilter() {
          const node = {
            type: '',
            frequency: { value: 0 },
            Q: { value: 1 },
            gain: { value: 0 },
            connect() {},
          };
          filters.push(node);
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

test('预设曲线与旧层逐字一致；匹配不到不硬凑', () => {
  assert.deepEqual(eq.EQ_PRESETS.flat, [0, 0, 0, 0, 0]);
  assert.deepEqual(eq.EQ_PRESETS.pop, [2, 3, 1, 2, 3]);
  assert.deepEqual(eq.EQ_PRESETS.rock, [4, 2, -1, 1, 3]);
  assert.deepEqual(eq.EQ_PRESETS.classic, [1, 1, 2, 2, 1]);
  assert.deepEqual(eq.EQ_PRESETS.vocal, [-1, 2, 4, 3, 0]);
  assert.deepEqual(eq.EQ_PRESETS.dance, [4, 1, 0, 0, 3]);
  assert.deepEqual(eq.EQ_PRESETS.jazz, [2, 3, 2, 1, 3]);
  assert.deepEqual(eq.EQ_PRESETS.bass, [6, 3, -1, -1, 0]);
  assert.deepEqual([...eq.EQ_PRESET_NAMES], [
    'flat', 'pop', 'rock', 'classic', 'vocal', 'dance', 'jazz', 'bass',
  ]);
  assert.equal(eq.matchEqPresetName([4, 2, -1, 1, 3]), 'rock');
  assert.equal(eq.matchEqPresetName([1, 2, 3]), null);
  assert.equal(eq.matchEqPresetName([1, 2, 3, 4, 5]), null);
  assert.equal(eq.eqPresetNameOf([9, 9, 9, 9, 9]), 'custom');
});

test('增益钳制、trim、旁路与坏数据兜底', () => {
  assert.equal(eq.clampEqGain(99), 12);
  assert.equal(eq.clampEqGain(-99), -12);
  assert.equal(eq.clampEqGain('x'), 0);
  assert.equal(eq.clampEqGain(NaN), 0);
  assert.deepEqual(eq.normalizeEqGains('bad'), [0, 0, 0, 0, 0]);
  assert.deepEqual(eq.normalizeEqGains([1, 2]), [0, 0, 0, 0, 0]);
  assert.deepEqual(eq.normalizeEqGains([1, 'x', 0, 0, 0]), [0, 0, 0, 0, 0]);
  assert.deepEqual(eq.normalizeEqGains([20, -20, 0, 0.5, 1]), [12, -12, 0, 0.5, 1]);

  assert.equal(eq.eqPreampTrimDb([6, 3, -1, -1, 0]), -6, '最大正抬升取反');
  assert.equal(eq.eqPreampTrimDb([-1, -2, 0, -3, -4]), 0, '全负不额外衰减');
  assert.equal(eq.eqPreampTrimDb([0, 0, 0, 0, 0]), 0);

  assert.equal(eq.eqProfileActive([0, 0, 0, 0, 0], false), false);
  assert.equal(eq.eqProfileActive([1, 0, 0, 0, 0], false), true);
  assert.equal(eq.eqProfileActive([1, 0, 0, 0, 0], true), false, '旁路不算生效');
  assert.deepEqual(eq.effectiveEqGains([2, 3, 1, 2, 3], true), [0, 0, 0, 0, 0]);

  const restored = eq.resolveStoredEq('bad', 'rock', false);
  assert.deepEqual(restored.gains, [4, 2, -1, 1, 3], '坏 eqGains 按 eqPreset 兜底');
  assert.equal(restored.preset, 'rock');
  assert.equal(restored.bypass, false);
  for (const inherited of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const safe = eq.resolveStoredEq('bad', inherited, false);
    assert.deepEqual(safe.gains, [0, 0, 0, 0, 0], `继承属性 ${inherited} 不得当作预设名`);
    assert.equal(safe.preset, 'flat');
  }
  const fromGains = eq.resolveStoredEq([1, 2, 3, 4, 5], 'rock', true);
  assert.deepEqual(fromGains.gains, [1, 2, 3, 4, 5], '有效 eqGains 优先于预设名');
  assert.equal(fromGains.preset, 'custom');
  assert.equal(fromGains.bypass, true);
});

test('音频图：增益写入滤波器，旁路归零，preamp 按固定 trim 换算', () => {
  const el = fakeEl('primary');
  const ctx = fakeGraphContext();
  const pool = createAudioPool({ elements: { primary: el }, audioContextFactory: ctx.factory });

  // 曲线有效才建图，且建图时就把池级期望值镜像进去
  pool.ensureEq('primary');
  assert.equal(ctx.filters.length, 0, '平坦曲线不建图');
  pool.applyEq(eq.EQ_PRESETS.bass, false, { ensure: true });
  assert.equal(ctx.filters.length, 5);
  assert.deepEqual(ctx.filters.map((f) => f.gain.value), [6, 3, -1, -1, 0]);
  assert.ok(Math.abs(ctx.preamps[0].gain.value - Math.pow(10, -6 / 20)) < 1e-9, '链首 trim = -6dB 线性值');

  // 旁路：滤波器透明，preamp 回到 1
  pool.applyEq(eq.EQ_PRESETS.bass, true);
  assert.deepEqual(ctx.filters.map((f) => f.gain.value), [0, 0, 0, 0, 0]);
  assert.equal(ctx.preamps[0].gain.value, 1);

  // 新挂载的槽继承池级曲线
  pool.applyEq([1, 2, 3, 2, 1], false);
  const extra = fakeEl('extra');
  pool.attach('extra', extra);
  pool.ensureEq('extra');
  assert.equal(ctx.filters.length, 10);
  assert.deepEqual(ctx.filters.slice(5).map((f) => f.gain.value), [1, 2, 3, 2, 1]);
});

test('wire 槽：池未建前的 EQ 曲线会被记住，attach 后生效', () => {
  const ctx = fakeGraphContext();
  const slots = createAudibleSlots({ audioContextFactory: ctx.factory });
  slots.applyEq(eq.EQ_PRESETS.rock, false);
  const el = fakeEl('live');
  assert.equal(slots.attach('live', el), true);
  slots.ensureEq('live');
  assert.equal(ctx.filters.length, 5);
  assert.deepEqual(ctx.filters.map((f) => f.gain.value), [4, 2, -1, 1, 3]);
});

test('接线钉：设置→播放有 EQ 面板，播放条有徽标，prefs 读侧三键已登记', async () => {
  const settingsView = read('../src/renderer/app/views/SettingsView.vue');
  const playerStore = read('../src/renderer/app/stores/player.ts');
  const playerBar = read('../src/renderer/app/components/player/PlayerBar.vue');
  const prefsMain = read('../src/main/ipc/prefs.js');

  assert.match(settingsView, /applyEqPreset\(/, '设置页要能选预设');
  assert.match(settingsView, /setEqBand\(/, '设置页要能手调五段增益');
  assert.match(settingsView, /setEqBypass\(/, '设置页要有旁路开关');
  assert.match(settingsView, /player\.eqGains/, '滑杆读播放器当前曲线');
  assert.match(playerBar, /eqActive/, '播放条徽标跟随 EQ 生效态');
  assert.match(playerBar, /eq-badge/, '播放条徽标样式');

  assert.match(playerStore, /getPref\('eqGains'\)/);
  assert.match(playerStore, /getPref\('eqPreset'\)/);
  assert.match(playerStore, /getPref\('eqBypass'\)/);
  assert.match(playerStore, /setPref\('eqGains'/);
  assert.match(playerStore, /setPref\('eqPreset'/);
  assert.match(playerStore, /setPref\('eqBypass'/);
  assert.match(playerStore, /audibleSlots\.applyEq\(/);
  assert.match(playerStore, /audibleSlots\.ensureEq\(/);

  const { READABLE_PREF_KEYS } = await import('../src/shared/prefSchema.mjs');
  for (const k of ['eqPreset', 'eqGains', 'eqBypass']) {
    assert.ok(READABLE_PREF_KEYS.has(k), `${k} 必须在读白名单里，否则界面读不回偏好`);
  }
  assert.match(prefsMain, /prefSchema\.mjs/, '白名单必须从唯一 schema 派生');
});

test('CORS 接线钉：流代理响应带 ACAO，元素对流代理设 crossOrigin，scheme 开 corsEnabled', () => {
  const stream = read('../src/main/streamProtocol.js');
  const main = read('../src/main/index.js');
  const playerStore = read('../src/renderer/app/stores/player.ts');
  assert.match(stream, /'Access-Control-Allow-Origin':\s*'\*'/, 'Web Audio 要求媒体响应带 CORS 头');
  assert.match(stream, /Access-Control-Expose-Headers['"]:\s*['"][^'"]*Content-Range/);
  assert.match(stream, /request\.method === 'OPTIONS'/, '预检请求要能拿到 CORS 头');
  assert.match(main, /corsEnabled:\s*true/, '自定义 scheme 必须启用 CORS');
  assert.match(playerStore, /lanyue-stream:[\s\S]{0,120}crossOrigin\s*=\s*'anonymous'/,
    '流代理元素必须以 CORS 模式加载，否则 MediaElementSource 输出静音');
});
