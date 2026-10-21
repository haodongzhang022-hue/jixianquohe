# PR#2 吸收报告 · 云端（NPC）独有改进 → 我方分支

- 仓库：`dongdongxiaozu/jixianquohe`（remote 名 `cnb`）
- 吸收前 head：`5cb2f4c`（`auto/align-28repo-1021`，`git ls-remote cnb` 命中）
- PR：#2（`open`，不合并；默认分支 `main` 不动）
- 对方补丁的 6 个提交（`54422fb` / `1147702` / `54348d8` / `9f256f7` / `caea186` / `7ffcef0`）
  **从未落到任何 git ref**（全量 `git ls-remote cnb` 只有 6 条 ref，无一条命中它们），
  只以 base64 贴在 PR 评论里 → 本轮按「声明逐条核对 + 代码实测为准」吸收。

---

## 0. 口径：声明必须附实测

本报告每一条结论都附**命令 + 真实输出**。与对方声明冲突处一律以代码实测为准，
不可复现的评审条目写明复现命令与输出，不为迎合而改动正确逻辑。

---

## 1. 对方声明的吸收清单（10 项）→ 我方现状

| # | 对方声明（来源：评论 `2112802180035960832` 第 5 轮回执 / `2112790161262047232` 第 3 轮缺项清单） | 我方现状 | 处置 |
|---|---|---|---|
| 1 | **假绿门禁**：有变更但没命中任何测试面 → 旧逻辑报 `no-op`（等价绿灯），应报 `blocked(uncovered)` | 本轮**新补**（`local_review._verdict`） | 吸收。`no-op` 只在**无变更**时合法；`uncovered` → `blocked` + 退出码非 0。注：对方同条还提「纯文档变更不计」，本轮**未采纳**该豁免（见 §3-R1） |
| 2 | **repo-local-agent 面可移植**：pytest 不在仓依赖里 → 改标准库 `unittest discover`，`sys.path` 指到 `local-agent/` | 本轮**新补** | 吸收。面命令改为 `python -m unittest discover -s local-agent -t local-agent`；`test_review_offload.py` 显式把 `local-agent/` 与仓根都放进 `sys.path` |
| 3 | **`_parse_executed` 三种输出都认**：node 新 reporter `ℹ pass N`、unittest `Ran N tests`、bug-bench 取**分母** | 本轮**新补**（bug-bench 取分母我方**已有**） | 吸收。bug-bench 口径经复核我方原实现已正确（取 `group(2)` 分母），保留并补断言 |
| 4 | **回传预算**：单次 10s、整轮 40s（三次串行最坏 30s < 40s < cnb-sync 子进程 60s）；预算耗尽**不硬开 issue** | 本轮**新补** | 吸收。原为单次 15s（且注释口径与断言互相矛盾），改为 `CNB_TIMEOUT=10` / `RELAY_BUDGET=40` / `MAX_RELAY_CALLS=3`，并加 `_Budget` 双闸 |
| 5 | **drain 遇 `repo=None` 只评论、不改开 issue** | 本轮**新补** | 吸收。`post_or_issue` 在 `repo` 判不出来时返回 `channel="none"`，并加断言锁「不许调 create-issue」 |
| 6 | **fetch-all 与 align-audit 同口径**（`local_ahead` / `empty_cloud`） | 我方 fetch-all **已同向**（`remoteRef..HEAD` = ahead，`HEAD..remoteRef` = behind） | **不新补**，只补断言锁（`scripts/test/repo-hygiene.test.mjs`）钉死同向口径。`empty_cloud` 词表属 align-audit 正本职责，fetch-all 不另立第二套 |
| 7 | **register-missing-repos 也排除 `wt-*`，`mirror/` 缺失不抛** | 我方 **wt-\* 已排除**（`8585b4a` 起，cnb-sync/align-audit 同口径）；`mirror/` 缺失时 `fs.readdirSync` 会抛 | 部分**新补** | `wt-*` 已有（不重复做）；`mirror/` 缺失不抛本轮**未做**（超出本轮 6 条范围，且该脚本当前不在任何测试面覆盖内）→ 记为遗留项，见 §4-L1 |
| 8 | **cnb-sync 的 `last_sync` 只回填本轮巡检过的仓**，日志按实际回填数报账 | 我方已用 `ROUND_VALUES` 白名单合并，但 `last_sync` 仍**每仓都写** | 本轮**未做**（超出本轮 6 条范围）→ 记为遗留项，见 §4-L2 |
| 9 | **全部面被递归哨兵跳过时单列 `skipped-nested`**，不许借道 approved | 我方**已有自递归护栏**（`sys.modules` 检测 pytest 面），但「全部被跳过」不显式 | 本轮**新补**（在既有护栏上把状态显式化） | 吸收。哨兵三判据（子进程环境变量 + `pytest` + `unittest`）并存；`nested_skipped` 单列；全跳过 → `blocked(skipped-nested)`，永不 `approved` |
| 10 | **哨兵/覆盖/解析断言**：`local-agent/review/test_local_review.py`、`scripts/test/repo-hygiene.test.mjs` | 本轮**新补**（两个文件均为新增） | 吸收（与 P1/P2/P3/P5/P6 一一对应锁死） |

