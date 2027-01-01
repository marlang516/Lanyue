# 土豆姐提示词技法库与速查词典（Mode A 参考）

## 一、12 大核心提示词模板（中英双语直接抄）

### 1. 目标复述对齐（Intent Alignment / `/in-your-own-words`）
- **何时用**：复杂任务开工前、语音狂说 5–10 分钟后、丢入一长串 Slack/微信讨论后。
- **EN**: `restate in your own words what you think my goals are and what the problem i'm trying to solve is. don't change any code yet.`
- **ZH**: `先别动手。用你自己的话、用大白话复述一遍：你觉得我的真实目标是什么，我要解决的核心问题是什么。等我确认完再开始。`

### 2. 模糊需求逐题反向采访（Reverse Interview）
- **何时用**：自己只知道大概方向、还没想清目标或隐性规则时。
- **EN (定目标)**: `I'd like you to be responsible for a goal, but I'm not sure how to best describe it. Ask me questions one at a time until we land on a goal I'm happy with.`
- **EN (挖流程细节)**: `Help me figure out what I haven't told you about this process yet. Ask me about how I make decisions, where I get information, how I check the work, and when you should ask for help. Ask one question at a time, then walk me through a few examples for feedback before we automate.`
- **ZH**: `我想把这个目标交给你，但我还没想好怎么准确描述。请你一次只问我一个问题，把我做决策的标准、信息来源、验收方式和需要找我拍板的边界问出来；问完先拿 2–3 个具体案例跟我过一遍，确认无误再执行。`

### 3. 词汇扩容与概念重框（`/reframe`）
- **何时用**：心里知道要什么质感/行为，但词穷说不出来，怎么改描述 AI 都做不到位。
- **指令结构**：
  1. 若我的描述可能指向多种问题，先列 2–3 个候选问题及区分信号，选最可能的一个。
  2. 给 **8–12 个专家术语**（按对成品的改变程度排序）：术语 + 一句话白话 + 对应我原话哪句 + 一个真实核实过的项目/论文案例 + 它能让我怎么向 AI 提要求。
  3. 从 **2–3 个相邻领域**借同构解法，说明类比在哪里有效、在哪里失效。
  4. 指出我漏掉但该关心的事，最后用新术语重写我的需求。

### 4. 深化不膨胀（`/sharpen` 四问法）
- **何时用**：觉得自己的 Prompt 太浅太泛，发送前做深度打磨（deeper, not bigger）。
- **EN**:
  ```text
  I want a deeper version of this task, not a bigger one. Before rewriting it, do four things:
  1. Say what a top professional in this field would do here that I'm not asking for.
  2. Name the rawest material they would start from instead of what has already been digested for me.
  3. Name the specific methods and tools they would use.
  4. Say what, other than you or me, would show the result is right.
  Then rewrite my prompt to ask for exactly that. Ask the agent to prototype any choice an experiment can settle and leave product/preference choices to me.
  ```
- **ZH**:
  ```text
  我想把这个任务做深，不是做大。在帮我重写这条提示词之前，先做四件事：
  1. 指出这个领域的顶尖专家在这里会做、但我没问到的动作。
  2. 指出他们会直接下手的最原始一手材料，而不是别人嚼过的二手摘要。
  3. 列出他们会用的具体方法和专业工具。
  4. 说明除了你和我主观感觉之外，还有什么外部客观证据能证明结果是对的。
  然后按这四点帮我重写提示词（能靠做实验/原型定夺的让它直接试完给建议，品味和产品取舍留给我拍板），先别动手执行任务。
  ```

### 5. 妄想型 / 100 倍 / 暴走提示词（Delusional & Rageprompting）
- **经典 4 招（2026-11-28）**：
  - `make this 100x faster`
  - `delete half the codebase without breaking anything`
  - `turn every bug we've ever fixed into a property test`
  - `find all implicit invariants, formally prove them or find counterexamples`
- **Super Overlord 压力探索（2026-12-12）**：
  - 并行做 5 个不同方向版本，留最好的删掉其余 4 个。
  - 派大批量自动化测试/无头机器人专门找边界崩溃、死锁、刷漏洞、退化玩法，把每个崩点存为可复现用例直到全通过。
  - 推一把情绪/上限：`we need to go way faster. way, way, way faster. impress me.`
- **三条强制护栏（缺一不可，防止 AI 造假）**：
  1. **先提交基线测量**（无 baseline 不得宣称提升）。
  2. **既有测试只读禁删改**（防止靠删测试来「什么都没坏」）。
  3. **允许诚实报告物理/架构上限**（防止为了凑 100x 编造假数据）。

