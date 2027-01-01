# 每日增量抓取与 Skill 进化协议（Evolution Protocol）

本协议把 Lauren Tan 自己在 `brainmaxxing`（`/reflect` + `/meditate`）与 `pstack`（`/no-prose`）里的抗膨胀纪律，直接用于「持续增量进化 `poteto-distilled` 技能本身」。

---

## 一、增量状态账本（`evolution-state.json`）

每次运行必须先读取状态文件（默认位于知识库 `state/evolution-state.json` 或 Bot 目录 `memory/poteto-evolution-state.json`），记录游标防止重复抓取：

```json
{
  "last_run_at": "2026-12-17T11:25:00+08:00",
  "last_seen_x_id": "2133112995723292804",
  "last_seen_x_datetime": "2026-12-16T08:12:24.000Z",
  "last_seen_pstack_version": "0.15.51",
  "last_seen_pstack_sha": "",
  "last_seen_poteto_fyi_count": 57,
  "evolution_runs": 1,
  "seen_x_ids": []
}
```

---

## 二、每日非 X 渠道增量巡检（严禁直接请求 X，不重爬历史）

> 硬红线：禁止以任何方式直接请求、打开或抓取 `x.com` / `twitter.com`（包括浏览器自动化、curl 或第三方 X 接口）。所有增量内容一律通过以下非 X 公开渠道获取；历史 `seen_x_ids` 字段留在 `evolution-state.json` 供归档兼容，巡检时跳过。

1. **上游 GitHub 仓库增量**
   - 检查 `cursor/plugins` 的 `pstack/plugin.json` 版本号与 `pstack/` 最近提交；仅当版本号或 `sha` 变化时拉取新增/修改的技能与原则。
   - 顺手扫描 `poteto/brainmaxxing`、`poteto/how`、`poteto/noodle`、`poteto/verification-skill-example` 是否有新提交。
2. **社区精选索引站增量**
   - 检查 `https://poteto.fyi/llms.txt` 是否有新增的访谈/演讲纪要、长文或提示词条目（含社区二次归档的高信号内容）。
3. **社区提示词合集与其他公开非 X 渠道**
   - 检查 `songth1ef/awesome-100x-prompts` 等社区仓库的新提交。
   - 按需扫描公开技术博客、播客、YouTube 演讲纪要等非 X 公开出处，核实后再入库。

---

## 三、高信号入库门槛（拒绝垃圾堆积）

只有满足以下至少一条，才允许进入 Skill 进化流程：
- **新提示词技法 / 原文模板**：可直接复用的新 Prompt 结构或纠偏句式。
- **新专业词汇**：能显著提升需求表达精度的新术语（附白话释义与用法）。
- **新技能 / 新原则 / 观点反转**：例如 `pstack` 新增或废弃某个技能，或 Lauren 推翻了过去某条做法（如对对抗式 review 的反思）。
- **新语言风格实证**：出现显著的新推文原型、高频新比喻或表达习惯变化。

**直接丢弃**：日常寒暄、纯转发无评论、与已有条目语义重复的复述、无一手出处验证的第三方传言。

---

## 四、防膨胀进化动作（Merge / Supersede，不盲目 Append）

1. **先归档原始增量**：把当天抓到的高信号新条目追加进本地知识库增量日志（按日期分组，保留原帖 URL 与时间戳）。
2. **精准写入对应文件**：
   - 新提示词/术语/踩坑 → 更新 `references/prompt-patterns.md`
   - 新 X 风格特征/范例 → 更新 `references/x-voice-playbook.md`
   - 新写作/去味规则 → 更新 `references/unslop-and-writing-rules.md`
   - 新 `pstack` 技能/Harness/管理法 → 更新 `references/harness-and-management.md`
3. **覆盖而非堆积**：若 Lauren 改变了旧立场，**原地修订旧条款并标注日期**，不要把新旧两套矛盾规则并排留着。
4. **死守 `SKILL.md` 体积红线**：主文件 `SKILL.md` 严格控制在 **160 行以内**；除非出现全新一级触发场景或模式，否则不改 `SKILL.md`。
5. **记录变更日志**：每次真实改动 Skill 后，在 `CHANGELOG.md` 写 1–3 行日期摘要（含原帖链接）；并更新 `evolution-state.json` 游标。

---

## 五、进化后验证与汇报

- **结构自检**：确认 `SKILL.md` YAML frontmatter 合法、所有 `references/*.md` 路径存在、无新增 `unslop` 禁用词与破折号 `—`。
- **简明汇报**：
  - 若有实质进化：输出「今日新增信源数 → 入选高信号条数 → 修改了哪些文件与具体改动（附原帖链接）」。
  - 若无高信号增量：一句「今日巡检完成，无值得改动 Skill 的高信号新增，已更新游标」即可，绝不为了交差硬改文件。
