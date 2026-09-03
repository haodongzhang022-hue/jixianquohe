# Hybrid 本地执行模式（移植登记 · jixianquohe）

> 登记：2026-09-02 · 移植自 dongjiagoushi 工作区（源：E:\1shuju\dongjiagoushi\dongjiagoushi）
> 原则：**只增不改**——本地生产（packages/*、.cnb.yml、既有脚本）零改动；hybrid 作为独立模式整体调用，方便各处复用

## 1. 模式定位
- 云端 CI 只留 LLM 强相关（knowledge/codewiki/NPC）；37 个 CPU 测试脚本本地执行
- 模型 key / LLM 任务 → 云端（token 充足）；构建/检验 → 本地（环境稳定，不重复构建）

## 2. 资产清单（本次移植）
| 资产 | 说明 |
|---|---|
| local-agent/hybrid/*.py（12 模块） | router/worker/sync/cost/cli/batch/cache/parallel/policy/quota/registry/selector，纯标准库零依赖 |
| scripts/local-exec.sh | 统一入口：route → run → sync → cost → CloudBatch 攒批 → QuotaGuard |
| .gitattributes | CRLF 防护（*sh/*py/*yml 强制 LF）——Windows bash 可执行的前提 |

## 3. 调用方式（模式化，各处同调）
```bash
# 完整链路（默认演练 dry，防误执行）
bash scripts/local-exec.sh
# 真实执行（本地批量跑测试 + 结果留痕 + 成本报表 + 攒批检查）
bash scripts/local-exec.sh --real
# 只看成本报表
bash scripts/local-exec.sh --only cost
```
- Python 路径：PYTHONPATH=local-agent（模块即 local-agent/hybrid，`python -m hybrid.cli ...`）
- Windows 本机用 python；bash 环境用 python3（local-exec.sh 内）

## 4. 防崩注意事项（本地生产环境）
1. **只增不改**：hybrid 不触碰 packages/*、docs/architecture/*、.cnb.yml 等生产物；移植动作 = 新增目录/文件
2. 更新 hybrid 模块时：先本地 import 校验 + core 测试照跑（npm test），绿了才能提交
3. 本模式与 0831 架构师模式正交：规模分级/接力卡/权限白名单已在 docs/权限/policy.json，本模式是 CPU 资源路由层
4. runtime 文件（.batch_queue.json/.quota_ledger.json/.last_run.json）不入 git（.gitignore 已含）

## 5. 验证记录（2026-09-02）
- [x] 12 模块拷贝完成（__init__/batch/cache/cli/cost/parallel/policy/quota/registry/router/selector/sync/worker）
- [x] 全模块 import 校验：IMPORT_OK（python）
- [x] 本地 core 测试照跑：11 pass / 0 fail（生产未被破坏）
- [x] git status：仅新增 .gitattributes + local-agent/ + scripts/local-exec.sh，零修改现有文件

## 6. 交接
- 后续 hybrid 模块升级：在源工作区（dongjiagoushi）改 → 本模式重新拷贝 → 按 §4 防崩核验 → 提交
- 与云端配合：.cnb.yml 已有事件驱动流水线；云端 yunduanjiaohu 协议仓库接收攒批任务
