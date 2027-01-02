# ADR-0004：列表内自动连播的无缝播放（gapless）

| 项目 | 内容 |
|---|---|
| 编号 | 0004 |
| 标题 | 生产播放器采用「静音预热下一首 + 交界点单路增益交换」实现 gapless |
| 状态 | **Accepted（已接受）** |
| 决策日期 | 2026-12-31 |
| 决策者 | 架构组 / 交付负责人 |
| 相关文档 | 台账 `20261024-007`、[`docs/archive/design/P0-crossfade.md`](../archive/design/P0-crossfade.md)、[`docs/architecture/PLAYBACK-ENGINE.md`](../architecture/PLAYBACK-ENGINE.md) |
| 影响范围 | `src/renderer/app/core/gapless.ts`、`src/renderer/app/stores/player.ts`、设置页、prefs 白名单、语言包、测试 |

---

## 一、背景

台账 `20261024-007` 的判据①要求「列表内切歌 gapless 零静音断点」。旧蓝图中 gapless 的
前置是播放引擎迁移阶段 3，但**旧渲染层 `src/renderer/js` 已整层删除**，生产播放路径早已是
Vue `stores/player.ts`（唯一 audio 所有者 + 元素池 + 静音预热 + 冷切/换源/交接/交叉）。

现状事实（改动前）：

- 自动连播在 `ended` 事件里走 `next(true) → playSong()`；即使下一首已在备用元素上预热，
  也要等 `ended` 事件落到主线程、再执行一次 `play()`，这就是交界处的应用侧空窗。
- `core/crossfade.ts` 的编排层保留但生产默认关闭（`crossfadeMs` 档位有意不在 UI 暴露）。
- `singleSourceHandoff`（单源交接）是显式偏好、默认关：它在曲末约 0.7–1s 的窗口里提前切走，
  两路不同时出声，但会截掉上一首的尾音；不适合当默认的 gapless。
- 预取器 `core/skipPrep.ts` 已经把顺序/列表循环的下一首解析并静音预热到备用元素。

## 二、决策

新增独立模块 `core/gapless.ts`（纯函数、零 DOM）做判定与时间规划，`stores/player.ts` 落副作用：

1. **判定**（`canGaplessAdvance`）只在：开关打开、模式为 `order` / `list-loop`、
   下一首已在备用元素缓冲好、没有交叉/交接/冷切/睡眠收尾时放行。随机与单曲循环不预测。
2. **曲末规划**（`planGaplessLead`）：进入最后 `GAPLESS_ARM_WINDOW_MS = 1500ms` 后，
   在距交界 `GAPLESS_PRE_MS = 80ms` 时把下一首 `play()` 起来但增益为 0；
   到交界点只做一次**单路交换**：旧曲 `parkElement`（增益 0 + 暂停 + muted），
   新曲增益 1 并成为 `activeEl`，同时提交队列下标与元数据。
3. **兜底**：
   - 曲末窗口内的 `ended` 若已排程/已预热，直接走同一次交换（不回到硬切）；
   - 预载失败或下一首未缓冲时不排程，仍由既有 `ended → next(true)` 硬切兜底；
   - 用户暂停、seek、换曲、改音质/倍速、改模式、改队列、换源、睡眠「播完当前曲」
     都会 `cancelGapless()` 清掉定时器并把静音跑着的下一首停回原位。
4. **开关与持久化**：prefs 键 `gaplessEnabled`，默认 `true`，设置 → 播放新增「无缝播放」。
   它与 `singleSourceHandoff` 独立；后者打开时优先按交接路径走。
5. **不暴露 crossfade 档位**：保持 UI 隐藏，生产仍不走重叠交叉（只有测试注入 `allowFade`）。

### 为什么不把音频迁到 AudioBuffer/Web Audio 调度

`<audio>` + `MediaElementAudioSourceNode` 的音频图按元素建立，跨源流走 `lanyue-stream://`
代理；把整条链路改成 `decodeAudioData` 双缓冲需要重写取流、EQ、频谱、换源记忆与代理刷新。
现有元素池已具备「备用元素 + 静音预热」能力，在交界点做 80ms 静音预热 + 增益交换即可消除
应用侧空窗，且完全复用现有归属/回收/封印纪律。

## 三、量化验收口径

在 `test/player-gapless.runner.js`（真实 `stores/player.ts` + 假 audio/IPC，真实定时器）中：

| 项 | 观测 | 判据 |
|---|---|---|
| 无静音缝 | `ended` 事件触发时下一首已 `paused === false` 且在交换后立刻 `volume === 用户音量` | 交换前下一首已静音 `play()` 一次；`ended` 后 `current` 立即指向下一首 |
| 不叠音 | 每次采样 `audible().length`（未暂停、非 muted、音量 > 0.001） | 恒为 1（暂停时 0），预热中的下一首音量为 0 不计入 |
| 不重复取流 | 下一首 `getDownloadUrlSmart` 调用次数 | 预热后不再新增 |
| 不误触发 | 随机 / 单曲 / 睡眠「播完当前曲」/ 关闭开关 | 曲末不提前换歌；ended 仍按原路径硬切或停下 |
| 不回归 | 现有 crossfade / handoff / cold-cut / queue-pause / sleep-timer / core-fixes 测试 | 全绿（crossfade runner 的两处「曲尾预热不能重叠」改判为 **audible** 口径） |

实测：`test/gapless.test.js` 8 条 + `test/player-gapless.test.js` 1 条通过；全量 `npm test` 见 PR。

## 四、后果

- 列表内顺序/列表循环自动连播在应用层没有「ended → 再取流/再 play」的空窗；
  静音预跑走掉的开头在交换出声前 `currentTime = 0` 复位，下一首的开头样本不丢。
- 交换定时器到点会按媒体实时余量复核（`GAPLESS_SWAP_TOLERANCE_MS`）：若中途缓冲卡住、
  媒体时间没走到交界点，按新余量重排而不是截掉上一首的尾音；自然播完的 pause 不取消交接，
  仍由 `ended` 完成交换。队列在交界前被改动（如撤销「下一首播放」）时目标作废、不激活。
- 真机声卡级 RMS 采样（录系统输出）不在本 ADR 的自动化范围，Node 侧以事件时序与
  「`ended` 瞬间下一首已出声」作为可重复的时间线证据；真机听感留待 QA 抽检。
- 台账 `007` 的 gapless 半块不再依赖已删除的旧引擎迁移阶段 3，记录见台账变更列。
