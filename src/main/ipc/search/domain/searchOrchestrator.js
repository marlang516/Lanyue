/**
 * 搜索域 domain —— 搜索业务编排
 * 纯业务逻辑，不依赖 electron、context.getCtx()、safeSend。
 *
 * 关键：返回形状必须与旧 IPC handler 完全一致。
 *   - 成功直接返回 api.searchMusic(...) 原样
 *   - 失败返回 { error: e.message, songs: [] }
 */

const { validateKeyword } = require('./search');

/**
 * 执行搜索业务流程。
 * @param {{ api: { searchMusic: Function }, keyword: string, source?: string, page?: number, opts?: Object }} deps
 *   keyword 用户输入的关键词；source 平台来源（默认 all）；page 页码；opts 透传选项（loggedIn 等）
 * @returns {Promise<Object>} 直接返回 api.searchMusic 的原始结果；失败返回 { error, songs: [] }
 */
async function searchMusic({ api, keyword, source = 'all', page = 1, opts }) {
  const check = validateKeyword(keyword);
  if (!check.ok) {
    return { error: check.error, songs: [] };
  }
  try {
    return await api.searchMusic(check.keyword, source, page, opts);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), songs: [] };
  }
}

module.exports = {
  searchMusic,
};