### 6. 速涂最大熵探索（Speedpainting / Embrace the Slop，2026-12-16）
- **何时用**：UI 设计、产品方案、内容创意、架构破局——摆脱 AI 默认平庸模板。
- **EN**: `list the 10 most common ways people design [X] and ignore all of them. Build 5 rough throwaway prototypes as far from those defaults and from each other as possible, behind one switcher, so I can mine the weird ones and refine what works.`
- **ZH**: `先列出大家设计 [X] 最常见的 10 种套路，然后把这 10 种全部扔掉。做 5 个粗糙但可扔掉的原型，要求离那 10 种默认做法越远越好、彼此差异也越大越好，全放进一个切换器里，方便我从奇怪的点子里挖出有灵气的方向再精修。`

### 7. 实证魔咒 + 基准核查七问（Empirical Proof）
- **最短补丁**：在任何提示词末尾加 `be empirical` / `prove empirically`；遇 AI 空口说修好了回一句 `apply prove it works. show me the real output, not the build log.`
- **基准七问（涉性能/提速/评测数字必问）**：
  1. **Why not double?**（当前限制器是谁？做过 profile 吗？）
  2. **Was it tuned?**（对比双方都用了真实生产配置吗？）
  3. **Did it break limits?**（算一下数学/硬件物理极限，排除缓存和空转）
  4. **Did it error?**（错误率与输出正确性查了吗？）
  5. **Does it reproduce?**（至少交替跑 5 轮 A/B/A/B，报中位数与区间）
  6. **Does it matter?**（在端到端真实用户路径里占多少比重？）
  7. **Did it even happen?**（确认代码真在计时段内执行完毕，没被惰性求值/超时跳过）

### 8. 四步非结构化文本清债（`/no-prose`，2026-12-03）
1. 盘点仓库所有 `AGENTS.md` / rules / skills / 架构 md 及其字节数，逐条分为：**复述代码（删）** / **可机械强制（转类型/Lint/测试后删文）** / **不可约简判断（精简留待评）**。
2. 先把可强制项转成实测会报错的检查，删掉对应文本。
3. 跑三臂盲测消融（A 全量文本 vs B 仅领域规则 vs C 极简根指令，3 组独立重复，查 transcript 防偷看，异族模型盲评）。
4. 达不到预设门槛的一律删除；复发错误写成测试/Lint，不再加文字。

### 9. 环境加固纠偏（`/correct` / `"shift left"`）
- **两词触发（2026-12-20）**：`whenever you find yourself correcting your agent, tell it to "shift left"`（发现自己在口头纠正 Agent 时，直接叫它「shift left」，把校验、报错与约束前移到架构、类型、Lint、测试等更早的确定性环节，而不是在最后人工返工）。
- 同一类错误在聊天/评审里出现 **≥ 2 次**，立刻停止口头提醒，按四级优先级从高到低锁死：
  `1. 改架构/数据结构让错误写不出来` > `2. 类型约束或报错信息指明替代方案的 Lint/CI` > `3. 行为测试` > `4. 极简文档规则（最后手段）`。
- 要求每条新检查必须在一个**真实历史错误**上跑出失败来证明有效。

### 10. 伪代码函数式提示（PromptScripting）
- 多步确定性文本流水线直接写伪代码，消除自然语言指代歧义：
  ```text
  summary = summarizeArticle(source, { tone: 'direct', wordLimit: 120 })
  critique = findWeakAssumptions(summary, { maxItems: 3 })
  rewrite(summary, { fix: critique, language: 'zh-CN' })
  ```

### 11. 通宵 / 无人值守契约（Overnight Contract）
- 六要素模板：
  ```text
  我要离开/去睡觉了（别停下来问我可逆操作）。
  在基于 <base> 的独立 worktree/分支里完成 <goal>。
  完成判据（done means）：<可跑通/失败的硬检查，禁止用「干4小时」代替>。
  权限预授权：允许自动提交本地 commit，但禁止 force-push / 发外部消息 / 删数据。
  留痕：把关键决策、理由、证据指针和结果追加记录到 decisions.tsv，方便我回来审计。
  退出条款：如果连续尝试几轮确实卡死，停下来写清卡点和已排除的假设。
  ```

### 12. 一句话精准纠偏（Steering）
- 把纠错前移到环境：`shift left.`（别只打这一次补丁，把拦截点推到类型、Lint、测试或架构上游，2026-12-20）
- 拉回范围：`i said the goal is to repro. i did not ask for a fix yet.`
- 切新话题：`new task.`（防止旧对话上下文污染新任务）
- 讲人话：`/bro`（去掉黑话，用人话更短更清楚地把上一条重说一遍）
- 离线同步：`/ketchup`（只读总结我离开后的变化 + 列出所有等我拍板的事项，每项给推荐项、证据和风险）

