# 加一个音源平台（v3 之后的 SOP）

> 架构背景见 [platform-plugin-v3.md](./platform-plugin-v3.md)。
> 加平台只有一步：**新建 1 个文件**，其余（CORS 白名单 / 探针 / 换源候选 / 链接正则 / 界面）由 manifest 派生。

---

## 一句话

```bash
$EDITOR src/api/platforms/<id>.js     # 唯一要动的文件
node --test test/platform-contract.test.js    # 契约测试会告诉你漏了什么
```

---

## 步骤 1 · 写平台文件

照抄一个最简平台（`migu.js` 只有三能力）作为骨架：

```js
/**
 * <平台名> 音源适配器
 */
const request = require('../request');
const logger = require('../../utils/logger');

// ── 实现（内部函数名随意，manifest 里映射出去）────────────
async function mySearch(keyword, page = 1) { /* → { songs: [...] } */ }
async function myGetUrl(id, quality) { /* → { url } */ }
async function myGetLyrics(id) { /* → { lrc } */ }

module.exports = {
  // ── 事实 ──────────────────────────────────────────────
  id: 'myid',                 // 必填：全局唯一，用作 source 字段与 CSS 类名后缀
  name: '某某音乐',             // 必填：中文显示名
  nameEn: 'MyMusic',          // 必填：英文界面显示名
  icon: '🎵',                 // 可选：emoji，供 UI 使用

  // ── 徽标配色（必填）────────────────────────────────────
  // 契约测试要求三色齐全（漏了会红）；选色与现有 8 色可区分（红/黄/天蓝/青绿/蓝/紫/琥珀橙/粉）
  badge: { bg: 'rgba(56,189,248,.14)', fg: '#38bdf8', border: 'rgba(56,189,248,.24)' },

  // ── 网络域名（必填）—— CORS 白名单由此派生 ──────────────
  // ⚠️ 这是**唯一的安全边界**。列出该平台实际会请求的全部 origin，
  //    精确写，不要为了省事写宽（比如别写 https://kugou.com 去覆盖子域）。
  hosts: {
    origins: ['https://api.mymusic.com', 'https://cdn.mymusic.com'],
    // 仅当 CDN 域名是**动态**的（按地域/节点变化）才用后缀；
    // 后缀必须带前导点：'.mymusic.com'（防 evil-mymusic.com 绕过）
    originSuffixes: [],
  },

  // ── 链接识别（可选）—— 想让用户能直接粘贴该平台链接才需要 ──
  // ⚠️ extract 是**必需**的：parseMusicLink 靠它从匹配结果取 id。
  //    只写 type/re 会让链接识别静默失效（初版设计稿就漏了这个字段）。
  linkPatterns: [
    { type: 'song', re: /api\.mymusic\.com\/song\/(\d+)/, extract: (m) => m[1] },
  ],

  // ── 策略（必填，且必须**显式**写全，不依赖默认值）──────────
  // 这些是业务规则，代码里推导不出来，所以必须人写。
  // 契约测试要求这 4 个字段都在 —— 全用默认值时，
  // "这个平台不参与换源"和"作者忘了写"长得一模一样。
  policies: {
    order: 90,             // 展示/聚合顺序，小者在前。原值 10,20,…,80，
                           // 每档留 10 的间隙，插队用 45 这种值即可。
                           // ✅ v3 起顺序**不再**影响聚合条数（原先是按下标 10/10/5）。
    fallbackSource: true,  // 是否参与跨源换源候选。反例：bilibili=false，
                           // 因其 artist 是 UP 主名，参与换源只会制造错配。
    probeable: true,       // 是否参与设置页的可用性探针
    aggregateLimit: 30,    // 'all' 聚合时每页最多留几条，应等于 search() 的页大小；0 = 不参与
    supportsQuality: ['128k', '320k'],
  },

  // ── 实现（方法存在 = 能力存在，能力不用另写）─────────────
  search: mySearch,
  getUrl: myGetUrl,
  getLyrics: myGetLyrics,          // 有就写，没有就删
  // 以下有则自动推导为能力，无则不声明（**不要虚报**）：
  // getSongDetail   → capabilities.linkDetail（支持链接直取详情）
  // verifyCookie    → capabilities.cookie（支持 Cookie 登录）
  // searchAlbum / getAlbumSongs           → album / albumSongs
  // searchSinger / getSingerSongs / getSingerAlbums → singer / singerSongs / singerAlbums
  // getLyricsByTitle → lyricsByTitle

  // 保留老式具名导出（可选）：单测里 `require('../src/api/platforms/<id>')` 直接调
  // 内部纯函数用的，不影响 registry。
  _internal: { /* 纯函数，供单测断言 */ },
};
```

