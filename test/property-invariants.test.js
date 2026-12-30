/**
 * 属性测试不变量集（P2-1）
 *
 * 目标：把过去逐个样例修过的边界（history 导入序/去重/trim、realpathContain
 * 前缀碰撞、urlGuard 私网编码绕过、naming 非法字符/保留名、syncMerge 去重与
 * 修复 id 确定性、krcCodec 行序/词序与垃圾输入鲁棒性）固化成对任意输入成立的
 * 性质；每组固定 seed，失败输出 seed 可直接重放。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { forAll, seedList } = require('./helpers/property');

const ROOT = path.join(__dirname, '..');

test('属性：history.importEntries 幂等、计数口径与去重键一致', () => {
  const historyPath = path.join(ROOT, 'src/utils/history.js');
  forAll('history.importEntries', seedList(12), (rng) => {
    const sources = ['qq', 'netease', 'kugou', ''];
    const entries = Array.from({ length: rng.int(0, 24) }, () => {
      const hasId = rng.bool();
      const e = {
        source: rng.pick(sources),
        status: rng.pick(['done', 'error']),
        finishedAt: rng.int(0, 10000),
      };
      if (hasId) e.id = 'id' + rng.int(0, 7);
      if (hasId ? rng.bool() : true) e.title = '歌' + rng.int(0, 5);
      return e;
    });
    return { entries };
  }, ({ entries }) => {
    delete require.cache[require.resolve(historyPath)];
    const history = require(historyPath);
    try {
      const valid = entries.filter((e) => e && typeof e === 'object' && (e.id || e.title));
      const keys = new Set(valid.map((e) => `${e.id == null ? '' : String(e.id)}|${String(e.source ?? '')}`));
      const expectedTotal = Math.min(keys.size, history.MAX_ENTRIES);
      assert.strictEqual(history.importEntries(entries), keys.size, '首次导入新增数应等于去重后的键数');
      assert.strictEqual(history.query({ limit: history.MAX_ENTRIES }).total, expectedTotal);
      assert.strictEqual(history.importEntries(entries), 0, '同一批数据重复导入不得新增条目（幂等）');
      assert.strictEqual(history.query({ limit: history.MAX_ENTRIES }).total, expectedTotal);
    } finally {
      try { history.destroy(); } catch (_e) { /* 内存库 */ }
    }
  });
});

