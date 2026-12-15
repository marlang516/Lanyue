/**
 * core/format 单测：展示层格式化的阈值与脏数据兜底。
 *
 * translate 是晚绑定插槽（node 下未装翻译器），这里直接注入一个把
 * key / params 暴露出来的桩，既能断言分档与除数，又不依赖语言包 JSON。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// node 不走 Vite：format.ts 的 `./translate` 是无扩展名相对导入，用仓库共用
// loader 补 .ts 后再动态 import（否则 ERR_MODULE_NOT_FOUND）。
register('./esm-ts-resolve.mjs', import.meta.url);

const {
  fmtDuration, fmtDurationMs, fmtSize, fmtCount, fmtDate, timeAgo,
  platformName, rememberPlatformNames, qualityLabel, qualityBadge, fmtBitrate, pct,
} = await import('../src/renderer/app/core/format.ts');
const { setTranslate } = await import('../src/renderer/app/core/translate.ts');

// 桩：无参返回 key；带 n 返回 "key:n"，便于断言阈值/除数。默认 zh。
const spy = (key, params = {}) => (params && params.n !== undefined ? `${key}:${params.n}` : key);
setTranslate(spy, () => 'zh');

test('fmtDuration：分/时补零，负数与 NaN 归 0', () => {
  assert.equal(fmtDuration(0), '0:00');
  assert.equal(fmtDuration(5), '0:05');
  assert.equal(fmtDuration(65.9), '1:05', '小数向下取整');
  assert.equal(fmtDuration('61'), '1:01', '字符串数字可接受');
  assert.equal(fmtDuration(3599), '59:59');
  assert.equal(fmtDuration(3600), '1:00:00');
  assert.equal(fmtDuration(3661), '1:01:01');
  assert.equal(fmtDuration(-10), '0:00');
  assert.equal(fmtDuration(NaN), '0:00');
  assert.equal(fmtDuration(undefined), '0:00');
});

test('fmtDurationMs：毫秒转秒走同一套格式', () => {
  assert.equal(fmtDurationMs(1500), '0:01');
  assert.equal(fmtDurationMs(65_000), '1:05');
  assert.equal(fmtDurationMs(3_600_000), '1:00:00');
  assert.equal(fmtDurationMs(NaN), '0:00');
});

test('fmtSize：B / KB / MB / GB 阈值与小数位', () => {
  assert.equal(fmtSize(0), '0 B');
  assert.equal(fmtSize(1023), '1023 B');
  assert.equal(fmtSize(1024), '1.0 KB');
  assert.equal(fmtSize(1536), '1.5 KB');
  assert.equal(fmtSize(1024 ** 2), '1.0 MB');
  assert.equal(fmtSize(1024 ** 3), '1.00 GB');
  assert.equal(fmtSize(NaN), '0 B');
});

test('pct：夹取 0..100，除零与非法值归 0', () => {
  assert.equal(pct(50, 100), 50);
  assert.equal(pct(200, 100), 100);
  assert.equal(pct(-5, 100), 0);
  assert.equal(pct(50, 0), 0);
  assert.equal(pct(50, -1), 0);
  assert.equal(pct(NaN, 100), 0);
});

test('fmtBitrate：正数带 kbps，非正 / 非法给破折号', () => {
  assert.equal(fmtBitrate(320), '320 kbps');
  assert.equal(fmtBitrate('128'), '128 kbps');
  assert.equal(fmtBitrate(0), '—');
  assert.equal(fmtBitrate(NaN), '—');
});

test('qualityBadge：lossless 优先，其次 hq / bitrate', () => {
  assert.equal(qualityBadge(null), '—');
  assert.equal(qualityBadge({}), '128K');
  assert.equal(qualityBadge({ lossless: true }), 'FLAC');
  assert.equal(qualityBadge({ quality: 'lossless' }), 'FLAC');
  assert.equal(qualityBadge({ quality: 'hq' }), '320K');
  assert.equal(qualityBadge({ bitrate: 320 }), '320K');
  assert.equal(qualityBadge({ bitrate: 319 }), '128K');
});

test('qualityLabel：档位走词条，未知值原样回退', () => {
  assert.equal(qualityLabel('standard'), 'common.qualityStandard');
  assert.equal(qualityLabel('hq'), 'common.qualityHq');
  assert.equal(qualityLabel('lossless'), 'common.qualityLossless');
  assert.equal(qualityLabel('weird'), 'weird');
  assert.equal(qualityLabel(undefined), 'common.qualityStandard');
});

test('platformName：品牌名固定、all/local 走词条、未知回退原值', () => {
  assert.equal(platformName('netease'), '网易云');
  assert.equal(platformName('QQ'), 'QQ 音乐', '大小写不敏感');
  assert.equal(platformName('all'), 'search.all');
  assert.equal(platformName('local'), 'mine.local');
  assert.equal(platformName('weird'), 'weird');
  assert.equal(platformName(''), 'pl.row.unknownTitle');
  assert.equal(platformName(undefined), 'pl.row.unknownTitle');
});

test('rememberPlatformNames：灌入新源显示名，且不覆盖旧表品牌名', () => {
  rememberPlatformNames([{ id: 'newsrc', name: '新源' }, { id: 'netease', name: 'SHOULD_NOT_WIN' }]);
  assert.equal(platformName('newsrc'), '新源');
  assert.equal(platformName('netease'), '网易云', '旧表已有显示名不接受覆盖');
  rememberPlatformNames(null);
});

test('fmtCount：中文按 万 / 亿 分档', () => {
  setTranslate(spy, () => 'zh');
  assert.equal(fmtCount(9999), '9999');
  assert.equal(fmtCount(10000), 'common.countTenThousand:1.0');
  assert.equal(fmtCount(15000), 'common.countTenThousand:1.5');
  assert.equal(fmtCount(100000000), 'common.countHundredMillion:1.0');
});

test('fmtCount：英文按 K / M 分档（阈值与除数不同）', () => {
  setTranslate(spy, () => 'en');
  try {
    assert.equal(fmtCount(999), '999');
    assert.equal(fmtCount(1500), 'common.countTenThousand:1.5');
    assert.equal(fmtCount(2000000), 'common.countHundredMillion:2.0');
  } finally {
    setTranslate(spy, () => 'zh');
  }
});

test('fmtDate：合法日期补零，非法 / 0 给破折号', () => {
  const d = new Date(2020, 0, 2, 3, 4, 5);
  assert.equal(fmtDate(d), '2020-01-02');
  assert.equal(fmtDate(d, true), '2020-01-02 03:04');
  assert.equal(fmtDate(0), '—');
  assert.equal(fmtDate('abc'), '—');
  assert.equal(fmtDate(null), '—');
});

test('timeAgo：刚 / 分 / 时 / 天 分档，久远落到日期', () => {
  const now = Date.now();
  assert.equal(timeAgo(now - 5000), 'common.timeJustNow');
  assert.equal(timeAgo(now - 2 * 60_000), 'common.timeMinutesAgo:2');
  assert.equal(timeAgo(now - 2 * 3600_000), 'common.timeHoursAgo:2');
  assert.equal(timeAgo(now - 3 * 86400_000), 'common.timeDaysAgo:3');
  assert.match(timeAgo(now - 40 * 86400_000), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(timeAgo(0), '—');
});
