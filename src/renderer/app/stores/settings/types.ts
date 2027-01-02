/**
 * stores/settings/types.ts —— 设置 store 各域的对外类型
 */

/**
 * MCP 服务状态。
 *
 * 注意这里**没有** token 字段：主进程回的令牌是明文，界面只显示「有没有」。
 */
export interface McpStatus {
  /** 偏好里是否打开了「启用服务」 */
  enabled: boolean;
  /** 服务当前是否真的在监听 */
  running: boolean;
  /** 被限流次数 */
  rateLimited: number;
  /** 当前生效的端口 */
  port: number;
  /** 本地服务地址 */
  url: string;
}

/** 主进程 mcp-status 的原始回包 */
export interface McpStatusRaw {
  enabled?: unknown;
  running?: unknown;
  rateLimited?: unknown;
  port?: unknown;
  url?: unknown;
  /** 是否已配置令牌（主进程只回这一位，明文不出主进程） */
  hasToken?: unknown;
}

/** 一条调用审计（内容由外部 Agent 决定，只当纯文本渲染） */
export interface McpAuditItem {
  ts: number;
  tool: string;
  ok: boolean;
  summary?: string;
  err?: string;
}

/** mcp-set-config / mcp-audit-clear 的回包 */
export interface McpMutation {
  success?: unknown;
  error?: unknown;
}

/** MCP 面板状态 */
export interface McpState {
  /** 服务状态；还没读到时为 null */
  status: McpStatus | null;
  /** 端口输入框草稿：改了不点「应用」就还没生效 */
  portDraft: string;
  /** 访问令牌是否已配置。只存这个布尔值，明文永远不进状态 */
  tokenConfigured: boolean;
  /** 一键接入片段（含令牌，用户主动复制） */
  snippet: string;
  /** 片段取不到时的原因 */
  snippetError: string;
  /** 最近 20 条调用审计 */
  audit: McpAuditItem[];
  auditCount: number;
  auditMax: number;
  auditRateLimited: number;
}

/** WebDAV 云同步表单（R-05：设置 → 高级面板） */
export interface WebdavState {
  url: string;
  user: string;
  /** 密码草稿：留空表示「保持已保存的密码不变」 */
  passDraft: string;
  hasPass: boolean;
  allowInsecure: boolean;
  lastSyncAt: number | null;
}

/** 听歌记录（Last.fm / ListenBrainz）状态：主进程只回「配过没有」，凭证永不进渲染层 */
export interface ScrobbleStatus {
  lastfm: {
    enabled: boolean;
    apiKeySet: boolean;
    apiSecretSet: boolean;
    connected: boolean;
    username: string;
    pendingAuth: boolean;
  };
  listenbrainz: {
    enabled: boolean;
    connected: boolean;
    username: string;
  };
}

export interface ScrobbleState extends ScrobbleStatus {
  lastfmApiKeyDraft: string;
  lastfmApiSecretDraft: string;
  listenbrainzTokenDraft: string;
  busy: string;
  message: string;
}

/** 内置音源（音源插件页展示） */
export interface BuiltinSourceInfo {
  id: string;
  name: string;
  nameEn?: string;
  icon?: string;
  caps: string[];
  order?: number;
}

/** 用户导入的音源插件 */
export interface UserSourceInfo {
  id: string;
  fullId: string;
  name: string;
  version: string;
  enabled: boolean;
  active: boolean;
  error: string | null;
  caps: string[];
  origins: string[];
  kind?: 'user' | 'lx';
  platforms?: string[];
  catalogId?: string | null;
  author?: string;
  homepage?: string;
  repo?: string;
  searchable?: boolean;
  searchPlatforms?: string[];
  installedAt: number;
  updatedAt: number;
}

export interface SourcePluginsList {
  builtin: BuiltinSourceInfo[];
  user: UserSourceInfo[];
  catalog: SourceCatalogEntry[];
  proxySearchEnabled: boolean;
  error?: string;
}

/** LX 在线音源目录条目 */
export interface SourceCatalogEntry {
  id: string;
  name: string;
  author: string;
  repo: string;
  homepage: string;
  url: string;
  description: string;
  platforms: string[];
  installed: boolean;
  installedId: string | null;
  enabled: boolean;
}

/** 源可用性实测（R-06）单条结果 */
export interface ProbeResultItem {
  source: string;
  ok: boolean;
  stage: string;
  error: string | null;
}

/** 设置页侧栏标签 */
export interface SettingsTab {
  id: string;
  /**
   * 标签的**词典键**，不是文案本身。
   * 模块级常量在加载时只求值一次：把中文写死在这里，语言切到 English
   * 后侧栏还是中文。渲染时再取词（`t(tab.labelKey)`）才会跟着变。
   */
  labelKey: string;
  icon: string;
}
