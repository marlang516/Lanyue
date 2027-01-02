/**
 * 输出层单测：元素身份、增益/音量写点、睡眠淡出、驻车与频谱读空。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const { createAudioOutput } = await import('../src/renderer/app/stores/player/audioOutput.ts');

function fakeEl(over = {}) {
  return {
    src: 'lanyue-stream://x',
    muted: false,
    volume: 1,
    paused: false,
    currentTime: 0,
    duration: 180,
    pause() { this.paused = true; },
    play() { this.paused = false; },
    ...over,
  };
}

test('元素身份稳定且唯一，映射表可反查', () => {
  const host = { volume: 1, playing: false };
  const out = createAudioOutput(host, () => null, () => null);
  const a = fakeEl();
  const b = fakeEl();
  assert.equal(out.elementId(a), 'a1');
  assert.equal(out.elementId(a), 'a1');
  assert.equal(out.elementId(b), 'a2');
  assert.equal(out.elByGainId.get('a1'), a);
  assert.equal(out.elByGainId.get('a2'), b);
});

test('默认增益：正在出声的元素是 1，其余是 0', () => {
  const host = { volume: 0.5, playing: true };
  const active = fakeEl();
  const spare = fakeEl();
  const out = createAudioOutput(host, () => active, () => null);
  out.applyAudibleVolume(active);
  out.applyAudibleVolume(spare);
  assert.equal(active.volume, 0.5);
  assert.equal(spare.volume, 0);
});

test('setGain 同时落音量；睡眠淡出乘在音量上', () => {
  const host = { volume: 0.8, playing: true };
  const el = fakeEl();
  const out = createAudioOutput(host, () => el, () => null);
  out.setGain(el, 0.5);
  assert.equal(el.volume, 0.4);
  assert.equal(out.hasGain(el), true);
  out.setSleepFade(0.25);
  out.applyAudibleVolume(el);
  assert.equal(el.volume, 0.1);
});

test('setGain 写的是内部增益，不再重复叠乘', () => {
  const host = { volume: 1, playing: true };
  const el = fakeEl();
  const out = createAudioOutput(host, () => el, () => null);
  out.setGain(el, 0.3);
  assert.equal(el.volume, 0.3);
  out.setGain(el, 0.3);
  assert.equal(el.volume, 0.3);
});

test('parkElement 停声、静音并把增益归零', () => {
  const host = { volume: 0.7, playing: true };
  const el = fakeEl();
  const out = createAudioOutput(host, () => el, () => null);
  out.setGain(el, 1);
  out.parkElement(el);
  assert.equal(el.paused, true);
  assert.equal(el.muted, true);
  assert.equal(el.volume, 0);
});

test('频谱采样：不在播或没有可读出声槽时返回 null', () => {
  const host = { volume: 0.7, playing: false };
  const el = fakeEl();
  const out = createAudioOutput(host, () => el, () => null);
  assert.equal(out.copySoundingFrequency(), null);
  host.playing = true;
  el.muted = true;
  assert.equal(out.copySoundingFrequency(), null);
});