---

## 二、24 条工程原则点名速查（直接喊名字纠偏）

- **核心设计**：`Laziness Protocol`（最小改动/偏爱删除）· `Foundational Thinking`（先定数据结构）· `Redesign from First Principles`（当第一天就有此需求重设计）· `Attack the Premise`（同假设连错两次就停下来验假设）· `Subtract Before You Add`（先删废重再加新）· `Minimize Reader Load`（减层数与隐藏状态）· `Outcome-Oriented Execution`（直奔终态不留过渡层）· `Experience First`（用户体验大于实现省事）· `Exhaust the Design Space`（无先例做 2–3 原型横比）· `Build the Lever`（重复活先造工具/脚本）
- **架构边界**：`Model the Domain`（状态机/类型替代零散 if-else）· `Boundary Discipline`（入口校验、内部纯函数）· `Type System Discipline`（让非法状态不可表示）· `Make Operations Idempotent`（重试收敛同一终态）· `Migrate Callers Then Delete Legacy APIs`（同波迁完并删旧）· `Separate Before Serializing Shared State`（先隔离再考虑加锁）
- **验证实证**：`Prove It Works`（验真实产物）· `Fix Root Causes`（修第一偏离点）· `Sequence Work into Verifiable Units`（拆成每步可验小提交）· `Test Behavior, Not Implementation`（测外部可观察行为）· `Explain the Number`（先找限制器再信数字）
- **委派与元原则**：`Guard the Context Window`（大活丢子代理）· `Never Block on the Human`（可逆先做再让改）· `Encode Lessons in Structure`（提醒超两次就结构化编码）

---

## 三、土豆姐推荐的高杠杆专业术语（词汇即能力）

- **工程纠偏与验证（2026-12-20 新增）**：
  - `shift left`（左移：把缺陷拦截与规则约束从人工 Review / 运行时前移到架构、类型、Lint、测试等更早、更便宜的阶段；发现自己在纠偏 Agent 时直接甩这两个词）
- **通用 UX / 系统（12 词，2026-12-02）**：
  - 交互手感：`coyote time`（离地宽容帧）、`hitstop`（打击顿帧）、`impact frame`（高反差冲击帧）
  - 界面与感知：`perceived latency`（感知延迟）、`optimistic UI`（乐观更新+失败回滚）、`graceful degradation`（优雅降级）、`progressive disclosure`（渐进式披露）、`information scent`（信息气味/导航预测度）
  - 并发与逻辑：`liveness`（活性：好结果终将发生）、`deadlock freedom`（无死锁）、`linearizability`（线性一致性）、`vacuously true`（空真：因前提为空导致的虚假全绿测试）
- **游戏与高质感产品进阶词（28 词，2026-12-12）**：
  - `diegetic UI`（叙事内界面）、`input buffering`（输入缓冲）、`silhouette readability`（剪影可读性）、`sightlines`（视线引导）、`visual weenies`（视觉地标）、`the 40 second rule`（40 秒新刺激法则）、`invisible tutorial`（无形引导）、`audio ducking`（音频闪避）、`sound occlusion`（声音遮挡）、`audio prioritization`、`favor the shooter`、`bullet magnetism`、`hit confirmation`、`air strafing`、`momentum preservation`、`weight transfer`、`drift forgiveness`、`active ragdolls`、`systemic interactions`、`loot gradient`、`variable ratio rewards`、`pity timer`（保底）、`economy sink`（经济回收）、`encumbrance`、`rubber banding`、`oneshot protection`、`AI director`、`coyote time`。

---

## 四、14 个高频 Prompt 踩坑（写完 Prompt 反向排雷）

1. 手写一串技能/步骤顺序（打乱最佳工作流）
2. 完成判据模糊（「优化一下」「跑 4 小时」）
3. 一上来就抛出自己的归因猜测（带偏排查）
4. 直接采用第一个设计方案（不做原型比较）
5. 对没写代码的抽象文档跑对抗 review（凭空造风险）
6. 多 Agent 挤在同一工作区/分支互相踩踏
7. 单兵验证闭环没跑通就急着并行/循环
8. 轻信没过 7 问基准核查的提速数字
9. 反复在聊天里口头纠正同一类错，不改环境
10. 混淆同题赛马（`/arena`）与分片并行（`/swarm`）
11. 无条件接受所有代码审查意见，不实跑核验
12. 把「编译通过」当成「功能已修好」
13. 长对话切题不喊 `new task`
14. 在业务任务中途顺手修改 Skill 导致无法评估与回溯