---

## 歌曲条目规范（songShape · 必读）

搜索返回的歌曲条目要经过 `src/api/songShape.js` 的 `asSong()` 收敛：

```js
const { asSong } = require('../songShape');

async function mySearch(keyword, page = 1) {
  // ... 拿到平台原始条目以后：
  return list.map((s) => asSong({ title: ..., source: 'myid', /* ... */ }));
}
```

`asSong` 只做**形状/类型收敛**（durations NaN→0、核心字段统一为字符串等），
字段取值逻辑仍由平台自己写。三条硬约定：

| 字段 | 约定 |
|---|---|
| `duration` | **毫秒整数**。平台源是秒的（qq `interval` / kugou `Duration` / kuwo `DURATION`）在平台文件里 `* 1000`；接口不返回的报 `0` |
| `artist` | 已连接好的字符串；连接符**按平台现状保留**（勿统一）：netease/qq `' / '`、migu/soda `'、'`、kuwo `', '` |
| 扩展字段 | 透传保留（netease `fee/albumMid`、qq `pay/numId` 是下游依赖），平台特有的随意加 |

丢单守卫（空 id / 空 title）留在平台里——各平台丢单条件不同，收拢会改变丢单集合。

---

## 步骤 2 · 跑测试

```bash
node --test test/platform-contract.test.js    # 契约测试（最快反馈）
npx eslint src/ test/                          # 必须 0 告警
node --test "test/*.test.js"                   # 全量单测
npm run build                                  # 打包产物（dist/api 是整目录复制）
```

契约测试会检查（这些就是"原来会静默失效"的地方）：

| 检查 | 漏了会怎样（v3 之前） |
|---|---|
| 必填字段齐全 | 平台被静默跳过，搜索里少一个源，无任何报错 |
| `badge` 三色齐全 | 徽标静默掉回灰色 |
| `policies` 4 字段显式声明 | 无法区分"故意排除换源"与"忘了配" |
| `hosts.origins` 与派生白名单一致 | 播放时才报跨域错误，报错难懂 |
| `linkPatterns[].extract` 存在 | 粘贴链接识别不出来 |
| 无硬编码守卫 | 防止有人又手写第二份平台清单 |

---

## 不需要手改的地方

CORS 白名单、探针数组、换源候选、链接正则、适配器表、平台下拉项、徽标样式、界面语言包里的平台名
全部由 manifest 派生；需要改的只有 `src/api/platforms/<id>.js` 一个文件。
`recommendations.js` 经 gateway 调平台，策略集中在其中的 `SOURCE_PREFERENCE` 常量
（`test/platform-contract.test.js` 钉住，不再直连平台模块或散落 if/else）。

---

## 排错

**"平台没被加载"**
```bash
node -e "const{defaultRegistry:r,loadPlatformPlugins}=require('./src/api/pluginRegistry');loadPlatformPlugins();console.log(r.getIds())"
```
`validate()` 现在会**抛错**而不是静默跳过 —— 启动日志里能直接看到缺哪个字段。

**"能搜到但播不了"**
九成是 `hosts.origins` 少了取流域名。取流走的是主进程 CORS 白名单，
搜索走的是主进程 `request`，两者路径不同 ⇒ **搜索通不代表域名配对**。

**"徽标是灰的"**
`badge` 缺失或 `id` 与 CSS 类名对不上。检查运行时注入的 `<style id="platformBadgeTheme">`。

**"打包后平台不见了"**
`dist/api/platforms/*.js` 必须是独立文件（`scripts/postbuild.js` 整目录复制 `src/api/`）。
若被 vite 打进入口包，`fs.readdirSync` 就会失败。
