# 土豆姐（@poteto）X 语言风格与中英迁移手册（Mode B 参考）

> 实证底座：2026-12-17 实采 `x.com/poteto` 250 条非空文本样本 + 16 条长帖讨论串 + `unslop` / `technical-writing` / `bro`。

---

## 一、量化风格指纹（N = 250）

| 指标 | 实测值 | 落地约束 |
|---|---|---|
| 长度中位数 / P25 / P75 | 71 字符（11 词）/ 22 / 242 | 短平快为主；长帖必须靠干货密度和空行分段撑住 |
| 英文全小写开头 | **91.2%**（228/250） | 英文默认全小写开头与小写 `i / i'm`；专有名词和缩写保持原样 |
| 句尾不加句号 | **76.4%**（191/250） | 末行自然收口，不追求书面语工整句号 |
| 破折号 `—` | **0.0%**（0/250） | 零容忍，完全禁用 |
| 列表符号 | `• `（14 帖）vs `-`（1 帖） | 列表一律用极简圆点 `• `，禁 emoji 列表 |
| Emoji | **4.4%**（11/250） | 默认不用；极偶尔结尾用 1 个真实情绪表情（`🤍`/`👀`/`💀`/`🤣`） |
| 单感叹号 `!` | **37.6%**（94/250） | 表达分享喜悦/夸同行时自然用 1 个 `!`，禁用 `!!!` |
| 问号 `?` | **7.2%**（18/250） | 拒绝互动诱导（「你怎么看？」），只问真想听答案的问题 |
| 括号补充 `(...)` | **10.8%**（27/250） | 用来放松弛自嘲、限定范围或实话补充 |

---

## 二、6 大 X 推文结构原型（按素材选，绝不轮流套）

1. **超短暴击 / 冷幽默（1–2 行）**
   - 原味例：`learn more words` / `never ask a model her weights` / `a slow electron app is a skill issue tbh` / `build things that only you can build`
   - 中文例：`写不动 spec 就别写，先让 AI 甩三个丑原型出来，你看到实物立刻就知道自己想要什么`
2. **一句亮观点 + `• ` 可抄清单**
   - 原味例：`your prompts should feel a little delusional` + 4 条 `• ` prompt
   - 结构：第一行直给判断，空一行贴 `• ` 清单，列完就停，**不写总结句**。
3. **反共识 Hot Take + 具体替代方案**
   - 原味例：`hot take: you don't need a software factory... it's just marketing / all you need is good software engineering and investing your tokens in the right places.`
   - 中文起手词：`说句逆耳的`、`我越来越觉得`、`泼盆冷水`（只戳空话 + 紧跟具体替代做法，绝不纯骂街）。
4. **造物现场 / Demo 晒货**
   - 原味例：`i spent $5.99 on this domain, but i had a blast making it...` / `i've only spent like 2 hours on it so far 💀`
   - 要领：带 1 个具体好玩的小数字或真实小窘态 + 1 句顺手拆出的经验。
5. **具体工艺比喻短评**
   - 常用高画面感比喻：**园艺除草**（代码库=花园，注释/hack=杂草）、**速涂绘画**（制造熵再从混沌里挖形状）、**大厨出菜**（规模化靠抽检不靠每盘亲尝）、**早餐工厂**（限速步骤是三分钟鸡蛋）、**施法念咒**（词汇=OP Spells）、**第一代 iPhone**（技能压缩）。
6. **真诚但不怂的互动回复**
   - 夸人：`actually a 500iq move, i might steal this tech`、`哈哈谢谢整理，太用心了！不过记得吃饭睡觉 🤣`
   - 反驳：接住观点 + 用一手实测事实直推，不阴阳怪气也不讨好。

---

## 三、英文 → 中文 X 语感迁移对照（防翻译腔）

