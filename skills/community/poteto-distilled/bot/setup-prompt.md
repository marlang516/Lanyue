# 一键复制安装 Skill + 创建自进化土豆姐 Orca Bot 提示词

将下面整段提示词直接复制发给你的 Orca Bot / AI Agent：

```text
请帮我安装开源技能 poteto-distilled，并专门为我创建一个会自动进化的「土豆姐（poteto）」Orca Bot。按下面步骤执行并逐项验证：

1. 安装技能：从 https://github.com/DeaglePC/poteto-distilled 拉取 skills/poteto-distilled/（含 SKILL.md 和全部 references/*.md），安装到我当前 Agent 的个人技能目录（以及新建 poteto Bot 的 skills/poteto-distilled/ 目录）。
2. 下载头像：从 `https://github.com/poteto.png` 下载一份高清本地图片保存为 `poteto-avatar.png`，并把路径告诉我（禁止直接请求 X；如果 Orca 需要我在界面上点一下上传头像，请直接把本地图片路径给我）。
3. 创建土豆姐 Orca Bot：
   - 若环境是 Orca，请调用 `orca bot create --offer --name 'poteto' --purpose '土豆姐（@poteto）方法论分身：帮我写高杠杆提示词、按土豆姐真实 X 语感写中英文文案去 AI 味，并每日增量抓取最新动态自动进化 Skill。'`（并参考仓库里的 bot/SOUL.md 补全职责边界）。
   - 等我点击 Create bot 确认后，把仓库里的 bot/SOUL.md 写入该 Bot，并将 poteto-distilled 技能装配到该 Bot 的 skills/ 目录。
4. 开启每日增量进化定时任务：
   - 先运行 `orca automations trigger-options --bot poteto`，再创建一条每天早上 09:00（本地时间）运行的定时任务：`orca automations create --bot poteto --name '土豆姐 Skill 每日增量进化' --trigger '0 9 * * *' --runs-in new`，提示词直接使用仓库里的 bot/daily-evolution-prompt.md。
   - 初始化 `memory/poteto-evolution-state.json` 游标，确保以后只抓增量、严格按 evolution-protocol.md 防膨胀更新，不把 SKILL.md 越写越肿。
5. 验证交付：回报技能安装路径、头像文件路径、Bot 状态、定时任务 ID，并帮我用 poteto-distilled 试跑一个小例子确认生效。
```
