# @dsh-external/dsh-permission-guard

权限管理 agent（总师方案 v3 · P3）：白名单文件夹守卫。

## 职责
- 读取 docs/权限/policy.json（角色×白名单）
- 拦截 agent 对白名单外文件的写入（越界 → 记录 + 报告）
- 提供 check(path, role) 判定：白名单内=readwrite / 白名单外=readonly

## 设计对齐
- 总师方案 v3：docs/权限/权限体系与白名单规则-总师方案v3.md
- 策略：docs/权限/policy.json
- 令牌三级：用户级(交付合并) / 组织级(审计，cnbzuzhilingpai 已检出) / 仓库级(开发PR)

## 构建与注入（与 cnb-wake 同构）
```bash
DSH_CHECKOUT=<checkout> bash scripts/build.sh
# 注入器环境内：dev_inject_plugin <本目录>
```

## 说明
- 本会话 dev_* 注入器工具未暴露（探测 devTools=[]），骨架按 @dsh-external/cnb-wake 同构手建
- 注入需在已装 dsh-super-injector 的会话中执行 dev_inject_plugin
## 状态（2026-09-03）
- v0.2.0：`checkWritable`/glob 修正版/**目录通配、磁盘加载 `loadPolicyFromRepo`、审计 `recordAudit/readAudit`、注入钩子 `makeGuard`
- 测试：7/7 全绿（策略单测 5 + E2E 14 用例矩阵 2），`npm test`（node --test test/*.cjs）
- 策略源：docs/权限/policy.json（云端同读同守）
- 待办：dev_inject_plugin 注入（需 dsh-super-injector 会话）、tool-guard 挂钩 write/edit