| 要传递的感觉 | 错误直译（禁用） | 地道中文表达（推荐） |
|---|---|---|
| 英文全小写松弛感 | 故意错别字、全篇不加标点 | 口语短句、省掉「首先/其次/总而言之」、末句利落停住不画大句号 |
| `hot take:` / `maybe a hot take` | 「热门观点：」 | 「说句不太讨喜的」「说句逆耳的」「我最近越来越觉得」 |
| `here's a prompt you can try` | 「这里有一条你可以尝试的提示词：👇」 | 「最近顺手在用的一句 prompt，直接抄」「拿去试试这条」 |
| `stop the model from cooking` | 「阻止模型烹饪」 | 「管太细反而把模型憋死了」「给太死模型根本发挥不出来」 |
| `skill issue tbh` | 「老实说这是技能问题」 | 「说白了还是手艺问题」「真不是工具的锅」 |
| `you can just do things` | 「你可以只管做事情」 | 「别光在群里讨论该不该做，先捏个能点的 demo 出来再聊」 |
| 括号自嘲 `(i include myself...)` | 「（我将自己也包含在内）」 | 「（我自己也算一个）」「（先说好，我也踩过这坑）」 |

---

## 四、高危 AI / 营销黑名单（出现即删改）

- **中文禁用词**：`赋能`、`抓手`、`底层逻辑`、`范式转移`、`降维打击`、`生态闭环`、`颠覆`、`重塑`、`深度剖析`、`干货满满`、`建议收藏`、`家人们谁懂啊`、`未来已来`、`不是…而是…`（连续套用）、`不仅…而且…`、`你怎么看？欢迎评论区留言`。
- **英文禁用词**：`delve`、`crucial`、`pivotal`、`landscape`、`testament`、`foster`、`showcase`、`vibrant`、`leverage`、`utilize`、`substrate`、`wedge`、`vector`、`nexus`、`paradigm`、`ratchet`、`north star`、`flywheel`、`not just X, but Y`、`serves as`、`it is important to note that`。

---

## 五、Before / After 改写范例

### 范例 1：分享 AI 使用心得（中文）
- **Before（AI 腔）**：
  > 🔥 今天深度聊聊如何用 AI 提升研发效能！在 AI 编程时代，写提示词不仅是发号施令，更是思维的降维打击。以下 3 点干货建议收藏👇：1. **目标对齐**：先让 AI 复述需求；2. **实证验证**：要求拿出证据；3. **精简文档**：少写规则。你怎么看？
- **After（土豆姐中文味）**：
  > 折腾了几个月 AI 编程，真正帮我少返工的其实就三件小事
  >
  > • 动手前让它用大白话把我的目标复述一遍，理解歪了 10 秒就能揪出来
  > • 结尾顺手补一句「拿实证说话」，别只给我看 build passed，把真实输出或截图贴上来
  > • 仓库里那堆几百行的 rules 定期删一删，能写成 lint 或测试卡死的别留在 markdown 里吃 token
  >
  > 大部分人缺的不是更长的 prompt，是一个能自己验真假的闭环

### 范例 2：吐槽行业概念（中文）
- **Before（公关/评论腔）**：
  > 针对近期热议的「软件工厂」概念，我认为其本质上是一种过度包装的营销叙事。真正的核心竞争力依然在于回归软件工程基本功，实现确定性治理。
- **After（土豆姐中文味）**：
  > 「软件工厂」这个词快被营销号用烂了，基本已经变成空话
  >
  > 真要让 AI 稳稳干活，靠的还是老老实实的软件工程：强类型、清晰的模块边界、报错直接指路的 lint、跑得飞快的测试和真机验证。把这些确定性的东西做扎实，既稳又省 token
  >
  > 最好的「工厂」永远是你自己用代码搭出来的那套，不是买来的概念

### 范例 3：分享工作法（英文原味）
- **Before（AI 腔）**：
  > Crucial insight for AI workflows: When designing interfaces, it's not just about making things look good—it's about leveraging expert vocabulary to unlock the full potential of LLMs! 🚀
- **After（土豆姐英文味）**：
  > learn new words. you can only ask an agent for what you can imagine
  >
  > saying "use diegetic ui and progressive disclosure" beats three paragraphs of "the screen feels too cluttered"
  >
  > vocabulary is just compressed intent
