# CNB 看板 FastAPI 服务（cnb-board-api）

> 用途：**AI 高效直连层**——任何 AI（本地/云端）决策前先 GET 一次全量状态，杜绝脱节判断。
> 数据源：本地守护快照（registry/ + .cloud-sync/），**零 CNB CLI 调用、零网络延迟**，毫秒响应。

## 端点（http://127.0.0.1:8031）
| 端点 | 说明 |
|---|---|
| GET /health | 健康检查 |
| GET /api/board | 全量看板：3 分类 + 28 仓（依赖拓扑序） |
| GET /api/board/{name} | 单仓详情（含 ci / blocked_by_deps / ready） |
| GET /api/ci | CI 聚合：绿/红计数 + 每仓最近构建（status/event/分支/时长/日志 URL） |
| GET /api/issues | 全部 open Issue（79 条，含仓名/优先级/时间） |
| GET /api/prs | 全部 open PR（10 条，含卡点 mergeable_state/blocked_on） |
| GET /api/deps | 依赖图谱（16 边 + 分组） |

## 就绪度语义（决策辅助）
- **ready=false**：依赖仓有在职 PR 或 CI 非绿 → 数组 `blocked_by_deps` 列出原因
- **ci.status**：success / error / pending / cancel；无记录 = null

## 启动
`powershell -ExecutionPolicy Bypass -File E:/CNBcool/scripts/start-board-api.ps1`（默认 8031）
常驻守护同步：`node E:/CNBcool/scripts/cnb-sync.js --interval 180`（每 3 分钟刷新快照含 CI）

## AI 调用示例
```
GET /api/board              # 决策前先看全局（2 秒内全量）
GET /api/board/zhuanyemishutuan   # 盯一个仓
GET /api/ci                 # 看哪仓构建挂了
```
