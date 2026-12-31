/**
 * 示例用户音源插件（不会自动启用；仅作编写规范示例）
 *
 * 导入方式：设置 → 音源插件 → 从文件读取本文件 → 导入并启用。
 * 需要把 id / hosts / 接口路径替换成你自有或已获授权的音源服务。
 *
 * 约束（静态分析会在导入时检查）：
 *   - 不能使用 fetch / require / eval / process / fs / window 等危险原语
 *   - 只能通过 host.get / host.post / host.request 访问 hosts 里声明的域名
 *   - 返回值会被收敛：search 最多 50 条，字符串有长度上限
 */

module.exports = {
  id: 'example-source',
  name: '示例音源',
  nameEn: 'Example Source',
  version: '1.0.0',
  // 只能声明 origin（scheme + 裸主机名，不带路径/端口）
  hosts: ['https://api.example.com'],
  // 可选：order 越小越靠前（100-999，内置源为 10-80）；aggregateLimit 为聚合搜索每页条数上限
  policies: { order: 900, aggregateLimit: 10 },

  /**
   * 搜索歌曲。
   * @param {string} keyword 关键词
   * @param {number} page    页码（从 1 开始）
   * @param {object} host    宿主 API：{ get(url, opts), post(url, body, opts), request(url, opts) }
   * @returns {Promise<Array<{id:string|number,title:string,artist?:string,album?:string,cover?:string,duration?:number}>>}
   *          duration 单位必须是毫秒
   */
  async search(keyword, page, host) {
    const url = 'https://api.example.com/search?q=' + encodeURIComponent(keyword) + '&page=' + page;
    const data = await host.get(url);
    return ((data && data.list) || []).map((item) => ({
      id: String(item.id),
      title: item.name,
      artist: item.artist || '',
      album: item.album || '',
      cover: item.cover || '',
      duration: Number(item.durationMs) || 0,
    }));
  },

  /**
   * 取播放直链。
   * @returns {Promise<{url:string, ext?:string}>} url 必须是 http(s)
   */
  async getUrl(id, quality, host) {
    const data = await host.get('https://api.example.com/song/' + encodeURIComponent(id) + '/url?quality=' + encodeURIComponent(quality));
    return { url: data.url, ext: data.ext || 'mp3' };
  },

  /**
   * 可选：歌词。返回 LRC 字符串或 { lrc: string }。
   */
  async getLyrics(id, host) {
    const data = await host.get('https://api.example.com/song/' + encodeURIComponent(id) + '/lyric');
    return { lrc: data.lrc || '' };
  },
};
