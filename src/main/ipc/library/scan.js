/**
 * 本地音乐库 IPC · 扫描域
 * 注册：scan-local-library / load-library-index
 * 仅做参数校验 + 委托 domain；不直接触碰 electron/context/fsAsync。
 */

const { handle } = require('../register');

/** @param {{ scan: ReturnType<typeof import('./domain/scan')> }} deps */
function register(deps) {
  const { scan } = deps;

  // 扫描本地目录（增量扫描：缓存索引 + 只处理变更文件）
  // 参数沙箱与业务逻辑都在 domain 里：IPC 通道与 job runner 共用同一条实现。
  handle('scan-local-library', async (_, dirPath) => {
    try {
      return await scan.scanLocalLibrary(dirPath);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), songs: [] };
    }
  });

  // 读取缓存索引（启动时秒加载）
  handle('load-library-index', async () => {
    try {
      return await scan.loadLibraryIndex();
    } catch (e) {
      return { songs: [], dirPath: '', lastScan: 0 };
    }
  });
}

module.exports = register;
