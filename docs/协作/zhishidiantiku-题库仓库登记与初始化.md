# zhishidiantiku · 知识点题库 仓库登记与初始化

> 登记时间：2026-09-03 · 与本仓关系：独立新项目（非 fenbushijiaohu 子模块）

## 仓库事实
| 项 | 值 |
|----|----|
| 名称 | 知识点题库（zhishidiantiku） |
| 用途 | 开发（软件开发）领域知识点题库：学习自测 / 培训考核 / AI 评测 |
| 云端托管 | https://cnb.cool/dongdongxiaozu/zhishidiantiku |
| 本地路径 | E:\zhishidiantiku（顶级独立目录） |
| 初始化方式 | CNB 方式 3：空仓初始化 |
| 初始提交 | dd62e68 · chore(init): 空仓初始化知识点题库（README + .cnb.yml + 格式规范 + 示例题） |
| 默认分支 | main（已推送，tracking origin/main） |
| 认证 | 凭据走 git credential store（cnb.cool 条目已存在）；本地 git 身份用 CNB noreply（zhongguoliandanshidongdong） |
| 流水线 | .cnb.yml：push 事件 → node:20 → node scripts/check.mjs 题目格式校验（绿灯门禁） |

## 初始化内容
- README.md：仓库信息 / 目录结构 / 题目格式速览 / 贡献方式
- .cnb.yml：声明式校验流水线 + \$ vscode 云原生开发环境
- questions/README.md：题目收录规范（必填小节/归类建议）
- questions/开发基础/开发基础-什么是QPS.md：首条示例题
- scripts/check.mjs：格式校验（"## 题目" 与 "## 答案" 必填，缺失即红灯）

## 校验结果
- 本地 `node scripts/check.mjs` → PASS（示例题简答无选项，仅提示）
- 推送 → `[new branch] main -> main` 成功，云端仓库已初始化

## 后续建议（未做，待用户拍板）
- 题库内容批量导入（当前仅 1 条示例题）；
- 如需 org 令牌写权限或开放多人在线共建（NPC 委托代理/中央评审），需另配 .cnb/settings.yml 与分支保护；
- 本登记文档位于 fenbushijiaohu 工作区 docs/协作/，仅作跨仓索引，不入 zhishidiantiku 仓。
