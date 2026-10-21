# piliangzijiedan-dong（批量自接单）本地实测报告

- 实测时间：2026-10-15
- 被测仓库：`https://cnb.cool/dongdongxiaozu/piliangzijiedan-dong` **main**，HEAD = `9394cc9`（38 commits）
- 上游依赖：`https://cnb.cool/dongdongxiaozu/dongjiagoushi` main，HEAD = `e087f5f`（正是全部 patch 的基线 commit）
- 本机环境：Windows + PowerShell 7 / Git Bash 5.3.15 / WSL Ubuntu-24.04（python3 3.12.3, C.UTF-8）/ Windows python 3.13.5
- 结论一句话：**交付物本身可复现、可验证，且「任务 → 自动匹配 agent → 接单」功能端到端真实可用（实测全通过）**；另发现 4 个**上游既有**失败信号灯与 1 个**交付仓库的 Windows 可用性缺陷**，均与本次交付的 14 段 patch 无关。

---

## 一、这个仓库到底是什么

`piliangzijiedan-dong` **不含 `local-agent/`**（README-REPRO 明说这是设计如此）。它的全部内容是：

| 类别 | 数量 | 路径 |
|---|---|---|
| 复现脚本 | 14 支 | `scripts/repro_gapD_*.py` + `scripts/repro_common.py` |
| 补丁 | 14 段 | `docs/research/*.patch` |
| 调研/交付文档 | 18 篇 | `docs/research/*.md` |

14 段 patch 的构成（README-REPRO.md §2/§3 是唯一口径源）：
P1..P7（差距 D / M1）+ M5（事件溯源）+ M2/M3/M4（主链）+ CP1-b（pg 事务底座）+ M6（并发 vno 回归锁）+ M5-A（事件契约，**必须最后 apply**）。

**注意口径分歧**：仓库自称/用户所述是「根据任务自动让匹配的 agent 接单」，但仓库内实际交付的是**协作引擎（collab / data 层）的事务与冲突一致性加固**；「自动匹配接单」的实现（`dispatch_engine.py` / `dispatcher/router.py` / `depth/`）在上游 `dongjiagoushi` 里，本仓库 docs 把它列为**已有资产**。两种口径我都测了。

> **2026-10-15 复核**：本报告实测的 main 是 `9394cc9`。当日 `main` 已前进到 `5a7f864`（`docs: 承接 m5-event-contract 分支 3 处未入 main 的收尾（#31）`）。两者差异 = **2 个文档文件**（`README-REPRO.md`、`docs/research/2026-10-14-M5-event-contract.md`），**14 段 patch / 14 支复现脚本完全未变** → 本报告结论对当前 main 同样成立。
> 另注意：该仓 **CNB 默认分支不是 `main`，而是 `auto/agent-collab-research-3843`**（`git ls-remote --symref origin HEAD`）；`main` 需显式 checkout。

---

## 二、验证 1：14 段 patch 能否干净 apply

**结论：能，但 Windows 上需要先处理换行。**

- patch 文件在 git 里存的是 **LF**（`git ls-files --eol` = `i/lf w/crlf`），但 `piliangzijiedan-dong` **没有 `.gitattributes`**，而本机全局 `core.autocrlf=true`，检出后变成 **CRLF（实测 161 CRLF / 0 LF）**。
- 直接用检出后的 patch 跑 `git apply` → 失败：
  ```
  error: patch failed: local-agent/data/db.py:57
  error: local-agent/data/db.py: patch does not apply
  ```
- 绕过：把每段 patch 归一成 LF（UTF-8 无 BOM）副本后 apply → **14/14 全部 CLEAN apply**。
- 共改动 14 个文件：`db.py`、`schema.py`、`store.py`、`engine.py`、`admin.py`、`cli.py`、`migrate.py`、`repository.py`、`peer.py`、`orchestrator.py`、`events.py`（新增）、`test_collab.sh`、`test_data_layer.sh`、`test_peer_collab.sh`。
- 附带坑：`git apply` 只吃正斜杠路径（`E:/...`），反斜杠会解析失败；PowerShell 变量名大小写不敏感，循环变量 `$p` 会覆盖目录变量 `$P`。

