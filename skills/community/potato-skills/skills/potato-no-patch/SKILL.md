---
name: potato-no-patch
description: /potato-no-patch 反复加例外、临时绕过导致规则冲突时定位根因。普通单点修复或单纯精简需求不触发。
---

# /potato-no-patch 拒绝创可贴修补

小改能消除根因就停。

## 做法

1. 还原一条失败路径，列出输入、实际结果、应有结果和相关分支。追到第一次错误决策，用代码、日志或案例支持根因。逐一检查其他入口有无同类错误。材料不足时标明假设，给出最小复现办法，先不改结构。
2. 分清临时绕过和必须保留的兼容行为。业务规则冲突时列决策表，把无法从证据决定的优先级交给用户。
3. 先问如果从第一天就知道这项约束，整体设计会是什么样。再比较最小根因修复、局部调整和整体重构的范围、维护代价与风险。优先选能消除根因且影响最小的一项，说明保留、合并和删除的内容。无需凑减半指标。
4. 给出原失败样例、兼容性回归、改善指标与回滚办法。仅请求方案时到此为止，等认可再改。已明确授权实施时先复现再修复，验证未通过就保留可回滚状态并报告差异。
5. 涉及迁移时检查所有引用、类型、文档和示例，按可验证的小步交付。若目标是减半，先给出冗余的计数口径。

## 可复制提示词

> 先复现并追到第一次错误决策，检查其他路径有没有同样的问题。想清整体设计后，给我能消除根因的最小改动、回归方法和回滚方案。

## 来源

**方法提炼** · 综合 [principle-fix-root-causes](https://github.com/cursor/plugins/blob/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack/skills/principle-fix-root-causes/SKILL.md)、[principle-redesign-from-first-principles](https://github.com/cursor/plugins/blob/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack/skills/principle-redesign-from-first-principles/SKILL.md) 与 [principle-laziness-protocol](https://github.com/cursor/plugins/blob/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack/skills/principle-laziness-protocol/SKILL.md)。
