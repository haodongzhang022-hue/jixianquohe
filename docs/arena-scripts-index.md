# Arena 盲测脚本组索引（ARCH_0921 · 11 脚本）

> 位置：`E:/CNBcool/scripts/`　|　建立：2026-10-07（W2 秘书）　|　状态：**基线已建立，未接入 CI**
> 权威调用入口：`arena-orchestrate.js`（唯一编排器，引用全部 10 个兄弟脚本）
> 端到端自检：`node scripts/arena-smoke.cjs`（退出码 0=全绿）

## 0. 这组脚本是什么

ARCH_0921 引入的「外部算力闭环」：A 侧（云端 arena.ai，reCAPTCHA 强制人机协同）做前沿模型盲测，
B 侧（本地 FastChat）做可重复回归对打，中间用 CNB 云端构建补算力缺口。
**核心纪律（每个脚本头注释都重申）**：不指定模型、不绕 CAPTCHA、敏感数据不外送、外部给分只作输入（本地重算 BT）。

## 1. 统一参数命名约定（实测归纳，非强制）

| 语义 | 约定 flag | 实测用法 |
|---|---|---|
| 任务锚点 | `--task <taskId>` | dispatch / pull / orchestrate |
| 题面文件 | `--prompt-file <path>` | dispatch（arena / fastchat lane） |
| 票面文件 | `--input <path>` | face / gate |
| 批次文件 | `--file <path>` | batch（--create / --guide） |
| 输出文件 | `--out <path>` | batch --guide |
| 仓库名 | `--repo <name>` | dispatch（cnb-* lane） |
| 分支名 | `--branch <b>` / `--base <b>` | dispatch（cnb-branch lane） |
| 门禁输入 | `--input <path>` 或 `--json '{...}'` | gate |
| 子命令 | `process.argv[2]` | aggregate（rank/cross/budget）、orchestrate（doctor/status/plan/process/gate） |

**已知不一致（待统一，未擅自改）**：
- `arena-dispatch.js` 用 `--task`，`arena-pull.js` 也用 `--task`，但 `arena-orchestrate.js` 的 `gate` 子命令用 `--face <name>` 指票面——同一概念三种叫法。
- `arena-budget.js` 同时支持 `--json` 与逐字段 flag，`arena-gate.js` 支持 `--input` 与 `--json`，风格不统一。
- `arena-aggregate.js` 用位置子命令，其余用 flag——编排器调用时需注意。

## 2. 脚本清单（11 个）

### 2.1 arena-orchestrate.js — 编排器（唯一入口）
- **作用**：把 arena-* 串成可恢复流水线，持有编排级状态。**自身不做任何判定**（路由看 budget、计分看 aggregate、门禁看 gate、反馈看 feedback）。只负责顺序、超时、产物落盘、fail-closed 收敛、幂等跳过。
- **必需参数**：子命令 `doctor|status|plan|process|gate`（`process` 可加 `--force` `--no-pull`；`gate` 可加 `--face <name>`）
- **输入**：`arena-faces/`、`pending-pull.json`、`pending-dispatch.json`
- **输出**：编排状态 + 各阶段产物落盘
- **被谁调用**：**无**（仓内无 CI/文档/preset 引用；人工或外部调度触发）
- **退出码**：0=通过 1=有非阻断问题 2=fail-closed 3=用法错

### 2.2 arena-aggregate.js — 本地聚合器
- **作用**：把回拉票面/产物在本地聚合成结论。外部给分只作参考，本地**重算** Bradley-Terry 积分。三子命令：`rank`（成对比较→BT 迭代求解）、`cross`（A票面×B票面交叉判定进主线）、`budget`（额度/任务面统计）。
- **必需参数**：`rank|cross|budget`（位置参数 `process.argv[2]`，默认 `rank`）
- **输入**：`arena-faces/<taskId>.json` 票面（`{taskId, prompt, models:[{slot,model}], winner, votes, voted_at, lane}`，`lane='A'`=云端 / `'B'`=本地）
- **输出**：本地榜 + 交叉判定 + 额度统计
- **被谁调用**：orchestrate、smoke、feedback、face（4 处）

