# Issue: 云端新仓 jixianquohe 登记 + 云端-本地协同使用机制（解除耦合为根基）

## 模块声明
- module: cloud-repo-registry
- module_version: 1.0.0
- type: registry + doc
- target: https://cnb.cool/dongdongxiaozu/jixianquohe （腾讯云 CNB 新空仓，尚未初始化推送）
- update: 2026-09-01 建卡登记：新云仓信息 + 协同机制建立（解除耦合为根基）
- depends_on: (本地项目 fenbushijiaohu 既有协同资产：.cnb.yml 事件驱动流水线 / scripts/cnb-sync.js / .cnb/settings.yml NPC 角色 / exp/cloud-local-hybrid-20260830)

## 需求背景（用户原话要点）
- 这是一个**新的云端仓库**（cnb.cool/dongdongxiaozu/jixianquohe），本地项目准备与它做**云端 + 本地协同开发**。
- 机制根基：**以解除耦合为根基** —— 「上面的调用结构都不改变，底层解除耦合；功能解除耦合后就不干扰不乱了」。
- 要求：记录新云仓、建立使用机制，供后续云端/本地协同开发遵循。

## 新云仓登记档案
| 项 | 值 |
|---|---|
| 平台 | 腾讯云 CNB（Cloud Native Build，cnb.cool） |
| 仓库 | https://cnb.cool/dongdongxiaozu/jixianquohe |
| 归属组 | dongdongxiaozu |
| 当前状态 | 空仓未初始化（页面给出 3 种初始化方式：裸库迁移 / 分支迁移 / 空仓初始化） |
| 本地对应 | E:\CNBcool（fenbushijiaohu 分布式交互项目，origin 已绑旧仓 fenbushijiaohu，新增 remote cnb → jixianquohe） |
| 推送前置 | 需创建访问令牌（CNB 页面"点击创建访问令牌"） |

## 协同机制核心原则（解除耦合为根基）
1. **上层调用结构不变**：packages/* 的公开 API / 调用结构是稳定契约，底层如何解耦/重构都不改变它。
2. **底层解除耦合**：各功能包（core/net-policy/relay-mesh/compute/content…）底层实现独立演进、独立测试，互不依赖内部细节。
3. **功能互不干扰**：解耦后每个功能独立开发/独立验证/独立发布，不因他处变更被扰动、不乱。
4. 与此对应，云端流水线 = 事件驱动（.cnb.yml 已实现：issue.open 拆解派单 / PR 测试信号灯+评审 / 评论 @NPC 触发），静息零占用。

## 使用机制要点（详见 docs/协作/云端本地协同机制-jixianquohe.md）
- remote：新增 `cnb` → https://cnb.cool/dongdongxiaozu/jixianquohe（不动 origin/fenbushijiaohu）
- 推送：本地测试全绿（npm test + bug-bench）后 `git push -u cnb HEAD:main`，触发云端流水线
- 同步：复用 scripts/cnb-sync.js 守护（轮询云端 Issue → 本地 inbox；跟新仓需参数化 REPO）
- 门禁：PR 必须先过测试信号灯（packages 测试 + bug-bench），红灯阻塞合并
- 权限：CNB_TOKEN 三重约束（限时/限地/限权）；NPC「替我上班」模式可写码推 PR（参考 cnbzengqiang skill）

## 验收标准
- [x] 新云仓信息登记（本 Issue 档案表）
- [x] 协同机制文档落地 docs/协作/云端本地协同机制-jixianquohe.md
- [x] 本地 git 新增 remote cnb → jixianquohe（URL 添加，不推送）
- [x] 推送完成：云端 main = 12187df（2026-09-01，全局令牌 cnbcooldong 实测可写；仓库令牌 jiechuouhecangku 实测 403 只读，需补写授权范围）
- [ ] 云端流水线自检（.cnb.yml 事件触发确认）

---

## [评论] @架构·秘书 建卡
新云仓 jixianquohe 登记完成 + 云端-本地协同使用机制建立（解除耦合为根基）。待办：用户创建访问令牌后推送并跑通云端流水线。机制文档已入库。

---

## [评论] @架构·秘书 2026-09-01 推送完成
1) git push 成功：main → cnb.cool/dongdongxiaozu/jixianquohe（HEAD 12187df 已上云端，ls-remote 核验一致）
2) 认证结论：CNB 用户名固定 cnb；全局令牌 cnbcooldong（环境变量）实测可读可写（Owner）；仓库令牌 jiechuouhecangku 实测 git push 403（疑似只读，已记入机制文档 §5）
3) upstream 已修正为 remote cnb（清除内嵌令牌 URL，避免令牌落盘）
4) 后续日常推送用 URL 内嵌全局令牌即可，机制文档 §5 有标准命令
