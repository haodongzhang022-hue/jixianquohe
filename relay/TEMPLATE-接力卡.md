# 接力卡 · <gid> · <仓库名> · <任务简述>

## 五要素
- **task_brief**：一句话任务目标
- **input_context**：{ 仓库: <name>, 本地路径: E:/CNBcool/mirror/<name>, 云端: https://cnb.cool/dongdongxiaozu/<name>, 前置卡: <gid 或空>, 约束: <...> }
- **current_progress**：<当前进度>
- **next_step**：<下一步动作>
- **assignee_role**：<角色，如 架构·开发 / 游戏·开发 / 混合·X>
- **output_contract**：{ 产物路径: <...>, 验收: <...>, 评审人: <...> }

## 0903 增字段
- **industry**：<generic|finance|game|video|novel|software>
- **architect_type**：<generic 或其他>
- **capabilities_required**：[<混合任务才填>]

## 状态
status: open | in_progress | done
优先级: P0/P1/P2/P3

## 审计
- <ts> 秘书立项：拆块 <N> 个 → todos […]
- <ts> <角色> 接手：relay_read 已读
- <ts> <角色> 完成：产物 <路径>、测试 <N> 绿、卡置 done
- <ts> 进度回灌：cnb-sync fetch/issue 已更新 registry