### 2.3 arena-batch.js — A 侧派题批次管理
- **作用**：human-in-the-loop 的本地控制面。幂等派题（同题不重复登记）、生成给真人投票人的中文操作指引。
- **必需参数**：`--create --file questions.json` | `--status` | `--list` | `--guide [--out guide.md] [--note ...]`
- **输入**：题面文件（JSON 数组或每行一题纯文本）
- **输出**：待投票题面批次 + 投票指引文档
- **被谁调用**：orchestrate（1 处）

### 2.4 arena-budget.js — 额度预算 + 路由判定器
- **作用**：把「额度预算是一等公民」和「CPU 不够就外派」变成确定性规则。模型不参与判定。
- **必需参数**：`{sensitive, needBuild, needFrontierProbe, needRegression, localCpu:{load,freeCores}, quota:{arenaLeft,cnbLeftMin}}`（JSON 或 CLI 字段）
- **输入**：任务描述 + 本机负载 + 剩余额度
- **输出**：`{lane, reason, degrade_chain, blocked}`，`lane ∈ local|arena|fastchat|cnb`；降级链 arena→fastchat→cnb→local，全不可用 `blocked=true`
- **被谁调用**：orchestrate、smoke、dispatch、fastchat（4 处）

### 2.5 arena-dispatch.js — 出向派单器（写侧）
- **作用**：本地→外部端出向派单。四条 lane：`cnb-issue`（Issue 评论触发流水线）、`cnb-branch`（推 `dsh-task/<taskId>` 分支 + `.cnb.yml` 触发构建）、`arena`（写派题清单供人机协同投票）、`fastchat`（本地对打回归）。
- **必需参数**：`--lane` + 对应字段（`--repo`/`--title`/`--body-file`/`--task`/`--branch`/`--base`/`--prompt-file`/`--url`）；`--list` 列出待回拉/已回拉
- **输入**：taskId + repo/prompt
- **输出**：派单记录（`pending-dispatch.json`），状态机 dispatched→pulled→verified
- **被谁调用**：orchestrate、smoke（2 处）
- **契约**：每张派单带 taskId；回拉按 taskId 锚定，无锚点=未交付

### 2.6 arena-face.js — 票面落盘校验器
- **作用**：校验 A 侧人工投票票面格式并**原子落盘**（避免半写文件污染聚合）。
- **必需参数**：`--input face.json`
- **输入**：票面 `{taskId, lane:'cloud'|'local', mode:'battle', prompt, models:[{slot,model}], winner:'A'|'B'|'tie', revealed:true, voter, responses?, voted_at, session_url}`
- **输出**：`arena-faces/<taskId>.json`（原子写）
- **被谁调用**：orchestrate、smoke、aggregate、batch、dispatch、pull（6 处）
- **纪律**：`voter` 必须非空（人工投票确认门禁 G-A2）；`lane` 只接受 cloud/local

### 2.7 arena-fastchat.js — B 侧本地 FastChat 通道
- **作用**：本地 FastChat 对打通道的部署/探测/起停。A 侧 reCAPTCHA 不可自动化，B 侧是可重复回归的那一半。
- **必需参数**：`--probe`（只探测，退出码 0/2）| `--setup [--dir]`（浅克隆 lm-sys/FastChat）| `--serve [--port 8000]` | `--stop` | `--status`
- **输入**：无（探测只读）
- **输出**：服务状态 + 模型清单
- **被谁调用**：orchestrate、dispatch（2 处）
- **硬纪律**：后端不可达=blocked（退出码 2），绝不假装就绪；不指定模型

### 2.8 arena-feedback.js — 反馈回路
- **作用**：把聚合结论（rank/cross/budget）写回可执行的反馈，供下一轮派单使用。
- **必需参数**：无（`node arena-feedback.js`）
- **输入**：aggregate 的 rank/cross/budget 结论
- **输出**：`ops/arena-external-0921/feedback.md`（路由权重建议 / 额度降级提示 / 进主线-观察-淘汰名单）
- **被谁调用**：orchestrate、smoke（2 处）
- **纪律**：反馈是规则写入，模型只读不改

