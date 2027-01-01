执行「土豆姐 Skill 每日增量进化」巡检，严格遵守 `skills/poteto-distilled/references/evolution-protocol.md`：

1. **读取游标**：读取本 Bot 目录下的 `memory/poteto-evolution-state.json`（若不存在则按协议初始化，记录今天日期和当前已知游标）。
2. **多渠道非 X 增量采集（严禁直接请求或抓取 `x.com` / `twitter.com`，不重爬历史）**：
   - **上游 GitHub 仓库**：用 `gh api` 或 HTTP 检查 `cursor/plugins` 下 `pstack/plugin.json` 与 `pstack/` 最新提交，以及 `poteto/brainmaxxing`、`poteto/how`、`poteto/noodle`、`poteto/verification-skill-example` 是否有新提交。
   - **社区精选索引站**：检查 `https://poteto.fyi/llms.txt` 是否有新增的访谈、演讲、长文或提示词条目。
   - **社区合集与其他公开非 X 渠道**：检查 `songth1ef/awesome-100x-prompts` 新提交，按需核验公开博客/播客/演讲纪要等非 X 来源。
3. **高信号过滤**：只保留真正改变提示词写法、X 表达风格、Skill 设计或 AI 工程决策的内容（新 Prompt 模板、新专业词汇、新技能/原则、重要观点更新）；丢弃日常寒暄、纯转发和重复观点。
4. **防膨胀更新 Skill**：
   - 将入选增量归档到 `memory/poteto-evolution-log.md`（按日期分组，附原帖 URL）。
   - 按归属精准合并或覆盖更新 `skills/poteto-distilled/references/*.md`（立场变化时原地替换旧条款，不盲目堆砌）。
   - 保持 `skills/poteto-distilled/SKILL.md` 在 160 行以内，仅在出现全新一级触发场景时修改。
   - 更新 `skills/poteto-distilled/CHANGELOG.md`（若有改动）与 `memory/poteto-evolution-state.json` 游标。
5. **结构自检与简报**：检查 YAML frontmatter、所有引用路径与 `unslop` 红线（无破折号 `—`、无 AI 装腔词）。若今日有实质进化，用简明中文汇报「新增信源 → 入选条目 → 修改了哪些文件与关键变化（附原帖链接）」；若无高信号更新，直接一句话汇报「今日巡检无高信号新增，游标已更新，Skill 保持精简」。
