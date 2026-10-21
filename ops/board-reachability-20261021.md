# 看板可达性恢复对照（IB-0120 = B · 只补 MCP 挂载）

- 生成：2026/10/22 00:50:53 本地 / 2026-10-21T16:50:53.462Z
- 范围：人类裁定 IB-0120 = B —— 只补 cnb-board-mcp 挂载；**端口与占用 8031 的服务不动**（故 HTTP 面不在本次范围）

## 一、恢复前（2026-10-21T16:02Z 之前）

| 面 | 状态 | 证据 |
|---|---|---|
br_before
| 看板进程 | 未运行 | 进程表无 cnb-board-api |
| 看板 MCP | 未挂载 | E:/1shuju/dsh-home/cordis.patch.yml 无 cnb-board-mcp 块 |
| ensure 脚本 | 必失败 | 目标路径 E:/1shuju/dsh-home/profiles/web/cordis.patch.yml 已不存在（真身在 dsh-home 根目录）|

## 二、恢复后（2026-10-21T16:49Z 实测）

| 面 | 状态 | 证据 |
|---|---|---|
| 看板 MCP | **已生效** | 挂载写入 00:02 → DSH 主机 node.exe PID 49912 创建于 00:37:44（晚于挂载）→ hot_reload_status：cnb-board-mcp active=true / stale=false / blocked=false / fails=0 / lastError=null |
| 工具注册 | 六件在册 | 运行时工具表含 mcp__cnbboard__cnb_board / _repo / _ci / _issues / _prs / _deps |
| 端到端实调 | 全部返真实数据 | cnb_board: total=34，分类 self-enhance 26 / project 7 / undecided 1，ready 28，not_ready 6，ci_red 2；ci: total=34 green=24 red=2；issues: total=75；prs: total=12；deps: edges+groups |
| 交叉核对 | 与回路一致 | 我的 progress-sync 回路读同一批正本：34 仓 / success 24 / error 2 / none 8 / 75 issue / 12 PR —— 两套独立代码路径结论相同 |
| ensure 脚本 | 幂等可用 | 目标路径已修为 dsh-home 根 cordis.patch.yml；复跑输出「cnb-board-mcp 已存在」（改前留 .bak-2026-10-21T16-02-04-261Z-pre-path-fix）|
br_after

br_contract
- 未重启 3080（由人类/主对话自行安排重启窗口）；未动 8031 与占用它的服务；未改他人正本
- 改前快照：cordis.patch.yml.bak-2026-10-21T16-02-04-261Z-pre-cnbboard-mount / ensure-cnb-board-mcp.ps1.bak-2026-10-21T16-02-04-261Z-pre-path-fix
