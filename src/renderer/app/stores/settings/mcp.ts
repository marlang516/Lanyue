/**
 * stores/settings/mcp.ts —— MCP 本地服务面板（AI Agent 接入）
 */
import { invoke } from '../../core/bridge';
import { toast, errText } from '../../core/toast';
import { confirmDialog } from '../../core/dialog';
import { t } from '../../core/i18n';
import { settings } from './state';
import type { McpAuditItem, McpMutation, McpStatusRaw } from './types';

/**
 * MCP 的通道不在 preload 的 METHODS 契约里（mcp-* 是直连通道），
 * 所以只能走 core/bridge.ts 的 invoke —— 那里有注释说明这件事。
 */

/**
 * 读 MCP 服务状态。
 *
 * 安全口径：主进程回的 token 是明文，这里**只取「有没有」这一位**，
 * 明文不进 store、不上界面。旧层把明文塞进只读输入框的做法不再沿用。
 */
export async function loadMcp(): Promise<void> {
  let raw: McpStatusRaw;
  try {
    raw = await invoke<McpStatusRaw>('mcp-status');
  } catch (e) {
    toast.error(t('toast.mcpFailed', { msg: errText(e) }));
    return;
  }
  if (!raw || typeof raw !== 'object') return;

  const port = Number(raw.port) || 0;
  const prevPort = settings.mcp.status ? settings.mcp.status.port : 0;
  settings.mcp.status = {
    enabled: raw.enabled === true,
    running: raw.running === true,
    rateLimited: Number(raw.rateLimited) || 0,
    port,
    url: String(raw.url || ''),
  };
  // 主进程只回 hasToken（明文令牌不再离开主进程）。
  settings.mcp.tokenConfigured = raw.hasToken === true;

  // 用户改过端口就保留草稿：别在别的操作刷新状态时把输入框抹回旧值
  const draft = Number(settings.mcp.portDraft);
  const draftEdited = settings.mcp.portDraft !== '' && draft !== prevPort;
  if (!draftEdited) settings.mcp.portDraft = port ? String(port) : '';

  await Promise.all([loadMcpSnippet(), loadMcpAudit()]);
}

/** 一键接入片段：主进程把令牌拼进片段，用户主动复制 */
export async function loadMcpSnippet(): Promise<void> {
  try {
    const r = await invoke<{ text?: unknown; error?: unknown }>('mcp-connect-snippet');
    settings.mcp.snippet = String((r && r.text) || '');
    settings.mcp.snippetError = String((r && r.error) || '');
  } catch (e) {
    settings.mcp.snippet = '';
    settings.mcp.snippetError = errText(e);
  }
}

/** 最近 20 条调用审计。条目内容由外部 Agent 决定，只当纯文本渲染。 */
export async function loadMcpAudit(): Promise<void> {
  try {
    const r = await invoke<{
      items?: unknown; count?: unknown; maxEntries?: unknown; rateLimited?: unknown;
    }>('mcp-audit', { limit: 20 });
    const items = r && Array.isArray(r.items) ? r.items : [];
    settings.mcp.audit = items as McpAuditItem[];
    settings.mcp.auditCount = Number(r && r.count) || 0;
    settings.mcp.auditMax = Number(r && r.maxEntries) || 0;
    settings.mcp.auditRateLimited = Number(r && r.rateLimited) || 0;
  } catch (e) {
    // 审计读不到就当没有记录，不在这里弹提示（每次刷新都会读一次）
    settings.mcp.audit = [];
    settings.mcp.auditCount = 0;
    settings.mcp.auditMax = 0;
    settings.mcp.auditRateLimited = 0;
    console.warn('[mcp] 读取调用审计失败:', e);
  }
}

/**
 * 改 MCP 配置：端口 / 启停 / 重置令牌都走这一个通道。
 *
 * 端口与令牌要等服务重启才生效 —— 主进程在服务运行时改这两样会自己
 * 先停后起，界面上的提示与这个行为对齐。
 */
async function applyMcpConfig(patch: {
  port?: number;
  enabled?: boolean;
  rotateToken?: boolean;
}): Promise<boolean> {
  try {
    const r = await invoke<McpMutation>('mcp-set-config', patch);
    if (!r || r.success !== true) {
      toast.error(t('toast.mcpFailed', { msg: String((r && r.error) || '') }));
      await loadMcp();
      return false;
    }
    await loadMcp();
    return true;
  } catch (e) {
    toast.error(t('toast.mcpFailed', { msg: errText(e) }));
    return false;
  }
}

/** 应用端口 */
export async function applyMcpPort(): Promise<void> {
  const port = Number(settings.mcp.portDraft);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    toast.error(t('settings.general.mcpPortInvalid'));
    return;
  }
  if (await applyMcpConfig({ port })) {
    toast.success(t('toast.mcpPortApplied'));
  }
}

/** 启动 / 停止本地服务。看 enabled，不看 running：已启用但端口被占时再发 enabled:true 关不掉。 */
export async function toggleMcpService(): Promise<void> {
  const enabled = !!(settings.mcp.status && settings.mcp.status.enabled);
  await applyMcpConfig({ enabled: !enabled });
}

/** 已启用但没在监听时重试启动。 */
export async function retryMcpService(): Promise<void> {
  await applyMcpConfig({ enabled: true });
}

/** 重置访问令牌：旧令牌立即失效 */
export async function rotateMcpToken(): Promise<void> {
  if (await applyMcpConfig({ rotateToken: true })) {
    toast.warn(t('toast.mcpTokenRotated'), 5000);
  }
}

/** 复制接入片段（片段含令牌，复制后提醒别外发） */
export async function copyMcpSnippet(): Promise<void> {
  const text = settings.mcp.snippet;
  if (!text) {
    toast.error(t('toast.mcpFailed', {
      msg: settings.mcp.snippetError || t('settings.general.mcpStatusOff'),
    }));
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast.warn(t('toast.mcpSnippetCopied'), 5000);
  } catch (e) {
    toast.error(t('toast.mcpSnippetFailed', { msg: errText(e) }));
  }
}

/** 清空调用审计 */
export async function clearMcpAudit(): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.general.mcpAuditClear'),
    body: t('settings.general.mcpAuditClearConfirm'),
    danger: true,
    okText: t('settings.general.mcpAuditClear'),
  });
  if (!ok) return;
  try {
    const r = await invoke<McpMutation>('mcp-audit-clear');
    if (r && r.success === true) {
      toast.success(t('toast.mcpAuditCleared'));
      await loadMcpAudit();
    } else {
      toast.error(t('toast.mcpFailed', { msg: String((r && r.error) || '') }));
    }
  } catch (e) {
    toast.error(t('toast.mcpFailed', { msg: errText(e) }));
  }
}