> **这是交付仓库的一个真实缺陷**（Windows 侧）：Linux 上无此问题，Windows 上开箱即失败。修法一行：给仓库加 `.gitattributes` 写 `*.patch text eol=lf`（或 README 里注明 `git apply --ignore-whitespace` / 先 LF 化）。

---

## 三、验证 2：14 支复现脚本是否真跑得通（口径 14/14 PASS）

跑法：`GAPD_LOCAL_AGENT=<dongjiagoushi>/local-agent python scripts/repro_gapD_<name>.py`

| 脚本 | 打补丁后 | 未打补丁（基线） |
|---|---|---|
| hotpath_lock | ✅ PASS 3/3 | ✅ PASS（唯一在基线也过的） |
| stress | ✅ PASS 4/4 | ❌ 3/4 未过 |
| race | ✅ PASS 4/4 | ❌ 2/4 未过 |
| toctou | ✅ PASS 5/5 | ❌ 2/5 未过 |
| conflict_pollution | ✅ PASS 4/4 | ❌ 2/4 未过 |
| conflicts_blind | ✅ PASS 3/3 | ❌ 1/3 未过 |
| branch | ✅ PASS 2/2 | ❌ 1/2 未过 |
| tx_base | ✅ PASS 5/5 | ❌ 2/5 未过 |
| update_entity | ✅ PASS 4/4 | ❌ 1/4 未过 |
| legacy_conflict | ✅ PASS 5/5 | ❌ 迁移模块缺失 |
| ddl_pending | ✅ PASS 5/5 | ❌ 未过 |
| pg_tx_path | ✅ PASS 3/3 | ❌ 3/3 未过 |
| pg_tx_semantics | ✅ PASS 11/11 | ❌ 未过 |
| pg_tx_concurrency | ✅ PASS 4/4 | ❌ 未过 |
| **合计** | **14/14 PASS（exit 0）** | **PASS=1 / RED=13** |

**README 的「14/14 PASS」口径成立。** 且反证成立：同一批脚本在**未打补丁的 pristine 克隆**上 13 支变红 —— 说明这 14 支是**真信号灯**，不是空跑。

---

## 四、验证 3：有没有把上游搞回归

把上游 `local-agent/tests/` 全部 52 支 `test_*.sh` 在 WSL 下跑完（`test_collab` 含第 11 组并发 vno 回归锁）：

| 树 | 结果 |
|---|---|
| 未打补丁基线（`e087f5f`） | **48 PASS / 4 FAIL** |
| 打完 14 段 patch | **48 PASS / 4 FAIL** |

**失败集合完全一致 → 14 段 patch 零回归。**

打补丁直接触及的三套测试单独确认 rc=0：`test_collab.sh`、`test_data_layer.sh`、`test_peer_collab.sh`。

---

## 五、验证 4：「任务 → 自动匹配 agent → 接单」功能（用户真正问的那件事）

写了一支端到端演示 `E:\CNBcool\_test\demo_zijiedan.py`（只声明任务需要什么**角色/功能域**，不指定具体 agent），在打补丁后的树上实跑：

