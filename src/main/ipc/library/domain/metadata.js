/**
 * 本地音乐库 IPC · domain · 元数据/标签域
 * 纯业务逻辑：所有外部依赖经 deps 注入。
 */

/**
 * @param {{ localLibrary: typeof import('../infra/localLibrary'), online: typeof import('../infra/online') }} deps
 */
function register(deps) {
  const { localLibrary, online } = deps;

  /** @param {string} filePath */
  async function readLocalMetadata(filePath) {
    return await localLibrary.readAudioMetadata(filePath);
  }

  /** @param {string} filePath @param {unknown} tags */
  async function updateId3Tags(filePath, tags) {
    return await localLibrary.writeAudioMetadata(filePath, /** @type {Parameters<typeof localLibrary.writeAudioMetadata>[1]} */ (tags));
  }

  /** @param {string} filePath @param {string} imageBase64 */
  async function updateId3Cover(filePath, imageBase64) {
    return await localLibrary.writeAudioCover(filePath, imageBase64);
  }

  /** @param {string} [title] @param {string} [artist] */
  async function fetchOnlineCover(title, artist) {
    const result = await online.fetchOnlineCover(title || '', artist || '');
    if (!result) return { success: false, error: '未找到匹配的封面' };
    return { success: true, ...result };
  }

  return { readLocalMetadata, updateId3Tags, updateId3Cover, fetchOnlineCover };
}

module.exports = register;
