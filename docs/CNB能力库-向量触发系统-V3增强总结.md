# CNB 能力库 · v3 触发增强总结(协同开发模式)

> 归档: 由 CNBcool 会话实现并核验
> 文件: `C:\Users\dongdong\.claude\cnb-vector-trigger\cnb-vector-db-v3.py`
> 表: `E:/1shuju/lancedb/cnb_best_practices_v3.lance` (116 条 = v2 的 106 + 新增 10 协同模块)

## 一、为什么增强

v2 只区分 LOCAL/WEB/MIX 环境,**"依托 CNB 协同开发"这类复合需求会被拆散成零散单模块**,
无法告诉用户"协同开发到底该用哪一套组合"。本项目大量模式是本地优先 + 依托 CNB 云端协同,
v3 专门为这类场景补上完整的组合推荐。

## 二、v3 三大增强

### 1. 模式识别升级 → COLLAB(协同开发)
新增检测词面:依托/协同开发/协作开发/团队/多人/远程协作/云端开发/在线开发/
替我上班/委托/工作模式/流水线/制品库/看板/任务集/collab/collaborate/cooperate...
命中即返回 `🤝 依托 CNB 协同开发`,并切换协同打分策略。

### 2. 触发能力增强
- 中英同义词面扩充(40+ 词组,含协同开发词面:"协同开发→[collab, collaborate, cloud-native, npc, delegate...]")
- 复合词拆分(如"协同开发"拆出"协同"+ "开发"双命中)
- 协同模式加成:COOP 类模块 +0.35, WEB/MIX 环境模块 +0.08
- 使用频率动态权重(最高 +0.05):命中历史写入 `cnb-vector-db-v3-usage.json`,
  常用模块(如流水线/交付)会被反复检索的团队优先浮出

### 3. 协同能力包(bundles)组合推荐
命中 COLLAB 时输出 5 个按真实 CNB 能力(showcase/skill,不编造)组织的工作流组合:

| 能力包 | 内容 | 示例 |
|---|---|---|
| 云原生开发环境 | .cnb.yml 顶部 $ 节点声明 vscode/devcontainer,分支即环境 | custom-vscode |
| NPC 委托代理 | @NPC 事件 + 工作模式(写码/推分支/发PR) + CNB_TOKEN 三重约束 | docs.cnb.cool/zh/build/npc |
| 声明式流水线 | pipeline-as-code + 缓存 + 弹性算力 + include/settings-from 复用 | api-trigger-pipeline |
| 一体化制品库 | Docker/Helm/Maven/npm/PyPI 等统一托管 + 多架构 | springboot-gradle-docker |
| 协同治理 | 任务集看板 + Issue 模板 + commit lint + AI 评审 + SCA 安全扫描 | you-dont-konw-cnb-yaml |

## 三、验证结果(12/12 通过)

| 需求 | 模式 | 命中亮点 |
|---|---|---|
| 构建速度太慢 | 全部 | 缓存优化 + 声明式流水线 + 缓存弹性算力 |
| 从 GitHub Actions 迁移 | 全部 | COOP_MIG_001 置顶 + 迁移全家 |
| NPC 自动写代码 | 🌐 WEB | COOP_NPC_001 + token + AI 评审 |
| 本地部署 Java | 💻 本地 | SpringBoot 全家 |
| 网页预览前端 | 🌐 WEB | 预览模式 + 云开发环境 |
| 本地+网页协同开发 | 🤝 COLLAB | COOP 模块 5 连 + 能力包 2 个 |
| **依托 cnb 协同开发** | 🤝 COLLAB | 迁移/Skills/token/云环境/流水线 + 能力包 |
| **团队协作+流水线+制品库** | 🤝 COLLAB | 制品库 0.59 + 流水线 0.53 + **5 个能力包全出** |
| **云端开发环境一起写代码** | 🤝 COLLAB | 云开发环境 0.64 + AI 评审 + NPC |
| **NPC 替我上班自动提交 PR** | 🤝 COLLAB | COOP_NPC_001 0.99 精确命中 + 能力包 |
| docker 镜像构建 | 全部 | docker 构建/制品/流水线 |
| k8s helm 部署 | 全部 | Helm Charts 1.37 高置信 |

## 四、文件清单(新增/变更)

- `cnb-vector-db-v3.py` ⭐ 本版实现(含 CLI: `python cnb-vector-db-v3.py "需求"`)
- `cnb-vector-db-v3-usage.json` 动态使用权重(自动生成)
- `cnb_best_practices_v3` LanceDB 表(116 条)
- README.md(已更新当前版本指向 v3)

## 五、下一步

1. 把 bundles 输出接上 CNB 真实动作(生成 .cnb.yml 片段 / 调 cnb CLI)
2. 用真实 embedding 模型替换随机向量,做语义层兜底
3. usage 权重接反馈闭环(解决问题率),周期性衰减
