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

## 5. LX Music 音源格式兼容（2026-12-31）

第三方洛雪（LX Music）音源脚本与自有格式不同：脚本从 `globalThis.lx` 取宿主 API，
启动时 `lx.send(EVENT_NAMES.inited, { sources })` 声明平台，宿主通过
`lx.on(EVENT_NAMES.request, payload => url)` 请求某平台某音质的直链。

- **识别与编译**：`src/api/sourcePlugins/lxCompat.js` 自动识别 LX 脚本（`globalThis.lx` +
  `on/send` + `inited`），解析头部 `@name/@version/@author/@homepage` 元数据。
- **静态分析**：复用危险原语表，放行 `globalThis.lx` 以及无害的 `Buffer`/`globalThis`/
  `process.platform` 守卫（沙箱内这些全局不存在），继续拒绝 `fetch`/`require`/`eval`/
  `new Function`/`constructor.constructor` 等。
- **沙箱**：vm + `codeGeneration.strings=false`；注入与 LX 桌面端同口径的
  `lx.request`（经 `src/api/request.js`，SSRF 防护保留，新增 `fullResponse` 返回
  status/headers）、`lx.utils.crypto/buffer/zlib`、`lx.utils`、`EVENT_NAMES`、
  `env='desktop'`、`version='2.0.0'`、`currentScriptInfo`。LX 脚本无域名白名单，
  因此不设 origin 白名单，但同样没有 Cookie/文件系统/Node 能力，调用有超时与大小上限。
- **取流接入**：LX 源只提供取流（`musicUrl`），不参与搜索，因此不注册进
  `pluginRegistry`；`src/api/sourcePlugins/lxProviders.js` 维护已启用的 LX 源。
  内置平台（netease/qq/kuwo/kugou/migu）本源取流失败（含试听片段）后，
  `resolveTrackService` 自动并发尝试声明支持该平台/音质的 LX 源，先到先得；
  结果仍保留原平台 `source`，附 `fromLxSource/lxSource` 标记。它属于同平台兜底，
  不受跨源换源总开关约束。
- **歌曲字段映射**：`buildLxMusicInfo` 把 lanyue 歌曲转为 LX 的 musicInfo
  （wy: songmid；tx: songmid/strMediaMid；kw: rid；kg: fileHash + `_types` 音质 hash；
  mg: copyrightId）。音质映射：standard→128k、hq→320k、lossless→flac（逐级回退到源声明支持的档位）。

## 6. 在线 LX 音源目录（一键安装）

第三方 LX 音源脚本多数没有明确开源许可，**不随安装包分发**。

- 目录条目在 `src/api/sourcePlugins/lxCatalog.js`：只保存名称/说明/仓库/原始地址/平台标签；
  当前收录 pdone 仓库的整合源、星海、豆包、Huibq、溯音、轻量，Lingeng27 的 1010，
  以及洛雪官方示例 Free listen。
- 设置 →「音源插件」新增「在线 LX 音源目录」区，点击「一键安装」时通过
  `source-plugins-catalog-install` 在运行时拉取脚本，经与手动导入相同的静态分析 +
  沙箱校验后落盘到 `user-sources.json`（记录 `kind:'lx'`、`catalogId`），并立即启用。
- **镜像候选链**（`buildMirrorUrls`）：每条目录项按
  `fastly.jsdelivr.net/gh/{repo}@{branch}/{path}` → `cdn.jsdelivr.net/gh/...` →
  `ghproxy.net/https://raw.githubusercontent.com/...` → `raw.githubusercontent.com/...`
  顺序逐一尝试；某个镜像连接失败、返回空内容、HTML 错误页或非 LX 脚本时自动切下一个，
  全部失败返回「已尝试 N 个镜像」及每个镜像的失败原因。当前 9 条目录项的
  owner/repo/branch/path 均已用 fastly 镜像实测返回 200。
- 目录通道：`source-plugins-catalog-list`、`source-plugins-catalog-install`
  （导入属于高权限写操作，仍不向 MCP 开放）。