### 2.9 arena-gate.js — 门禁执行器
- **作用**：把 gates.md 的门禁矩阵变成可执行判定。每个门禁纯规则，模型不参与。
- **必需参数**：`--input gate-input.json` 或 `--json '{...}'`
- **输入**：`{taskId, face/pulls, test_command, repeat_results, cross_verdict}`
- **输出**：门禁判定结果
- **被谁调用**：orchestrate、smoke、batch（3 处）
- **退出码**：0=全过 1=有不通过但非硬阻断 2=硬阻断
- **硬阻断（fail-closed，无 override）**：G-S1 敏感数据 / G-S2 CAPTCHA 合规 / G-C1 无锚点
- **门禁清单**：G-A1 票面完整性 / G-A2 人工投票确认 / G-B1 本地测试 / G-B2 票面可重复 / G-C1 产物锚定 / G-C2 增量纯净 / G-X1 交叉判定 / G-S1 敏感数据预筛 / G-S2 CAPTCHA 合规

### 2.10 arena-pull.js — 回拉器
- **作用**：按 taskId 锚点把外部产出取回本地。三条 lane：`cnb-issue`（拉 Issue 后续评论/状态）、`cnb-branch`（fetch 派单分支比对差异）、`arena`（读取已投票票面）。
- **必需参数**：`--lane cnb-branch|cnb-issue|arena --task <taskId>` 或 `--sweep`（批量回拉所有 dispatched 任务）
- **输入**：`pending-pull.json` 里的 taskId
- **输出**：`pulls/<taskId>/` 产物
- **被谁调用**：orchestrate、smoke、face（3 处）
- **不变量**：只有 `pending-pull.json` 里有 taskId 的才算交付；无 taskId 的外部变更只观察不交付

### 2.11 arena-smoke.cjs — 端到端烟测
- **作用**：覆盖 预算路由→派单→票面落盘→回拉→聚合(BT+交叉)→反馈→门禁 全链路。
- **必需参数**：无（`node arena-smoke.cjs`）
- **输入**：无（自造临时票面/派单）
- **输出**：全链路自检结果
- **被谁调用**：orchestrate（1 处）
- **退出码**：0=全绿 1=有失败

## 3. 调用图（实测，2026-10-07）

```
arena-orchestrate.js  ──┬─> arena-aggregate.js ──> arena-face.js ──> arena-aggregate.js / arena-pull.js
                       ├─> arena-batch.js ──> arena-face.js / arena-gate.js
                       ├─> arena-budget.js
                       ├─> arena-dispatch.js ──> arena-aggregate.js / arena-budget.js / arena-face.js / arena-fastchat.js
                       ├─> arena-face.js
                       ├─> arena-fastchat.js ──> arena-budget.js
                       ├─> arena-feedback.js ──> arena-aggregate.js
                       ├─> arena-gate.js
                       └─> arena-pull.js ──> arena-face.js
arena-smoke.cjs ──> aggregate / budget / dispatch / face / feedback / gate / pull（7 个）
```

**关键事实**：仓内**没有任何 CI / 文档 / preset 引用这 11 个脚本**（除 scripts/ 自身与 `.cloud-sync/pending-pull.json` 提到 arena-face）。
即：脚本组目前**只靠 arena-orchestrate.js 单点驱动**，无自动化调度、无回归门禁、无外部文档。

## 4. 备份残留去留

| 文件 | 大小 | mtime | 结论 |
|---|---|---|---|
| `scripts/cnb-sync.js.bak-20260928-084122-pre-arena0921` | 14880 B | 2026-09-10 | **丢弃**（cnb-sync v5 arena-0921 改造前的备份，改造已落地并验证，备份不该入库） |

## 5. 已知缺口（未修，仅记录）

1. **无 CI 接入**：11 个脚本无任何自动化调度，`arena-smoke.cjs` 需手动跑。
2. **参数命名不统一**：见第 1 节「已知不一致」。
3. **arena-orchestrate.js 无外部触发**：编排器只能手动 `node arena-orchestrate.js process`，无守护/定时。
4. **票面格式双定义**：aggregate 头注释的票面 `lane:'A'|'B'` 与 face 头注释的 `lane:'cloud'|'local'` 不一致（A/B 是聚合视角，cloud/local 是落盘视角，但易混淆）。
