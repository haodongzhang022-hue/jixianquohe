# BRIDGE 协议（v1 · 文件级锁 + 进度 · 云表语义）

> 权威定义：docs/architecture/16-进度同步可视化与文件级锁桥-总师方案.md
> 域：云端（cnb.cool jixianquohe / NPC agent）↔ 本地（E:\CNBcool / DSH agent）同仓并行写

## 一、是什么
bridge 分支内的「事件文件 = 云表单元格」：
- 每个 agent 只写自己的 events/<agent-id>/<txn>.json（append-only，天然无并发冲突）
- 读表 = 列目录/读快照，读单元格 = 读某文件行（低开销，不用高频轮询）
- 写文件前 = 先对该文件的 cells 主动 acquire（主动发送信息）；未锁文件都可写

## 二、目录约定（每仓库）
```
.bridge/<repo>/
  manifest.json          # {version, lastChange, tasks:[{id,title,status,progress,owner}]}
  events/<agent-id>/     # 本 agent 只写这里：e-001-acquire.json / e-002-renew.json / e-003-release.json
  progress/agents.json   # 各 agent 活跃与进度单元格（可选）
```

## 三、事件 schema（单元格内容）
```json
{ "v":1, "op":"acquire|renew|release|progress|conflict", "owner":"local:dsh-02|cloud:npc-01",
  "session":"session-xxxx", "repo":"jixianquohe", "file":"packages/core/src/session.ts",
  "checksum":"sha256:...", "lease_until":"2026-09-03T12:34:56Z", "ts":"...", "note":"..." }
```

## 四、命令面（v1 CLI，开发期提供 dsh-bridge-board lock/unlock/read）
```
bboard acquire <repo> <file> [--lease 30m] [--note ...]   # 读单元格→free/过期→写 acquire 事件→push
bboard renew   <repo> <file>                            # 长任务续租（15-20min 一次）
bboard release <repo> <file>                            # 提交/合并后必做（带 checksum）
bboard read    <repo> <file>                            # 读单元格 = 精确查该文件锁状态
bboard status  <repo>                                   # 读 PROGRESS_TABLE 快照（看板数据）
```

## 五、铁律（5 条）
1. 写产品文件前必须先 acquire；未 acquire 不得写。
2. lease 默认 30 分钟；长任务按 15-20 分钟 renew；崩溃靠 lease 过期自愈。
3. 冲突（双写同文件 checksum 不一致）→ 双方 release + conflict 事件 + @权限管理 裁决，禁止静默覆盖。
4. 锁/进度事件只进 bridge 分支；产品代码仍走 feature/PR + 门禁（写面分离）。
5. 与白名单正交：白名单管谁可写（角色），桥锁管何时可写（并发）。

## 六、与既有设施的关系
- cnb-wake / .cloud-sync：管「云端 Issue → 本地任务唤醒」；本桥管「并发写锁 + 进度上报」。两者互补。
- 可视化：dsh-bridge-board 插件读取本桥 + git refs，自适应轮询展示（详见 16 号方案 §5）。