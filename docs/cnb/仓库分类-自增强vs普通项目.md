# CNB 组织 34 仓库 · 分类清单（自增强 vs 普通项目 · 本地已登记 29）

> 建立：2026-09-08 · 本地 DSH 控制面（E:\CNBcool）｜ 增补：2026-10-15（新接单仓 piliangzijiedan-dong 镜像 + 登记）
> 事实源：registry/cnb-repos.json（机器可读）；本文档 = 人类可读视图
> 判定依据：仓库名称 / 描述 / flags（NPC、Skills、KnowledgeBase）/ 实际用途

## 0. 分类口径

| 类别 | 定义 | 开发特点 |
|---|---|---|
| **自增强（self-enhance）** | 增强本体系（DSH/本地控制面/agent 生态）能力的**模式、模块、工具、agent 库**——开发它们的同时我们自己也在用，属于「吃自己的狗粮」 | 演进快、与本地协同深、常有 relay/接力卡挂接 |
| **普通项目（project）** | 面向外部用途/独立业务的产品或研究项目，**主要价值在使用成果而非增强开发体系本身** | 走常规开发流程，与本地控制面耦合弱 |
| **待确认（undecided）** | 描述不足以判定，需人工拍板 | — |

## 1. 自增强仓库（21 个）—— 开发的同时强化自身

### 1.1 协同/编排底座（本地↔云端协同核心）
| 仓库 | 一句话定位 | 与本地控制面关系 |
|---|---|---|
| fenbushijiaohu | 分布式交互总纲（消息条/分布式计算/内容分发） | **当前工作区 E:\CNBcool 本体**，本地控制面主仓 |
| jixianquohe | 解除耦合工程架构（PR 工作流 + 权限矩阵 + 门禁） | 云端协同机制设计仓，本地双 remote（cnb） |
| yunduanjiaohu | 接受本地发送的请求并处理（响应桥） | 本地→云端命令通道 |
| chengjiedaima | 承接任务内容（任务承接协议） | 任务派发/接单协议仓 |
| piliangzijiedan-dong | 批量自接单（批量建 agent + 完善触发条件 + 按任务触发协作，解「同写 / 版本不对齐」） | **新接单交付仓**：14 段 patch + 14 支复现脚本；2026-10-15 本地镜像 + 登记 |
| orca-jiedan-dong | 企微群定制接单项目（NPC+Skills） | 任务承接落地（对外业务形态，但协议自用） |

### 1.2 agent 体系 / 秘书团（增强自身智能）
| 仓库 | 一句话定位 |
|---|---|
| zhuanyemishutuan | 专业 agent 秘书团：状态机管理上下文 + 更大规模协作（**秘书机制源头**） |
| hanghangchuzhuangyuan | 行行出状元：各行业岗位技能研究 → 一批 agent 负责 |
| tongyongyuanjiagoshikuangjia | 通用元架构师框架：整合行业划分 + 多行业架构师 + 秘书体系索引 |
| kuahangyetongyongjiagoushituandui | 跨行业通用架构师团队：整合秘书团/行行出状元/游戏/视频框架成超级模式 |
| dongjiagoushi | 可用的架构师（KnowledgeBase+NPC+Wiki） |
| youxikaifaxilieagent | 游戏开发专用 agent 系列 |

### 1.3 DSH / 浏览器 / 工具链（增强本地开发与控制能力）
| 仓库 | 一句话定位 |
|---|---|
| bendidsh | 本地 DSH 专项 |
| dsh-OpenLiulan | 浏览器自动化强整合（Browser-Use/Stagehand/CDP MCP 合体） |
| youhuacangkugoujian | 减少重复构建时间的专项仓库（构建优化） |
| cangkutongyongzhichiku | 全局开发通用知识库：监督可视化/审核/批次构建测试/本地协同/跨仓调用/秘书团能力 |
| huarec | 很强的录屏工具（产出可视化证据） |
| sousuozengqiang | 强化搜索能力（搜到某些书/资料）— **dsh-OpenLiulan 的子能力分支**（2026-09-08 用户确认） |
| zhishidiantiku | 知识点题库：按知识点锚点组织，分层组织（AI 评测/自测底座） |

### 1.4 NPC / 数字员工（企业组织形式的 agent 员工）
| 仓库 | 一句话定位 |
|---|---|
| hua-xiao-ce | 花小策 · 产品 NPC（拆解需求 + 排期） |
| hua-xiao-ma | NPC（app 员工） |
| hua-lao-yan | NPC（app 员工） |
| huashu-design | 一个设计师（NPC+Skills） |

## 2. 普通项目（6 个）—— 独立业务/研究用途
| 仓库 | 一句话定位 | 说明 |
|---|---|---|
| shengxuezhidao | 世界前 500 大学入学要求查询体系 | 内容型业务项目 |
| xinxichidu | 混合神经网络数据驱动非线性交互 | 算法研究项目 |
| shikongxinxixuliejiucuo | 时空信息序列纠错（唯一时间序列+空间地址对齐→lanceDB 自动信息库） | 数据/纠错研究项目 |
| jichuyuansuyanshengxiaoshuo | 基础元素衍生小说（环境模拟→人物关系/动作脚本→视频基础） | 内容创作项目 |
| huoqujiazhixinxi | 自动获取有价值的信息（金融数据聚合等） | 信息获取业务项目 |
| yutouzhuanyong | 鱼头专用（个人专用项目） | 个人项目 |

## 3. 待确认（1 个）
| 仓库 | 描述 | 疑点 |
|---|---|---|
| sousuozengqiang | 强化搜到某些书的能力 | 已按自增强归档（搜索是本地控制面核心能力）；若仅为某业务检索，可降级普通项目 |

> 注：sousuozengqiang 已确认 = 自增强，归属 dsh-OpenLiulan（浏览器自动化）子能力分支，注册表已标 parent=dsh-OpenLiulan。

## 4. 分类后的使用规则
1. **自增强仓库** → 挂接本地控制面：秘书分配 + relay 接力卡 + registry 状态机 + 同步守护全量覆盖（mirror 拉取、issue/PR 透传）
2. **普通项目仓库** → 仍纳入 mirror 镜像与同步守护（保持可见/可追踪），但不强制挂秘书、不进入自增强工作流
3. **undecided** → 用户拍板后改 registry/cnb-repos.json 的 category 字段即可（一行改动）

## 5. 状态视图（同步于 2026-10-15）
- 本地已登记: 自增强 22 个 · 普通项目 6 个 · 待确认 1 个 = **29 个**
- 组织实际: **34 个**（2026-10-15 打 CNB API 复核）。**尚未登记/镜像的 5 个**：
  `tankexiaoyouxi`(Private, tank 游戏)、`tongyongzhuandshshipei`(通用转 dsh 适配)、
  `cnb-agentic-memory`(CNB Issue 智能体记忆)、`cankaoku`(参考学习)、`xiezuozhuangtaiku`(协作用的库)
- 已登记仓库全部克隆至 E:/CNBcool/mirror/，同步守护 scripts/cnb-sync.js 已跑通