### 不回退我方已做的（回归护栏覆盖）

| 项 | 状态 |
|---|---|
| `cnb-sync.js` 保留字面量 `const rev = drainReviewPending();` + `drainReviewIfNeeded` 接线 | 保留（`test_review_offload.py` + `repo-hygiene.test.mjs` 双重字面量守卫） |
| `review_relay.py`：`_classify` 纯函数 / errcode+errmsg 原样透出 / mkstemp 唯一名 + 清理 / CLI 路径解析 / 单次超时 / 预算标注 | 全部保留（只把单次 15s 调成 10s 并补整轮预算；机制不变） |
| `test_relay_selftest.py`：纯断言、不触网、不建真 issue、无绝对路径 | 保留（新增用例同样离线打桩，不触网） |
| `local_review.py`：自递归护栏 | 保留并加强（pytest 判据 → 三判据并存） |
| `app.py`：ahead/behind 缺键不再兜底 0 | 保留 |

---

## 2. 本轮 6 条必做（P1–P6）逐条：改法 + 断言锁 + 验证

### P1 假绿门禁（最关键）

- 改法：`local_review._verdict` 的 `mode == "none"` 分支拆成两路 ——
  `changed` 为空 → `no-op`（合法）；`changed` 非空 → `blocked`，
  `blocked_reason = "有变更但未命中任何测试面（uncovered）→ 不计绿（N 个变更文件）"`。
  CLI 的 `review` / `relay` 退出码原本就只对 `approved/no-op/dry-run` 返回 0 → `blocked` 随之**非 0**。
- 同步改 `test_review_offload.py` 的允许集合：原来 `("no-op","blocked")` 把假绿固化成断言，
  现在改为「有变更 + 零实跑 → 只能是 `blocked`/`rejected`；无变更 → 必须 `no-op`」。
- 验证（父会话提供的验收脚本）：

```
$ python ops/verify-uncovered-verdict.py
有变更未覆盖 -> blocked | 有变更但未命中任何测试面（uncovered）→ 不计绿（2 个变更文件）
无变更       -> no-op | None
PASS: 有变更未覆盖 -> blocked
PASS: 无变更 -> no-op
EXIT=0
```

### P2 repo-local-agent 面可移植

- 改法：注册表里该面的 `cmd` 由 `["python","-m","pytest","local-agent","-q"]` 改为
  `["-m","unittest","discover","-s","local-agent","-t","local-agent"]`（**不含解释器**：
  `run_target` 用 `sys.executable` → `python3` → `python` 兜底，评审机只有 `python3` 也能跑）。
  `test_review_offload.py` 的 `sys.path` 改为「`local-agent/`（包 `review` 的父目录）+ 仓根」都在，
  并新增包级 `from review import local_review` 断言。
- 断言锁：`test_local_review.py::TestFaceRegistry`（面不得含 pytest、必须含 unittest/discover、
  top-level 必须是 `local-agent`）。
- 验证：

```
$ python -m unittest discover -s local-agent -t local-agent
Ran 125 tests in 4.813s
OK
```

