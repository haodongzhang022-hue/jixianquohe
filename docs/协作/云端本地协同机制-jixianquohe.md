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

## 5. 权限模型与令牌定位（总师方案 v1 · 2026-09-01）

> CNB Git 认证：用户名**固定为 cnb**，密码 = 访问令牌。
> **令牌值一律不入 git**：只存本机环境变量 / CNB 密钥仓库，文档仅记令牌名与定位。

| 令牌（名） | 定位 | 用途 | 值存放 |
|---|---|---|---|
| cnbcooldong（环境变量） | 仓库处理员/管理员 | 仅交付合并、仓库管理（权限收窄，不开放日常写面） | 环境变量 cnbcooldong |
| jixianquohe2 | 开发 PR 级 | 推功能分支 + 发 PR（禁直推 main、禁合并） | 环境变量 jqk_rw_jixianquohe2 |
| ~~jiechuouhecangku~~ | ~~只读协作~~ | ~~已弃用（agent 无只读专用角色，全员职责内可写）~~ | — |

**日常推送（开发角色）**：推功能分支走 PR，禁直推 main：
```bash
git checkout -b feature/xxx
git push "https://cnb:<开发令牌>@cnb.cool/dongdongxiaozu/jixianquohe" HEAD:feature/xxx
# 云端发 PR → 测试门禁+评审 → 人类云端确认 → 交付合并
```

## 5a. 三级令牌最小权限矩阵（总师方案 v3）

> 原则：**不用最大权限**——平台权限=粗壳，白名单规则=工作流细控（见 docs/权限/）。

| 层级 | 令牌 | 平台范围 | 用途（最小权限） | 值存放 |
|---|---|---|---|---|
| 用户级 | cnbcooldong | 用户全部资源(Owner) | 最高保管：交付合并 + 权限管理基座；不注入普通角色 | 环境变量 |
| 组织级 | cnbzuzhilingpai | 组织仓库/成员管理 | 权限管理 agent 审计/巡查专用，不入业务流水线 | 环境变量 cnbzuzhilingpai（已检出 2026-09-01） |
| 仓库级 | jixianquohe2 | jixianquohe 仓库 PR 级写 | 开发 agent：推分支+发 PR（禁直推 main/禁合并） | 环境变量 |

> 白名单规则：每个角色可读写自己职责内协作文档（留痕）；白名单外自动只读；越界由权限管理 agent 拦截（策略见 docs/权限/policy.json）。

### 实测验证（2026-09-03，API + git 双层）
| 令牌 | git 读取 | 仓库 access 字段 | API 验证 | 结论 |
|---|---|---|---|---|
| cnbcooldong（用户级） | 全组织仓 | Owner（张浩东） | /user/groups=Owner | 最高权限，仅交付/人类 |
| cnbzuzhilingpai（组织级） | 全组织仓 ✅（jixianquohe 2 refs / fenbushijiaohu 73 refs） | **DeployKey**（部署令牌只读） | /{group}/-/members ✅ /{group}/{repo} ✅ | 组织级部署/审计视野：跨仓只读巡检、CI 拉取——**权限管理 agent 专用，不进入业务写面** |
| jixianquohe2（仓库级） | 本仓 ✅ | PR 级写（设计） | — | 开发 agent：推分支+发 PR |

> 平台五角色对照（docs.cnb.cool 角色权限）：负责人=全权(删除/转让)；管理员=管理设置/成员；开发者=推送/合并；助手/访客=只读。组织令牌定位=**部署令牌(DeployKey)形态**，天然只读——与「不高权限放开」原则一致。

## 5b. 权限与 NPC（借鉴 CNB 委托代理模型）
- 访问令牌：在 cnb.cool 仓库页"创建访问令牌"，CNB_TOKEN 三重约束（限时/限地/限权）
- NPC：issue.comment@npc / pull_request.comment@npc 触发各岗位角色；「替我上班」工作模式 = 写码+推分支+发 PR+按评审修改（需 Developer 权限）
- 权限不足：在对应 Issue/PR 评论显式 @CodeBuddy 触发升级，不得卡死（见 .cnb.yml 注释）

## 6. 首推 checklist（待用户建令牌后执行）
- [ ] cnb.cool 页面创建访问令牌（或已有令牌写入 credential.helper store）
- [x] 本地测试全绿确认（main 已推送，云端 refs 核验一致）
- [x] git push 已完成：云端 main = 12187df（2026-09-01）
- [ ] 云端流水线自检（Issue 拆解/信号灯/评审闭环）跑通
- [ ] 本 Issue 验收标准勾满，comment 留痕

## 7. 团队规模分级（任务大小→团队形态，总师增强 v2）

| 规模 | 判定 | 团队形态 | 流程 |
|---|---|---|---|
| S1 微任务 | 单文件小改/≤0.5h | 单人直接做 | 改+留痕，不走卡 |
| S2 小任务 | 单模块功能点/小bug，0.5h~半天 | **三人循环：开发+评审+leader** | 开发→评审→leader裁决；一条接力卡 |
| S3 中任务 | 跨2-3模块/小版本/接口调整，1~3天 | 经理编排+开发+评审+测试 | 四层分发L2→L3→L4，架构师不介入 |
| S4 大任务 | 新架构/跨系统/高风险/需求模糊，>3天 | **完整团队：架构师八步→经理分发→全线** | 人类CP确认 |

- **升档**：S2 模糊问 leader；涉及架构/接口契约变更自动升 S4
- **架构师红线**：S1/S2 不走架构师（重型全局 agent，避免"只想没操作"）；架构师=八步+经理分发才算真正操作，不直接写业务代码
## 8. 协作显性化规范（0831 团队模式 · 本仓库强制）
1. 任何协同动作先落接力卡（relay.write），卡上写明：任务书/输入上下文/当前进度/下一步/接手角色/输出契约
2. 回复/汇报必须呈现**角色调用链**：秘书→总师→经理→开发→评审→测试→交付（谁接手、卡号、产出），禁止单角色直出
3. 写面（push/merge）与读面（评审/监控/秘书）分离：写面仅 开发(PR) + 交付(合并) 两个出口
4. 人类 = 云端人工确认点（CP3），合并前必经
5. 密钥/令牌绝不入 git：值存环境变量或 CNB 密钥仓库，文档只留名字与定位
6. 规模分级触发：S1/S2 三人循环（开发+评审+leader）；S3 经理编排；S4 架构师八步+经理分发（见 §7）

## 9. 参考
- 既有协同经验：exp/cloud-local-hybrid-20260830（CRLF/cost 防御/CloudBatch 批量打包/秘钥认证全通）
- CNB 能力速查：cnbzengqiang skill（docs/cnb/CNB借鉴对照建议.md）
- 调度规范：docs/协作/跨仓库架构师调度规则.md