# 云端-本地协同使用机制 · jixianquohe（解除耦合为根基）

> 归属 Issue：issues/云端新仓-jixianquohe-登记与云端本地协同机制.md
> 建立：2026-09-01 · @架构·秘书
> 适用：本地工作区 E:\CNBcool（fenbushijiaohu）↔ 云仓 https://cnb.cool/dongdongxiaozu/jixianquohe

## 0. 一句话原则
> **以解除耦合为根基：上层调用结构（公开 API/契约）保持不变，底层实现解除耦合、独立演进；功能解耦后互不干扰、不乱。** 云端与本地只是同一契约的两个执行面，不是两个耦合体。

## 1. 角色分工
| 面 | 职责 | 载体 |
|---|---|---|
| 云端 jixianquohe | 集成中心 / 发布基线 / CI 流水线 / Issue-PR 协作 / NPC 自动执行 | cnb.cool 托管 + .cnb.yml 事件流水线 |
| 本地 E:\CNBcool | 开发实现 / 单测验证 / 解耦重构 / 批量 CPU 任务 | packages/* + bug-bench + cnb-sync 守护 |

## 2. 解耦不变量（每次改动必查）
- [ ] **调用结构不变**：packages/* 对外 API 签名与调用链路是契约，底层解耦不得改变它
- [ ] **独立可测**：每个功能包独立跑通测试（npm test / bug-bench），互不借用内部实现
- [ ] **无隐式全局态**：功能间不得通过隐式全局状态/时序耦合串联
- [ ] **事件驱动**：云端流水线仅事件触发（issue.open / PR / 评论 @NPC），静息零占用，禁止轮询常驻 agent
- [ ] **变更隔离**：一个功能的重构/发布不影响其他功能（信号灯只由本包测试裁决）

## 3. git 协约
- 远端：`origin` = 旧仓 fenbushijiaohu（保留）；`cnb` = 新仓 jixianquohe（新增）
  ```bash
  git remote add cnb https://cnb.cool/dongdongxiaozu/jixianquohe
  git remote -v
  ```
- 分支：main 主干 + feature/解耦模块 分支；PR 走评审门禁
- 推送前置：本地全量测试绿（packages 36 项 + bug-bench 22 断言）→ `git push -u cnb HEAD:main`
- 提交规范：commit 带模块标识（如 feat(compute): …），与 .cnb.yml 评审闭环对齐

## 4. 同步与门禁
- 云端 → 本地：scripts/cnb-sync.js 守护（轮询云端 Issue → .cloud-sync/inbox.md），消费后留痕
- 本地 → 云端：push 触发 .cnb.yml 流水线：拆解派单 → 测试信号灯 → 评审 → 带壳 bug 角色闭环修复（10 轮护栏）→ 可合并自动合并
- 门禁信号灯：任何 PR 必须通过 packages 核心测试 + bug-bench，否则红灯阻塞

## 5. 权限与 NPC（借鉴 CNB 委托代理模型）
- 访问令牌：在 cnb.cool 仓库页"创建访问令牌"，CNB_TOKEN 三重约束（限时/限地/限权）
- NPC：issue.comment@npc / pull_request.comment@npc 触发各岗位角色；「替我上班」工作模式 = 写码+推分支+发 PR+按评审修改（需 Developer 权限）
- 权限不足：在对应 Issue/PR 评论显式 @CodeBuddy 触发升级，不得卡死（见 .cnb.yml 注释）

## 6. 首推 checklist（待用户建令牌后执行）
- [ ] cnb.cool 页面创建访问令牌（或已有令牌写入 credential.helper store）
- [ ] 本地测试全绿确认
- [ ] git push -u cnb HEAD:main
- [ ] 云端流水线自检（Issue 拆解/信号灯/评审闭环）跑通
- [ ] 本 Issue 验收标准勾满，comment 留痕

## 7. 参考
- 既有协同经验：exp/cloud-local-hybrid-20260830（CRLF/cost 防御/CloudBatch 批量打包/秘钥认证全通）
- CNB 能力速查：cnbzengqiang skill（docs/cnb/CNB借鉴对照建议.md）
- 调度规范：docs/协作/跨仓库架构师调度规则.md
