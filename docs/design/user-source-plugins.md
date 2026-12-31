# 音源插件体系（内置音源 + 导入用户音源）

> 状态：**已实现**（2026-12-31）
> 相关文件：`src/api/sourcePlugins/`、`src/main/ipc/sourcePlugins.js`、`src/renderer/app/views/SettingsView.vue`（音源插件面板）、`examples/user-source.example.js`

## 1. 总览

内置 8 个平台（`src/api/platforms/*.js`）本身就是插件：每个文件导出自描述 manifest，
由 `pluginRegistry` 自动发现并推导能力位。用户导入的音源脚本经过校验后，
也会被编译成**同构 manifest**，以 `user:<id>` 注册进同一个 registry。

因此用户源与内置源在下游完全同构，零处硬编码：

| 能力 | 复用链路 |
|---|---|
| 搜索（单源 / 全部聚合） | `search-music` → `gateway.search` → registry |
| 取流 / 换源 | `get-download-url-smart` → `resolveTrackService` → `gateway.getUrl` |
| 歌词 | `get-lyrics` → `gateway.getLyrics` / `getLyricsByTitle` |
| 来源健康度 / 换源排序 | `sourceHealth`（按 source id 记账） |
| IPC / preload / MCP | `src/shared/ipcContract.js` 单一事实来源派生 |
| 渲染层平台下拉与名称 | `get-platforms`（registry `toClientPayload()`） |

设置 →「音源插件」面板把内置源与导入源并列展示：能力标签、启用状态、错误信息、
来源域名；内置源不可删除，用户源支持启用/停用/删除。导入可粘贴脚本或经系统
文件对话框读取 `.js` 文件。

## 2. 脚本规范

用户脚本为 CommonJS 风格，通过 `module.exports` 导出一个对象：

```js
module.exports = {
  id: 'my-source',              // 必填：2-21 位小写字母/数字/_/-，以字母开头
  name: '我的音源',               // 必填：显示名（≤60 字符）
  nameEn: 'My Source',          // 可选
  version: '1.0.0',             // 可选
  minHostVersion: '1.0.0',      // 可选：宿主版本低于此值拒绝加载
  hosts: ['https://api.example.com'], // 可选：仅 http(s)://裸主机名，最多 32 个
  policies: {                   // 可选
    order: 900,                 // 排序（100-999，内置源 10-80）
    aggregateLimit: 10,         // "全部" 聚合每页条数上限（0-50，0=不参与聚合）
    fallbackSource: false,      // 是否作为跨源换源候选
  },
  async search(keyword, page, host) { /* 返回歌曲数组或 { songs: [] } */ },
  async getUrl(id, quality, host) { /* 返回 { url, ext? } */ },
  async getLyrics(id, host) { /* 可选：LRC 字符串或 { lrc } */ },
  async getLyricsByTitle(title, artist, host) { /* 可选 */ },
};
```

歌曲字段约定与内置平台一致（见 `src/api/songShape.js`）：`id` / `title` 必填且非空，
`duration` 单位为**毫秒**，`source` 由宿主强制改写为 `user:<id>`。

### host API

脚本唯一的出网通道（`host` 为第三个参数，也是沙箱全局变量）：

- `host.get(url, options?)` → GET
- `host.post(url, body, options?)` → POST
- `host.request(url, options)` → 通用（GET / POST / HEAD）

`options` 支持 `headers`、`timeout`（≤15000ms）、`maxBytes`（≤8MiB）。
请求的 origin 必须命中 `hosts` 声明，否则直接拒绝；响应由 `request.js` 返回解析后的
JSON 或文本。

## 3. 安全模型

1. **静态分析**（`validator.js`）：导入前剥离注释与字符串后扫描危险原语
   （`fetch` / `XMLHttpRequest` / `require` / `import` / `eval` / `new Function` /
   `process` / `fs` / `Buffer` / `child_process` / `globalThis` / `constructor.constructor` 等），
   命中即拒绝并给出违规行号与原因。
2. **vm 沙箱**（`runtime.js`）：`codeGeneration.strings=false`（`eval` / `Function` 运行期直接抛错），
   上下文只注入 `module` / `exports` / `host` / 安全 `console`，没有 `require` / `process` / `fetch` / `fs`。
3. **调用限额**：加载 2s、同步调用 8s、整体调用 12s；搜索结果最多 50 条、
   字符串按字段截断；返回值 JSON 往返剔除函数与循环引用。
4. **出网闸口**：`host` 仅允许 `hosts` 声明的 origin，且仍走 `src/api/request.js` 的
   SSRF 防护（内网 / 元数据地址拒绝）与逐跳重定向校验。
5. **凭据隔离**：脚本拿不到 Cookie、token；`request.js` 不会自动附加 Cookie。
   用户脚本自己带 Cookie 头也只能带它自己的值。
6. **持久化**：`userData/user-sources.json`（`atomicWriteJson` 原子写）。
   启动只注册「已启用且校验通过」的脚本，坏脚本在面板里显示错误、不注册。

### 与设计稿的取舍（P1-user-source-sandbox.md）

- 设计稿计划用 `utilityProcess` 做进程级隔离；本期实现为 **vm 沙箱 + 静态分析 +
  origin 白名单 + 调用超时**。原因：utilityProcess 需要独立入口文件与 MessagePort 桥接，
  在 Vite 主进程打包与 Node 单测里都要额外的构建面；vm 方案能直接单测并覆盖主要威胁。
  进程级隔离可作为后续加固项（对外接口不变）。
- 设计稿的 `hostApi.platformXxx`（转发内置平台调用）与 `userSource.search` 等独立通道
  不再采用：用户脚本直接用自己的 `hosts` 与 `host.get` 出网，并注册进统一 registry，
  复用现有 `search-music` / `get-download-url` / `get-lyrics` 通道（下游同构、无重复入口）。
- 契约新增 `source-plugins-list / pick-file / import / remove / set-enabled`；
  导入/删除属于高权限写操作，**不暴露给 MCP**；MCP 只新增只读 `list_source_plugins`。

## 4. 示例

仓库内示例见 `examples/user-source.example.js`（不会自动启用，需在设置页手动导入）。