### P3 `_parse_executed` 三种输出

- 改法：node 分支同时认 `# pass N`（Node 18–22 TAP）与 `ℹ pass N` / `ℹ tests N`（Node 24+ spec reporter）；
  python 分支新增 `Ran N tests`（unittest），保留 `N passed`（pytest）；
  bug-bench 继续取**分母**（`通过率: 57/57 (100%)` → 57，不把「100%」读成 100 例）。
- 断言锁：`test_local_review.py::TestExecutedParsing`（6 条，含「通过率 12/40 → 40」）。
- 验证：`pytest local-agent -q` 全绿（见 §5）；本机 Node 22 输出 `# pass 5` → 解析 5（见 §5 node 面明细）。

### P4 回传预算

- 改法：`CNB_TIMEOUT 15 → 10`；新增 `RELAY_BUDGET = 40`、`MAX_RELAY_CALLS = 3` 与 `_Budget` 类
  （时间 + 次数双闸）。`_cnb` 在发命令前查预算；`post_or_issue` 在**开 issue 之前**再查一次：
  预算耗尽 → `channel="none"`、条目留待发队列；「无 CLI / 超时」等环境性失败 → 同样不开 issue
  （避免 404→issue 洪水）。`drain_pending` 预算耗尽即停手，**剩余条目留在队列**。
- 断言锁：`test_relay_selftest.py`（`test_cnb_timeout_is_10s` / `test_relay_budget_consistent` /
  `test_budget_exhausted_does_not_open_issue` / `test_missing_repo_does_not_open_issue` /
  `test_missing_cli_does_not_open_issue`）。
- 不变式：`3 × 10s = 30s < 40s（整轮） < 60s（cnb-sync 给回传器的子进程预算）`（断言锁死）。

### P5 drain 开关 `=` 形式

- 改法：`parseDrainArg` 增加 `=` 形式分支（`--review-drain-skip-reason=原因`），
  与空格形式等价；`=` 形式值为空 → 视为缺原因（不许跳过）。
- 断言锁：`scripts/test/cnb-sync-drain-arg.test.mjs` 补 3 条（`=` 有值 / `=` 空值 / 无 `--no-review-drain`）。

### P6 ps1 与壳的硬编码收口

| 文件 | 改法 |
|---|---|
| `scripts/start-board-api.ps1` | `$root = Split-Path -Parent $PSScriptRoot`；`& $py (Join-Path $root ...)`；解释器可用 `$env:CNB_PYTHON` 覆盖 |
| `scripts/ensure-cnb-board-mcp.ps1` | 同上；挂载块里的 `sys.path.insert` / `cwd` 改用插值后的 `$svc`（块本身由单引号 here-string 改为双引号 here-string，`\"` 保持字面） |
| `local-agent/review_gateway/shells/dongjiagoushi_review.py` | `_REPO_ROOT` 由 `__file__` 三级上溯推导，候选路径改 `os.path.join(_REPO_ROOT,"mirror","dongjiagoushi","local-agent")` |
| `local-agent/review_gateway/cli.py` | 任务卡里的 `cd E:/CNBcool` → `cd %s" % _REPO_ROOT`（`_REPO_ROOT` 由 `__file__` 推导） |
| `local-agent/review/test_review_offload.py` | 文档串里的绝对路径 → 「在仓根下」通用写法 |
| `services/cnb-board-api/app.py` | 注释里的绝对路径 → 「仓根（按本文件位置推导）」 |

- 断言锁：`scripts/test/repo-hygiene.test.mjs::去硬编码`（14 个文件逐个查 `E:/CNBcool` 与反斜杠变体）+
  `可搬走`（`CNB_ROOT` / `$PSScriptRoot` 推导）。

---

## 3. 云端 9 条评审 → 我方处置 / 不可复现 + 证据

评审 id：`2112769507561238528` / `2112770629004881920` / `2112773472558444544` /
`2112785013177511936` / `2112792118785662976` / `2112799311769563136` / `2112799858107019264` /
`2112802623780741120`（9 条，逐条 `cnb pulls list-pull-reviews --repo dongdongxiaozu/jixianquohe --number 2 -v` 读出）。

