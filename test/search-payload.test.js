/**
 * 平台搜索：坏 body 必须抛，让 fanOut 记 failed。桩掉 request，不访问外网。
 */
const test = require('node:test');
const assert = require('node:assert');
const { mockRequest, loadPlatformPlugin } = require('./helpers/platformStub');

async function expectThrow(id, body) {
  const restore = mockRequest(async () => body);
  try {
    const plugin = loadPlatformPlugin(id);
    await assert.rejects(() => plugin.search('周杰伦', 1), /搜索失败|不是对象|BAD_SEARCH/);
  } finally {
    restore();
    delete require.cache[require.resolve(`../src/api/platforms/${id}.js`)];
  }
}

test('kugou/kuwo/migu 搜索遇到非对象响应会抛错', async () => {
  await expectThrow('kugou', 'not-json');
  await expectThrow('kuwo', '<html>403</html>');
  await expectThrow('migu', null);
});

test('kugou 搜索正常对象仍返回歌曲，空对象是 0 首而不是失败', async () => {
  const restore = mockRequest(async () => ({
    data: { lists: [{ SongName: '晴天', SingerName: '周杰伦', FileHash: 'ABC', Duration: 200 }] },
  }));
  try {
    const kugou = loadPlatformPlugin('kugou');
    const songs = await kugou.search('晴天', 1);
    assert.strictEqual(songs.length, 1);
    assert.strictEqual(songs[0].source, 'kugou');
    restore();
    delete require.cache[require.resolve('../src/api/platforms/kugou.js')];
    const restoreEmpty = mockRequest(async () => ({}));
    try {
      const again = loadPlatformPlugin('kugou');
      const empty = await again.search('晴天', 1);
      assert.deepStrictEqual(empty, []);
    } finally {
      restoreEmpty();
      delete require.cache[require.resolve('../src/api/platforms/kugou.js')];
    }
  } finally {
    restore();
    delete require.cache[require.resolve('../src/api/platforms/kugou.js')];
  }
});
