# 接力卡 · relay-20260903-progress-viz-bridge

- 标题：进度同步可视化插件 + 文件级锁桥（云表）
- 优先级：P0
- 来源：用户诉求 2026-09-03（进度可视化 + 文件级并发写锁）
- 方案：docs/architecture/16-进度同步可视化与文件级锁桥-总师方案.md（v1）
- 登记时间：2026-09-03T+08:00 · @架构·秘书/总师（0831 会话代理）
- 状态：open（待经理拆包）

## 任务书
按 16 号总师方案实现：
- S1：.bridge/ 桥协议落地（事件 schema + acquire/release/read 三命令，v1 事件锁文件）
- S2：dsh-bridge-board 插件（自适应轮询 60s→×2→8h、手动刷新重置、按仓库分组、活跃优先渲染、fetch 对齐）
- S3：云端 NPC 与本地 DSH 同仓并发联调（不同文件可并行、同文件被锁拦截并有 conflict 留痕）

## 输入上下文
- 插件范式：plugins-dev/cnb-wake（cordis：inject timer/llm + schemastery Config + dev_reload_package）
- 云端↔本地现状：docs/协作/云端本地协同机制-jixianquohe.md；.cloud-sync/ 增量桥；令牌走环境变量/CNB 密钥库，不入 git
- 白名单：docs/权限/policy.json（桥路径 bridge/** 需加入相关角色 writable，开发期确认）
- 铁律：05 §5 事件驱动优先、禁轮询常驻 agent；锁/进度走主动写单元格，轮询仅查看层

## 当前进度
- 方案已出（16 号文档）；S1 未启动

## 下一步
- 架构·经理：将 S1-S4 拆为 L2→L3→L4 子任务派发

## 接手角色
架构·经理

## 输出契约
- S1：.bridge/ + 锁 CLI，双端可加锁/解锁/读单元格（演示用例）
- S2：可运行插件 + 面板截图/日志 + 轮询状态机实测记录
- S3：云/本地并发测试证据 + conflict 留痕样例
- 全部：测试绿 + 评审通过 + PR（走写面门禁）