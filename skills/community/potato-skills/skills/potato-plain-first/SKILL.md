---
name: potato-plain-first
description: /potato-plain-first 用户明确想先用现有工具快速试通一次、避免上复杂流程时使用。普通明确任务直接处理。
---

# /potato-plain-first 别急着装插件，大白话跑通再说

先用最直接的步骤把眼前的任务完成，不要一开始就装插件、搭工具链或写自动化。

> 固化规则时，优先落成类型、lint、测试或 CI 检查，验证会红再删掉重复文字。

## 做法

1. 用现成工具完成最小可验证任务。需要新增依赖时先说明原因和可用替代方案。
2. 记录真实失败步骤和次数。当同一条指令需要第二次提醒或重复纠正时，优先用可执行检查承接。偶然报错不按次数机械固化，涉及数据丢失等严重后果时首次就加保护，超出授权的改动先征询。能自动检查的规则优先写成测试。
3. 返回实际结果并附一句可独立核对的预期，例如「按原始时间排序后，核对首尾两条记录」。无法执行时给出可运行步骤并标明未执行。无失败无需写空记录。深度模式补充复现命令、失败记录和预防措施。

## 可复制提示词

> 先用现成工具把任务做完，给我结果与复查办法。发现同一条要求需要再提醒时，优先用检查避免重犯。

## 来源

**方法提炼** · [作者文章](https://x.com/poteto/status/2123159537016533493)（[全文镜像](https://nitter.cf/poteto/article/2123159537016533493)）和 [principle-encode-lessons-in-structure](https://github.com/cursor/plugins/blob/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack/skills/principle-encode-lessons-in-structure/SKILL.md)。首次严重失误的保护措施为本地策略。