test('属性：realpathContain 前缀边界不串、子路径包含、兄弟目录与 .. 逃逸判否', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-contain-'));
  const { isInside, isInsideReal } = require(path.join(ROOT, 'src/utils/realpathContain'));
  const segPool = ['a', 'music', '歌', 'dir 1', 'x.y', '_t'];
  try {
    forAll('realpathContain', seedList(30), (rng) => ({
      s1: rng.pick(segPool) + rng.int(0, 99),
      s2: rng.pick(segPool) + rng.int(0, 99),
    }), ({ s1, s2 }) => {
      const base = path.join(root, s1);
      fs.mkdirSync(base, { recursive: true });
      const child = path.join(base, s2, 'file.mp3');
      assert.equal(isInside(base, base), true, '相等算包含');
      assert.equal(isInside(base, child), true);
      assert.equal(isInsideReal(base, child), true, '不存在的子路径应回退到最近祖先并判在目录内');
      assert.equal(isInside(base, base + '2'), false, '前缀碰撞（base2）不得判为包含');
      assert.equal(isInsideReal(base, base + '2'), false);
      assert.equal(isInsideReal(base, path.join(base, '..', s1 + 'x')), false, '.. 逃逸到兄弟目录必须判否');
      const sibling = path.join(root, s1 + 'x');
      fs.mkdirSync(sibling, { recursive: true });
      assert.equal(isInsideReal(base, sibling), false, '已存在的兄弟目录必须判否');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('属性：urlGuard 私有 IPv4 各种编码归一后仍判内网，IPv4-mapped IPv6 同步拦截', () => {
  const { _internal } = require(path.join(ROOT, 'src/utils/urlGuard'));
  const { normalizeHost, isPrivateIPv4, isPrivateIPv6 } = _internal;
  forAll('urlGuard.private-v4', seedList(60), (rng) => {
    const pool = [
      () => [10, rng.int(0, 255), rng.int(0, 255), rng.int(1, 254)],
      () => [127, rng.int(0, 255), rng.int(0, 255), rng.int(0, 254)],
      () => [172, rng.int(16, 31), rng.int(0, 255), rng.int(1, 254)],
      () => [192, 168, rng.int(0, 255), rng.int(1, 254)],
      () => [169, 254, rng.int(0, 255), rng.int(1, 254)],
    ];
    const oct = rng.pick(pool)();
    const enc = rng.pick(['dec', 'hex', 'octal', 'mixed']);
    const encPart = (n) => {
      if (enc === 'hex') return '0x' + n.toString(16);
      if (enc === 'octal') return n === 0 ? '0' : '0' + n.toString(8);
      if (enc === 'mixed') {
        const style = rng.int(0, 2);
        if (style === 0) return String(n);
        if (style === 1) return '0x' + n.toString(16);
        return n === 0 ? '0' : '0' + n.toString(8);
      }
      return String(n);
    };
    const dotted = oct.join('.');
    const encoded = enc === 'dec'
      ? String((((oct[0] << 24) >>> 0) + (oct[1] << 16) + (oct[2] << 8) + oct[3]))
      : oct.map(encPart).join('.');
    return { oct, dotted, encoded };
  }, ({ dotted, encoded }) => {
    assert.strictEqual(normalizeHost(encoded), dotted, '编码主机名应归一为点分十进制');
    assert.equal(isPrivateIPv4(normalizeHost(encoded)), true, `内网编码 ${encoded} 不得绕过判定`);
    assert.equal(isPrivateIPv6('::ffff:' + dotted), true, 'IPv4-mapped 点分形式必须判内网');
    const hi = ((Number(dotted.split('.')[0]) << 8) | Number(dotted.split('.')[1])).toString(16);
    const lo = ((Number(dotted.split('.')[2]) << 8) | Number(dotted.split('.')[3])).toString(16);
    assert.equal(isPrivateIPv6('::ffff:' + hi + ':' + lo), true, 'IPv4-mapped 十六进制段形式必须判内网');
  });
  assert.equal(isPrivateIPv4('8.8.8.8'), false);
  assert.equal(isPrivateIPv6('::ffff:8.8.8.8'), false);
});

test('属性：naming 渲染的文件名/目录段不含 Windows 非法字符、保留名、穿越痕迹', () => {
  const { renderFileName, renderPathSegments } = require(path.join(ROOT, 'src/utils/naming'));
  const dirty = ['a', '晴天', '<', '>', ':', '"', '/', '\\', '|', '?', '*', ' ', '.', '\t', '\n', '\u0000', '\u007f', 'CON', 'nul', '..'];
  const genField = (rng) => Array.from({ length: rng.int(0, 10) }, () => rng.pick(dirty)).join('');
  const templates = ['{artist} - {title}', '{title}', '{artist}/{album}/{title}', '{source}_{id}_{title}', '{trackNo}.{title}', '{artist} - {title} [{quality}]', '../{title}', 'a\\b\\{title}'];
  const patterns = ['{artist}/{album}', '{title}/{artist}', '../{title}', 'a//b\\{album}', '{playlistName}/{year}/{title}'];
  const ILLEGAL = /[<>:"/\\|?*]/;
  const hasControl = (s) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 || c === 0x7f) return true;
    }
    return false;
  };
  const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
  forAll('naming.safety', seedList(40), (rng) => ({
    template: rng.pick(templates),
    song: {
      title: genField(rng), artist: genField(rng), album: genField(rng),
      source: genField(rng), id: genField(rng),
    },
    ext: rng.pick(['mp3', 'flac', 'm4a', 'mp3?', '']),
    pattern: rng.pick(patterns),
  }), ({ template, song, ext, pattern }) => {
    const now = new Date('2026-01-15T12:00:00');
    const name = renderFileName(template, song, ext, { now });
    const cleanExt = String(ext || 'mp3').replace(/[^a-zA-Z0-9]/g, '').substring(0, 10);
    assert.ok(name.endsWith('.' + cleanExt), `文件名必须以合法扩展名结尾: ${name}`);
    const base = name.slice(0, -(cleanExt.length + 1));
    assert.ok(base.length > 0);
    assert.ok(!ILLEGAL.test(base) && !hasControl(base), `文件名主干含非法/控制字符: ${JSON.stringify(base)}`);
    assert.ok(!RESERVED.test(base), `文件名主干命中 Windows 保留名: ${JSON.stringify(base)}`);
    assert.ok(!base.includes('..'), `文件名主干不得含 ..: ${JSON.stringify(base)}`);
    assert.ok(!/[ .]$/.test(base), `文件名主干不得以空格/点结尾: ${JSON.stringify(base)}`);

    const segs = renderPathSegments(pattern, song, { now });
    for (const seg of segs) {
      assert.ok(seg.length > 0 && seg.length <= 100);
      assert.ok(!ILLEGAL.test(seg), `目录段含非法字符: ${JSON.stringify(seg)}`);
      assert.ok(!RESERVED.test(seg), `目录段命中保留名: ${JSON.stringify(seg)}`);
      assert.ok(!/[ .]$/.test(seg), `目录段不得以空格/点结尾: ${JSON.stringify(seg)}`);
      assert.notEqual(seg, '..');
      assert.notEqual(seg, '.');
    }
  });
});

test('属性：syncMerge 历史/歌单按键去重、取最大时间、重复合并幂等、repairIds 确定性', () => {
  const { mergeHistory, mergePlaylists, repairIds } = require(path.join(ROOT, 'src/utils/syncMerge'));
  forAll('syncMerge', seedList(30), (rng) => {
    const mkHistory = (prefix) => Array.from({ length: rng.int(0, 12) }, () => ({
      id: 'h' + rng.int(0, 6),
      source: rng.pick(['qq', 'netease']),
      title: prefix + rng.int(0, 9),
      finishedAt: rng.int(0, 100),
    }));
    // 契约：mergePlaylists 按 id 并集；同一侧输入内合法 id 应互异（同侧重复 id 属于
    // 损坏输入，不在本性质的定义域内）。非法 id 允许同侧重复——repairIds 会按出现次序
    // 加 _n 后缀去重，并保持重放确定性。
    const mkIdGen = () => {
      const usedLegal = new Set();
      return () => {
        for (let tries = 0; tries < 20; tries++) {
          const id = rng.bool() ? 'p' + rng.int(0, 5) : 'bad/id ' + rng.int(0, 2);
          if (id.startsWith('p')) {
            if (usedLegal.has(id)) continue;
            usedLegal.add(id);
          }
          return id;
        }
        return 'bad/id 0';
      };
    };
    const mkPl = (prefix) => {
      const nextId = mkIdGen();
      return Array.from({ length: rng.int(0, 6) }, () => ({
        id: nextId(),
        name: prefix + rng.int(0, 9),
        updatedAt: rng.int(0, 20),
        songs: (() => {
          const out = [];
          const used = new Set();
          for (let k = 0; k < rng.int(0, 5); k++) {
            const s = { id: 's' + rng.int(0, 8), source: rng.pick(['qq', 'netease']) };
            const key = `${s.id}:${s.source}`;
            if (!used.has(key)) { used.add(key); out.push(s); }
          }
          return out;
        })(),
      }));
    };
    return {
      local: { downloadHistory: mkHistory('L'), userPlaylists: mkPl('L') },
      remote: { downloadHistory: mkHistory('R'), userPlaylists: mkPl('R') },
    };
  }, ({ local, remote }) => {
    const mergedHistory = mergeHistory(local.downloadHistory, remote.downloadHistory);
    const maxTs = new Map();
    for (const e of local.downloadHistory.concat(remote.downloadHistory)) {
      if (!e || e.id == null || !e.source) continue;
      const key = `${String(e.id)}:${e.source}`;
      const ts = Number.isFinite(Number(e.finishedAt)) ? Number(e.finishedAt) : 0;
      if (!maxTs.has(key) || ts > maxTs.get(key)) maxTs.set(key, ts);
    }
    assert.strictEqual(mergedHistory.length, maxTs.size, '历史合并必须按 id:source 去重');
    for (const e of mergedHistory) {
      const key = `${String(e.id)}:${e.source}`;
      assert.ok(maxTs.has(key), `合并结果含多余键 ${key}`);
      assert.strictEqual(Number(e.finishedAt) || 0, maxTs.get(key), `键 ${key} 应取最大 finishedAt`);
    }
    for (let i = 1; i < mergedHistory.length; i++) {
      assert.ok(
        (Number(mergedHistory[i - 1].finishedAt) || 0) >= (Number(mergedHistory[i].finishedAt) || 0),
        '历史输出必须 finishedAt 倒序',
      );
    }
    assert.deepStrictEqual(mergeHistory(mergedHistory, mergedHistory), mergedHistory, '历史重复合并应幂等');

    const mergedPlaylists = mergePlaylists(local.userPlaylists, remote.userPlaylists);
    const SAFE = /^[A-Za-z0-9_-]{1,64}$/;
    const seenIds = new Set();
    for (const p of mergedPlaylists) {
      assert.ok(SAFE.test(String(p.id)), `歌单 id 未修复为安全形状: ${p.id}`);
      assert.ok(!seenIds.has(p.id), `歌单 id 重复: ${p.id}`);
      seenIds.add(p.id);
      const songKeys = p.songs.map((s) => `${s.id}:${s.source || ''}`);
      assert.strictEqual(new Set(songKeys).size, songKeys.length, `歌单 ${p.id} 内歌曲应无重复`);
    }
    const again = mergePlaylists(mergedPlaylists, mergedPlaylists);
    assert.deepStrictEqual(
      again.map((p) => ({ id: p.id, songs: p.songs })),
      mergedPlaylists.map((p) => ({ id: p.id, songs: p.songs })),
      '歌单重复合并不应扩散条目',
    );
    const fixedOnce = repairIds(local.userPlaylists, 'pl');
    assert.deepStrictEqual(repairIds(fixedOnce, 'pl'), fixedOnce, 'repairIds 必须确定性/幂等');
  });
});

test('属性：krcCodec 行按时间升序、词序保持源文件顺序、垃圾输入不抛错', () => {
  const { parseKrcXml, krcToLrc } = require(path.join(ROOT, 'src/utils/krcCodec'));
  forAll('krcCodec.parse', seedList(40), (rng) => {
    const lineCount = rng.int(0, 8);
    const startSet = new Set();
    while (startSet.size < lineCount) startSet.add(rng.int(0, 20000));
    const lines = [...startSet].map((start, idx) => {
      const dur = rng.int(100, 3000);
      let body = '';
      const wordCount = rng.int(1, 5);
      for (let w = 0; w < wordCount; w++) {
        body += `<${rng.int(0, dur)},${rng.int(50, 500)},0>w${idx}_${w}`;
      }
      return { start, dur, body };
    });
    for (let i = lines.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [lines[i], lines[j]] = [lines[j], lines[i]];
    }
    return { xml: lines.map((l) => `[${l.start},${l.dur}]${l.body}`).join('\n'), lines };
  }, ({ xml, lines }) => {
    const parsed = parseKrcXml(xml);
    assert.strictEqual(parsed.lines.length, lines.length);
    for (let i = 1; i < parsed.lines.length; i++) {
      assert.ok(parsed.lines[i - 1].startMs <= parsed.lines[i].startMs, '解析结果行必须按 startMs 升序');
    }
    for (const outLine of parsed.lines) {
      const src = lines.find((l) => l.start === outLine.startMs);
      assert.ok(src, '解析行 startMs 必须来自输入');
      const expectedWords = [];
      const re = /<(\d+),(\d+),(\d+)>([^<]*)/g;
      let m;
      while ((m = re.exec(src.body)) !== null) {
        if (m[4]) expectedWords.push({ text: m[4], startMs: src.start + Number(m[1]) });
      }
      assert.deepStrictEqual(
        outLine.words.map((w) => ({ text: w.text, startMs: w.startMs })),
        expectedWords,
        '行内词顺序必须保持源文件顺序（不得按时间重排）',
      );
    }
    const lrc = krcToLrc(parsed);
    const lrcLines = lrc ? lrc.split('\n') : [];
    assert.strictEqual(lrcLines.length, parsed.lines.length);
    for (const l of lrcLines) assert.match(l, /^\[\d{2}:\d{2}\.\d{3}\]/);
  });

  forAll('krcCodec.garbage', seedList(20), (rng) => {
    const chars = '[]()<>,0123456789:&;abcdef \n';
    return Array.from({ length: rng.int(0, 200) }, () => chars[rng.int(0, chars.length - 1)]).join('');
  }, (text) => {
    const parsed = parseKrcXml(text);
    assert.ok(parsed && typeof parsed === 'object' && Array.isArray(parsed.lines));
    assert.doesNotThrow(() => krcToLrc(parsed));
  });
});