```
== 1. 派发：任务 → 自动匹配 agent（按角色/功能域，gid 稳定）==
     登录模块           -> 架构·开发      ag-961aac55070d48f2837f0ebacfb4da30
     结算模块           -> 架构·开发      ag-3be19239441347fe94af03d1c2ec2dd1
     登录接口评审         -> 架构·评审      ag-226537d4216a4c9991647ecbceef3e65
  PASS 任务全部声明(L1)      {"declared_ok":3,"dispatched_ok":3,"triggered_ok":3,
                              "started_ok":0,"awaiting_receipt_count":3,"levels_reached":2}
  PASS 任务全部分发(L2)且各自拿到 agent gid
  PASS 接力卡全部触发(L3)
  PASS 不同角色的任务匹配到不同 agent
  PASS 【防假装】无 [接单] 回执 → 不开工 L4
== 2. 二次触发同一任务 → 责任 agent 不漂移（精准定位）==
  PASS 二次派发同一 agent（不漂移）
== 3. 路由层：同一 角色+实体 稳定解析到同一 agent ==
  PASS 同 key 二次解析同一 gid
  PASS 不同角色解析到不同 gid
== 4. agent 回执 [接单] → 真实唤醒校验 → 放行 L4 开工 ==
  PASS 补回执后全部真唤醒 | awake_count=3
  PASS 全部放行到 L4 且 status=working
== 5. L4 干活：进度尺推进 → 交付 ==
  PASS 进度尺写刻度（distance=7）
  PASS 交付成功 status=delivered
== 6. 深度俯瞰 ==
     {"by_depth":{"L1_声明":0,"L2_分发":0,"L3_触发接单":2,"L4_工作交付":1},"reached_L4":1}

PASS demo_zijiedan：全链 L1声明→L2分发→L3触发接单→(真唤醒校验)→L4开工→进度尺→交付 全通过
```

**功能确实开发好了**，且关键设计点都真在：

1. **自动匹配**：任务只给 `role` + `domain`，由 `dispatcher/router.py::resolve_agent()` 经 `gid.register` 生成稳定 gid；同 key 反复解析到同一 agent（不漂移），不同角色/功能域解析到不同 agent。
2. **派活深度四层**：L1 声明 → L2 分发 → L3 触发接单 → L4 工作交付。
3. **防假装分配（Issue #100）**：没有对端 `[接单]` 回执时 `started_ok=0`、`levels_reached<4`、显式暴露 `awaiting_receipt` 明细 —— 不谎报开工。
4. **真唤醒校验**：`depth/engine.py::awake()` 认 `[接单]` / `awake_ack` 回执，校验通过才放行 L4。
5. **进度尺 + 交付**：`track_progress()` 写刻度（distance 10→3→0），`deliver()` 置 `status=delivered`，任务落 `done`。

相关上游信号灯（WSL，打补丁后）全部 PASS：`test_dispatch_ability`、`test_depth_engine`、`test_dispatcher`、`test_router_integration`(8/0)、`test_dispatch_engine`、`test_dispatch_verify`、`test_engine`。

---

## 六、发现的问题（都不是这 14 段 patch 造成的）

### A. 交付仓库：Windows 上 patch 开箱即失败（真实缺陷，建议修）
见第二节。仓库缺 `.gitattributes`，全局 `core.autocrlf=true` 时 patch 被检出成 CRLF → `git apply` 失败。

### B. 上游既有：4 个失败信号灯（基线与打补丁后完全一致）
| 测试 | 症状 | 性质 |
|---|---|---|
| `test_hybrid_bus.sh` | `ModuleNotFoundError: No module named 'hybrid'` | **测试脚本自身路径 bug**：脚本已 `cd` 到 `local-agent`，却仍 `sys.path.insert(0, os.path.join(os.getcwd(), "local-agent"))` → `local-agent/local-agent` |
| `test_hybrid_station.sh` | 同上 | 同上 |
| `test_hybrid_pipeline.sh` | `PASS=8 FAIL=3`：`CLI route 数量不符: 41\|41\|0`、`CLI all 失败: 41/41\|True`、`.cnb.yml 仍含 1 条 CPU 密集命令` | 云/本地 CPU 卸载（hybrid）模块既有失败 |
| `test_dsh_adapter.sh` | `pass=13 fail=1` | dsh 适配层既有失败 |

