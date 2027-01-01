# 参与 potato-skills

补充专家指南时，链接到原作的具体版本。对照[精选清单](installer/catalog.json)，标明哪些命令需另装，哪些只是内部依赖。写清调用前要配置什么、会改动什么、何时需要用户确认。

教学推演和项目记录分开写。工单里有验收条件，能说明团队提过这个要求。要说它已经通过，还需要测试结果或其他交付证据。

## 提交前必须通过

```bash
python3 scripts/validate.py       # 一致性检查（清单见脚本 CHECKS）
python3 scripts/negative_test.py  # 负向测试必须全过
python3 bench/run.py trigger --policy-only
python3 -m unittest discover -s bench -p 'test_*.py'
```

改动了 SKILL.md 的 description 或新增技能时，再跑触发测试（需要模型调用）：

```bash
python3 bench/run.py trigger
```

## 新增一个技能

1. 建 `skills/potato-<name>/SKILL.md`，frontmatter 含 `name` 和 `description`。
2. description 必须写清：做什么、什么时候用、含触发短语 `/potato-<name>`。
3. 正文必须含 `## 做法`、`## 可复制提示词` 和 `## 来源`，写明来源类别、可追溯链接和本地改编。
4. 在 README 表格中标出来源与调用方式。仅手动技能需加 `disable-model-invocation: true`，并在说明中写明「仅在用户明确调用」。只接受通用字段的校验器可能会拒绝这个标记。请保留它，并用仓库的手动命令检查核对。
5. 补齐 `bench/tasks/potato-<name>.json` 和 `bench/trigger/cases.json`，跑
   `python3 scripts/validate.py --only bench-coverage` 直到通过；数量门槛以该检查为准。
6. 更新 `.claude-plugin/marketplace.json` 的插件次版本号和介绍，同步 README 的技能总数和「按问题找技能」表格。开发分支允许清单领先最近标签一个 minor。发布时标签必须与清单完全一致。

## 修改精选安装器

[精选清单](installer/catalog.json)应与[首页入口](README.md#精选清单)一致。修改清单、安装代码或 npm 包时，先执行 `npm run bundle`，再执行 `npm test`，确认离线安装用例没有跳过。[打包和发布说明](installer/README.md#打包与发布)涵盖全局脚本的四个官方来源和项目版 npm 包的独立验收。修改全局版无需发布 npm 包。

## 发布前核对

- 核对 README 的安装示例、技能索引和版本下载链接。方法来源有变化时，更新 [方法对照](bench/COMMUNITY.md)，保留历史评测的版本和原始数字。
- 核对 `.claude-plugin/marketplace.json` 和 GitHub 仓库首页的 About。About 由 GitHub 单独保存，推送 README 不会更新它。发布标签前可在已登录 GitHub CLI 的仓库中执行以下检查。

```bash
about=$(gh repo view --json description --jq .description) &&
  POTATO_GITHUB_ABOUT="$about" python3 scripts/validate.py --only skill-counts
```

[发布工作流](.github/workflows/release.yml) 会检查标签并在缺少 Release 时生成发布说明。技能包需要单独上传。用已发布的标签打包，核对目录里包含技能正文、指南和脚本。下面的示例只生成本地文件。

```bash
tag=$(git describe --tags --exact-match HEAD) &&
  git archive --format=zip --output="potato-skills-only-${tag#v}.zip" "$tag:skills"
```

补齐中文发布说明、上传对应版本的新附件后，从 README 下载链接检查文件名和解压目录。保留旧版本的附件与评测记录。

## 改技能内容

改技能前，先用 `python3 bench/run.py bench --mode full` 记录基线。根据评测结果修改，改后重跑同一组题。逐题核对，检查项通过数不能倒退。需要回滚时用 `git revert`，不要硬重置。

只改 Router 时，可在修改前后用 `python3 bench/run.py bench --mode full --skills potato-router` 跑同一组题。改题后先用旧技能重建基线，逐题核对回答与判分理由。详见[评测说明](bench/README.md)。

## 提交

- 一个提交只做一件事，message 用中文写清改了什么、为什么。
- 不要提交 `bench/runs/` 下的原始产出。
