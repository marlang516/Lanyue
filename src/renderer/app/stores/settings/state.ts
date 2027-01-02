/**
 * stores/settings/state.ts —— 设置页共用的响应式状态（各域在自己的模块里改自己那一块）
 */
import { reactive } from 'vue';
import type { DownloadTemplate, PlatformInfo } from '../types';
import type {
  McpState,
  ProbeResultItem,
  ScrobbleState,
  SourcePluginsList,
  WebdavState,
} from './types';

/** 设置页状态 */
export interface SettingsState {
  tab: string;
  loading: boolean;
  version: string;
  platforms: PlatformInfo[];
  cookies: Record<string, string>;
  cookieDraft: Record<string, string>;
  cookieOpen: Record<string, boolean>;
  templates: DownloadTemplate[];
  activeTemplate: string | null;
  defaultDir: string;
  saveDir: string;
  /** 心动模式：队列播完后自动续播相似歌曲。默认关 */
  heartbeatEnabled: boolean;
  /** 参与 beta 预发布更新通道：默认关，打开后主进程才允许 allowPrerelease（FR-C3） */
  betaUpdatesEnabled: boolean;
  /** 切换更新通道后的一次性提示（含「不会自动降级安装」说明） */
  channelMsg: string;
  /** WebDAV 云同步配置面（R-05） */
  webdav: WebdavState;
  webdavBusy: '' | 'save' | 'sync';
  webdavMsg: string;
  /** 源可用性实测入口（R-06） */
  probeBusy: boolean;
  probeResults: ProbeResultItem[];
  probeMsg: string;
  /** 音源插件：内置源与用户导入源 */
  sourcePlugins: SourcePluginsList;
  sourceDraft: string;
  sourceBusy: boolean;
  sourceCatalogBusy: string;
  sourceMsg: string;
  checking: boolean;
  updateMsg: string;
  busy: string;
  /** MCP 本地服务（AI Agent 接入） */
  mcp: McpState;
  /** 听歌记录（Last.fm / ListenBrainz） */
  scrobble: ScrobbleState;
  /** 仅在 chooseTheme 后写入（旧层无初始键，保持可选） */
  theme?: string;
}

export const settings = reactive<SettingsState>({
  tab: 'appearance',
  loading: true,
  version: '',
  platforms: [],
  cookies: {},
  cookieDraft: {},
  cookieOpen: {},
  templates: [],
  activeTemplate: null,
  defaultDir: '',
  saveDir: '',
  heartbeatEnabled: false,
  betaUpdatesEnabled: false,
  channelMsg: '',
  webdav: {
    url: '',
    user: '',
    passDraft: '',
    hasPass: false,
    allowInsecure: false,
    lastSyncAt: null,
  },
  webdavBusy: '',
  webdavMsg: '',
  probeBusy: false,
  probeResults: [],
  probeMsg: '',
  sourcePlugins: { builtin: [], user: [], catalog: [], proxySearchEnabled: true },
  sourceDraft: '',
  sourceBusy: false,
  sourceCatalogBusy: '',
  sourceMsg: '',
  checking: false,
  updateMsg: '',
  busy: '',
  mcp: {
    status: null,
    portDraft: '',
    tokenConfigured: false,
    snippet: '',
    snippetError: '',
    audit: [],
    auditCount: 0,
    auditMax: 0,
    auditRateLimited: 0,
  },
  scrobble: {
    lastfm: {
      enabled: false,
      apiKeySet: false,
      apiSecretSet: false,
      connected: false,
      username: '',
      pendingAuth: false,
    },
    listenbrainz: { enabled: false, connected: false, username: '' },
    lastfmApiKeyDraft: '',
    lastfmApiSecretDraft: '',
    listenbrainzTokenDraft: '',
    busy: '',
    message: '',
  },
});
