/**
 * stores/settings/index.ts —— 设置 store 的对外出口
 *
 * 各域住在同目录的子模块里，这里只做汇总导出；调用方仍从 `stores/settings` 取，
 * 不需要知道内部分了几个文件。
 */
export { settings } from './state';
export { TABS, builtinPlatforms, loadSettings, setTab } from './lifecycle';

export {
  chooseTheme, chooseLanguage, chooseQuality, changeVolume, changeRate,
  changeCrossfade, changeHandoff, changeGapless, changeCoverParticles, changeSpectrumAtmosphere,
  changeHeartbeat, changeLyricOffset, chooseSaveDir,
} from './prefs';

export {
  toggleCookieEditor, saveCookie, verifyCookie, clearCookie, openLogin,
} from './accounts';

export {
  saveTemplate, deleteTemplate, activateTemplate,
} from './templates';

export {
  exportData, exportDiagnostics, importData,
} from './backup';

export {
  checkUpdate, downloadUpdate, restartInstall, changeBetaUpdates,
} from './updater';

export {
  loadWebdavConfig, saveWebdav, syncWebdav, cancelWebdavSync,
} from './webdav';

export {
  runSourceProbe, cancelSourceProbe,
  loadSourcePlugins, setProxySearchEnabled, refreshSourceCatalog, installCatalogSource,
  pickUserSourceFile, importUserSource, removeUserSource, toggleUserSource,
} from './sources';

export {
  loadMcp, loadMcpSnippet, loadMcpAudit, applyMcpPort, toggleMcpService, retryMcpService,
  rotateMcpToken, copyMcpSnippet, clearMcpAudit,
} from './mcp';

export {
  loadScrobbleStatus, saveScrobble, changeScrobbleEnabled, connectLastfm, finishLastfmAuth,
  disconnectLastfm, connectListenbrainz, disconnectListenbrainz, openScrobbleLink,
} from './scrobble';

export type {
  McpStatus, McpAuditItem, WebdavState, ScrobbleStatus, ScrobbleState,
  BuiltinSourceInfo, UserSourceInfo, SourcePluginsList, SourceCatalogEntry,
  ProbeResultItem, SettingsTab,
} from './types';
