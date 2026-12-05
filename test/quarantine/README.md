# test/quarantine — 隔离用例区

本目录被门禁 glob **显式排除**（`"test/*.test.js" "test/!(quarantine)/**/*.test.js"`），
因此不会进入默认测试门禁（`npm test` 与 `node scripts/test-stable.cjs` 都看不见这里）。

> 口径变化（2026-12-04）：门禁 glob 改成覆盖 `test/` 全部子目录后，排除动作从「碰巧不匹配」
> 变成「写死的 `!(quarantine)` 排除」。这条排除由 `test/scripts-hygiene.test.js` 钉住，
> 改 glob 必须同时改那里。

## 为什么要隔离

有些用例**无法在本地稳定运行**，但它们验证的不是业务逻辑，而是外部环境：
真实第三方服务、付费账号、GUI/人工操作、特定硬件。把它们留在默认门禁里只会产生噪声与
「伪失败」，久而久之所有人都学会忽略红灯 —— 那才是真正的损失。

**隔离不是「跳过」的另一种写法。** 判据很窄：

| 可以进来 | 不许进来 |
|---|---|
| 依赖真实网络 / 第三方服务 / 账号 | 只是跑得慢（性能问题必须修，不能隔离） |
| 依赖 GUI、人工点击、视觉比对 | 断言不稳定但能修（要先修稳定性） |
| 依赖特定硬件 / 特定操作系统能力 | 为了让门禁变绿而挪走（掩盖回归） |

## 登记表

每条隔离用例都必须在这里登记，否则视为未隔离（下一个人不知道该找谁、什么时候能放回）。

| 用例文件 | 原因 | 复现命令 | 恢复条件 | 登记人 / 日期 |
|---|---|---|---|---|
| `contract.test.js`（原 `test/platforms/contract.test.js`） | 平台契约测试**会真出网**：它用 `loadAllPlatformPlugins()` 加载**真实**平台插件且没有装 `mockRequest()` 桩，于是 `search` / `getUrl` 两个用例直接打第三方服务。实测 `not ok 6 - search 方法：返回 Promise 或数组`，`ERR_TLS_CERT_ALTNAME_INVALID`（`search.5sing.kugou.com` 的证书只覆盖 `*.kugou.com`），单条耗时约 25s。文件头「本测试不触网，使用桩数据验证契约」与实现不符——它此前从未被执行过，是因为门禁 glob 只扫 `test/` 顶层 | `node --test --test-timeout=60000 "test/quarantine/*.test.js"` | 给它装上 `mockRequest()` 桩（或改用 `createPlatformStub`）使其真正离线可跑，再移回 `test/platforms/` 并恢复「平台契约」的守门作用 | 主控 / 2026-12-04 |

## 巡检

默认门禁看不见本目录，必须定期人工跑一遍（建议每季度，或每次发版前）：

```powershell
node --test --test-timeout=60000 "test/quarantine/*.test.js"
```

发现某条已能稳定运行：移回 `test/`，删掉本表中对应行，并在 PR 说明「恢复原因 + 最近一次实跑证据」。

治理背景、根因与推荐跑法见 `docs/process/TEST-STABILITY.md`。