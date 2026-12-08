/**
 * 「全部」搜专辑必须打所有有专辑能力的源，挂掉的源进 failed。
 * 不触网。
 */
const test = require('node:test');
const assert = require('node:assert');
const api = require('../src/api/index.js');

test('searchAlbum(all): 某源抛错时 failed 含该源，其余专辑还在', async () => {
  const plugins = api.registry.getAll().filter((p) => typeof p.searchAlbum === 'function');
  assert.ok(plugins.length >= 2, '至少两个平台有专辑搜索');
  const originals = new Map();
  try {
    for (const p of plugins) {
      originals.set(p, p.searchAlbum);
      if (p.id === 'qq') {
        p.searchAlbum = async () => { throw new Error('qq 专辑挂了'); };
      } else {
        p.searchAlbum = async () => ({
          albums: [{ mid: `${p.id}-a`, title: '专辑', source: p.id }],
          total: 1,
        });
      }
    }
    const r = await api.searchAlbum('周杰伦', 'all', 1);
    assert.ok(Array.isArray(r.failed));
    assert.ok(r.failed.includes('qq'));
    assert.ok(r.albums.some((a) => a.source !== 'qq'), '不能只剩 QQ');
    assert.ok(r.albums.length > 0);
  } finally {
    for (const [p, fn] of originals) p.searchAlbum = fn;
  }
});

test('searchAlbum(all): 去重键是 source+mid，无 mid 的条目互不覆盖', async () => {
  const plugins = api.registry.getAll().filter((p) => typeof p.searchAlbum === 'function');
  const originals = new Map();
  try {
    for (const p of plugins) {
      originals.set(p, p.searchAlbum);
      if (p.id === 'qq' || p.id === 'netease' || p.id === 'kugou') {
        p.searchAlbum = async () => ({
          albums: [
            { mid: 'same', title: p.id + '-same', source: p.id },
            { title: p.id + '-nomid', source: p.id },
          ],
          total: 2,
        });
      } else {
        p.searchAlbum = async () => ({ albums: [], total: 0 });
      }
    }
    const r = await api.searchAlbum('周杰伦', 'all', 1);
    const same = r.albums.filter((a) => a.mid === 'same');
    const nomid = r.albums.filter((a) => !a.mid);
    assert.deepStrictEqual(same.map((a) => a.source).sort(), ['kugou', 'netease', 'qq']);
    assert.strictEqual(nomid.length, 3);
  } finally {
    for (const [p, fn] of originals) p.searchAlbum = fn;
  }
});
