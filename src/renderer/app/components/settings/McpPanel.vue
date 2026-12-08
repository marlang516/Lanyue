<script setup lang="ts">
/**
 * components/settings/McpPanel.vue —— AI Agent 接入（MCP）设置面板
 *
 * 旧层这份面板在 src/renderer/js/views/settings/mcp.js，随旧层整层删除。
 * MCP 本地服务本身是**保留**功能（主进程 src/main/ipc/** 全部保留），
 * 它不能有后端、没入口，所以这里在新层重做一份，行为照旧层：
 *   状态（运行中 / 已启用但端口被占 / 未启用）· 端口 · 启停 · 令牌
 *   · 一键接入片段 · 调用审计（最近 20 条 + 清空）
 *
 * 安全口径：访问令牌**不回显明文**。主进程回的 token 只用来判断「有没有」，
 * 界面上只显示「已配置」的只读占位符。
 */
import { computed, onMounted } from 'vue';
import { t } from '../../core/i18n';
import {
  settings,
  loadMcp,
  applyMcpPort,
  toggleMcpService,
  retryMcpService,
  rotateMcpToken,
  copyMcpSnippet,
  clearMcpAudit,
} from '../../stores/settings';

onMounted(() => { void loadMcp(); });

/** 端口草稿：用户改了还没点「应用」时就是这个值 */
const portDraft = computed({
  get: () => settings.mcp.portDraft,
  set: (v: string) => { settings.mcp.portDraft = v; },
});

/** 偏好里是否打开了服务（端口被占时 running 为 false，但仍然是已启用） */
const enabled = computed(() => !!(settings.mcp.status && settings.mcp.status.enabled));

/** 服务是否正在监听 */
const running = computed(() => !!(settings.mcp.status && settings.mcp.status.running));

/** 状态行：运行中 / 已启用但端口被占 / 未启用 */
const statusText = computed(() => {
  const st = settings.mcp.status;
  if (!st) return '';
  if (st.running) return t('settings.general.mcpStatusRunning', { url: st.url });
  return st.enabled
    ? t('settings.general.mcpStatusPortBusy')
    : t('settings.general.mcpStatusOff');
});

/** 令牌输入框：只说「有没有」，绝不回显明文 */
const tokenText = computed(() => (
  settings.mcp.tokenConfigured
    ? t('settings.general.mcpTokenConfigured')
    : t('settings.general.mcpTokenPlaceholder')
));

/**
 * 审计条目：内容由外部 Agent 传进来，任何字段都只当纯文本渲染
 * （Vue 插值自带转义，不会变成 HTML）。
 */
const auditRows = computed(() => settings.mcp.audit.map((item) => ({
  time: item.ts ? new Date(item.ts).toLocaleString() : '',
  tool: item.tool || '',
  ok: item.ok === true,
  detail: [item.summary, item.err].filter(Boolean).join('  '),
})));
</script>

<template>
  <div class="mcp">
    <h4>{{ t('settings.general.mcpTitle') }}</h4>
    <p class="hint">{{ t('settings.general.mcpHint') }}</p>

    <div class="row">
      <label class="lab" for="mcp-port">{{ t('settings.general.mcpPortLabel') }}</label>
      <input
        id="mcp-port"
        v-model="portDraft"
        class="ly-input port"
        type="number"
        min="1"
        max="65535"
      >
      <button class="ly-btn" @click="applyMcpPort">{{ t('settings.general.mcpApplyPort') }}</button>
      <span class="hint inline">{{ t('settings.general.mcpPortRestartHint') }}</span>
    </div>

    <div class="row">
      <label class="lab" for="mcp-token">{{ t('settings.general.mcpTokenLabel') }}</label>
      <input id="mcp-token" class="ly-input token" type="text" readonly :value="tokenText">
      <button class="ly-btn" @click="toggleMcpService">
        {{ enabled ? t('settings.general.mcpStop') : t('settings.general.mcpStart') }}
      </button>
      <button v-if="enabled && !running" class="ly-btn" @click="retryMcpService">
        {{ t('settings.general.mcpRetry') }}
      </button>
      <button class="ly-btn" @click="rotateMcpToken">{{ t('settings.general.mcpRotate') }}</button>
    </div>
    <p class="hint">{{ statusText }}</p>

    <div class="block">
      <label class="lab">{{ t('settings.general.mcpSnippetLabel') }}</label>
      <textarea
        class="ly-input snippet"
        rows="6"
        readonly
        spellcheck="false"
        :value="settings.mcp.snippet"
        :placeholder="settings.mcp.snippetError"
      ></textarea>
      <div class="row">
        <button class="ly-btn" @click="copyMcpSnippet">{{ t('settings.general.mcpSnippetCopy') }}</button>
      </div>
      <p class="hint">{{ t('settings.general.mcpSnippetHint') }}</p>
    </div>

    <div class="block">
      <label class="lab">{{ t('settings.general.mcpAuditTitle') }}</label>
      <p class="hint">
        {{ t('settings.general.mcpAuditHint', {
          count: settings.mcp.auditCount,
          max: settings.mcp.auditMax,
          rateLimited: settings.mcp.auditRateLimited,
        }) }}
      </p>
      <ul v-if="auditRows.length" class="audit">
        <li v-for="(row, i) in auditRows" :key="i" class="audit-row">
          <span class="time ly-num">{{ row.time }}</span>
          <span class="tool ly-mono">{{ row.tool }}</span>
          <span class="ly-tag" :class="row.ok ? 'ly-tag-ok' : 'ly-tag-danger'">
            {{ row.ok ? 'OK' : 'FAIL' }}
          </span>
          <span class="detail ly-muted">{{ row.detail }}</span>
        </li>
      </ul>
      <p v-else class="hint">{{ t('settings.general.mcpAuditEmpty') }}</p>
      <div class="row">
        <button class="ly-btn ly-btn-danger" @click="clearMcpAudit">
          {{ t('settings.general.mcpAuditClear') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mcp { margin-top: var(--sp-6); }
.mcp h4 { font-size: var(--fs-sm); font-weight: var(--fw-bold); margin-bottom: var(--sp-3); }
.hint { margin-top: var(--sp-2); font-size: var(--fs-xs); color: var(--ink-3); line-height: 1.7; }
.hint.inline { margin-top: 0; }

.row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-top: var(--sp-3); }
.block { display: flex; flex-direction: column; align-items: stretch; gap: var(--sp-2); margin-top: var(--sp-5); }
.lab { font-size: var(--fs-xs); color: var(--ink-2); }

.port { width: 120px; }
.token { width: 220px; }
.snippet { font-family: var(--font-mono); font-size: var(--fs-2xs); resize: vertical; }

.audit { display: flex; flex-direction: column; gap: 2px; max-height: 200px; overflow-y: auto; }
.audit-row {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 4px var(--sp-3); border-radius: var(--r-sm);
  background: var(--glass-3); border: 1px solid var(--hairline);
}
.audit-row .time { color: var(--ink-3); font-size: var(--fs-2xs); flex-shrink: 0; }
.audit-row .tool { color: var(--ink-2); font-size: var(--fs-xs); flex-shrink: 0; }
.audit-row .detail {
  font-size: var(--fs-2xs); min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>
