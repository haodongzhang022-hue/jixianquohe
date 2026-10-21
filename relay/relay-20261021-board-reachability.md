# 接力卡 · 20261021-board-reachability · CNBcool 控制面 · 恢复状态看板可达性

## 五要素
- **task_brief**：恢复 E:/CNBcool 状态看板可达性 —— 修正看板端口占用、补挂 cnb-board-mcp、修正 ensure 脚本失效路径，使 34 仓看板（HTTP + MCP 两条面）重新可见
- **input_context**：{ 仓库: 控制面本体（非 mirror 仓）, 本地路径: E:/CNBcool, 云端: 不适用, 前置卡: 无, 约束: 不改他人正本（registry/.align-audit.json、registry/cnb-repos.json、registry/secretary-ledger.json）；改共享树前后各看一次 3090 事实面；不重启 3080 主进程除非确认 }
- **current_progress**：三处已定位（均已实测，非推测）：① 8031 端口被 finance-ontology 服务占用（其 /health 自述 scope=finance.*、started 2026-10-21 15:20:02），看板 FastAPI 无法绑定；② 无 cnb-board-api 进程在跑；③ E:/1shuju/dsh-home/cordis.patch.yml 中无 cnb-board-mcp 挂载，且 scripts/ensure-cnb-board-mcp.ps1 的目标路径 profiles/web/cordis.patch.yml 已不存在（真身在 dsh-home 根目录），该脚本当前必然失败
- **next_step**：① 定看板端口并登记 dsh-home/ports-registry.json（先查占用再落，避免再撞）② 补挂 cnb-board-mcp 到 dsh-home 根 cordis.patch.yml（复用 ensure 脚本逻辑但改对路径，改前留 .bak）③ 修正 ensure-cnb-board-mcp.ps1 的目标路径使其幂等可复跑 ④ 起看板进程并留痕：GET /api/board 返 200、/api/ci 返 34 仓、/api/issues 返 75 条；⑤ 出恢复前后对照说明（哪条面从不通到通）
- **assignee_role**：架构·开发
- **output_contract**：{ 产物路径: E:/CNBcool/ops/board-reachability-20261021.md（恢复前后对照 + 端口登记回执 + 挂载回执）, 验收: HTTP 看板可 GET /api/board 且 repo 计数=34；MCP cnbboard 工具可列仓；未改动他人正本且有 git status 前后对照, 评审人: 评审（按本地评审网关分层）, 证据: 三处实测命令与输出原文 }

## 0903 增字段
- **industry**：software
- **architect_type**：generic
- **capabilities_required**：[]

## 状态
status: open
优先级: P1

## 审计
- 2026-10-21T09:25:36.429Z 秘书 SV-000264 立项：拆块 5 个 → todos [定端口并登记, 补挂 cnb-board-mcp, 修 ensure 脚本路径, 起服务留痕, 出前后对照]
- 2026-10-21T09:25:36.429Z 秘书立项事实来源：registry/.align-audit.json(09:10:09Z) 与本轮 8031/进程/patch 实测（全部只读）

