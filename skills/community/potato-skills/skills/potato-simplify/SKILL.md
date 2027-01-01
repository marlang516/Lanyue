---
name: potato-simplify
description: /potato-simplify 用户要主动缩小范围、删除不必要的复杂度或做最小版本时使用。反复发生的根因问题、规则文档审计和单次试跑跳过。
---

# /potato-simplify 给方案做减法

## 做法

1. 明确必需结果、用户、约束和已有承诺。先保留数据完整性、可访问性、安全和兼容要求。
2. 按实际使用和依赖区分必留、可删、可推迟。逐项说明收益、损失和恢复方法。证据不足的依赖先保留。
3. 给出能满足原目标的最小版本、前后差异和一条能证明核心行为仍成立的验收方法。若用户想做预算练习，可假设只剩 20% 预算，说明下限。该假设不作为验收条件。
4. 仅请求方案时不删除文件或功能。已授权实施时小步修改并回归，发现核心能力损失就停止并报告。

## 可复制提示词

> 按实际使用情况区分必须保留、可删和可推迟的功能，说明代价、恢复方案和如何验证核心行为。

## 来源

**方法提炼** · 依据 [principle-subtract-before-you-add](https://github.com/cursor/plugins/blob/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack/skills/principle-subtract-before-you-add/SKILL.md)。独立命令和预算练习由本项目设计。