| 评审条目 | 我方处置 | 证据 |
|---|---|---|
| R1 `repo-local-agent` 面登记 `python -m pytest local-agent` 跑不了（pytest 不在仓依赖） | **本轮已修**（P2） | 面改标准库 `unittest discover`；`python -m unittest discover -s local-agent -t local-agent` → `Ran 125 tests ... OK` |
| R2 假绿残留：`mode=="none"` 判 no-op，且 `test_review_offload.py:151` 把 no-op 写进允许集合 | **本轮已修**（P1） | `ops/verify-uncovered-verdict.py` → `PASS ... EXIT=0` |
| R3 `empty_cloud` 被 `needsAction`/退出码当成「需处置」 | **在 head `5cb2f4c` 上不可复现** | `align-audit.mjs:369` 的过滤条件是 `['diverged','local_ahead','cloud_ahead','dirty_only']`，**不含** `empty_cloud`；`:458` 退出码 2 只由 `unknowns.length || gapPartial` 触发。实跑 `node scripts/align-audit.mjs --dry-run` → `结论：aligned=32 · empty_cloud=2`、输出中**无**需处置清单、`EXIT=0`。→ **不改正确逻辑** |
| R4 `create-issue` 自动改道把所有失败原因（含超时/无 CLI）都放大成开 issue | **本轮已修**（P4） | `_issue_allowed()`：预算耗尽 / 未找到 cnb CLI / 调用超时 一律不开 issue；断言 `test_missing_cli_does_not_open_issue` 等 3 条 |
| R5 `_parse_executed` 没识别 `ℹ pass N` | **本轮已修**（P3） | `test_local_review.py::test_node_spec_reporter_pass`（`ℹ pass 5` → 5） |
| R6 `E:/CNBcool` 硬编码在 `git-audit.ps1` 转发壳里仍有残留 | **该定位不成立**；残留实际在别处 | `git grep -c 'E:/CNBcool' -- scripts/git-audit.ps1` → **无输出、exit=1**（0 命中）。真实残留 6 处已在本轮 P6 全部收口（`git grep` 现为 0 命中，见 §5） |
| R7 `test_relay_selftest.py` 断言 `_cnb` 默认超时 15，与 PR 正文「15s」及注释「子进程预算 60s」三处口径矛盾 | **本轮已修**（P4） | 统一为「单次 10s / 整轮 40s / 最多 3 次」，不变式 `3×10 < 40 < 60` 由 `test_relay_budget_consistent` 锁死 |
| R8 `post_or_issue` 一次 drain 串行 4 次 CLI，按 15s 最坏 60s+，打穿 cnb-sync 的 60000ms 子进程预算 | **本轮已修**（P4） | 单次降到 10s、最多 3 次、整轮 40s 硬闸；`drain_pending` 预算耗尽即停手 |
| R9 `cnb-sync.js` 的 `ROUND_VALUES` 只覆盖本轮取到的仓，新增仓 `last_sync` 永不更新但日志仍报「已回填」 | **本轮未做**（超出本轮 6 条范围）→ 遗留项 L2 | 现状：`last_sync` 仍每仓都写（`const own = { ...(ROUND_VALUES.get(r.name) || {}), last_sync: now }`），日志也仍报「已回填」。→ 下一轮处理 |

---

## 4. 遗留项（本轮明确未做，登记待办，不装作已完成）

| id | 项 | 理由 |
|---|---|---|
| L1 | `register-missing-repos.mjs` 在 `mirror/` 不存在时不抛 | 超出本轮 6 条范围；该脚本当前无测试面覆盖，补它需要连带补面 |
| L2 | `cnb-sync.js` 的 `last_sync` 只回填本轮巡检过的仓 + 日志按实际回填数报账 | 超出本轮 6 条范围（父会话明确收敛为 6 条） |
| L3 | `.cnb.yml:112` 任务卡文本里的 `cd E:/CNBcool` | 属**云端下发给人看的任务卡文案**（非被评审器执行的路径），且 `test_review_offload.py` 断言 `.cnb.yml` 含 `local-agent/review/local_review.py`，改文案有回退风险；下一轮随任务卡生成逻辑一起收口 |
| L4 | `registry/cnb-repos.json` 里的 `local_path` 绝对路径 | 是**数据**（34 仓镜像位置），不是代码硬编码；且该文件本轮**未被本次改动触碰**（开工前即为脏） |

