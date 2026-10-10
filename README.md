# 分布式交互 · fenbushijiaohu

> 让多个用户直接通讯、贡献算力聚合、内容（视频）传播，实现**话语权回归本地、自愿联网、跨平台跨游戏**的分布式体系。

## 现状
- 🏗 阶段：M0.5 框架 v2 增量（**100%**）+ 代码基全部落地
- 🚀 **6 包 155 项测试全绿 + bug-bench 16 用例 57 断言全绿**
- ✅ M1 消息条 MVP / M2 联网策略 / M2a 中继网格 / M3 分布式计算 / M4 内容分发 / M4b 分层存储+云端+115 冷存
- ✅ M5 游戏大厅（Lobby+Fed）/ M6 治理信誉（Reputation+Governance）/ 真实传输适配器（WebRTC+Libp2p）/ 身份 Keystore
- ✅ **信令服务（SignalingServer）已落地**：房间模型 + SDP/ICE 交换 + multiaddr 路由
- ✅ **NetMesh 多节点真实 TCP 回环 mesh 已落地**：3+ 节点经真实 socket 全互联演练
- ✅ **G5 front-matter 统一**：全部架构文档已按规范添加 YAML 元数据
- 🧪 bug-bench 评测台已扩充至 **16 用例（57 断言）**，覆盖信令路由/重连/暴力破解/容量约束等

## 架构文档
| 文档 | 说明 |
|------|------|
| [01-调研报告](docs/architecture/01-调研报告.md) | 需求拆解 + 参考实现 |
| [02-顶层架构拓扑](docs/architecture/02-顶层架构拓扑.md) | 架构图 + 6 层模块 |
| [03-可行性验证](docs/architecture/03-可行性验证.md) | 关键假设判定 |
| [03b-可行性实测记录](docs/architecture/03b-可行性实测记录.md) | F1–F9 逐条实测闭环 |
| [04-工程实施方案](docs/architecture/04-工程实施方案.md) | 目录 + 接口契约 + 契约矩阵 |
| [05-分工与协作规则](docs/architecture/05-分工与协作规则.md) | 角色协作表 |
| [06-进度对齐](docs/architecture/06-进度对齐.md) | 里程碑 + CP 确认点 |
| [07-索引](docs/architecture/07-索引.md) | 索引 + 二级信息视图 |
| [08-汇报与复盘](docs/architecture/08-汇报与复盘.md) | 决策 + 风险 + 复盘 |
| [09-审查补充与增强](docs/architecture/09-审查补充与增强.md) | 网络稳定性/中转加速/云端备份/信誉分/社区治理补强 |
| [10-八步交叉审查与新框架](docs/architecture/10-八步交叉审查与新框架.md) | 用架构八步体系对 M0 交叉审查，产出 v2 增量基线 |
| [11-风险登记簿](docs/architecture/11-风险登记簿.md) | 风险责任人/触发阈值/缓解（R-001~R-013） |
| [12-整体架构分层设计](docs/architecture/12-整体架构分层设计.md) | 整体设计→粗纲→功能模块纲→细纲，四级粒度分阶段完善框架完整度 |
| [ADR 决策记录](docs/architecture/adr/) | 架构决策留痕（ADR-0001~0006） |
| [13-bug角色能力评测方案](docs/architecture/13-bug角色能力评测方案.md) | 验证专门解决 bug 的角色（带壳）能力是否优于基线 |
| [14-M1独立质量验收测试报告](docs/architecture/14-测试报告.md) | 测试专员对合并后 M1 代码基的独立验收测试矩阵/缺陷分级/信号灯 |
| [15-M2M3M4独立质量测试报告](docs/architecture/15-M2M3M4独立质量测试报告.md) | M2/M2a/M3/M4 独立验收测试矩阵 |
| [15-安全审计报告](docs/architecture/15-安全审计报告-M2M3M4.md) | OWASP 审计（身份/信誉防刷/内容一致性） |
| [16-M4bM5M6与传输层设计](docs/architecture/16-M4bM5M6与传输层设计.md) | M4b/M5/M6 与真实传输层 L3 细纲 |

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

## 代码基与评测台
| 包 | 里程碑 | 测试 | 说明 |
|----|--------|------|------|
| `packages/core` | M1 + P0 + P1 | **51** | identity/keystore/policy/session/transport/signaling/mesh（WebRTC/libp2p/NetTransport/NetMesh） |
| `packages/net-policy` | M2 | 9 | 联网策略 + relay NAT 兜底 |
| `packages/relay-mesh` | M2a | 14 | health/failover/mesh/multipath |
| `packages/compute` | M3 + M6 | 40 | compute/aggregator/verify/reputation/governance |
| `packages/content` | M4 + M4b | 29 | content/storage/CloudSync/Archive115 |
| `packages/app` | M5 | 12 | lobby/fed |
| `bug-bench` | 评测台 | **57 (16 cases)** | 含信令路由/重连/暴力破解/容量约束 |

> **合计 6 包 155 项测试全绿 + bug-bench 57 断言全绿**

## 核心能力
1. **点对点消息直连**（消息条 + 信令服务）
2. **分布式计算聚合**（算力/带宽贡献者）
3. **内容传播**（尤其视频）
4. **低延迟游戏大厅**（跨游戏连线）
5. **话语权回归**（本地优先 + 自愿联网 + 跨平台）
6. **分层存储+云端同步+115 冷存**（防丢失加密归档）
7. **治理与信誉**（举报/分级处置/单向棘轮防刷分）
8. **真实传输适配**（WebRTC/libp2p + 信令服务 SDP/ICE 交换）
