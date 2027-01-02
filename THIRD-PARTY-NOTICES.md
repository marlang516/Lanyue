# 第三方组件声明

本项目自身以 MIT 许可发布（见 [LICENSE](LICENSE)）。安装包中还包含下列第三方组件，其许可证与本项目不同，特此声明。

## 随应用分发的 LGPL-3.0-only 组件

| 组件 | 版本 | 许可证 | 上游 |
| --- | --- | --- | --- |
| `@unblockneteasemusic/server` | 0.28.0 | LGPL-3.0-only | <https://github.com/UnblockNeteaseMusic/server> · <https://www.npmjs.com/package/@unblockneteasemusic/server> |

- **引入路径**：`lanyue` → `@neteasecloudmusicapienhanced/api` → `@unblockneteasemusic/server`（生产依赖树中的传递依赖，用于网易云音乐搜索与取流）。
- **分发形态**：未被修改的原始 npm 包，随 Windows 安装包（`resources/app.asar.unpacked/node_modules/@unblockneteasemusic/server/`）分发。
- **许可证文本**：上游包自带的 `COPYING`（GPL-3.0）与 `COPYING.LESSER`（LGPL-3.0）随包分发在同一目录下。
- **可替换性**：依据 LGPL-3.0 对可替换库的要求，该包**不进入 `app.asar`**，而是通过 `build/config.cjs` 的 `asarUnpack` 规则解包到 `resources/app.asar.unpacked/node_modules/@unblockneteasemusic/server/`。用户可以用自行构建的兼容版本替换该目录下的同名包，无需重新构建或重新安装本应用；替换时请保持上游包的文件结构与入口（`package.json` 的 `main`）不变。
- **源代码获取**：上游源代码见上方仓库地址，许可证全文也随包提供。若上游仓库不可达，可从 npm 注册表的对应版本 tarball 中获取完整源码。

## 其他第三方组件

其余随包分发的第三方组件均为 MIT / ISC / BSD / Apache-2.0 等宽松许可证，完整依赖树见 [package-lock.json](package-lock.json)。