---

## 5. 验收输出（全部实跑）

```
$ python -m pytest local-agent -q
125 passed, 16 warnings in 6.03s

$ python -m unittest discover -s local-agent -t local-agent    # = repo-local-agent 面的实际命令
Ran 125 tests in 4.813s
OK

$ node --test scripts/test/*.test.mjs
# tests 14
# pass 14
# fail 0

$ node bug-bench/run.js
通过率: 57/57 (100%)

$ node --check scripts/{cnb-sync.js,fetch-all.mjs,register-missing-repos.mjs,align-audit.mjs,
                   test/cnb-sync-drain-arg.test.mjs,test/repo-hygiene.test.mjs}
（每个文件单独跑，退出码全 0）

$ python -m py_compile local-agent/review/local_review.py local-agent/review/review_relay.py \
      local-agent/review/test_review_offload.py local-agent/review/test_relay_selftest.py \
      local-agent/review/test_local_review.py local-agent/review_gateway/cli.py \
      local-agent/review_gateway/shells/dongjiagoushi_review.py services/cnb-board-api/app.py
（每个文件单独跑，退出码全 0）

$ node scripts/align-audit.mjs --dry-run
结论：aligned=32 · empty_cloud=2
缺口：云端有/本地未登记: 0 · 云端有/本地未镜像: 0 · mirror 有/registry 未登记: 0 · registry 有/mirror 缺: 0
EXIT=0

$ python ops/verify-uncovered-verdict.py
PASS: 有变更未覆盖 -> blocked
PASS: 无变更 -> no-op
EXIT=0

$ git grep -n "E:/CNBcool" -- scripts local-agent services
（无输出 = 硬编码已清零）
```

---

## 6. 提交与执行器回传

见文末 §6.1（由提交后执行器回传补记）。

### 6.1 提交 SHA 与执行器回传结果

| 项 | 值 |
|---|---|
| 代码提交（吸收全部改动，14 文件） | `6c46f53bef6a75d3ffefbcd9303ca184b14941f4` |
| 提交信息首行 | fix(review): 吸收 PR#2 云端独有改进 —— 假绿门禁 / 可移植测试面 / 计数三解析 / 回传预算 |
| 推送 | `git push cnb HEAD:refs/heads/auto/align-28repo-1021` → `5cb2f4c..6c46f53`（exit 0） |
| 远端核对 | `git ls-remote cnb` → `6c46f53… refs/heads/auto/align-28repo-1021`；`main` 仍为 `23752a8`（**未动**） |
| 补记提交 | 只改本报告文件（docs-only），不改任何代码 |
| PR#2 状态 | 仍 `open`；本地不合并（合并由云端审查后执行） |

**执行器回传**（结论由本地执行器自己跑、自己发 —— 不是人工自报）：

```
$ cd <仓根>
$ python local-agent/review/local_review.py relay --base cnb/main --head auto/align-28repo-1021 --repo dongdongxiaozu/jixianquohe --pr 2
verdict        = approved
executed_total = 139
failed         = []
duration_total = 6.651s
relay.channel  = cnb_api
relay.detail   = PR#2 评论已发（cnb CLI）
api_ok         = true
RELAY_EXIT     = 0
```

各面明细（同一份回传评论体，真实解析值）：

| 测试面 | 退出码 | 实跑 | 耗时 |
|---|---|---|---|
| `repo-local-agent` | 0 | 125 | 6.35s |
| `repo-scripts` | 0 | 14 | 0.30s |

PR#2 上的回传评论（云端可查，`cnb pulls list-pull-comments --repo dongdongxiaozu/jixianquohe --number 2`）：

| 项 | 值 |
|---|---|
| 评论 id | `2112842564954939392` |
| 时间 | 2026-10-21T09:44:56Z |
| 作者 | zhongguoliandanshidongdong（非 NPC） |
| 增量变更文件 | 23 |
| 受影响测试面 | 2 |