### C. Windows 专属（Linux 下消失，非真实功能缺陷）
`test_dispatch_engine.sh` 第 8 组在 Git Bash + cp936 下 FAIL：
```
AssertionError: {'type':'script','status':'error',
  'note':"L4 工作执行失败：AttributeError: 'NoneType' object has no attribute 'strip'"}
```
根因：`local-agent/dispatch_engine.py:332` 的 `_run_action()` 用
`subprocess.run(["bash", path], capture_output=True, text=True, timeout=60)`
**`text=True` 未指定 `encoding`** → 按本地 cp936 解码 UTF-8 输出 → 子线程 `UnicodeDecodeError: 'utf-8' codec can't decode byte 0xc0 in position 10` → `res.stdout` 为 `None` → 第 343 行 `res.stdout.strip()` 抛 AttributeError。
Linux（C.UTF-8）下该测试 **PASS**。修法：`encoding="utf-8", errors="replace"`。

### D. 另一个环境坑（非缺陷，供复现者参考）
Git Bash + Windows 原生 python 下，测试脚本用 MSYS 路径（`/e/CNBcool/...`）做 `sys.path.insert` 时原生 Python 解析不了 → `ModuleNotFoundError`。**改用 WSL 跑（`/mnt/e/...`）即消除**。

---

## 七、复现步骤（可直接照抄）

```bash
# 0) 取件（凭据用环境变量 cnbcooldong）
git clone https://cnb:$cnbcooldong@cnb.cool/dongdongxiaozu/piliangzijiedan-dong.git
git clone https://cnb:$cnbcooldong@cnb.cool/dongdongxiaozu/dongjiagoushi.git

# 1) 归一 LF 后按 README-REPRO §3 顺序 apply 14 段（否则 Windows 上必失败）
#    顺序：gapD-fix → -addendum → -rework → -hotpath → -registry-ddl → ddl-selfheal
#          → selfheal-lock → M5-event-sourcing → M2-write-path-routing → M3-derived-from-lineage
#          → M4-decision-conflict → CP1b-pg-tx-base → M6-concurrent-vno-lock → M5-event-contract

# 2) 复现脚本（在 piliang 仓库根跑）
export GAPD_LOCAL_AGENT=<dongjiagoushi>/local-agent
for n in hotpath_lock stress race toctou conflict_pollution conflicts_blind branch \
         tx_base update_entity legacy_conflict ddl_pending pg_tx_path pg_tx_semantics pg_tx_concurrency; do
  python scripts/repro_gapD_$n.py || echo "RED: $n"
done   # 期望 14/14 PASS

# 3) 上游信号灯（建议 WSL 跑）
cd <dongjiagoushi>/local-agent/tests && for t in test_*.sh; do bash "$t" || echo "FAIL $t"; done
# 期望 48 PASS / 4 FAIL，且 4 FAIL 与未打补丁基线一致

# 4) 「任务→自动匹配 agent→接单」端到端
LA_ROOT=<dongjiagoushi>/local-agent python3 demo_zijiedan.py   # 期望全 PASS
```

## 八、本地资产位置

| 路径 | 内容 |
|---|---|
| `E:\CNBcool\mirror\piliangzijiedan-dong` | **交付仓库正式镜像**（main @ `5a7f864`；2026-10-15 克隆进 mirror + 登记进 registry + 分类归档） |
| `E:\CNBcool\_test\piliang-old-9394cc9` | 上一轮临时克隆（main @ `9394cc9`，对照用） |
| `E:\CNBcool\_test\dongjiagoushi-patched` | 上游 main（已 apply 14 段 patch，验证环境） |
| `E:\CNBcool\_test\dongjiagoushi-baseline` | 上游 pristine（未打补丁，用于基线对照） |
| `E:\CNBcool\_test\patches` | LF 归一后的 14 段 patch 副本 |
| `E:\CNBcool\_test\demo_zijiedan.py` | 「任务→自动匹配 agent→接单」端到端演示 |
| `E:\CNBcool\_test\run_tests.sh` | 上游测试批量跑器（WSL 用） |
| `E:\CNBcool\_test\full_suite_baseline.txt` | 基线全套 52 支测试输出 |
