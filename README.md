# 分布式交互 · fenbushijiaohu

> 让多个用户直接通讯、贡献算力聚合、内容（视频）传播，实现**话语权回归本地、自愿联网、跨平台跨游戏**的分布式体系。

## 现状
- 🏗 阶段：M0 架构框架（已完成）+ M0.5 框架 v2 增量
- 🚀 M1 消息条 MVP 已启动：`packages/core` 四层最小可测代码基已跑通（11 项测试全通过）
- 🚀 M2 联网策略 / M2a 中继网格+容错 / M3 分布式计算 / M4 内容分发 最小可测代码基已落地（net-policy/relay-mesh/compute/content 四包，共 36 项测试全通过）
- 🧪 已建立 `bug-bench/` 专门解决 bug 的角色能力评测台（8 个注入 bug 用例，信号灯可红可绿）
- ⏸ 暂停点：CP1，待批准进入 M1 编码（实质已先行落地最小可测基线）

## 架构文档
| 文档 | 说明 |
|------|------|
| [01-调研报告](docs/architecture/01-调研报告.md) | 需求拆解 + 参考实现 |
| [02-顶层架构拓扑](docs/architecture/02-顶层架构拓扑.md) | 架构图 + 6 层模块 |
| [03-可行性验证](docs/architecture/03-可行性验证.md) | 关键假设判定 |
| [04-工程实施方案](docs/architecture/04-工程实施方案.md) | 目录 + 接口契约 |
| [05-分工与协作规则](docs/architecture/05-分工与协作规则.md) | 角色协作表 |
| [06-进度对齐](docs/architecture/06-进度对齐.md) | 里程碑 + CP 确认点 |
| [07-索引](docs/architecture/07-索引.md) | 索引 + 二级信息视图 |
| [08-汇报与复盘](docs/architecture/08-汇报与复盘.md) | 决策 + 风险 + 复盘 |
| [09-审查补充与增强](docs/architecture/09-审查补充与增强.md) | 网络稳定性/中转加速/云端备份/信誉分/社区治理补强 |
| [10-八步交叉审查与新框架](docs/architecture/10-八步交叉审查与新框架.md) | 用架构八步体系对 M0 交叉审查，产出 v2 增量基线 |
| [11-风险登记簿](docs/architecture/11-风险登记簿.md) | 风险责任人/触发阈值/缓解（待建） |
| [12-整体架构分层设计](docs/architecture/12-整体架构分层设计.md) | 整体设计→粗纲→功能模块纲→细纲，四级粒度分阶段完善框架完整度 |
| [ADR 决策记录](docs/architecture/adr/) | 架构决策留痕（待建） |
| [13-bug角色能力评测方案](docs/architecture/13-bug角色能力评测方案.md) | 验证专门解决 bug 的角色（带壳）能力是否优于基线 |
| [14-M1独立质量验收测试报告](docs/architecture/14-测试报告.md) | 测试专员对合并后 M1 代码基的独立验收测试矩阵/缺陷分级/信号灯 |

## 云端协同（jixianquohe）
| 文档 | 说明 |
|------|------|
| [协同机制](docs/协作/云端本地协同机制-jixianquohe.md) | 云端本地协同使用机制（解除耦合为根基，PR 工作流 + 权限矩阵 + 协作显性化） |
| [权限模型与 PR 工作流](docs/协作/jixianquohe-权限模型与PR工作流-总师方案.md) | 总师方案：角色×权限矩阵（开发=PR 级/交付=处理员） |
| [团队规模分级与职责分权](docs/协作/jixianquohe-团队规模分级与职责分权-总师增强v2.md) | 任务大小→团队形态（S1单人/S2三人循环/S3经理编排/S4架构师八步）+ 职责内可写留痕 |
| [权限体系与白名单规则](docs/权限/权限体系与白名单规则-总师方案v3.md) | 三级令牌最小权限 + 白名单文件夹规则 + 权限管理 agent 架构 |
| 仓库 | https://cnb.cool/dongdongxiaozu/jixianquohe（只读为主，写面走 PR + 人工确认） |

## 跨仓库协作
| 文档 | 说明 |
|------|------|
| [跨仓库架构师调度规则](docs/协作/跨仓库架构师调度规则.md) | 跨项目调度架构师的描述规范：仓库路径+角色名+上下文 |

## M1 代码基与评测台
| 目录 | 说明 |
|------|------|
| `packages/core` | M1 消息条 MVP 核心（identity/policy/session/transport 四层），`npm test` 跑 11 项断言 |
| `packages/net-policy` | M2 联网策略（policy 增强 + relay NAT 兜底），8 项断言 |
| `packages/relay-mesh` | M2a 中继网格+容错（health/failover/mesh/multipath），10 项断言 |
| `packages/compute` | M3 分布式计算（compute/aggregator/verify/reputation），11 项断言 |
| `packages/content` | M4 内容分发（分片/指纹去重/storage LRU 缓存），7 项断言 |
| `bug-bench` | bug 角色能力评测台，`node bug-bench/run.js` 跑 8 个注入 bug 用例（22 断言） |

## 核心能力
1. **点对点消息直连**（消息条）
2. **分布式计算聚合**（算力/带宽贡献者）
3. **内容传播**（尤其视频）
4. **低延迟游戏大厅**（跨游戏连线）
5. **话语权回归**（本地优先 + 自愿联网 + 跨平台）