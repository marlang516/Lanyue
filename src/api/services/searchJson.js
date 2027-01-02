'use strict';
/**
 * 搜索接口的统一读法（七个平台原先各抄了一份逐字相同的实现）
 *
 * 优先走 request.consumeSearchBody（4xx 与「响应不是对象」都在那一层抛）；
 * 旧 request / 测试桩没有该能力时退回普通 request()，并补同一道形状校验 ——
 * 否则 4xx 的 HTML 错误页会被当成「空结果」，用户看到的是「没搜到」而不是失败。
 *
 * request 作为入参传入：平台模块顶层持有的是 require('../request') 的引用，
 * 测试桩改 require.cache 后重新 require 平台模块，传进来的就是这个桩。
 */
/**
 * @param {((url: string, options?: import('../request').RequestOptions) => Promise<unknown>) & {
 *   consumeSearchBody?: (url: string, options?: import('../request').RequestOptions) => Promise<unknown>
 * }} request
 * @param {string} url
 * @param {import('../request').RequestOptions} [options]
 * @returns {Promise<object>}
 */
async function readSearchJson(request, url, options) {
  if (typeof request.consumeSearchBody === 'function') {
    return /** @type {Promise<object>} */ (request.consumeSearchBody(url, options));
  }
  const result = await request(url, options);
  if (result == null || typeof result !== 'object') {
    throw Object.assign(new Error('搜索失败：响应不是对象'), { code: 'BAD_SEARCH_PAYLOAD' });
  }
  return result;
}

module.exports = { readSearchJson };