## 7. LX 音源搜索扩展（可搜索的独立 LX 音源）

**调研结论**：洛雪官方自定义源协议（`lx-music-desktop` 的 `renderer/preload.js`）只允许
`supportActions = { kw: ['musicUrl'], kg: ['musicUrl'], tx: ['musicUrl'], wy: ['musicUrl'],
mg: ['musicUrl'], local: ['musicUrl', 'lyric', 'pic'] }`，没有搜索动作；但社区已有源自行扩展：
例如「溯音音源」在 `sources.kw.actions` 声明 `['musicUrl', 'search']`，响应
`action: 'search'` 的请求，`info: { keyword, page, limit }`，返回歌曲数组
（`name / singer / albumName / id / source / interval`）。因此采用**向后兼容的可选扩展**：

- `sources[lxPlatform].actions` 额外声明 `'search'` 或 `'musicSearch'` 即视为支持搜索；
  宿主发送 `{ source: lxPlatform, action: 'search' | 'musicSearch', info: { keyword, page, limit } }`。
- 返回数组或 `{ list: [...] }` / `{ songs: [...] }`；条目兼容 lanyue 字段
  （`title/artist/album/cover/duration`）与 LX musicInfo 字段
  （`name/singer/albumName/img/interval/songmid/hash/rid/copyrightId`），可附带 `musicInfo`。
  时长支持毫秒、秒与 `"mm:ss"` / `"hh:mm:ss"`。
- 声明搜索的 LX 源会被编译成 registry 插件（id `lx:<recordId>`），能力包含 `search`
  （若同时声明 `musicUrl` 还可 `getUrl`），`policies.fallbackSource=true`：
  与内置源一起参与「全部」聚合搜索、去重、搜索页来源筛选、跨源换源与健康度。
  搜索结果 id 内嵌 `musicInfo`（`lxq:<lxPlatform>.<base64url>`），`getUrl` 无需服务端状态即可取流。
- 未声明搜索动作的 LX 源行为完全不变：仍只作为内置平台取流失败后的同平台兜底。
- 设置 →「音源插件」的 LX 条目显示「可搜索 / 仅取流」徽标。
- 示例见 `examples/lx-search-source.example.js`（演示 `musicSearch` 与 `musicUrl` 的响应格式）。

## 8. 仅取流 LX 源的代理搜索（可开关）

对**未声明** `search` / `musicSearch`、但声明了平台（`sources.wy/tx/kw/kg/mg`）的 LX 源，
当开关「让仅取流的 LX 源也可被搜索」开启（默认开）时，注册同名插件 `lx:<recordId>`
作为**代理搜索插件**：

- `search(keyword, page)`：按该 LX 源声明且可播放的平台，调用现有内置平台搜索
  （`gateway.search`），把结果 id 编成 `lxq:<lxPlatform>.<base64url(musicInfo)>`
  并把 `source` 标成该 LX 源；结果带该源徽标。
- `getUrl(id, quality)`：解码 id 后走该 LX 源的 `musicUrl` 取流。
- 策略：`aggregateLimit = 0`（**不进入「全部」默认聚合**，避免与内置平台结果重复刷屏）、
  `fallbackSource = false`（不作为跨源换源候选；需要时由内置源候选兜底）。只在用户
  在搜索页显式选择该 LX 源时才能搜到。
- 开关持久化在 `user-sources.json` 的 `proxySearch` 字段；通道
  `source-plugins-set-proxy-search`，设置 → 音源插件 页提供开关。
- 自带搜索动作的 LX 源不受该开关影响（仍注册直接搜索插件）。

### 翻页与聚合解耦（policies.pageSize）
`aggregateLimit` 只决定是否进入「全部」默认聚合；单源搜索的 `hasMore` 改看
`policies.pageSize`（0/缺省时回退 `aggregateLimit`）。LX 搜索源（aggregateLimit=20）
与代理搜索源（aggregateLimit=0、pageSize=20）显式选中时都能正常翻页（`page=2…`）。
